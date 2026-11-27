import { gzipSync, brotliCompress, constants } from 'node:zlib';
import { createHash } from 'node:crypto';
import { negotiate, variantsFor } from './encoding.mjs';

export const TTYD_CLIENT_PREFIX = '/__termtether/ttyd-client.';
export const TTYD_CLIENT_TYPE = 'application/javascript; charset=utf-8';
export const IMMUTABLE = 'public, max-age=31536000, immutable';

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi;

export function splitTtydClient(html) {
  const s = [...String(html).matchAll(INLINE_SCRIPT)];
  if (s.length !== 1) return null;
  const js = s[0][1];
  const path = TTYD_CLIENT_PREFIX + createHash('sha256').update(js).digest('hex').slice(0, 12) + '.js';
  const page = html.slice(0, s[0].index) + `<script src="${path}"></script>` + html.slice(s[0].index + s[0][0].length);
  return { page, path, js };
}

export function ttydPageTransform(inject, warn) {
  const head = (html) => html.replace(/<head[^>]*>/i, (m) => m + inject);
  return (raw) => {
    const html = raw.toString('utf8');
    const split = splitTtydClient(html);
    if (!split) {
      if (warn) warn('ttyd page is not exactly one inline script; serving its client inline');
      return Buffer.from(head(html), 'utf8');
    }
    return { page: Buffer.from(head(split.page), 'utf8'), asset: { path: split.path, body: Buffer.from(split.js, 'utf8') } };
  };
}

export class InjectCache {
  constructor(transform) {
    this.transform = transform;
    this.raw = null;
    this.variants = null;
    this.asset = null;
    this.transforms = 0;
  }

  lookup(raw) {
    if (this.raw && this.raw.length === raw.length && this.raw.equals(raw)) return this.variants;
    const out = this.transform(raw);
    const body = Buffer.isBuffer(out) ? out : out.page;
    const v = { identity: body, compressible: true, gzip: gzipSync(body, { level: 9 }) };
    v.ready = new Promise((resolve) => {
      brotliCompress(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }, (e, br) => {
        if (!e && this.variants === v) v.br = br;
        resolve();
      });
    });
    const a = !Buffer.isBuffer(out) && out.asset;
    this.asset = a ? { path: a.path, enc: variantsFor(a.body, TTYD_CLIENT_TYPE) } : null;
    this.raw = raw; this.variants = v; this.transforms++;
    return v;
  }
}

export function serveInjected(ur, req, res, cache, extraHeaders) {
  const chunks = [];
  ur.on('data', (c) => chunks.push(c));
  ur.on('end', () => {
    const variants = cache.lookup(Buffer.concat(chunks));
    const n = negotiate(req.headers['accept-encoding'], variants);
    const h = { ...ur.headers };
    delete h['content-length']; delete h['content-encoding'];
    h['cache-control'] = 'no-store';
    Object.assign(h, extraHeaders || {}, n.headers);
    res.writeHead(ur.statusCode || 200, h);
    res.end(n.body);
  });
}

export async function serveTtydClient(req, res, cache, path, extraHeaders, refill) {
  if (!(cache.asset && cache.asset.path === path) && refill) { try { await refill(); } catch (e) {} }
  const a = cache.asset;
  if (!a || a.path !== path) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...(extraHeaders || {}) });
    return res.end('unknown ttyd client build');
  }
  const n = negotiate(req.headers['accept-encoding'], a.enc);
  res.writeHead(200, { 'content-type': TTYD_CLIENT_TYPE, ...(extraHeaders || {}), 'cache-control': IMMUTABLE, ...n.headers });
  res.end(n.body);
}
