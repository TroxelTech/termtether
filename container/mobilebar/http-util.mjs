import { timingSafeEqual } from 'node:crypto';


import * as nodeFs from 'node:fs';
import { dirname } from 'node:path';

export function writeFileAtomic(path, data, opts) { return writeFileAtomicWith(nodeFs, path, data, opts); }

const DIR_FSYNC_UNSUPPORTED = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'EISDIR', 'EPERM', 'EBADF']);

export function writeFileAtomicWith(fs, path, data, opts) {
  const mode = opts && opts.mode;
  const tmp = `${path}.tmp.${process.pid}.${Date.now().toString(36)}`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', mode != null ? mode : 0o666);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    if (opts && typeof opts.precondition === 'function' && !opts.precondition()) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* empty */ }
      return false;
    }
    fs.renameSync(tmp, path);
  } catch (e) {
    if (fd != null) { try { fs.closeSync(fd); } catch (e2) { /* empty */ } }
    try { fs.unlinkSync(tmp); } catch (e2) { /* empty */ }
    throw e;
  }
  fsyncDir(fs, dirname(path));
  return true;
}

function fsyncDir(fs, dir) {
  let dfd = null;
  try {
    dfd = fs.openSync(dir, 'r');
    fs.fsyncSync(dfd);
  } catch (e) {
    if (!DIR_FSYNC_UNSUPPORTED.has(e && e.code)) throw e;
  } finally {
    if (dfd != null) { try { fs.closeSync(dfd); } catch (e2) { /* empty */ } }
  }
}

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

export function readJsonBody(req, cb, max = 65536) {
  let b = ''; req.setEncoding('utf8'); req.on('data', (c) => { b += c; if (b.length > max) req.destroy(); });
  req.on('error', () => cb(null)); req.on('end', () => { try { cb(JSON.parse(b || '{}')); } catch (e) { cb(null); } });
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
