// Generates assets/icon.png (1024x1024) without external dependencies.
// Flat DroppedNeedle-style mark: near-black stock tile with tight corners,
// a bold acid-lime film frame, and a dark play cutout.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const W = 1024;
const H = 1024;
const RADIUS = 36; // tight corners on the tile
const SS = 4;

function inRoundedRect(x, y, left, top, right, bottom, r) {
  if (x < left || y < top || x >= right || y >= bottom) return false;
  const cx = Math.min(Math.max(x, left + r), right - r);
  const cy = Math.min(Math.max(y, top + r), bottom - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

// Play triangle pointing right, optically centered.
function inTriangle(x, y) {
  const ax = 429, ay = 356, bx = 429, by = 668, cx = 677, cy = 512;
  const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
  const d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
  const d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

// Returns [r, g, b, a] for one sample inside the icon.
function sample(x, y) {
  if (!inRoundedRect(x, y, 0, 0, W, H, RADIUS)) return [0, 0, 0, 0];

  // Near-black stock, very slight top light.
  const t = Math.min(1, Math.max(0, y / H));
  let r = 12 - 4 * t;
  let g = 18 - 6 * t;
  let b = 13 - 4 * t;

  // Hairline edge inside the tile.
  const edge = Math.min(x, y, W - 1 - x, H - 1 - y);
  if (edge < 10) {
    const k = 0.7;
    r = r + (38 - r) * k;
    g = g + (49 - g) * k;
    b = b + (40 - b) * k;
  }

  // Acid-lime film frame with a lime play mark in the dark opening.
  const inOuter = inRoundedRect(x, y, 176, 176, 848, 848, 56);
  const inInner = inRoundedRect(x, y, 286, 286, 738, 738, 20);
  if ((inOuter && !inInner) || (inInner && inTriangle(x, y))) {
    const k = Math.min(1, Math.max(0, (y - 176) / 672));
    r = 197 - 14 * k;
    g = 244 - 9 * k;
    b = 122 - 22 * k;
  }

  return [r, g, b, 255];
}

const stride = W * 4 + 1;
const raw = Buffer.alloc(stride * H);
const inv = 1 / (SS * SS);

for (let y = 0; y < H; y++) {
  raw[y * stride] = 0;
  for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS;
        const py = y + (sy + 0.5) / SS;
        const [sr, sg, sb, sa] = sample(px, py);
        const alpha = sa / 255;
        r += sr * alpha;
        g += sg * alpha;
        b += sb * alpha;
        a += sa;
      }
    }
    const i = y * stride + 1 + x * 4;
    const alphaSum = a * inv;
    if (alphaSum > 0) {
      const cover = alphaSum / 255;
      raw[i] = Math.round(r * inv / cover);
      raw[i + 1] = Math.round(g * inv / cover);
      raw[i + 2] = Math.round(b * inv / cover);
      raw[i + 3] = Math.round(alphaSum);
    }
  }
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 6;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
]);

mkdirSync('assets', { recursive: true });
writeFileSync('assets/icon.png', png);
console.log('Wrote assets/icon.png');
