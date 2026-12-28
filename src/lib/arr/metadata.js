import { httpGetJson, httpRequest } from './http.js';
import { cacheGet, cachePut } from '../cache.js';

const FEED_CACHE_TTL = 60 * 30; // 30 minutes — avoids rate limits & makes Discover instant
const CINEMETA = 'https://v3-cinemeta.strem.io';
const TVMAZE = 'https://api.tvmaze.com';
const ANILIST = 'https://graphql.anilist.co';
const JIKAN = 'https://api.jikan.moe/v4';
const TMDB = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p';

const ANILIST_MEDIA_FIELDS = `
  id
  idMal
  title { english romaji native }
  seasonYear
  startDate { year }
  description(asHtml: false)
  coverImage { extraLarge large }
  bannerImage
  averageScore
  genres
  episodes
  duration
  status
`;

export function normalizeAniListAnime(m) {
  const aniId = String(m?.id ?? '');
  const malId = m?.idMal ? String(m.idMal) : '';
  const title = m?.title?.english || m?.title?.romaji || m?.title?.native || 'Untitled';
  const year = m?.seasonYear || m?.startDate?.year || null;
  const poster = m?.coverImage?.extraLarge || m?.coverImage?.large || '';
  const backdrop = m?.bannerImage || poster;
  const score = typeof m?.averageScore === 'number' && m.averageScore > 0
    ? Number((m.averageScore / 10).toFixed(1))
    : null;
  const overview = String(m?.description ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const directors = [];
  const writers = [];
  const studios = [];
  const cast = [];

  if (Array.isArray(m?.studios?.nodes)) {
    for (const st of m.studios.nodes) {
      if (st?.name) studios.push(st.name);
    }
  }
  if (Array.isArray(m?.staff?.edges)) {
    for (const edge of m.staff.edges) {
      const name = edge?.node?.name?.full;
      const role = String(edge?.role ?? '').toLowerCase();
      if (!name) continue;
      if (role.includes('director') && !role.includes('art') && !role.includes('sound')) {
        if (!directors.includes(name)) directors.push(name);
      } else if (role.includes('original creator') || role.includes('series composition')) {
        if (!writers.includes(name)) writers.push(name);
      }
    }
  }
  if (Array.isArray(m?.characters?.edges)) {
    for (const edge of m.characters.edges.slice(0, 12)) {
      const charName = edge?.node?.name?.full;
      const va = edge?.voiceActors?.[0];
      if (!charName && !va?.name?.full) continue;
      cast.push({
        name: va?.name?.full || charName,
        role: va?.name?.full ? charName : edge?.role || '',
        photo: va?.image?.medium || edge?.node?.image?.medium || ''
      });
    }
  }

  const trailerUrl =
    m?.trailer?.site === 'youtube' && m?.trailer?.id
      ? `https://www.youtube.com/watch?v=${m.trailer.id}`
      : '';

  const relatedSeasons = [];
  if (Array.isArray(m?.relations?.edges)) {
    for (const edge of m.relations.edges) {
      const relType = String(edge?.relationType ?? '');
      const node = edge?.node;
      if (!node?.id || (relType !== 'PREQUEL' && relType !== 'SEQUEL')) continue;
      if (node.format && !['TV', 'TV_SHORT', 'ONA', 'OVA'].includes(node.format)) continue;
      relatedSeasons.push({
        id: `anilist:${node.id}`,
        anilistId: String(node.id),
        malId: node.idMal ? String(node.idMal) : '',
        type: 'series',
        isAnime: true,
        relationType: relType,
        title: node.title?.english || node.title?.romaji || 'Related Season',
        year: node.seasonYear || null,
        episodeCount: Number(node.episodes ?? 0) || null,
        poster: node.coverImage?.large || ''
      });
    }
  }

  return {
    id: `anilist:${aniId}`,
    anilistId: aniId,
    malId,
    imdbId: '',
    tmdbId: '',
    type: 'series',
    isAnime: true,
    title,
    originalTitle: m?.title?.romaji && m.title.romaji !== title ? m.title.romaji : '',
    year,
    overview,
    poster,
    backdrop,
    rating: score,
    genres: Array.isArray(m?.genres) ? m.genres : [],
    runtime: m?.duration ? `${m.duration} min` : '',
    status: m?.status || '',
    episodeCount: Number(m?.episodes ?? 0) || null,
    tagline: '',
    directors,
    writers,
    studios,
    cast,
    country: 'Japan',
    awards: '',
    trailerUrl,
    relatedSeasons,
    seasons: []
  };
}

async function queryAniList(query, variables = {}) {
  const res = await httpRequest(ANILIST, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
    timeoutMs: 10000
  });
  if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
  const payload = await res.json();
  if (payload?.errors?.length) throw new Error(payload.errors[0].message || 'AniList error');
  return payload?.data;
}

export function normalizeJikanAnime(item) {
  const malId = String(item?.mal_id ?? '');
  const title = item?.title_english || item?.title || 'Untitled';
  const year = item?.year || item?.aired?.prop?.from?.year || null;
  const poster =
    item?.images?.webp?.large_image_url ||
    item?.images?.jpg?.large_image_url ||
    item?.images?.jpg?.image_url ||
    '';
  const backdrop =
    item?.trailer?.images?.maximum_image_url ||
    item?.trailer?.images?.large_image_url ||
    poster;
  const genres = [
    ...(Array.isArray(item?.genres) ? item.genres.map((g) => g.name) : []),
    ...(Array.isArray(item?.themes) ? item.themes.map((g) => g.name) : [])
  ].filter(Boolean);

  return {
    id: `mal:${malId}`,
    malId,
    imdbId: '',
    tmdbId: '',
    type: 'series',
    isAnime: true,
    title,
    originalTitle: item?.title && item.title !== title ? item.title : '',
    year,
    overview: item?.synopsis || '',
    poster,
    backdrop,
    rating: typeof item?.score === 'number' && item.score > 0 ? Number(item.score.toFixed(1)) : null,
    genres,
    runtime: item?.duration && item.duration !== 'Unknown' ? item.duration : '',
    status: item?.status || '',
    episodeCount: Number(item?.episodes ?? 0) || null,
    seasons: []
  };
}

