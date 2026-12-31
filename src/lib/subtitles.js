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

    const release = cleanLabel(entry.release ?? entry.filename ?? entry.file ?? '');
    out.push({
      url,
      lang,
      title: label,
      label,
      meta: metaParts.join(' · '),
      provider: plugin.name,
      ...(release ? { release } : {})
    });
  }
  return out;
}

// ----- Release matching ----------------------------------------------------

const SUB_SOURCE_PATTERNS = [
  { key: 'remux', family: 'disc', re: /\b(?:remux|bdremux)\b/i },
  { key: 'bluray', family: 'disc', re: /\b(?:blu-?ray|bdrip|brrip|bdmv)\b/i },
  { key: 'webdl', family: 'web', re: /\bweb[- .]?dl\b/i },
  { key: 'webrip', family: 'web', re: /\bweb[- .]?rip\b/i },
  { key: 'hdtv', family: 'hdtv', re: /\bhdtv\b/i },
  { key: 'dvdrip', family: 'dvd', re: /\bdvd(?:rip|scr)?\b/i }
];

const SUB_EDITION_PATTERNS = [
  ['extended', /\bextended\b/i],
  ['imax', /\bimax\b/i],
  ['directors', /\bdirector'?s?\s*cut\b/i],
  ['unrated', /\bunrated\b/i],
  ['theatrical', /\btheatrical\b/i],
  ['remastered', /\bremaster(?:ed)?\b/i]
];

const KNOWN_RELEASE_TOKENS = new Set([
  'dl', 'rip', 'web', 'webdl', 'webrip', 'bluray', 'bdrip', 'brrip', 'remux',
  'hdtv', 'dvd', 'dvdrip', 'x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'av1',
  'aac', 'ac3', 'dts', 'ddp', 'dd', 'atmos', 'truehd', 'flac', '10bit', '8bit',
  '2160p', '1080p', '720p', '576p', '480p', '4k', 'uhd', 'hdr', 'dv', 'proper',
  'repack', 'internal', 'limited', 'sub', 'srt', 'ass', 'vtt', 'eng', 'en', 'ind',
  'id', 'full', 'forced', 'sdh', 'hi'
]);

function extractReleaseGroup(text) {
  const base = String(text ?? '')
    .trim()
    .replace(/\.(?:mkv|mp4|avi|m4v|mov|webm|ts|srt|ass|ssa|vtt|sub)$/i, '');
  if (!base) return '';
  const bracket = base.match(/[\[\(]([a-z0-9][a-z0-9._-]{1,23})[\]\)]\s*$/i);
  if (bracket) {
    const group = bracket[1].toLowerCase();
    if (!KNOWN_RELEASE_TOKENS.has(group)) return group;
  }
  const trailing = base.match(/-([a-z0-9]{2,24})$/i);
  if (trailing) {
    const group = trailing[1].toLowerCase();
    if (!KNOWN_RELEASE_TOKENS.has(group) && !/^\d+$/.test(group)) return group;
  }
  return '';
}

function extractReleaseInfo(text) {
  const raw = String(text ?? '');
  const source = SUB_SOURCE_PATTERNS.find((entry) => entry.re.test(raw));
  const resMatch = raw.match(/\b(2160p|4k|uhd|1080p|720p|576p|480p)\b/i);
  let resolution = 0;
  if (resMatch) {
    const token = resMatch[1].toLowerCase();
    resolution = token === '4k' || token === 'uhd' ? 2160 : parseInt(token, 10);
  }
  let codec = '';
  if (/\b(?:x265|h\.?265|hevc)\b/i.test(raw)) codec = 'hevc';
  else if (/\b(?:x264|h\.?264|avc)\b/i.test(raw)) codec = 'h264';
  else if (/\bav1\b/i.test(raw)) codec = 'av1';
  const editionEntry = SUB_EDITION_PATTERNS.find(([, re]) => re.test(raw));
  const yearMatch = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return {
    source: source?.key ?? '',
    family: source?.family ?? '',
    resolution,
    codec,
    edition: editionEntry?.[0] ?? '',
    year: yearMatch?.[1] ?? '',
    group: extractReleaseGroup(raw)
  };
}

/**
 * Score how well a subtitle release name matches the playing video's release
 * name. Higher is better; 0 means no usable release signal.
 */
export function scoreSubtitleMatch(entry, mediaName) {
  if (!entry || !mediaName) return 0;
  const media = extractReleaseInfo(mediaName);
  if (!media.source && !media.resolution && !media.group && !media.edition) return 0;
  const haystack = [entry.title, entry.label, entry.release, entry.meta, entry.filename]
    .filter(Boolean)
    .join(' ');
  const sub = extractReleaseInfo(haystack);
  let score = 0;
  if (media.source && sub.source) {
    if (media.source === sub.source) score += 40;
    else if (media.family === sub.family) score += 26;
    else score -= 20;
  } else if (media.family && sub.family && media.family === sub.family) {
    score += 18;
  }
  if (media.resolution && sub.resolution) {
    score += media.resolution === sub.resolution ? 15 : -8;
  }
  if (media.group && sub.group) {
    score += media.group === sub.group ? 45 : -14;
  }
  if (media.codec && sub.codec) {
    score += media.codec === sub.codec ? 6 : -3;
  }
  if (media.edition || sub.edition) {
    if (media.edition && sub.edition) score += media.edition === sub.edition ? 14 : -18;
    else if (sub.edition) score -= 12;
  }
  if (media.year && sub.year && media.year === sub.year) score += 3;
  return score;
}

/** Sort plugin subtitle results so the best release match comes first. */
export function rankSubtitles(results, mediaName) {
  const list = Array.isArray(results) ? results : [];
  if (!mediaName) return list;
  return list
    .map((entry, index) => ({ entry, index, score: scoreSubtitleMatch(entry, mediaName) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ entry, score }) => ({ ...entry, matchScore: score }));
}

// Search every enabled plugin for subtitles matching the playing item.
export async function searchSubtitles(session, item, plugins = [], options = {}) {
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
  return { results: rankSubtitles(results, options?.mediaName ?? ''), errors };
}

// ----- Advanced subtitle filtering (include / exclude) ----------------------

export const SUBTITLE_LANGUAGES = [
  { code: 'eng', label: 'English', aliases: ['en', 'eng', 'english'] },
  { code: 'ind', label: 'Indonesian', aliases: ['id', 'in', 'ind', 'indonesian', 'bahasa indonesia'] },
  { code: 'jpn', label: 'Japanese', aliases: ['ja', 'jp', 'jpn', 'japanese'] },
  { code: 'kor', label: 'Korean', aliases: ['ko', 'kr', 'kor', 'korean'] },
  { code: 'chi', label: 'Chinese', aliases: ['zh', 'chi', 'zho', 'chs', 'cht', 'chinese', 'mandarin', 'cantonese'] },
  { code: 'spa', label: 'Spanish', aliases: ['es', 'spa', 'spanish', 'espanol', 'español', 'latino', 'castellano'] },
  { code: 'fra', label: 'French', aliases: ['fr', 'fra', 'fre', 'french', 'français', 'francais'] },
  { code: 'deu', label: 'German', aliases: ['de', 'deu', 'ger', 'german', 'deutsch'] },
  { code: 'ita', label: 'Italian', aliases: ['it', 'ita', 'italian', 'italiano'] },
  { code: 'por', label: 'Portuguese', aliases: ['pt', 'por', 'pob', 'pb', 'portuguese', 'português', 'portugues'] },
  { code: 'rus', label: 'Russian', aliases: ['ru', 'rus', 'russian'] },
  { code: 'ara', label: 'Arabic', aliases: ['ar', 'ara', 'arabic'] },
  { code: 'hin', label: 'Hindi', aliases: ['hi', 'hin', 'hindi'] },
  { code: 'tha', label: 'Thai', aliases: ['th', 'tha', 'thai'] },
  { code: 'vie', label: 'Vietnamese', aliases: ['vi', 'vie', 'vietnamese'] },
  { code: 'msa', label: 'Malay', aliases: ['ms', 'msa', 'may', 'malay', 'bahasa melayu'] },
  { code: 'nld', label: 'Dutch', aliases: ['nl', 'nld', 'dut', 'dutch', 'nederlands'] },
  { code: 'pol', label: 'Polish', aliases: ['pl', 'pol', 'polish', 'polski'] },
  { code: 'tur', label: 'Turkish', aliases: ['tr', 'tur', 'turkish', 'türkçe', 'turkce'] },
  { code: 'swe', label: 'Swedish', aliases: ['sv', 'swe', 'swedish', 'svenska'] },
  { code: 'nor', label: 'Norwegian', aliases: ['no', 'nor', 'nob', 'nno', 'nb', 'nn', 'norwegian'] },
  { code: 'dan', label: 'Danish', aliases: ['da', 'dan', 'danish', 'dansk'] },
  { code: 'fin', label: 'Finnish', aliases: ['fi', 'fin', 'finnish', 'suomi'] },
  { code: 'ces', label: 'Czech', aliases: ['cs', 'ces', 'cze', 'czech'] },
  { code: 'hun', label: 'Hungarian', aliases: ['hu', 'hun', 'hungarian', 'magyar'] },
  { code: 'ron', label: 'Romanian', aliases: ['ro', 'ron', 'rum', 'romanian'] },
  { code: 'ell', label: 'Greek', aliases: ['el', 'ell', 'gre', 'greek'] },
  { code: 'heb', label: 'Hebrew', aliases: ['he', 'heb', 'iw', 'hebrew'] },
  { code: 'ukr', label: 'Ukrainian', aliases: ['uk', 'ukr', 'ukrainian'] },
  { code: 'tgl', label: 'Filipino', aliases: ['tl', 'tgl', 'fil', 'filipino', 'tagalog'] }
];

const LANG_ALIAS_MAP = new Map();
const LANG_LABEL_MAP = new Map();
const LANG_TITLE_PATTERNS = [];

for (const lang of SUBTITLE_LANGUAGES) {
  LANG_LABEL_MAP.set(lang.code, lang.label);
  for (const alias of lang.aliases) {
    LANG_ALIAS_MAP.set(alias.toLowerCase(), lang.code);
    if (alias.length >= 4) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      LANG_TITLE_PATTERNS.push({
        code: lang.code,
        re: new RegExp(`(?:^|[^a-z])${escaped}(?:$|[^a-z])`, 'i')
      });
    }
  }
}

