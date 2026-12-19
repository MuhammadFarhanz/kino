import { invoke, isTauri } from './tauri.js';

// Lists stay in a SQLite file on desktop, so a restart shows them at once.
// In the browser preview we fall back to sessionStorage.

export async function cacheGet(key) {
  if (!isTauri) {
    try {
      const raw = sessionStorage.getItem(`jf-cache:${key}`);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  try {
    const body = await invoke('cache_get', { key });
    return body ? JSON.parse(body) : null;
  } catch {
    return null;
  }
}

export function cachePut(key, data, ttlSeconds = 60 * 30) {
  if (!isTauri) {
    try {
      sessionStorage.setItem(`jf-cache:${key}`, JSON.stringify(data));
    } catch {
      /* storage full or unavailable */
    }
    return;
  }
  invoke('cache_put', { key, body: JSON.stringify(data), ttlSeconds }).catch(() => {});
}

export async function cacheClear() {
  if (!isTauri) {
    try {
      sessionStorage.clear();
    } catch {
      /* ignore */
    }
    return;
  }
  await invoke('cache_clear');
}
