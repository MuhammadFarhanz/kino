import { httpRequest } from './arr/http.js';
import { isTauri } from './tauri.js';

// Subtitle format helpers for HTML5 <track> (WebVTT).
// Converts SubRip (.srt) and ASS/SSA (.ass/.ssa) into clean WebVTT so external
// server tracks and Stremio subtitle plugins work natively on Android WebView.

function stripBom(text) {
  return String(text ?? '').replace(/^\uFEFF/, '');
}

export function isVtt(text) {
  return /^WEBVTT(?:[ \t\r\n]|$)/.test(stripBom(text).trimStart());
}

export function srtToVtt(raw) {
  const text = stripBom(raw).replace(/\r\n?/g, '\n').trim();
  if (!text) return 'WEBVTT\n\n';
  if (isVtt(text)) return text;

  const blocks = text.split(/\n{2,}/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd());
    if (lines.length === 0) continue;

    // Optional cue index line (e.g. "1", "42") before the timestamp line.
    let timeIdx = 0;
    if (lines.length >= 2 && /^\d+$/.test(lines[0].trim()) && lines[1].includes('-->')) {
      timeIdx = 1;
    }
    if (!lines[timeIdx] || !lines[timeIdx].includes('-->')) continue;

    const timing = lines[timeIdx]
      .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
      .replace(/(\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    const body = lines.slice(timeIdx + 1).join('\n').trim();
    if (!body) continue;

    cues.push(`${timing}\n${body}`);
  }

  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

function assTimeToVtt(ts) {
  const m = String(ts ?? '').trim().match(/^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return null;
  const h = m[1].padStart(2, '0');
  const min = m[2];
  const sec = m[3];
  const ms = m[4].length === 2 ? `${m[4]}0` : m[4].padEnd(3, '0').slice(0, 3);
  return `${h}:${min}:${sec}.${ms}`;
}

export function assToVtt(raw) {
  const text = stripBom(raw).replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  let formatCols = null;
  const cues = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('Format:') && !formatCols) {
      const cols = trimmed
        .slice(7)
        .split(',')
        .map((c) => c.trim().toLowerCase());
      if (cols.includes('start') && cols.includes('end') && cols.includes('text')) {
        formatCols = cols;
      }
      continue;
    }
    if (!trimmed.startsWith('Dialogue:')) continue;

    const payload = trimmed.slice(9).trimStart();
    const startIdx = formatCols ? formatCols.indexOf('start') : 1;
    const endIdx = formatCols ? formatCols.indexOf('end') : 2;
    const textIdx = formatCols ? formatCols.indexOf('text') : 9;

    const parts = [];
    let rest = payload;
    for (let i = 0; i < textIdx; i++) {
      const comma = rest.indexOf(',');
      if (comma < 0) break;
      parts.push(rest.slice(0, comma));
      rest = rest.slice(comma + 1);
    }
    parts.push(rest);

    const start = assTimeToVtt(parts[startIdx]);
    const end = assTimeToVtt(parts[endIdx]);
    if (!start || !end) continue;

    const body = (parts[textIdx] ?? '')
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .trim();
    if (!body) continue;

    cues.push(`${start} --> ${end}\n${body}`);
  }

  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

export function toWebVtt(raw) {
  const text = stripBom(raw);
  if (isVtt(text)) return text;
  if (/^\[Script Info\]/im.test(text) || /^Dialogue:/im.test(text)) {
    return assToVtt(text);
  }
  return srtToVtt(text);
}

export async function fetchSubtitleAsVttBlobUrl(url) {
  let text = '';
  if (isTauri && /^https?:\/\//i.test(String(url ?? ''))) {
    const res = await httpRequest(url, { method: 'GET', timeoutMs: 15000 });
    if (!res.ok) {
      throw new Error(`Subtitle download failed (${res.status})`);
    }
    text = await res.text();
  } else {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Subtitle download failed (${res.status})`);
    }
    text = await res.text();
  }
  const vtt = toWebVtt(text);
  const blob = new Blob([vtt], { type: 'text/vtt;charset=utf-8' });
  return URL.createObjectURL(blob);
}
