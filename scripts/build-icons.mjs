#!/usr/bin/env node
// Builds the Agent Hub app icon from the brand mark in src/public/favicon.svg (a dark rounded square with
// four rounded bars), with no dependencies: rounded-rectangle shapes are rasterized with 4x4 supersampling,
// encoded as PNG with node:zlib, and packed into a multi-size Windows .ico.
//   launcher/agent-hub.ico                (16–256 px, for Agent Hub.exe and its shortcuts)
//   src/public/assets/app-icon-192.png    (page icon / web manifest)
//   src/public/assets/app-icon-512.png
// Usage: node scripts/build-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The favicon.svg geometry, in its 32x32 viewBox. Kept in sync by hand (it is five shapes).
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const SHAPES = [
  { x: 0, y: 0, w: 32, h: 32, r: 7, fill: hex('#0d0e11') },
  { x: 1, y: 1, w: 30, h: 30, r: 6, stroke: hex('#2c303a'), sw: 1.5 },
  { x: 6, y: 7, w: 4, h: 18, r: 1.5, fill: hex('#e06c4b') },
  { x: 14, y: 7, w: 4, h: 12, r: 1.5, fill: hex('#f2f3f5') },
  { x: 22, y: 13, w: 4, h: 12, r: 1.5, fill: hex('#4ba3ff') },
  { x: 14, y: 21, w: 4, h: 4, r: 1.5, fill: hex('#2eb886') },
];

/** Signed distance from (px,py) to a rounded rectangle (negative inside). */
function sdRoundRect(px, py, s) {
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  const qx = Math.abs(px - cx) - (s.w / 2 - s.r);
  const qy = Math.abs(py - cy) - (s.h / 2 - s.r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - s.r;
}

function covers(px, py, s) {
  const d = sdRoundRect(px, py, s);
  return s.stroke ? Math.abs(d) <= s.sw / 2 : d <= 0;
}

function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 samples per pixel
  const scale = 32 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) * scale;
          const v = (y + (sy + 0.5) / ss) * scale;
          let col = null;
          for (const s of SHAPES) if (covers(u, v, s)) col = s.fill || s.stroke; // later shapes paint over
          if (col && sdRoundRect(u, v, SHAPES[0]) <= 0) {
            r += col[0];
            g += col[1];
            b += col[2];
            a += 1;
          }
        }
      }
      const i = (y * size + x) * 4;
      const n = ss * ss;
      if (a) {
        px[i] = Math.round(r / a);
        px[i + 1] = Math.round(g / a);
        px[i + 2] = Math.round(b / a);
      }
      px[i + 3] = Math.round((a / n) * 255);
    }
  }
  return px;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Classic 32-bit BMP (DIB) icon image: BGRA bottom-up plus an AND mask; used for the small sizes. */
function dib(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // XOR + AND masks
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4;
      const d = ((size - 1 - y) * size + x) * 4;
      xor[d] = rgba[s + 2];
      xor[d + 1] = rgba[s + 1];
      xor[d + 2] = rgba[s];
      xor[d + 3] = rgba[s + 3];
    }
  }
  const rowBytes = Math.ceil(size / 32) * 4;
  const and = Buffer.alloc(rowBytes * size); // all zero: alpha channel decides
  return Buffer.concat([header, xor, and]);
}

function ico(images) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // icon
  head.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, o + 4); // planes
    dir.writeUInt16LE(32, o + 6); // bit count
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([head, dir, ...images.map((im) => im.data)]);
}

const icoImages = [16, 24, 32, 48, 64, 128, 256].map((size) => {
  const rgba = render(size);
  return { size, data: size >= 256 ? png(size, rgba) : dib(size, rgba) };
});
fs.mkdirSync(path.join(ROOT, 'launcher'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'launcher', 'agent-hub.ico'), ico(icoImages));
for (const size of [192, 512]) fs.writeFileSync(path.join(ROOT, 'src', 'public', 'assets', `app-icon-${size}.png`), png(size, render(size)));
console.log('wrote launcher/agent-hub.ico (16-256 px) and src/public/assets/app-icon-{192,512}.png');
