// Jellyfin & Emby provider (MediaBrowser REST API).
//
// Jellyfin serves endpoints at the server root (`/`). Emby serves them under
// `/emby` by default (or root on older installs). Both share the same item
// schema, authentication flow, playback info, and session reporting.

import { deviceProfile, MAX_BITRATE, ANDROID_MAX_BITRATE } from '../device.js';
import { alternateServerUrl, getDeviceId, normalizeServerUrl } from '../session.js';
import { isAndroid, isMobile } from '../tauri.js';

function apiPrefix(session) {
  if (typeof session?.apiPrefix === 'string') return session.apiPrefix;
  return session?.type === 'emby' ? '/emby' : '';
}

function authHeader(client, deviceId, token) {
  const parts = [
    `Client="${client.name}"`,
    `Device="${isAndroid ? 'Android' : isMobile ? 'Mobile' : 'Desktop'}"`,
    `DeviceId="${deviceId}"`,
    `Version="${client.version}"`
  ];
  if (token) parts.push(`Token="${token}"`);
  return `MediaBrowser ${parts.join(', ')}`;
}

function authHeaders(client, deviceId, token) {
  const value = authHeader(client, deviceId, token);
  // Jellyfin & Emby read Authorization / X-Emby-Authorization; Emby also accepts X-Emby-Token.
  const headers = { Authorization: value, 'X-Emby-Authorization': value };
  if (token) headers['X-Emby-Token'] = token;
  return headers;
}

async function request(client, session, path, options = {}) {
  const prefix = apiPrefix(session);
  const res = await fetch(`${session.server}${prefix}${path}`, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...authHeaders(client, session.deviceId, session.token),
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

async function attemptLogin(client, server, prefix, serverType, username, password, deviceId) {
  const label = serverType === 'emby' ? 'Emby' : 'Jellyfin';
  let res;
  try {
    res = await fetch(`${server}${prefix}/Users/AuthenticateByName`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...authHeaders(client, deviceId)
      },
      body: JSON.stringify({ Username: username, Pw: password })
    });
  } catch (cause) {
    const error = new Error(
      `Cannot reach the server. Check the address and that ${label} is running.`
    );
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
          ? `${label} was not found at this address. Check the server address and try again.`
          : `Login failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : '.'}`
    );
    error.status = res.status;
    // A redirect (for example http -> https) turns our POST into a GET and ends in 404/405,
    // so trying the other scheme or prefix can still succeed.
    error.retryable = res.status === 404 || res.status === 405;
    throw error;
  }
  const data = await res.json();
  if (!data?.AccessToken || !data?.User?.Id) {
    throw new Error('The server sent an unexpected login response.');
  }
  const session = {
    type: serverType,
    server,
    token: data.AccessToken,
    userId: data.User.Id,
    userName: data.User.Name,
    deviceId
  };
  if (prefix) session.apiPrefix = prefix;
  return session;
}

export async function login(client, serverInput, username, password, serverType = 'jellyfin') {
  let primary = normalizeServerUrl(serverInput);
  // If user pasted an Emby URL ending in /emby, keep the base clean and use apiPrefix.
  if (serverType === 'emby') {
    primary = primary.replace(/\/emby$/i, '');
  }
  const deviceId = getDeviceId();
  const servers = [primary];
  const alternate = alternateServerUrl(primary);
  if (alternate !== primary) servers.push(alternate);

  const prefixes = serverType === 'emby' ? ['/emby', ''] : [''];
  const errors = [];
  for (const server of servers) {
    for (const prefix of prefixes) {
      try {
        return await attemptLogin(client, server, prefix, serverType, username, password, deviceId);
      } catch (err) {
        errors.push(err);
        if (!err.retryable) throw err;
        // If we couldn't reach the host at all, trying another prefix on the same origin won't help.
        if (!err.status) break;
      }
    }
  }
  // Prefer a real server answer (status) over a bare connection failure for the message.
  throw errors.find((err) => err.status) ?? errors[0];
}

export function getViews(client, session) {
  return request(client, session, `/Users/${session.userId}/Views`);
}

