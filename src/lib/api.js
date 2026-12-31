import * as jellyfin from './providers/jellyfin.js';
import * as plex from './providers/plex.js';
import * as m3u from './providers/m3u.js';
import { profileIdOf } from './session.js';
import {
  clearProfileItemProgress,
  getProfileContinueWatching,
  getProfileFavorites,
  recordProfilePlayback,
  setProfileFavorite,
  setProfilePlayed
} from './profileData.js';

export const CLIENT_NAME = 'Kino';
export const CLIENT_VERSION = '1.1.4';

const CLIENT = { name: CLIENT_NAME, version: CLIENT_VERSION };

function kindOf(session) {
  return session?.type || 'jellyfin';
}

function isLocal(session) {
  return Boolean(session?.isLocalProfile);
}

export function login(serverInput, username = '', password = '', options = {}) {
  const type = options?.type || 'jellyfin';
  if (type === 'plex') {
    return plex.login(CLIENT, serverInput, username, password, options?.token ?? '');
  }
  if (type === 'm3u') {
    return m3u.login(serverInput, username || options?.label || '');
  }
  return jellyfin.login(CLIENT, serverInput, username, password, type === 'emby' ? 'emby' : 'jellyfin');
}

export function getViews(session) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getViews(CLIENT, session);
  if (kind === 'm3u') return m3u.getViews(session);
  return jellyfin.getViews(CLIENT, session);
}

export function getPublicUsers(session) {
  const kind = kindOf(session);
  if (kind === 'plex' || kind === 'm3u') return Promise.resolve([]);
  return jellyfin.getPublicUsers(CLIENT, session);
}

export function getItems(session, parentId, options = {}) {
  if (isLocal(session) && options?.filters === 'IsFavorite') {
    const items = getProfileFavorites(profileIdOf(session));
    const limit = typeof options.limit === 'number' ? options.limit : items.length;
    return Promise.resolve({ Items: items.slice(0, limit) });
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getItems(CLIENT, session, parentId, options);
  if (kind === 'm3u') return m3u.getItems(session, parentId, options);
  return jellyfin.getItems(CLIENT, session, parentId, options);
}

export function getItem(session, itemId) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getItem(CLIENT, session, itemId);
  if (kind === 'm3u') return m3u.getItem(session, itemId);
  return jellyfin.getItem(CLIENT, session, itemId);
}

export function getResumeItems(session, limit = 30) {
  if (isLocal(session)) {
    return Promise.resolve({ Items: getProfileContinueWatching(profileIdOf(session)).slice(0, limit) });
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getResumeItems(CLIENT, session, limit);
  if (kind === 'm3u') return m3u.getResumeItems(session, limit);
  return jellyfin.getResumeItems(CLIENT, session, limit);
}

export function getPlayedItems(session, limit = 30) {
  if (isLocal(session)) {
    return Promise.resolve({ Items: [] });
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getPlayedItems(CLIENT, session, limit);
  if (kind === 'm3u') return m3u.getPlayedItems(session, limit);
  return jellyfin.getPlayedItems(CLIENT, session, limit);
}

export function getRandomFeatured(session, limit = 20) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getRandomFeatured(CLIENT, session, limit);
  if (kind === 'm3u') return m3u.getRandomFeatured(session, limit);
  return jellyfin.getRandomFeatured(CLIENT, session, limit);
}

export function getNextUp(session, limit = 16) {
  if (isLocal(session)) {
    return Promise.resolve({ Items: [] });
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getNextUp(CLIENT, session, limit);
  if (kind === 'm3u') return m3u.getNextUp(session, limit);
  return jellyfin.getNextUp(CLIENT, session, limit);
}

export function getLatestItems(session, limit = 20) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getLatestItems(CLIENT, session, limit);
  if (kind === 'm3u') return m3u.getLatestItems(session, limit);
  return jellyfin.getLatestItems(CLIENT, session, limit);
}

export function getItemCounts(session) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getItemCounts(CLIENT, session);
  if (kind === 'm3u') return m3u.getItemCounts(session);
  return jellyfin.getItemCounts(CLIENT, session);
}

export function getSimilar(session, itemId, limit = 12) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getSimilar(CLIENT, session, itemId, limit);
  if (kind === 'm3u') return m3u.getSimilar(session, itemId, limit);
  return jellyfin.getSimilar(CLIENT, session, itemId, limit);
}

export function getSeasons(session, seriesId) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getSeasons(CLIENT, session, seriesId);
  if (kind === 'm3u') return m3u.getSeasons(session, seriesId);
  return jellyfin.getSeasons(CLIENT, session, seriesId);
}

