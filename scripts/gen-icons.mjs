#!/usr/bin/env node
// 生成 PWA 图标（纯 Node，无依赖）：紫→粉渐变底 + 音符
// 用法：node scripts/gen-icons.mjs
import zlib from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(OUT, { recursive: true });

/* ---------- 极简 PNG 编码 ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------- 图形 ---------- */
const lerp = (a, b, t) => a + (b - a) * t;
function mix(c1, c2, t) { return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]; }
const C1 = [139, 92, 246], C2 = [236, 72, 153];

// 音符 = 椭圆符头 + 竖干 + 旗
function noteAlpha(x, y) {
  const head = Math.pow((x - 0.40) / 0.165, 2) + Math.pow((y - 0.69) / 0.125, 2) <= 1;
  const stem = x >= 0.525 && x <= 0.585 && y >= 0.20 && y <= 0.69;
  // 旗：从干顶向右下的斜带
  const fx = (x - 0.585) / 0.20, fy = (y - 0.20) / 0.16;
  const flag = x >= 0.585 && fx >= 0 && fx <= 1 && fy >= fx * 0.35 && fy <= fx * 0.35 + 0.28;
  return head || stem || flag;
}

function render(size, { maskable }) {
  const SS = 4; // 4x4 超采样抗锯齿
  const rgba = Buffer.alloc(size * size * 4);
  const radius = maskable ? 0 : 0.22 * size; // maskable 铺满，普通图标圆角
  // 音符在安全区内的缩放：maskable 留 20% 边距
  const inner = maskable ? 0.62 : 0.74;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
          // 圆角遮罩
          let alpha = 1;
          if (radius > 0) {
            const cx = Math.min(Math.max(px, radius), size - radius);
            const cy = Math.min(Math.max(py, radius), size - radius);
            const d = Math.hypot(px - cx, py - cy);
            alpha = Math.max(0, Math.min(1, radius - d + 0.5));
          }
          if (alpha <= 0) continue;
          // 背景渐变（对角线）
          const t = Math.max(0, Math.min(1, (px / size * 0.55 + py / size * 0.55)));
          let c = mix(C1, C2, t);
          // 音符
          const nx = (px / size - 0.5) / inner + 0.5;
          const ny = (py / size - 0.5) / inner + 0.5;
          if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1 && noteAlpha(nx, ny)) c = [255, 255, 255];
          r += c[0] * alpha; g += c[1] * alpha; b += c[2] * alpha; a += alpha;
        }
      }
      const n = SS * SS;
      const i = (y * size + x) * 4;
      rgba[i] = Math.round(r / n); rgba[i + 1] = Math.round(g / n); rgba[i + 2] = Math.round(b / n);
      rgba[i + 3] = Math.round(a / n * 255);
    }
  }
  return encodePng(size, size, rgba);
}

const files = [
  ['icon-192.png', 192, { maskable: false }],
  ['icon-512.png', 512, { maskable: false }],
  ['apple-touch-icon.png', 180, { maskable: false }],
  ['icon-maskable-512.png', 512, { maskable: true }]
];
for (const [name, size, opt] of files) {
  const buf = render(size, opt);
  writeFileSync(join(OUT, name), buf);
  console.log('✅', join('icons', name), buf.length + 'B');
}
