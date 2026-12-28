import { invoke, isTauri } from '../tauri.js';

/**
 * Perform an HTTP request using the Rust Tauri proxy when running inside Kino
 * (bypassing CORS and preserving qBittorrent SID session cookies), or falling
 * back to global fetch() in plain browser preview / unit tests.
 */
export async function httpRequest(
  url,
  { method = 'GET', headers = {}, body = undefined, timeoutMs = 15000, insecureTls = false, credentials = 'same-origin' } = {}
) {
  if (isTauri) {
    const res = await invoke('http_request', {
      args: {
        method,
        url,
        headers,
        body: body !== undefined && body !== null ? String(body) : null,
        timeoutMs,
        insecureTls: Boolean(insecureTls)
      }
    });
    return {
      status: res.status,
      ok: Boolean(res.ok),
      headers: res.headers ?? {},
      text: () => Promise.resolve(res.body ?? ''),
      json: () => {
        try {
          return Promise.resolve(JSON.parse(res.body || 'null'));
        } catch (err) {
          return Promise.reject(err);
        }
      },
      body: res.body ?? ''
    };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      method,
      headers,
      body,
      credentials,
      signal: controller?.signal
    });
    const text = await res.text();
    const headerMap = {};
    if (res.headers && typeof res.headers.forEach === 'function') {
      res.headers.forEach((value, key) => {
        headerMap[key.toLowerCase()] = value;
      });
    }
    return {
      status: res.status,
      ok: res.ok,
      headers: headerMap,
      body: text,
      text: () => Promise.resolve(text),
      json: () => {
        try {
          return Promise.resolve(JSON.parse(text || 'null'));
        } catch (err) {
          return Promise.reject(err);
        }
      }
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function httpGetJson(url, options = {}) {
  const res = await httpRequest(url, { ...options, method: 'GET' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}
