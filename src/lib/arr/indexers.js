import { httpRequest } from './http.js';
import { buildMagnetUri, extractInfoHash, rankReleases } from './releases.js';
import {
  evalCardigannTemplate,
  parseHumanBytes,
  scrapeHtmlReleases,
  scrapeJsonReleases
} from './cardigann.js';
import { defaultConfiguredIndexers } from './indexerCatalog.js';

export function pad2(n) {
  return String(Math.max(0, Number(n) || 0)).padStart(2, '0');
}

export function buildSearchQuery(media, { season = null, episode = null, customQuery = '' } = {}) {
  const override = String(customQuery ?? '').trim();
  if (override) return override;
  const title = String(media?.title ?? '').trim();
  if (!title) return '';
  if (media?.isAnime && episode != null) {
    return `${title} ${pad2(episode)}`;
  }
  if (media?.type === 'series' && season != null && episode != null) {
    return `${title} S${pad2(season)}E${pad2(episode)}`;
  }
  if (media?.type === 'series' && season != null) {
    return `${title} S${pad2(season)}`;
  }
  if (media?.type === 'movie' && media?.year) {
    return `${title} ${media.year}`;
  }
  return title;
}

function getByPath(obj, path) {
  if (!path) return obj;
  return String(path)
    .split('.')
    .reduce((acc, key) => (acc != null && typeof acc === 'object' ? acc[key] : undefined), obj);
}

function interpolateTemplate(template, vars) {
  return String(template ?? '').replace(/\{([a-zA-Z0-9_.]+)\}/g, (_, key) => {
    const val = vars[key] ?? getByPath(vars, key);
    return val != null ? String(val) : '';
  });
}

function interpolateBody(node, vars) {
  if (typeof node === 'string') return interpolateTemplate(node, vars);
  if (Array.isArray(node)) return node.map((v) => interpolateBody(v, vars));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = interpolateBody(v, vars);
    }
    return out;
  }
  return node;
}

/**
 * Generic declarative JSON API indexer runner.
 * Reads endpoints, request method/body, and field mappings from `indexer.jsonSpec`.
 */
