import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  alternateServerUrl,
  clearSession,
  getDeviceId,
  loadSession,
  normalizeServerUrl,
  saveSession
} from '../src/lib/session.js';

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
});
