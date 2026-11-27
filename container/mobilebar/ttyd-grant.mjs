import { mkdirSync, lstatSync, chmodSync, writeFileSync, unlinkSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const GRANT_RE = /^[a-f0-9]{32}$/;
export const GRANT_TTL_MS = 60_000;

export const grantDir = (sharedTermDir) => join(sharedTermDir, 'ttyd-grants');

const myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function ensureGrantDir(dir, { uid = myUid() } = {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  // SAFETY: The grant directory must be a real, owned, 0700 directory; a symlink or someone else's directory would let them read or plant grants.
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} is not a real directory`);
  if (uid != null && st.uid !== uid) throw new Error(`${dir} is owned by uid ${st.uid}, not ${uid}`);
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  return dir;
}

export function isOwnGrantDir(dir, { uid = myUid() } = {}) {
  try {
    const st = lstatSync(dir);
    return !st.isSymbolicLink() && st.isDirectory() && (uid == null || st.uid === uid);
  } catch { return false; }
}

export function sweepGrants(dir, { now = Date.now(), ttl = GRANT_TTL_MS } = {}) {
  let n = 0;
  let names = [];
  try { names = readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    if (!GRANT_RE.test(name)) continue;
    const p = join(dir, name);
    try {
      if (now - lstatSync(p).mtimeMs > ttl) { unlinkSync(p); n++; }
    } catch { /* empty */ }
  }
  return n;
}

const sweepers = new Map();

export function startGrantSweeper(dir, { ttl = GRANT_TTL_MS, schedule = setInterval, uid = myUid() } = {}) {
  if (sweepers.has(dir)) return sweepers.get(dir);
  // SAFETY: Re-check the directory on every tick, so a directory swapped for a symlink is never followed and its target's files unlinked.
  const h = schedule(() => { try { if (isOwnGrantDir(dir, { uid })) sweepGrants(dir, { ttl }); } catch { /* empty */ } }, ttl);
  if (h && typeof h.unref === 'function') h.unref();
  sweepers.set(dir, h);
  return h;
}

export function issueGrant(sharedTermDir, { ttl = GRANT_TTL_MS, log = console.error, schedule } = {}) {
  const dir = grantDir(sharedTermDir);
  try {
    ensureGrantDir(dir);
    if (!sweepers.has(dir)) {
      sweepGrants(dir, { ttl });
      startGrantSweeper(dir, { ttl, ...(schedule ? { schedule } : {}) });
    }
    // SAFETY: A 128-bit random name, created exclusively (wx) at 0600: a browser cannot guess it and nothing can pre-create it.
    const name = randomBytes(16).toString('hex');
    const p = join(dir, name);
    writeFileSync(p, '', { flag: 'wx', mode: 0o600 });
    setTimeout(() => { try { unlinkSync(p); } catch {} }, ttl).unref();
    return name;
  } catch (e) {
    log(`[termtether] could not issue a terminal grant in ${dir}: ${e && e.message}`);
    return '';
  }
}

export function withGrantArg(url, grant) {
  const s = String(url || '');
  const q = s.indexOf('?');
  const base = q < 0 ? s : s.slice(0, q);
  // SAFETY: Any client-supplied grant is dropped first; only the box chooses the grant.
  const parts = (q < 0 ? '' : s.slice(q + 1)).split('&').filter((p) => p && !/^arg=grant(?::|%3a)/i.test(p));
  if (GRANT_RE.test(String(grant || ''))) parts.push('arg=grant:' + grant);
  return parts.length ? `${base}?${parts.join('&')}` : base;
}
