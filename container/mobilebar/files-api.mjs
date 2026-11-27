import { readdirSync, statSync, lstatSync, fstatSync, mkdirSync, existsSync, realpathSync, createReadStream, createWriteStream, unlinkSync, closeSync, constants as FS } from 'node:fs';
import nodePath from 'node:path';
import { spawn } from 'node:child_process';
import { HOME } from './config.mjs';
import { json, contentDisposition, JSON_HEADERS } from './http-util.mjs';
import { SEC_HEADERS } from './bundle.mjs';
import { logStr } from './log-safe.mjs';
import { viewKind, resolvedTarget } from './path-view.mjs';
import { fsJailRoot, fsJailStartupLine, jailPath, openJailed, archiveCommand, within } from './fs-jail.mjs';
import { openForRead } from './jailed-read.mjs';
import { createZipStream } from './zip-stream.mjs';
import { registerRoutes } from './route-registry.mjs';
import { ROLE_READ_ONLY, READ_ONLY_FILES } from './share-role-gate.mjs';

const SHARE_DIR = process.env.SHARE_DIR || `${HOME}/shared`;
const MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.json': 'application/json',
  '.csv': 'text/csv', '.html': 'text/html; charset=utf-8', '.mp4': 'video/mp4', '.zip': 'application/zip',
};
const EXECUTABLE = new Set(['.svg', '.html', '.htm', '.xhtml', '.xml', '.js', '.mjs']);
const downloadType = (ext) => (EXECUTABLE.has(ext) ? 'application/octet-stream' : (MIME[ext] || 'application/octet-stream'));
const INLINE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.txt', '.log', '.md', '.json', '.csv', '.mp4']);

const fileSecHeaders = () => ({ ...SEC_HEADERS, 'content-security-policy': "sandbox; frame-ancestors 'none'" });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtSize = (n) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

export function pipeExact(stream, res, size) {
  let sent = 0;
  stream.on('data', (c) => { sent += c.length; });
  stream.on('error', () => { try { res.destroy(); } catch {} });
  stream.on('end', () => { try { if (sent < size) res.destroy(); else res.end(); } catch {} });
  res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
  return stream.pipe(res, { end: false });
}

export function filesRefusedReadOnly(req, res) {
  if (!(req && req._ttRole === ROLE_READ_ONLY) || READ_ONLY_FILES) return false;
  res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...fileSecHeaders() });
  res.end('view-only access: files are not shared');
  return true;
}

