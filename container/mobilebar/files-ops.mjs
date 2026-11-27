import { promises as fsp, constants as FSC } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import nodePath from 'node:path';
import { HOME } from './config.mjs';
import { JSON_HEADERS, readJsonBody } from './http-util.mjs';
import { fsJailRoot, jailPath, within } from './fs-jail.mjs';
import { registerRoutes } from './route-registry.mjs';
import { ROLE_OWNER, ROLE_READ_ONLY } from './share-role-gate.mjs';
import { logStr } from './log-safe.mjs';

export const FSOP_PATH = '/__termtether/fsop';
export const OPS = Object.freeze(['mkdir', 'rename', 'move', 'copy', 'delete']);
const FS_JAIL = fsJailRoot(process.env, HOME);
const NAME_MAX = 255;

export function badName(name) {
  if (typeof name !== 'string' || !name) return 'a name is required';
  if (name === '.' || name === '..') return 'that name is not allowed';
  if (name.includes('/')) return 'a name cannot contain /';
  if (name.includes('\0')) return 'a name cannot contain NUL';
  if (Buffer.byteLength(name) > NAME_MAX) return 'that name is too long';
  return '';
}

export function badPath(p) {
  if (typeof p !== 'string' || !p) return 'a path is required';
  if (p.includes('\0')) return 'a path cannot contain NUL';
  if (!nodePath.isAbsolute(p)) return 'the path must be absolute';
  if (p.split('/').includes('..')) return 'the path cannot contain ..';
  return '';
}

const fail = (status, error) => ({ ok: false, status, error });

function entryAt(raw) {
  const b = badPath(raw);
  if (b) return fail(400, b);
  const full = nodePath.resolve(raw);
  const base = nodePath.basename(full);
  if (!base) return fail(400, 'cannot act on /');
  const v = jailPath(FS_JAIL, nodePath.dirname(full));
  if (!v.ok) return fail(v.status, v.reason);
  return { ok: true, path: nodePath.join(v.path, base) };
}
async function folderAt(raw) {
  const b = badPath(raw);
  if (b) return fail(400, b);
  const v = jailPath(FS_JAIL, raw);
  if (!v.ok) return fail(v.status, v.reason);
  let st; try { st = await fsp.stat(v.path); } catch (e) { return errFail(e); }
  if (!st.isDirectory()) return fail(400, 'not a folder');
  return { ok: true, path: v.path };
}

export function errFail(e) {
  const c = e && e.code;
  if (c === 'ENOENT') return fail(404, 'not found');
  if (c === 'EACCES' || c === 'EPERM') return fail(403, 'permission denied');
  if (c === 'EEXIST' || c === 'ENOTEMPTY' || c === 'ERR_FS_CP_EEXIST') return fail(409, 'already exists');
  if (c === 'ENOTDIR') return fail(400, 'not a folder');
  if (c === 'EINVAL' || c === 'ERR_FS_CP_EINVAL') return fail(400, 'cannot put a folder inside itself');
  if (c === 'EROFS') return fail(403, 'read-only filesystem');
  if (c === 'ETTSPECIAL') return fail(400, 'cannot copy this kind of file');
  if (c === 'ENOSPC') return fail(507, 'no space left');
  if (c === 'ENAMETOOLONG') return fail(400, 'that name is too long');
  return fail(500, 'failed' + (c ? ' (' + String(c).slice(0, 32) + ')' : ''));
}
const exists = (p) => fsp.lstat(p).then(() => true, (e) => (e && e.code === 'ENOENT' ? false : Promise.reject(e)));

const SRC_FLAGS = FSC.O_RDONLY | (FSC.O_NONBLOCK || 0) | (FSC.O_NOFOLLOW || 0);
const special = () => Object.assign(new Error('not a regular file'), { code: 'ETTSPECIAL' });
export async function openSource(src) {
  const fh = await fsp.open(src, SRC_FLAGS).catch((e) => { throw (e && e.code === 'ELOOP') ? special() : e; });
  let st; try { st = await fh.stat(); } catch (e) { await fh.close().catch(() => {}); throw e; }
  if (!st.isFile()) { await fh.close().catch(() => {}); throw special(); }
  return fh;
}

