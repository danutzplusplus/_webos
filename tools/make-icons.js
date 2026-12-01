// Renders the app icons (shield + play glyph) as PNGs without dependencies.
// Usage: node tools/make-icons.js <outDir>
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      // 4x4 supersampling for smooth edges.
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const p = pixel((x + (sx + 0.5) / 4) / size, (y + (sy + 0.5) / 4) / size);
          r += p[0] * p[3]; g += p[1] * p[3]; b += p[2] * p[3]; a += p[3];
        }
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = a ? r / a : 0; raw[o + 1] = a ? g / a : 0; raw[o + 2] = a ? b / a : 0;
      raw[o + 3] = (a / 16) * 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Shield: flat top with rounded shoulders, sides tapering to a point.
function inShield(u, v) {
  const top = 0.1, bottom = 0.92, half = 0.38;
  if (v < top || v > bottom) return false;
  const t = (v - top) / (bottom - top);
  const w = t < 0.45 ? half : half * Math.cos(((t - 0.45) / 0.55) * Math.PI / 2);
  return Math.abs(u - 0.5) <= w;
}
function inPlay(u, v) {
  // Triangle pointing right, centred slightly above the shield's middle.
  const x0 = 0.4, x1 = 0.66, cy = 0.46, h = 0.15;
  if (u < x0 || u > x1) return false;
  return Math.abs(v - cy) <= h * (1 - (u - x0) / (x1 - x0));
}
function pixel(u, v) {
  if (!inShield(u, v)) return [0, 0, 0, 0];
  if (inPlay(u, v)) return [255, 255, 255, 1];
  // Brave orange to red gradient, top to bottom.
  const t = v;
  return [251 - 20 * t, 84 - 40 * t, 43 - 10 * t, 1];
}

const out = process.argv[2] || path.join(__dirname, '..', 'app', 'img');
fs.mkdirSync(out, { recursive: true });
for (const [name, size] of [['icon.png', 80], ['largeIcon.png', 130], ['splash.png', 320]]) {
  fs.writeFileSync(path.join(out, name), png(size, pixel));
}
console.log('icons written to ' + out);