export async function getPublicUsers(client, session) {
  try {
    const data = await request(client, session, '/Users/Public');
    if (!Array.isArray(data)) return [];
    return data
      .filter((u) => u && u.Id && u.Name)
      .map((u) => ({
        id: u.Id,
        name: u.Name,
        hasPassword: Boolean(u.HasPassword),
        avatarUrl: u.PrimaryImageTag
          ? `${session.server}${apiPrefix(session)}/Users/${u.Id}/Images/Primary?tag=${encodeURIComponent(u.PrimaryImageTag)}&maxWidth=240&quality=85`
          : null
      }));
  } catch {
    return [];
  }
}

export function userAvatarUrl(session, userId, tag) {
  if (!session || !userId || !tag) return null;
  return `${session.server}${apiPrefix(session)}/Users/${userId}/Images/Primary?tag=${encodeURIComponent(tag)}&maxWidth=240&quality=85`;
}

const DEFAULT_FIELDS = 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres';

export function getItems(
  client,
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
  return request(client, session, `/Users/${session.userId}/Items?${params}`);
}

export function getItem(client, session, itemId) {
  return request(client, session, `/Users/${session.userId}/Items/${itemId}`);
}

export function getResumeItems(client, session, limit = 30) {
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
  return request(client, session, `/Users/${session.userId}/Items/Resume?${params}`);
}

export function getPlayedItems(client, session, limit = 30) {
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
  return request(client, session, `/Users/${session.userId}/Items?${params}`);
}

export function getRandomFeatured(client, session, limit = 20) {
  return getItems(client, session, '', {
    includeItemTypes: 'Movie,Series',
    recursive: true,
    sortBy: 'Random',
    sortOrder: 'Descending',
    limit
  });
}

export function getNextUp(client, session, limit = 16) {
  const params = new URLSearchParams({
    UserId: session.userId,
    Limit: String(limit),
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop,Logo',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
  });
  return request(client, session, `/Shows/NextUp?${params}`);
}

export function getLatestItems(client, session, limit = 20) {
  const params = new URLSearchParams({
    Limit: String(limit),
    IncludeItemTypes: 'Movie,Series',
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop,Logo',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
  });
  return request(client, session, `/Users/${session.userId}/Items/Latest?${params}`);
}

export function getItemCounts(client, session) {
  return request(client, session, `/Items/Counts?UserId=${session.userId}`);
}

export function getSimilar(client, session, itemId, limit = 12) {
  const params = new URLSearchParams({
    UserId: session.userId,
    Limit: String(limit),
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
  });
  return request(client, session, `/Items/${itemId}/Similar?${params}`);
}

export function getSeasons(client, session, seriesId) {
  const params = new URLSearchParams({
    UserId: session.userId,
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop',
    Fields: 'PrimaryImageAspectRatio,Overview'
  });
  return request(client, session, `/Shows/${seriesId}/Seasons?${params}`);
}

export function getEpisodes(client, session, seriesId, seasonId = null) {
  const params = new URLSearchParams({
    UserId: session.userId,
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo'
  });
  if (seasonId) params.set('SeasonId', seasonId);
  return request(client, session, `/Shows/${seriesId}/Episodes?${params}`);
}

export async function getSeriesEpisodes(client, session, seriesId) {
  const data = await getEpisodes(client, session, seriesId);
  const items = data?.Items ?? [];
  return [...items].sort(
    (a, b) =>
      (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) ||
      (a.IndexNumber ?? 0) - (b.IndexNumber ?? 0)
  );
}

// Normalize a raw chapter title by stripping leading numbering/brackets
// (e.g., "01. Opening - Song", "Chapter 2: Intro", "[OP] Theme") for matching.
function normalizeChapterTitle(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  s = s.replace(/^\[([^\]]+)\]\s*/, '$1 ').trim();
  s = s.replace(/^(?:chapter\s*)?\d+\s*[:.\-–—)]\s*/i, '').trim();
  return s;
}