export function normalizeSubLang(lang = '', title = '') {
  const raw = String(lang ?? '').trim().toLowerCase();
  if (raw && raw !== 'und' && raw !== 'unknown' && raw !== 'none') {
    if (LANG_ALIAS_MAP.has(raw)) return LANG_ALIAS_MAP.get(raw);
    const primary = raw.split(/[-_\s/]/)[0];
    if (LANG_ALIAS_MAP.has(primary)) return LANG_ALIAS_MAP.get(primary);
    return primary;
  }
  const text = String(title ?? '').trim();
  if (text) {
    for (const { code, re } of LANG_TITLE_PATTERNS) {
      if (re.test(text)) return code;
    }
  }
  return '';
}

export function languageLabel(code) {
  const norm = normalizeSubLang(code);
  return LANG_LABEL_MAP.get(norm) || (norm ? norm.toUpperCase() : 'Unknown');
}

export function detectSubFlags(entry = {}) {
  const haystack = [entry.title, entry.label, entry.meta]
    .filter(Boolean)
    .join(' ');
  const isForced =
    Boolean(entry.forced) ||
    /\b(forced|signs?\s*(&|and)\s*songs?|signs?\s*only)\b/i.test(haystack);
  const isHI =
    Boolean(entry.hearingImpaired) ||
    /\b(sdh|hi|cc|hearing\s*impaired|closed\s*captions?)\b/i.test(haystack);
  const isCommentary = /\b(commentary|director'?s?\s*comment)\b/i.test(haystack);
  return { isForced, isHI, isCommentary };
}

function normalizeLangList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const code = normalizeSubLang(item);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

export function parseKeywordList(value) {
  const items = Array.isArray(value)
    ? value
    : String(value ?? '').split(/[,\n]/);
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const clean = String(raw ?? '').trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function normalizeSubtitleFilters(raw = {}) {
  const includeLangs = normalizeLangList(raw?.includeLangs ?? raw?.subtitleIncludeLangs);
  const includeSet = new Set(includeLangs);
  const excludeLangs = normalizeLangList(raw?.excludeLangs ?? raw?.subtitleExcludeLangs).filter(
    (code) => !includeSet.has(code)
  );
  return {
    includeLangs,
    excludeLangs,
    excludeHI: Boolean(raw?.excludeHI ?? raw?.subtitleExcludeHearingImpaired),
    excludeForced: Boolean(raw?.excludeForced ?? raw?.subtitleExcludeForced),
    excludeCommentary: Boolean(raw?.excludeCommentary ?? raw?.subtitleExcludeCommentary),
    includeKeywords: parseKeywordList(raw?.includeKeywords ?? raw?.subtitleIncludeKeywords),
    excludeKeywords: parseKeywordList(raw?.excludeKeywords ?? raw?.subtitleExcludeKeywords)
  };
}

export function hasActiveSubtitleFilters(raw) {
  const f = normalizeSubtitleFilters(raw);
  return (
    f.includeLangs.length > 0 ||
    f.excludeLangs.length > 0 ||
    f.excludeHI ||
    f.excludeForced ||
    f.excludeCommentary ||
    f.includeKeywords.length > 0 ||
    f.excludeKeywords.length > 0
  );
}

export function filterSubtitles(
  entries = [],
  rawFilters = {},
  { activeId = null, preferredLang = '', showAll = false, query = '' } = {}
) {
  const list = Array.isArray(entries) ? entries : [];
  const f = normalizeSubtitleFilters(rawFilters);
  const q = String(query ?? '').trim().toLowerCase();
  const prefCode = normalizeSubLang(preferredLang);

  const includeLangSet = new Set(f.includeLangs);
  const excludeLangSet = new Set(f.excludeLangs);

  const matchesEntry = (entry) => {
    const haystack = [
      entry.title,
      entry.label,
      entry.meta,
      entry.lang,
      entry.provider,
      languageLabel(normalizeSubLang(entry.lang, entry.title || entry.label))
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    if (q && !haystack.includes(q)) return false;
    if (showAll) return true;
    if (activeId !== null && activeId !== undefined && String(entry.id) === String(activeId)) {
      return true;
    }

    const code = normalizeSubLang(entry.lang, entry.title || entry.label || entry.meta);
    if (excludeLangSet.size > 0 && code && excludeLangSet.has(code)) return false;
    if (includeLangSet.size > 0 && (!code || !includeLangSet.has(code))) return false;

    const flags = detectSubFlags(entry);
    if (f.excludeHI && flags.isHI) return false;
    if (f.excludeForced && flags.isForced) return false;
    if (f.excludeCommentary && flags.isCommentary) return false;

    if (f.excludeKeywords.length > 0 && f.excludeKeywords.some((kw) => haystack.includes(kw))) {
      return false;
    }
    if (f.includeKeywords.length > 0 && !f.includeKeywords.some((kw) => haystack.includes(kw))) {
      return false;
    }

    return true;
  };

  const visible = [];
  let hiddenCount = 0;
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (matchesEntry(entry)) {
      visible.push({ entry, idx: i });
    } else {
      hiddenCount += 1;
    }
  }

  // Sort preferred & included languages first while preserving relative order.
  const priorityRank = (entry) => {
    const code = normalizeSubLang(entry.lang, entry.title || entry.label || entry.meta);
    if (prefCode && code === prefCode) return 0;
    const incIdx = f.includeLangs.indexOf(code);
    if (incIdx >= 0) return 1 + incIdx;
    return 1000;
  };

  visible.sort((a, b) => {
    const ra = priorityRank(a.entry);
    const rb = priorityRank(b.entry);
    return ra !== rb ? ra - rb : a.idx - b.idx;
  });

  return {
    visible: visible.map((x) => x.entry),
    hiddenCount,
    totalCount: list.length
  };
}
