import { deviceProfile, MAX_BITRATE } from './device.js';
import { alternateServerUrl, getDeviceId, normalizeServerUrl } from './session.js';

export const CLIENT_NAME = 'Kino';
export const CLIENT_VERSION = '0.2.0';

function authHeader(deviceId, token) {
  const parts = [
    `Client="${CLIENT_NAME}"`,
    `Device="Desktop"`,
    `DeviceId="${deviceId}"`,
    `Version="${CLIENT_VERSION}"`
  ];
  if (token) parts.push(`Token="${token}"`);
  return `MediaBrowser ${parts.join(', ')}`;
}

function authHeaders(deviceId, token) {
  const value = authHeader(deviceId, token);
  // Jellyfin reads both; some reverse proxies strip Authorization but pass X-Emby-Authorization.
  return { Authorization: value, 'X-Emby-Authorization': value };
}

async function request(session, path, options = {}) {
  const res = await fetch(`${session.server}${path}`, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...authHeaders(session.deviceId, session.token),
      ...options.headers
    }
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Server returned ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
  }
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function attemptLogin(server, username, password, deviceId) {
  let res;
  try {
    res = await fetch(`${server}/Users/AuthenticateByName`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...authHeaders(deviceId)
      },
      body: JSON.stringify({ Username: username, Pw: password })
    });
  } catch (cause) {
    const error = new Error('Cannot reach the server. Check the address and that Jellyfin is running.');
    error.retryable = true;
    error.cause = cause;
    throw error;
  }
  if (!res.ok) {
    let body = '';
    try {
      body = (await res.text()).trim();
    } catch {
      /* ignore */
    }
    let detail = '';
    if (body && !body.startsWith('<')) {
      try {
        detail = JSON.parse(body)?.Message || body;
      } catch {
        detail = body;
      }
    }
    const error = new Error(
      res.status === 401
        ? 'Wrong username or password.'
        : res.status === 404
          ? 'Jellyfin was not found at this address. Check the server address and try again.'
          : `Login failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : '.'}`
    );
    error.status = res.status;
    // A redirect (for example http -> https) turns our POST into a GET and ends in 404/405,
    // so trying the other scheme can still succeed.
    error.retryable = res.status === 404 || res.status === 405;
    throw error;
  }
  const data = await res.json();
  if (!data?.AccessToken || !data?.User?.Id) {
    throw new Error('The server sent an unexpected login response.');
  }
  return {
    server,
    token: data.AccessToken,
    userId: data.User.Id,
    userName: data.User.Name,
    deviceId
  };
}

export async function login(serverInput, username, password) {
  const primary = normalizeServerUrl(serverInput);
  const deviceId = getDeviceId();
  const servers = [primary];
  const alternate = alternateServerUrl(primary);
  if (alternate !== primary) servers.push(alternate);

  const errors = [];
  for (const server of servers) {
    try {
      return await attemptLogin(server, username, password, deviceId);
    } catch (err) {
      errors.push(err);
      if (!err.retryable) throw err;
    }
  }
  // Prefer a real server answer (status) over a bare connection failure for the message.
  throw errors.find((err) => err.status) ?? errors[0];
}

export function getViews(session) {
  return request(session, `/Users/${session.userId}/Views`);
}

const DEFAULT_FIELDS = 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres';

export function getItems(
  session,
  parentId,
  {
    includeItemTypes = '',
    recursive = true,
    sortBy = 'SortName',
    sortOrder = 'Ascending',
    startIndex = 0,
    limit = 300,
    genres = '',
    years = '',
    filters = '',
    searchTerm = '',
    fields = DEFAULT_FIELDS,
    imageTypes = 'Primary,Backdrop,Logo',
    personIds = '',
    minCommunityRating = null
  } = {}
) {
  const params = new URLSearchParams({
    Recursive: String(recursive),
    SortBy: sortBy,
    SortOrder: sortOrder,
    ImageTypeLimit: '1',
    EnableImageTypes: imageTypes,
    Limit: String(limit),
    StartIndex: String(startIndex),
    Fields: fields
  });
  if (parentId) params.set('ParentId', parentId);
  if (includeItemTypes) params.set('IncludeItemTypes', includeItemTypes);
  if (genres) params.set('Genres', genres);
  if (years) params.set('Years', years);
  if (filters) params.set('Filters', filters);
  if (searchTerm) params.set('SearchTerm', searchTerm);
  if (personIds) params.set('PersonIds', personIds);
  if (minCommunityRating != null) params.set('MinCommunityRating', String(minCommunityRating));
  return request(session, `/Users/${session.userId}/Items?${params}`);
}

