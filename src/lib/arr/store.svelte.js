import { getLibraryPaths, triggerLibraryRefresh } from '../api.js';
import { notify, ui } from '../state.svelte.js';
import {
  qbtAddTorrent,
  qbtDeleteTorrents,
  qbtGetTorrents,
  qbtPauseTorrents,
  qbtResumeTorrents,
  qbtTestConnection
} from './qbittorrent.js';
import { extractInfoHash } from './releases.js';
import { searchReleases } from './indexers.js';
import {
  SUPPORTED_INDEXER_PROTOCOLS,
  defaultConfiguredIndexers
} from './indexerCatalog.js';
import { buildLibraryIndex, findInLibrary } from './libraryMatch.js';

const CONFIG_KEY = 'kino.arr.config';
const WANTED_KEY = 'kino.arr.wanted';
const TRACKED_KEY = 'kino.arr.tracked';

let activeSession = null;
let autoDetectAttemptedKey = '';

function hasKinoTag(torrent) {
  return String(torrent?.tags ?? '')
    .split(',')
    .some((tag) => tag.trim().toLowerCase() === 'kino');
}

export const DISCOVER_SHELF_CATALOG = [
  { id: 'top-movies', title: 'Top Rated Movies', type: 'movie', catalog: 'imdbRating', genre: '', defaultEnabled: true },
  { id: 'top-tv', title: 'Top Rated TV Series', type: 'series', catalog: 'imdbRating', genre: '', defaultEnabled: true },
  { id: 'trending-movies', title: 'Trending Movies', type: 'movie', catalog: 'top', genre: '', defaultEnabled: true },
  { id: 'popular-anime', title: 'Popular Anime', type: 'anime', catalog: 'bypopularity', genre: '', defaultEnabled: true },
  { id: 'airing-anime', title: 'Airing Anime', type: 'anime', catalog: 'airing', genre: '', defaultEnabled: false },
  { id: 'trending-tv', title: 'Trending TV Shows', type: 'series', catalog: 'top', genre: '', defaultEnabled: false },
  { id: 'scifi-tv', title: 'Sci-Fi & Fantasy Series', type: 'series', catalog: 'top', genre: 'Sci-Fi', defaultEnabled: false },
  { id: 'new-tv', title: 'New & Recent TV Shows', type: 'series', catalog: 'year', genre: '', defaultEnabled: false },
  { id: 'crime-tv', title: 'Crime & Thriller TV', type: 'series', catalog: 'top', genre: 'Crime', defaultEnabled: false },
  { id: 'action-movies', title: 'Action Movies', type: 'movie', catalog: 'top', genre: 'Action', defaultEnabled: false }
];

export function defaultDiscoverShelves() {
  return DISCOVER_SHELF_CATALOG.map(({ id, defaultEnabled }) => ({ id, enabled: defaultEnabled }));
}

export function normalizeDiscoverShelves(raw) {
  const valid = new Set(DISCOVER_SHELF_CATALOG.map((s) => s.id));
  const seen = new Set();
  const out = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || !valid.has(entry.id) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push({ id: entry.id, enabled: Boolean(entry.enabled) });
    }
  }
  for (const def of DISCOVER_SHELF_CATALOG) {
    if (!seen.has(def.id)) {
      out.push({ id: def.id, enabled: def.defaultEnabled });
    }
  }
  return out;
}

export const DEFAULT_ARR_CONFIG = {
  // qBittorrent connection
  url: '',
  username: '',
  password: '',
  insecureTls: false,
  movieCategory: 'movies',
  tvCategory: 'tv',
  movieSavePath: '',
  tvSavePath: '',
  autoStart: true,

  // Quality preferences
  preferredQuality: '1080p', // '2160p' | '1080p' | '720p' | 'any'
  preferHevc: false,
  minSeeders: 3,
  maxSizeGb: 0,

  // User-configured indexers (Torznab / Prowlarr / UNIT3D / RSS / HTML / JSON)
  indexers: defaultConfiguredIndexers(),

  // Saved remote Indexer Directory URL (JSON preset URL or GitHub Cardigann repo)
  directoryUrl: '',

  // Optional TMDB API key
  tmdbApiKey: '',

  // Discover row customization
  discoverShelves: defaultDiscoverShelves(),

  // Automation
  autoRefreshLibrary: true,
  autoGrabWanted: false
};

function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore quota errors */
  }
}

