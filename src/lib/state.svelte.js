import { clearItemProgress, setFavorite, setPlayed } from './api.js';
import { hiddenNextUpKey, localProfileUserData } from './profileData.js';
import { profileIdOf } from './session.js';

export const HOME_SECTION_CATALOG = [
  {
    id: 'hero',
    label: 'Featured Banner',
    description: 'Random featured movies and shows at the top',
    defaultEnabled: true
  },
  {
    id: 'continue',
    label: 'Continue Watching',
    description: 'Movies and episodes you started or watched',
    defaultEnabled: true
  },
  {
    id: 'top-movies',
    label: 'Top Rated Movies',
    description: 'Highest-rated movies (7.8+)',
    defaultEnabled: true
  },
  {
    id: 'top-series',
    label: 'Top Rated Shows',
    description: 'Highest-rated TV shows (7.8+)',
    defaultEnabled: true
  },
  {
    id: 'collections',
    label: 'Collections',
    description: 'Box sets and movie collections',
    defaultEnabled: true
  },
  {
    id: 'mylist',
    label: 'My List',
    description: 'Your saved favorites',
    defaultEnabled: true
  },
  {
    id: 'latest',
    label: 'Recently Added',
    description: 'Newest additions to your library',
    defaultEnabled: true
  },
  {
    id: 'nextup',
    label: 'Next Up',
    description: 'Next unwatched episode for shows you watch',
    defaultEnabled: false
  }
];

export function defaultHomeSections() {
  return HOME_SECTION_CATALOG.map(({ id, defaultEnabled }) => ({ id, enabled: defaultEnabled }));
}

export function normalizeHomeSections(raw) {
  const validIds = new Set(HOME_SECTION_CATALOG.map((s) => s.id));
  const seen = new Set();
  const out = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || !validIds.has(entry.id) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push({ id: entry.id, enabled: Boolean(entry.enabled) });
    }
  }
  for (const def of HOME_SECTION_CATALOG) {
    if (!seen.has(def.id)) {
      out.push({ id: def.id, enabled: def.defaultEnabled });
    }
  }
  return out;
}

export const DEFAULT_SUB_SCALE = 0.6;
export const DEFAULT_SUB_POS = 85;
export const SUB_SCALE_PRESETS = { small: 0.5, normal: 0.6, large: 0.8, huge: 1.0 };
export const SUB_POS_PRESETS = { bottom: 85, raised: 75, high: 65 };

export function resolveSubScale(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0.3, Math.min(2.5, Math.round(value * 100) / 100));
  }
  return SUB_SCALE_PRESETS[value] ?? DEFAULT_SUB_SCALE;
}

export function resolveSubPos(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(100, Math.round(value)));
  }
  return SUB_POS_PRESETS[value] ?? DEFAULT_SUB_POS;
}

const PREFS_KEY = 'jellyfin.prefs';
const DEFAULT_PREFS = {
  autoplayNext: true,
  skipIntroMode: 'button',
  skipRecapMode: 'button',
  reduceMotion: false,
  hudMode: 'svelte',
  theme: 'mono',
  navLayout: 'sidebar',
  subSize: 'normal',
  subPosition: 'bottom',
  subBackground: 'shadow',
  preferredAudioLang: '',
  preferredSubtitleLang: '',
  subtitleIncludeLangs: [],
  subtitleExcludeLangs: [],
  subtitleExcludeHearingImpaired: false,
  subtitleExcludeForced: false,
  subtitleExcludeCommentary: false,
  subtitleIncludeKeywords: [],
  subtitleExcludeKeywords: [],
  subtitleDelays: {},
  subtitlePlugins: [],
  homeSections: defaultHomeSections()
};

let activePrefsKey = PREFS_KEY;

function loadPrefsFromKey(key) {
  try {
    const raw = localStorage.getItem(key) ?? localStorage.getItem(PREFS_KEY);
    const merged = raw ? { ...DEFAULT_PREFS, ...JSON.parse(raw) } : { ...DEFAULT_PREFS };
    merged.homeSections = normalizeHomeSections(merged.homeSections);
    if (!merged.subtitleDelays || typeof merged.subtitleDelays !== 'object' || Array.isArray(merged.subtitleDelays)) {
      merged.subtitleDelays = {};
    }
    return merged;
  } catch {
    return { ...DEFAULT_PREFS, homeSections: defaultHomeSections() };
  }
}

