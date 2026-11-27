
import { realpathSync, openSync, closeSync, unlinkSync, lstatSync, statSync, fstatSync, existsSync, constants as FS } from 'node:fs';
import nodePath from 'node:path';

const ON = /^(1|on|true|yes)$/i;
const OFF = /^(|0|off|false|no)$/i;

export function fsJailOn(env) {
  return ON.test(String((env || {}).TT_FS_JAIL || '').trim());
}

export function fsJailStartupLine(env, root) {
  const raw = String((env || {}).TT_FS_JAIL || '').trim();
  if (root) return `[termtether/fs-jail] ON: file APIs confined to ${root}`;
  if (!OFF.test(raw)) return `[termtether/fs-jail] WARNING: TT_FS_JAIL=${JSON.stringify(raw.slice(0, 40))} is not recognised (use 1/on/true/yes) — the jail is OFF`;
  return '[termtether/fs-jail] off (set TT_FS_JAIL=1 to confine the file APIs to $HOME)';
}

export function fsJailRoot(env, home) {
  if (!fsJailOn(env)) return '';
  const h = nodePath.resolve(String(home || '/nonexistent-home'));
  try { return realpathSync(h); } catch (e) { return h; }
}

function realOrNearest(p) {
  let cur = p; const tail = [];
  for (;;) {
    try { return nodePath.join(realpathSync(cur), ...tail); } catch (e) {
      if (e && e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      let l = null; try { l = lstatSync(cur); } catch (e2) { l = null; }
      if (l && l.isSymbolicLink()) throw Object.assign(new Error('dangling symlink in path'), { code: 'ELOOP' });
      const up = nodePath.dirname(cur);
      if (up === cur) return p;
      tail.unshift(nodePath.basename(cur)); cur = up;
    }
  }
}

export function within(root, real) {
  if (real === root) return true;
  const base = root.endsWith(nodePath.sep) ? root : root + nodePath.sep;
  return real.startsWith(base);
}

const REFUSED = { ok: false, status: 403, reason: 'outside TT_FS_JAIL: file access is limited to $HOME on this box' };

export function jailPath(root, raw) {
  let full;
  try { full = nodePath.resolve(String(raw == null ? '' : raw)); } catch (e) { return { ok: false, status: 400, reason: 'bad path' }; }
  if (!root) return { ok: true, path: full };
  let real;
  try { real = realOrNearest(full); } catch (e) { return { ok: false, status: 403, reason: 'outside TT_FS_JAIL (unresolvable)' }; }
  if (!within(root, real)) return REFUSED;
  return { ok: true, path: real };
}

function samePathAsFd(path, fd) {
  try {
    const real = realpathSync(path);
    const a = fstatSync(fd), b = statSync(real);
    return (a.dev === b.dev && a.ino === b.ino) ? real : null;
  } catch (e) { return null; }
}

export function openJailed(root, path, flags, opts = {}) {
  const fd = openSync(path, root ? (flags | FS.O_NOFOLLOW) : flags, opts.mode);
  if (!root) return { ok: true, fd };
  let proc = null;
  if (opts.proc !== false) { try { proc = realpathSync(`/proc/self/fd/${fd}`); } catch (e) { proc = null; } }
  const real = samePathAsFd(path, fd);
  if (real !== null && within(root, real) && (proc === null || within(root, proc))) return { ok: true, fd };
  try { closeSync(fd); } catch (e) { /* empty */ }
  const created = proc || real;
  if ((flags & FS.O_CREAT) && created) { try { unlinkSync(created); } catch (e) { /* empty */ } }
  return REFUSED;
}

const ARCHIVER_PATH = '/usr/bin:/bin';
const TAR_CANDIDATES = ['/usr/bin/tar', '/bin/tar'];
const LOCALE_KEY = /^(LANG|LC_[A-Z]+)$/;
export function archiveEnv(sourceEnv = process.env) {
  const env = { PATH: ARCHIVER_PATH };
  for (const k of Object.keys(sourceEnv || {})) if (LOCALE_KEY.test(k) && typeof sourceEnv[k] === 'string') env[k] = sourceEnv[k];
  return env;
}
export function archiveCommand({ haveZip, base, parent, jailed, followLinks = false, tarPath = TAR_CANDIDATES.find((t) => existsSync(t)) || '/usr/bin/tar', sourceEnv = process.env }) {
  const env = archiveEnv(sourceEnv);
  const follow = followLinks === true && !jailed;
  if (!haveZip) return { cmd: tarPath, args: [...(follow ? ['-h'] : []), '-czf', '-', '-C', parent, '--', base], opts: { env } };
  return follow
    ? { cmd: '/usr/bin/zip', args: ['-r', '-q', '-', '--', base], opts: { cwd: parent, env } }
    : { cmd: '/usr/bin/zip', args: ['-q', '-y', '-nw', '-@', '-'], opts: { cwd: parent, env }, list: true };
}