const JIKAN_GENRE_IDS = {
  Action: 1,
  Adventure: 2,
  Comedy: 4,
  Drama: 8,
  Fantasy: 10,
  Horror: 14,
  Mystery: 7,
  Romance: 22,
  'Sci-Fi': 24,
  Thriller: 41,
  Crime: 7,
  Family: 15,
  History: 13,
  War: 38
};

export async function getAnimeFeed({
  filter = 'airing',
  genres = [],
  excludeGenres = [],
  page = 1,
  limit = 24
} = {}) {
  const genreList = Array.isArray(genres) ? genres.filter(Boolean) : [];
  const excludeList = Array.isArray(excludeGenres) ? excludeGenres.filter(Boolean) : [];
  const pageNum = Math.max(1, Number(page) || 1);
  const cacheKey = `arr:anime:${filter}:${genreList.join(',')}:${excludeList.join(',')}:p${pageNum}:l${limit}`;
  const cached = await cacheGet(cacheKey);
  if (Array.isArray(cached) && cached.length > 0) return cached;

  // Primary: AniList GraphQL (fast, reliable, zero API key, native pagination & multi-genre)
  try {
    const vars = { page: pageNum, perPage: Math.min(30, limit) };
    const args = ['type: ANIME', 'isAdult: false'];
    if (filter === 'airing') {
      args.push('status: RELEASING', 'sort: TRENDING_DESC');
    } else if (filter === 'bypopularity') {
      args.push('sort: POPULARITY_DESC');
    } else {
      args.push('sort: SCORE_DESC');
    }
    if (genreList.length > 0) {
      vars.genreIn = genreList;
      args.push('genre_in: $genreIn');
    }
    if (excludeList.length > 0) {
      vars.genreNotIn = excludeList;
      args.push('genre_not_in: $genreNotIn');
    }
    const varDefs = [
      '$page: Int',
      '$perPage: Int',
      ...(genreList.length > 0 ? ['$genreIn: [String]'] : []),
      ...(excludeList.length > 0 ? ['$genreNotIn: [String]'] : [])
    ].join(', ');
    const gql = `query (${varDefs}) { Page(page: $page, perPage: $perPage) { media(${args.join(', ')}) { ${ANILIST_MEDIA_FIELDS} } } }`;
    const data = await queryAniList(gql, vars);
    const list = Array.isArray(data?.Page?.media) ? data.Page.media : [];
    if (list.length > 0) {
      const normalized = list.map(normalizeAniListAnime);
      cachePut(cacheKey, normalized, FEED_CACHE_TTL);
      return normalized;
    }
  } catch {
    /* fall back to Jikan */
  }

  if (genreList.length > 0 || excludeList.length > 0) {
    const ids = genreList.map((g) => JIKAN_GENRE_IDS[g]).filter(Boolean);
    const exIds = excludeList.map((g) => JIKAN_GENRE_IDS[g]).filter(Boolean);
    const qs = new URLSearchParams({
      page: String(pageNum),
      limit: String(Math.min(25, limit)),
      order_by: 'score',
      sort: 'desc',
      sfw: 'true'
    });
    if (ids.length > 0) qs.set('genres', ids.join(','));
    if (exIds.length > 0) qs.set('genres_exclude', exIds.join(','));
    const data = await httpGetJson(`${JIKAN}/anime?${qs.toString()}`, { timeoutMs: 10000 });
    const list = Array.isArray(data?.data) ? data.data : [];
    const normalized = list.map(normalizeJikanAnime);
    if (normalized.length > 0) cachePut(cacheKey, normalized, FEED_CACHE_TTL);
    return normalized;
  }

  const qs = new URLSearchParams({ page: String(pageNum), limit: String(Math.min(25, limit)) });
  if (filter) qs.set('filter', filter);
  const data = await httpGetJson(`${JIKAN}/top/anime?${qs.toString()}`, { timeoutMs: 10000 });
  const list = Array.isArray(data?.data) ? data.data : [];
  const normalized = list.map(normalizeJikanAnime);
  if (normalized.length > 0) cachePut(cacheKey, normalized, FEED_CACHE_TTL);
  return normalized;
}

export async function searchAnime(query, limit = 24) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  try {
    const gql = `query ($search: String, $perPage: Int) {
      Page(page: 1, perPage: $perPage) {
        media(type: ANIME, isAdult: false, search: $search, sort: POPULARITY_DESC) {
          ${ANILIST_MEDIA_FIELDS}
        }
      }
    }`;
    const data = await queryAniList(gql, { search: q, perPage: Math.min(30, limit) });
    const list = Array.isArray(data?.Page?.media) ? data.Page.media : [];
    if (list.length > 0) return list.map(normalizeAniListAnime);
  } catch {
    /* fall back to Jikan */
  }

  const qs = new URLSearchParams({ q, limit: String(Math.min(25, limit)), sfw: 'true' });
  const data = await httpGetJson(`${JIKAN}/anime?${qs.toString()}`, { timeoutMs: 10000 });
  const list = Array.isArray(data?.data) ? data.data : [];
  return list.map(normalizeJikanAnime);
}