function loadPrefs() {
  return loadPrefsFromKey(PREFS_KEY);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export const ui = $state({
  route: { name: 'home' },
  history: [],
  detail: null,
  sidebarOpen: false,
  sidebarCollapsed: true,
  refresh: 0,
  prefs: loadPrefs(),
  toasts: [],
  focusSearchTick: 0
});

export const library = $state({
  views: [],
  loading: false,
  error: '',
  loadedFor: null
});

// Local, optimistic user-data changes (favorite / watched / progress). They are
// merged over server items so every card updates at once.
export const overrides = $state({});

let activeProfileContext = { profileId: '', isLocalProfile: false };

export function setActiveProfile(session) {
  activeProfileContext = {
    profileId: profileIdOf(session),
    isLocalProfile: Boolean(session?.isLocalProfile)
  };
}

export function withUserData(item) {
  if (!item) return item;
  const patch = overrides[item.Id];
  if (activeProfileContext.isLocalProfile && activeProfileContext.profileId) {
    const localData = localProfileUserData(activeProfileContext.profileId, item.Id);
    return {
      ...item,
      UserData: patch ? { ...localData, ...patch } : localData
    };
  }
  if (!patch) return item;
  return { ...item, UserData: { ...(item.UserData ?? {}), ...patch } };
}

export function savePrefs() {
  try {
    const serialized = JSON.stringify(ui.prefs);
    localStorage.setItem(activePrefsKey, serialized);
    // Keep legacy key synced so the separate HUD window always reads active profile skip prefs.
    if (activePrefsKey !== PREFS_KEY) {
      localStorage.setItem(PREFS_KEY, serialized);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('kino:prefs-updated'));
    }
  } catch {
    /* storage unavailable */
  }
}

export function loadProfilePrefs(profileId) {
  activePrefsKey = profileId ? `${PREFS_KEY}:${profileId}` : PREFS_KEY;
  ui.prefs = loadPrefsFromKey(activePrefsKey);
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(ui.prefs));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('kino:prefs-updated'));
    }
  } catch {
    /* ignore */
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== PREFS_KEY || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue);
      if (parsed?.subSize !== undefined) ui.prefs.subSize = parsed.subSize;
      if (parsed?.subPosition !== undefined) ui.prefs.subPosition = parsed.subPosition;
      if (parsed?.subtitleIncludeLangs !== undefined) ui.prefs.subtitleIncludeLangs = parsed.subtitleIncludeLangs;
      if (parsed?.subtitleExcludeLangs !== undefined) ui.prefs.subtitleExcludeLangs = parsed.subtitleExcludeLangs;
      if (parsed?.subtitleExcludeHearingImpaired !== undefined) ui.prefs.subtitleExcludeHearingImpaired = parsed.subtitleExcludeHearingImpaired;
      if (parsed?.subtitleExcludeForced !== undefined) ui.prefs.subtitleExcludeForced = parsed.subtitleExcludeForced;
      if (parsed?.subtitleExcludeCommentary !== undefined) ui.prefs.subtitleExcludeCommentary = parsed.subtitleExcludeCommentary;
      if (parsed?.subtitleIncludeKeywords !== undefined) ui.prefs.subtitleIncludeKeywords = parsed.subtitleIncludeKeywords;
      if (parsed?.subtitleExcludeKeywords !== undefined) ui.prefs.subtitleExcludeKeywords = parsed.subtitleExcludeKeywords;
      if (parsed?.subtitleDelays && typeof parsed.subtitleDelays === 'object') ui.prefs.subtitleDelays = parsed.subtitleDelays;
      if (activePrefsKey !== PREFS_KEY) {
        localStorage.setItem(activePrefsKey, JSON.stringify(ui.prefs));
      }
    } catch {
      /* ignore */
    }
  });
}

export function resetSessionState() {
  library.views = [];
  library.loading = false;
  library.error = '';
  library.loadedFor = null;
  for (const key of Object.keys(overrides)) {
    delete overrides[key];
  }
  ui.detail = null;
  ui.history = [];
  ui.route = { name: 'home' };
  ui.sidebarOpen = false;
  ui.refresh += 1;
}

// ----- Toasts ---------------------------------------------------------------

let toastSeq = 0;

export function dismissToast(id) {
  ui.toasts = ui.toasts.filter((entry) => entry.id !== id);
}

export function notify(message, tone = 'info') {
  if (!message) return;
  const id = ++toastSeq;
  ui.toasts = [...ui.toasts.slice(-3), { id, message, tone }];
  setTimeout(() => dismissToast(id), 4200);
}

// ----- Navigation -----------------------------------------------------------

function sameRoute(a, b) {
  if (!a || !b || a.name !== b.name) return false;
  if (a.name === 'library') return a.id === b.id;
  if (a.name === 'search') return (a.q ?? '') === (b.q ?? '');
  if (a.name === 'settings') return (a.tab ?? '') === (b.tab ?? '');
  return true;
}