function migrateIndexers(saved) {
  if (Array.isArray(saved?.indexers)) {
    return saved.indexers.filter((idx) => {
      const proto = idx?.protocol || (idx?.kind === 'rss' ? 'rss' : 'torznab');
      return SUPPORTED_INDEXER_PROTOCOLS.has(proto);
    });
  }
  const base = defaultConfiguredIndexers();
  // Preserve any previously added custom/Torznab indexers
  if (Array.isArray(saved?.torznabIndexers)) {
    for (const old of saved.torznabIndexers) {
      if (!old?.url) continue;
      base.push({
        id: old.id || `custom-${Date.now().toString(36)}`,
        definitionId: old.kind === 'rss' ? 'custom-rss' : 'torznab',
        name: old.name || 'Custom Indexer',
        privacy: 'private',
        protocol: old.kind === 'rss' ? 'rss' : 'torznab',
        categories: ['Movies', 'TV', 'Anime'],
        url: old.url,
        apiKey: old.apiKey || '',
        cookie: old.cookie || '',
        enabled: old.enabled !== false
      });
    }
  }
  return base;
}

function loadConfig() {
  const saved = readStorage(CONFIG_KEY, null);
  if (!saved || typeof saved !== 'object') {
    return {
      ...DEFAULT_ARR_CONFIG,
      indexers: defaultConfiguredIndexers(),
      discoverShelves: defaultDiscoverShelves()
    };
  }
  return {
    ...DEFAULT_ARR_CONFIG,
    ...saved,
    indexers: migrateIndexers(saved),
    discoverShelves: normalizeDiscoverShelves(saved.discoverShelves)
  };
}

function loadWanted() {
  const saved = readStorage(WANTED_KEY, []);
  return Array.isArray(saved) ? saved : [];
}

function loadTracked() {
  const saved = readStorage(TRACKED_KEY, {});
  return saved && typeof saved === 'object' ? saved : {};
}

export const arr = $state({
  config: loadConfig(),
  wanted: loadWanted(),
  // Map of infoHash -> { title, type, mediaId, completedNotified }
  tracked: loadTracked(),
  torrents: [],
  torrentsLoading: false,
  torrentsError: '',
  qbtConnected: false,
  qbtVersion: '',
  qbtCategories: [],
  libraryIndex: null,
  libraryIndexSessionKey: ''
});

export function isQbtConfigured() {
  return Boolean(String(arr.config.url ?? '').trim());
}

export function saveArrConfig(patch = null) {
  if (patch && typeof patch === 'object') {
    arr.config = { ...arr.config, ...patch };
  }
  writeStorage(CONFIG_KEY, arr.config);
}

export function saveWantedList() {
  writeStorage(WANTED_KEY, arr.wanted);
}

function saveTracked() {
  writeStorage(TRACKED_KEY, arr.tracked);
}

export function isWanted(mediaId) {
  if (!mediaId) return false;
  return arr.wanted.some((w) => w.id === mediaId || (w.imdbId && w.imdbId === mediaId));
}

export function addToWanted(media) {
  if (!media?.id) return;
  if (isWanted(media.id)) return;
  arr.wanted = [
    {
      id: media.id,
      anilistId: media.anilistId || '',
      malId: media.malId || '',
      imdbId: media.imdbId || '',
      tmdbId: media.tmdbId || '',
      type: media.type === 'series' ? 'series' : 'movie',
      isAnime: Boolean(media.isAnime),
      title: media.title || 'Untitled',
      year: media.year ?? null,
      poster: media.poster || '',
      backdrop: media.backdrop || '',
      rating: media.rating ?? null,
      overview: media.overview || '',
      addedAt: Date.now(),
      lastCheckedAt: 0,
      lastGrabbedTitle: ''
    },
    ...arr.wanted
  ];
  saveWantedList();
}

export function removeFromWanted(mediaId) {
  arr.wanted = arr.wanted.filter((w) => w.id !== mediaId && w.imdbId !== mediaId);
  saveWantedList();
}

export function toggleWanted(media) {
  if (isWanted(media?.id)) {
    removeFromWanted(media.id);
    notify(`Removed "${media.title}" from Wanted`, 'info');
    return false;
  }
  addToWanted(media);
  notify(`Monitoring "${media.title}" in Wanted`, 'success');
  return true;
}