function normalizeCinemetaItem(meta, fallbackType = 'movie') {
  const type = meta?.type === 'series' ? 'series' : fallbackType;
  const id = String(meta?.imdb_id || meta?.id || '');
  const yearMatch = String(meta?.releaseInfo || meta?.year || '').match(/\d{4}/);
  const year = yearMatch ? Number(yearMatch[0]) : null;
  const rating = meta?.imdbRating ? Number(meta.imdbRating) : null;

  const seasonsMap = new Map();
  if (Array.isArray(meta?.videos)) {
    for (const v of meta.videos) {
      const seasonNum = Number(v?.season ?? 0);
      const episodeNum = Number(v?.episode ?? v?.number ?? 0);
      if (seasonNum <= 0 || episodeNum <= 0) continue;
      if (!seasonsMap.has(seasonNum)) seasonsMap.set(seasonNum, []);
      seasonsMap.get(seasonNum).push({
        id: v.id || `${id}:${seasonNum}:${episodeNum}`,
        seasonNumber: seasonNum,
        episodeNumber: episodeNum,
        title: v.title || v.name || `Episode ${episodeNum}`,
        overview: v.overview || v.description || '',
        thumbnail: v.thumbnail || '',
        released: v.released || v.firstAired || ''
      });
    }
  }

  const seasons = Array.from(seasonsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNumber, episodes]) => ({
      seasonNumber,
      episodes: episodes.sort((a, b) => a.episodeNumber - b.episodeNumber)
    }));

  const links = Array.isArray(meta?.links) ? meta.links : [];
  const linkNames = (cat) =>
    links
      .filter((l) => String(l?.category ?? '').toLowerCase() === cat && l?.name)
      .map((l) => String(l.name).trim());

  let directors = Array.isArray(meta?.director)
    ? meta.director.filter(Boolean)
    : meta?.director
      ? [String(meta.director)]
      : [];
  if (directors.length === 0) directors = linkNames('directors');

  let writers = Array.isArray(meta?.writer)
    ? meta.writer.filter(Boolean)
    : meta?.writer
      ? [String(meta.writer)]
      : [];
  if (writers.length === 0) writers = linkNames('writers');

  const cast = [];
  if (Array.isArray(meta?.credits_cast) && meta.credits_cast.length > 0) {
    for (const c of meta.credits_cast.slice(0, 14)) {
      if (!c?.name) continue;
      cast.push({
        name: c.name,
        role: c.character || '',
        photo: c.profile_path
          ? String(c.profile_path).startsWith('http')
            ? c.profile_path
            : `${TMDB_IMG}/w185${c.profile_path}`
          : ''
      });
    }
  } else {
    const rawCast =
      Array.isArray(meta?.cast) && meta.cast.length > 0 ? meta.cast : linkNames('cast');
    for (const name of rawCast.slice(0, 14)) {
      if (typeof name === 'string' && name.trim()) {
        cast.push({ name: name.trim(), role: '', photo: '' });
      }
    }
  }
  const trailerSource =
    (Array.isArray(meta?.trailers) && meta.trailers[0]?.source) ||
    (Array.isArray(meta?.trailerStreams) && meta.trailerStreams[0]?.ytId) ||
    '';
  const trailerUrl = trailerSource ? `https://www.youtube.com/watch?v=${trailerSource}` : '';
  const released = meta?.released ? String(meta.released).slice(0, 10) : '';

  return {
    id,
    imdbId: id.startsWith('tt') ? id : '',
    tmdbId: '',
    type,
    title: meta?.name || meta?.title || 'Untitled',
    year,
    released,
    overview: meta?.description || '',
    poster: meta?.poster || '',
    backdrop: meta?.background || '',
    rating: Number.isFinite(rating) ? rating : null,
    genres: Array.isArray(meta?.genres) ? meta.genres : Array.isArray(meta?.genre) ? meta.genre : [],
    runtime: meta?.runtime || '',
    status: meta?.status || '',
    tagline: '',
    directors,
    writers,
    studios: [],
    cast,
    country: meta?.country || '',
    awards: meta?.awards || '',
    trailerUrl,
    seasons
  };
}

function tmdbHeaders(apiKey) {
  const key = String(apiKey ?? '').trim();
  if (key.length > 40 && key.includes('.')) {
    return { Authorization: `Bearer ${key}`, Accept: 'application/json' };
  }
  return { Accept: 'application/json' };
}

function tmdbUrl(path, apiKey, params = {}) {
  const key = String(apiKey ?? '').trim();
  const qs = new URLSearchParams(params);
  if (!(key.length > 40 && key.includes('.'))) {
    qs.set('api_key', key);
  }
  return `${TMDB}${path}?${qs.toString()}`;
}

