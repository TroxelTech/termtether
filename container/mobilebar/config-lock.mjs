import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

export const LOCK_PREFIX = '.config-lock.';
const NAME_RE = /^\.config-lock\.(\d+)-([0-9a-f]{12}|x)-[0-9a-f]{16}$/;
export const UNSURE_STALE_MS = 3600_000;
export const COMMAND_WAIT_MS = 10_000;
const SHORT_WAIT_MS = 300;

const tag = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const exists = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; } };

export function processState(pid, { platform = process.platform } = {}) {
  if (platform === 'linux') {
    try {
      const s = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
      let boot = ''; try { boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8'); } catch { /* empty */ }
      return { alive: !/^[ZXx]/.test(f[0]), start: /^\d+$/.test(f[19] || '') ? tag(`${boot}|${f[19]}`) : 'x' };
    } catch { return { alive: exists(pid), start: 'x' }; }
  }
  const r = spawnSync('ps', ['-o', 'stat=', '-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH || '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC' } });
  const m = /^\s*(\S+)\s+(\S.*\S)\s*$/.exec((r.status === 0 && r.stdout) || '');
  return m ? { alive: !/^Z/.test(m[1]), start: tag(m[2].replace(/\s+/g, ' ')) } : { alive: exists(pid), start: 'x' };
}

const held = (globalThis[Symbol.for('termtether.config-lock')] ||= new Map());
let self = '';
const myName = () => {
  if (!self) self = `${LOCK_PREFIX}${process.pid}-${processState(process.pid).start}-`;
  return self + randomBytes(8).toString('hex');
};
const drop = (file) => { try { rmSync(file, { force: true }); } catch { /* empty */ } };
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function rival(dir, mine) {
  for (const f of readdirSync(dir)) {
    const m = f === mine ? null : NAME_RE.exec(f);
    if (!m) continue;
    const pid = Number(m[1]), file = join(dir, f), st = processState(pid);
    let live = pid !== process.pid && st.alive && (m[2] === 'x' || st.start === 'x' || st.start === m[2]);
    if (live && (m[2] === 'x' || st.start === 'x')) {
      try { live = Math.abs(Date.now() - statSync(file).mtimeMs) < UNSURE_STALE_MS; } catch { live = false; }
    }
    if (live) return pid;
    drop(file);
  }
  return 0;
}

function take(dir, until) {
  for (;;) {
    const name = myName(), file = join(dir, name);
    closeSync(openSync(file, 'wx', 0o600));
    let pid;
    try { pid = rival(dir, name); } catch (e) { drop(file); throw e; }
    if (!pid) return file;
    drop(file);
    if (Date.now() >= until) {
      throw Object.assign(new Error(`another command (process ${pid}) is changing this box's owner or sharing. Run this again when it has finished. If it is stuck, end it first: kill ${pid}`), { code: 'EBUSY', configLock: true });
    }
    pause(5 + Math.random() * 25);
  }
}

export function withConfigLock(dirs, fn, { waitMs = SHORT_WAIT_MS, strict = false } = {}) {
  const until = Date.now() + waitMs, mine = [];
  try {
    for (const dir of [...new Set([].concat(dirs).map((d) => resolve(d)))].sort()) {
      if (held.has(dir)) continue;
      try {
        if (strict) mkdirSync(dir, { recursive: true, mode: 0o700 });
        mine.push([dir, take(dir, until)]);
        held.set(dir, true);
      } catch (e) { if (strict || (e && e.configLock)) throw e; }
    }
    return fn();
  } finally {
    for (const [dir, file] of mine.reverse()) { held.delete(dir); drop(file); }
  }
}