export async function autoDetectSavePaths(session = null, { force = false } = {}) {
  const effSession = session || activeSession;
  if (!effSession || effSession.type === 'm3u') return { moviePath: '', tvPath: '' };
  const key = `${effSession.server}|${effSession.userId}`;
  if (!force) {
    if (arr.config.movieSavePath?.trim() && arr.config.tvSavePath?.trim()) {
      return { moviePath: arr.config.movieSavePath, tvPath: arr.config.tvSavePath };
    }
    if (autoDetectAttemptedKey === key) {
      return { moviePath: arr.config.movieSavePath || '', tvPath: arr.config.tvSavePath || '' };
    }
  }
  autoDetectAttemptedKey = key;
  try {
    const detected = await getLibraryPaths(effSession);
    const patch = {};
    if (detected.moviePath && (force || !arr.config.movieSavePath?.trim())) {
      patch.movieSavePath = detected.moviePath;
    }
    if (detected.tvPath && (force || !arr.config.tvSavePath?.trim())) {
      patch.tvSavePath = detected.tvPath;
    }
    if (Object.keys(patch).length > 0) {
      saveArrConfig(patch);
    }
    return detected;
  } catch {
    return { moviePath: '', tvPath: '' };
  }
}

export async function ensureLibraryIndex(session, { force = false } = {}) {
  if (session) {
    activeSession = session;
    autoDetectSavePaths(session);
  }
  const key = session ? `${session.server}|${session.userId}` : '';
  if (!key) {
    arr.libraryIndex = null;
    arr.libraryIndexSessionKey = '';
    return null;
  }
  if (
    !force &&
    arr.libraryIndex &&
    arr.libraryIndexSessionKey === key &&
    Date.now() - arr.libraryIndex.loadedAt < 120_000
  ) {
    return arr.libraryIndex;
  }
  const index = await buildLibraryIndex(session);
  arr.libraryIndex = index;
  arr.libraryIndexSessionKey = key;
  return index;
}

export function matchInLibrary(media) {
  return findInLibrary(arr.libraryIndex, media);
}

export async function testQbt() {
  const info = await qbtTestConnection(arr.config);
  arr.qbtConnected = true;
  arr.qbtVersion = info.version;
  arr.qbtCategories = info.categories;
  return info;
}

export async function refreshTorrents({ silent = false, session = null } = {}) {
  if (session) {
    activeSession = session;
    autoDetectSavePaths(session);
  }
  const effSession = session || activeSession;

  if (!isQbtConfigured()) {
    arr.torrents = [];
    arr.qbtConnected = false;
    arr.torrentsError = '';
    return [];
  }
  if (!silent) {
    arr.torrentsLoading = true;
  }
  try {
    const list = await qbtGetTorrents(arr.config);
    arr.torrents = list;
    arr.qbtConnected = true;
    arr.torrentsError = '';

    // Check if any Kino-tracked or kino-tagged download just completed -> auto-refresh media server library.
    const needsScanSession = Boolean(arr.config.autoRefreshLibrary);
    const canScanNow = !needsScanSession || Boolean(effSession);
    let newlyCompleted = [];
    let trackedChanged = false;

    for (const t of list) {
      if (!t.hash) continue;
      let entry = arr.tracked[t.hash];

      // Auto-register any torrent tagged "kino" (e.g. .torrent URLs without infoHash or manual magnets).
      if (!entry && hasKinoTag(t)) {
        entry = {
          title: t.name,
          type: t.category === arr.config.tvCategory ? 'series' : 'movie',
          mediaId: '',
          addedAt: Date.now(),
          // If it was already completed before Kino tracked it, don't spam notifications on startup.
          completedNotified: Boolean(t.isCompleted)
        };
        arr.tracked[t.hash] = entry;
        trackedChanged = true;
      }

      if (entry && t.isCompleted && !entry.completedNotified && canScanNow) {
        entry.completedNotified = true;
        trackedChanged = true;
        newlyCompleted.push(entry.title || t.name);
      }
    }
    if (trackedChanged) {
      arr.tracked = { ...arr.tracked };
      saveTracked();
    }
    if (newlyCompleted.length > 0) {
      const label =
        newlyCompleted.length === 1
          ? `Download complete: ${newlyCompleted[0]}`
          : `${newlyCompleted.length} downloads completed`;
      if (arr.config.autoRefreshLibrary && effSession && effSession.type !== 'm3u') {
        notify(`${label} — scanning library…`, 'success');
        triggerLibraryRefresh(effSession)
          .then(() => {
            arr.libraryIndex = null;
            // Give Jellyfin/Emby/Plex a few seconds to index the new file, then refresh views & badges.
            setTimeout(() => {
              ui.refresh++;
              ensureLibraryIndex(effSession, { force: true }).catch(() => {});
            }, 3000);
            setTimeout(() => {
              ui.refresh++;
              ensureLibraryIndex(effSession, { force: true }).catch(() => {});
            }, 10000);
          })
          .catch((err) => {
            notify(
              `Library auto-scan failed: ${err?.message ?? err} (requires admin account)`,
              'error'
            );
          });
      } else {
        notify(label, 'success');
      }
    }
    return list;
  } catch (err) {
    arr.qbtConnected = false;
    if (!silent) {
      arr.torrentsError = String(err?.message ?? err);
    }
    return arr.torrents;
  } finally {
    arr.torrentsLoading = false;
  }
}