export async function searchJsonApi(indexer, media, options = {}) {
  const spec = indexer?.jsonSpec;
  const root = String(indexer?.url ?? '').trim().replace(/\/+$/, '');
  if (!root || !spec) throw new Error('Missing URL or jsonSpec definition.');

  const q = buildSearchQuery(media, options);
  const imdb = String(media?.imdbId ?? '').trim();
  const imdbNumeric = imdb.replace(/^tt/i, '');
  if (spec.requireImdb && !imdbNumeric) return [];
  if (!q && !imdb) return [];

  const vars = {
    query: encodeURIComponent(q),
    rawQuery: q,
    imdb: encodeURIComponent(imdb),
    imdbNumeric: encodeURIComponent(imdbNumeric),
    season: options?.season != null ? String(options.season) : '',
    episode: options?.episode != null ? String(options.episode) : ''
  };

  const method = String(spec.method || 'GET').toUpperCase();
  const searchPath = spec.searchPath ? interpolateTemplate(spec.searchPath, vars) : '';
  const url = searchPath.startsWith('http://') || searchPath.startsWith('https://')
    ? searchPath
    : `${root}${searchPath}`;

  const headers = { Accept: 'application/json', ...(spec.headers ?? {}) };
  if (indexer.cookie) headers.Cookie = String(indexer.cookie).trim();

  let body;
  if (method === 'POST' && spec.bodyTemplate) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(interpolateBody(spec.bodyTemplate, vars));
  }

  const res = await httpRequest(url, { method, headers, body, timeoutMs: 7000 });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = await res.json();

  const rawItems = spec.itemsPath ? getByPath(payload, spec.itemsPath) : payload;
  const parentRows = Array.isArray(rawItems)
    ? rawItems
    : rawItems && typeof rawItems === 'object'
      ? Object.values(rawItems)
      : [];

  const rows = [];
  for (const parent of parentRows.slice(0, 60)) {
    if (spec.nestedItemsPath) {
      const children = getByPath(parent, spec.nestedItemsPath);
      if (Array.isArray(children)) {
        for (const child of children) {
          rows.push({ item: child, parent });
        }
      }
    } else {
      rows.push({ item: parent, parent: null });
    }
  }

  const fields = spec.fields ?? {};
  const out = [];
  for (const { item, parent } of rows) {
    if (options?.season != null && fields.season) {
      const sVal = Number(getByPath(item, fields.season));
      if (Number.isFinite(sVal) && sVal !== Number(options.season)) continue;
    }
    if (options?.episode != null && fields.episode) {
      const eVal = Number(getByPath(item, fields.episode));
      if (Number.isFinite(eVal) && eVal !== Number(options.episode)) continue;
    }

    const title = fields.titleTemplate
      ? interpolateTemplate(fields.titleTemplate, { ...item, parent }).replace(/\s+/g, ' ').trim()
      : String(getByPath(item, fields.title || 'title') ?? '').trim();
    if (!title) continue;

    const rawMagnet = String(getByPath(item, fields.magnet || 'magnet') ?? '').trim();
    const rawDownload = String(getByPath(item, fields.download || 'download') ?? '').trim();
    const hash = (
      String(getByPath(item, fields.hash || 'info_hash') ?? '').trim() ||
      extractInfoHash(rawMagnet)
    ).toLowerCase();
    if (hash && /^0+$/.test(hash)) continue;

    const magnetUrl = rawMagnet.startsWith('magnet:')
      ? rawMagnet
      : hash
        ? buildMagnetUri(hash, title)
        : '';
    const downloadUrl = rawDownload && !rawDownload.startsWith('magnet:') ? rawDownload : '';
    if (!magnetUrl && !downloadUrl) continue;

    const rawSize = getByPath(item, fields.size || 'size');
    const size = typeof rawSize === 'number' ? rawSize : Number(rawSize) || parseHumanBytes(rawSize);
    const seeders = Number(getByPath(item, fields.seeders || 'seeders') ?? spec.defaultSeeders ?? 0) || 0;
    const leechers = Number(getByPath(item, fields.leechers || 'leechers') ?? 0) || 0;
    const origin = fields.origin ? getByPath(item, fields.origin) : '';

    out.push({
      id: `json:${indexer.name}:${hash || downloadUrl || title}`,
      title,
      indexer: origin ? `${indexer.name} (${origin})` : indexer.name || 'JSON Indexer',
      infoHash: hash,
      magnetUrl,
      downloadUrl,
      size,
      seeders,
      leechers,
      publishDate: String(getByPath(item, fields.date || 'date') ?? '')
    });
  }
  return out;
}

