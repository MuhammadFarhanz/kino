const SESSION_KEY = 'jellyfin.session';
const DEVICE_KEY = 'jellyfin.deviceId';

export function getDeviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

function isLocalAddress(raw) {
  const authority = raw.split('/')[0];
  let host = authority;
  if (host.startsWith('[')) {
    host = host.slice(1, host.indexOf(']'));
  } else {
    host = host.replace(/:\d+$/, '');
  }
  host = host.toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home') || host.endsWith('.internal')) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  // Single-label hostnames (e.g. "nas", "jellyfin") are on the local network.
  return !host.includes('.') && !host.includes(':');
}

function defaultScheme(raw) {
  const authority = raw.split('/')[0];
  if (/:8096$/.test(authority)) return 'http';
  if (/:8920$/.test(authority)) return 'https';
  return isLocalAddress(raw) ? 'http' : 'https';
}

export function normalizeServerUrl(input, scheme = null) {
  let raw = String(input ?? '').trim();
  // Drop query strings and fragments copied from the browser address bar.
  raw = raw.replace(/[?#].*$/, '');
  raw = raw.replace(/\/+$/, '');
  // People often paste the web UI address (…/web/index.html); the API lives at the root of the install.
  raw = raw.replace(/\/web(?:\/index\.html?)?$/i, '');
  raw = raw.replace(/\/+$/, '');
  if (!raw) throw new Error('Enter the server address.');

  let url;
  if (/^https?:\/\//i.test(raw)) {
    url = raw;
  } else {
    url = `${scheme || defaultScheme(raw)}://${raw}`;
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Enter a valid server address, like http://192.168.1.10:8096.');
  }
  if (!parsed.hostname) {
    throw new Error('Enter a valid server address, like http://192.168.1.10:8096.');
  }
  return url.replace(/\/+$/, '');
}

export function alternateServerUrl(server) {
  if (/^https:\/\//i.test(server)) return server.replace(/^https:/i, 'http:');
  if (/^http:\/\//i.test(server)) return server.replace(/^http:/i, 'https:');
  return server;
}
