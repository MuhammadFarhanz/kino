// M3U / M3U8 playlist provider (VOD movies, series & live streams).
//
// Parses any HTTP(S) M3U / M3U8 playlist into Kino's canonical item shape,
// groups entries by `group-title`, and stores favorites / watch progress
// locally so Direct Play via libmpv works with any self-hosted playlist.

import { getDeviceId, normalizeServerUrl } from '../session.js';

const playlistCache = new Map();

function hashId(input) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `m3u-${(h >>> 0).toString(36)}`;
}

function parseAttr(line, attr) {
  const re = new RegExp(`${attr}="([^"]*)"`, 'i');
  const m = re.exec(line);
  return m ? m[1].trim() : '';
}

export function parseM3U(text, baseUrl = '') {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const items = [];
  let pending = null;

  for (const line of lines) {
    if (line.startsWith('#EXTINF')) {
      const commaIdx = line.indexOf(',');
      const title = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
      const tvgName = parseAttr(line, 'tvg-name');
      const logo = parseAttr(line, 'tvg-logo');
      const group = parseAttr(line, 'group-title') || 'Playlist';
      pending = {
        name: title || tvgName || 'Untitled',
        logo,
        group
      };
    } else if (!line.startsWith('#')) {
      let streamUrl = line;
      if (baseUrl && !/^https?:\/\//i.test(streamUrl)) {
        try {
          streamUrl = new URL(streamUrl, baseUrl).toString();
        } catch {
          /* keep raw */
        }
      }
      const meta = pending ?? { name: streamUrl.split('/').pop() || 'Stream', logo: '', group: 'Playlist' };
      pending = null;
      items.push({
        Id: hashId(`${meta.group}|${meta.name}|${streamUrl}`),
        Name: meta.name,
        Type: 'Movie',
        Genres: [meta.group],
        Overview: '',
        UserData: { Played: false, PlaybackPositionTicks: 0, IsFavorite: false },
        _m3u: {
          url: streamUrl,
          logo: meta.logo || null,
          group: meta.group
        }
      });
    }
  }
  return items;
}

function stateKey(session) {
  return `kino.m3u.state:${session.userId}`;
}

function loadLocalState(session) {
  try {
    const raw = localStorage.getItem(stateKey(session));
    return raw ? JSON.parse(raw) : { favorites: {}, progress: {} };
  } catch {
    return { favorites: {}, progress: {} };
  }
}

