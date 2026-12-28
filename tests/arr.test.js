import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  extractSidFromHeaders,
  normalizeQbtUrl,
  qbtLogin,
  qbtTestConnection,
  qbtAddTorrent,
  qbtPauseTorrents,
  qbtResumeTorrents,
  normalizeTorrent,
  formatBytes,
  formatSpeed,
  formatEta
} from '../src/lib/arr/qbittorrent.js';
import {
  buildMagnetUri,
  extractInfoHash,
  parseReleaseInfo,
  scoreRelease,
  rankReleases
} from '../src/lib/arr/releases.js';
import {
  buildSearchQuery,
  importFromProwlarr,
  parseTorznabXml,
  searchCustomIndexer,
  searchJsonApi,
  searchReleases,
  searchUnit3d
} from '../src/lib/arr/indexers.js';
import { defaultConfiguredIndexers } from '../src/lib/arr/indexerCatalog.js';
import {
  fetchRemoteDirectory,
  parseCardigannYaml,
  parseGitHubRepoRef,
  parsePresetJson
} from '../src/lib/arr/cardigann.js';
import { filterAndSortMedia, normalizeJikanAnime } from '../src/lib/arr/metadata.js';
import { findInLibrary, normalizeTitle } from '../src/lib/arr/libraryMatch.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockFetch(handler) {
  globalThis.fetch = async (url, opts = {}) => {
    const res = await handler(String(url), opts);
    const status = res.status ?? 200;
    const body = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? '');
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: new Headers(res.headers ?? {}),
      text: async () => body
    };
  };
}

describe('qBittorrent client', () => {
  it('normalizes qBittorrent WebUI URLs and strips /api/v2 suffixes', () => {
    assert.equal(normalizeQbtUrl('localhost:8080/'), 'http://localhost:8080');
    assert.equal(normalizeQbtUrl('http://192.168.1.5:8080/api/v2/'), 'http://192.168.1.5:8080');
    assert.equal(normalizeQbtUrl('https://qbt.example.com/sub///'), 'https://qbt.example.com/sub');
    assert.equal(
      extractSidFromHeaders({ 'set-cookie': 'SID=abc123XYZ; HttpOnly; path=/; SameSite=Strict' }),
      'abc123XYZ'
    );
    assert.throws(() => normalizeQbtUrl(''));
  });

  it('logs in and tests connection returning version, save path, and categories', async () => {
    mockFetch((url) => {
      if (url.endsWith('/api/v2/auth/login')) return { body: 'Ok.' };
      if (url.endsWith('/api/v2/app/version')) return { body: 'v5.0.3' };
      if (url.endsWith('/api/v2/app/defaultSavePath')) return { body: '/downloads' };
      if (url.endsWith('/api/v2/torrents/categories')) {
        return { body: { movies: { savePath: '/movies' }, tv: { savePath: '/tv' } } };
      }
      return { status: 404, body: '' };
    });

    const info = await qbtTestConnection({
      url: 'http://localhost:8080',
      username: 'admin',
      password: 'secret'
    });
    assert.equal(info.version, 'v5.0.3');
    assert.equal(info.defaultSavePath, '/downloads');
    assert.deepEqual(info.categories, ['movies', 'tv']);
  });

  it('rejects invalid credentials on login', async () => {
    mockFetch(() => ({ body: 'Fails.' }));
    await assert.rejects(
      () => qbtLogin({ url: 'http://localhost:8080', username: 'admin', password: 'wrong' }),
      /Invalid qBittorrent username or password/
    );
  });

  it('sends multipart payload when adding a torrent', async () => {
    let captured = null;
    mockFetch((url, opts) => {
      captured = { url, opts };
      return { body: 'Ok.' };
    });

    await qbtAddTorrent(
      { url: 'http://localhost:8080' },
      { urls: 'magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', category: 'movies', tags: 'kino' }
    );

    assert.equal(captured.url, 'http://localhost:8080/api/v2/torrents/add');
    assert.match(captured.opts.headers['Content-Type'], /^multipart\/form-data; boundary=/);
    assert.match(captured.opts.body, /name="category"\r\n\r\nmovies/);
    assert.match(captured.opts.body, /name="tags"\r\n\r\nkino/);
  });

  it('falls back from qBittorrent v5 /stop & /start to v4 /pause & /resume on 404', async () => {
    const calls = [];
    mockFetch((url) => {
      calls.push(url);
      if (url.endsWith('/stop') || url.endsWith('/start')) return { status: 404, body: '' };
      return { status: 200, body: '' };
    });

    await qbtPauseTorrents({ url: 'http://localhost:8080' }, 'abc123');
    await qbtResumeTorrents({ url: 'http://localhost:8080' }, 'abc123');

    assert.deepEqual(calls, [
      'http://localhost:8080/api/v2/torrents/stop',
      'http://localhost:8080/api/v2/torrents/pause',
      'http://localhost:8080/api/v2/torrents/start',
      'http://localhost:8080/api/v2/torrents/resume'
    ]);
  });

  it('normalizes torrent states and formats bytes/speed/eta', () => {
    const dl = normalizeTorrent({ hash: 'ABC', name: 'Movie', state: 'downloading', progress: 0.42 });
    assert.equal(dl.hash, 'abc');
    assert.equal(dl.isDownloading, true);
    assert.equal(dl.isCompleted, false);

    const done = normalizeTorrent({ hash: 'DEF', name: 'Done', state: 'stoppedUP', progress: 1 });
    assert.equal(done.isCompleted, true);
    assert.equal(done.isPaused, true);

    assert.equal(formatBytes(1024 * 1024 * 1024 * 2.5), '2.5 GB');
    assert.equal(formatSpeed(1024 * 512), '512 KB/s');
    assert.equal(formatEta(3661), '1h 1m');
    assert.equal(formatEta(8640000), '∞');
  });
});