export function getEpisodes(session, seriesId, seasonId = null) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getEpisodes(CLIENT, session, seriesId, seasonId);
  if (kind === 'm3u') return m3u.getEpisodes(session, seriesId, seasonId);
  return jellyfin.getEpisodes(CLIENT, session, seriesId, seasonId);
}

export function getSeriesEpisodes(session, seriesId) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getSeriesEpisodes(CLIENT, session, seriesId);
  if (kind === 'm3u') return m3u.getSeriesEpisodes(session, seriesId);
  return jellyfin.getSeriesEpisodes(CLIENT, session, seriesId);
}

export function getMediaSegments(session, itemId, timeoutMs = 2500) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getMediaSegments(CLIENT, session, itemId);
  if (kind === 'm3u') return m3u.getMediaSegments(session, itemId);
  return jellyfin.getMediaSegments(CLIENT, session, itemId, timeoutMs);
}

export function getIntroSkipperStatus(session) {
  if (kindOf(session) !== 'jellyfin') return Promise.resolve({ supported: false, installed: false });
  return jellyfin.getIntroSkipperStatus(CLIENT, session);
}

export function getIntroSkipperScanStatus(session) {
  if (kindOf(session) !== 'jellyfin') return Promise.resolve(null);
  return jellyfin.getIntroSkipperScanStatus(CLIENT, session);
}

export function installIntroSkipper(session) {
  if (kindOf(session) !== 'jellyfin') {
    return Promise.reject(new Error('Intro Skipper setup is only available for Jellyfin servers.'));
  }
  return jellyfin.installIntroSkipper(CLIENT, session);
}

export function restartJellyfinServer(session) {
  if (kindOf(session) !== 'jellyfin') {
    return Promise.reject(new Error('Server restart is only available for Jellyfin servers.'));
  }
  return jellyfin.restartServer(CLIENT, session);
}

export function runIntroSkipperScan(session) {
  if (kindOf(session) !== 'jellyfin') {
    return Promise.reject(new Error('Segment scan is only available for Jellyfin servers.'));
  }
  return jellyfin.runIntroSkipperScan(CLIENT, session);
}

export function getFilters(session, parentId = '', includeItemTypes = 'Movie,Series') {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getFilters(CLIENT, session, parentId, includeItemTypes);
  if (kind === 'm3u') return m3u.getFilters(session, parentId, includeItemTypes);
  return jellyfin.getFilters(CLIENT, session, parentId, includeItemTypes);
}

export function sortResumeByNewest(items) {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? items : [];
  return items
    .map((item, index) => ({
      item,
      index,
      playedAt: Date.parse(item?.UserData?.LastPlayedDate ?? '') || 0
    }))
    .sort((a, b) => b.playedAt - a.playedAt || a.index - b.index)
    .map((entry) => entry.item);
}

function continueWatchingGroupKey(item) {
  if (!item?.Id) return '';
  if (item.Type === 'Series') return `series:${item.Id}`;
  if (item.SeriesId) return `series:${item.SeriesId}`;
  return `item:${item.Id}`;
}

export function mergeContinueWatching(resumeItems, playedItems) {
  const candidates = [];
  const addList = (list, fromResume) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item?.Id) continue;
      const inProgress = fromResume || (item?.UserData?.PlaybackPositionTicks ?? 0) > 0;
      const isSeriesContainer = item.Type === 'Series';
      candidates.push({
        item,
        groupKey: continueWatchingGroupKey(item),
        playedAt: Date.parse(item?.UserData?.LastPlayedDate ?? '') || 0,
        inProgress: inProgress ? 1 : 0,
        notContainer: isSeriesContainer ? 0 : 1,
        order: candidates.length
      });
    }
  };
  addList(resumeItems, true);
  addList(playedItems, false);

  candidates.sort(
    (a, b) =>
      b.playedAt - a.playedAt ||
      b.inProgress - a.inProgress ||
      b.notContainer - a.notContainer ||
      a.order - b.order
  );

  // Deduplicate by series so a show never appears twice (e.g., multiple episodes
  // or both the Series container and one of its Episodes). Prefer an Episode over
  // a bare Series container even if the container carries a newer timestamp.
  const bestByGroup = new Map();
  for (const c of candidates) {
    const existing = bestByGroup.get(c.groupKey);
    if (!existing) {
      bestByGroup.set(c.groupKey, c);
    } else if (existing.notContainer === 0 && c.notContainer === 1) {
      bestByGroup.set(c.groupKey, {
        ...c,
        playedAt: Math.max(existing.playedAt, c.playedAt)
      });
    }
  }

  return [...bestByGroup.values()]
    .sort((a, b) => b.playedAt - a.playedAt || a.order - b.order)
    .map((entry) => entry.item);
}

