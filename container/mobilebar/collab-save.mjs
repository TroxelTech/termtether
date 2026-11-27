import {
  openSync, closeSync, readSync, writeSync, fstatSync, fchmodSync, fsyncSync, lstatSync, realpathSync,
  readlinkSync, statSync, unlinkSync, constants as FS,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, dirname, basename, sep } from 'node:path';
import { RID_RE } from './collab-store.mjs';
import { readTranscript } from './collab-transcript.mjs';
import { storedPath } from './collab-retain.mjs';
import { homeDirs, homePathRefusal } from './collab-path-deny.mjs';

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
export const DEST_MAX = 4096;

class SaveError extends Error {
  constructor(code, detail = '') { super(code); this.code = code; this.detail = detail; }
}

export function saveRoots(env = process.env) {
  const raw = env.TT_COLLAB_SAVE_ROOTS;
  const list = raw != null && String(raw).trim() !== '' ? String(raw).split(':') : [env.HOME || homedir()];
  const out = [];
  for (const r of list) {
    if (!r || !isAbsolute(r)) continue;
    try { const real = realpathSync(r); if (lstatSync(real).isDirectory()) out.push(real); } catch { /* empty */ }
  }
  return out;
}

const within = (p, root) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

export function checkDest(dest, { roots, deny = [], homes = homeDirs(), platform = process.platform }) {
  if (typeof dest !== 'string' || dest.length === 0 || dest.length > DEST_MAX) throw new SaveError('bad-dest', 'not a path');
  if (!isAbsolute(dest)) throw new SaveError('bad-dest', 'not absolute');
  if (UNSAFE_CHARS.test(dest)) throw new SaveError('bad-dest', 'control or bidi character');
  const segs = dest.split('/').filter((s) => s !== '');
  if (segs.some((s) => s === '.' || s === '..')) throw new SaveError('bad-dest', 'dot segment');
  if (dest.endsWith('/')) throw new SaveError('bad-dest', 'names a directory');
  const name = basename(dest);
  let parent;
  try { parent = realpathSync(dirname(dest)); } catch { throw new SaveError('no-parent', 'the parent directory does not exist'); }
  try { if (!lstatSync(parent).isDirectory()) throw new Error('x'); } catch { throw new SaveError('no-parent', 'the parent is not a directory'); }
  const root = roots.find((r) => within(parent, r));
  if (!root) throw new SaveError('outside-roots', 'not under an allowed root');
  const below = [...parent.slice(root.length).split(sep).filter(Boolean), name];
  if (below.some((s) => s.startsWith('.'))) throw new SaveError('hidden-path', 'a hidden file or directory');
  const out = join(parent, name);
  const sys = homePathRefusal(out, { homes: [...homes, root], platform });
  if (sys) throw new SaveError('denied', sys);
  for (const d of deny) {
    let real = d;
    try { real = realpathSync(d); } catch { /* empty */ }
    if (within(out, real) || within(parent, real)) throw new SaveError('denied', 'inside TermTether state or config');
  }
  return out;
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

export function createDest(out, { proc = '/proc/self/fd' } = {}) {
  const parent = dirname(out);
  const flags = FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | (FS.O_NOFOLLOW || 0);
  const createErr = (e) => new SaveError(e && e.code === 'EEXIST' ? 'exists' : 'unwritable', e && e.code === 'EEXIST' ? 'refusing to overwrite' : '');
  let dfd;
  try { dfd = openSync(parent, FS.O_RDONLY | (FS.O_DIRECTORY || 0) | (FS.O_NOFOLLOW || 0)); } catch { throw new SaveError('raced', 'the parent directory changed'); }
  try {
    let pinned = null;
    try { pinned = readlinkSync(`${proc}/${dfd}`); } catch { /* empty */ }
    if (pinned != null) {
      if (pinned !== parent) throw new SaveError('raced', 'the parent directory changed');
      try { return openSync(`${proc}/${dfd}/${basename(out)}`, flags, 0o600); } catch (e) { throw createErr(e); }
    }
    let fd;
    try { fd = openSync(out, flags, 0o600); } catch (e) { throw createErr(e); }
    let same = false;
    try { same = realpathSync(parent) === parent && sameFile(fstatSync(dfd), statSync(parent)) && sameFile(fstatSync(fd), lstatSync(out)); } catch { /* empty */ }
    if (!same) {
      try { closeSync(fd); } catch { /* empty */ }
      throw new SaveError('raced', 'the parent directory changed');
    }
    return fd;
  } finally {
    try { closeSync(dfd); } catch { /* empty */ }
  }
}

function receivedRecord(dir, rid, seq, uid) {
  const t = readTranscript(dir, rid, { uid });
  if (!t.ok) return null;
  let found = null;
  for (const r of t.records) {
    if (r.dir === 'in' && r.seq === seq && r.file && typeof r.file === 'object' && typeof r.file.stored === 'string') found = r;
  }
  return found;
}

export function saveQuarantined({ dir, rid, seq, dest, roots = saveRoots(), deny = [], uid = currentUid() }) {
  if (typeof rid !== 'string' || !RID_RE.test(rid)) throw new SaveError('no-channel');
  if (!Number.isSafeInteger(seq) || seq < 1) throw new SaveError('no-file', 'bad seq');
  const out = checkDest(dest, { roots, deny: [dir, dirname(dir), ...deny] });
  const rec = receivedRecord(dir, rid, seq, uid);
  if (!rec) throw new SaveError('no-file', 'no received file at that seq');
  const { size, sha256 } = rec.file;
  if (!Number.isSafeInteger(size) || size < 0 || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw new SaveError('no-file', 'bad record');
  const src = storedPath(dir, rid, rec.file.stored);
  if (!src) throw new SaveError('no-file', 'bad stored path');
  for (const p of [join(dir, 'files'), join(dir, 'files', rid)]) {
    try { const st = lstatSync(p); if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('x'); } catch { throw new SaveError('no-file', 'quarantine directory'); }
  }
  let inFd;
  try { inFd = openSync(src, FS.O_RDONLY | (FS.O_NOFOLLOW || 0) | (FS.O_NONBLOCK || 0)); } catch { throw new SaveError('no-file', 'gone from quarantine'); }
  let outFd = null;
  let ok = false;
  try {
    const st = fstatSync(inFd);
    if (!st.isFile() || (uid != null && st.uid !== uid) || st.size !== size) throw new SaveError('no-file', 'quarantined file changed');
    outFd = createDest(out);
    fchmodSync(outFd, 0o600);
    const h = createHash('sha256');
    const buf = Buffer.alloc(1024 * 1024);
    let done = 0;
    while (done < size) {
      const n = readSync(inFd, buf, 0, Math.min(buf.length, size - done), done);
      if (n <= 0) throw new SaveError('no-file', 'short read');
      h.update(buf.subarray(0, n));
      for (let w = 0; w < n;) w += writeSync(outFd, buf, w, n - w);
      done += n;
    }
    if (h.digest('hex') !== sha256) throw new SaveError('hash', 'quarantined bytes do not match the recorded sha256');
    fsyncSync(outFd);
    ok = true;
    return { path: out, size, sha256 };
  } catch (e) {
    if (e instanceof SaveError) throw e;
    throw new SaveError('unwritable', '');
  } finally {
    try { closeSync(inFd); } catch { /* empty */ }
    if (outFd != null) {
      try { closeSync(outFd); } catch { /* empty */ }
      if (!ok) { try { unlinkSync(out); } catch { /* empty */ } }
    }
  }
}