describe('release parser and quality ranker', () => {
  it('parses resolution, source, codec, HDR, and episode markers', () => {
    const ep = parseReleaseInfo('Severance.S02E04.2160p.WEB-DL.DV.HDR10+.x265-GRP');
    assert.equal(ep.resolution, '2160p');
    assert.equal(ep.source, 'WEB-DL');
    assert.equal(ep.codec, 'HEVC');
    assert.equal(ep.hdr, 'DV');
    assert.equal(ep.season, 2);
    assert.equal(ep.episode, 4);
    assert.equal(ep.isSeasonPack, false);

    const pack = parseReleaseInfo('Andor.S01.1080p.BluRay.x264-GRP');
    assert.equal(pack.season, 1);
    assert.equal(pack.episode, null);
    assert.equal(pack.isSeasonPack, true);
  });

  it('ranks preferred quality and deduplicates by infoHash', () => {
    const h1 = '1111111111111111111111111111111111111111';
    const h2 = '2222222222222222222222222222222222222222';
    const ranked = rankReleases(
      [
        { title: 'Film.2025.720p.WEBRip.x264', indexer: 'FeedA', infoHash: h1, magnetUrl: buildMagnetUri(h1), seeders: 100, size: 1e9 },
        { title: 'Film.2025.1080p.BluRay.x265', indexer: 'FeedB', infoHash: h2, magnetUrl: buildMagnetUri(h2), seeders: 45, size: 2e9 },
        { title: 'Film.2025.1080p.BluRay.x265', indexer: 'FeedA', infoHash: h2, magnetUrl: buildMagnetUri(h2), seeders: 20, size: 2e9 }
      ],
      { preferredQuality: '1080p', preferHevc: true, minSeeders: 3 }
    );

    assert.equal(ranked.length, 2);
    assert.equal(ranked[0].infoHash, h2);
    assert.equal(ranked[0].seeders, 45);
    assert.ok(scoreRelease(ranked[0], { preferredQuality: '1080p' }) > scoreRelease(ranked[1], { preferredQuality: '1080p' }));
    assert.equal(extractInfoHash(ranked[0].magnetUrl), h2);
  });
});