export async function copyEntry(src, sst, dst, made = new Set()) {
  let claimed = false, inp = null;
  try {
    if (sst.isSymbolicLink()) { await fsp.symlink(await fsp.readlink(src), dst); return; }
    if (sst.isDirectory()) {
      if (made.has(sst.dev + ':' + sst.ino)) throw Object.assign(new Error('copy into itself'), { code: 'EINVAL' });
      await fsp.mkdir(dst, 0o700);
      claimed = true;
      const dsT = await fsp.lstat(dst);
      made.add(dsT.dev + ':' + dsT.ino);
      for (const n of await fsp.readdir(src)) {
        const s = nodePath.join(src, n);
        await copyEntry(s, await fsp.lstat(s), nodePath.join(dst, n), made);
      }
      await fsp.chmod(dst, sst.mode & 0o7777).catch(() => {});
      await fsp.utimes(dst, sst.atime, sst.mtime).catch(() => {});
      return;
    }
    if (!sst.isFile()) throw special();
    inp = await openSource(src);
    const out = await fsp.open(dst, 'wx', sst.mode & 0o7777);
    claimed = true;
    const fh = inp; inp = null;
    await pipeline(fh.createReadStream(), out.createWriteStream());
    await fsp.utimes(dst, sst.atime, sst.mtime).catch(() => {});
  } catch (e) {
    if (inp) await inp.close().catch(() => {});
    if (claimed) await fsp.rm(dst, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

export function copyName(name, n) {
  const ext = nodePath.extname(name);
  const stem = ext && ext !== name ? name.slice(0, -ext.length) : name;
  const e = stem === name ? '' : ext;
  return stem + ' copy' + (n > 1 ? ' ' + n : '') + e;
}

export async function runOp(body) {
  const op = body && body.op;
  if (!OPS.includes(op)) return fail(400, 'unknown op');
  try {
    if (op === 'mkdir') {
      const bn = badName(body.name); if (bn) return fail(400, bn);
      const dir = await folderAt(body.path); if (!dir.ok) return dir;
      const dst = nodePath.join(dir.path, body.name);
      await fsp.mkdir(dst);
      return { ok: true, path: dst };
    }
    const src = entryAt(body.path); if (!src.ok) return src;
    let sst; try { sst = await fsp.lstat(src.path); } catch (e) { return errFail(e); }
    if (op === 'delete') {
      await fsp.rm(src.path, { recursive: sst.isDirectory(), force: false });
      return { ok: true, path: src.path };
    }
    let dstDir, name;
    if (op === 'rename') {
      const bn = badName(body.name); if (bn) return fail(400, bn);
      dstDir = nodePath.dirname(src.path); name = body.name;
    } else {
      const d = await folderAt(body.to); if (!d.ok) return d;
      dstDir = d.path;
      name = op === 'copy' && body.name != null ? body.name : nodePath.basename(src.path);
      const bn = badName(name); if (bn) return fail(400, bn);
    }
    if (sst.isDirectory()) {
      const realSrc = nodePath.join(await fsp.realpath(nodePath.dirname(src.path)), nodePath.basename(src.path));
      if (within(src.path, dstDir) || within(realSrc, await fsp.realpath(dstDir))) return fail(400, 'cannot put a folder inside itself');
    }
    let dst = nodePath.join(dstDir, name);
    if (op === 'copy') {
      for (let n = 1; ; n++) {
        if (dst !== src.path) {
          try { await copyEntry(src.path, sst, dst); return { ok: true, path: dst }; } catch (e) { if (!e || e.code !== 'EEXIST') throw e; }
        }
        if (n > 100) return fail(409, 'already exists');
        dst = nodePath.join(dstDir, copyName(name, n));
      }
    }
    if (dst === src.path) return { ok: true, path: dst };
    if (await exists(dst)) return fail(409, 'already exists');
    try { await fsp.rename(src.path, dst); } catch (e) {
      if (!e || e.code !== 'EXDEV') throw e;
      await copyEntry(src.path, sst, dst);
      await fsp.rm(src.path, { recursive: sst.isDirectory(), force: false });
    }
    return { ok: true, path: dst };
  } catch (e) {
    return errFail(e);
  }
}

export const FSOP_PER_CALLER = 2;
export const FSOP_MAX = 6;
const inFlight = new Map();
let guestsActive = 0;
export function callerKey(req) {
  if (!req || req._ttRole === ROLE_OWNER) return 'owner';
  const who = (typeof req._ttOwner === 'string' && req._ttOwner) || (typeof req._ttSubject === 'string' && req._ttSubject) || '?';
  return 'guest:' + who;
}
export function acquireSlot(key) {
  const mine = inFlight.get(key) || 0;
  const guest = key !== 'owner';
  if (mine >= FSOP_PER_CALLER) return null;
  if (guest && guestsActive >= FSOP_MAX - FSOP_PER_CALLER) return null;
  inFlight.set(key, mine + 1);
  if (guest) guestsActive++;
  let freed = false;
  return () => {
    if (freed) return;
    freed = true;
    const n = (inFlight.get(key) || 1) - 1;
    if (n > 0) inFlight.set(key, n); else inFlight.delete(key);
    if (guest) guestsActive--;
  };
}
export function slotsInUse() {
  let total = 0; const by = {};
  for (const [k, n] of inFlight) { total += n; by[k] = n; }
  return { total, guests: guestsActive, by };
}
export function serveFsOp(req, res) {
  const done = (code, obj) => { if (res.headersSent || res.destroyed) return; res.writeHead(code, { ...JSON_HEADERS }); res.end(JSON.stringify(obj)); };
  if (req.method !== 'POST') return done(405, { ok: false, error: 'POST only' });
  if (req._ttRole === ROLE_READ_ONLY) return done(403, { ok: false, error: 'read-only' });
  if (!/^application\/json\b/i.test(String((req.headers || {})['content-type'] || ''))) return done(415, { ok: false, error: 'JSON only' });
  const key = callerKey(req);
  readJsonBody(req, (body) => {
    if (!body || typeof body !== 'object') return done(400, { ok: false, error: 'bad body' });
    const free = acquireSlot(key);
    if (!free) return done(429, { ok: false, error: 'busy: another file operation is running' });
    runOp(body).finally(free).then((r) => {
      console.log('[termtether/fsop]', logStr(String(body.op), 8), r.ok ? 'ok' : (r.status + ' ' + r.error), logStr(String(body.path || ''), 200));
      if (r.ok) done(200, { ok: true, path: r.path });
      else done(r.status, { ok: false, error: r.error });
    }, () => done(500, { ok: false, error: 'failed' }));
  }, 16384);
}

registerRoutes('files-ops.mjs', [
  { path: FSOP_PATH, handler: serveFsOp },
]);