function normalizeTmdbItem(item, typeHint) {
  const type = typeHint || (item?.media_type === 'tv' ? 'series' : 'movie');
  const title = item?.title || item?.name || 'Untitled';
  const dateStr = item?.release_date || item?.first_air_date || '';
  const year = dateStr ? Number(dateStr.slice(0, 4)) || null : null;
  const tmdbId = String(item?.id ?? '');
  const imdbId = item?.external_ids?.imdb_id || item?.imdb_id || '';
  const directors = [];
  const writers = [];
  if (Array.isArray(item?.created_by)) {
    for (const c of item.created_by) {
      if (c?.name && !directors.includes(c.name)) directors.push(c.name);
    }
  }
  if (Array.isArray(item?.credits?.crew)) {
    for (const person of item.credits.crew) {
      if (!person?.name) continue;
      if (person.job === 'Director' && !directors.includes(person.name)) {
        directors.push(person.name);
      } else if (
        (person.job === 'Writer' || person.job === 'Screenplay' || person.job === 'Creator') &&
        !writers.includes(person.name)
      ) {
        writers.push(person.name);
      }
    }
  }
  const cast = Array.isArray(item?.credits?.cast)
    ? item.credits.cast.slice(0, 14).map((c) => ({
        name: c.name || '',
        role: c.character || '',
        photo: c.profile_path ? `${TMDB_IMG}/w185${c.profile_path}` : ''
      })).filter((c) => c.name)
    : [];
  const studios = Array.isArray(item?.production_companies)
    ? item.production_companies.slice(0, 3).map((p) => p.name).filter(Boolean)
    : [];
  const ytTrailer = Array.isArray(item?.videos?.results)
    ? item.videos.results.find((v) => v.site === 'YouTube' && v.type === 'Trailer') ||
      item.videos.results.find((v) => v.site === 'YouTube')
    : null;
  const country = Array.isArray(item?.production_countries)
    ? item.production_countries.map((c) => c.name).filter(Boolean).slice(0, 2).join(', ')
    : '';

  return {
    id: imdbId || `tmdb:${type}:${tmdbId}`,
    imdbId,
    tmdbId,
    type,
    title,
    year,
    released: dateStr || '',
    overview: item?.overview || '',
    poster: item?.poster_path ? `${TMDB_IMG}/w500${item.poster_path}` : '',
    backdrop: item?.backdrop_path ? `${TMDB_IMG}/w1280${item.backdrop_path}` : '',
    rating: typeof item?.vote_average === 'number' && item.vote_average > 0
      ? Number(item.vote_average.toFixed(1))
      : null,
    genres: Array.isArray(item?.genres) ? item.genres.map((g) => g.name).filter(Boolean) : [],
    runtime: item?.runtime ? `${item.runtime} min` : '',
    status: item?.status || '',
    tagline: item?.tagline || '',
    directors,
    writers,
    studios,
    cast,
    country,
    awards: '',
    trailerUrl: ytTrailer?.key ? `https://www.youtube.com/watch?v=${ytTrailer.key}` : '',
    seasons: []
  };
}

const TMDB_GENRE_IDS = {
  movie: {
    Action: 28,
    Adventure: 12,
    Animation: 16,
    Comedy: 35,
    Crime: 80,
    Documentary: 99,
    Drama: 18,
    Family: 10751,
    Fantasy: 14,
    History: 36,
    Horror: 27,
    Mystery: 9648,
    Romance: 10749,
    'Sci-Fi': 878,
    Thriller: 53,
    War: 10752
  },
  series: {
    Action: 10759,
    Adventure: 10759,
    Animation: 16,
    Comedy: 35,
    Crime: 80,
    Documentary: 99,
    Drama: 18,
    Family: 10751,
    Fantasy: 10765,
    History: 10768,
    Horror: 9648,
    Mystery: 9648,
    Romance: 18,
    'Sci-Fi': 10765,
    Thriller: 80,
    War: 10768
  }
};

export const DISCOVER_GENRES = [
  'Action',
  'Adventure',
  'Animation',
  'Comedy',
  'Crime',
  'Documentary',
  'Drama',
  'Family',
  'Fantasy',
  'History',
  'Horror',
  'Mystery',
  'Romance',
  'Sci-Fi',
  'Thriller',
  'War'
];

function genreMatchesItem(itemGenres, target) {
  const t = String(target ?? '').toLowerCase();
  return (itemGenres ?? []).some((g) => {
    const gl = String(g ?? '').toLowerCase();
    if (gl === t || gl.includes(t)) return true;
    if (t === 'sci-fi' && (gl.includes('science fiction') || gl.includes('sci-fi'))) return true;
    return false;
  });
}

export function filterAndSortMedia(
  items,
  {
    includeGenres = [],
    excludeGenres = [],
    matchMode = 'all', // 'all' (AND) | 'any' (OR)
    minRating = 0,
    era = 'any', // 'any' | '2025+' | '2020s' | '2010s' | '2000s' | 'classic'
    sortBy = 'popular' // 'popular' | 'rating' | 'newest'
  } = {}
) {
  const inc = Array.isArray(includeGenres) ? includeGenres.filter(Boolean) : [];
  const exc = Array.isArray(excludeGenres) ? excludeGenres.filter(Boolean) : [];
  const minR = Number(minRating) || 0;

  let out = (Array.isArray(items) ? items : []).filter((item) => {
    if (!item) return false;
    const gList = Array.isArray(item.genres) ? item.genres : [];

    if (exc.length > 0 && exc.some((eg) => genreMatchesItem(gList, eg))) {
      return false;
    }

    if (inc.length > 0 && gList.length > 0) {
      const ok =
        matchMode === 'any'
          ? inc.some((ig) => genreMatchesItem(gList, ig))
          : inc.every((ig) => genreMatchesItem(gList, ig));
      if (!ok) return false;
    }

    if (minR > 0 && (item.rating == null || item.rating < minR)) {
      return false;
    }

    if (era && era !== 'any') {
      const y = Number(item.year) || 0;
      if (!y) return false;
      if (era === '2025+' && y < 2025) return false;
      if (era === '2020s' && (y < 2020 || y > 2029)) return false;
      if (era === '2010s' && (y < 2010 || y > 2019)) return false;
      if (era === '2000s' && (y < 2000 || y > 2009)) return false;
      if (era === 'classic' && y >= 2000) return false;
    }

    return true;
  });

  if (sortBy === 'rating') {
    out = [...out].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || (b.year ?? 0) - (a.year ?? 0));
  } else if (sortBy === 'newest') {
    out = [...out].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || (b.rating ?? 0) - (a.rating ?? 0));
  }
  return out;
}

