// Per-profile isolated watch progress, Continue Watching, My List, and watched
// state for local (Netflix-style) profiles sharing a single media server account.

const PROFILE_DATA_PREFIX = 'kino.profileData:';
const RECENT_SEARCHES_PREFIX = 'kino.recentSearches:';
const HIDDEN_NEXTUP_PREFIX = 'kino.hiddenNextUp:';
const MAX_PROGRESS_ITEMS = 80;
const MAX_FAVORITE_ITEMS = 200;

function dataKey(profileId) {
  return `${PROFILE_DATA_PREFIX}${profileId}`;
}

export function recentSearchesKey(profileId) {
  return `${RECENT_SEARCHES_PREFIX}${profileId}`;
}

export function hiddenNextUpKey(profileId) {
  return `${HIDDEN_NEXTUP_PREFIX}${profileId}`;
}

function emptyStore() {
  return { favorites: {}, progress: {} };
}

export function loadProfileData(profileId) {
  if (!profileId) return emptyStore();
  try {
    const raw = localStorage.getItem(dataKey(profileId));
    if (!raw) return emptyStore();
    const parsed = JSON.parse(raw);
    return {
      favorites: parsed?.favorites && typeof parsed.favorites === 'object' ? parsed.favorites : {},
      progress: parsed?.progress && typeof parsed.progress === 'object' ? parsed.progress : {}
    };
  } catch {
    return emptyStore();
  }
}

export function saveProfileData(profileId, store) {
  if (!profileId) return;
  try {
    localStorage.setItem(dataKey(profileId), JSON.stringify(store));
  } catch {
    /* storage unavailable or quota exceeded */
  }
}

export function clearProfileWatchHistory(profileId) {
  if (!profileId) return;
  const store = loadProfileData(profileId);
  store.progress = {};
  saveProfileData(profileId, store);
}

export function clearAllProfileStorage(profileId) {
  if (!profileId) return;
  try {
    localStorage.removeItem(dataKey(profileId));
    localStorage.removeItem(recentSearchesKey(profileId));
    localStorage.removeItem(hiddenNextUpKey(profileId));
    localStorage.removeItem(`jellyfin.prefs:${profileId}`);
  } catch {
    /* ignore */
  }
}

// Keep a compact, serializable snapshot of an item so Continue Watching and
// My List render with full artwork and metadata without re-fetching every card.
export function compactItemSnapshot(item) {
  if (!item?.Id) return null;
  return {
    Id: item.Id,
    Name: item.Name ?? '',
    Type: item.Type ?? 'Movie',
    SeriesId: item.SeriesId ?? null,
    SeriesName: item.SeriesName ?? null,
    SeasonId: item.SeasonId ?? null,
    ParentIndexNumber: item.ParentIndexNumber ?? null,
    IndexNumber: item.IndexNumber ?? null,
    ProductionYear: item.ProductionYear ?? null,
    CommunityRating: item.CommunityRating ?? null,
    OfficialRating: item.OfficialRating ?? null,
    RunTimeTicks: item.RunTimeTicks ?? 0,
    PrimaryImageAspectRatio: item.PrimaryImageAspectRatio ?? null,
    ImageTags: item.ImageTags ?? null,
    BackdropImageTags: item.BackdropImageTags ?? null,
    ParentBackdropImageTags: item.ParentBackdropImageTags ?? null,
    ParentBackdropItemId: item.ParentBackdropItemId ?? null,
    ParentThumbImageTag: item.ParentThumbImageTag ?? null,
    ParentThumbItemId: item.ParentThumbItemId ?? null,
    SeriesPrimaryImageTag: item.SeriesPrimaryImageTag ?? null,
    _plex: item._plex ?? undefined,
    _m3u: item._m3u ?? undefined
  };
}

function pruneMapByDate(map, limit, dateField) {
  const entries = Object.entries(map);
  if (entries.length <= limit) return map;
  entries.sort((a, b) => (Date.parse(b[1]?.[dateField] ?? '') || 0) - (Date.parse(a[1]?.[dateField] ?? '') || 0));
  return Object.fromEntries(entries.slice(0, limit));
}

export function setProfileFavorite(profileId, itemOrId, favorite) {
  const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.Id;
  if (!profileId || !id) return;
  const store = loadProfileData(profileId);
  if (favorite) {
    const snap = typeof itemOrId === 'object' ? compactItemSnapshot(itemOrId) : store.favorites[id]?.item;
    store.favorites[id] = {
      item: snap || { Id: id, Name: '' },
      addedAt: new Date().toISOString()
    };
    store.favorites = pruneMapByDate(store.favorites, MAX_FAVORITE_ITEMS, 'addedAt');
  } else {
    delete store.favorites[id];
  }
  saveProfileData(profileId, store);
}

export function setProfilePlayed(profileId, itemOrId, played) {
  const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.Id;
  if (!profileId || !id) return;
  const store = loadProfileData(profileId);
  const existing = store.progress[id];
  const snap =
    typeof itemOrId === 'object' ? compactItemSnapshot(itemOrId) : existing?.item;
  if (!played) {
    delete store.progress[id];
  } else {
    store.progress[id] = {
      item: snap || { Id: id, Name: '' },
      positionTicks: 0,
      durationTicks: snap?.RunTimeTicks || existing?.durationTicks || 0,
      played: true,
      lastPlayedDate: new Date().toISOString()
    };
    store.progress = pruneMapByDate(store.progress, MAX_PROGRESS_ITEMS, 'lastPlayedDate');
  }
  saveProfileData(profileId, store);
}

