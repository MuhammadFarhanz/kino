import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  alternateServerUrl,
  clearSession,
  createLocalProfile,
  getDeviceId,
  loadProfiles,
  loadServerProfiles,
  loadSession,
  normalizeServerUrl,
  profileIdOf,
  removeProfile,
  saveSession,
  switchProfile,
  updateProfile,
  upsertProfile,
  verifyProfilePin
} from '../src/lib/session.js';
import {
  clearItemProgress,
  getItems,
  getResumeItems,
  reportPlaybackStopped,
  setFavorite
} from '../src/lib/api.js';
import { getProfileStats } from '../src/lib/profileData.js';

function createStorageMock() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    }
  };
}

describe('normalizeServerUrl', () => {
  it('defaults local addresses and :8096 to http', () => {
    assert.equal(normalizeServerUrl('localhost:8096'), 'http://localhost:8096');
    assert.equal(normalizeServerUrl('192.168.1.10'), 'http://192.168.1.10');
    assert.equal(normalizeServerUrl('jellyfin.local'), 'http://jellyfin.local');
    assert.equal(normalizeServerUrl('nas'), 'http://nas');
    assert.equal(normalizeServerUrl('media.example.com:8096'), 'http://media.example.com:8096');
  });

  it('defaults public hosts and :8920 to https', () => {
    assert.equal(normalizeServerUrl('media.example.com'), 'https://media.example.com');
    assert.equal(normalizeServerUrl('192.168.1.10:8920'), 'https://192.168.1.10:8920');
  });

  it('preserves explicit scheme and strips web UI path, query, fragment, and trailing slashes', () => {
    assert.equal(
      normalizeServerUrl('https://media.example.com/jellyfin/web/index.html#!/home?foo=1'),
      'https://media.example.com/jellyfin'
    );
    assert.equal(normalizeServerUrl('http://10.0.0.5:8096///'), 'http://10.0.0.5:8096');
  });

  it('respects an explicit scheme override when input has no scheme', () => {
    assert.equal(normalizeServerUrl('media.example.com', 'http'), 'http://media.example.com');
  });

  it('throws for empty or invalid URLs', () => {
    assert.throws(() => normalizeServerUrl(''), /Enter the server address/);
    assert.throws(() => normalizeServerUrl('   '), /Enter the server address/);
    assert.throws(() => normalizeServerUrl('http://:8096'), /valid server address/);
  });
});

describe('alternateServerUrl', () => {
  it('flips between http and https', () => {
    assert.equal(alternateServerUrl('https://media.example.com'), 'http://media.example.com');
    assert.equal(alternateServerUrl('http://192.168.1.10:8096'), 'https://192.168.1.10:8096');
    assert.equal(alternateServerUrl('media.example.com'), 'media.example.com');
  });
});