// Convert Emby chapter markers (IntroStart / IntroEnd / CreditsStart) or named
// chapters ("Intro", "Opening", "OP", "Recap", "Previously On", "Credits", "Outro", "Preview")
// into Kino's canonical segment format.
export function extractEmbyChapterSegments(item) {
  const chapters = item?.Chapters;
  if (!Array.isArray(chapters) || !chapters.length) return [];
  const runtime = Number(item?.RunTimeTicks) || 0;
  const segments = [];
  const coveredKinds = new Set();
  let introStart = null;

  for (const ch of chapters) {
    const marker = String(ch?.MarkerType ?? '');
    const ticks = Number(ch?.StartPositionTicks);
    if (!Number.isFinite(ticks)) continue;
    if (marker === 'IntroStart') {
      introStart = ticks;
    } else if (marker === 'IntroEnd' && introStart != null && ticks > introStart) {
      segments.push({ Type: 'Intro', StartTicks: introStart, EndTicks: ticks });
      coveredKinds.add('Intro');
      introStart = null;
    } else if (marker === 'CreditsStart' && runtime > ticks) {
      segments.push({ Type: 'Outro', StartTicks: ticks, EndTicks: runtime });
      coveredKinds.add('Outro');
    }
  }

  // Fallback: detect intro / recap / outro / preview from chapter titles for any kind not covered by MarkerType.
  const INTRO_RE =
    /^(?:intro(?:duction|\s+credits)?|opening(?:\s+credits|\s+theme|\s+song|\s*\d*)?|op(?:\s*\d*)?|title\s+sequence|main\s+titles?|theme\s+song)(?:$|[\s:\-–—/(])/i;
  const RECAP_RE =
    /^(?:(?:episode\s+)?recap|previously(?:\s+on.*)?|last\s+time(?:\s+on.*)?|story\s+so\s+far)(?:$|[\s:\-–—/(])/i;
  const OUTRO_RE =
    /^(?:outro|ending(?:\s+credits|\s+theme|\s+song|\s*\d*)?|ed(?:\s*\d*)?|end\s+credits|closing\s+credits|end\s+titles?|credits)(?:$|[\s:\-–—/(])/i;
  const PREVIEW_RE =
    /^(?:(?:episode\s+)?preview|next\s+(?:episode|time|week)|teaser)(?:$|[\s:\-–—/(])/i;

  for (let i = 0; i < chapters.length; i += 1) {
    const name = normalizeChapterTitle(chapters[i]?.Name);
    const start = Number(chapters[i]?.StartPositionTicks);
    if (!name || !Number.isFinite(start)) continue;
    const nextStart = Number(chapters[i + 1]?.StartPositionTicks);
    const end = Number.isFinite(nextStart) && nextStart > start ? nextStart : runtime;
    if (!(end > start)) continue;

    // Ignore absurdly long chapters (> 8 minutes) to avoid false positives.
    if (end - start > 8 * 60 * 10_000_000) continue;

    if (RECAP_RE.test(name) && !coveredKinds.has('Recap')) {
      segments.push({ Type: 'Recap', StartTicks: start, EndTicks: end });
    } else if (INTRO_RE.test(name) && !coveredKinds.has('Intro')) {
      segments.push({ Type: 'Intro', StartTicks: start, EndTicks: end });
    } else if (OUTRO_RE.test(name) && !coveredKinds.has('Outro')) {
      segments.push({ Type: 'Outro', StartTicks: start, EndTicks: end });
    } else if (PREVIEW_RE.test(name) && !coveredKinds.has('Preview')) {
      segments.push({ Type: 'Preview', StartTicks: start, EndTicks: end });
    }
  }
  return segments;
}

// Convert Jellyfin Intro Skipper plugin responses:
// - `/Episode/{id}/IntroSkipperSegments`: `{ Introduction: { IntroStart/start, IntroEnd/end }, Credits: ... }`
// - `/Episode/{id}/IntroTimestamps`: `{ Valid: true, IntroStart, IntroEnd }`
export function parseIntroSkipperSegments(data) {
  if (!data || typeof data !== 'object') return [];
  const TICKS_PER_SEC = 10_000_000;
  const readRange = (obj) => {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.Valid === false || obj.valid === false) return null;
    const start = Number(obj.IntroStart ?? obj.introStart ?? obj.Start ?? obj.start);
    const end = Number(obj.IntroEnd ?? obj.introEnd ?? obj.End ?? obj.end);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return {
        StartTicks: Math.round(start * TICKS_PER_SEC),
        EndTicks: Math.round(end * TICKS_PER_SEC)
      };
    }
    return null;
  };

  // Legacy flat `/Episode/{id}/IntroTimestamps` shape
  const flat = readRange(data);
  if (flat) {
    return [{ Type: 'Intro', ...flat }];
  }

  const map = [
    ['Introduction', 'Intro'],
    ['introduction', 'Intro'],
    ['Intro', 'Intro'],
    ['intro', 'Intro'],
    ['Recap', 'Recap'],
    ['recap', 'Recap'],
    ['Credits', 'Outro'],
    ['credits', 'Outro'],
    ['Outro', 'Outro'],
    ['outro', 'Outro'],
    ['Preview', 'Preview'],
    ['preview', 'Preview'],
    ['Commercial', 'Commercial'],
    ['commercial', 'Commercial']
  ];
  const out = [];
  const seen = new Set();
  for (const [key, type] of map) {
    if (seen.has(type)) continue;
    const range = readRange(data[key]);
    if (range) {
      seen.add(type);
      out.push({ Type: type, ...range });
    }
  }
  return out;
}

// Intro/recap/outro segments from Jellyfin MediaSegments API, Intro Skipper plugin, or chapter markers.
// Each step is bounded with a short timeout so a slow or missing plugin never delays playback.
async function chaptersFallback(client, session, itemId, item, timeoutMs = 2000) {
  const fromItem = extractEmbyChapterSegments(item);
  if (fromItem.length) return fromItem;
  if (item && Array.isArray(item.Chapters) && item.Chapters.length > 0) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const full = await request(
      client,
      session,
      `/Users/${session.userId}/Items/${itemId}?Fields=Chapters`,
      { signal: controller.signal }
    );
    return extractEmbyChapterSegments(full);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function introSkipperFallback(client, session, itemId, timeoutMs = 1500) {
  for (const path of [
    `/Episode/${itemId}/IntroSkipperSegments`,
    `/Episode/${itemId}/IntroTimestamps`
  ]) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const data = await request(client, session, path, {
        signal: controller.signal
      });
      const parsed = parseIntroSkipperSegments(data);
      if (parsed.length) return parsed;
    } catch {
      /* endpoint not installed on this server */
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

export async function getMediaSegments(client, session, itemId, timeoutMs = 2500, item = null) {
  if (session?.type === 'emby') {
    return await chaptersFallback(client, session, itemId, item, timeoutMs);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const data = await request(client, session, `/MediaSegments/${itemId}`, {
      signal: controller.signal
    });
    const items = Array.isArray(data) ? data : (data?.Items ?? []);
    const valid = [];
    for (const seg of items) {
      if (!seg || typeof seg.Type !== 'string') continue;
      const startTicks = Number(seg.StartTicks);
      const endTicks = Number(seg.EndTicks);
      if (!Number.isFinite(startTicks) || !Number.isFinite(endTicks) || !(endTicks > startTicks)) {
        continue;
      }
      const type = seg.Type === 'Introduction' ? 'Intro' : seg.Type;
      valid.push({ Type: type, StartTicks: startTicks, EndTicks: endTicks });
    }
    if (valid.length) return valid;
  } catch {
    /* server may not support /MediaSegments (e.g., Jellyfin < 10.10) */
  } finally {
    clearTimeout(timer);
  }

  const pluginSegs = await introSkipperFallback(client, session, itemId, Math.min(timeoutMs, 1500));
  if (pluginSegs.length) return pluginSegs;

  return await chaptersFallback(client, session, itemId, item, timeoutMs);
}

export function getFilters(client, session, parentId = '', includeItemTypes = 'Movie,Series') {
  const params = new URLSearchParams({ UserId: session.userId });
  if (parentId) params.set('ParentId', parentId);
  if (includeItemTypes) params.set('IncludeItemTypes', includeItemTypes);
  return request(client, session, `/Items/Filters?${params}`);
}

export function searchItems(client, session, term, limit = 48) {
  const params = new URLSearchParams({
    searchTerm: term,
    Recursive: 'true',
    IncludeItemTypes: 'Movie,Series,Episode',
    Limit: String(limit),
    ImageTypeLimit: '1',
    EnableImageTypes: 'Primary,Backdrop',
    Fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
  });
  return request(client, session, `/Users/${session.userId}/Items?${params}`);
}

export function setFavorite(client, session, itemId, favorite) {
  return request(client, session, `/Users/${session.userId}/FavoriteItems/${itemId}`, {
    method: favorite ? 'POST' : 'DELETE'
  });
}

export function setPlayed(client, session, itemId, played) {
  return request(client, session, `/Users/${session.userId}/PlayedItems/${itemId}`, {
    method: played ? 'POST' : 'DELETE'
  });
}

// The server makes a small image, so the app holds little memory.
export function imageUrl(session, item, maxWidth = 240, maxHeight = 360) {
  if (!session || !item) return null;
  const base = `${session.server}${apiPrefix(session)}`;
  const suffix = `maxWidth=${maxWidth}&maxHeight=${maxHeight}&quality=78`;
  const primaryTag = item.ImageTags?.Primary;
  if (primaryTag) {
    return `${base}/Items/${item.Id}/Images/Primary?tag=${primaryTag}&${suffix}`;
  }
  if (item.SeriesId && item.SeriesPrimaryImageTag) {
    return `${base}/Items/${item.SeriesId}/Images/Primary?tag=${item.SeriesPrimaryImageTag}&${suffix}`;
  }
  if (item.BackdropImageTags?.length) {
    return `${base}/Items/${item.Id}/Images/Backdrop/0?tag=${item.BackdropImageTags[0]}&${suffix}`;
  }
  if (item.SeriesId) {
    return `${base}/Items/${item.SeriesId}/Images/Primary?${suffix}`;
  }
  return null;
}

export function backdropUrl(session, item, maxWidth = 1280) {
  if (!session || !item) return null;
  const base = `${session.server}${apiPrefix(session)}`;
  const suffix = `maxWidth=${maxWidth}&quality=80`;
  if (item.BackdropImageTags?.length) {
    return `${base}/Items/${item.Id}/Images/Backdrop/0?tag=${item.BackdropImageTags[0]}&${suffix}`;
  }
  if (item.ParentBackdropItemId && item.ParentBackdropImageTags?.length) {
    return `${base}/Items/${item.ParentBackdropItemId}/Images/Backdrop/0?tag=${item.ParentBackdropImageTags[0]}&${suffix}`;
  }
  if (item.SeriesId) {
    return `${base}/Items/${item.SeriesId}/Images/Backdrop/0?${suffix}`;
  }
  return imageUrl(session, item, Math.round((maxWidth * 2) / 3), maxWidth);
}

// Landscape thumbnail; episodes use their own screenshot when available.
export function thumbUrl(session, item, maxWidth = 480) {
  if (!session || !item) return null;
  const base = `${session.server}${apiPrefix(session)}`;
  const suffix = `maxWidth=${maxWidth}&quality=78`;
  if (item.Type === 'Episode') {
    if (item.ImageTags?.Primary) {
      return `${base}/Items/${item.Id}/Images/Primary?tag=${item.ImageTags.Primary}&${suffix}`;
    }
    if (item.SeriesId) {
      return `${base}/Items/${item.SeriesId}/Images/Backdrop/0?${suffix}`;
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

export function getPlaybackInfo(client, session, item) {
  return request(client, session, `/Items/${item.Id}/PlaybackInfo?UserId=${session.userId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      UserId: session.userId,
      MaxStreamingBitrate: isMobile ? ANDROID_MAX_BITRATE : MAX_BITRATE,
      DeviceProfile: deviceProfile()
    })
  });
}

function subtitleUrl(session, itemId, sourceId, index, format = isMobile ? 'vtt' : 'ass') {
  const path = `${apiPrefix(session)}/Videos/${itemId}/${sourceId}/Subtitles/${index}/Stream.${format}`;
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
      (isMobile || stream.IsExternal === true) &&
      stream.SupportsExternalStream
  );
}

function collectSubtitleTracks(session, item, source) {
  const subtitles = [];
  if (!source?.Id) return subtitles;
  const streams = externalTextSubtitleStreams(source)
    .slice()
    .sort((a, b) => Number(Boolean(b.IsDefault)) - Number(Boolean(a.IsDefault)))
    .slice(0, 16);
  for (const stream of streams) {
    const title =
      stream.DisplayTitle || stream.Title || stream.Language || `Subtitle ${stream.Index}`;
    const lang = stream.Language || '';
    subtitles.push([
      subtitleUrl(session, item.Id, source.Id, stream.Index),
      String(title),
      String(lang),
      Boolean(stream.IsDefault)
    ]);
  }
  return subtitles;
}

export async function getPlayback(client, session, item) {
  const params = { api_key: session.token, deviceId: session.deviceId };
  let source = null;
  let playSessionId = null;
  let method = 'DirectPlay';

  const [infoRes, segmentsRes] = await Promise.allSettled([
    getPlaybackInfo(client, session, item),
    getMediaSegments(client, session, item.Id, 1500, item)
  ]);

  if (infoRes.status === 'fulfilled' && infoRes.value) {
    source = infoRes.value?.MediaSources?.[0] ?? null;
    playSessionId = infoRes.value?.PlaySessionId ?? null;
    method = source?.SupportsDirectPlay === false ? 'ServerTranscode' : 'DirectPlay';
  }

  const segments = segmentsRes.status === 'fulfilled' ? segmentsRes.value : [];
  const mediaSourceId = source?.Id ?? item.Id;
  if (source?.Id) params.mediaSourceId = source.Id;

  if (method === 'ServerTranscode' && source?.TranscodingUrl) {
    const raw = `${session.server}${source.TranscodingUrl}`;
    const url = /[?&]api_key=/.test(raw) ? raw : appendParams(raw, { api_key: session.token });
    const subtitles = isMobile ? collectSubtitleTracks(session, item, source) : [];
    return { url, method, subtitles, segments, mediaSourceId, playSessionId, source };
  }
  method = 'DirectPlay';

  const url = appendParams(
    `${session.server}${apiPrefix(session)}/Videos/${item.Id}/stream?static=true`,
    params
  );

  const subtitles = collectSubtitleTracks(session, item, source);

  return { url, method, subtitles, segments, mediaSourceId, playSessionId, source };
}

function postSessionEvent(client, session, path, payload) {
  return fetch(`${session.server}${apiPrefix(session)}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(client, session.deviceId, session.token)
    },
    body: JSON.stringify(payload)
  }).catch(() => {});
}

export function reportPlaybackStart(client, session, info) {
  return postSessionEvent(client, session, '/Sessions/Playing', {
    ItemId: info.itemId,
    MediaSourceId: info.mediaSourceId,
    PlaySessionId: info.playSessionId ?? undefined,
    PlayMethod: info.method === 'ServerTranscode' ? 'Transcode' : 'DirectPlay',
    PositionTicks: info.positionTicks ?? 0,
    CanSeek: true
  });
}

export function reportPlaybackProgress(client, session, info) {
  return postSessionEvent(client, session, '/Sessions/Playing/Progress', {
    ItemId: info.itemId,
    MediaSourceId: info.mediaSourceId,
    PlaySessionId: info.playSessionId ?? undefined,
    PlayMethod: info.method === 'ServerTranscode' ? 'Transcode' : 'DirectPlay',
    PositionTicks: info.positionTicks ?? 0,
    IsPaused: Boolean(info.isPaused)
  });
}

export function reportPlaybackStopped(client, session, info) {
  return postSessionEvent(client, session, '/Sessions/Playing/Stopped', {
    ItemId: info.itemId,
    MediaSourceId: info.mediaSourceId,
    PlaySessionId: info.playSessionId ?? undefined,
    PositionTicks: info.positionTicks ?? 0
  });
}

export const INTRO_SKIPPER_REPO_URL = 'https://intro-skipper.org/manifest.json';

function findSegmentScanTask(tasks) {
  if (!Array.isArray(tasks)) return null;
  const patterns = [
    /detect.*segment/i,
    /analyze.*episode/i,
    /intro\s*skipper/i,
    /media\s*segment/i
  ];
  for (const re of patterns) {
    const found = tasks.find(
      (t) => t?.Id && (re.test(String(t.Name ?? '')) || re.test(String(t.Key ?? '')))
    );
    if (found) return found;
  }
  return null;
}

function formatScanTask(found) {
  if (!found) return null;
  const rawProgress = found.CurrentProgressPercentage;
  const progress =
    typeof rawProgress === 'number' && Number.isFinite(rawProgress)
      ? Math.max(0, Math.min(100, Math.round(rawProgress * 10) / 10))
      : null;
  return {
    id: found.Id,
    name: found.Name || 'Analyze Episodes',
    state: found.State || 'Idle',
    progress
  };
}

export async function getIntroSkipperScanStatus(client, session, timeoutMs = 5000) {
  if (!session || session.type === 'emby') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const tasks = await request(client, session, '/ScheduledTasks?IsEnabled=true', {
      signal: controller.signal
    });
    return formatScanTask(findSegmentScanTask(tasks));
  } finally {
    clearTimeout(timer);
  }
}

export async function getIntroSkipperStatus(client, session, timeoutMs = 5000) {
  if (!session || session.type === 'emby') {
    return { supported: false, installed: false };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const plugins = await request(client, session, '/Plugins', { signal: controller.signal });
    const list = Array.isArray(plugins) ? plugins : [];
    const plugin = list.find((p) => /intro.?skipper/i.test(String(p?.Name ?? '')));
    if (!plugin) {
      return { supported: true, installed: false, active: false, restartRequired: false };
    }
    const status = String(plugin.Status ?? '');
    const restartRequired = /restart/i.test(status);
    const active = !restartRequired && (!status || /active/i.test(status));

    let scanTask = null;
    if (active) {
      try {
        const tasks = await request(client, session, '/ScheduledTasks?IsEnabled=true', {
          signal: controller.signal
        });
        scanTask = formatScanTask(findSegmentScanTask(tasks));
      } catch {
        /* non-fatal */
      }
    }

    return {
      supported: true,
      installed: true,
      active,
      restartRequired,
      name: plugin.Name || 'Intro Skipper',
      version: plugin.Version || '',
      scanTask
    };
  } catch (err) {
    const msg = String(err?.message ?? err);
    if (/401|403/.test(msg)) {
      return { supported: true, installed: false, adminRequired: true };
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function installIntroSkipper(client, session) {
  const existingRepos = await request(client, session, '/Repositories');
  const repos = Array.isArray(existingRepos) ? existingRepos : [];
  const hasRepo = repos.some(
    (r) => String(r?.Url ?? '').trim().toLowerCase() === INTRO_SKIPPER_REPO_URL
  );
  if (!hasRepo) {
    const nextRepos = [
      ...repos,
      { Name: 'Intro Skipper', Url: INTRO_SKIPPER_REPO_URL, Enabled: true }
    ];
    await request(client, session, '/Repositories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nextRepos)
    });
  }

  const packages = await request(client, session, '/Packages');
  const pkgList = Array.isArray(packages) ? packages : [];
  const pkg = pkgList.find(
    (p) =>
      /intro.?skipper/i.test(String(p?.name ?? p?.Name ?? '')) ||
      String(p?.guid ?? p?.Guid ?? '').toLowerCase() === 'c83d86bb-a1e0-4c35-a113-e2101cf4ee6b'
  );
  if (!pkg) {
    throw new Error(
      'Intro Skipper repository was added, but Jellyfin did not list the package yet. Try again in a few seconds.'
    );
  }

  const name = pkg.name ?? pkg.Name ?? 'Intro Skipper';
  const guid = pkg.guid ?? pkg.Guid ?? '';
  const versions = Array.isArray(pkg.versions ?? pkg.Versions) ? (pkg.versions ?? pkg.Versions) : [];
  const version = versions[0]?.version ?? versions[0]?.Version ?? '';

  const params = new URLSearchParams();
  if (guid) params.set('assemblyGuid', guid);
  if (version) params.set('version', version);
  params.set('repositoryUrl', INTRO_SKIPPER_REPO_URL);

  await request(
    client,
    session,
    `/Packages/Installed/${encodeURIComponent(name)}?${params.toString()}`,
    { method: 'POST' }
  );

  return { name, version, restartRequired: true };
}

export async function restartServer(client, session) {
  await request(client, session, '/System/Restart', { method: 'POST' });
  return true;
}

export async function runIntroSkipperScan(client, session) {
  const tasks = await request(client, session, '/ScheduledTasks?IsEnabled=true');
  const task = findSegmentScanTask(tasks);
  if (!task) {
    throw new Error('Could not find the Intro Skipper scan task on Jellyfin.');
  }
  await request(client, session, `/ScheduledTasks/Running/${encodeURIComponent(task.Id)}`, {
    method: 'POST'
  });
  return { id: task.Id, name: task.Name || 'Analyze Episodes' };
}

export function refreshLibrary(client, session) {
  return request(client, session, '/Library/Refresh', { method: 'POST' });
}

export async function getLibraryPaths(client, session) {
  const folders = await request(client, session, '/Library/VirtualFolders');
  if (!Array.isArray(folders)) return { moviePath: '', tvPath: '' };
  let moviePath = '';
  let tvPath = '';
  for (const f of folders) {
    const loc = Array.isArray(f?.Locations) ? String(f.Locations[0] ?? '').trim() : '';
    if (!loc) continue;
    const kind = String(f?.CollectionType ?? '').toLowerCase();
    if (!moviePath && kind === 'movies') moviePath = loc;
    if (!tvPath && kind === 'tvshows') tvPath = loc;
  }
  return { moviePath, tvPath };
}
