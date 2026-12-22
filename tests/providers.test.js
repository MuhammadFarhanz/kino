import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  backdropUrl,
  getIntroSkipperScanStatus,
  getIntroSkipperStatus,
  getItems,
  getPlayback,
  getViews,
  imageUrl,
  installIntroSkipper,
  login,
  reportPlaybackProgress,
  runIntroSkipperScan,
  setFavorite,
  setPlayed
} from '../src/lib/api.js';
import {
  extractEmbyChapterSegments,
  parseIntroSkipperSegments
} from '../src/lib/providers/jellyfin.js';
import { normalizePlexItem } from '../src/lib/providers/plex.js';
import { parseM3U } from '../src/lib/providers/m3u.js';

const originalFetch = globalThis.fetch;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function createStorageMock() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

describe('Emby provider', () => {
  beforeEach(() => {
    globalThis.localStorage = createStorageMock();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('authenticates against /emby prefix and sets session.type = emby', async () => {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'http://192.168.1.20:8096/emby/Users/AuthenticateByName');
      assert.equal(init.method, 'POST');
      return jsonResponse({ AccessToken: 'emby-tok', User: { Id: 'eu1', Name: 'Bob' } });
    };

    const session = await login('192.168.1.20:8096/emby', 'bob', 'pw', { type: 'emby' });
    assert.equal(session.type, 'emby');
    assert.equal(session.server, 'http://192.168.1.20:8096');
    assert.equal(session.apiPrefix, '/emby');
    assert.equal(session.token, 'emby-tok');

    assert.equal(
      imageUrl(session, { Id: 'm1', ImageTags: { Primary: 't1' } }, 200, 300),
      'http://192.168.1.20:8096/emby/Items/m1/Images/Primary?tag=t1&maxWidth=200&maxHeight=300&quality=78'
    );
  });

  it('extracts Intro and Outro segments from Emby chapter markers', () => {
    const segs = extractEmbyChapterSegments({
      RunTimeTicks: 24_000_000_000,
      Chapters: [
        { MarkerType: 'IntroStart', StartPositionTicks: 1_000_000_000 },
        { MarkerType: 'IntroEnd', StartPositionTicks: 1_900_000_000 },
        { MarkerType: 'CreditsStart', StartPositionTicks: 22_000_000_000 }
      ]
    });
    assert.deepEqual(segs, [
      { Type: 'Intro', StartTicks: 1_000_000_000, EndTicks: 1_900_000_000 },
      { Type: 'Outro', StartTicks: 22_000_000_000, EndTicks: 24_000_000_000 }
    ]);
  });

  it('falls back to chapter names (Recap, Opening, Ending, Preview) when MarkerType is absent or partial', () => {
    const segs = extractEmbyChapterSegments({
      RunTimeTicks: 24_000_000_000,
      Chapters: [
        { Name: 'Previously On', StartPositionTicks: 0 },
        { Name: 'Opening Theme', StartPositionTicks: 400_000_000 },
        { Name: 'Episode', StartPositionTicks: 1_300_000_000 },
        { MarkerType: 'CreditsStart', Name: 'End Credits', StartPositionTicks: 22_500_000_000 }
      ]
    });
    assert.deepEqual(segs, [
      { Type: 'Outro', StartTicks: 22_500_000_000, EndTicks: 24_000_000_000 },
      { Type: 'Recap', StartTicks: 0, EndTicks: 400_000_000 },
      { Type: 'Intro', StartTicks: 400_000_000, EndTicks: 1_300_000_000 }
    ]);
  });

  it('parses Jellyfin Intro Skipper plugin segments (modern & legacy IntroTimestamps)', () => {
    const segs = parseIntroSkipperSegments({
      Recap: { start: 0, end: 30 },
      Introduction: { IntroStart: 30, IntroEnd: 120.5 },
      Credits: { IntroStart: 1320, IntroEnd: 1410 }
    });
    assert.deepEqual(segs, [
      { Type: 'Intro', StartTicks: 300_000_000, EndTicks: 1_205_000_000 },
      { Type: 'Recap', StartTicks: 0, EndTicks: 300_000_000 },
      { Type: 'Outro', StartTicks: 13_200_000_000, EndTicks: 14_100_000_000 }
    ]);

    const legacy = parseIntroSkipperSegments({
      EpisodeId: 'ep-1',
      Valid: true,
      IntroStart: 12.5,
      IntroEnd: 102.5
    });
    assert.deepEqual(legacy, [
      { Type: 'Intro', StartTicks: 125_000_000, EndTicks: 1_025_000_000 }
    ]);
  });

  it('installs Intro Skipper on Jellyfin via admin API and triggers segment scan', async () => {
    const calls = [];
    let installed = false;
    let scanning = false;
    let scanPct = null;
    globalThis.fetch = async (url, init = {}) => {
      calls.push(`${init.method || 'GET'} ${url}`);
      if (url.endsWith('/Plugins')) {
        return jsonResponse(
          installed ? [{ Name: 'Intro Skipper', Version: '1.10.11', Status: 'Active' }] : []
        );
      }
      if (url.endsWith('/Repositories') && (!init.method || init.method === 'GET')) {
        return jsonResponse([{ Name: 'Jellyfin Official', Url: 'https://repo.jellyfin.org/files/plugin/manifest.json', Enabled: true }]);
      }
      if (url.endsWith('/Repositories') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        assert.ok(body.some((r) => r.Url === 'https://intro-skipper.org/manifest.json'));
        return new Response(null, { status: 204 });
      }
      if (url.endsWith('/Packages')) {
        return jsonResponse([
          {
            name: 'Intro Skipper',
            guid: 'c83d86bb-a1e0-4c35-a113-e2101cf4ee6b',
            versions: [{ version: '1.10.11.0' }]
          }
        ]);
      }
      if (url.includes('/Packages/Installed/Intro%20Skipper') && init.method === 'POST') {
        installed = true;
        return new Response(null, { status: 204 });
      }
      if (url.includes('/ScheduledTasks?IsEnabled=true')) {
        return jsonResponse([
          {
            Id: 'task-seg-1',
            Name: 'Detect and Analyze Media Segments',
            State: scanning ? 'Running' : 'Idle',
            ...(scanPct != null ? { CurrentProgressPercentage: scanPct } : {})
          }
        ]);
      }
      if (url.endsWith('/ScheduledTasks/Running/task-seg-1') && init.method === 'POST') {
        scanning = true;
        scanPct = 42.36;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected URL: ${init.method || 'GET'} ${url}`);
    };

    const session = {
      type: 'jellyfin',
      server: 'http://192.168.1.10:8096',
      userId: 'u1',
      token: 'admin-tok',
      deviceId: 'dev-1'
    };

    const before = await getIntroSkipperStatus(session);
    assert.equal(before.installed, false);

    const res = await installIntroSkipper(session);
    assert.equal(res.name, 'Intro Skipper');
    assert.equal(res.restartRequired, true);

    const after = await getIntroSkipperStatus(session);
    assert.equal(after.installed, true);
    assert.equal(after.active, true);
    assert.equal(after.scanTask.id, 'task-seg-1');
    assert.equal(after.scanTask.progress, null);

    const scan = await runIntroSkipperScan(session);
    assert.equal(scan.id, 'task-seg-1');
    assert.ok(calls.some((c) => c.startsWith('POST http://192.168.1.10:8096/ScheduledTasks/Running/task-seg-1')));

    const progress = await getIntroSkipperScanStatus(session);
    assert.equal(progress.state, 'Running');
    assert.equal(progress.progress, 42.4);
  });
});

describe('Plex provider', () => {
  beforeEach(() => {
    globalThis.localStorage = createStorageMock();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('authenticates with X-Plex-Token and maps views, items, images, playback, and timeline', async () => {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push(url);
      if (url.endsWith('/library/sections')) {
        assert.equal(init.headers['X-Plex-Token'], 'plex-secret');
        return jsonResponse({
          MediaContainer: {
            machineIdentifier: 'mach-1',
            Directory: [
              { key: '1', title: 'Movies', type: 'movie' },
              { key: '2', title: 'TV Shows', type: 'show' },
              { key: '3', title: 'Music', type: 'artist' }
            ]
          }
        });
      }
      if (url.includes('/library/metadata/42')) {
        return jsonResponse({
          MediaContainer: {
            Metadata: [
              {
                ratingKey: '42',
                type: 'movie',
                title: 'Blade Runner',
                year: 1982,
                duration: 7020000,
                viewOffset: 60000,
                thumb: '/library/metadata/42/thumb/1',
                art: '/library/metadata/42/art/1',
                Genre: [{ tag: 'Sci-Fi' }],
                Guid: [{ id: 'imdb://tt0083658' }],
                Marker: [{ type: 'intro', startTimeOffset: 5000, endTimeOffset: 45000 }],
                Media: [
                  {
                    id: 100,
                    container: 'mkv',
                    Part: [
                      {
                        key: '/library/parts/100/file.mkv',
                        Stream: [
                          {
                            streamType: 3,
                            index: 2,
                            codec: 'srt',
                            languageCode: 'eng',
                            displayTitle: 'English',
                            default: true,
                            key: '/library/streams/200'
                          }
                        ]
                      }
                    ]
                  }
                ]
              }
            ]
          }
        });
      }
      if (url.includes('/:/timeline') || url.includes('/:/scrobble') || url.includes('/:/rate')) {
        return new Response('', { status: 200 });
      }
      throw new Error(`Unexpected Plex URL: ${url}`);
    };

    const session = await login('192.168.1.30:32400', '', '', {
      type: 'plex',
      token: 'plex-secret'
    });
    assert.equal(session.type, 'plex');
    assert.equal(session.server, 'http://192.168.1.30:32400');
    assert.equal(session.userId, 'mach-1');

    const views = await getViews(session);
    assert.deepEqual(
      views.Items.map((v) => [v.Id, v.Name, v.CollectionType]),
      [
        ['1', 'Movies', 'movies'],
        ['2', 'TV Shows', 'tvshows']
      ]
    );

    const playback = await getPlayback(session, { Id: '42' });
    assert.equal(playback.method, 'DirectPlay');
    assert.equal(
      playback.url,
      'http://192.168.1.30:32400/library/parts/100/file.mkv?X-Plex-Token=plex-secret'
    );
    assert.equal(playback.segments.length, 1);
    assert.equal(playback.segments[0].Type, 'Intro');
    assert.equal(playback.segments[0].StartTicks, 50_000_000);
    assert.equal(playback.subtitles.length, 1);
    assert.match(playback.subtitles[0][0], /\/library\/streams\/200\?X-Plex-Token=plex-secret/);

    // Even when starting from a list item (which has MediaSources but no Marker array),
    // getPlayback must fetch full metadata with includeMarkers=1 so Skip Intro works.
    const listItem = normalizePlexItem({
      ratingKey: '42',
      type: 'movie',
      title: 'Blade Runner',
      Media: [{ id: 100, container: 'mkv', Part: [{ key: '/library/parts/100/file.mkv' }] }]
    });
    assert.equal(listItem._plex.markersLoaded, false);
    const playbackFromList = await getPlayback(session, listItem);
    assert.equal(playbackFromList.segments.length, 1);
    assert.equal(playbackFromList.segments[0].Type, 'Intro');

    const normalized = normalizePlexItem({
      ratingKey: '42',
      type: 'movie',
      title: 'Blade Runner',
      thumb: '/library/metadata/42/thumb/1',
      art: '/library/metadata/42/art/1',
      Guid: [{ id: 'imdb://tt0083658' }]
    });
    assert.equal(normalized.ProviderIds.Imdb, 'tt0083658');
    assert.match(imageUrl(session, normalized, 200, 300), /\/photo\/:\/transcode\?/);
    assert.match(backdropUrl(session, normalized, 1280), /\/photo\/:\/transcode\?/);

    await reportPlaybackProgress(session, {
      itemId: '42',
      positionTicks: 120_000_000,
      durationTicks: 70_200_000_000,
      isPaused: false
    });
    await setPlayed(session, '42', true);
    await setFavorite(session, '42', true);
    assert.ok(calls.some((u) => u.includes('/:/timeline?') && u.includes('state=playing')));
    assert.ok(calls.some((u) => u.includes('/:/scrobble?')));
    assert.ok(calls.some((u) => u.includes('/:/rate?') && u.includes('rating=10')));
  });
});

describe('M3U playlist provider', () => {
  beforeEach(() => {
    globalThis.localStorage = createStorageMock();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('parses M3U playlists, browses groups, tracks local favorites, and builds DirectPlay URLs', async () => {
    const sample = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-logo="https://img.example.com/a.jpg" group-title="Cinema",Metropolis',
      'https://cdn.example.com/metropolis.mp4',
      '#EXTINF:-1 group-title="Documentaries",Cosmos',
      'streams/cosmos.m3u8'
    ].join('\n');

    const parsed = parseM3U(sample, 'https://media.example.com/list.m3u8');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].Name, 'Metropolis');
    assert.equal(parsed[0]._m3u.group, 'Cinema');
    assert.equal(parsed[1]._m3u.url, 'https://media.example.com/streams/cosmos.m3u8');

    globalThis.fetch = async () => new Response(sample, { status: 200 });
    const session = await login('https://media.example.com/list.m3u8', 'My VOD', '', {
      type: 'm3u'
    });
    assert.equal(session.type, 'm3u');
    assert.equal(session.userName, 'My VOD');

    const views = await getViews(session);
    assert.deepEqual(
      views.Items.map((v) => v.Name),
      ['Cinema', 'Documentaries']
    );

    const cinema = await getItems(session, 'Cinema');
    assert.equal(cinema.Items.length, 1);
    const item = cinema.Items[0];
    assert.equal(imageUrl(session, item), 'https://img.example.com/a.jpg');

    await setFavorite(session, item.Id, true);
    const favs = await getItems(session, '', { filters: 'IsFavorite' });
    assert.equal(favs.Items.length, 1);
    assert.equal(favs.Items[0].Id, item.Id);

    const pb = await getPlayback(session, item);
    assert.equal(pb.method, 'DirectPlay');
    assert.equal(pb.url, 'https://cdn.example.com/metropolis.mp4');
  });
});
