import { buildMagnetUri, extractInfoHash } from './releases.js';
import { httpGetJson, httpRequest } from './http.js';
import { cacheGet, cachePut } from '../cache.js';

const DIR_CACHE_TTL = 60 * 60 * 24; // 24 hours — minimizes GitHub API calls

/**
 * Parse a GitHub repository reference (`owner/repo` or `https://github.com/owner/repo`)
 * into `{ owner, repo, branch }`. Returns null if not a GitHub repo URL.
 */
export function parseGitHubRepoRef(input) {
  const raw = String(input ?? '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  const ghMatch = raw.match(
    /^(?:https?:\/\/github\.com\/)?([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?(?:\/tree\/([^/]+))?$/
  );
  if (!ghMatch) return null;
  return {
    owner: ghMatch[1],
    repo: ghMatch[2],
    branch: ghMatch[3] || 'master'
  };
}

/**
 * Fetch a searchable indexer directory from a repository or preset URL:
 * - GitHub Cardigann YAML repository (`owner/repo` or `https://github.com/owner/repo`)
 * - JSON Preset URL returning an array of indexer definitions or `{ indexers: [...] }`
 */
export async function fetchRemoteDirectory(sourceUrl, { force = false } = {}) {
  const trimmed = String(sourceUrl ?? '').trim();
  if (!trimmed) throw new Error('Enter a preset JSON URL or GitHub Cardigann repo URL.');

  const cacheKey = `arr:dir:v3:${trimmed}`;
  if (!force) {
    const cached = await cacheGet(cacheKey);
    if (cached && Array.isArray(cached.entries) && cached.entries.length > 0) {
      return cached;
    }
  }

  const gh = parseGitHubRepoRef(trimmed);
  if (gh) {
    const branches = gh.branch === 'master' ? ['master', 'main'] : [gh.branch];
    let data = null;
    let resolvedBranch = gh.branch;
    let lastErr = null;
    for (const branch of branches) {
      try {
        const treeUrl = `https://api.github.com/repos/${gh.owner}/${gh.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
        data = await httpGetJson(treeUrl, {
          headers: { Accept: 'application/vnd.github+json' },
          timeoutMs: 12000
        });
        resolvedBranch = branch;
        break;
      } catch (err) {
        if (String(err?.message ?? '').includes('HTTP 403')) {
          throw new Error('GitHub API rate limit reached (60/hr). Try again later or use a direct JSON preset URL.');
        }
        lastErr = err;
      }
    }
    if (!data) throw lastErr || new Error('Failed to fetch GitHub repository tree.');
    const tree = Array.isArray(data?.tree) ? data.tree : [];

    const bestById = new Map();
    for (const entry of tree) {
      const p = String(entry?.path ?? '');
      if (p.startsWith('.github/') || !p.endsWith('.yml')) continue;
      // Match Prowlarr (`definitions/vN/id.yml`), Jackett (`.../Definitions/id.yml`), or flat `id.yml`
      const vMatch = p.match(/^definitions\/v(\d+)\/([^/]+)\.yml$/i);
      const dMatch = !vMatch ? p.match(/(?:^|\/)definitions\/([^/]+)\.yml$/i) : null;
      const flatMatch = !vMatch && !dMatch && !p.includes('/') ? p.match(/^([^/]+)\.yml$/i) : null;
      if (!vMatch && !dMatch && !flatMatch) continue;
      const version = vMatch ? Number(vMatch[1]) : 1;
      const id = vMatch ? vMatch[2] : dMatch ? dMatch[1] : flatMatch[1];
      if (id.startsWith('.') || id === 'docker-compose' || id === 'compose') continue;
      const prev = bestById.get(id);
      if (!prev || version > prev.version) {
        bestById.set(id, {
          kind: 'yaml',
          id,
          name: id
            .replace(/[-_]+/g, ' ')
            .replace(/\b\w/g, (ch) => ch.toUpperCase()),
          version,
          path: p,
          rawUrl: `https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${p}?ref=${encodeURIComponent(resolvedBranch)}`
        });
      }
    }

    const entries = Array.from(bestById.values()).sort((a, b) => a.id.localeCompare(b.id));
    const result = { kind: 'github-yaml', source: trimmed, entries };
    if (entries.length > 0) cachePut(cacheKey, result, DIR_CACHE_TTL);
    return result;
  }

  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    throw new Error('Enter a valid http(s):// JSON URL or GitHub owner/repo.');
  }

  const payload = await httpGetJson(trimmed, { timeoutMs: 12000 });
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.indexers)
      ? payload.indexers
      : null;
  if (!rawList) {
    throw new Error('Preset JSON must be an array or an object with an "indexers" array.');
  }

  const entries = rawList
    .filter((item) => item && typeof item === 'object' && item.name && item.url)
    .map((item, idx) => ({
      kind: 'preset',
      id: String(item.id || item.definitionId || `preset-${idx}`),
      definitionId: String(item.definitionId || item.id || 'preset'),
      name: String(item.name).trim(),
      description: String(item.description ?? ''),
      privacy: item.privacy === 'private' ? 'private' : 'public',
      protocol: String(item.protocol || 'rss').toLowerCase(),
      categories: Array.isArray(item.categories) && item.categories.length ? item.categories : ['Movies', 'TV', 'Anime'],
      url: String(item.url).trim(),
      mirrors: Array.isArray(item.mirrors) ? item.mirrors : [],
      apiKey: String(item.apiKey ?? ''),
      cookie: String(item.cookie ?? ''),
      scrapeSpec: item.scrapeSpec,
      jsonSpec: item.jsonSpec,
      enabled: item.enabled !== false
    }));

  const result = { kind: 'json-preset', source: trimmed, entries };
  if (entries.length > 0) cachePut(cacheKey, result, DIR_CACHE_TTL);
  return result;
}

export function parsePresetJson(jsonText) {
  const payload = JSON.parse(String(jsonText ?? ''));
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.indexers)
      ? payload.indexers
      : null;
  if (!rawList) {
    throw new Error('JSON must be an array of indexers or { "indexers": [...] }.');
  }
  return rawList
    .filter((item) => item && typeof item === 'object' && item.name && item.url)
    .map((item, idx) => ({
      id: String(item.id || `preset-${idx}-${Date.now().toString(36)}`),
      definitionId: String(item.definitionId || item.id || 'preset'),
      name: String(item.name).trim(),
      privacy: item.privacy === 'private' ? 'private' : 'public',
      protocol: String(item.protocol || 'rss').toLowerCase(),
      categories: Array.isArray(item.categories) && item.categories.length ? item.categories : ['Movies', 'TV', 'Anime'],
      url: String(item.url).trim(),
      mirrors: Array.isArray(item.mirrors) ? item.mirrors : [],
      apiKey: String(item.apiKey ?? ''),
      cookie: String(item.cookie ?? ''),
      scrapeSpec: item.scrapeSpec,
      jsonSpec: item.jsonSpec,
      enabled: item.enabled !== false
    }));
}

export async function fetchCardigannDefinitionFromUrl(rawUrl) {
  const isGhApi = String(rawUrl ?? '').startsWith('https://api.github.com/');
  const headers = isGhApi ? { Accept: 'application/vnd.github.raw+json' } : {};
  const res = await httpRequest(rawUrl, { method: 'GET', headers, timeoutMs: 12000 });
  if (!res.ok) throw new Error(`Failed to fetch definition (HTTP ${res.status})`);
  const def = parseCardigannYaml(res.body);
  return { ...def, definitionUrl: rawUrl };
}

export function parseHumanBytes(str) {
  const m = String(str ?? '')
    .replace(/,/g, '')
    .trim()
    .match(/([\d.]+)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)/i);
  if (!m) return 0;
  const val = Number(m[1]);
  const unit = m[2].toUpperCase();
  const mult = {
    B: 1,
    KB: 1000,
    KIB: 1024,
    MB: 1e6,
    MIB: 1024 ** 2,
    GB: 1e9,
    GIB: 1024 ** 3,
    TB: 1e12,
    TIB: 1024 ** 4
  };
  return Math.round(val * (mult[unit] ?? 1));
}

function unquoteYaml(val) {
  let trimmed = String(val ?? '').trim();
  // Strip inline YAML comments outside quotes
  if (!trimmed.startsWith('"') && !trimmed.startsWith("'")) {
    trimmed = trimmed.replace(/\s+#.*$/, '').trim();
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"');
  }
  return trimmed;
}

/**
 * Evaluate lightweight Go-template expressions used in Cardigann `.yml` definitions.
 */
export function evalCardigannTemplate(template, ctx = {}) {
  let str = String(template ?? '');
  const keywords = String(ctx.keywords ?? '').trim();
  const imdb = String(ctx.imdbId ?? '').trim();
  const imdbShort = imdb.replace(/^tt/i, '');
  const config = ctx.config ?? {};
  const categories = Array.isArray(ctx.categories) ? ctx.categories : [];

  // Resolve simple {{ if .Keywords }}A{{ else }}B{{ end }} and {{ if .Query.IMDBID }}...
  str = str.replace(
    /\{\{\s*if\s+(\.[a-zA-Z0-9_.]+)\s*\}\}([\s\S]*?)(?:\{\{\s*else\s*\}\}([\s\S]*?))?\{\{\s*end\s*\}\}/g,
    (_, cond, thenPart, elsePart = '') => {
      let truthy = false;
      if (cond === '.Keywords' || cond === '.Query.Keywords') truthy = Boolean(keywords);
      else if (cond === '.Query.IMDBID') truthy = Boolean(imdb);
      else if (cond === '.Query.IMDBIDShort') truthy = Boolean(imdbShort);
      else if (cond.startsWith('.Config.')) {
        const val = config[cond.slice(8)];
        truthy = Boolean(val && val !== 'false' && val !== '0');
      }
      return truthy ? thenPart : elsePart;
    }
  );

  // Resolve {{ join .Categories "," }}
  str = str.replace(/\{\{\s*join\s+\.Categories\s+["']([^"']*)["']\s*\}\}/g, (_, sep) =>
    categories.join(sep)
  );

  // Resolve variable interpolations
  str = str.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, expr) => {
    const e = expr.trim();
    if (e === '.Keywords' || e === '.Query.Keywords') return keywords;
    if (e === '.Query.IMDBID') return imdb;
    if (e === '.Query.IMDBIDShort') return imdbShort;
    if (e.startsWith('.Config.')) {
      const val = config[e.slice(8)];
      return val != null ? String(val) : '';
    }
    return '';
  });

  return str;
}

/**
 * Cardigann `.yml` parser supporting HTML, JSON, and XML/RSS definitions,
 * including `settings` defaults, `search.paths`, `search.inputs`, `response.type`,
 * `rows.selector` / `rows.attribute`, and `fields`.
 */
export function parseCardigannYaml(yamlText) {
  const lines = String(yamlText ?? '').replace(/\r\n/g, '\n').split('\n');
  const def = {
    id: '',
    name: '',
    description: '',
    privacy: 'public',
    links: [],
    settings: {},
    searchPath: '',
    method: 'GET',
    responseType: 'html', // 'html' | 'json' | 'xml'
    inputs: {},
    rowSelector: '',
    rowAttribute: '',
    fields: {}
  };

  let section = '';
  let subSection = '';
  let currentField = '';
  let currentSettingName = '';
  let inFirstPath = false;
  let pathCount = 0;
  let inPathInputs = false;
  let inPathResponse = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed === '---') continue;
    const indent = rawLine.search(/\S/);

    if (indent === 0) {
      subSection = '';
      currentField = '';
      currentSettingName = '';
      inFirstPath = false;
      inPathInputs = false;
      inPathResponse = false;
      const m = trimmed.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
      if (!m) continue;
      const [, key, rest] = m;
      section = key;
      if (key === 'id' && rest) def.id = unquoteYaml(rest);
      else if (key === 'name' && rest) def.name = unquoteYaml(rest);
      else if (key === 'description' && rest) def.description = unquoteYaml(rest);
      else if (key === 'type' && rest) def.privacy = unquoteYaml(rest).toLowerCase() === 'private' ? 'private' : 'public';
      continue;
    }

    if (section === 'links' && trimmed.startsWith('- ')) {
      const link = unquoteYaml(trimmed.slice(2)).replace(/\/+$/, '');
      if (link.startsWith('http://') || link.startsWith('https://')) {
        def.links.push(link);
      }
      continue;
    }

    if (section === 'settings') {
      if (trimmed.startsWith('- name:')) {
        currentSettingName = unquoteYaml(trimmed.slice(7));
      } else if (currentSettingName && trimmed.startsWith('default:')) {
        def.settings[currentSettingName] = unquoteYaml(trimmed.slice(8));
      }
      continue;
    }

    if (section === 'search') {
      if (indent === 2) {
        currentField = '';
        inFirstPath = false;
        inPathInputs = false;
        inPathResponse = false;
        const m = trimmed.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
        if (m) {
          subSection = m[1];
          if (subSection === 'path' && m[2]) def.searchPath = unquoteYaml(m[2]);
          if (subSection === 'method' && m[2]) def.method = unquoteYaml(m[2]).toUpperCase();
        }
        continue;
      }

      if (subSection === 'paths') {
        if (indent === 4 && trimmed.startsWith('- ')) {
          pathCount += 1;
          inFirstPath = pathCount === 1;
          inPathInputs = false;
          inPathResponse = false;
          if (inFirstPath && trimmed.startsWith('- path:')) {
            def.searchPath = unquoteYaml(trimmed.slice(7));
          }
          continue;
        }
        if (inFirstPath) {
          if (indent === 6) {
            inPathInputs = false;
            inPathResponse = false;
            if (trimmed.startsWith('path:')) def.searchPath = unquoteYaml(trimmed.slice(5));
            else if (trimmed.startsWith('method:')) def.method = unquoteYaml(trimmed.slice(7)).toUpperCase();
            else if (trimmed.startsWith('inputs:')) inPathInputs = true;
            else if (trimmed.startsWith('response:')) inPathResponse = true;
          } else if (indent >= 8 && inPathResponse && trimmed.startsWith('type:')) {
            const rt = unquoteYaml(trimmed.slice(5)).toLowerCase();
            if (rt === 'json' || rt === 'xml' || rt === 'html') def.responseType = rt;
          } else if (indent >= 8 && inPathInputs) {
            const m = trimmed.match(/^([a-zA-Z0-9_.-]+):\s*(.+)$/);
            if (m) def.inputs[m[1]] = unquoteYaml(m[2]);
          }
        }
        continue;
      }

      if (subSection === 'inputs' && indent === 4) {
        const m = trimmed.match(/^([a-zA-Z0-9_.-]+):\s*(.+)$/);
        if (m && !(m[1] in def.inputs)) {
          def.inputs[m[1]] = unquoteYaml(m[2]);
        }
        continue;
      }

      if (subSection === 'rows') {
        if (trimmed.startsWith('selector:') && indent === 4) {
          def.rowSelector = unquoteYaml(trimmed.slice(9));
        } else if (trimmed.startsWith('attribute:') && indent === 4) {
          def.rowAttribute = unquoteYaml(trimmed.slice(10));
        }
        continue;
      }

      if (subSection === 'fields') {
        if (indent === 4) {
          const m = trimmed.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
          if (m) {
            currentField = m[1];
            def.fields[currentField] = def.fields[currentField] || { selector: '', attribute: '', text: '' };
          }
        } else if (currentField && indent >= 6) {
          if (trimmed.startsWith('selector:')) {
            def.fields[currentField].selector = unquoteYaml(trimmed.slice(9));
          } else if (trimmed.startsWith('attribute:')) {
            def.fields[currentField].attribute = unquoteYaml(trimmed.slice(10));
          } else if (trimmed.startsWith('text:')) {
            def.fields[currentField].text = unquoteYaml(trimmed.slice(5));
          }
        }
      }
    }
  }

  if (!def.name && !def.id) {
    throw new Error('Invalid Cardigann YAML: missing "name" or "id".');
  }
  if (!def.id) {
    def.id = def.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  }
  return def;
}

function cleanSelector(sel) {
  return String(sel ?? '')
    .replace(/\{\{[\s\S]*?\}\}/g, '')
    .replace(/\\"/g, '"')
    .replace(/:contains\([^)]*\)/g, '')
    .trim();
}

function readField(rowEl, fieldSpec) {
  const selector = cleanSelector(fieldSpec?.selector);
  if (!rowEl || !selector) return '';
  try {
    const target = rowEl.querySelector(selector);
    if (!target) return '';
    if (fieldSpec.attribute) {
      return String(target.getAttribute(fieldSpec.attribute) ?? '').trim();
    }
    return String(target.textContent ?? '').trim();
  } catch {
    return '';
  }
}

function getJsonPath(obj, path) {
  const clean = cleanSelector(path).replace(/^\$\.?/, '');
  if (!clean) return obj;
  return clean
    .split('.')
    .reduce((acc, key) => (acc != null && typeof acc === 'object' ? acc[key] : undefined), obj);
}

/**
 * Extract releases from a Cardigann JSON response using `rows` and `fields`.
 */
export function scrapeJsonReleases(jsonText, indexerName, spec) {
  let payload;
  try {
    payload = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
  } catch {
    return [];
  }

  const rootItems = getJsonPath(payload, spec?.rowSelector || '$');
  const parentRows = Array.isArray(rootItems)
    ? rootItems
    : rootItems && typeof rootItems === 'object'
      ? Object.values(rootItems)
      : [];

  const rows = [];
  for (const parent of parentRows.slice(0, 60)) {
    if (spec?.rowAttribute) {
      const nested = getJsonPath(parent, spec.rowAttribute);
      if (Array.isArray(nested)) {
        for (const child of nested) rows.push({ item: child, parent });
      }
    } else {
      rows.push({ item: parent, parent: null });
    }
  }

  const fields = spec?.fields ?? {};
  const readVal = (item, parent, key, fallbacks = []) => {
    for (const k of [key, ...fallbacks]) {
      const f = fields[k];
      if (!f?.selector) continue;
      const v = getJsonPath(item, f.selector) ?? (parent ? getJsonPath(parent, f.selector) : undefined);
      if (v != null && String(v).trim() !== '') return v;
    }
    return '';
  };

  const out = [];
  for (const { item, parent } of rows) {
    const title = String(readVal(item, parent, 'title', ['title_default']) || item?.title || item?.name || '').trim();
    if (!title) continue;

    const rawMagnet = String(readVal(item, parent, 'magnet') || item?.magnet || item?.magnet_url || item?.magnetUrl || '').trim();
    const rawDownload = String(readVal(item, parent, 'download') || item?.torrent_url || item?.url || '').trim();
    const hash = String(
      readVal(item, parent, 'infohash') || item?.info_hash || item?.infohash || item?.hash || extractInfoHash(rawMagnet) || ''
    )
      .trim()
      .toLowerCase();
    if (hash && /^0+$/.test(hash)) continue;

    const magnetUrl = rawMagnet.startsWith('magnet:')
      ? rawMagnet
      : hash
        ? buildMagnetUri(hash, title)
        : '';
    const downloadUrl = rawDownload && !rawDownload.startsWith('magnet:') ? rawDownload : '';
    if (!magnetUrl && !downloadUrl) continue;

    const rawSize = readVal(item, parent, 'size') || item?.size_bytes || item?.size || item?.bytes || 0;
    const size = typeof rawSize === 'number' ? rawSize : Number(rawSize) || parseHumanBytes(rawSize);
    const seeders = Number(readVal(item, parent, 'seeders') || item?.seeders || item?.seeds || 0) || 0;
    const leechers = Number(readVal(item, parent, 'leechers') || item?.leechers || item?.peers || 0) || 0;

    out.push({
      id: `cardigann-json:${indexerName}:${hash || downloadUrl || title}`,
      title,
      indexer: indexerName,
      infoHash: hash,
      magnetUrl,
      downloadUrl,
      size,
      seeders,
      leechers,
      publishDate: String(readVal(item, parent, 'date') || '')
    });
  }
  return out;
}

/**
 * Extract search results from an HTML page using CSS selectors (Cardigann-compatible).
 */
export function scrapeHtmlReleases(html, baseUrl, indexerName, spec) {
  const rowSelector = cleanSelector(spec?.rowSelector);
  if (!html || !rowSelector) return [];
  if (typeof DOMParser === 'undefined') return [];

  const doc = new DOMParser().parseFromString(html, 'text/html');
  let rows = [];
  try {
    rows = Array.from(doc.querySelectorAll(rowSelector));
  } catch {
    return [];
  }

  const origin = baseUrl.replace(/\/+$/, '');
  const resolveUrl = (href) => {
    const raw = String(href ?? '').trim();
    if (!raw) return '';
    if (raw.startsWith('magnet:') || raw.startsWith('http://') || raw.startsWith('https://')) return raw;
    if (raw.startsWith('//')) return `https:${raw}`;
    if (raw.startsWith('/')) return `${origin}${raw}`;
    return `${origin}/${raw}`;
  };

  const out = [];
  for (const row of rows) {
    const title =
      readField(row, spec.fields?.title) ||
      readField(row, spec.fields?.title_default);
    if (!title) continue;

    let rawMagnet = readField(row, spec.fields?.magnet);
    if (!rawMagnet) {
      const mLink = row.querySelector('a[href^="magnet:"]');
      if (mLink) rawMagnet = String(mLink.getAttribute('href') ?? '').trim();
    }
    const rawDownload = readField(row, spec.fields?.download);
    const magnetUrl = rawMagnet.startsWith('magnet:')
      ? rawMagnet
      : rawDownload.startsWith('magnet:')
        ? rawDownload
        : '';
    const downloadUrl =
      rawDownload && !rawDownload.startsWith('magnet:') ? resolveUrl(rawDownload) : '';
    const hash = (readField(row, spec.fields?.infohash) || extractInfoHash(magnetUrl)).toLowerCase();
    const finalMagnet = magnetUrl || (hash ? buildMagnetUri(hash, title) : '');
    if (!finalMagnet && !downloadUrl) continue;

    const sizeText = readField(row, spec.fields?.size);
    const seedsText = readField(row, spec.fields?.seeders);
    const leechText = readField(row, spec.fields?.leechers);

    out.push({
      id: `html:${indexerName}:${hash || downloadUrl || title}`,
      title,
      indexer: indexerName,
      infoHash: hash,
      magnetUrl: finalMagnet,
      downloadUrl,
      size: parseHumanBytes(sizeText),
      seeders: Number(String(seedsText).replace(/[^\d]/g, '')) || 0,
      leechers: Number(String(leechText).replace(/[^\d]/g, '')) || 0,
      publishDate: readField(row, spec.fields?.date) || ''
    });
  }
  return out;
}
