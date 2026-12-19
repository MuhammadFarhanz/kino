import { setFavorite, setPlayed } from './api.js';

const PREFS_KEY = 'jellyfin.prefs';
const DEFAULT_PREFS = {
  autoplayNext: true,
  reduceMotion: false,
  theme: 'lime',
  navLayout: 'sidebar',
  subSize: 'normal',
  subPosition: 'bottom',
  subBackground: 'shadow',
  preferredAudioLang: '',
  preferredSubtitleLang: '',
  subtitlePlugins: []
};

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? { ...DEFAULT_PREFS, ...JSON.parse(raw) } : { ...DEFAULT_PREFS };
  } catch {
    return { ...DEFAULT_PREFS };
  }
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

export function withUserData(item) {
  if (!item) return item;
  const patch = overrides[item.Id];
  if (!patch) return item;
  return { ...item, UserData: { ...(item.UserData ?? {}), ...patch } };
}

export function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(ui.prefs));
  } catch {
    /* storage unavailable */
  }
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
    await setFavorite(session, item.Id, next);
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
    await setPlayed(session, item.Id, next);
    ui.refresh++;
  } catch (err) {
    if (prev) overrides[item.Id] = prev;
    else delete overrides[item.Id];
    notify(`Could not update watched state: ${err?.message ?? err}`, 'error');
  }
}

// Called when the player closes so cards and rows reflect the new position.
export function recordProgress(itemId, { positionTicks = 0, completed = false, wasPlayed = false } = {}) {
  const prev = overrides[itemId] ?? {};
  overrides[itemId] = {
    ...prev,
    PlaybackPositionTicks: completed ? 0 : positionTicks,
    Played: completed ? true : (prev.Played ?? wasPlayed)
  };
  ui.refresh++;
}
