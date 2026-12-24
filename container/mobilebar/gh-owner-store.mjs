import { openSync, fstatSync, readFileSync, closeSync, lstatSync, chmodSync, mkdirSync, unlinkSync, constants as FS } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { withConfigLock } from './config-lock.mjs';

export const OWNER_FILE_NAME = 'github-owner.json';
export const ownerFile = (configDir) => join(configDir, OWNER_FILE_NAME);

export function validRecord(r) {
  return !!(r && typeof r === 'object'
    && Number.isSafeInteger(r.github_id) && r.github_id > 0
    && typeof r.token === 'string' && r.token.length > 0
    && Array.isArray(r.emails));
}

export function untrustedReason(st, uid = currentUid()) {
  if (!st) return null;
  if (st.isSymbolicLink && st.isSymbolicLink()) return 'is a symlink';
  if (st.isFile && !st.isFile()) return 'is not a regular file';
  if (uid != null && st.uid !== uid) return `is owned by uid ${st.uid}, not ${uid}`;
  if (st.mode & 0o022) return `is group/world-writable (mode ${(st.mode & 0o777).toString(8)})`;
  return null;
}
const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function inspectOwnerFile(file, { uid = currentUid() } = {}) {
  let fd;
  try { fd = openSync(file, FS.O_RDONLY | (FS.O_NOFOLLOW || 0)); }
  catch (e) {
    if (e && e.code === 'ELOOP') return { record: null, refused: 'is a symlink' };
    return { record: null, refused: null };
  }
  try {
    const st = fstatSync(fd);
    const why = untrustedReason(st, uid);
    if (why) return { record: null, refused: why };
    let r;
    try { r = JSON.parse(readFileSync(fd, 'utf8')); } catch { return { record: null, refused: null }; }
    if (!validRecord(r)) return { record: null, refused: null };
    const ctimeNs = fstatSync(fd, { bigint: true }).ctimeNs;
    return { record: r, refused: null, id: { dev: st.dev, ino: st.ino, ctimeNs } };
  } catch { return { record: null, refused: null }; }
  finally { try { closeSync(fd); } catch { /* empty */ } }
}

function inspectLogged(file, { log = console, uid } = {}) {
  const got = inspectOwnerFile(file, uid === undefined ? {} : { uid });
  if (got.refused) { try { log.error(`[termtether/gh-owner] ignoring ${OWNER_FILE_NAME}: it ${got.refused} — treating the box as not linked`); } catch { /* empty */ } }
  return got;
}
export function readOwnerRecord(file, opts) { return inspectLogged(file, opts).record; }

export function readOwnerRecordWithId(file, opts) {
  const { record, id } = inspectLogged(file, opts);
  return record ? { record, id } : { record: null, id: null };
}

export function writeOwnerRecord(file, record) {
  if (!validRecord(record)) throw new Error('refusing to write a malformed GitHub owner record');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  withConfigLock(dirname(file), () => {
    writeFileAtomic(file, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    chmodSync(file, 0o600);
  });
}

const sameFile = (file, id) => {
  try {
    if (!id || typeof id.dev !== 'number' || typeof id.ino !== 'number' || typeof id.ctimeNs !== 'bigint') return false;
    const s = lstatSync(file, { bigint: true });
    return s.isFile() && s.dev === BigInt(id.dev) && s.ino === BigInt(id.ino) && s.ctimeNs === id.ctimeNs;
  } catch { return false; }
};

export function replaceOwnerRecord(file, record, id) {
  if (!validRecord(record)) throw new Error('refusing to write a malformed GitHub owner record');
  return withConfigLock(dirname(file), () => {
    const wrote = writeFileAtomic(file, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, precondition: () => sameFile(file, id) });
    if (wrote) chmodSync(file, 0o600);
    return wrote;
  });
}

export function removeOwnerRecord(file) {
  return withConfigLock(dirname(file), () => {
    try { unlinkSync(file); return true; } catch (e) { if (e && e.code === 'ENOENT') return false; throw e; }
  });
}

export function ownerFileStat(file) {
  try { const s = lstatSync(file); return { mtimeMs: s.mtimeMs, ino: s.ino, mode: s.mode & 0o777 }; } catch { return null; }
}