export function getItem(session, itemId) {
  return request(session, `/Users/${session.userId}/Items/${itemId}`);
}

export function getResumeItems(session, limit = 30) {
  const params = new URLSearchParams({
    Limit: String(limit),
    Recursive: 'true',
    MediaTypes: 'Video',
    EnableUserData: 'true',
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop,Logo',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres',
    SortBy: 'DatePlayed',
    SortOrder: 'Descending'
  });
  return request(session, `/Users/${session.userId}/Items/Resume?${params}`);
}

export function getPlayedItems(session, limit = 30) {
  const params = new URLSearchParams({
    Limit: String(limit),
    Recursive: 'true',
    IncludeItemTypes: 'Movie,Episode',
    Filters: 'IsPlayed',
    EnableUserData: 'true',
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop,Logo',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres',
    SortBy: 'DatePlayed',
    SortOrder: 'Descending'
  });
  return request(session, `/Users/${session.userId}/Items?${params}`);
}

export function getRandomFeatured(session, limit = 20) {
  return getItems(session, '', {
    includeItemTypes: 'Movie,Series',
    recursive: true,
    sortBy: 'Random',
    sortOrder: 'Descending',
    limit
  });
}

export function getNextUp(session, limit = 16) {
  const params = new URLSearchParams({
    UserId: session.userId,
    Limit: String(limit),
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop,Logo',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
  });
  return request(session, `/Shows/NextUp?${params}`);
}

export function getLatestItems(session, limit = 20) {
  const params = new URLSearchParams({
    Limit: String(limit),
    IncludeItemTypes: 'Movie,Series',
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop,Logo',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
  });
  return request(session, `/Users/${session.userId}/Items/Latest?${params}`);
}

export function getItemCounts(session) {
  return request(session, `/Items/Counts?UserId=${session.userId}`);
}

export function getSimilar(session, itemId, limit = 12) {
  const params = new URLSearchParams({
    UserId: session.userId,
    Limit: String(limit),
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
  });
  return request(session, `/Items/${itemId}/Similar?${params}`);
}

export function getSeasons(session, seriesId) {
  const params = new URLSearchParams({
    UserId: session.userId,
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop',
    Fields: 'PrimaryImageAspectRatio,Overview'
  });
  return request(session, `/Shows/${seriesId}/Seasons?${params}`);
}

export function getEpisodes(session, seriesId, seasonId = null) {
  const params = new URLSearchParams({
    UserId: session.userId,
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo'
  });
  if (seasonId) params.set('SeasonId', seasonId);
  return request(session, `/Shows/${seriesId}/Episodes?${params}`);
}

export async function getSeriesEpisodes(session, seriesId) {
  const data = await getEpisodes(session, seriesId);
  const items = data?.Items ?? [];
  return [...items].sort(
    (a, b) =>
      (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) ||
      (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0)
  );
}

// Intro/recap/outro segments from newer Jellyfin servers. Empty on older ones.
// Bounded with a short timeout so a slow or missing segments plugin never delays playback.
export async function getMediaSegments(session, itemId, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const data = await request(session, `/MediaSegments/${itemId}`, {
      signal: controller.signal
    });
    const items = Array.isArray(data) ? data : (data?.Items ?? []);
    return items.filter(
      (seg) =>
        seg &&
        typeof seg.Type === 'string' &&
        typeof seg.StartTicks === 'number' &&
        typeof seg.EndTicks === 'number' &&
        seg.EndTicks > seg.StartTicks
    );
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function getFilters(session, parentId = '', includeItemTypes = 'Movie,Series') {
  const params = new URLSearchParams({ UserId: session.userId });
  if (parentId) params.set('ParentId', parentId);
  if (includeItemTypes) params.set('IncludeItemTypes', includeItemTypes);
  return request(session, `/Items/Filters?${params}`);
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

export function mergeContinueWatching(resumeItems, playedItems) {
  const seen = new Set();
  const combined = [];
  for (const list of [resumeItems, playedItems]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item?.Id || seen.has(item.Id)) continue;
      seen.add(item.Id);
      combined.push(item);
    }
  }
  return sortResumeByNewest(combined);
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
  const common = { recursive: true, fields: DEFAULT_FIELDS };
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
  const params = new URLSearchParams({
    searchTerm: term,
    Recursive: 'true',
    IncludeItemTypes: 'Movie,Series,Episode',
    Limit: String(limit),
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
  });
  return request(session, `/Users/${session.userId}/Items?${params}`);
}