export async function getHomeData(session) {
  const [resumeRes, playedRes, nextUpRes, latestRes, featuredRes, countsRes] =
    await Promise.allSettled([
      getResumeItems(session),
      getPlayedItems(session),
      getNextUp(session),
      getLatestItems(session),
      getRandomFeatured(session),
      getItemCounts(session)
    ]);

  const resumeItems = resumeRes.status === 'fulfilled' ? (resumeRes.value?.Items ?? []) : [];
  const playedItems = playedRes.status === 'fulfilled' ? (playedRes.value?.Items ?? []) : [];

  return {
    resume: mergeContinueWatching(resumeItems, playedItems),
    nextUp: nextUpRes.status === 'fulfilled' ? (nextUpRes.value?.Items ?? []) : [],
    latest:
      latestRes.status === 'fulfilled' && Array.isArray(latestRes.value) ? latestRes.value : [],
    featured: featuredRes.status === 'fulfilled' ? (featuredRes.value?.Items ?? []) : [],
    counts: countsRes.status === 'fulfilled' ? countsRes.value : null
  };
}

// Extra discovery rows for the home screen. Each request fails on its own so a
// missing library or an older server never takes the whole home page down.
export async function getHomeExtraRows(session) {
  const common = { recursive: true };
  const TOP_RATED_MIN = 7.8;
  const TOP_RATED_LIMIT = 60;
  const tasks = [
    getItems(session, '', {
      ...common,
      includeItemTypes: 'Movie',
      sortBy: 'CommunityRating',
      sortOrder: 'Descending',
      minCommunityRating: TOP_RATED_MIN,
      limit: TOP_RATED_LIMIT
    }).then((data) => ({
      id: 'top-movies',
      title: 'Top Rated Movies',
      items: (data?.Items ?? []).filter((item) => (item.CommunityRating ?? 0) >= TOP_RATED_MIN)
    })),
    getItems(session, '', {
      ...common,
      includeItemTypes: 'Series',
      sortBy: 'CommunityRating',
      sortOrder: 'Descending',
      minCommunityRating: TOP_RATED_MIN,
      limit: TOP_RATED_LIMIT
    }).then((data) => ({
      id: 'top-series',
      title: 'Top Rated Shows',
      items: (data?.Items ?? []).filter((item) => (item.CommunityRating ?? 0) >= TOP_RATED_MIN)
    })),
    getItems(session, '', {
      ...common,
      includeItemTypes: 'BoxSet',
      sortBy: 'SortName',
      sortOrder: 'Ascending',
      limit: 16
    }).then((data) => ({
      id: 'collections',
      title: 'Collections',
      items: data?.Items ?? []
    })),
    getItems(session, '', {
      ...common,
      includeItemTypes: 'Movie,Series',
      sortBy: 'DateCreated',
      sortOrder: 'Descending',
      limit: 16,
      filters: 'IsFavorite'
    }).then((data) => ({
      id: 'mylist',
      title: 'My List',
      items: data?.Items ?? []
    }))
  ];

  const results = await Promise.allSettled(tasks);
  return results
    .filter((entry) => entry.status === 'fulfilled' && entry.value.items.length > 0)
    .map((entry) => entry.value);
}

export function searchItems(session, term, limit = 48) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.searchItems(CLIENT, session, term, limit);
  if (kind === 'm3u') return m3u.searchItems(session, term, limit);
  return jellyfin.searchItems(CLIENT, session, term, limit);
}