export function recordProfilePlayback(
  profileId,
  itemOrId,
  { positionTicks = 0, durationTicks = 0, completed = false } = {}
) {
  const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.Id;
  if (!profileId || !id) return;
  const store = loadProfileData(profileId);
  const existing = store.progress[id];
  const snap =
    typeof itemOrId === 'object' && itemOrId?.Id
      ? compactItemSnapshot(itemOrId)
      : existing?.item;
  const dur = durationTicks || snap?.RunTimeTicks || existing?.durationTicks || 0;
  const isCompleted = completed || (dur > 0 && positionTicks / dur >= 0.9);

  store.progress[id] = {
    item: snap || { Id: id, Name: '' },
    positionTicks: isCompleted ? 0 : Math.max(0, Math.floor(positionTicks)),
    durationTicks: dur,
    played: isCompleted ? true : Boolean(existing?.played),
    lastPlayedDate: new Date().toISOString()
  };
  store.progress = pruneMapByDate(store.progress, MAX_PROGRESS_ITEMS, 'lastPlayedDate');
  saveProfileData(profileId, store);
}

export function clearProfileItemProgress(profileId, itemOrId) {
  const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.Id;
  const seriesId =
    typeof itemOrId === 'object'
      ? itemOrId?.Type === 'Series'
        ? itemOrId.Id
        : itemOrId?.SeriesId
      : null;
  if (!profileId || !id) return;
  const store = loadProfileData(profileId);
  let changed = false;
  if (store.progress[id]) {
    delete store.progress[id];
    changed = true;
  }
  if (seriesId) {
    for (const [key, entry] of Object.entries(store.progress)) {
      const entryItem = entry?.item;
      if (
        entryItem?.Id === seriesId ||
        entryItem?.SeriesId === seriesId
      ) {
        delete store.progress[key];
        changed = true;
      }
    }
  }
  if (changed) saveProfileData(profileId, store);
}

export function getProfileContinueWatching(profileId) {
  const store = loadProfileData(profileId);
  const items = Object.values(store.progress)
    .filter((entry) => entry?.item?.Id && (entry.positionTicks > 0 || entry.played))
    .sort(
      (a, b) =>
        (Date.parse(b.lastPlayedDate ?? '') || 0) - (Date.parse(a.lastPlayedDate ?? '') || 0)
    )
    .map((entry) => ({
      ...entry.item,
      RunTimeTicks: entry.durationTicks || entry.item.RunTimeTicks || 0,
      UserData: {
        PlaybackPositionTicks: entry.positionTicks ?? 0,
        Played: Boolean(entry.played),
        IsFavorite: Boolean(store.favorites[entry.item.Id]),
        LastPlayedDate: entry.lastPlayedDate
      }
    }));

  // Deduplicate by series (preferring an Episode over a bare Series container).
  const byGroup = new Map();
  for (const item of items) {
    const key =
      item.Type === 'Series'
        ? `series:${item.Id}`
        : item.SeriesId
          ? `series:${item.SeriesId}`
          : `item:${item.Id}`;
    const existing = byGroup.get(key);
    if (!existing || (existing.Type === 'Series' && item.Type !== 'Series')) {
      byGroup.set(key, item);
    }
  }
  return [...byGroup.values()];
}

export function getProfileFavorites(profileId) {
  const store = loadProfileData(profileId);
  return Object.values(store.favorites)
    .filter((entry) => entry?.item?.Id)
    .sort((a, b) => (Date.parse(b.addedAt ?? '') || 0) - (Date.parse(a.addedAt ?? '') || 0))
    .map((entry) => {
      const prog = store.progress[entry.item.Id];
      return {
        ...entry.item,
        UserData: {
          PlaybackPositionTicks: prog?.positionTicks ?? 0,
          Played: Boolean(prog?.played),
          IsFavorite: true,
          LastPlayedDate: prog?.lastPlayedDate ?? null
        }
      };
    });
}

export function getProfileStats(profileId) {
  const store = loadProfileData(profileId);
  const watchingCount = Object.values(store.progress).filter(
    (entry) => entry?.item?.Id && (entry.positionTicks > 0 || entry.played)
  ).length;
  const favoriteCount = Object.keys(store.favorites).length;
  return { watchingCount, favoriteCount };
}

// Build a clean UserData object for an item under a local profile so the shared
// server account's watched/favorite/resume state never leaks into this profile.
export function localProfileUserData(profileId, itemId) {
  const store = loadProfileData(profileId);
  const prog = store.progress[itemId];
  const fav = Boolean(store.favorites[itemId]);
  return {
    PlaybackPositionTicks: prog?.positionTicks ?? 0,
    Played: Boolean(prog?.played),
    IsFavorite: fav,
    LastPlayedDate: prog?.lastPlayedDate ?? null
  };
}