export function navigate(route, { reset = false, replace = false } = {}) {
  const next = { ...route };
  if (reset) {
    ui.history = [];
  } else if (!replace && !sameRoute(ui.route, next)) {
    ui.history = [...ui.history, clone(ui.route)];
  }
  ui.route = next;
  ui.sidebarOpen = false;
}

export function back() {
  if (ui.history.length === 0) return false;
  const prev = ui.history[ui.history.length - 1];
  ui.history = ui.history.slice(0, -1);
  ui.route = prev;
  return true;
}

export function requestSearchFocus() {
  ui.focusSearchTick++;
}

// ----- Detail modal ---------------------------------------------------------

export function openDetail(item) {
  if (!item) return;
  ui.detail = item;
}

export function closeDetail() {
  ui.detail = null;
}

// ----- User data actions ----------------------------------------------------

export async function toggleFavorite(session, rawItem) {
  const item = withUserData(rawItem);
  const next = !item.UserData?.IsFavorite;
  const prev = overrides[item.Id] ? { ...overrides[item.Id] } : null;
  overrides[item.Id] = { ...(overrides[item.Id] ?? {}), IsFavorite: next };
  notify(
    next ? `Added “${item.Name}” to My List` : `Removed “${item.Name}” from My List`,
    'success'
  );
  if (next) ui.refresh++;
  try {
    await setFavorite(session, item.Id, next, rawItem);
  } catch (err) {
    if (prev) overrides[item.Id] = prev;
    else delete overrides[item.Id];
    notify(`Could not update My List: ${err?.message ?? err}`, 'error');
  }
}

export async function togglePlayed(session, rawItem) {
  const item = withUserData(rawItem);
  const next = !item.UserData?.Played;
  const prev = overrides[item.Id] ? { ...overrides[item.Id] } : null;
  overrides[item.Id] = {
    ...(overrides[item.Id] ?? {}),
    Played: next,
    PlaybackPositionTicks: next ? 0 : (overrides[item.Id]?.PlaybackPositionTicks ?? 0)
  };
  notify(next ? `Marked “${item.Name}” as watched` : `Marked “${item.Name}” as unwatched`, 'success');
  try {
    await setPlayed(session, item.Id, next, rawItem);
    ui.refresh++;
  } catch (err) {
    if (prev) overrides[item.Id] = prev;
    else delete overrides[item.Id];
    notify(`Could not update watched state: ${err?.message ?? err}`, 'error');
  }
}

export async function removeFromContinueWatching(session, rawItem) {
  const item = withUserData(rawItem);
  const prev = overrides[item.Id] ? { ...overrides[item.Id] } : null;
  overrides[item.Id] = {
    ...(overrides[item.Id] ?? {}),
    Played: false,
    PlaybackPositionTicks: 0
  };
  const label = item.Type === 'Episode' && item.SeriesName ? item.SeriesName : item.Name;
  notify(`Removed “${label}” from Continue Watching`, 'info');
  try {
    await clearItemProgress(session, item);
  } catch (err) {
    if (prev) overrides[item.Id] = prev;
    else delete overrides[item.Id];
    notify(`Could not remove item: ${err?.message ?? err}`, 'error');
    throw err;
  }
}

function nextUpStorageKey(profileKey) {
  return hiddenNextUpKey(profileKey);
}

export function loadHiddenNextUp(profileKey) {
  if (!profileKey) return new Set();
  try {
    const raw =
      localStorage.getItem(nextUpStorageKey(profileKey)) ??
      localStorage.getItem(`jellyfin.hiddenNextUp:${profileKey}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

export function hideNextUpSeries(profileKey, key) {
  if (!profileKey || !key) return new Set();
  const set = loadHiddenNextUp(profileKey);
  set.add(key);
  try {
    localStorage.setItem(nextUpStorageKey(profileKey), JSON.stringify([...set]));
  } catch {
    /* storage unavailable */
  }
  return set;
}

export function unhideNextUpSeries(profileKey, key) {
  if (!profileKey || !key) return;
  const set = loadHiddenNextUp(profileKey);
  if (!set.delete(key)) return;
  try {
    localStorage.setItem(nextUpStorageKey(profileKey), JSON.stringify([...set]));
  } catch {
    /* storage unavailable */
  }
}

// Called when the player closes so cards and rows reflect the new position.
export function recordProgress(
  itemId,
  { positionTicks = 0, completed = false, wasPlayed = false, refresh = true } = {}
) {
  const prev = overrides[itemId] ?? {};
  overrides[itemId] = {
    ...prev,
    PlaybackPositionTicks: completed ? 0 : positionTicks,
    Played: completed ? true : (prev.Played ?? wasPlayed),
    LastPlayedDate: new Date().toISOString()
  };
  if (refresh) ui.refresh++;
}