export function setFavorite(session, itemId, favorite) {
  return request(session, `/Users/${session.userId}/FavoriteItems/${itemId}`, {
    method: favorite ? 'POST' : 'DELETE'
  });
}

export function setPlayed(session, itemId, played) {
  return request(session, `/Users/${session.userId}/PlayedItems/${itemId}`, {
    method: played ? 'POST' : 'DELETE'
  });
}

// Reset playback position and watched state so an item is cleared from Continue Watching.
export async function clearItemProgress(session, item) {
  if (!item?.Id) return;
  if (!item.UserData?.Played && (item.UserData?.PlaybackPositionTicks ?? 0) > 0) {
    await setPlayed(session, item.Id, true);
  }
  await setPlayed(session, item.Id, false);
}

// The server makes a small image, so the app holds little memory.
export function imageUrl(session, item, maxWidth = 240, maxHeight = 360) {
  if (!session || !item) return null;
  const suffix = `maxWidth=${maxWidth}&maxHeight=${maxHeight}&quality=78`;
  const primaryTag = item.ImageTags?.Primary;
  if (primaryTag) {
    return `${session.server}/Items/${item.Id}/Images/Primary?tag=${primaryTag}&${suffix}`;
  }
  if (item.SeriesId && item.SeriesPrimaryImageTag) {
    return `${session.server}/Items/${item.SeriesId}/Images/Primary?tag=${item.SeriesPrimaryImageTag}&${suffix}`;
  }
  if (item.BackdropImageTags?.length) {
    return `${session.server}/Items/${item.Id}/Images/Backdrop/0?tag=${item.BackdropImageTags[0]}&${suffix}`;
  }
  if (item.SeriesId) {
    return `${session.server}/Items/${item.SeriesId}/Images/Primary?${suffix}`;
  }
  return null;
}

export function backdropUrl(session, item, maxWidth = 1280) {
  if (!session || !item) return null;
  const suffix = `maxWidth=${maxWidth}&quality=80`;
  if (item.BackdropImageTags?.length) {
    return `${session.server}/Items/${item.Id}/Images/Backdrop/0?tag=${item.BackdropImageTags[0]}&${suffix}`;
  }
  if (item.ParentBackdropItemId && item.ParentBackdropImageTags?.length) {
    return `${session.server}/Items/${item.ParentBackdropItemId}/Images/Backdrop/0?tag=${item.ParentBackdropImageTags[0]}&${suffix}`;
  }
  if (item.SeriesId) {
    return `${session.server}/Items/${item.SeriesId}/Images/Backdrop/0?${suffix}`;
  }
  return imageUrl(session, item, Math.round((maxWidth * 2) / 3), maxWidth);
}

// Landscape thumbnail; episodes use their own screenshot when available.
export function thumbUrl(session, item, maxWidth = 480) {
  if (!session || !item) return null;
  const suffix = `maxWidth=${maxWidth}&quality=78`;
  if (item.Type === 'Episode') {
    if (item.ImageTags?.Primary) {
      return `${session.server}/Items/${item.Id}/Images/Primary?tag=${item.ImageTags.Primary}&${suffix}`;
    }
    if (item.SeriesId) {
      return `${session.server}/Items/${item.SeriesId}/Images/Backdrop/0?${suffix}`;
    }
  }
  return backdropUrl(session, item, maxWidth);
}

function appendParams(base, params) {
  const sep = base.includes('?') ? '&' : '?';
  const query = Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${base}${sep}${query}`;
}

// Ask the server how to play this item. We send our real device profile, so
// the answer says if the file plays as it is (direct play).
export function getPlaybackInfo(session, item) {
  return request(session, `/Items/${item.Id}/PlaybackInfo?UserId=${session.userId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      UserId: session.userId,
      MaxStreamingBitrate: MAX_BITRATE,
      DeviceProfile: deviceProfile()
    })
  });
}

// A text subtitle as an ASS file. libass draws it with the file's own styles.
function subtitleUrl(session, itemId, sourceId, index, format = 'ass') {
  const path = `/Videos/${itemId}/${sourceId}/Subtitles/${index}/Stream.${format}`;
  return appendParams(`${session.server}${path}`, {
    api_key: session.token,
    deviceId: session.deviceId
  });
}

