import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  backdropUrl,
  getPlayback,
  getSeriesEpisodes,
  imageUrl,
  login,
  thumbUrl
} from '../src/lib/api.js';

const session = {
  server: 'https://media.example.com',
  token: 'tok-123',
  userId: 'user-1',
  deviceId: 'dev-1'
};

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

describe('image URL helpers', () => {
  it('builds primary, series fallback, and backdrop image URLs', () => {
    assert.equal(imageUrl(null, {}), null);
    assert.equal(imageUrl(session, null), null);
    assert.equal(
      imageUrl(session, { Id: 'm1', ImageTags: { Primary: 'tag1' } }, 200, 300),
      'https://media.example.com/Items/m1/Images/Primary?tag=tag1&maxWidth=200&maxHeight=300&quality=78'
    );
    assert.equal(
      imageUrl(session, { Id: 'e1', SeriesId: 's1', SeriesPrimaryImageTag: 'stag' }),
      'https://media.example.com/Items/s1/Images/Primary?tag=stag&maxWidth=240&maxHeight=360&quality=78'
    );
  });

  it('builds backdrop and episode thumbnail URLs', () => {
    assert.equal(
      backdropUrl(session, { Id: 'm1', BackdropImageTags: ['b1'] }, 1000),
      'https://media.example.com/Items/m1/Images/Backdrop/0?tag=b1&maxWidth=1000&quality=80'
    );
    assert.equal(
      thumbUrl(session, { Type: 'Episode', Id: 'e1', ImageTags: { Primary: 'ep1' } }, 400),
      'https://media.example.com/Items/e1/Images/Primary?tag=ep1&maxWidth=400&quality=78'
    );
    assert.equal(
      thumbUrl(session, { Type: 'Episode', Id: 'e1', SeriesId: 's1' }, 400),
      'https://media.example.com/Items/s1/Images/Backdrop/0?maxWidth=400&quality=78'
    );
  });
});

describe('login', () => {
  beforeEach(() => {
    globalThis.localStorage = createStorageMock();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('authenticates and returns a session object', async () => {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://media.example.com/Users/AuthenticateByName');
      assert.equal(init.method, 'POST');
      assert.match(init.headers.Authorization, /MediaBrowser Client="Kino"/);
      return jsonResponse({ AccessToken: 'secret', User: { Id: 'u1', Name: 'Alice' } });
    };

    const result = await login('media.example.com', 'alice', 'pass');
    assert.equal(result.server, 'https://media.example.com');
    assert.equal(result.token, 'secret');
    assert.equal(result.userId, 'u1');
    assert.equal(result.userName, 'Alice');
    assert.ok(result.deviceId);
  });

  it('does not retry on 401 unauthorized', async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response('Unauthorized', { status: 401 });
    };

    await assert.rejects(() => login('media.example.com', 'alice', 'wrong'), /Wrong username or password/);
    assert.equal(calls, 1);
  });

  it('falls back to the alternate scheme on network error', async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(url);
      if (url.startsWith('https://')) throw new TypeError('connect ECONNREFUSED');
      return jsonResponse({ AccessToken: 'tok', User: { Id: 'u1', Name: 'Alice' } });
    };

    const result = await login('media.example.com', 'alice', 'pass');
    assert.equal(result.server, 'http://media.example.com');
    assert.deepEqual(urls, [
      'https://media.example.com/Users/AuthenticateByName',
      'http://media.example.com/Users/AuthenticateByName'
    ]);
  });
});

describe('getPlayback and getSeriesEpisodes', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('builds a DirectPlay URL and extracts only external text subtitles sorted with default first', async () => {
    globalThis.fetch = async (url) => {
      if (url.includes('/PlaybackInfo')) {
        return jsonResponse({
          PlaySessionId: 'ps-1',
          MediaSources: [
            {
              Id: 'src-1',
              SupportsDirectPlay: true,
              MediaStreams: [
                { Type: 'Subtitle', Index: 1, IsTextSubtitleStream: true, IsExternal: false, SupportsExternalStream: true, Language: 'eng' },
                { Type: 'Subtitle', Index: 2, IsTextSubtitleStream: true, IsExternal: true, SupportsExternalStream: true, Language: 'fre', DisplayTitle: 'French', IsDefault: false },
                { Type: 'Subtitle', Index: 3, IsTextSubtitleStream: true, IsExternal: true, SupportsExternalStream: true, Language: 'eng', DisplayTitle: 'English', IsDefault: true }
              ]
            }
          ]
        });
      }
      if (url.includes('/MediaSegments/')) {
        return jsonResponse({
          Items: [
            { Type: 'Intro', StartTicks: 100, EndTicks: 500 },
            { Type: 'Invalid', StartTicks: 500, EndTicks: 100 }
          ]
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const result = await getPlayback(session, { Id: 'item-1' });
    assert.equal(result.method, 'DirectPlay');
    assert.equal(result.playSessionId, 'ps-1');
    assert.match(result.url, /^https:\/\/media\.example\.com\/Videos\/item-1\/stream\?static=true/);
    assert.match(result.url, /mediaSourceId=src-1/);
    assert.equal(result.segments.length, 1);
    assert.equal(result.segments[0].Type, 'Intro');
    assert.equal(result.subtitles.length, 2);
    assert.equal(result.subtitles[0][1], 'English');
    assert.equal(result.subtitles[0][3], true);
    assert.equal(result.subtitles[1][1], 'French');
  });

  it('uses TranscodingUrl when DirectPlay is not supported', async () => {
    globalThis.fetch = async (url) => {
      if (url.includes('/PlaybackInfo')) {
        return jsonResponse({
          PlaySessionId: 'ps-2',
          MediaSources: [
            {
              Id: 'src-2',
              SupportsDirectPlay: false,
              TranscodingUrl: '/Videos/item-2/master.m3u8?MediaSourceId=src-2'
            }
          ]
        });
      }
      return jsonResponse({ Items: [] });
    };

    const result = await getPlayback(session, { Id: 'item-2' });
    assert.equal(result.method, 'ServerTranscode');
    assert.equal(
      result.url,
      'https://media.example.com/Videos/item-2/master.m3u8?MediaSourceId=src-2&api_key=tok-123'
    );
  });

  it('sorts series episodes by season then episode number', async () => {
    globalThis.fetch = async () =>
      jsonResponse({
        Items: [
          { Id: 'e3', ParentIndexNumber: 2, IndexNumber: 1 },
          { Id: 'e2', ParentIndexNumber: 1, IndexNumber: 2 },
          { Id: 'e1', ParentIndexNumber: 1, IndexNumber: 1 }
        ]
      });

    const eps = await getSeriesEpisodes(session, 'series-1');
    assert.deepEqual(
      eps.map((e) => e.Id),
      ['e1', 'e2', 'e3']
    );
  });
});