export async function grabRelease(release, media = null) {
  if (!isQbtConfigured()) {
    throw new Error('Connect qBittorrent in Settings first.');
  }
  const url = release?.magnetUrl || release?.downloadUrl;
  if (!url) throw new Error('Release has no magnet or download link.');

  const isSeries = media?.type === 'series';
  if ((!arr.config.movieSavePath?.trim() || !arr.config.tvSavePath?.trim()) && activeSession) {
    await autoDetectSavePaths(activeSession);
  }
  const category = isSeries ? arr.config.tvCategory : arr.config.movieCategory;
  const savepath = isSeries ? arr.config.tvSavePath : arr.config.movieSavePath;

  await qbtAddTorrent(arr.config, {
    urls: url,
    category: String(category ?? '').trim(),
    savepath: String(savepath ?? '').trim(),
    paused: arr.config.autoStart === false,
    tags: 'kino'
  });

  const hash = String(release?.infoHash || extractInfoHash(url) || '').toLowerCase();
  if (hash) {
    arr.tracked = {
      ...arr.tracked,
      [hash]: {
        title: media?.title || release.title,
        type: media?.type || 'movie',
        mediaId: media?.id || '',
        addedAt: Date.now(),
        completedNotified: false
      }
    };
    saveTracked();
  }

  if (media?.id) {
    const idx = arr.wanted.findIndex((w) => w.id === media.id || (w.imdbId && w.imdbId === media.imdbId));
    if (idx >= 0) {
      arr.wanted[idx] = {
        ...arr.wanted[idx],
        lastCheckedAt: Date.now(),
        lastGrabbedTitle: release.title
      };
      arr.wanted = [...arr.wanted];
      saveWantedList();
    }
  }

  // Trigger an immediate refresh of the download list
  refreshTorrents({ silent: true });
}

export async function autoGrabMedia(media, options = {}) {
  const { releases, errors } = await searchReleases(media, arr.config, options);
  const viable = releases.filter((r) => r.seeders >= Number(arr.config.minSeeders ?? 0) || releases.length === 1);
  const best = viable[0] ?? releases[0];
  if (!best) {
    throw new Error(
      errors.length > 0
        ? `No releases found (${errors[0]})`
        : `No torrents found for "${media?.title}"`
    );
  }
  await grabRelease(best, media);
  return best;
}

export async function addManualMagnet(magnetOrUrl, { type = 'movie' } = {}) {
  if (!isQbtConfigured()) {
    throw new Error('Connect qBittorrent in Settings first.');
  }
  if ((!arr.config.movieSavePath?.trim() || !arr.config.tvSavePath?.trim()) && activeSession) {
    await autoDetectSavePaths(activeSession);
  }
  const category = type === 'series' ? arr.config.tvCategory : arr.config.movieCategory;
  const savepath = type === 'series' ? arr.config.tvSavePath : arr.config.movieSavePath;
  await qbtAddTorrent(arr.config, {
    urls: magnetOrUrl,
    category: String(category ?? '').trim(),
    savepath: String(savepath ?? '').trim(),
    paused: arr.config.autoStart === false,
    tags: 'kino'
  });
  const hash = extractInfoHash(magnetOrUrl);
  if (hash) {
    arr.tracked = {
      ...arr.tracked,
      [hash.toLowerCase()]: {
        title: 'Manual torrent',
        type,
        mediaId: '',
        addedAt: Date.now(),
        completedNotified: false
      }
    };
    saveTracked();
  }
  await refreshTorrents({ silent: true });
}

export async function pauseTorrent(hash) {
  await qbtPauseTorrents(arr.config, hash);
  await refreshTorrents({ silent: true });
}

export async function resumeTorrent(hash) {
  await qbtResumeTorrents(arr.config, hash);
  await refreshTorrents({ silent: true });
}

export async function removeTorrent(hash, deleteFiles = false) {
  await qbtDeleteTorrents(arr.config, hash, deleteFiles);
  if (arr.tracked[hash]) {
    const next = { ...arr.tracked };
    delete next[hash];
    arr.tracked = next;
    saveTracked();
  }
  await refreshTorrents({ silent: true });
}