function saveLocalState(session, state) {
  try {
    localStorage.setItem(stateKey(session), JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

function applyLocalState(session, items) {
  const st = loadLocalState(session);
  return items.map((item) => {
    const prog = st.progress?.[item.Id];
    return {
      ...item,
      UserData: {
        Played: Boolean(prog?.played),
        PlaybackPositionTicks: Number(prog?.ticks) || 0,
        LastPlayedDate: prog?.playedAt || undefined,
        IsFavorite: Boolean(st.favorites?.[item.Id])
      }
    };
  });
}

async function loadPlaylist(session, force = false) {
  const key = session.server;
  if (!force && playlistCache.has(key)) {
    return applyLocalState(session, playlistCache.get(key));
  }
  const res = await fetch(session.server);
  if (!res.ok) {
    throw new Error(`Playlist returned ${res.status}. Check the M3U URL.`);
  }
  const text = await res.text();
  const parsed = parseM3U(text, session.server);
  playlistCache.set(key, parsed);
  return applyLocalState(session, parsed);
}

export async function login(serverInput, label = '') {
  const url = normalizeServerUrl(serverInput);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Playlist returned ${res.status}. Check the M3U URL.`);
  }
  const text = await res.text();
  const parsed = parseM3U(text, url);
  if (!parsed.length) {
    throw new Error('No playable streams were found in this M3U playlist.');
  }
  playlistCache.set(url, parsed);
  return {
    type: 'm3u',
    server: url,
    token: 'm3u',
    userId: hashId(url),
    userName: String(label ?? '').trim() || 'Playlist',
    deviceId: getDeviceId()
  };
}

export async function getViews(session) {
  const items = await loadPlaylist(session);
  const groups = [...new Set(items.map((i) => i._m3u.group))];
  return {
    Items: groups.map((g) => ({
      Id: g,
      Name: g,
      CollectionType: 'movies',
      Type: 'CollectionFolder'
    }))
  };
}

export async function getItems(
  session,
  parentId,
  { startIndex = 0, limit = 300, genres = '', filters = '', searchTerm = '', sortBy = 'SortName', sortOrder = 'Ascending' } = {}
) {
  let items = await loadPlaylist(session);
  if (parentId) items = items.filter((i) => i._m3u.group === parentId);
  if (genres) {
    const g = genres.toLowerCase();
    items = items.filter((i) => i._m3u.group.toLowerCase() === g);
  }
  if (filters.includes('IsFavorite')) items = items.filter((i) => i.UserData?.IsFavorite);
  if (filters.includes('IsUnplayed')) items = items.filter((i) => !i.UserData?.Played);
  if (searchTerm) {
    const q = searchTerm.toLowerCase();
    items = items.filter(
      (i) => i.Name.toLowerCase().includes(q) || i._m3u.group.toLowerCase().includes(q)
    );
  }
  if (sortBy === 'Random') {
    items = [...items].sort(() => Math.random() - 0.5);
  } else {
    items = [...items].sort((a, b) => a.Name.localeCompare(b.Name));
    if (sortOrder === 'Descending') items.reverse();
  }
  const total = items.length;
  return { Items: items.slice(startIndex, startIndex + limit), TotalRecordCount: total };
}

export async function getItem(session, itemId) {
  const items = await loadPlaylist(session);
  return items.find((i) => i.Id === itemId) ?? null;
}

export async function getResumeItems(session, limit = 30) {
  const items = await loadPlaylist(session);
  const resumed = items
    .filter((i) => (i.UserData?.PlaybackPositionTicks ?? 0) > 0 || i.UserData?.LastPlayedDate)
    .sort(
      (a, b) =>
        (Date.parse(b.UserData?.LastPlayedDate ?? '') || 0) -
        (Date.parse(a.UserData?.LastPlayedDate ?? '') || 0)
    );
  return { Items: resumed.slice(0, limit) };
}

export async function getPlayedItems() {
  return { Items: [] };
}

export async function getRandomFeatured(session, limit = 20) {
  return getItems(session, '', { sortBy: 'Random', limit });
}

export async function getNextUp() {
  return { Items: [] };
}

export async function getLatestItems(session, limit = 20) {
  const items = await loadPlaylist(session);
  return items.slice(0, limit);
}

export async function getItemCounts(session) {
  const items = await loadPlaylist(session);
  return { MovieCount: items.length, SeriesCount: 0 };
}

export async function getSimilar(session, itemId, limit = 12) {
  const items = await loadPlaylist(session);
  const target = items.find((i) => i.Id === itemId);
  if (!target) return { Items: [] };
  const sameGroup = items.filter((i) => i.Id !== itemId && i._m3u.group === target._m3u.group);
  return { Items: sameGroup.slice(0, limit) };
}

export async function getSeasons() {
  return { Items: [] };
}

export async function getEpisodes() {
  return { Items: [] };
}

export async function getSeriesEpisodes() {
  return [];
}

export async function getMediaSegments() {
  return [];
}

export async function getFilters(session) {
  const items = await loadPlaylist(session);
  const Genres = [...new Set(items.map((i) => i._m3u.group))].sort();
  return { Genres, Years: [] };
}

export async function searchItems(session, term, limit = 48) {
  return getItems(session, '', { searchTerm: term, limit });
}

export async function setFavorite(session, itemId, favorite) {
  const st = loadLocalState(session);
  if (favorite) st.favorites[itemId] = true;
  else delete st.favorites[itemId];
  saveLocalState(session, st);
}

export async function setPlayed(session, itemId, played) {
  const st = loadLocalState(session);
  if (played) {
    st.progress[itemId] = { ticks: 0, played: true, playedAt: new Date().toISOString() };
  } else {
    delete st.progress[itemId];
  }
  saveLocalState(session, st);
}

export function imageUrl(session, item) {
  if (!session || !item?._m3u?.logo) return null;
  return item._m3u.logo;
}

export function backdropUrl(session, item) {
  return imageUrl(session, item);
}

export function thumbUrl(session, item) {
  return imageUrl(session, item);
}

export async function getPlayback(session, item) {
  const full = item?._m3u?.url ? item : await getItem(session, item.Id);
  if (!full?._m3u?.url) throw new Error('Stream URL not found in playlist.');
  return {
    url: full._m3u.url,
    method: 'DirectPlay',
    subtitles: [],
    segments: [],
    mediaSourceId: full.Id,
    playSessionId: full.Id,
    source: null
  };
}

export async function reportPlaybackStart(session, info) {
  const st = loadLocalState(session);
  st.progress[info.itemId] = {
    ticks: Number(info.positionTicks) || 0,
    played: false,
    playedAt: new Date().toISOString()
  };
  saveLocalState(session, st);
}

export async function reportPlaybackProgress(session, info) {
  return reportPlaybackStart(session, info);
}

export async function reportPlaybackStopped(session, info) {
  return reportPlaybackStart(session, info);
}
