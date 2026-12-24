import { timingSafeEqual } from 'node:crypto';


export { writeFileAtomic, writeFileAtomicWith } from './atomic-write.mjs';

export const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export const JSON_HEADERS = Object.freeze({ 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
export const json = (res, o) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); };
export function jsonFail(res, status, code, { tag, err, log = console.error } = {}) {
  if (tag) { try { log(`[termtether/${tag}] ${code}: ${String((err && err.message) || err).slice(0, 200)}`); } catch (e) { /* empty */ } }
  try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify({ ok: false, error: code })); } catch (e) { /* empty */ }
}

export function contentDisposition(type, name) {
  const n = String(name == null ? '' : name).replace(/[\u0000-\u001f\u007f]/g, '') || 'download';
  const ascii = n.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_');
  const star = encodeURIComponent(n).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${type === 'inline' ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${star}`;
}

import { BODY_MAX, BodyError, collectBody } from './body-reader.mjs';
export { BODY_MAX, BodyError, readBody } from './body-reader.mjs';

export function replyBodyError(res, e) {
  if (!(e instanceof BodyError)) throw e;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(e.status, { ...JSON_HEADERS, ...(e.status === 413 ? { connection: 'close' } : {}) });
  res.end(JSON.stringify({ ok: false, error: e.code }));
}

function jsonBody(req, res, max, got) {
  collectBody(req, max, false, (e, text) => {
    if (e && e.status === 413) { replyBodyError(res, e); got(undefined); return; }
    let m = null;
    if (!e) { try { m = JSON.parse(text || '{}'); } catch (e2) { m = null; } }
    got(m);
  });
}

export function readJson(req, res, max = BODY_MAX) {
  return new Promise((resolve) => jsonBody(req, res, max, resolve));
}

export function readJsonBody(req, res, cb, max = BODY_MAX) {
  const failed = (err) => {
    console.error('[termtether/proxy] body handler failed', String(req.method).slice(0, 16), JSON.stringify(String(req.url || '').split('?')[0].slice(0, 200)), err && err.stack || err);
    try { if (res.headersSent) res.destroy(); else { res.writeHead(500, { ...JSON_HEADERS }); res.end('{"ok":false,"error":"internal error"}'); } } catch (e2) { res.destroy(); }
  };
  return new Promise((ran) => jsonBody(req, res, max, (m) => {
    if (m === undefined) { ran(false); return; }
    ran(true);
    let r;
    try { r = cb(m); } catch (err) { failed(err); return; }
    if (r && typeof r.then === 'function') r.then(undefined, failed);
  }));
}

export function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin' || site === 'none';
  const o = req.headers['origin'];
  if (!o) return true;
  const h = req.headers['host'] || '';
  return o === 'https://' + h || o === 'http://' + h;
}

export function withAsync(h) {
  return (req, res) => Promise.resolve().then(() => h(req, res)).catch((e) => {
    console.error('[termtether/proxy] handler failed', req.method, (req.url || '').split('?')[0], e && e.stack || e);
    try { if (res.headersSent) res.destroy(); else { res.writeHead(500, { ...JSON_HEADERS }); res.end('{"ok":false,"error":"internal error"}'); } } catch (e2) {}
  });
}

export function guardRequest(h) {
  return function guardedRequest(req, res) {
    try { return h.call(this, req, res); } catch (e) {
      console.error('[termtether/proxy] request handler threw', String(req.method).slice(0, 16), JSON.stringify(String(req.url || '').split('?')[0].slice(0, 200)), e && e.stack || e);
      try { if (res.headersSent) res.destroy(); else { res.writeHead(500, { ...JSON_HEADERS }); res.end('{"ok":false,"error":"internal error"}'); } } catch (e2) { try { res.destroy(); } catch (e3) {} }
    }
  };
}
export function guardUpgrade(h) {
  return function guardedUpgrade(req, socket, head) {
    try { return h.call(this, req, socket, head); } catch (e) {
      console.error('[termtether/proxy] upgrade handler threw', JSON.stringify(String(req.url || '').split('?')[0].slice(0, 200)), e && e.stack || e);
      try { socket.destroy(); } catch (e2) {}
    }
  };
}
