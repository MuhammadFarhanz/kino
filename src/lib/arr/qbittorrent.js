import { httpRequest } from './http.js';

// Explicit SID session cache per qBittorrent base URL.
// Relying solely on reqwest's cookie_store can fail on IP addresses (192.168.x.x),
// localhost, or SameSite=Strict cookies over HTTP; sending Cookie: SID=... explicitly
// works reliably across all qBittorrent v4 & v5 setups.
const sidByBaseUrl = new Map();

export function extractSidFromHeaders(headers = {}) {
  const raw = String(headers?.['set-cookie'] ?? headers?.['Set-Cookie'] ?? '');
  if (!raw) return '';
  const match = raw.match(/(?:^|[\n,;]\s*)SID=([^;\s\n]+)/i);
  return match ? match[1].trim() : '';
}

export function normalizeQbtUrl(input) {
  let raw = String(input ?? '').trim();
  if (!raw) throw new Error('Enter your qBittorrent WebUI URL (e.g. http://localhost:8080).');
  if (!/^https?:\/\//i.test(raw)) {
    raw = `http://${raw}`;
  }
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('qBittorrent URL must use http:// or https://');
  }
  const cleanPath = parsed.pathname
    .replace(/\/api\/v2\/?.*$/i, '')
    .replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function baseHeaders(baseUrl, extra = {}) {
  const sid = sidByBaseUrl.get(baseUrl);
  const headers = {
    Referer: `${baseUrl}/`,
    Origin: new URL(baseUrl).origin,
    ...extra
  };
  if (sid && !headers.Cookie) {
    headers.Cookie = `SID=${sid}`;
  }
  return headers;
}

/**
 * Authenticate with qBittorrent WebUI and store the SID session cookie.
 * Supports both username/password auth and localhost auth bypass mode.
 */
export async function qbtLogin(config) {
  const baseUrl = normalizeQbtUrl(config?.url);
  const insecureTls = Boolean(config?.insecureTls);
  const username = String(config?.username ?? '').trim();
  const password = String(config?.password ?? '');
  sidByBaseUrl.delete(baseUrl);

  if (!username && !password) {
    const probe = await httpRequest(`${baseUrl}/api/v2/app/version`, {
      method: 'GET',
      headers: baseHeaders(baseUrl),
      timeoutMs: 8000,
      insecureTls
    });
    if (probe.ok) return { ok: true, version: probe.body.trim() };
    if (probe.status === 401 || probe.status === 403) {
      throw new Error('qBittorrent requires a username and password.');
    }
    throw new Error(`qBittorrent returned HTTP ${probe.status}. Check the WebUI URL.`);
  }

  const form = new URLSearchParams({ username, password }).toString();
  const res = await httpRequest(`${baseUrl}/api/v2/auth/login`, {
    method: 'POST',
    headers: baseHeaders(baseUrl, {
      'Content-Type': 'application/x-www-form-urlencoded'
    }),
    body: form,
    timeoutMs: 10000,
    insecureTls
  });

  const body = (res.body ?? '').trim();
  if (!res.ok) {
    if (res.status === 403) {
      throw new Error(
        'qBittorrent rejected login (HTTP 403 — IP may be temporarily banned after failed attempts, or CSRF protection blocked the request).'
      );
    }
    throw new Error(`qBittorrent login failed (HTTP ${res.status}). Check your WebUI URL.`);
  }
  if (body !== 'Ok.' && !body.toLowerCase().startsWith('ok')) {
    throw new Error('Invalid qBittorrent username or password.');
  }

  const sid = extractSidFromHeaders(res.headers);
  if (sid) {
    sidByBaseUrl.set(baseUrl, sid);
  }
  return { ok: true, sid };
}

async function qbtAuthedRequest(config, path, options = {}, retried = false) {
  const baseUrl = normalizeQbtUrl(config?.url);
  const insecureTls = Boolean(config?.insecureTls);
  const res = await httpRequest(`${baseUrl}${path}`, {
    ...options,
    insecureTls,
    headers: baseHeaders(baseUrl, options.headers ?? {})
  });
  if ((res.status === 401 || res.status === 403) && !retried) {
    await qbtLogin(config);
    return qbtAuthedRequest(config, path, options, true);
  }
  return res;
}