describe('session persistence', () => {
  beforeEach(() => {
    globalThis.localStorage = createStorageMock();
  });

  it('saves, loads, and clears session data', () => {
    assert.equal(loadSession(), null);
    const session = { server: 'http://localhost:8096', token: 'abc', userId: 'u1' };
    saveSession(session);
    assert.deepEqual(loadSession(), session);
    clearSession();
    assert.equal(loadSession(), null);
  });

  it('returns null when stored session JSON is corrupted', () => {
    globalThis.localStorage.setItem('jellyfin.session', '{not-json');
    assert.equal(loadSession(), null);
  });

  it('generates and persists a stable device ID', () => {
    const first = getDeviceId();
    const second = getDeviceId();
    assert.ok(first.length > 0);
    assert.equal(first, second);
  });

  it('migrates an existing session and supports adding, switching, and removing multiple profiles', () => {
    const legacy = { server: 'http://localhost:8096', token: 't1', userId: 'u1', userName: 'Alice' };
    saveSession(legacy);
    const migrated = loadProfiles();
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].userName, 'Alice');

    const plex = {
      type: 'plex',
      server: 'http://192.168.1.30:32400',
      token: 'ptok',
      userId: 'm1',
      userName: 'Bob'
    };
    const { profiles } = upsertProfile(plex);
    assert.equal(profiles.length, 2);
    assert.equal(loadSession().userName, 'Bob');

    const switched = switchProfile(profileIdOf(legacy));
    assert.equal(switched.userName, 'Alice');
    assert.equal(loadSession().userName, 'Alice');

    const remaining = removeProfile(profileIdOf(legacy));
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].userName, 'Bob');
    assert.equal(loadSession(), null);
  });

  it('creates Netflix-style local profiles on the same server', () => {
    const base = {
      type: 'jellyfin',
      server: 'http://192.168.1.10:8096',
      token: 'tok-1',
      userId: 'u1',
      userName: 'Farhan'
    };
    upsertProfile(base);
    const created = createLocalProfile(base, { name: 'Kids', color: 'amber' });
    assert.equal(created.session.userName, 'Kids');
    assert.equal(created.session.server, base.server);
    assert.equal(created.session.token, base.token);
    assert.equal(created.session.isLocalProfile, true);
    assert.equal(created.session.avatarColor, 'amber');

    const sameServer = loadServerProfiles(base);
    assert.equal(sameServer.length, 2);
  });

  it('edits profile name, color, and 4-digit PIN lock', () => {
    const base = {
      type: 'jellyfin',
      server: 'http://192.168.1.10:8096',
      token: 'tok-1',
      userId: 'u1',
      userName: 'Farhan'
    };
    upsertProfile(base);
    const { session: kids } = createLocalProfile(base, { name: 'Kids', color: 'amber', pin: '1234' });
    assert.equal(kids.pin, '1234');
    assert.equal(verifyProfilePin(kids, '1234'), true);
    assert.equal(verifyProfilePin(kids, '0000'), false);

    assert.throws(() => updateProfile(profileIdOf(kids), { pin: '12' }), /4 digits/);

    const updated = updateProfile(profileIdOf(kids), {
      name: 'Family',
      avatarColor: 'purple',
      pin: ''
    });
    assert.equal(updated.profile.userName, 'Family');
    assert.equal(updated.profile.avatarColor, 'purple');
    assert.equal(updated.profile.pin, null);
    assert.equal(loadSession().userName, 'Family');
  });

  it('isolates Continue Watching and My List per local profile and cleans up on removal', async () => {
    const base = {
      type: 'jellyfin',
      server: 'http://192.168.1.10:8096',
      token: 'tok-1',
      userId: 'u1',
      userName: 'Farhan'
    };
    upsertProfile(base);
    const { session: alice } = createLocalProfile(base, { name: 'Alice', color: 'pink' });
    const { session: bob } = createLocalProfile(base, { name: 'Bob', color: 'blue' });

    const movieA = { Id: 'm-1', Name: 'Dune', Type: 'Movie', RunTimeTicks: 100_000_000 };
    const movieB = { Id: 'm-2', Name: 'Arrival', Type: 'Movie', RunTimeTicks: 100_000_000 };

    await setFavorite(alice, movieA.Id, true, movieA);
    await reportPlaybackStopped(alice, {
      item: movieA,
      itemId: movieA.Id,
      positionTicks: 40_000_000,
      durationTicks: movieA.RunTimeTicks,
      completed: false
    });
    await setFavorite(bob, movieB.Id, true, movieB);

    const aliceFavs = await getItems(alice, '', { filters: 'IsFavorite' });
    const bobFavs = await getItems(bob, '', { filters: 'IsFavorite' });
    assert.deepEqual(aliceFavs.Items.map((i) => i.Id), ['m-1']);
    assert.deepEqual(bobFavs.Items.map((i) => i.Id), ['m-2']);

    const aliceResume = await getResumeItems(alice);
    const bobResume = await getResumeItems(bob);
    assert.equal(aliceResume.Items.length, 1);
    assert.equal(aliceResume.Items[0].Id, 'm-1');
    assert.equal(aliceResume.Items[0].UserData.PlaybackPositionTicks, 40_000_000);
    assert.equal(bobResume.Items.length, 0);

    await clearItemProgress(alice, movieA);
    assert.equal((await getResumeItems(alice)).Items.length, 0);

    const aliceId = profileIdOf(alice);
    assert.equal(getProfileStats(aliceId).favoriteCount, 1);
    removeProfile(aliceId);
    assert.equal(getProfileStats(aliceId).favoriteCount, 0);
  });
});
