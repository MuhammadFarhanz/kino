import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchSubtitleManifest,
  searchSubtitles,
  normalizeSubLang,
  detectSubFlags,
  filterSubtitles
} from '../src/lib/subtitles.js';

const originalFetch = globalThis.fetch;

const session = {
  server: 'https://media.example.com',
  token: 'tok-1',
  userId: 'u1',
  deviceId: 'd1'
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('fetchSubtitleManifest', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('rejects empty, invalid, and non-http URLs', async () => {
    await assert.rejects(() => fetchSubtitleManifest(''), /Enter a plugin URL/);
    await assert.rejects(() => fetchSubtitleManifest('not a url'), /valid URL/);
    await assert.rejects(() => fetchSubtitleManifest('ftp://example.com/manifest.json'), /http and https/);
  });

  it('normalizes stremio:// URLs, appends manifest.json, and parses subtitle manifests', async () => {
    const requested = [];
    globalThis.fetch = async (url) => {
      requested.push(url);
      return jsonResponse({
        id: 'org.example.subs',
        name: 'Example Subs',
        version: '1.2.0',
        description: 'Multi-language subtitles',
        resources: ['subtitles'],
        types: ['movie', 'series'],
        idPrefixes: ['tt']
      });
    };

    const plugin = await fetchSubtitleManifest('stremio://subs.example.com/addon');
    assert.equal(requested[0], 'https://subs.example.com/addon/manifest.json');
    assert.equal(plugin.name, 'Example Subs');
    assert.equal(plugin.baseUrl, 'https://subs.example.com/addon');
    assert.deepEqual(plugin.types, ['movie', 'series']);
    assert.deepEqual(plugin.idPrefixes, ['tt']);
    assert.equal(plugin.enabled, true);
  });

  it('rejects addons that do not provide subtitles', async () => {
    globalThis.fetch = async () =>
      jsonResponse({
        id: 'org.example.catalog',
        name: 'Catalog Only',
        resources: ['catalog']
      });

    await assert.rejects(
      () => fetchSubtitleManifest('https://subs.example.com/manifest.json'),
      /does not provide subtitles/
    );
  });
});

describe('searchSubtitles', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns an error when no plugins are enabled', async () => {
    const res = await searchSubtitles(session, { Id: 'm1', Type: 'Movie' }, []);
    assert.deepEqual(res.results, []);
    assert.equal(res.errors.length, 1);
  });

  it('queries enabled plugins for a movie, deduplicates results, and reports partial failures', async () => {
    const plugins = [
      { name: 'SubA', baseUrl: 'https://a.example.com', types: ['movie'], idPrefixes: ['tt'], enabled: true },
      { name: 'SubB', baseUrl: 'https://b.example.com', types: ['movie'], idPrefixes: ['tt'], enabled: true }
    ];

    globalThis.fetch = async (url) => {
      if (url === 'https://a.example.com/subtitles/movie/tt0133093.json') {
        return jsonResponse({
          subtitles: [
            { url: 'https://cdn.example.com/en.srt', lang: 'eng', title: 'English Retail' },
            { url: 'https://cdn.example.com/en.srt', lang: 'eng', title: 'Duplicate' },
            { url: 'invalid-url', lang: 'eng', title: 'Ignored' }
          ]
        });
      }
      return new Response('Server error', { status: 500 });
    };

    const movie = { Id: 'm1', Type: 'Movie', ProviderIds: { Imdb: '0133093' } };
    const { results, errors } = await searchSubtitles(session, movie, plugins);

    assert.equal(results.length, 1);
    assert.equal(results[0].url, 'https://cdn.example.com/en.srt');
    assert.equal(results[0].label, 'English Retail');
    assert.equal(results[0].meta, 'ENG · SubA');
    assert.equal(errors.length, 1);
    assert.match(errors[0], /SubB: Server returned 500/);
  });

  it('resolves series provider IDs and season/episode numbers for episodes', async () => {
    const requested = [];
    globalThis.fetch = async (url) => {
      requested.push(url);
      if (url.includes('/Users/u1/Items/series-1')) {
        return jsonResponse({ ProviderIds: { Imdb: 'tt11280740' } });
      }
      return jsonResponse({
        subtitles: [{ url: 'https://cdn.example.com/s1e2.vtt', lang: 'eng' }]
      });
    };

    const plugins = [{ name: 'SubA', baseUrl: 'https://a.example.com', types: ['series'], enabled: true }];
    const episode = {
      Id: 'ep-2',
      Type: 'Episode',
      SeriesId: 'series-1',
      ParentIndexNumber: 1,
      IndexNumber: 2
    };

    const { results, errors } = await searchSubtitles(session, episode, plugins);
    assert.deepEqual(errors, []);
    assert.equal(results.length, 1);
    assert.ok(requested.includes('https://a.example.com/subtitles/series/tt11280740:1:2.json'));
  });
});

describe('advanced subtitle filtering (include / exclude)', () => {
  it('normalizes ISO-639-1, ISO-639-2, locales, and language names in titles', () => {
    assert.equal(normalizeSubLang('en'), 'eng');
    assert.equal(normalizeSubLang('en-US'), 'eng');
    assert.equal(normalizeSubLang('id'), 'ind');
    assert.equal(normalizeSubLang('pt-BR'), 'por');
    assert.equal(normalizeSubLang('und', 'Bahasa Indonesia Full'), 'ind');
    assert.equal(normalizeSubLang('', 'Japanese (Signs & Songs)'), 'jpn');
  });

  it('detects hearing impaired, forced, and commentary flags', () => {
    assert.deepEqual(detectSubFlags({ title: 'English [SDH]' }), {
      isForced: false,
      isHI: true,
      isCommentary: false
    });
    assert.deepEqual(detectSubFlags({ title: 'English (Signs & Songs)' }), {
      isForced: true,
      isHI: false,
      isCommentary: false
    });
    assert.deepEqual(detectSubFlags({ title: "Director's Commentary" }), {
      isForced: false,
      isHI: false,
      isCommentary: true
    });
  });

  it('filters by include/exclude languages, track types, keywords, and preserves active track', () => {
    const tracks = [
      { id: 1, lang: 'ara', title: 'Arabic' },
      { id: 2, lang: 'eng', title: 'English [SDH]' },
      { id: 3, lang: 'eng', title: 'English Full' },
      { id: 4, lang: 'ind', title: 'Indonesian' },
      { id: 5, lang: 'jpn', title: 'Japanese Signs & Songs', forced: true },
      { id: 6, lang: 'fra', title: 'French Commentary' }
    ];

    const res = filterSubtitles(
      tracks,
      {
        includeLangs: ['ind', 'eng'],
        excludeLangs: ['ara'],
        excludeHI: true,
        excludeForced: true,
        excludeCommentary: true
      },
      { activeId: 1, preferredLang: 'eng' }
    );

    // Active track (1) is preserved; eng (3) sorted before ind (4) by preferredLang.
    assert.deepEqual(
      res.visible.map((t) => t.id),
      [3, 4, 1]
    );
    assert.equal(res.hiddenCount, 3);

    // Keyword include/exclude
    const kwRes = filterSubtitles(tracks, {
      includeKeywords: ['english'],
      excludeKeywords: ['sdh']
    });
    assert.deepEqual(
      kwRes.visible.map((t) => t.id),
      [3]
    );
  });
});
