import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';

export function bashArgv(script, args = []) {
  if (typeof script !== 'string') throw new TypeError('bashArgv: script must be a string');
  return ['/bin/bash', '-c', script, 'termtether', ...args.map((a) => String(a))];
}

export function run(file, args = [], opts = {}) {
  const r = spawnSync(file, args.map((a) => String(a)), { stdio: 'inherit', ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const e = new Error(`${file} exited with ${r.status == null ? `signal ${r.signal}` : `status ${r.status}`}`);
    e.status = r.status; e.signal = r.signal;
    throw e;
  }
  return r;
}

export function runBash(script, args = [], opts = {}) {
  const [file, ...argv] = bashArgv(script, args);
  return run(file, argv, opts);
}

export function output(file, args = [], opts = {}) {
  const r = spawnSync(file, args.map((a) => String(a)), { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', ...opts });
  return r.error || r.stdout == null ? '' : String(r.stdout).trim();
}

export function outputStatus(file, args = [], opts = {}) {
  const r = spawnSync(file, args.map((a) => String(a)), { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', ...opts });
  return r.error ? null : { code: r.status, stdout: r.stdout == null ? '' : String(r.stdout) };
}

export function tryRun(file, args = [], opts = {}) {
  try { run(file, args, opts); return true; } catch { return false; }
}

function readUpdateResult(file) {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}

export const UPDATE_RESULT_ENV = 'TT_UPDATE_RESULT_FILE';
export const ALREADY_CURRENT = 'current';

export function runUpdateStep(step, { cliName = 'termtether', label = 'installer', resultFile = '', read = readUpdateResult, error = (m) => console.error(m) } = {}) {
  try {
    step();
  } catch (e) {
    const status = e && Number.isInteger(e.status) ? e.status : null;
    const why = status !== null ? `${label} exited ${status}`
      : e && e.signal ? `${label} was killed by ${e.signal}`
        : `${label} could not run: ${e && e.message ? e.message : String(e)}`;
    error(`${cliName}: update failed (${why}) — see the lines above`);
    return { done: true, code: status !== null && status > 0 ? status : 1, current: false };
  }
  if (resultFile && String(read(resultFile)).trim() === ALREADY_CURRENT) return { done: true, code: 0, current: true };
  return { done: false, code: 0, current: false };
}

export const UPDATE_LOCK_STALE_MS = 3600_000;
export function takeUpdateLock(file, { pid = process.pid, now = Date.now, alive = pidAlive } = {}) {
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(file, `${pid}\n`, { flag: 'wx', mode: 0o600 }); return 0; } catch (e) { if (e.code !== 'EEXIST') return 0; }
    try {
      const holder = Number(readFileSync(file, 'utf8'));
      if (now() - statSync(file).mtimeMs < UPDATE_LOCK_STALE_MS && (!holder || alive(holder))) return holder || -1;
      rmSync(file, { force: true });
    } catch { /* empty */ }
  }
  return 0;
}
export function dropUpdateLock(file, pid = process.pid) {
  try { if (Number(readFileSync(file, 'utf8')) === pid) rmSync(file, { force: true }); } catch { /* empty */ }
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
