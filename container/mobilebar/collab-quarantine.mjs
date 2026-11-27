import {
  openSync, closeSync, writeSync, fstatSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, chmodSync,
  readdirSync, linkSync, unlinkSync, constants as FS,
} from 'node:fs';
import { join } from 'node:path';
import { RID_RE } from './collab-store.mjs';

export const FILE_MAX_BYTES = 100 * 1024 * 1024;
export const CHANNEL_RECV_MAX_BYTES = 1024 * 1024 * 1024;
export const QUARANTINE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const NAME_MAX = 100;
const PART_RE = /^\.[0-9]{1,15}\.part$/;

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function sanitizeName(name) {
  let s = typeof name === 'string' ? name : '';
  s = s.replace(/[^A-Za-z0-9._-]/g, '_');
  s = s.replace(/\.{2,}/g, '.');
  s = s.replace(/^[.-]+/, '');
  s = s.slice(0, NAME_MAX);
  s = s.replace(/^[.-]+/, '');
  return s || 'file';
}

export const storedName = (seq, name) => `${seq}-${sanitizeName(name)}`;
export const filesRoot = (dir) => join(dir, 'files');

function safeDir(p, uid, create) {
  let st;
  try { st = lstatSync(p); }
  catch (e) {
    if (!create || !e || e.code !== 'ENOENT') return false;
    try { mkdirSync(p, { recursive: true, mode: 0o700 }); } catch { return false; }
    try { st = lstatSync(p); } catch { return false; }
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  if (uid != null && st.uid !== uid) return false;
  if ((st.mode & 0o777) !== 0o700) { try { chmodSync(p, 0o700); } catch { return false; } }
  return true;
}

export function channelDir(dir, rid, { uid = currentUid(), create = false } = {}) {
  if (typeof rid !== 'string' || !RID_RE.test(rid)) return null;
  if (!safeDir(dir, uid, create) || !safeDir(filesRoot(dir), uid, create)) return null;
  const p = join(filesRoot(dir), rid);
  return safeDir(p, uid, create) ? p : null;
}

export function quarantineBytes(dir) {
  let total = 0;
  const root = filesRoot(dir);
  let rids;
  try { const st = lstatSync(root); if (!st.isDirectory() || st.isSymbolicLink()) return 0; rids = readdirSync(root); } catch { return 0; }
  for (const rid of rids) {
    const d = join(root, rid);
    let names;
    try { const st = lstatSync(d); if (!st.isDirectory() || st.isSymbolicLink()) continue; names = readdirSync(d); } catch { continue; }
    for (const n of names) {
      try { const st = lstatSync(join(d, n)); if (st.isFile()) total += st.size; } catch { /* empty */ }
    }
  }
  return total;
}

export function createPartial(dir, rid, seq, name, { uid = currentUid() } = {}) {
  if (!Number.isSafeInteger(seq) || seq < 1) return { ok: false, reason: 'bad-seq' };
  const d = channelDir(dir, rid, { uid, create: true });
  if (!d) return { ok: false, reason: 'directory' };
  const stored = storedName(seq, name);
  const partial = join(d, `.${seq}.part`);
  let fd;
  try {
    fd = openSync(partial, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | (FS.O_NOFOLLOW || 0), 0o600);
  } catch { return { ok: false, reason: 'unwritable' }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || (uid != null && st.uid !== uid)) throw new Error('unsafe');
    fchmodSync(fd, 0o600);
  } catch {
    try { closeSync(fd); } catch { /* empty */ }
    try { unlinkSync(partial); } catch { /* empty */ }
    return { ok: false, reason: 'unwritable' };
  }
  return { ok: true, fd, partial, final: join(d, stored), stored: `files/${rid}/${stored}` };
}

export function writeAt(fd, buf, off) {
  try {
    for (let n = 0; n < buf.length;) n += writeSync(fd, buf, n, buf.length - n, off + n);
    return true;
  } catch { return false; }
}

export function finalizePartial(t) {
  try {
    fchmodSync(t.fd, 0o600);
    fsyncSync(t.fd);
  } catch { discardPartial(t); return false; }
  try { closeSync(t.fd); } catch { /* empty */ }
  t.fd = null;
  try { linkSync(t.partial, t.final); } catch { discardPartial(t); return false; }
  try { unlinkSync(t.partial); } catch { /* empty */ }
  return true;
}

export function discardPartial(t) {
  if (t.fd != null) { try { closeSync(t.fd); } catch { /* empty */ } t.fd = null; }
  if (t.partial) { try { unlinkSync(t.partial); } catch { /* empty */ } }
}

export function removeStored(path) {
  try { const st = lstatSync(path); if (!st.isDirectory()) unlinkSync(path); } catch { /* empty */ }
}

export function sweepPartials(dir, rid, { uid = currentUid() } = {}) {
  const d = channelDir(dir, rid, { uid, create: false });
  if (!d) return 0;
  let n = 0;
  let names = [];
  try { names = readdirSync(d); } catch { return 0; }
  for (const name of names) {
    if (!PART_RE.test(name)) continue;
    try { const st = lstatSync(join(d, name)); if (!st.isDirectory()) { unlinkSync(join(d, name)); n++; } } catch { /* empty */ }
  }
  return n;
}
