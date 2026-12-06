const md5Cache = new Map<string, string>();
const identiconCache = new Map<string, string>();
const failedRemoteUrls = new Set<string>();

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0,
);

function toHexLE(n: number): string {
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Pure-TypeScript RFC 1321 MD5 hash (UTF-8 input -> 32-char lowercase hex), cached by input.
 */
export function md5(input: string): string {
  const cached = md5Cache.get(input);
  if (cached) return cached;

  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = (((bytes.length + 8) >> 6) + 1) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < paddedLen; offset += 64) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }

      const m = view.getUint32(offset + g * 4, true);
      const sum = (a + f + MD5_K[i] + m) >>> 0;
      const s = MD5_S[i];
      const rot = ((sum << s) | (sum >>> (32 - s))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rot) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const digest = `${toHexLE(a0)}${toHexLE(b0)}${toHexLE(c0)}${toHexLE(d0)}`;
  if (md5Cache.size > 4096) md5Cache.clear();
  md5Cache.set(input, digest);
  return digest;
}

/**
 * Generates a crisp deterministic 5x5 symmetric geometric mosaic SVG data URI (0ms offline).
 */
export function buildIdenticonDataUri(seed: string): string {
  const normalized = seed.trim().toLowerCase() || 'gittd';
  const cached = identiconCache.get(normalized);
  if (cached) return cached;

  const hash = md5(normalized);
  const hue = Math.round((parseInt(hash.slice(0, 3), 16) / 0xfff) * 360);
  const sat = 58 + (parseInt(hash.slice(3, 5), 16) % 24);
  const light = 46 + (parseInt(hash.slice(5, 7), 16) % 14);
  const fill = `hsl(${hue},${sat}%,${light}%)`;

  const rects: string[] = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 3; col++) {
      const idx = row * 3 + col;
      const nibble = parseInt(hash[7 + idx] ?? '0', 16);
      if ((nibble & 1) === 0) {
        const xLeft = 1 + col;
        const xRight = 1 + (4 - col);
        const y = 1 + row;
        rects.push(`<rect x="${xLeft}" y="${y}" width="1" height="1"/>`);
        if (xRight !== xLeft) {
          rects.push(`<rect x="${xRight}" y="${y}" width="1" height="1"/>`);
        }
      }
    }
  }

  // Ensure identicon always has visible tiles
  if (rects.length === 0) {
    rects.push('<rect x="2" y="2" width="3" height="3"/>');
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 7 7" shape-rendering="crispEdges"><rect width="7" height="7" fill="#f3f6f4"/><g fill="${fill}">${rects.join('')}</g></svg>`;
  const uri = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  if (identiconCache.size > 4096) identiconCache.clear();
  identiconCache.set(normalized, uri);
  return uri;
}

export interface AuthorAvatarInfo {
  remoteUrl: string | null;
  fallbackDataUri: string;
  alt: string;
}

const GITHUB_NOREPLY_RE = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i;

export function getAuthorAvatarInfo(email: string | undefined, name: string): AuthorAvatarInfo {
  const cleanEmail = (email ?? '').trim();
  const cleanName = name.trim() || cleanEmail || 'Author';
  const seed = cleanEmail.toLowerCase() || cleanName.toLowerCase();
  const fallbackDataUri = buildIdenticonDataUri(seed);

  let remoteUrl: string | null = null;
  if (cleanEmail.includes('@')) {
    const ghMatch = cleanEmail.match(GITHUB_NOREPLY_RE);
    if (ghMatch?.[1]) {
      remoteUrl = `https://avatars.githubusercontent.com/${encodeURIComponent(ghMatch[1])}?s=64`;
    } else {
      remoteUrl = `https://www.gravatar.com/avatar/${md5(cleanEmail.toLowerCase())}?s=64&d=identicon`;
    }
  }

  return {
    remoteUrl,
    fallbackDataUri,
    alt: cleanName,
  };
}

export function hasAvatarLoadFailed(url: string): boolean {
  return failedRemoteUrls.has(url);
}

export function markAvatarLoadFailed(url: string): void {
  failedRemoteUrls.add(url);
}
