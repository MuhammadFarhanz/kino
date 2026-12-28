// Plex Media Server provider.
//
// Translates Plex REST responses (`MediaContainer.Metadata` / `Directory`) into
// Kino's canonical item shape so every UI view, subtitle plugin, and libmpv
// Direct Play pipeline works identically to Jellyfin.

import { alternateServerUrl, getDeviceId, normalizeServerUrl } from '../session.js';
import { isAndroid } from '../tauri.js';

const TICKS_PER_MS = 10_000;

function plexHeaders(client, deviceId, token) {
  const headers = {
    Accept: 'application/json',
    'X-Plex-Product': client.name,
    'X-Plex-Version': client.version,
    'X-Plex-Client-Identifier': deviceId,
    'X-Plex-Platform': isAndroid ? 'Android' : 'Desktop',
    'X-Plex-Device': isAndroid ? 'Android' : 'Desktop'
  };
  if (token) headers['X-Plex-Token'] = token;
  return headers;
}

async function plexRequest(client, session, path, options = {}) {
  const res = await fetch(`${session.server}${path}`, {
    ...options,
    headers: {
      ...plexHeaders(client, session.deviceId, session.token),
      ...options.headers
    }
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Plex returned ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`);
  }
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function mapPlexType(type) {
  switch (String(type ?? '').toLowerCase()) {
    case 'movie':
      return 'Movie';
    case 'show':
      return 'Series';
    case 'season':
      return 'Season';
    case 'episode':
      return 'Episode';
    case 'collection':
      return 'BoxSet';
    default:
      return 'Movie';
  }
}

function parseProviderIds(guids) {
  const out = {};
  if (!Array.isArray(guids)) return out;
  for (const entry of guids) {
    const id = String(entry?.id ?? '');
    if (id.startsWith('imdb://')) out.Imdb = id.slice(7);
    else if (id.startsWith('tmdb://')) out.Tmdb = id.slice(7);
    else if (id.startsWith('tvdb://')) out.Tvdb = id.slice(7);
  }
  return out;
}

function mapPlexPeople(m) {
  const people = [];
  for (const r of m.Role ?? []) {
    people.push({
      Id: String(r.id ?? r.tag),
      Name: r.tag,
      Role: r.role ?? '',
      Type: 'Actor'
    });
  }
  for (const d of m.Director ?? []) {
    people.push({ Id: String(d.id ?? d.tag), Name: d.tag, Role: 'Director', Type: 'Director' });
  }
  for (const w of m.Writer ?? []) {
    people.push({ Id: String(w.id ?? w.tag), Name: w.tag, Role: 'Writer', Type: 'Writer' });
  }
  return people;
}

function mapPlexMediaSources(m) {
  if (!Array.isArray(m.Media) || !m.Media.length) return [];
  return m.Media.map((media, idx) => {
    const part = media.Part?.[0];
    const streams = (part?.Stream ?? []).map((s, sIdx) => ({
      Type: s.streamType === 1 ? 'Video' : s.streamType === 2 ? 'Audio' : 'Subtitle',
      Index: s.index ?? sIdx,
      Codec: s.codec ?? '',
      Language: s.languageCode ?? s.language ?? '',
      DisplayTitle: s.displayTitle || s.extendedDisplayTitle || s.title || s.language || '',
      Title: s.title ?? '',
      IsDefault: Boolean(s.default),
      IsExternal: Boolean(s.key),
      IsTextSubtitleStream: s.streamType === 3 && !['pgs', 'vobsub', 'dvd_subtitle', 'hdmv_pgs_subtitle'].includes(String(s.codec ?? '').toLowerCase()),
      SupportsExternalStream: Boolean(s.key),
      _plexKey: s.key ?? null,
      Width: s.width ?? media.width,
      Height: s.height ?? media.height,
      Channels: s.channels ?? media.audioChannels
    }));
    return {
      Id: String(media.id ?? `${m.ratingKey}-${idx}`),
      Container: media.container ?? part?.container ?? '',
      Bitrate: media.bitrate ? media.bitrate * 1000 : undefined,
      SupportsDirectPlay: Boolean(part?.key),
      MediaStreams: streams,
      _plexPartKey: part?.key ?? null
    };
  });
}

export function normalizePlexItem(m) {
  if (!m) return null;
  const type = mapPlexType(m.type);
  const viewOffsetMs = Number(m.viewOffset) || 0;
  const durationMs = Number(m.duration) || 0;
  const viewCount = Number(m.viewCount) || 0;
  const played = viewCount > 0 && viewOffsetMs === 0;
  const lastViewedAt = Number(m.lastViewedAt) || 0;

  return {
    Id: String(m.ratingKey),
    Name: m.title ?? 'Untitled',
    Type: type,
    SeriesId:
      type === 'Episode' && m.grandparentRatingKey
        ? String(m.grandparentRatingKey)
        : type === 'Season' && m.parentRatingKey
          ? String(m.parentRatingKey)
          : undefined,
    SeriesName: type === 'Episode' ? m.grandparentTitle : type === 'Season' ? m.parentTitle : undefined,
    SeasonId: type === 'Episode' && m.parentRatingKey ? String(m.parentRatingKey) : undefined,
    ParentIndexNumber: m.parentIndex != null ? Number(m.parentIndex) : undefined,
    IndexNumber: m.index != null ? Number(m.index) : undefined,
    ProductionYear: m.year != null ? Number(m.year) : undefined,
    Overview: m.summary ?? '',
    OfficialRating: m.contentRating ?? undefined,
    CommunityRating:
      m.audienceRating != null
        ? Number(m.audienceRating)
        : m.rating != null
          ? Number(m.rating)
          : undefined,
    Genres: Array.isArray(m.Genre) ? m.Genre.map((g) => g.tag).filter(Boolean) : [],
    RunTimeTicks: durationMs > 0 ? durationMs * TICKS_PER_MS : undefined,
    ProviderIds: parseProviderIds(m.Guid),
    People: mapPlexPeople(m),
    MediaSources: mapPlexMediaSources(m),
    UserData: {
      Played: played,
      PlaybackPositionTicks: viewOffsetMs * TICKS_PER_MS,
      LastPlayedDate: lastViewedAt > 0 ? new Date(lastViewedAt * 1000).toISOString() : undefined,
      IsFavorite: Number(m.userRating) >= 8,
      PlayedPercentage: durationMs > 0 && viewOffsetMs > 0 ? (viewOffsetMs / durationMs) * 100 : undefined
    },
    _plex: {
      thumb: m.thumb ?? null,
      art: m.art ?? null,
      parentThumb: m.parentThumb ?? null,
      grandparentThumb: m.grandparentThumb ?? null,
      grandparentArt: m.grandparentArt ?? null,
      markers: Array.isArray(m.Marker) ? m.Marker : [],
      markersLoaded: Boolean(Array.isArray(m.Marker))
    }
  };
}

export function extractPlexMarkers(markers) {
  if (!Array.isArray(markers)) return [];
  const out = [];
  for (const mk of markers) {
    const kind = String(mk?.type ?? '').toLowerCase();
    const start = Number(mk?.startTimeOffset);
    const end = Number(mk?.endTimeOffset);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    if (kind === 'intro') {
      out.push({ Type: 'Intro', StartTicks: start * TICKS_PER_MS, EndTicks: end * TICKS_PER_MS });
    } else if (kind === 'recap') {
      out.push({ Type: 'Recap', StartTicks: start * TICKS_PER_MS, EndTicks: end * TICKS_PER_MS });
    } else if (kind === 'commercial') {
      out.push({ Type: 'Commercial', StartTicks: start * TICKS_PER_MS, EndTicks: end * TICKS_PER_MS });
    } else if (kind === 'preview') {
      out.push({ Type: 'Preview', StartTicks: start * TICKS_PER_MS, EndTicks: end * TICKS_PER_MS });
    } else if (kind === 'credits' || kind === 'outro') {
      out.push({ Type: 'Outro', StartTicks: start * TICKS_PER_MS, EndTicks: end * TICKS_PER_MS });
    }
  }
  return out;
}

async function resolvePlexToken(client, deviceId, username, password, tokenInput) {
  const directToken = String(tokenInput ?? '').trim();
  if (directToken) {
    return { token: directToken, userName: String(username ?? '').trim() || 'Plex' };
  }
  const user = String(username ?? '').trim();
  const pass = String(password ?? '');
  if (!user || !pass) {
    throw new Error('Enter a Plex token or your Plex.tv email and password.');
  }
  const body = new URLSearchParams({ 'user[login]': user, 'user[password]': pass });
  const res = await fetch('https://plex.tv/users/sign_in.json', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...plexHeaders(client, deviceId)
    },
    body
  });
  if (!res.ok) {
    throw new Error(
      res.status === 401
        ? 'Wrong Plex email or password.'
        : `Plex.tv sign-in failed (${res.status}). You can also sign in with an X-Plex-Token directly.`
    );
  }
  const data = await res.json();
  const token = data?.user?.authToken || data?.user?.authentication_token;
  if (!token) {
    throw new Error('Plex.tv did not return an auth token.');
  }
  return {
    token,
    userName: data?.user?.username || data?.user?.title || user
  };
}

export async function login(client, serverInput, username, password, tokenInput = '') {
  const primary = normalizeServerUrl(serverInput);
  const deviceId = getDeviceId();
  const { token, userName } = await resolvePlexToken(client, deviceId, username, password, tokenInput);

  const servers = [primary];
  const alternate = alternateServerUrl(primary);
  if (alternate !== primary) servers.push(alternate);

  let lastErr = null;
  for (const server of servers) {
    try {
      const res = await fetch(`${server}/library/sections`, {
        headers: plexHeaders(client, deviceId, token)
      });
      if (res.status === 401) {
        throw new Error('Invalid Plex token or unauthorized for this server.');
      }
      if (!res.ok) {
        lastErr = new Error(`Plex server returned ${res.status}. Check the server address.`);
        continue;
      }
      const data = await res.json();
      const machineId = data?.MediaContainer?.machineIdentifier || `plex-${deviceId.slice(0, 8)}`;
      return {
        type: 'plex',
        server,
        token,
        userId: machineId,
        userName,
        deviceId
      };
    } catch (err) {
      if (/Invalid Plex token/i.test(err?.message || '')) throw err;
      lastErr = new Error('Cannot reach the Plex server. Check the address and that Plex is running.');
    }
  }
  throw lastErr ?? new Error('Cannot reach the Plex server.');
}

export async function getViews(client, session) {
  const data = await plexRequest(client, session, '/library/sections');
  const dirs = data?.MediaContainer?.Directory ?? [];
  const items = dirs
    .filter((d) => d.type === 'movie' || d.type === 'show')
    .map((d) => ({
      Id: String(d.key),
      Name: d.title,
      CollectionType: d.type === 'show' ? 'tvshows' : 'movies',
      Type: 'CollectionFolder'
    }));
  return { Items: items };
}

function mapSortToPlex(sortBy, sortOrder) {
  const dir = sortOrder === 'Descending' ? 'desc' : 'asc';
  switch (sortBy) {
    case 'Random':
      return 'random';
    case 'DateCreated':
      return `addedAt:${dir}`;
    case 'PremiereDate':
    case 'ProductionYear':
      return `originallyAvailableAt:${dir}`;
    case 'CommunityRating':
      return `audienceRating:${dir}`;
    case 'DatePlayed':
      return `lastViewedAt:${dir}`;
    default:
      return `titleSort:${dir}`;
  }
}

export async function getItems(
  client,
  session,
  parentId,
  {
    includeItemTypes = '',
    sortBy = 'SortName',
    sortOrder = 'Ascending',
    startIndex = 0,
    limit = 300,
    genres = '',
    years = '',
    filters = '',
    searchTerm = '',
    minCommunityRating = null
  } = {}
) {
  if (searchTerm) {
    return searchItems(client, session, searchTerm, limit);
  }

  let sectionIds = parentId ? [String(parentId)] : [];
  if (!sectionIds.length) {
    const views = await getViews(client, session);
    const wantTypes = new Set(
      includeItemTypes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
    sectionIds = (views.Items ?? [])
      .filter((v) => {
        if (!wantTypes.size) return true;
        if (wantTypes.has('Movie') && v.CollectionType === 'movies') return true;
        if (wantTypes.has('Series') && v.CollectionType === 'tvshows') return true;
        return false;
      })
      .map((v) => v.Id);
  }

  if (!sectionIds.length) return { Items: [], TotalRecordCount: 0 };

  const params = new URLSearchParams({
    sort: mapSortToPlex(sortBy, sortOrder),
    'X-Plex-Container-Start': String(startIndex),
    'X-Plex-Container-Size': String(limit)
  });
  if (years) params.set('year', years);
  if (filters.includes('IsUnplayed')) params.set('unwatched', '1');
  if (filters.includes('IsFavorite')) params.set('userRating>>', '7');

  const isCollections = includeItemTypes === 'BoxSet';
  const results = await Promise.allSettled(
    sectionIds.map((id) =>
      plexRequest(
        client,
        session,
        isCollections
          ? `/library/sections/${id}/collections?${params}`
          : `/library/sections/${id}/all?${params}`
      )
    )
  );

  let items = [];
  let total = 0;
  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value?.MediaContainer) continue;
    total += Number(r.value.MediaContainer.totalSize ?? r.value.MediaContainer.size ?? 0);
    const list = r.value.MediaContainer.Metadata ?? [];
    for (const m of list) {
      const normalized = normalizePlexItem(m);
      if (normalized) items.push(normalized);
    }
  }

  if (genres) {
    const wanted = genres.toLowerCase();
    items = items.filter((it) => (it.Genres ?? []).some((g) => g.toLowerCase() === wanted));
  }
  if (minCommunityRating != null) {
    items = items.filter((it) => (it.CommunityRating ?? 0) >= minCommunityRating);
  }
  return { Items: items.slice(0, limit), TotalRecordCount: total || items.length };
}

export async function getItem(client, session, itemId) {
  const data = await plexRequest(
    client,
    session,
    `/library/metadata/${itemId}?includeMarkers=1&includeRelated=1`
  );
  const m = data?.MediaContainer?.Metadata?.[0];
  const item = normalizePlexItem(m);
  if (item?._plex) item._plex.markersLoaded = true;
  return item;
}

export async function getResumeItems(client, session, limit = 30) {
  try {
    const data = await plexRequest(
      client,
      session,
      `/hubs/continueWatching?X-Plex-Container-Start=0&X-Plex-Container-Size=${limit}`
    );
    const hubs = data?.MediaContainer?.Hub ?? [];
    const items = hubs.flatMap((h) => h.Metadata ?? []).map(normalizePlexItem).filter(Boolean);
    return { Items: items };
  } catch {
    const data = await plexRequest(
      client,
      session,
      `/library/onDeck?X-Plex-Container-Start=0&X-Plex-Container-Size=${limit}`
    );
    const items = (data?.MediaContainer?.Metadata ?? []).map(normalizePlexItem).filter(Boolean);
    return { Items: items };
  }
}

export async function getPlayedItems() {
  return { Items: [] };
}

export async function getRandomFeatured(client, session, limit = 20) {
  return getItems(client, session, '', {
    includeItemTypes: 'Movie,Series',
    sortBy: 'Random',
    sortOrder: 'Descending',
    limit
  });
}

export async function getNextUp(client, session, limit = 16) {
  const data = await plexRequest(
    client,
    session,
    `/library/onDeck?X-Plex-Container-Start=0&X-Plex-Container-Size=${limit}`
  );
  const items = (data?.MediaContainer?.Metadata ?? [])
    .map(normalizePlexItem)
    .filter((i) => i && i.Type === 'Episode');
  return { Items: items };
}

export async function getLatestItems(client, session, limit = 20) {
  const data = await plexRequest(
    client,
    session,
    `/library/recentlyAdded?X-Plex-Container-Start=0&X-Plex-Container-Size=${limit}`
  );
  return (data?.MediaContainer?.Metadata ?? []).map(normalizePlexItem).filter(Boolean);
}

export async function getItemCounts(client, session) {
  const views = await getViews(client, session);
  let MovieCount = 0;
  let SeriesCount = 0;
  await Promise.allSettled(
    (views.Items ?? []).map(async (v) => {
      const data = await plexRequest(
        client,
        session,
        `/library/sections/${v.Id}/all?X-Plex-Container-Start=0&X-Plex-Container-Size=0`
      );
      const count = Number(data?.MediaContainer?.totalSize ?? 0);
      if (v.CollectionType === 'movies') MovieCount += count;
      if (v.CollectionType === 'tvshows') SeriesCount += count;
    })
  );
  return { MovieCount, SeriesCount };
}

export async function getSimilar(client, session, itemId, limit = 12) {
  try {
    const data = await plexRequest(
      client,
      session,
      `/library/metadata/${itemId}/similar?count=${limit}`
    );
    const items = (data?.MediaContainer?.Metadata ?? []).map(normalizePlexItem).filter(Boolean);
    return { Items: items };
  } catch {
    return { Items: [] };
  }
}

export async function getSeasons(client, session, seriesId) {
  const data = await plexRequest(client, session, `/library/metadata/${seriesId}/children`);
  const items = (data?.MediaContainer?.Metadata ?? [])
    .filter((m) => m.type === 'season')
    .map(normalizePlexItem)
    .filter(Boolean);
  return { Items: items };
}

export async function getEpisodes(client, session, seriesId, seasonId = null) {
  const path = seasonId
    ? `/library/metadata/${seasonId}/children`
    : `/library/metadata/${seriesId}/allLeaves`;
  const data = await plexRequest(client, session, path);
  const items = (data?.MediaContainer?.Metadata ?? [])
    .filter((m) => m.type === 'episode')
    .map(normalizePlexItem)
    .filter(Boolean);
  return { Items: items };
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

export async function getMediaSegments(client, session, itemId) {
  try {
    const item = await getItem(client, session, itemId);
    return extractPlexMarkers(item?._plex?.markers);
  } catch {
    return [];
  }
}

export async function getFilters(client, session, parentId = '') {
  if (!parentId) return { Genres: [], Years: [] };
  const [genreRes, yearRes] = await Promise.allSettled([
    plexRequest(client, session, `/library/sections/${parentId}/genre`),
    plexRequest(client, session, `/library/sections/${parentId}/year`)
  ]);
  const Genres =
    genreRes.status === 'fulfilled'
      ? (genreRes.value?.MediaContainer?.Directory ?? []).map((d) => d.title).filter(Boolean)
      : [];
  const Years =
    yearRes.status === 'fulfilled'
      ? (yearRes.value?.MediaContainer?.Directory ?? [])
          .map((d) => Number(d.title))
          .filter((n) => Number.isFinite(n))
          .sort((a, b) => b - a)
      : [];
  return { Genres, Years };
}

export async function searchItems(client, session, term, limit = 48) {
  const params = new URLSearchParams({ query: term, limit: String(limit) });
  const data = await plexRequest(client, session, `/hubs/search?${params}`);
  const hubs = data?.MediaContainer?.Hub ?? [];
  const items = [];
  const seen = new Set();
  for (const hub of hubs) {
    if (!['movie', 'show', 'episode'].includes(hub.type)) continue;
    for (const m of hub.Metadata ?? []) {
      const normalized = normalizePlexItem(m);
      if (!normalized || seen.has(normalized.Id)) continue;
      seen.add(normalized.Id);
      items.push(normalized);
    }
  }
  return { Items: items.slice(0, limit) };
}

export function setFavorite(client, session, itemId, favorite) {
  const rating = favorite ? '10' : '-1';
  const params = new URLSearchParams({
    identifier: 'com.plexapp.plugins.library',
    key: String(itemId),
    rating
  });
  return plexRequest(client, session, `/:/rate?${params}`);
}

export function setPlayed(client, session, itemId, played) {
  const endpoint = played ? '/:/scrobble' : '/:/unscrobble';
  const params = new URLSearchParams({
    identifier: 'com.plexapp.plugins.library',
    key: String(itemId)
  });
  return plexRequest(client, session, `${endpoint}?${params}`);
}

function plexPhotoUrl(session, path, width, height) {
  if (!session || !path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  const params = new URLSearchParams({
    width: String(width),
    height: String(height),
    minSize: '1',
    upscale: '1',
    url: path,
    'X-Plex-Token': session.token
  });
  return `${session.server}/photo/:/transcode?${params}`;
}

export function imageUrl(session, item, maxWidth = 240, maxHeight = 360) {
  if (!session || !item?._plex) return null;
  const path =
    item._plex.thumb ||
    item._plex.grandparentThumb ||
    item._plex.parentThumb ||
    item._plex.art ||
    item._plex.grandparentArt;
  return plexPhotoUrl(session, path, maxWidth, maxHeight);
}

export function backdropUrl(session, item, maxWidth = 1280) {
  if (!session || !item?._plex) return null;
  const path =
    item._plex.art ||
    item._plex.grandparentArt ||
    item._plex.thumb ||
    item._plex.grandparentThumb;
  return plexPhotoUrl(session, path, maxWidth, Math.round((maxWidth * 9) / 16));
}

export function thumbUrl(session, item, maxWidth = 480) {
  if (!session || !item?._plex) return null;
  if (item.Type === 'Episode' && item._plex.thumb) {
    return plexPhotoUrl(session, item._plex.thumb, maxWidth, Math.round((maxWidth * 9) / 16));
  }
  return backdropUrl(session, item, maxWidth);
}

export async function getPlayback(client, session, item) {
  const hasFull = Boolean(item?._plex?.markersLoaded && item?.MediaSources?.length);
  const full = hasFull ? item : await getItem(client, session, item.Id);
  const source = full?.MediaSources?.[0] ?? null;
  const partKey = source?._plexPartKey;
  if (!partKey) {
    throw new Error('Plex item has no playable media file.');
  }

  const sep = partKey.includes('?') ? '&' : '?';
  const url = `${session.server}${partKey}${sep}X-Plex-Token=${encodeURIComponent(session.token)}`;
  const segments = extractPlexMarkers(full?._plex?.markers);

  const subtitles = [];
  for (const stream of source?.MediaStreams ?? []) {
    if (stream.Type === 'Subtitle' && stream.IsExternal && stream._plexKey) {
      const sSep = stream._plexKey.includes('?') ? '&' : '?';
      const subUrl = `${session.server}${stream._plexKey}${sSep}X-Plex-Token=${encodeURIComponent(session.token)}`;
      subtitles.push([
        subUrl,
        String(stream.DisplayTitle || stream.Language || `Subtitle ${stream.Index}`),
        String(stream.Language || ''),
        Boolean(stream.IsDefault)
      ]);
    }
  }

  return {
    url,
    method: 'DirectPlay',
    subtitles,
    segments,
    mediaSourceId: source?.Id ?? String(item.Id),
    playSessionId: `${session.deviceId}-${item.Id}`,
    source
  };
}

function reportTimeline(client, session, state, info) {
  const timeMs = Math.max(0, Math.round((Number(info.positionTicks) || 0) / TICKS_PER_MS));
  const durationMs = Math.max(0, Math.round((Number(info.durationTicks) || 0) / TICKS_PER_MS));
  const params = new URLSearchParams({
    ratingKey: String(info.itemId),
    key: `/library/metadata/${info.itemId}`,
    state,
    time: String(timeMs),
    duration: String(durationMs)
  });
  return plexRequest(client, session, `/:/timeline?${params}`).catch(() => {});
}

export function reportPlaybackStart(client, session, info) {
  return reportTimeline(client, session, 'playing', info);
}

export function reportPlaybackProgress(client, session, info) {
  return reportTimeline(client, session, info.isPaused ? 'paused' : 'playing', info);
}

export function reportPlaybackStopped(client, session, info) {
  return reportTimeline(client, session, 'stopped', info);
}

export function refreshLibrary(client, session) {
  return plexRequest(client, session, '/library/sections/all/refresh', { method: 'GET' });
}

export async function getLibraryPaths(client, session) {
  const data = await plexRequest(client, session, '/library/sections');
  const dirs = data?.MediaContainer?.Directory ?? [];
  let moviePath = '';
  let tvPath = '';
  for (const d of Array.isArray(dirs) ? dirs : []) {
    const loc = Array.isArray(d?.Location) ? String(d.Location[0]?.path ?? '').trim() : '';
    if (!loc) continue;
    if (!moviePath && d.type === 'movie') moviePath = loc;
    if (!tvPath && d.type === 'show') tvPath = loc;
  }
  return { moviePath, tvPath };
}