function normalizeTvMazeShow(s) {
  const imdbId = s?.externals?.imdb || '';
  const year = s?.premiered ? Number(String(s.premiered).slice(0, 4)) || null : null;
  const rating = typeof s?.rating?.average === 'number' && s.rating.average > 0
    ? Number(s.rating.average.toFixed(1))
    : null;
  const overview = String(s?.summary ?? '').replace(/<[^>]+>/g, '').trim();
  return {
    id: imdbId || `tvmaze:${s.id}`,
    imdbId,
    tmdbId: '',
    type: 'series',
    title: s?.name || 'Untitled',
    year,
    released: s?.premiered || '',
    overview,
    poster: s?.image?.original || s?.image?.medium || '',
    backdrop: s?.image?.original || '',
    rating,
    genres: Array.isArray(s?.genres) ? s.genres : [],
    runtime: s?.averageRuntime ? `${s.averageRuntime} min` : '',
    status: s?.status || '',
    tagline: '',
    directors: [],
    writers: [],
    studios: s?.network?.name ? [s.network.name] : s?.webChannel?.name ? [s.webChannel.name] : [],
    cast: [],
    country: s?.network?.country?.name || '',
    awards: '',
    trailerUrl: '',
    seasons: []
  };
}

export async function getCatalogFeed({
  type = 'movie',
  catalog = 'top', // 'top' | 'imdbRating' | 'year'
  genre = '',
  genres = [],
  matchMode = 'all',
  page = 1,
  limit = 24,
  tmdbApiKey = ''
} = {}) {
  const catalogType = type === 'series' ? 'series' : 'movie';
  const genreList = Array.from(
    new Set([...(Array.isArray(genres) ? genres : []), ...(genre ? [genre] : [])].filter(Boolean))
  );
  const pageNum = Math.max(1, Number(page) || 1);
  const key = String(tmdbApiKey ?? '').trim();

  const cacheKey = `arr:cat:v4:${key ? 'tmdb' : 'cm'}:${catalogType}:${catalog}:${genreList.join(',')}:${matchMode}:p${pageNum}:l${limit}`;
  const cached = await cacheGet(cacheKey);
  if (Array.isArray(cached) && cached.length > 0) return cached;

  if (key) {
    try {
      const mediaType = catalogType === 'series' ? 'tv' : 'movie';
      let path = `/trending/${mediaType}/week`;
      const params = { page: String(pageNum) };
      if (genreList.length > 0) {
        const gids = genreList.map((g) => TMDB_GENRE_IDS[catalogType]?.[g]).filter(Boolean);
        if (gids.length > 0) {
          path = `/discover/${mediaType}`;
          params.with_genres = matchMode === 'any' ? gids.join('|') : gids.join(',');
          params.sort_by = catalog === 'imdbRating' ? 'vote_average.desc' : 'popularity.desc';
          if (catalog === 'imdbRating') {
            params['vote_count.gte'] = catalogType === 'series' ? '800' : '1500';
          }
        }
      } else if (catalog === 'imdbRating') {
        // Use /discover with a high vote_count floor instead of /top_rated (which only requires
        // 200 votes and surfaces obscure low-vote shows/telenovelas).
        path = `/discover/${mediaType}`;
        params.sort_by = 'vote_average.desc';
        params['vote_count.gte'] = catalogType === 'series' ? '2500' : '5000';
      } else if (catalog === 'year') {
        path = catalogType === 'series' ? '/tv/on_the_air' : '/movie/now_playing';
      }
      const data = await httpGetJson(tmdbUrl(path, key, params), {
        headers: tmdbHeaders(key)
      });
      if (Array.isArray(data?.results) && data.results.length > 0) {
        const normalized = data.results.slice(0, limit).map((item) => normalizeTmdbItem(item, catalogType));
        cachePut(cacheKey, normalized, FEED_CACHE_TTL);
        return normalized;
      }
    } catch {
      /* fall back to Cinemeta */
    }
  }

  const skip = (pageNum - 1) * limit;

  // Multi-genre Cinemeta support: fetch each selected genre feed in parallel,
  // then apply AND (intersection) or OR (union) matching cleanly.
  if (genreList.length > 1) {
    const feeds = await Promise.all(
      genreList.map((g) => {
        const extra = skip > 0 ? `genre=${encodeURIComponent(g)}&skip=${skip}` : `genre=${encodeURIComponent(g)}`;
        return httpGetJson(`${CINEMETA}/catalog/${catalogType}/top/${extra}.json`)
          .then((d) => (Array.isArray(d?.metas) ? d.metas.map((m) => normalizeCinemetaItem(m, catalogType)) : []))
          .catch(() => []);
      })
    );
    const byId = new Map();
    for (let i = 0; i < feeds.length; i++) {
      for (const item of feeds[i]) {
        const prev = byId.get(item.id);
        if (!prev) {
          const tagMatches = genreList.filter((wg) => genreMatchesItem(item.genres, wg)).length;
          byId.set(item.id, { item, hits: Math.max(1, tagMatches) });
        } else {
          prev.hits = Math.max(prev.hits + 1, genreList.filter((wg) => genreMatchesItem(item.genres, wg)).length);
        }
      }
    }
    let result;
    if (matchMode === 'any') {
      result = Array.from(byId.values())
        .sort((a, b) => b.hits - a.hits || (b.item.rating ?? 0) - (a.item.rating ?? 0))
        .slice(0, limit)
        .map((entry) => entry.item);
    } else {
      result = Array.from(byId.values())
        .filter((entry) => entry.hits >= genreList.length)
        .map((entry) => entry.item)
        .slice(0, limit);
    }
    if (result.length > 0) cachePut(cacheKey, result, FEED_CACHE_TTL);
    return result;
  }

  // Cinemeta's /imdbRating catalog is unsorted and full of unrated placeholders.
  // For Top Rated TV Series, use TVMaze's high-popularity rated index with Bayesian weighting
  // so widely-watched acclaimed series (Breaking Bad, The Wire, GoT, etc.) always rank above niche entries.
  if (catalog === 'imdbRating' && genreList.length === 0 && catalogType === 'series') {
    try {
      const tvmPage = Math.max(0, pageNum - 1);
      const raw = await httpGetJson(`${TVMAZE}/shows?page=${tvmPage}`, { timeoutMs: 10000 });
      if (Array.isArray(raw) && raw.length > 0) {
        const bayesianTv = (s) => {
          const r = Number(s?.rating?.average ?? 0);
          const w = Math.max(0, Number(s?.weight ?? 0) - 80); // TVMaze weight 0..100
          return (w / (w + 10)) * r + (10 / (w + 10)) * 7.2;
        };
        const rated = raw
          .filter((s) => (s?.rating?.average ?? 0) >= 8.2 && (s?.weight ?? 0) >= 96 && s?.image?.medium)
          .sort((a, b) => bayesianTv(b) - bayesianTv(a) || b.weight - a.weight)
          .slice(0, limit)
          .map(normalizeTvMazeShow);
        if (rated.length > 0) {
          cachePut(cacheKey, rated, FEED_CACHE_TTL);
          return rated;
        }
      }
    } catch {
      /* fall through to Cinemeta sorted top */
    }
  }

  // For Top Rated Movies (without TMDB key), pull Cinemeta's popular catalog, require established
  // viewership (popularities.trakt / moviedb) and apply IMDb-style Bayesian weighting so obscure
  // low-vote / unreleased festival films don't outrank widely acclaimed classics.
  if (catalog === 'imdbRating' && genreList.length === 0) {
    const cmSkip = (pageNum - 1) * 48;
    const topUrl = cmSkip > 0
      ? `${CINEMETA}/catalog/${catalogType}/top/skip=${cmSkip}.json`
      : `${CINEMETA}/catalog/${catalogType}/top.json`;
    const data = await httpGetJson(topUrl);
    const metas = Array.isArray(data?.metas) ? data.metas : [];
    const currentYear = new Date().getFullYear();
    const bayesianMovie = (rawMeta, norm) => {
      const r = norm.rating ?? 0;
      const v = Math.max(0, Number(rawMeta?.popularities?.trakt ?? 0));
      const m = 300; // minimum viewership smoothing factor
      const c = 7.1; // prior mean rating
      return (v / (v + m)) * r + (m / (v + m)) * c;
    };
    const scored = metas
      .map((raw) => ({ raw, norm: normalizeCinemetaItem(raw, catalogType) }))
      .filter(({ raw, norm }) => {
        if (norm.rating == null || norm.rating < 7.5) return false;
        const trakt = Number(raw?.popularities?.trakt ?? 0);
        const tmdbPop = Number(raw?.popularities?.moviedb ?? 0);
        // Require real audience volume; stricter for brand-new/unreleased current-year titles
        if (norm.year && norm.year >= currentYear && trakt < 600) return false;
        return trakt >= 150 || tmdbPop >= 40;
      })
      .sort((a, b) => bayesianMovie(b.raw, b.norm) - bayesianMovie(a.raw, a.norm))
      .slice(0, limit)
      .map((entry) => entry.norm);
    if (scored.length > 0) cachePut(cacheKey, scored, FEED_CACHE_TTL);
    return scored;
  }

  let url = `${CINEMETA}/catalog/${catalogType}/${catalog}.json`;
  if (genreList.length === 1) {
    const extra = skip > 0
      ? `genre=${encodeURIComponent(genreList[0])}&skip=${skip}`
      : `genre=${encodeURIComponent(genreList[0])}`;
    url = `${CINEMETA}/catalog/${catalogType}/top/${extra}.json`;
  } else if (catalog === 'year') {
    const currentYear = String(new Date().getFullYear());
    const extra = skip > 0 ? `genre=${currentYear}&skip=${skip}` : `genre=${currentYear}`;
    url = `${CINEMETA}/catalog/${catalogType}/year/${extra}.json`;
  } else if (skip > 0) {
    url = `${CINEMETA}/catalog/${catalogType}/${catalog}/skip=${skip}.json`;
  }

  const data = await httpGetJson(url);
  const metas = Array.isArray(data?.metas) ? data.metas : [];
  const normalized = metas.slice(0, limit).map((m) => normalizeCinemetaItem(m, catalogType));
  if (normalized.length > 0) cachePut(cacheKey, normalized, FEED_CACHE_TTL);
  return normalized;
}

