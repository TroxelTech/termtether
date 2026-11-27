import { gzipSync, brotliCompressSync, brotliCompress, constants } from 'node:zlib';

export const MIN_BYTES = 1024;
export const ENCODINGS = Object.freeze(['br', 'gzip']);

export function compressible(type, length) {
  if (!(length > MIN_BYTES)) return false;
  const t = String(type || '').toLowerCase().split(';')[0].trim();
  return t.startsWith('text/') || t === 'application/javascript' || t === 'application/json'
    || t === 'application/manifest+json' || t.endsWith('+json') || t === 'image/svg+xml';
}

export function parseAcceptEncoding(header) {
  const out = new Map();
  for (const part of String(header || '').split(',')) {
    const [name, ...params] = part.trim().split(';');
    const coding = name.trim().toLowerCase();
    if (!coding) continue;
    let q = 1;
    for (const p of params) {
      const [k, v] = p.split('=');
      if (k && k.trim().toLowerCase() === 'q') { const n = parseFloat(v); q = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0; }
    }
    out.set(coding, q);
  }
  return out;
}

export function pickEncoding(acceptHeader, available) {
  const have = new Set(available || []);
  const q = parseAcceptEncoding(acceptHeader);
  const star = q.has('*') ? q.get('*') : 0;
  let best = 'identity', bestQ = 0;
  for (const enc of ENCODINGS) {
    if (!have.has(enc)) continue;
    const v = q.has(enc) ? q.get(enc) : star;
    if (v > bestQ) { best = enc; bestQ = v; }
  }
  return best;
}

const brParams = (len) => ({ params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: len } });

export function precompress(body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  return { gzip: gzipSync(buf, { level: 9 }), br: brotliCompressSync(buf, brParams(buf.length)) };
}

export function variantsFor(body, type) {
  const v = { identity: body, compressible: false, ready: Promise.resolve() };
  if (!Buffer.isBuffer(body) || !compressible(type, body.length)) return v;
  v.compressible = true;
  v.gzip = gzipSync(body, { level: 9 });
  v.ready = new Promise((resolve) => {
    brotliCompress(body, brParams(body.length), (e, br) => { if (!e) v.br = br; resolve(); });
  });
  return v;
}

export function negotiate(acceptHeader, variants) {
  const available = ENCODINGS.filter((e) => Buffer.isBuffer(variants[e]));
  const encoding = pickEncoding(acceptHeader, available);
  const body = encoding === 'identity' ? variants.identity : variants[encoding];
  const headers = { 'content-length': String(body.length) };
  if (variants.compressible) headers.vary = 'accept-encoding';
  if (encoding !== 'identity') headers['content-encoding'] = encoding;
  return { encoding, body, headers };
}

export function precompressAssets(assets) {
  const waits = [];
  for (const a of Object.values(assets)) {
    if (!a || !Buffer.isBuffer(a.body) || a.enc) continue;
    a.enc = variantsFor(a.body, a.type);
    waits.push(a.enc.ready);
  }
  return Promise.all(waits);
}