describe('indexers, presets & Torznab XML parsing', () => {
  it('ships with zero default pre-configured indexers', () => {
    assert.deepEqual(defaultConfiguredIndexers(), []);
  });

  it('builds clean movie, episode, and season queries', () => {
    assert.equal(buildSearchQuery({ type: 'movie', title: 'Dune', year: 2021 }), 'Dune 2021');
    assert.equal(buildSearchQuery({ type: 'series', title: 'Andor' }, { season: 1, episode: 3 }), 'Andor S01E03');
    assert.equal(buildSearchQuery({ type: 'series', title: 'Andor' }, { season: 2 }), 'Andor S02');
  });

  it('parses Torznab & namespaced RSS XML items', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
        <channel>
          <item>
            <title><![CDATA[Dune.Part.Two.2024.1080p.BluRay.x265]]></title>
            <link>https://indexer.local/dl/123.torrent</link>
            <enclosure url="https://indexer.local/dl/123.torrent" length="3221225472" type="application/x-bittorrent" />
            <torznab:attr name="seeders" value="88" />
            <torznab:attr name="peers" value="12" />
            <torznab:attr value="abcdef0123456789abcdef0123456789abcdef01" name="infohash" />
          </item>
        </channel>
      </rss>`;
    const items = parseTorznabXml(xml, 'Prowlarr');
    assert.equal(items.length, 1);
    assert.equal(items[0].indexer, 'Prowlarr');
    assert.equal(items[0].seeders, 88);
    assert.equal(items[0].size, 3221225472);
    assert.match(items[0].magnetUrl, /^magnet:\?xt=urn:btih:abcdef0123456789/);
  });

  it('normalizes Jikan anime metadata and filters/sorts media pools', () => {
    const anime = normalizeJikanAnime({
      mal_id: 52991,
      title: 'Sousou no Frieren',
      title_english: "Frieren: Beyond Journey's End",
      year: 2023,
      score: 9.3,
      episodes: 28,
      genres: [{ name: 'Adventure' }, { name: 'Fantasy' }],
      images: { webp: { large_image_url: 'https://cdn.myanimelist.net/frieren.webp' } }
    });
    assert.equal(anime.id, 'mal:52991');
    assert.equal(anime.isAnime, true);
    assert.equal(anime.title, "Frieren: Beyond Journey's End");
    assert.equal(anime.episodeCount, 28);

    const sample = [
      { id: '1', title: 'A', year: 2024, rating: 8.5, genres: ['Action', 'Sci-Fi'] },
      { id: '2', title: 'B', year: 2018, rating: 7.2, genres: ['Action', 'Horror'] },
      { id: '3', title: 'C', year: 2022, rating: 9.0, genres: ['Drama', 'Sci-Fi'] }
    ];
    assert.deepEqual(
      filterAndSortMedia(sample, { includeGenres: ['Action', 'Sci-Fi'], matchMode: 'all' }).map((x) => x.id),
      ['1']
    );
    assert.deepEqual(
      filterAndSortMedia(sample, {
        includeGenres: ['Action', 'Sci-Fi'],
        excludeGenres: ['Horror'],
        matchMode: 'any',
        sortBy: 'rating'
      }).map((x) => x.id),
      ['3', '1']
    );
    assert.deepEqual(
      filterAndSortMedia(sample, { minRating: 8, era: '2020s', sortBy: 'newest' }).map((x) => x.id),
      ['1', '3']
    );
  });

  it('runs declarative JSON API indexers and custom RSS indexers with Cookie header', async () => {
    const capturedHeaders = [];
    mockFetch((url, opts) => {
      capturedHeaders.push({ url, headers: opts.headers });
      if (url.includes('api.example.com/search')) {
        return {
          body: {
            hits: [
              {
                title: 'Severance.S02E01.2160p.WEB-DL.x265',
                hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                bytes: 4500000000,
                seeders: 310,
                peers: 40
              }
            ]
          }
        };
      }
      if (url.includes('rss.example.com')) {
        return {
          body: `<rss><channel><item>
            <title>Severance S02E01 1080p BluRay</title>
            <link>https://rss.example.com/dl/99.torrent</link>
            <enclosure url="https://rss.example.com/dl/99.torrent" length="2100000000" />
          </item></channel></rss>`
        };
      }
      return { status: 404, body: '' };
    });

    const jsonHits = await searchJsonApi(
      {
        name: 'CustomJSON',
        protocol: 'json',
        url: 'https://api.example.com/search',
        jsonSpec: {
          method: 'POST',
          bodyTemplate: { query: '{rawQuery}' },
          itemsPath: 'hits',
          fields: { title: 'title', hash: 'hash', size: 'bytes', seeders: 'seeders', leechers: 'peers' }
        }
      },
      { type: 'series', title: 'Severance' },
      { season: 2, episode: 1 }
    );
    assert.equal(jsonHits.length, 1);
    assert.equal(jsonHits[0].indexer, 'CustomJSON');
    assert.equal(jsonHits[0].seeders, 310);

    const rssHits = await searchCustomIndexer(
      {
        name: 'CustomRSS',
        protocol: 'rss',
        url: 'https://rss.example.com/rss?q={query}',
        cookie: 'uid=1; pass=xyz'
      },
      { type: 'series', title: 'Severance' },
      { season: 2, episode: 1 }
    );
    assert.equal(rssHits.length, 1);
    assert.equal(rssHits[0].indexer, 'CustomRSS');
    const privCall = capturedHeaders.find((c) => c.url.includes('rss.example.com'));
    assert.equal(privCall.headers.Cookie, 'uid=1; pass=xyz');
  });

  it('parses Cardigann YAML, GitHub repo refs, JSON presets, UNIT3D, and Prowlarr import', async () => {
    assert.deepEqual(parseGitHubRepoRef('example-org/indexers'), {
      owner: 'example-org',
      repo: 'indexers',
      branch: 'master'
    });

    const presetList = parsePresetJson(
      JSON.stringify([{ name: 'FeedOne', protocol: 'rss', url: 'https://feed.example.com/rss?q={query}' }])
    );
    assert.equal(presetList.length, 1);
    assert.equal(presetList[0].name, 'FeedOne');

    const yml = `
id: sample-indexer
name: Sample Indexer
description: Test indexer
type: private
links:
  - https://sample.example.com/
search:
  paths:
    - path: /search?q={query}
  rows:
    selector: table.torrents tr
  fields:
    title:
      selector: a.title
    magnet:
      selector: a.magnet
      attribute: href
`;
    const def = parseCardigannYaml(yml);
    assert.equal(def.id, 'sample-indexer');
    assert.equal(def.privacy, 'private');
    assert.equal(def.links[0], 'https://sample.example.com');
    assert.equal(def.rowSelector, 'table.torrents tr');
    assert.equal(def.fields.magnet.attribute, 'href');

    mockFetch((url) => {
      if (url.includes('presets.example.com/indexers.json')) {
        return {
          body: [{ id: 'f1', name: 'RemoteFeed', protocol: 'rss', url: 'https://feed.example.com/rss?q={query}' }]
        };
      }
      if (url.includes('unit3d.example.com/api/torrents/filter')) {
        return {
          body: {
            data: [
              {
                id: 1,
                attributes: {
                  name: 'Dune.2021.2160p.REMUX',
                  download_link: 'https://unit3d.example.com/dl/1.torrent',
                  info_hash: 'cccccccccccccccccccccccccccccccccccccccc',
                  size: 65000000000,
                  seeders: 90,
                  leechers: 4
                }
              }
            ]
          }
        };
      }
      if (url.includes('localhost:9696/api/v1/indexer')) {
        return {
          body: [
            { id: 7, name: 'MyIndexer', enable: true, protocol: 'torrent', privacy: 'private' },
            { id: 8, name: 'DisabledOne', enable: false, protocol: 'torrent', privacy: 'private' }
          ]
        };
      }
      return { status: 404, body: '' };
    });

    const remoteDir = await fetchRemoteDirectory('https://presets.example.com/indexers.json', { force: true });
    assert.equal(remoteDir.kind, 'json-preset');
    assert.equal(remoteDir.entries.length, 1);

    const u3d = await searchUnit3d(
      { name: 'MyUnit3d', url: 'https://unit3d.example.com', apiKey: 'tok' },
      { type: 'movie', title: 'Dune', imdbId: 'tt1160419' }
    );
    assert.equal(u3d.length, 1);
    assert.equal(u3d[0].indexer, 'MyUnit3d');

    const imported = await importFromProwlarr('http://localhost:9696', 'secret');
    assert.equal(imported.length, 1);
    assert.equal(imported[0].url, 'http://localhost:9696/7/api');
  });

  it('aggregates enabled indexers and tolerates individual failures', async () => {
    const h = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    mockFetch((url) => {
      if (url.includes('localhost:9696/1/api')) {
        return {
          body: `<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
            <channel><item>
              <title>Arrival.2016.1080p.BluRay.x264</title>
              <link>http://localhost:9696/dl/1.torrent</link>
              <torznab:attr name="seeders" value="75" />
              <torznab:attr name="infohash" value="${h}" />
            </item></channel></rss>`
        };
      }
      if (url.includes('localhost:9696/2/api')) {
        return { status: 503, body: 'Service Unavailable' };
      }
      return { status: 404, body: '' };
    });

    const { releases, errors, indexerStats } = await searchReleases(
      { type: 'movie', title: 'Arrival', year: 2016, imdbId: 'tt2543164' },
      {
        indexers: [
          { id: 'p1', name: 'Prowlarr-1', protocol: 'torznab', categories: ['Movies'], url: 'http://localhost:9696/1/api', enabled: true },
          { id: 'p2', name: 'Prowlarr-2', protocol: 'torznab', categories: ['Movies', 'TV'], url: 'http://localhost:9696/2/api', enabled: true }
        ],
        preferredQuality: '1080p'
      }
    );
    assert.equal(releases.length, 1);
    assert.equal(releases[0].indexer, 'Prowlarr-1');
    assert.equal(errors.length, 1);
    assert.equal(indexerStats.length, 2);
  });
});

describe('library matching', () => {
  it('matches discovered items against library by IMDb ID or title + year', () => {
    const libItem = { Id: 'jf-1', Name: 'Spider-Man: Into the Spider-Verse', ProductionYear: 2018 };
    const index = {
      byImdb: new Map([['tt4633694', libItem]]),
      byTmdb: new Map(),
      byTitleKey: new Map([['movie:spider man into the spider verse:2018', libItem]])
    };

    assert.equal(normalizeTitle('Spider-Man: Into the Spider-Verse'), 'spider man into the spider verse');
    assert.equal(findInLibrary(index, { type: 'movie', imdbId: 'tt4633694', title: 'Other' }), libItem);
    assert.equal(
      findInLibrary(index, { type: 'movie', title: 'Spider-Man: Into the Spider-Verse', year: 2018 }),
      libItem
    );
    assert.equal(findInLibrary(index, { type: 'movie', title: 'Unrelated', year: 2020 }), null);
  });
});