export function serveFiles(req, res, path) {
  if (path === '/files' || path === '/files/') {
    let entries = [];
    try {
      entries = readdirSync(SHARE_DIR).map((n) => {
        const j = jailPath(FS_JAIL, nodePath.join(SHARE_DIR, n));
        if (!j.ok) return null;
        try { const st = statSync(j.path); return st.isFile() ? { n, size: st.size } : null; } catch { return null; }
      }).filter(Boolean);
    } catch {}
    const rows = entries.sort((a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : 0)).map(({ n, size }) =>
      `<li><a href="/files/${encodeURIComponent(n)}">${esc(n)}</a> <span>${fmtSize(size)}</span></li>`).join('');
    const html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>termtether files</title><style>body{background:#14161c;color:#e6e6e6;font:16px/1.6 system-ui,sans-serif;margin:0;padding:20px}
h1{font-size:20px}ul{list-style:none;padding:0}li{padding:12px;border-bottom:1px solid #262a33;display:flex;justify-content:space-between;gap:12px}
a{color:#9ecbff;text-decoration:none;word-break:break-all}span{color:#6b7384;white-space:nowrap}p{color:#6b7384}</style>
<h1>📁 Shared files</h1>${entries.length ? `<ul>${rows}</ul>` : '<p>Nothing shared yet. In the terminal: <code>dl &lt;file&gt;</code></p>'}`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...fileSecHeaders() });
    return res.end(html);
  }
  let name;
  try { name = decodeURIComponent(path.slice('/files/'.length)); } catch { res.writeHead(400); return res.end('bad path'); }
  const base = nodePath.resolve(SHARE_DIR);
  const full = nodePath.resolve(nodePath.join(SHARE_DIR, name));
  if (full !== base && !full.startsWith(base + nodePath.sep)) { res.writeHead(403); return res.end('forbidden'); }
  const o = openForRead(FS_JAIL, full);
  if (!o.ok) { if (o.status === 403) return jailRefuse(res, o); res.writeHead(o.status); return res.end(o.reason); }
  const st = o.st, cap = xferCap(req);
  if (st.size > cap) { closeSync(o.fd); res.writeHead(413, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('file too large — max ' + capMsg(cap)); }
  const ext = nodePath.extname(full).toLowerCase();
  const disp = (!/[?&](dl|download)\b/.test(req.url) && INLINE.has(ext)) ? 'inline' : 'attachment';
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': st.size,
    'content-disposition': contentDisposition(disp, nodePath.basename(full)),
    'cache-control': 'no-store',
    ...fileSecHeaders(),
  });
  if (st.size === 0) { closeSync(o.fd); return res.end(); }
  pipeExact(createReadStream(full, { fd: o.fd, start: 0, end: st.size - 1 }), res, st.size);
}

const UPLOAD_DIR = process.env.UPLOAD_DIR || `${HOME}/uploads`;
const FS_JAIL = fsJailRoot(process.env, HOME);
console.log(fsJailStartupLine(process.env, FS_JAIL));
const JAIL_REFUSED = { status: 403, reason: 'outside TT_FS_JAIL: file access is limited to $HOME on this box' };
function jailRefuse(res, v) {
  res.writeHead(v.status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...fileSecHeaders() });
  res.end(v.reason);
}
const TURN_XFER_CAP = 50 * 1024 * 1024;
const DIRECT_XFER_CAP = Number(process.env.TT_MAX_UPLOAD) || Infinity;
const xferCap = (req) => (req._ttTransport === 'direct' ? DIRECT_XFER_CAP : TURN_XFER_CAP);
const capMsg = (cap) => (cap === Infinity ? 'unexpected' : Math.round(cap / 1e6) + ' MB over the TURN relay (a direct connection has no limit)');
let uploadSeq = 0;
function readOnlyRoute(req, res) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...fileSecHeaders() });
  res.end('method not allowed');
  return false;
}
export function lsEntry(name, s, target) {
  const file = s.isFile();
  const e = { name, dir: s.isDirectory(), size: file ? s.size : 0 };
  if (typeof s.mtimeMs === 'number') e.mtime = Math.round(s.mtimeMs);
  if (file && target !== null) {
    const k = viewKind(target === undefined ? name : target);
    if (k.kind === 'image' || k.kind === 'media' || k.kind === 'pdf' || k.kind === 'markdown' || k.kind === 'text') {
      e.view = k.kind;
      if (k.kind === 'image' || k.kind === 'media') e.mime = k.mime;
    }
  }
  return e;
}
export function serveLs(req, res) {
  if (!readOnlyRoute(req, res)) return;
  const j = (o) => json(res, o);
  let p = new URL(req.url, 'http://x').searchParams.get('path') || '';
  if (!p) { try { mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 }); } catch (e) {} p = UPLOAD_DIR; }
  else if (p === '~' || p.startsWith('~/')) p = HOME + p.slice(1);
  const v = jailPath(FS_JAIL, p);
  if (v.status === 403) { res.writeHead(403, { ...JSON_HEADERS, ...fileSecHeaders() }); return res.end(JSON.stringify({ ok: false, error: v.reason })); }
  if (!v.ok) return j({ ok: false, error: v.reason });
  const full = v.path;
  let st; try { st = statSync(full); } catch (e) { return j({ ok: false, error: 'not found' }); }
  if (!st.isDirectory()) return j({ ok: false, error: 'not a directory' });
  let names; try { names = readdirSync(full); } catch (e) { return j({ ok: false, error: 'cannot read (permission?)' }); }
  const entries = [];
  for (const n of names.slice(0, 2000)) {
    const p = nodePath.join(full, n);
    try {
      const st = statSync(p);
      let target;
      if (st.isFile()) { let l = null; try { l = lstatSync(p); } catch (e) {} if (!l || l.isSymbolicLink()) target = resolvedTarget(FS_JAIL, p); }
      entries.push(lsEntry(n, st, target));
    } catch (e) {}
  }
  entries.sort((a, b) => (a.dir === b.dir) ? a.name.localeCompare(b.name) : (a.dir ? -1 : 1));
  const parent = nodePath.dirname(full);
  j({ ok: true, path: full, parent: parent !== full ? parent : null, home: HOME, uploads: UPLOAD_DIR, entries });
}
export function serveDownload(req, res) {
  if (!readOnlyRoute(req, res)) return;
  let v; try { v = jailPath(FS_JAIL, new URL(req.url, 'http://x').searchParams.get('path') || ''); } catch (e) { res.writeHead(400); return res.end('bad path'); }
  if (!v.ok) return jailRefuse(res, v);
  const full = v.path;
  let pre; try { pre = statSync(full); } catch (e) { res.writeHead(404); return res.end('not found'); }
  if (!pre.isFile()) { res.writeHead(404); return res.end('not a file'); }
  let o; try { o = openJailed(FS_JAIL, full, FS.O_RDONLY | FS.O_NONBLOCK); } catch (e) { res.writeHead(404); return res.end('not found'); }
  if (!o.ok) return jailRefuse(res, o);
  const st = fstatSync(o.fd);
  if (!st.isFile()) { closeSync(o.fd); res.writeHead(404); return res.end('not a file'); }
  const cap = xferCap(req);
  if (st.size > cap) { closeSync(o.fd); res.writeHead(413, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('file too large — max ' + capMsg(cap)); }
  const ext = nodePath.extname(full).toLowerCase();
  res.writeHead(200, {
    'content-type': downloadType(ext),
    'content-length': st.size,
    'content-disposition': contentDisposition('attachment', nodePath.basename(full)),
    'cache-control': 'no-store',
    ...fileSecHeaders(),
  });
  if (req.method === 'HEAD' || st.size === 0) { closeSync(o.fd); return res.end(); }
  pipeExact(createReadStream(full, { fd: o.fd, start: 0, end: st.size - 1 }), res, st.size);
}
export const ZIP_MAX_BYTES = 1024 * 1024 * 1024;
export const ZIP_IDLE_MS = 120 * 1000;
export const ZIP_MAX_MS = 60 * 60 * 1000;
export function serveZip(req, res, opts) {
  if (!readOnlyRoute(req, res)) return;
  const lim = { maxBytes: ZIP_MAX_BYTES, maxMs: ZIP_MAX_MS, idleMs: ZIP_IDLE_MS, ...(opts || {}) };
  let v, followLinks = false;
  try {
    const q = new URL(req.url, 'http://x').searchParams;
    followLinks = q.get('links') === 'follow';
    v = jailPath(FS_JAIL, q.get('path') || '');
  } catch (e) { res.writeHead(400); return res.end('bad path'); }
  if (!v.ok) return jailRefuse(res, v);
  const full = v.path;
  let st; try { st = statSync(full); } catch (e) { res.writeHead(404); return res.end('not found'); }
  if (!st.isDirectory()) { res.writeHead(404); return res.end('not a directory'); }
  const base = nodePath.basename(full) || 'folder';
  const haveZip = existsSync('/usr/bin/zip');
  let src = full;
  if (!(followLinks && !FS_JAIL)) { try { src = realpathSync(full); } catch (e) { /* empty */ } }
  if (FS_JAIL && !within(FS_JAIL, src)) return jailRefuse(res, JAIL_REFUSED);
  const srcBase = nodePath.basename(src) || base, parent = nodePath.dirname(src);
  const useWriter = !(followLinks === true && !FS_JAIL);
  const zipBytes = useWriter || haveZip;
  res.writeHead(200, {
    'content-type': zipBytes ? 'application/zip' : 'application/gzip',
    'content-disposition': contentDisposition('attachment', base + (zipBytes ? '.zip' : '.tgz')),
    'cache-control': 'no-store',
    ...fileSecHeaders(),
  });
  if (req.method === 'HEAD') return res.end();
  const ac = archiveCommand({ haveZip, base: srcBase, parent, jailed: !!FS_JAIL, followLinks });
  if (!useWriter) return runArchiver(req, res, lim, ac, null);
  return runZipWriter(req, res, lim, {
    parent, base: srcBase, jail: FS_JAIL,
    beforeOpen: opts && opts.beforeOpen,
    maxEntries: opts && opts.maxEntries,
  });
}
function runZipWriter(req, res, lim, job) {
  const stream = createZipStream(job);
  const cap = Math.min(xferCap(req), lim.maxBytes > 0 ? lim.maxBytes : Infinity);
  let sent = 0, aborted = false;
  const stop = (why) => {
    if (aborted) return;
    aborted = true;
    console.log('[termtether/zip] aborted:', why);
    try { stream.destroy(); } catch (e) {}
    try { res.destroy(); } catch (e) {}
  };
  const timer = lim.maxMs > 0 ? setTimeout(() => stop('exceeded ' + lim.maxMs + ' ms'), lim.maxMs) : null;
  if (timer && timer.unref) timer.unref();
  let idle = null;
  const poke = () => {
    if (!(lim.idleMs > 0) || aborted) return;
    clearTimeout(idle);
    idle = setTimeout(() => stop('no progress for ' + lim.idleMs + ' ms'), lim.idleMs);
    if (idle.unref) idle.unref();
  };
  poke();
  const clear = () => { if (timer) clearTimeout(timer); clearTimeout(idle); };
  stream.on('error', (e) => { if (!aborted) stop((e && e.message) || 'zip failed'); });
  stream.on('data', (c) => {
    if (aborted) return;
    poke();
    sent += c.length;
    if (sent > cap) { stop('exceeded cap ' + cap); return; }
    if (!res.write(c)) stream.pause();
  });
  res.on('drain', () => { poke(); if (!aborted) { try { stream.resume(); } catch (e) {} } });
  stream.on('end', () => { clear(); if (!aborted) { try { res.end(); } catch (e) {} } });
  stream.on('close', clear);
  req.on('close', () => { if (!aborted) stop('cancelled'); });
}
function runArchiver(req, res, lim, ac, input) {
  const p = spawn(ac.cmd, ac.args, ac.opts);
  if (p.stdin) { p.stdin.on('error', () => {}); p.stdin.end(input || ''); }
  const cap = Math.min(xferCap(req), lim.maxBytes > 0 ? lim.maxBytes : Infinity); let sent = 0, aborted = false;
  const stop = (why) => { if (aborted) return; aborted = true; console.log('[termtether/zip] aborted:', why); try { p.kill('SIGKILL'); } catch (e) {} try { res.destroy(); } catch (e) {} };
  const timer = lim.maxMs > 0 ? setTimeout(() => stop('exceeded ' + lim.maxMs + ' ms'), lim.maxMs) : null;
  if (timer && timer.unref) timer.unref();
  let idle = null;
  const poke = () => {
    if (!(lim.idleMs > 0) || aborted) return;
    clearTimeout(idle); idle = setTimeout(() => stop('no progress for ' + lim.idleMs + ' ms'), lim.idleMs);
    if (idle.unref) idle.unref();
  };
  poke();
  p.stdout.on('data', (c) => {
    if (aborted) return;
    poke();
    sent += c.length;
    if (sent > cap) { stop('exceeded cap ' + cap); return; }
    if (!res.write(c)) { p.stdout.pause(); }
  });
  res.on('drain', () => { poke(); try { p.stdout.resume(); } catch (e) {} });
  p.stdout.on('end', () => { if (!aborted) { try { res.end(); } catch (e) {} } });
  let errb = ''; p.stderr.setEncoding('utf8'); p.stderr.on('data', (d) => { errb = (errb + d).slice(-512); });
  p.on('close', (code) => { if (timer) clearTimeout(timer); clearTimeout(idle); if (code && !aborted) console.log('[termtether/zip] exit', code, errb.trim().slice(-200)); });
  p.on('error', () => { try { res.destroy(); } catch (e) {} });
  req.on('close', () => { try { p.kill('SIGKILL'); } catch (e) {} });
}
export function serveUpload(req, res) {
  const done = (code, obj) => { if (res.headersSent) return; res.writeHead(code, { ...JSON_HEADERS }); res.end(JSON.stringify(obj)); };
  if (req.method !== 'POST') return done(405, { ok: false, error: 'POST only' });
  const clen = Number(req.headers['content-length'] || 0);
  const cap = xferCap(req);
  console.log('[termtether/upload] recv', logStr(req.headers['content-type'], 64) || '?', clen, 'bytes transport=' + (req._ttTransport === 'direct' ? 'direct' : 'turn') + ' @' + new Date().toISOString());
  if (clen > cap) { console.log('[termtether/upload] rejected: too large', clen); return done(413, { ok: false, error: 'too large (' + Math.round(clen / 1e6) + ' MB); max ' + capMsg(cap) }); }
  let raw = ''; try { raw = new URL(req.url, 'http://x').searchParams.get('name') || ''; } catch (e) {}
  let name = nodePath.basename(raw).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(-100) || 'upload';
  const ext = nodePath.extname(name), stem = name.slice(0, name.length - ext.length) || 'file';
  const keep = (() => { try { return new URL(req.url, 'http://x').searchParams.get('keep') === '1'; } catch (e) { return false; } })();
  const keptName = (n) => (n < 2 ? name : `${stem} (${n})${ext}`);
  let fname = keep ? name : `${stem}-${Date.now()}-${(uploadSeq = (uploadSeq + 1) % 1000)}${ext}`;
  let outDir = UPLOAD_DIR;
  let dq = ''; try { dq = new URL(req.url, 'http://x').searchParams.get('dir') || ''; } catch (e) {}
  if (dq) {
    const v = jailPath(FS_JAIL, dq);
    if (!v.ok) { console.log('[termtether/upload] rejected:', v.reason); return done(v.status, { ok: false, error: v.reason }); }
    try { if (statSync(v.path).isDirectory()) outDir = v.path; } catch (e) {}
  }
  let full = nodePath.join(outDir, fname);
  try { mkdirSync(outDir, { recursive: true, mode: 0o700 }); } catch (e) {}
  let o;
  for (let n = 1; ; n++) {
    try { o = openJailed(FS_JAIL, full, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL, { mode: 0o600 }); break; } catch (e) {
      if (keep && e && e.code === 'EEXIST' && n < 100) { fname = keptName(n + 1); full = nodePath.join(outDir, fname); continue; }
      console.log('[termtether/upload] fail open', e && e.code);
      if (e && e.code === 'EEXIST') return done(409, { ok: false, error: 'already exists' });
      if (e && (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS')) return done(403, { ok: false, error: 'permission denied' });
      return done(500, { ok: false, error: 'write error' });
    }
  }
  if (!o.ok) { console.log('[termtether/upload] rejected:', o.reason); return done(o.status, { ok: false, error: o.reason }); }
  const ws = createWriteStream(full, { fd: o.fd });
  let size = 0, failed = false;
  const fail = (code, msg) => { if (failed) return; failed = true; console.log('[termtether/upload] fail', code, msg, fname); try { ws.destroy(); } catch (e) {} done(code, { ok: false, error: msg }); try { req.destroy(); } catch (e) {} };
  ws.on('close', () => { if (failed) { try { unlinkSync(full); } catch (e) {} } });
  req.on('data', (c) => { size += c.length; if (size > cap) fail(413, 'too large; max ' + capMsg(cap)); });
  req.on('error', () => fail(400, 'recv error'));
  req.on('close', () => { if (!req.complete) fail(499, 'client aborted'); });
  ws.on('error', () => fail(500, 'write error'));
  ws.on('finish', () => { if (!failed) { console.log('[termtether/upload] ok', fname, size, 'bytes ->', logStr(outDir, 200)); done(200, { ok: true, path: full, name: fname }); } });
  req.pipe(ws);
}

registerRoutes('files-api.mjs', [
  { path: '/__termtether/upload', handler: serveUpload },
  { path: '/__termtether/ls', handler: serveLs },
  { path: '/__termtether/dl', handler: serveDownload },
  { path: '/__termtether/zip', handler: serveZip },
]);
