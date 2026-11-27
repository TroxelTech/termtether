import { statSync as fsStat, readFileSync as fsRead, createReadStream as fsStream } from 'node:fs';
import { createHash } from 'node:crypto';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';

export const FONT_PREFIX = '/__termtether/fonts/';
export const NERD_FONT = 'JetBrainsMonoNerdFont-Regular.woff2';
export const FONT_DIR = fileURLToPath(new URL('./fonts/', import.meta.url));
export const IMMUTABLE = 'public, max-age=31536000, immutable';
export const NERD_FONT_PRELOAD = `<link rel="preload" href="${FONT_PREFIX}${NERD_FONT}" as="font" type="font/woff2" crossorigin>`;
const FONT_TYPES = { '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf' };
const HASHED = /^(.+)\.([0-9a-f]{12})(\.(?:woff2|woff|ttf|otf))$/;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function hashedName(name, hex) {
  const ext = nodePath.extname(name);
  return name.slice(0, name.length - ext.length) + '.' + hex.slice(0, 12) + ext;
}

export function splitHashed(name) {
  const m = HASHED.exec(name);
  return m ? { name: m[1] + m[3], h12: m[2] } : null;
}

export function etagMatches(header, etag) {
  if (!header) return false;
  return String(header).split(',').some((t) => { t = t.trim(); return t === '*' || t.replace(/^W\//, '') === etag; });
}

export function nerdFontHref({ dir = FONT_DIR, readFileSync = fsRead } = {}) {
  try { return FONT_PREFIX + hashedName(NERD_FONT, sha256(readFileSync(nodePath.join(dir, NERD_FONT)))); } catch { return FONT_PREFIX + NERD_FONT; }
}

export function withHashedFontPreload(inject, href = nerdFontHref()) {
  return inject.replace(NERD_FONT_PRELOAD, `<link rel="preload" href="${href}" data-tt-font as="font" type="font/woff2" crossorigin>`);
}

export function createFontRoute({ dir = FONT_DIR, statSync = fsStat, readFileSync = fsRead, createReadStream = fsStream } = {}) {
  const hashes = new Map();
  const digest = (full, st) => {
    const key = `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`;
    const hit = hashes.get(full);
    if (hit && hit.key === key) return hit.hex;
    const hex = sha256(readFileSync(full));
    hashes.set(full, { key, hex });
    return hex;
  };
  const fileAt = (name) => {
    const full = nodePath.join(dir, name);
    const st = statSync(full);
    if (!st.isFile()) throw new Error('not a file');
    return { full, st };
  };
  function serveNerdFont(req, res, path) {
    if (!path.startsWith(FONT_PREFIX)) return false;
    let name;
    try { name = decodeURIComponent(path.slice(FONT_PREFIX.length)); } catch { res.writeHead(400); res.end(); return true; }
    if (name.includes('..')) { res.writeHead(400); res.end(); return true; }
    let f = null, want = null, hex;
    try {
      const h = splitHashed(name);
      if (h) { try { f = fileAt(h.name); name = h.name; want = h.h12; } catch { /* empty */ } }
      if (!f) f = fileAt(name);
      hex = digest(f.full, f.st);
    } catch {
      res.writeHead(404); res.end(); return true;
    }
    const type = FONT_TYPES[nodePath.extname(name).toLowerCase()];
    if (type && want !== hex.slice(0, 12)) {
      res.writeHead(302, { location: FONT_PREFIX + encodeURIComponent(hashedName(name, hex)), 'cache-control': 'no-cache' });
      res.end(); return true;
    }
    const etag = `"${hex}"`;
    const head = { etag, 'cache-control': type ? IMMUTABLE : 'public, max-age=86400' };
    if (etagMatches(req.headers && req.headers['if-none-match'], etag)) { res.writeHead(304, head); res.end(); return true; }
    res.writeHead(200, { 'content-type': type || 'application/octet-stream', ...head });
    if (req.method === 'HEAD') { res.end(); return true; }
    createReadStream(f.full).on('error', () => { try { res.destroy(); } catch {} }).pipe(res);
    return true;
  }
  serveNerdFont.nerdFontHref = () => {
    try { const f = fileAt(NERD_FONT); return FONT_PREFIX + hashedName(NERD_FONT, digest(f.full, f.st)); } catch { return FONT_PREFIX + NERD_FONT; }
  };
  return serveNerdFont;
}

export function fontPreloadCache({ inject, href, makeCache }) {
  let at = null, cache = null;
  return {
    lookup(raw) {
      const h = href();
      if (cache === null || h !== at) { at = h; cache = makeCache(withHashedFontPreload(inject, h)); }
      return cache.lookup(raw);
    },
    get asset() { return cache ? cache.asset : null; },
  };
}