export async function getTrending(type = 'movie', { tmdbApiKey = '' } = {}) {
  return getCatalogFeed({ type, catalog: 'top', limit: 24, tmdbApiKey });
}

export async function searchCatalog(query, { type = 'all', tmdbApiKey = '' } = {}) {
  const q = String(query ?? '').trim();
  if (!q) return [];

  if (type === 'anime') {
    return searchAnime(q, 24);
  }

  const key = String(tmdbApiKey ?? '').trim();
  if (key) {
    try {
      const endpoint =
        type === 'movie' ? '/search/movie' : type === 'series' ? '/search/tv' : '/search/multi';
      const data = await httpGetJson(tmdbUrl(endpoint, key, { query: q }), {
        headers: tmdbHeaders(key)
      });
      const results = (data?.results ?? [])
        .filter((r) => type !== 'all' || r.media_type === 'movie' || r.media_type === 'tv')
        .slice(0, 30)
        .map((r) => normalizeTmdbItem(r, type === 'all' ? undefined : type));
      if (results.length > 0) return results;
    } catch {
      /* fall back to Cinemeta */
    }
  }

  const tasks = [];
  if (type === 'all' || type === 'movie') {
    tasks.push(
      httpGetJson(`${CINEMETA}/catalog/movie/top/search=${encodeURIComponent(q)}.json`)
        .then((d) => (d?.metas ?? []).map((m) => normalizeCinemetaItem(m, 'movie')))
        .catch(() => [])
    );
  }
  if (type === 'all' || type === 'series') {
    tasks.push(
      httpGetJson(`${CINEMETA}/catalog/series/top/search=${encodeURIComponent(q)}.json`)
        .then((d) => (d?.metas ?? []).map((m) => normalizeCinemetaItem(m, 'series')))
        .catch(() => [])
    );
  }

  const lists = await Promise.all(tasks);
  // Interleave movies and series when type === 'all'
  if (lists.length === 2) {
    const out = [];
    const maxLen = Math.max(lists[0].length, lists[1].length);
    for (let i = 0; i < maxLen && out.length < 36; i++) {
      if (lists[0][i]) out.push(lists[0][i]);
      if (lists[1][i]) out.push(lists[1][i]);
    }
    return out;
  }
  return (lists[0] ?? []).slice(0, 36);
}

