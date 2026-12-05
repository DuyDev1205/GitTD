#!/usr/bin/env node
/**
 * Pure-JS Git TD icon generator.
 * Generates anti-aliased PNGs (32x32, 128x128, 128x128@2x, 512x512),
 * Windows multi-size icon.ico, and macOS icon.icns with zero external dependencies.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const outDir = path.join(rootDir, "src-tauri", "icons");
fs.mkdirSync(outDir, { recursive: true });

// CRC32 lookup table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function mixColor(dst, src, alpha) {
  const a = clamp01(alpha);
  return [
    dst[0] * (1 - a) + src[0] * a,
    dst[1] * (1 - a) + src[1] * a,
    dst[2] * (1 - a) + src[2] * a,
    clamp01(dst[3] + a * (1 - dst[3])),
  ];
}

// Signed distance to rounded box centered at (0,0) with half-extents (bx, by) and corner radius r
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

// Distance from point P to segment AB
function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? clamp01((wx * vx + wy * vy) / len2) : 0;
  const cx = ax + vx * t;
  const cy = ay + vy * t;
  return { dist: Math.hypot(px - cx, py - cy), t };
}

// Sample cubic Bezier curve into polyline segments for clean SDF
function sampleBezier(p0, p1, p2, p3, steps = 20) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
    pts.push([x, y]);
  }
  return pts;
}

const branchCurve = sampleBezier([-0.14, 0.24], [-0.14, -0.02], [0.16, 0.08], [0.16, -0.18], 24);
const mergeCurve = sampleBezier([0.16, -0.18], [0.16, -0.34], [-0.14, -0.22], [-0.14, -0.36], 20);

function distToPolyline(px, py, pts) {
  let best = Infinity;
  let bestT = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = distToSegment(px, py, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (seg.dist < best) {
      best = seg.dist;
      bestT = (i + seg.t) / (pts.length - 1);
    }
  }
  return { dist: best, t: bestT };
}

/**
 * Render Git TD icon at NxN RGBA.
 * Coordinates normalized to [-0.5, 0.5].
 */
function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.35 / size;

  const emerald = [16, 185, 129]; // #10b981
  const cyan = [6, 182, 212];     // #06b6d4
  const violet = [139, 92, 246];  // #8b5cf6
  const white = [248, 250, 252];

  for (let py = 0; py < size; py++) {
    const y = (py + 0.5) / size - 0.5;
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / size - 0.5;

      // Squircle container
      const boxDist = sdRoundedBox(x, y, 0.44, 0.44, 0.13);
      const mask = 1 - smoothstep(-aa, aa, boxDist);
      if (mask <= 0.001) {
        const idx = (py * size + px) * 4;
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }

      // Background dark gradient (#14171f -> #1d2433) with subtle top-left glow
      const grad = clamp01((x + y + 0.8) / 1.6);
      let col = [
        mix(20, 31, grad),
        mix(23, 38, grad),
        mix(31, 52, grad),
        1,
      ];

      // Subtle emerald/cyan ambient glow
      const glowA = Math.exp(-((x + 0.14) ** 2 + (y - 0.05) ** 2) * 14);
      const glowB = Math.exp(-((x - 0.16) ** 2 + (y + 0.14) ** 2) * 14);
      col = mixColor(col, emerald, glowA * 0.18);
      col = mixColor(col, cyan, glowB * 0.16);

      // Inner border highlight
      const borderBand = 1 - smoothstep(0, aa * 1.5, Math.abs(boxDist + 0.012) - 0.008);
      col = mixColor(col, [58, 72, 102], borderBand * 0.75);

      // Main trunk rail (vertical emerald -> cyan) at x = -0.14
      const trunk = distToSegment(x, y, -0.14, 0.34, -0.14, -0.34);
      const trunkAlpha = 1 - smoothstep(0.036 - aa, 0.036 + aa, trunk.dist);
      const trunkColor = [
        mix(emerald[0], cyan[0], trunk.t),
        mix(emerald[1], cyan[1], trunk.t),
        mix(emerald[2], cyan[2], trunk.t),
      ];
      col = mixColor(col, trunkColor, trunkAlpha);

      // Branch rail (cyan -> violet)
      const branch = distToPolyline(x, y, branchCurve);
      const branchAlpha = 1 - smoothstep(0.032 - aa, 0.032 + aa, branch.dist);
      const branchColor = [
        mix(cyan[0], violet[0], branch.t),
        mix(cyan[1], violet[1], branch.t),
        mix(cyan[2], violet[2], branch.t),
      ];
      col = mixColor(col, branchColor, branchAlpha);

      // Merge rail back to trunk (violet -> cyan)
      const merge = distToPolyline(x, y, mergeCurve);
      const mergeAlpha = 1 - smoothstep(0.028 - aa, 0.028 + aa, merge.dist);
      const mergeColor = [
        mix(violet[0], cyan[0], merge.t),
        mix(violet[1], cyan[1], merge.t),
        mix(violet[2], cyan[2], merge.t),
      ];
      col = mixColor(col, mergeColor, mergeAlpha * 0.9);

      // Shield / TD diamond accent in bottom-right corner
      const sx = x - 0.19;
      const sy = y - 0.21;
      const shieldDist = sdRoundedBox(sx, sy, 0.10, 0.10, 0.035);
      const shieldFill = 1 - smoothstep(-aa, aa, shieldDist);
      col = mixColor(col, [22, 28, 40], shieldFill);
      const shieldStroke = 1 - smoothstep(0, aa * 1.4, Math.abs(shieldDist) - 0.012);
      col = mixColor(col, emerald, shieldStroke);

      // Small checkmark / TD bars inside badge
      const checkA = distToSegment(sx, sy, -0.045, 0.0, -0.01, 0.035);
      const checkB = distToSegment(sx, sy, -0.01, 0.035, 0.05, -0.035);
      const checkAlpha = 1 - smoothstep(0.012 - aa, 0.012 + aa, Math.min(checkA.dist, checkB.dist));
      col = mixColor(col, emerald, checkAlpha);

      // Commit nodes (outer ring + bright center)
      const nodes = [
        { nx: -0.14, ny: 0.24, r: 0.068, ring: emerald },
        { nx: -0.14, ny: -0.02, r: 0.062, ring: cyan },
        { nx: -0.14, ny: -0.30, r: 0.072, ring: cyan },
        { nx: 0.16, ny: -0.17, r: 0.068, ring: violet },
      ];
      for (const n of nodes) {
        const d = Math.hypot(x - n.nx, y - n.ny);
        const outer = 1 - smoothstep(n.r - aa, n.r + aa, d);
        const core = 1 - smoothstep(n.r * 0.45 - aa, n.r * 0.45 + aa, d);
        col = mixColor(col, n.ring, outer);
        col = mixColor(col, white, core);
      }

      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(clamp01(col[0] / 255) * 255);
      rgba[idx + 1] = Math.round(clamp01(col[1] / 255) * 255);
      rgba[idx + 2] = Math.round(clamp01(col[2] / 255) * 255);
      rgba[idx + 3] = Math.round(mask * 255);
    }
  }
  return encodePng(size, size, rgba);
}