export async function searchUnit3d(indexer, media, options = {}) {
  const root = String(indexer?.url ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(indexer?.apiKey ?? '').trim();
  if (!root || !apiKey) throw new Error('Site URL and API Token are required for UNIT3D indexers.');

  const q = buildSearchQuery(media, options);
  const params = new URLSearchParams({ api_token: apiKey });
  if (media?.imdbId && !options?.customQuery) {
    params.set('imdbId', media.imdbId.replace(/^tt/i, ''));
  } else if (q) {
    params.set('name', q);
  }

  const url = `${root}/api/torrents/filter?${params.toString()}`;
  const res = await httpRequest(url, {
    method: 'GET',
    headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
    timeoutMs: 7000
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = await res.json();
  const rows = Array.isArray(payload?.data) ? payload.data : [];

  const out = [];
  for (const row of rows) {
    const attr = row?.attributes ?? row;
    const title = String(attr?.name ?? '').trim();
    const downloadUrl = String(attr?.download_link ?? '');
    const magnetUrl = String(attr?.magnet_link ?? '');
    const hash = String(attr?.info_hash ?? '').toLowerCase() || extractInfoHash(magnetUrl);
    if (!title || (!downloadUrl && !magnetUrl)) continue;
    out.push({
      id: `unit3d:${indexer.name}:${hash || row.id || title}`,
      title,
      indexer: indexer.name || 'UNIT3D',
      infoHash: hash,
      magnetUrl: magnetUrl || (hash ? buildMagnetUri(hash, title) : ''),
      downloadUrl,
      size: Number(attr?.size ?? 0),
      seeders: Number(attr?.seeders ?? 0),
      leechers: Number(attr?.leechers ?? 0),
      publishDate: attr?.created_at || ''
    });
  }
  return out;
}

function decodeXmlEntities(text) {
  return String(text ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function parseTorznabXml(xml, indexerName = 'Indexer') {
  const items = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const tag = (name) => {
      const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
      return m ? decodeXmlEntities(m[1]).trim() : '';
    };

    const attrs = {};
    const attrRegex = /<torznab:attr\b[^>]*name=["']([^"']+)["'][^>]*value=["']([^"']*)["'][^>]*\/?>/gi;
    let am;
    while ((am = attrRegex.exec(block)) !== null) {
      attrs[am[1].toLowerCase()] = decodeXmlEntities(am[2]);
    }
    const attrRegexRev = /<torznab:attr\b[^>]*value=["']([^"']*)["'][^>]*name=["']([^"']+)["'][^>]*\/?>/gi;
    while ((am = attrRegexRev.exec(block)) !== null) {
      if (!(am[2].toLowerCase() in attrs)) {
        attrs[am[2].toLowerCase()] = decodeXmlEntities(am[1]);
      }
    }

    const encMatch = block.match(/<enclosure\b([^>]*)\/?>/i);
    let encUrl = '';
    let encLen = 0;
    if (encMatch) {
      const u = encMatch[1].match(/url=["']([^"']+)["']/i);
      const l = encMatch[1].match(/length=["'](\d+)["']/i);
      if (u) encUrl = decodeXmlEntities(u[1]);
      if (l) encLen = Number(l[1]);
    }

    const title = tag('title');
    if (!title) continue;
    const link = tag('link');
    const magnetAttr =
      attrs.magneturl ||
      (link.startsWith('magnet:') ? link : '') ||
      (encUrl.startsWith('magnet:') ? encUrl : '');
    const infoHash = (
      attrs.infohash ||
      tag('[a-z0-9_-]+:infoHash') ||
      extractInfoHash(magnetAttr)
    ).toLowerCase();
    const magnetUrl = magnetAttr || (infoHash ? buildMagnetUri(infoHash, title) : '');
    const downloadUrl =
      !link.startsWith('magnet:') && link
        ? link
        : !encUrl.startsWith('magnet:')
          ? encUrl
          : '';
    if (!magnetUrl && !downloadUrl) continue;

    const rawSize = attrs.size || tag('size') || tag('[a-z0-9_-]+:size');
    const size = Number(rawSize) || parseHumanBytes(rawSize) || encLen || 0;
    const seeders = Number(attrs.seeders ?? (tag('[a-z0-9_-]+:seeders') || 0));
    const leechers = Number(attrs.peers ?? (tag('[a-z0-9_-]+:leechers') || 0));

    items.push({
      id: `feed:${indexerName}:${infoHash || title}`,
      title,
      indexer: indexerName,
      infoHash,
      magnetUrl,
      downloadUrl,
      size,
      seeders,
      leechers,
      publishDate: tag('pubDate')
    });
  }
  return items;
}

export async function searchCustomIndexer(indexer, media, options = {}) {
  const baseUrl = String(indexer?.url ?? '').trim();
  if (!baseUrl) return [];

  const headers = {};
  if (indexer.cookie) headers.Cookie = String(indexer.cookie).trim();

  if (indexer.protocol === 'html' || indexer.protocol === 'cardigann') {
    const spec = indexer.scrapeSpec;
    if (!spec?.searchPath) throw new Error('Missing search path definition.');
    const q = buildSearchQuery(media, options);
    const root = baseUrl.replace(/\/+$/, '');
    const tplCtx = {
      keywords: q,
      imdbId: media?.imdbId || '',
      config: spec.settings ?? {},
      categories: ['200']
    };

    let resolvedPath = spec.searchPath.includes('{query}')
      ? spec.searchPath.replaceAll('{query}', encodeURIComponent(q))
      : evalCardigannTemplate(spec.searchPath, tplCtx);

    let searchUrl =
      resolvedPath.startsWith('http://') || resolvedPath.startsWith('https://')
        ? resolvedPath
        : `${root}${resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`}`;

    const inputs = spec.inputs ?? {};
    const paramEntries = Object.entries(inputs)
      .map(([k, v]) => [k, evalCardigannTemplate(v, tplCtx)])
      .filter(([, v]) => v !== '');

    const method = String(spec.method || 'GET').toUpperCase();
    let body;
    if (method === 'POST' && paramEntries.length > 0) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(paramEntries).toString();
    } else if (paramEntries.length > 0) {
      const u = new URL(searchUrl);
      for (const [k, v] of paramEntries) u.searchParams.set(k, v);
      searchUrl = u.toString();
    }

    const res = await httpRequest(searchUrl, { method, headers, body, timeoutMs: 7000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const responseType = spec.responseType || 'html';
    if (responseType === 'json') {
      return scrapeJsonReleases(res.body, indexer.name || 'Indexer', spec);
    }
    if (responseType === 'xml') {
      return parseTorznabXml(res.body, indexer.name || 'Indexer');
    }
    return scrapeHtmlReleases(res.body, root, indexer.name || 'Indexer', spec);
  }

  if (indexer.protocol === 'rss' || indexer.kind === 'rss') {
    const q = buildSearchQuery(media, options);
    const url = baseUrl.includes('{query}')
      ? baseUrl.replaceAll('{query}', encodeURIComponent(q))
      : baseUrl;
    const res = await httpRequest(url, { method: 'GET', headers, timeoutMs: 7000 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = parseTorznabXml(res.body, indexer.name || 'RSS Feed');
    if (!q || baseUrl.includes('{query}')) return parsed;
    const tokens = q.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
    return parsed.filter((item) => {
      const lower = item.title.toLowerCase();
      return tokens.every((tok) => lower.includes(tok));
    });
  }

  // Standard Torznab API (Prowlarr / Jackett)
  const parsed = new URL(baseUrl);
  if (indexer.apiKey) parsed.searchParams.set('apikey', indexer.apiKey);

  const customQ = String(options?.customQuery ?? '').trim();
  if (customQ) {
    parsed.searchParams.set('t', 'search');
    parsed.searchParams.set('q', customQ);
  } else if (media?.type === 'series') {
    parsed.searchParams.set('t', 'tvsearch');
    if (media.imdbId) parsed.searchParams.set('imdbid', media.imdbId.replace(/^tt/i, ''));
    else parsed.searchParams.set('q', media.title || '');
    if (options?.season != null) parsed.searchParams.set('season', String(options.season));
    if (options?.episode != null) parsed.searchParams.set('ep', String(options.episode));
  } else if (media?.type === 'movie') {
    parsed.searchParams.set('t', 'movie');
    if (media.imdbId) parsed.searchParams.set('imdbid', media.imdbId.replace(/^tt/i, ''));
    else parsed.searchParams.set('q', buildSearchQuery(media));
  } else {
    parsed.searchParams.set('t', 'search');
    parsed.searchParams.set('q', buildSearchQuery(media, options));
  }

  const res = await httpRequest(parsed.toString(), { method: 'GET', headers, timeoutMs: 7000 });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseTorznabXml(res.body, indexer.name || 'Indexer');
}

export async function runSingleIndexer(indexer, media, options = {}) {
  const proto = indexer.protocol || (indexer.kind === 'rss' ? 'rss' : 'torznab');
  if (proto === 'unit3d') return searchUnit3d(indexer, media, options);
  if (proto === 'json') return searchJsonApi(indexer, media, options);
  if (proto === 'torznab' || proto === 'rss' || proto === 'html') {
    return searchCustomIndexer(indexer, media, options);
  }
  throw new Error(`Unsupported indexer protocol: ${proto}`);
}

export async function testIndexer(indexer) {
  const start = Date.now();
  try {
    const isAnimeOnly =
      Array.isArray(indexer?.categories) &&
      indexer.categories.length === 1 &&
      indexer.categories[0] === 'Anime';
    const isTvOnly =
      Array.isArray(indexer?.categories) &&
      indexer.categories.length === 1 &&
      indexer.categories[0] === 'TV';

    const sampleMedia = isAnimeOnly
      ? { type: 'series', isAnime: true, title: 'Frieren' }
      : isTvOnly
        ? { type: 'series', title: 'Breaking Bad', imdbId: 'tt0903747' }
        : { type: 'movie', title: 'Inception', year: 2010, imdbId: 'tt1375666' };
    const sampleOpts = isTvOnly ? { season: 1, episode: 1 } : {};
    const items = await runSingleIndexer(indexer, sampleMedia, sampleOpts);
    return {
      ok: true,
      count: items.length,
      latencyMs: Date.now() - start,
      error: ''
    };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      latencyMs: Date.now() - start,
      error: String(err?.message ?? err)
    };
  }
}

/**
 * Import enabled Torznab indexers from a user's self-hosted Prowlarr server.
 */
export async function importFromProwlarr(prowlarrUrl, apiKey) {
  const root = String(prowlarrUrl ?? '').trim().replace(/\/+$/, '');
  const key = String(apiKey ?? '').trim();
  if (!root || !key) throw new Error('Enter your Prowlarr URL and API Key.');
  const res = await httpRequest(`${root}/api/v1/indexer`, {
    method: 'GET',
    headers: { 'X-Api-Key': key, Accept: 'application/json' },
    timeoutMs: 12000
  });
  if (!res.ok) throw new Error(`Prowlarr returned HTTP ${res.status}`);
  const list = await res.json();
  if (!Array.isArray(list)) return [];
  return list
    .filter((entry) => entry?.enable && entry?.protocol === 'torrent')
    .map((entry) => ({
      id: `prowlarr-${entry.id}`,
      definitionId: 'torznab',
      name: entry.name || `Indexer #${entry.id}`,
      privacy: entry.privacy === 'private' ? 'private' : 'public',
      protocol: 'torznab',
      categories: ['Movies', 'TV', 'Anime'],
      url: `${root}/${entry.id}/api`,
      apiKey: key,
      cookie: '',
      enabled: true
    }));
}

function shouldQueryIndexer(indexer, media, isManual) {
  if (!indexer?.enabled) return false;
  if (isManual) return true;
  const cats = Array.isArray(indexer.categories) ? indexer.categories : [];
  if (cats.length === 0) return true;
  if (media?.isAnime) return cats.includes('Anime');
  if (media?.type === 'series') return cats.includes('TV');
  if (media?.type === 'movie') return cats.includes('Movies');
  return true;
}

/**
 * Query all matching enabled user-configured indexers in parallel,
 * deduplicate by infoHash, rank by quality profile, and return per-indexer stats.
 */
export async function searchReleases(media, config, options = {}) {
  const isManual = Boolean(String(options?.customQuery ?? '').trim());
  const configured = Array.isArray(config?.indexers) ? config.indexers : defaultConfiguredIndexers();
  const activeIndexers = configured.filter((idx) => shouldQueryIndexer(idx, media, isManual));

  if (activeIndexers.length === 0) {
    return {
      releases: [],
      errors: [
        'No indexers configured. Add an indexer URL, sync Prowlarr, or load a remote directory in Settings → Downloads → Indexers.'
      ],
      indexerStats: []
    };
  }

  const onProgress = typeof options?.onProgress === 'function' ? options.onProgress : null;
  const stats = activeIndexers.map((indexer) => ({
    name: indexer.name,
    pending: true,
    ok: false,
    count: 0,
    latencyMs: 0,
    error: ''
  }));
  const itemsByIndex = activeIndexers.map(() => []);

  onProgress?.({ releases: [], indexerStats: stats.map((s) => ({ ...s })), done: false });

  const jobs = activeIndexers.map((indexer, idx) => {
    const started = Date.now();
    return runSingleIndexer(indexer, media, options)
      .then((items) => {
        itemsByIndex[idx] = items;
        stats[idx] = {
          name: indexer.name,
          pending: false,
          ok: true,
          count: items.length,
          latencyMs: Date.now() - started,
          error: ''
        };
      })
      .catch((err) => {
        itemsByIndex[idx] = [];
        stats[idx] = {
          name: indexer.name,
          pending: false,
          ok: false,
          count: 0,
          latencyMs: Date.now() - started,
          error: String(err?.message ?? err)
        };
      })
      .finally(() => {
        if (onProgress) {
          const partial = rankReleases(itemsByIndex.flat(), config);
          onProgress({
            releases: partial,
            indexerStats: stats.map((s) => ({ ...s })),
            done: false
          });
        }
      });
  });

  await Promise.all(jobs);
  const combined = itemsByIndex.flat();
  const indexerStats = stats.map((s) => ({ ...s }));
  const errors = indexerStats.filter((s) => !s.ok).map((s) => `${s.name}: ${s.error}`);
  const ranked = rankReleases(combined, config);
  onProgress?.({ releases: ranked, indexerStats, done: true });
  return { releases: ranked, errors, indexerStats };
}
