export const DEFAULT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://public.popcorn-tracker.org:6969/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://open.demonii.com:1337/announce'
];

export function buildMagnetUri(infoHash, name = '') {
  const hash = String(infoHash ?? '').trim().toLowerCase();
  if (!hash) return '';
  const params = new URLSearchParams();
  if (name) params.set('dn', name);
  const trackerPart = DEFAULT_TRACKERS.map((tr) => `tr=${encodeURIComponent(tr)}`).join('&');
  const dnPart = name ? `&dn=${encodeURIComponent(name)}` : '';
  return `magnet:?xt=urn:btih:${hash}${dnPart}&${trackerPart}`;
}

export function extractInfoHash(magnetOrHash) {
  const raw = String(magnetOrHash ?? '').trim();
  if (!raw) return '';
  const match = raw.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  if (match) return match[1].toLowerCase();
  if (/^[a-fA-F0-9]{40}$/.test(raw)) return raw.toLowerCase();
  return '';
}

export function parseReleaseInfo(title = '') {
  const text = String(title ?? '');

  let resolution = '';
  if (/\b(2160p|4k|uhd)\b/i.test(text)) resolution = '2160p';
  else if (/\b1080p\b/i.test(text)) resolution = '1080p';
  else if (/\b720p\b/i.test(text)) resolution = '720p';
  else if (/\b(480p|576p|sd)\b/i.test(text)) resolution = '480p';

  let source = '';
  if (/\bremux\b/i.test(text)) source = 'REMUX';
  else if (/\b(blu-?ray|bdrip|brrip)\b/i.test(text)) source = 'BluRay';
  else if (/\bweb-?dl\b/i.test(text)) source = 'WEB-DL';
  else if (/\bweb-?rip\b/i.test(text)) source = 'WEBRip';
  else if (/\bhdtv\b/i.test(text)) source = 'HDTV';
  else if (/\b(hdcam|camrip|cam|ts|telesync|hdts)\b/i.test(text)) source = 'CAM';

  let codec = '';
  if (/\b(av1)\b/i.test(text)) codec = 'AV1';
  else if (/\b(x265|h\.?265|hevc)\b/i.test(text)) codec = 'HEVC';
  else if (/\b(x264|h\.?264|avc)\b/i.test(text)) codec = 'x264';

  let hdr = '';
  if (/\b(dv|dovi|dolby\.?vision)\b/i.test(text)) hdr = 'DV';
  else if (/\bhdr10\+/i.test(text)) hdr = 'HDR10+';
  else if (/\bhdr10?\b/i.test(text)) hdr = 'HDR';

  const epMatch = text.match(/\bS(\d{1,2})E(\d{1,3})\b/i) || text.match(/\b(\d{1,2})x(\d{1,3})\b/i);
  const seasonPackMatch = !epMatch && text.match(/\bS(\d{1,2})\b(?![ ._-]?E\d)/i);

  return {
    resolution,
    source,
    codec,
    hdr,
    season: epMatch ? Number(epMatch[1]) : seasonPackMatch ? Number(seasonPackMatch[1]) : null,
    episode: epMatch ? Number(epMatch[2]) : null,
    isSeasonPack: Boolean(seasonPackMatch)
  };
}

const RES_ORDER = { '2160p': 4, '1080p': 3, '720p': 2, '480p': 1, '': 0 };
const SOURCE_SCORE = {
  REMUX: 35,
  BluRay: 30,
  'WEB-DL': 26,
  WEBRip: 20,
  HDTV: 12,
  '': 5,
  CAM: -80
};

/**
 * Score a release against the user's quality profile.
 * Higher score = better match for auto-grab and default sorting.
 */
export function scoreRelease(release, profile = {}) {
  const parsed = release.parsed ?? parseReleaseInfo(release.title);
  const preferred = profile.preferredQuality || '1080p';
  const minSeeders = Number(profile.minSeeders ?? 3);
  const maxSizeGb = Number(profile.maxSizeGb ?? 0);
  const preferHevc = Boolean(profile.preferHevc);

  let score = 0;

  // Resolution match
  if (preferred === 'any') {
    score += (RES_ORDER[parsed.resolution] ?? 0) * 15;
  } else if (parsed.resolution === preferred) {
    score += 100;
  } else if (parsed.resolution) {
    const diff = Math.abs((RES_ORDER[parsed.resolution] ?? 0) - (RES_ORDER[preferred] ?? 3));
    score += Math.max(0, 65 - diff * 30);
  }

  // Source quality
  score += SOURCE_SCORE[parsed.source] ?? 0;

  // Codec preference
  if (preferHevc && (parsed.codec === 'HEVC' || parsed.codec === 'AV1')) {
    score += 15;
  }

  // Seeders health (log-scaled so 5000 seeds doesn't overpower resolution)
  const seeds = Math.max(0, Number(release.seeders ?? 0));
  if (seeds === 0) {
    score -= 120;
  } else if (seeds < minSeeders) {
    score -= 40;
  } else {
    score += Math.min(45, Math.round(Math.log2(seeds + 1) * 7));
  }

  // Max size filter penalty
  if (maxSizeGb > 0 && release.size > 0) {
    const sizeGb = release.size / (1024 * 1024 * 1024);
    if (sizeGb > maxSizeGb) {
      score -= 150;
    }
  }

  return score;
}

export function rankReleases(releases, profile = {}) {
  const seen = new Map();
  for (const rel of releases) {
    if (!rel?.magnetUrl && !rel?.downloadUrl) continue;
    const hash = rel.infoHash || extractInfoHash(rel.magnetUrl);
    const key = hash || `${rel.indexer}:${rel.title}`;
    const parsed = rel.parsed ?? parseReleaseInfo(rel.title);
    const enriched = {
      ...rel,
      infoHash: hash,
      parsed,
      score: scoreRelease({ ...rel, parsed }, profile)
    };
    const existing = seen.get(key);
    if (!existing || enriched.seeders > existing.seeders || enriched.score > existing.score) {
      seen.set(key, enriched);
    }
  }
  return Array.from(seen.values()).sort(
    (a, b) => b.score - a.score || b.seeders - a.seeders || a.size - b.size
  );
}
