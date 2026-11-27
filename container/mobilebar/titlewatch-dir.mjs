import { lstatSync } from 'node:fs';

const LEGACY_TITLEWATCH_DIR = '/tmp/termtether-titlewatch';

export function titlewatchDir({ env = process.env, uid = typeof process.getuid === 'function' ? process.getuid() : null } = {}) {
  if (env.TERMTETHER_TITLEWATCH_DIR) return env.TERMTETHER_TITLEWATCH_DIR;
  return uid == null ? null : `${LEGACY_TITLEWATCH_DIR}-${uid}`;
}

export function trustedTitlewatchDir(dir, { uid = typeof process.getuid === 'function' ? process.getuid() : null, lstat = lstatSync } = {}) {
  if (!dir) return false;
  let st;
  try { st = lstat(dir); } catch { return false; }
  if (!st.isDirectory()) return false;
  if (uid != null && st.uid !== uid) return false;
  return (st.mode & 0o077) === 0;
}