function encodeIco(entries) {
  // entries: [{ size, png }]
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(entries.length, 4);

  let offset = 6 + entries.length * 16;
  const dirEntries = [];
  for (const e of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = e.size >= 256 ? 0 : e.size;
    dir[1] = e.size >= 256 ? 0 : e.size;
    dir[2] = 0; // palette
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // color planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(e.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    offset += e.png.length;
    dirEntries.push(dir);
  }
  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

function encodeIcns(entries) {
  // entries: [{ type, png }]
  const chunks = [];
  let total = 8;
  for (const e of entries) {
    const chunkLen = 8 + e.png.length;
    const hdr = Buffer.alloc(8);
    hdr.write(e.type, 0, 4, "ascii");
    hdr.writeUInt32BE(chunkLen, 4);
    chunks.push(hdr, e.png);
    total += chunkLen;
  }
  const fileHdr = Buffer.alloc(8);
  fileHdr.write("icns", 0, 4, "ascii");
  fileHdr.writeUInt32BE(total, 4);
  return Buffer.concat([fileHdr, ...chunks]);
}

const png32 = renderIcon(32);
const png48 = renderIcon(48);
const png128 = renderIcon(128);
const png256 = renderIcon(256);
const png512 = renderIcon(512);
const png1024 = renderIcon(1024);

fs.writeFileSync(path.join(outDir, "32x32.png"), png32);
fs.writeFileSync(path.join(outDir, "128x128.png"), png128);
fs.writeFileSync(path.join(outDir, "128x128@2x.png"), png256);
fs.writeFileSync(path.join(outDir, "icon.png"), png512);

const ico = encodeIco([
  { size: 32, png: png32 },
  { size: 48, png: png48 },
  { size: 128, png: png128 },
  { size: 256, png: png256 },
]);
fs.writeFileSync(path.join(outDir, "icon.ico"), ico);

const icns = encodeIcns([
  { type: "ic07", png: png128 },
  { type: "ic08", png: png256 },
  { type: "ic09", png: png512 },
  { type: "ic10", png: png1024 },
  { type: "ic13", png: png512 },
  { type: "ic14", png: png1024 },
]);
fs.writeFileSync(path.join(outDir, "icon.icns"), icns);

console.log(`Generated Git TD icons in ${outDir}:`);
for (const name of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.ico", "icon.icns"]) {
  const bytes = fs.statSync(path.join(outDir, name)).size;
  console.log(`  - ${name} (${bytes} bytes)`);
}