function externalTextSubtitleStreams(source) {
  return (source?.MediaStreams ?? []).filter(
    (stream) =>
      stream.Type === 'Subtitle' &&
      stream.IsTextSubtitleStream &&
      stream.IsExternal === true &&
      stream.SupportsExternalStream
  );
}

// Build the direct play URL. mpv opens the original file, so the server does
// no work and the picture keeps full quality. PlaybackInfo and MediaSegments
// run in parallel so startup takes a single round-trip.
export async function getPlayback(session, item) {
  const params = { api_key: session.token, deviceId: session.deviceId };
  let source = null;
  let playSessionId = null;
  let method = 'DirectPlay';

  const [infoRes, segmentsRes] = await Promise.allSettled([
    getPlaybackInfo(session, item),
    getMediaSegments(session, item.Id)
  ]);

  if (infoRes.status === 'fulfilled' && infoRes.value) {
    source = infoRes.value?.MediaSources?.[0] ?? null;
    playSessionId = infoRes.value?.PlaySessionId ?? null;
    method = source?.SupportsDirectPlay === false ? 'ServerTranscode' : 'DirectPlay';
  }

  const segments = segmentsRes.status === 'fulfilled' ? segmentsRes.value : [];
  const mediaSourceId = source?.Id ?? item.Id;
  if (source?.Id) params.mediaSourceId = source.Id;

  // The server made a transcoding URL: use it. Else play the file itself.
  if (method === 'ServerTranscode' && source?.TranscodingUrl) {
    const raw = `${session.server}${source.TranscodingUrl}`;
    const url = /[?&]api_key=/.test(raw) ? raw : appendParams(raw, { api_key: session.token });
    return { url, method, subtitles: [], segments, mediaSourceId, playSessionId, source };
  }
  method = 'DirectPlay';

  const url = appendParams(`${session.server}/Videos/${item.Id}/stream?static=true`, params);

  // Only truly external text subtitles need separate URLs. Embedded MKV/MP4
  // subtitle tracks are already decoded directly by mpv and libass.
  const subtitles = [];
  if (source?.Id) {
    const streams = externalTextSubtitleStreams(source)
      .slice()
      .sort((a, b) => Number(Boolean(b.IsDefault)) - Number(Boolean(a.IsDefault)))
      .slice(0, 16);
    for (const stream of streams) {
      const title = stream.DisplayTitle || stream.Title || stream.Language || `Subtitle ${stream.Index}`;
      const lang = stream.Language || '';
      subtitles.push([
        subtitleUrl(session, item.Id, source.Id, stream.Index),
        String(title),
        String(lang),
        Boolean(stream.IsDefault)
      ]);
    }
  }

  return { url, method, subtitles, segments, mediaSourceId, playSessionId, source };
}

function postSessionEvent(session, path, payload) {
  return fetch(`${session.server}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(session.deviceId, session.token)
    },
    body: JSON.stringify(payload)
  }).catch(() => {});
}

export function reportPlaybackStart(session, info) {
  return postSessionEvent(session, '/Sessions/Playing', {
    ItemId: info.itemId,
    MediaSourceId: info.mediaSourceId,
    PlaySessionId: info.playSessionId ?? undefined,
    PlayMethod: info.method === 'ServerTranscode' ? 'Transcode' : 'DirectPlay',
    PositionTicks: info.positionTicks ?? 0,
    CanSeek: true
  });
}

export function reportPlaybackProgress(session, info) {
  return postSessionEvent(session, '/Sessions/Playing/Progress', {
    ItemId: info.itemId,
    MediaSourceId: info.mediaSourceId,
    PlaySessionId: info.playSessionId ?? undefined,
    PlayMethod: info.method === 'ServerTranscode' ? 'Transcode' : 'DirectPlay',
    PositionTicks: info.positionTicks ?? 0,
    IsPaused: Boolean(info.isPaused)
  });
}

export function reportPlaybackStopped(session, info) {
  return postSessionEvent(session, '/Sessions/Playing/Stopped', {
    ItemId: info.itemId,
    MediaSourceId: info.mediaSourceId,
    PlaySessionId: info.playSessionId ?? undefined,
    PositionTicks: info.positionTicks ?? 0
  });
}