export function setFavorite(session, itemId, favorite, item = null) {
  if (isLocal(session)) {
    setProfileFavorite(profileIdOf(session), item ?? itemId, favorite);
    return Promise.resolve({ IsFavorite: Boolean(favorite) });
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.setFavorite(CLIENT, session, itemId, favorite);
  if (kind === 'm3u') return m3u.setFavorite(session, itemId, favorite);
  return jellyfin.setFavorite(CLIENT, session, itemId, favorite);
}

export function setPlayed(session, itemId, played, item = null) {
  if (isLocal(session)) {
    setProfilePlayed(profileIdOf(session), item ?? itemId, played);
    return Promise.resolve({ Played: Boolean(played) });
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.setPlayed(CLIENT, session, itemId, played);
  if (kind === 'm3u') return m3u.setPlayed(session, itemId, played);
  return jellyfin.setPlayed(CLIENT, session, itemId, played);
}

// Reset playback position and watched state so an item is cleared from Continue Watching.
export async function clearItemProgress(session, item) {
  if (!item?.Id) return;
  if (isLocal(session)) {
    clearProfileItemProgress(profileIdOf(session), item);
    return;
  }
  if (!item.UserData?.Played && (item.UserData?.PlaybackPositionTicks ?? 0) > 0) {
    await setPlayed(session, item.Id, true);
  }
  await setPlayed(session, item.Id, false);
}

export function imageUrl(session, item, maxWidth = 240, maxHeight = 360) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.imageUrl(session, item, maxWidth, maxHeight);
  if (kind === 'm3u') return m3u.imageUrl(session, item, maxWidth, maxHeight);
  return jellyfin.imageUrl(session, item, maxWidth, maxHeight);
}

export function backdropUrl(session, item, maxWidth = 1280) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.backdropUrl(session, item, maxWidth);
  if (kind === 'm3u') return m3u.backdropUrl(session, item, maxWidth);
  return jellyfin.backdropUrl(session, item, maxWidth);
}

export function thumbUrl(session, item, maxWidth = 480) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.thumbUrl(session, item, maxWidth);
  if (kind === 'm3u') return m3u.thumbUrl(session, item, maxWidth);
  return jellyfin.thumbUrl(session, item, maxWidth);
}

export function getPlaybackInfo(session, item) {
  const kind = kindOf(session);
  if (kind === 'plex' || kind === 'm3u') return Promise.resolve(null);
  return jellyfin.getPlaybackInfo(CLIENT, session, item);
}

export function getPlayback(session, item) {
  const kind = kindOf(session);
  if (kind === 'plex') return plex.getPlayback(CLIENT, session, item);
  if (kind === 'm3u') return m3u.getPlayback(session, item);
  return jellyfin.getPlayback(CLIENT, session, item);
}

export function reportPlaybackStart(session, info) {
  if (isLocal(session)) {
    recordProfilePlayback(profileIdOf(session), info?.item ?? info?.itemId, {
      positionTicks: info?.positionTicks ?? 0,
      durationTicks: info?.durationTicks ?? 0
    });
    return Promise.resolve();
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.reportPlaybackStart(CLIENT, session, info);
  if (kind === 'm3u') return m3u.reportPlaybackStart(session, info);
  return jellyfin.reportPlaybackStart(CLIENT, session, info);
}

export function reportPlaybackProgress(session, info) {
  if (isLocal(session)) {
    recordProfilePlayback(profileIdOf(session), info?.item ?? info?.itemId, {
      positionTicks: info?.positionTicks ?? 0,
      durationTicks: info?.durationTicks ?? 0
    });
    return Promise.resolve();
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.reportPlaybackProgress(CLIENT, session, info);
  if (kind === 'm3u') return m3u.reportPlaybackProgress(session, info);
  return jellyfin.reportPlaybackProgress(CLIENT, session, info);
}

export function reportPlaybackStopped(session, info) {
  if (isLocal(session)) {
    recordProfilePlayback(profileIdOf(session), info?.item ?? info?.itemId, {
      positionTicks: info?.positionTicks ?? 0,
      durationTicks: info?.durationTicks ?? 0,
      completed: Boolean(info?.completed)
    });
    return Promise.resolve();
  }
  const kind = kindOf(session);
  if (kind === 'plex') return plex.reportPlaybackStopped(CLIENT, session, info);
  if (kind === 'm3u') return m3u.reportPlaybackStopped(session, info);
  return jellyfin.reportPlaybackStopped(CLIENT, session, info);
}


export function triggerLibraryRefresh(session) {
  if (!session) return Promise.resolve();
  const kind = kindOf(session);
  if (kind === 'm3u') return Promise.resolve();
  if (kind === 'plex') return plex.refreshLibrary(CLIENT, session);
  return jellyfin.refreshLibrary(CLIENT, session);
}

export function getLibraryPaths(session) {
  if (!session) return Promise.resolve({ moviePath: '', tvPath: '' });
  const kind = kindOf(session);
  if (kind === 'm3u') return Promise.resolve({ moviePath: '', tvPath: '' });
  if (kind === 'plex') return plex.getLibraryPaths(CLIENT, session);
  return jellyfin.getLibraryPaths(CLIENT, session);
}