function stripSeasonSuffix(title) {
  return String(title ?? '')
    .replace(/\b(season\s*\d+|part\s*\d+|\d+(?:st|nd|rd|th)\s+season|cour\s*\d+|final\s+season)\b/gi, '')
    .replace(/[:\-–—\s]+$/g, '')
    .trim();
}

async function fetchTvMazeSeasons(item) {
  let eps = [];
  if (item?.imdbId) {
    try {
      const show = await httpGetJson(
        `${TVMAZE}/lookup/shows?imdb=${encodeURIComponent(item.imdbId)}`,
        { timeoutMs: 7000 }
      );
      if (show?.id) {
        const list = await httpGetJson(`${TVMAZE}/shows/${show.id}/episodes`, { timeoutMs: 7000 });
        if (Array.isArray(list)) eps = list;
      }
    } catch {
      /* try title search below */
    }
  }
  if (eps.length === 0 && item?.title) {
    const cleanTitle = stripSeasonSuffix(item.title) || item.title;
    try {
      const results = await httpGetJson(
        `${TVMAZE}/search/shows?q=${encodeURIComponent(cleanTitle)}`,
        { timeoutMs: 7000 }
      );
      if (Array.isArray(results) && results.length > 0) {
        const candidates = results.map((r) => r?.show).filter(Boolean);
        let picked = null;
        if (item.isAnime) {
          // For anime, only match Animation/Anime shows (never live-action adaptations like One Piece Live Action)
          picked = candidates.find(
            (s) =>
              String(s.type ?? '').toLowerCase() === 'animation' ||
              (Array.isArray(s.genres) && s.genres.some((g) => /anime/i.test(g)))
          );
        } else {
          picked =
            candidates.find(
              (s) => item.year && String(s.premiered ?? '').startsWith(String(item.year))
            ) ?? candidates[0];
        }
        if (picked?.id) {
          const list = await httpGetJson(`${TVMAZE}/shows/${picked.id}/episodes`, { timeoutMs: 7000 });
          if (Array.isArray(list)) eps = list;
        }
      }
    } catch {
      /* ignore */
    }
  }
  if (eps.length === 0) return [];

  const seasonsMap = new Map();
  for (const ep of eps) {
    const sNum = Number(ep?.season ?? 0);
    const eNum = Number(ep?.number ?? 0);
    if (sNum <= 0 || eNum <= 0) continue;
    if (!seasonsMap.has(sNum)) seasonsMap.set(sNum, []);
    seasonsMap.get(sNum).push({
      id: `${item.imdbId || item.id}:${sNum}:${eNum}`,
      seasonNumber: sNum,
      episodeNumber: eNum,
      title: ep.name || `Episode ${eNum}`,
      overview: String(ep.summary ?? '').replace(/<[^>]+>/g, '').trim(),
      thumbnail: ep.image?.medium || '',
      released: ep.airdate || ''
    });
  }
  return Array.from(seasonsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNumber, episodes]) => ({
      seasonNumber,
      episodes: episodes.sort((a, b) => a.episodeNumber - b.episodeNumber)
    }));
}

function countEpisodes(seasons) {
  return (Array.isArray(seasons) ? seasons : []).reduce(
    (sum, s) => sum + (Array.isArray(s?.episodes) ? s.episodes.length : 0),
    0
  );
}

