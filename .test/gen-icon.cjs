/* UX 1.0 — generate ui/icon.png (256×256) without any dependency:
 * rounded violet square + white terminal chevron+underscore, hand-drawn
 * in a raw RGBA buffer, encoded as PNG via node:zlib. Run once:
 *   node .test/gen-icon.cjs */
"use strict";
const zlib = require("node:zlib");
const fs = require("node:fs");
const path = require("node:path");

const W = 256, H = 256, R = 56;
const buf = Buffer.alloc(W * H * 4);

const inRounded = (x, y) => {
  const cx = Math.min(Math.max(x, R), W - R), cy = Math.min(Math.max(y, R), H - R);
  return (x - cx) ** 2 + (y - cy) ** 2 <= R * R;
};
const distToSeg = (px, py, x1, y1, x2, y2) => {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
};

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    let r = 0, g = 0, b = 0, a = 0;
    if (inRounded(x, y)) {
      a = 255;
      // vertical blend: deep navy → violet-navy (flat, pro)
      const t = y / H;
      r = Math.round(16 + t * 22); g = Math.round(18 + t * 18); b = Math.round(34 + t * 46);
      // accent ring (2px inset)
      const cx = Math.min(Math.max(x, R), W - R), cy = Math.min(Math.max(y, R), H - R);
      const dEdge = R - Math.hypot(x - cx, y - cy); // >0 inside
      if (dEdge > 0 && dEdge < 3.2) { r = 139; g = 124; b = 255; }
      // terminal chevron ">": two thick segments (86,88)→(118,128)→(86,168)
      const d1 = distToSeg(x, y, 86, 88, 118, 128);
      const d2 = distToSeg(x, y, 118, 128, 86, 168);
      if (Math.min(d1, d2) < 7.5) { r = 240; g = 242; b = 248; }
      // underscore: (132,168)→(178,168)
      if (distToSeg(x, y, 132, 170, 178, 170) < 6.5) { r = 139; g = 124; b = 255; }
    }
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
  }
}

// minimal PNG encoder (RGBA, filter 0)
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const byte of b) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
const raw = Buffer.alloc(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  raw[y * (1 + W * 4)] = 0; // filter none
  buf.copy(raw, y * (1 + W * 4) + 1, y * W * 4, (y + 1) * W * 4);
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
const out = path.join(__dirname, "..", "ui", "icon.png");
fs.writeFileSync(out, png);
console.log("icon written:", out, png.length, "bytes");