export async function qbtTestConnection(config) {
  await qbtLogin(config);
  const [verRes, saveRes, catRes] = await Promise.all([
    qbtAuthedRequest(config, '/api/v2/app/version', { method: 'GET', timeoutMs: 8000 }),
    qbtAuthedRequest(config, '/api/v2/app/defaultSavePath', { method: 'GET', timeoutMs: 8000 }),
    qbtAuthedRequest(config, '/api/v2/torrents/categories', { method: 'GET', timeoutMs: 8000 })
  ]);
  if (!verRes.ok) {
    throw new Error(`Could not read qBittorrent version (HTTP ${verRes.status}).`);
  }
  let categories = {};
  if (catRes.ok) {
    try {
      categories = JSON.parse(catRes.body || '{}') || {};
    } catch {
      categories = {};
    }
  }
  return {
    version: (verRes.body ?? '').trim(),
    defaultSavePath: saveRes.ok ? (saveRes.body ?? '').trim() : '',
    categories: Object.keys(categories)
  };
}

export async function qbtGetTorrents(config, { filter = 'all', category = '' } = {}) {
  const params = new URLSearchParams();
  if (filter && filter !== 'all') params.set('filter', filter);
  if (category) params.set('category', category);
  params.set('sort', 'added_on');
  params.set('reverse', 'true');
  const res = await qbtAuthedRequest(config, `/api/v2/torrents/info?${params.toString()}`, {
    method: 'GET',
    timeoutMs: 10000
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch torrents (HTTP ${res.status}).`);
  }
  const list = await res.json();
  return Array.isArray(list) ? list.map(normalizeTorrent) : [];
}

export async function qbtGetCategories(config) {
  const res = await qbtAuthedRequest(config, '/api/v2/torrents/categories', {
    method: 'GET',
    timeoutMs: 8000
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data && typeof data === 'object' ? Object.keys(data) : [];
}

export async function qbtAddTorrent(
  config,
  { urls, category = '', savepath = '', paused = false, tags = 'kino' }
) {
  const urlList = Array.isArray(urls) ? urls.join('\n') : String(urls ?? '').trim();
  if (!urlList) throw new Error('No magnet link or torrent URL provided.');

  const boundary = `----KinoBoundary${Date.now().toString(36)}`;
  const fields = [['urls', urlList]];
  if (category) fields.push(['category', category]);
  if (savepath) {
    fields.push(['savepath', savepath]);
    fields.push(['autoTMM', 'false']);
  }
  if (tags) fields.push(['tags', tags]);
  if (paused) {
    fields.push(['paused', 'true']);
    fields.push(['stopped', 'true']);
  }

  const body =
    fields
      .map(
        ([name, value]) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      )
      .join('') + `--${boundary}--\r\n`;

  const res = await qbtAuthedRequest(config, '/api/v2/torrents/add', {
    method: 'POST',
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`
    },
    body,
    timeoutMs: 15000
  });

  if (!res.ok) {
    throw new Error(`qBittorrent rejected torrent (HTTP ${res.status}).`);
  }
  const text = (res.body ?? '').trim();
  if (text.toLowerCase().includes('fails')) {
    throw new Error('qBittorrent could not add this torrent link.');
  }
  return { ok: true };
}

export async function qbtPauseTorrents(config, hashes) {
  const list = Array.isArray(hashes) ? hashes.join('|') : String(hashes ?? '');
  if (!list) return;
  const form = new URLSearchParams({ hashes: list }).toString();
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  // qBittorrent v5.0+ renamed /pause -> /stop; fall back for v4.x.
  const res = await qbtAuthedRequest(config, '/api/v2/torrents/stop', {
    method: 'POST',
    headers,
    body: form
  });
  if (res.status === 404) {
    const legacy = await qbtAuthedRequest(config, '/api/v2/torrents/pause', {
      method: 'POST',
      headers,
      body: form
    });
    if (!legacy.ok) throw new Error(`Failed to pause torrent (HTTP ${legacy.status}).`);
    return;
  }
  if (!res.ok) throw new Error(`Failed to pause torrent (HTTP ${res.status}).`);
}

