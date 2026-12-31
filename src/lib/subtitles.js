import { getItem } from './api.js';
import { httpRequest } from './arr/http.js';
import { isTauri } from './tauri.js';

const FETCH_TIMEOUT = 12000;

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT) {
  if (isTauri) {
    return httpRequest(url, {
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      timeoutMs
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('The request timed out.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function normalizePluginUrl(input) {
  let value = String(input ?? '').trim();
  if (!value) throw new Error('Enter a plugin URL.');
  if (/^stremio:\/\//i.test(value)) value = `https://${value.slice('stremio://'.length)}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('That does not look like a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https plugin URLs are supported.');
  }
  return url;
}

function manifestCandidates(input) {
  const url = normalizePluginUrl(input);
  if (/\/manifest\.json$/i.test(url.pathname)) return [url];
  const dir = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  const withManifest = new URL(url.href);
  withManifest.pathname = `${dir}manifest.json`;
  return withManifest.href === url.href ? [withManifest] : [withManifest, url];
}

function supportsSubtitles(manifest) {
  const resources = manifest?.resources;
  if (resources === 'subtitles') return true;
  if (!Array.isArray(resources)) return false;
  return resources.some(
    (resource) =>
      resource === 'subtitles' ||
      (resource && typeof resource === 'object' && resource.name === 'subtitles')
  );
}

// Load and validate a Stremio-compatible addon manifest. The manifest URL is
// enough to install the plugin; the addon endpoints live next to it.
export async function fetchSubtitleManifest(input) {
  const candidates = manifestCandidates(input);
  let lastError = null;

  for (const url of candidates) {
    try {
      const res = await fetchWithTimeout(url.href, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        lastError = new Error(`Server returned ${res.status}.`);
        continue;
      }
      const manifest = await res.json();
      if (!manifest || typeof manifest !== 'object' || !manifest.name) {
        lastError = new Error('That is not a valid addon manifest.');
        continue;
      }
      if (!supportsSubtitles(manifest)) {
        lastError = new Error('This addon does not provide subtitles.');
        continue;
      }

      const parsed = new URL(url.href);
      const pathPrefix = parsed.pathname.replace(/\/manifest\.json$/i, '').replace(/\/+$/, '');
      const baseUrl = `${parsed.origin}${pathPrefix}`;
      const types = Array.isArray(manifest.types)
        ? manifest.types.filter((type) => typeof type === 'string')
        : [];
      const idPrefixes = Array.isArray(manifest.idPrefixes)
        ? manifest.idPrefixes.filter((prefix) => typeof prefix === 'string')
        : [];

      return {
        id: `${manifest.id || manifest.name}@${baseUrl}${parsed.search}`,
        name: String(manifest.name),
        description: typeof manifest.description === 'string' ? manifest.description : '',
        version: manifest.version ? String(manifest.version) : '',
        manifestUrl: url.href,
        baseUrl,
        query: parsed.search || '',
        types,
        idPrefixes,
        enabled: true
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError ?? new Error('Could not load the plugin manifest.');
}

function normalizeImdb(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (/^tt\d+$/i.test(text)) return text.toLowerCase();
  if (/^\d+$/.test(text)) return `tt${text}`;
  return null;
}

function providerCandidates(ids) {
  const out = [];
  if (!ids || typeof ids !== 'object') return out;
  const imdb = normalizeImdb(ids.Imdb ?? ids.imdb);
  if (imdb) out.push(imdb);
  const tmdb = ids.Tmdb ?? ids.tmdb;
  if (tmdb) out.push(`tmdb:${tmdb}`);
  const tvdb = ids.Tvdb ?? ids.tvdb;
  if (tvdb) out.push(`tvdb:${tvdb}`);
  return out;
}

function idPrefix(id) {
  const colon = id.indexOf(':');
  return colon >= 0 ? id.slice(0, colon + 1) : id.slice(0, 2);
}

function pickId(plugin, candidates) {
  if (!candidates.length) return null;
  const prefixes = Array.isArray(plugin.idPrefixes) ? plugin.idPrefixes : [];
  if (!prefixes.length) return candidates[0];
  for (const id of candidates) {
    const prefix = idPrefix(id);
    if (prefixes.some((entry) => id.startsWith(entry) || prefix === entry)) return id;
  }
  return null;
}

function endpointUrl(plugin, path) {
  const base = String(plugin.baseUrl ?? '').replace(/\/+$/, '');
  return `${base}${path}${plugin.query ?? ''}`;
}

async function resolveItemMeta(session, item) {
  if (item?.Type === 'Episode') {
    let series = null;
    if (item.SeriesId) {
      try {
        series = await getItem(session, item.SeriesId);
      } catch {
        series = null;
      }
    }
    return {
      type: 'series',
      ids: series?.ProviderIds ?? item.SeriesProviderIds ?? null,
      season: item.ParentIndexNumber,
      episode: item.IndexNumber
    };
  }

  let ids = item?.ProviderIds ?? null;
  if ((!ids || providerCandidates(ids).length === 0) && item?.Id) {
    try {
      const full = await getItem(session, item.Id);
      ids = full?.ProviderIds ?? null;
    } catch {
      /* keep what we have */
    }
  }
  return { type: 'movie', ids, season: null, episode: null };
}

function requestForPlugin(plugin, meta) {
  const types = Array.isArray(plugin.types) ? plugin.types : [];
  if (types.length && !types.includes(meta.type)) return null;
  const baseId = pickId(plugin, providerCandidates(meta.ids));
  if (!baseId) return null;
  let id = baseId;
  if (meta.type === 'series') {
    if (!Number.isFinite(meta.season) || !Number.isFinite(meta.episode)) return null;
    id = `${baseId}:${meta.season}:${meta.episode}`;
  }
  return endpointUrl(plugin, `/subtitles/${meta.type}/${id}.json`);
}

function cleanLabel(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function normalizeEntries(data, plugin) {
  const entries = Array.isArray(data?.subtitles)
    ? data.subtitles
    : Array.isArray(data)
      ? data
      : [];
  const out = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const url = typeof entry.url === 'string' ? entry.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) continue;

    const lang = String(entry.lang ?? entry.language ?? '').toLowerCase();
    const langName = cleanLabel(entry.langName ?? entry.languageName ?? '');
    const title = cleanLabel(
      entry.title ?? entry.release ?? entry.name ?? entry.filename ?? entry.label ?? ''
    );
    const label = title || langName || lang.toUpperCase() || 'Subtitle';
    const metaParts = [];
    if (langName) metaParts.push(langName);
    else if (lang) metaParts.push(lang.toUpperCase());
    if (plugin.name) metaParts.push(plugin.name);

    out.push({
      url,
      lang,
      title: label,
      label,
      meta: metaParts.join(' · '),
      provider: plugin.name
    });
  }
  return out;
}

// Search every enabled plugin for subtitles matching the playing item.
export async function searchSubtitles(session, item, plugins = []) {
  const enabled = (Array.isArray(plugins) ? plugins : []).filter(
    (plugin) => plugin && plugin.enabled !== false && plugin.baseUrl
  );
  if (enabled.length === 0) {
    return { results: [], errors: ['No subtitle plugins enabled. Add one in Settings.'] };
  }

  const meta = await resolveItemMeta(session, item);
  const requests = enabled
    .map((plugin) => ({ plugin, url: requestForPlugin(plugin, meta) }))
    .filter((entry) => entry.url);

  if (requests.length === 0) {
    return {
      results: [],
      errors: ['No enabled plugin can look up this item. It needs an IMDb, TMDb or TVDB ID.']
    };
  }

  const errors = [];
  const settled = await Promise.all(
    requests.map(async ({ plugin, url }) => {
      try {
        const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`Server returned ${res.status}.`);
        const data = await res.json();
        return normalizeEntries(data, plugin);
      } catch (err) {
        errors.push(`${plugin.name}: ${err?.message ?? err}`);
        return [];
      }
    })
  );

  const seen = new Set();
  const results = [];
  for (const list of settled) {
    for (const entry of list) {
      if (seen.has(entry.url)) continue;
      seen.add(entry.url);
      results.push(entry);
    }
  }
  return { results, errors };
}
