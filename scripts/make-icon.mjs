// Generates assets/icon.png (1024x1024) without external dependencies.
// Kino cinema mark: obsidian rounded tile with subtle top spotlight, crisp
// hairline edge, geometric ivory K, and luminous lime play aperture.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const W = 1024;
const H = 1024;
const RADIUS = 216; // refined squircle-like rounded app tile
const SS = 4;

function inRoundedRect(x, y, left, top, right, bottom, r) {
  if (x < left || y < top || x >= right || y >= bottom) return false;
  const cx = Math.min(Math.max(x, left + r), right - r);
  const cy = Math.min(Math.max(y, top + r), bottom - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

function inPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

// Geometry matching src/lib/Logo.svelte (32-unit grid, padded nicely in 1024px tile).
const PAD = 160;
const INNER = W - PAD * 2;
const SCALE = INNER / 32;
const toPx = ([x, y]) => [PAD + x * SCALE, PAD + y * SCALE];

const STEM = {
  left: PAD + 4.5 * SCALE,
  top: PAD + 4 * SCALE,
  right: PAD + 10.0 * SCALE,
  bottom: PAD + 28 * SCALE,
  r: 1.2 * SCALE
};

const CHEVRON = [
  [12.2, 16],
  [20.5, 4],
  [26.5, 4],
  [17.4, 16],
  [26.5, 28],
  [20.5, 28]
].map(toPx);

const PLAY_TRI = [
  [21.5, 12.2],
  [28.5, 16],
  [21.5, 19.8]
].map(toPx);

// Returns [r, g, b, a] for one sample inside the icon.
function sample(x, y) {
  if (!inRoundedRect(x, y, 0, 0, W, H, RADIUS)) return [0, 0, 0, 0];

  // Deep obsidian tile (#090e0b -> #111914) with a subtle radial spotlight from top-left.
  const t = Math.min(1, Math.max(0, y / H));
  const dx = (x - W * 0.38) / W;
  const dy = (y - H * 0.22) / H;
  const glow = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) * 1.45);
  const limeGlow = Math.max(
    0,
    1 - Math.hypot((x - W * 0.72) / W, (y - H * 0.5) / H) * 2.4
  );

  let r = 13 + 10 * glow + 14 * limeGlow - 4 * t;
  let g = 19 + 14 * glow + 26 * limeGlow - 5 * t;
  let b = 15 + 11 * glow + 8 * limeGlow - 4 * t;

  // Crisp inner hairline border.
  const inInner = inRoundedRect(x, y, 10, 10, W - 10, H - 10, RADIUS - 10);
  if (!inInner) {
    const rim = 0.65 - 0.25 * t;
    r = r + (66 - r) * rim;
    g = g + (86 - g) * rim;
    b = b + (68 - b) * rim;
  }

  // Ivory K stem & chevron (#f3f5ef with gentle top sheen).
  if (
    inRoundedRect(x, y, STEM.left, STEM.top, STEM.right, STEM.bottom, STEM.r) ||
    inPolygon(x, y, CHEVRON)
  ) {
    const k = Math.min(1, Math.max(0, (y - PAD) / INNER));
    r = 248 - 14 * k;
    g = 250 - 13 * k;
    b = 244 - 16 * k;
    return [r, g, b, 255];
  }

  // Luminous Kino lime play aperture (#b8ef64 -> #9de046).
  if (inPolygon(x, y, PLAY_TRI)) {
    const k = Math.min(1, Math.max(0, (y - H * 0.35) / (H * 0.3)));
    r = 194 - 24 * k;
    g = 244 - 18 * k;
    b = 110 - 24 * k;
    return [r, g, b, 255];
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
      raw[i] = Math.round((r * inv) / cover);
      raw[i + 1] = Math.round((g * inv) / cover);
      raw[i + 2] = Math.round((b * inv) / cover);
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