export async function qbtResumeTorrents(config, hashes) {
  const list = Array.isArray(hashes) ? hashes.join('|') : String(hashes ?? '');
  if (!list) return;
  const form = new URLSearchParams({ hashes: list }).toString();
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  // qBittorrent v5.0+ renamed /resume -> /start; fall back for v4.x.
  const res = await qbtAuthedRequest(config, '/api/v2/torrents/start', {
    method: 'POST',
    headers,
    body: form
  });
  if (res.status === 404) {
    const legacy = await qbtAuthedRequest(config, '/api/v2/torrents/resume', {
      method: 'POST',
      headers,
      body: form
    });
    if (!legacy.ok) throw new Error(`Failed to resume torrent (HTTP ${legacy.status}).`);
    return;
  }
  if (!res.ok) throw new Error(`Failed to resume torrent (HTTP ${res.status}).`);
}

export async function qbtDeleteTorrents(config, hashes, deleteFiles = false) {
  const list = Array.isArray(hashes) ? hashes.join('|') : String(hashes ?? '');
  if (!list) return;
  const form = new URLSearchParams({
    hashes: list,
    deleteFiles: deleteFiles ? 'true' : 'false'
  }).toString();
  const res = await qbtAuthedRequest(config, '/api/v2/torrents/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form
  });
  if (!res.ok) throw new Error(`Failed to remove torrent (HTTP ${res.status}).`);
}

const COMPLETED_STATES = new Set([
  'uploading',
  'pausedUP',
  'stoppedUP',
  'stalledUP',
  'queuedUP',
  'forcedUP',
  'checkingUP'
]);

const PAUSED_STATES = new Set(['pausedDL', 'pausedUP', 'stoppedDL', 'stoppedUP']);

const DOWNLOADING_STATES = new Set([
  'downloading',
  'metaDL',
  'forcedDL',
  'stalledDL',
  'queuedDL',
  'allocating',
  'checkingDL',
  'checkingResumeData'
]);

export function normalizeTorrent(t) {
  const state = String(t?.state ?? '');
  const progress = Math.max(0, Math.min(1, Number(t?.progress ?? 0)));
  const isCompleted = progress >= 0.9999 || COMPLETED_STATES.has(state);
  const isPaused = PAUSED_STATES.has(state);
  const isDownloading = !isCompleted && !isPaused && DOWNLOADING_STATES.has(state);
  return {
    hash: String(t?.hash ?? '').toLowerCase(),
    name: String(t?.name ?? 'Untitled'),
    state,
    statusLabel: torrentStateLabel(state),
    progress,
    size: Number(t?.total_size || t?.size || 0),
    downloaded: Number(t?.downloaded ?? 0),
    dlspeed: Number(t?.dlspeed ?? 0),
    upspeed: Number(t?.upspeed ?? 0),
    eta: Number(t?.eta ?? 8640000),
    seeds: Number(t?.num_seeds ?? 0),
    leechs: Number(t?.num_leechs ?? 0),
    category: String(t?.category ?? ''),
    tags: String(t?.tags ?? ''),
    savePath: String(t?.save_path ?? ''),
    contentPath: String(t?.content_path ?? ''),
    addedOn: Number(t?.added_on ?? 0),
    completionOn: Number(t?.completion_on ?? 0),
    ratio: Number(t?.ratio ?? 0),
    isCompleted,
    isPaused,
    isDownloading
  };
}

export function torrentStateLabel(state) {
  switch (state) {
    case 'downloading':
    case 'forcedDL':
      return 'Downloading';
    case 'metaDL':
      return 'Fetching metadata';
    case 'stalledDL':
      return 'Stalled';
    case 'queuedDL':
      return 'Queued';
    case 'pausedDL':
    case 'stoppedDL':
      return 'Paused';
    case 'uploading':
    case 'forcedUP':
      return 'Seeding';
    case 'stalledUP':
    case 'queuedUP':
      return 'Completed';
    case 'pausedUP':
    case 'stoppedUP':
      return 'Completed';
    case 'checkingDL':
    case 'checkingUP':
    case 'checkingResumeData':
      return 'Checking';
    case 'moving':
      return 'Moving';
    case 'error':
    case 'missingFiles':
      return 'Error';
    default:
      return state || 'Unknown';
  }
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const val = n / Math.pow(1024, i);
  return `${val >= 100 || i === 0 ? Math.round(val) : val.toFixed(1)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec) {
  const n = Number(bytesPerSec);
  if (!Number.isFinite(n) || n <= 0) return '0 B/s';
  return `${formatBytes(n)}/s`;
}

export function formatEta(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0 || s >= 8640000) return '∞';
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${Math.round(s % 60)}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}