export async function getMediaDetails(item, { tmdbApiKey = '' } = {}) {
  if (item?.isAnime) {
    const tvmPromise = fetchTvMazeSeasons(item).catch(() => []);
    if (item?.anilistId) {
      try {
        const gql = `query ($id: Int) {
          Media(id: $id, type: ANIME) {
            ${ANILIST_MEDIA_FIELDS}
            studios(isMain: true) { nodes { name } }
            staff(perPage: 8, sort: RELEVANCE) {
              edges { role node { name { full } image { medium } } }
            }
            characters(perPage: 12, sort: ROLE) {
              edges {
                role
                node { name { full } image { medium } }
                voiceActors(language: JAPANESE) { name { full } image { medium } }
              }
            }
            trailer { id site }
            relations {
              edges {
                relationType
                node {
                  id
                  idMal
                  format
                  episodes
                  seasonYear
                  title { english romaji }
                  coverImage { large }
                }
              }
            }
            streamingEpisodes { title thumbnail }
            nextAiringEpisode { episode }
          }
        }`;
        const [data, tvmSeasons] = await Promise.all([
          queryAniList(gql, { id: Number(item.anilistId) }),
          tvmPromise
        ]);
        const m = data?.Media;
        if (m) {
          const base = normalizeAniListAnime(m);
          const count =
            m.episodes ||
            (m.nextAiringEpisode?.episode ? m.nextAiringEpisode.episode - 1 : 0) ||
            (Array.isArray(m.streamingEpisodes) ? m.streamingEpisodes.length : 0);
          if (count > 0) {
            const streamByNum = new Map();
            for (const se of Array.isArray(m.streamingEpisodes) ? m.streamingEpisodes : []) {
              const numMatch = String(se?.title ?? '').match(/Episode\s+(\d+)/i);
              if (numMatch) streamByNum.set(Number(numMatch[1]), se);
            }
            const episodes = [];
            for (let n = 1; n <= Math.min(count, 200); n++) {
              const se = streamByNum.get(n);
              const cleanTitle = se?.title
                ? String(se.title).replace(/^Episode\s+\d+\s*[-:]?\s*/i, '').trim() || `Episode ${n}`
                : `Episode ${n}`;
              episodes.push({
                id: `anilist:${item.anilistId}:1:${n}`,
                seasonNumber: 1,
                episodeNumber: n,
                title: cleanTitle,
                overview: '',
                thumbnail: se?.thumbnail || '',
                released: ''
              });
            }
            base.seasons = [{ seasonNumber: 1, episodes }];
          }
          // Only adopt TVMaze seasons when TVMaze actually has MORE total episodes than AniList
          // (so an 1100+ ep anime never gets replaced by a shorter entry).
          if (countEpisodes(tvmSeasons) > countEpisodes(base.seasons)) {
            base.seasons = tvmSeasons;
          }
          return base;
        }
      } catch {
        /* fall through to Jikan if malId present */
      }
    }

    const tvmFallback = await tvmPromise;
    if (tvmFallback.length > 0) {
      return { ...item, seasons: tvmFallback };
    }
    return item;
  }

  const type = item?.type === 'series' ? 'series' : 'movie';
  const key = String(tmdbApiKey ?? '').trim();

  // If item has a TMDB ID and user has a TMDB key, enrich with TMDB + external IMDb ID + full seasons.
  if (key && item?.tmdbId) {
    try {
      const mediaType = type === 'series' ? 'tv' : 'movie';
      const detail = await httpGetJson(
        tmdbUrl(`/${mediaType}/${item.tmdbId}`, key, { append_to_response: 'external_ids,credits,videos' }),
        { headers: tmdbHeaders(key) }
      );
      const normalized = normalizeTmdbItem(detail, type);
      if (type === 'series') {
        const [cmSeasons, tvmSeasons] = await Promise.all([
          normalized.imdbId
            ? httpGetJson(`${CINEMETA}/meta/series/${normalized.imdbId}.json`, { timeoutMs: 8000 })
                .then((d) => (d?.meta ? normalizeCinemetaItem(d.meta, 'series').seasons : []))
                .catch(() => [])
            : Promise.resolve([]),
          fetchTvMazeSeasons(normalized)
        ]);
        normalized.seasons =
          countEpisodes(tvmSeasons) >= countEpisodes(cmSeasons) ? tvmSeasons : cmSeasons;
      }
      return normalized;
    } catch {
      /* fall through to Cinemeta / TVMaze */
    }
  }

  if (item?.imdbId) {
    const [cmRes, tvmSeasons] = await Promise.all([
      httpGetJson(`${CINEMETA}/meta/${type}/${item.imdbId}.json`, { timeoutMs: 8000 })
        .then((d) => (d?.meta ? normalizeCinemetaItem(d.meta, type) : null))
        .catch(() => null),
      type === 'series' ? fetchTvMazeSeasons(item) : Promise.resolve([])
    ]);

    if (cmRes) {
      if (type === 'series' && countEpisodes(tvmSeasons) > countEpisodes(cmRes.seasons)) {
        cmRes.seasons = tvmSeasons;
      }
      return cmRes;
    }
    if (type === 'series' && tvmSeasons.length > 0) {
      return { ...item, seasons: tvmSeasons };
    }
  }

  if (type === 'series') {
    const tvmSeasons = await fetchTvMazeSeasons(item);
    if (tvmSeasons.length > 0) {
      return { ...item, seasons: tvmSeasons };
    }
  }

  return item;
}
