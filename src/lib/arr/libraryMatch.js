import { getItems } from '../api.js';

export function normalizeTitle(title) {
  return String(title ?? '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Build a fast lookup index of Movies and Series already present in the user's
 * Jellyfin / Emby / Plex server so Discover cards can show "In Library" badges.
 */
export async function buildLibraryIndex(session) {
  const index = {
    byImdb: new Map(),
    byTmdb: new Map(),
    byTitleKey: new Map(),
    loadedAt: Date.now()
  };
  if (!session || session.type === 'm3u') return index;

  try {
    const res = await getItems(session, '', {
      includeItemTypes: 'Movie,Series',
      recursive: true,
      limit: 2000,
      fields: 'ProviderIds,ProductionYear'
    });
    const items = Array.isArray(res?.Items) ? res.Items : [];
    for (const item of items) {
      const type = item.Type === 'Series' ? 'series' : 'movie';
      const imdb = String(item?.ProviderIds?.Imdb ?? '').trim().toLowerCase();
      const tmdb = String(item?.ProviderIds?.Tmdb ?? '').trim();
      if (imdb) index.byImdb.set(imdb, item);
      if (tmdb) index.byTmdb.set(`${type}:${tmdb}`, item);
      const normTitle = normalizeTitle(item.Name);
      if (normTitle) {
        if (item.ProductionYear) {
          index.byTitleKey.set(`${type}:${normTitle}:${item.ProductionYear}`, item);
        }
        if (!index.byTitleKey.has(`${type}:${normTitle}`)) {
          index.byTitleKey.set(`${type}:${normTitle}`, item);
        }
      }
    }
  } catch {
    /* non-fatal — discover still works without library badges */
  }
  return index;
}

export function findInLibrary(index, media) {
  if (!index || !media) return null;
  if (media.imdbId) {
    const hit = index.byImdb.get(String(media.imdbId).toLowerCase());
    if (hit) return hit;
  }
  if (media.tmdbId) {
    const hit = index.byTmdb.get(`${media.type}:${media.tmdbId}`);
    if (hit) return hit;
  }
  const norm = normalizeTitle(media.title);
  if (!norm) return null;
  if (media.year) {
    const exact = index.byTitleKey.get(`${media.type}:${norm}:${media.year}`);
    if (exact) return exact;
  }
  return index.byTitleKey.get(`${media.type}:${norm}`) ?? null;
}
