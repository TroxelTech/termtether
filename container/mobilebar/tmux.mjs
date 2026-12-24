import { clientFormatArgs, clientFormatValue, clientOutWith } from './client-format.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { HOME, TMUX_SOCKET } from './config.mjs';
import { keptTmux } from './tmux-kept.mjs';
import { ownerMismatch, OWNER_TAG_RE } from './client-owner.mjs';
import { paneIdOk } from './pane-target.mjs';
import { winOk as lastWinOk } from './last-win.mjs';
import { tmuxEnv, utf8Args, scopeRunner, spawnPlan, scopeFailed, leakedGlobals } from './tmux-env.mjs';
import { resolveTmuxBin } from './tmux-resolve.mjs';

const CLIENTS_DIR = TMUX_SOCKET.clientsDir;
export function parseClientFile(cid) {
  if (!cid || !/^[A-Za-z0-9_-]{1,64}$/.test(cid)) return null;
  let raw = '';
  try { raw = readFileSync(`${CLIENTS_DIR}/${cid}`, 'utf8').trim(); } catch (e) { return null; }
  const [tty, pid, owner] = raw.split(/\s+/);
  if (!/^\/dev\/[A-Za-z0-9/]+$/.test(tty || '')) return null;
  return { tty, pid: /^\d{1,10}$/.test(pid || '') ? pid : '', owner: OWNER_TAG_RE.test(owner || '') ? owner : '' };
}
export function clientTty(cid, owner) {
  const rec = parseClientFile(cid);
  if (!rec || !rec.pid) return '';
  if (ownerMismatch(rec.owner, owner)) return '';
  try { process.kill(Number(rec.pid), 0); } catch (e) { return ''; }
  return rec.tty;
}


export function resolvePaneId(cid, explicit, owner, cb) {
  if (paneIdOk(explicit)) return cb(explicit);
  const tty = clientTty(cid, owner);
  if (!tty) return cb('');
  clientFormat(tty, '#{pane_id}', (e, id) => cb(!e && paneIdOk(id) ? id : ''));
}


let _tmux = null;
export function tmuxBin() {
  if (_tmux !== null) return _tmux;
  const env = tmuxEnv(process.env);
  _tmux = resolveTmuxBin({
    envTmux: process.env.TT_TMUX || '',
    kept: keptTmux(HOME),
    exists: existsSync,
    speaks: (p) => { try { execFileSync(p, [...TMUX_SOCKET.args, 'has-session'], { env, stdio: 'ignore', timeout: 3000 }); return true; } catch (e) { return false; } },
  });
  console.log(`[termtether/tmux] using ${_tmux}${TMUX_SOCKET.mode === 'own' ? ` -L ${TMUX_SOCKET.socket}` : ''} (${TMUX_SOCKET.mode} server)`);
  return _tmux;
}
let _tmuxMissing = false;
const TMUX_ENV = Object.freeze(tmuxEnv(process.env));
const TMUX_LEAD = Object.freeze([...utf8Args(TMUX_ENV), ...TMUX_SOCKET.args]);
let _scopeRunner = scopeRunner({ platform: process.platform, env: process.env, exists: (p) => { try { return existsSync(p); } catch (e) { return false; } } });
let _scopeSeq = 0;
let _scopeFallback = null;
export const tmuxScopeStatus = () => (_scopeFallback ? { ..._scopeFallback } : null);
const READ_CMDS = new Set(['list-panes', 'list-windows', 'list-sessions', 'list-clients', 'show-options', 'show-environment']);
const PRINT_CMDS = new Set(['capture-pane', 'display-message']);
export function isSharedRead(args) {
  if (!Array.isArray(args) || !args.length) return false;
  if (args.some((a) => typeof a !== 'string' || a.endsWith(';'))) return false;
  return READ_CMDS.has(args[0]) || (PRINT_CMDS.has(args[0]) && args.includes('-p'));
}
let _shareGen = 0;
const _inflight = new Map();
export function _tmuxShareStats() { return { inflight: _inflight.size }; }
export function tmuxRun(args, cb) {
  if (isSharedRead(args)) { shareRead(args, cb); return; }
  _shareGen++;
  runTmux(TMUX_LEAD, args, (err, out) => { _shareGen++; cb(err, out); });
}
function shareRead(args, cb) {
  const key = JSON.stringify(args);
  const running = _inflight.get(key);
  if (running && running.gen === _shareGen) { running.cbs.push(cb); return; }
  const mine = { gen: _shareGen, cbs: [cb] };
  _inflight.set(key, mine);
  runTmux(TMUX_LEAD, args, (err, out) => {
    if (_inflight.get(key) === mine) _inflight.delete(key);
    for (const f of mine.cbs) {
      try { f(err, out); } catch (e) { console.error(`[termtether/tmux] a caller of a shared tmux read threw: ${(e && e.message) || e}`); }
    }
  });
}
export function updateTmuxRunner(name) {
  return makeTmuxRunner([...utf8Args(TMUX_ENV), '-L', String(name), '-f', '/dev/null']);
}
function makeTmuxRunner(lead) {
  const l = Object.freeze([...lead]);
  return (args, cb) => runTmux(l, args, cb);
}
const TMUX_TIMEOUT_MS = 3000;
function runTmux(lead, args, cb) {
  const argv = [...lead, ...args];
  const TMUX = tmuxBin();
  const run = (plan) => { const child = execFile(plan.file, plan.args, { env: TMUX_ENV, timeout: TMUX_TIMEOUT_MS, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
    if (!err && child && child.killed) err = Object.assign(new Error(`tmux did not answer within ${TMUX_TIMEOUT_MS} ms`), { killed: true, signal: 'SIGTERM', code: null });
    if (err) err.stderr = String(stderr || '');
    if (err && plan.scoped && scopeFailed(stderr)) {
      console.error(`[termtether/tmux] could not start tmux in its own systemd scope (${String(stderr).trim().split('\n')[0]}) — starting it directly; a proxy restart will stop it`);
      _scopeRunner = '';
      _scopeFallback = { fallback: true, reason: String(stderr).trim().split('\n')[0].slice(0, 200), at: Date.now() };
      return run({ file: TMUX, args: argv, scoped: false });
    }
    if (err && err.code === 'ENOENT' && !plan.scoped && !_tmuxMissing) {
      _tmuxMissing = true;
      console.error(`[termtether/tmux] ${TMUX} not found — window list, panes and server update will not work. Set TT_TMUX to its path.`);
    }
    cb(err, (stdout || '').toString());
  }); return child; };
  run(spawnPlan({ tmux: TMUX, argv, cmd: args, runner: _scopeRunner, id: `${process.pid}-${Date.now().toString(36)}-${++_scopeSeq}` }));
}
export function scrubLeakedTmuxEnv(cb = () => {}) {
  tmuxRun(['show-environment', '-g'], (err, out) => {
    const names = err ? [] : leakedGlobals(out, process.env);
    if (!names.length) return cb(names);
    const cmd = [];
    for (const n of names) cmd.push(...(cmd.length ? [';'] : []), 'set-environment', '-gu', n);
    tmuxRun(cmd, (e) => {
      console.log(`[termtether/tmux] ${e ? 'could not remove' : 'removed'} ${names.length} leaked box variable(s) from the tmux global environment: ${names.join(' ')}`);
      cb(e ? [] : names);
    });
  });
}
export class TmuxError extends Error {
  constructor(code, detail, args) {
    super(`tmux ${String((args && args[0]) || '')}: ${code}${detail ? ` (${detail})` : ''}`);
    this.name = 'TmuxError';
    this.code = code;
    this.detail = detail;
  }
}
export function tmuxErrorFrom(err, args) {
  const detail = String((err && err.stderr) || '').trim().split('\n')[0].slice(0, 200);
  let code = 'tmux-failed';
  if (err && err.code === 'ENOENT') code = 'tmux-missing';
  else if (err && err.killed) code = 'tmux-timeout';
  else if (/can't find (pane|window|session)|no such (pane|window|session)/i.test(detail)) code = 'pane-gone';
  else if (/no server running/i.test(detail)) code = 'no-server';
  return new TmuxError(code, detail, args);
}
export const tmuxOut = (args) => new Promise((resolve, reject) => tmuxRun(args, (e, o) => (e ? reject(tmuxErrorFrom(e, args)) : resolve(o))));
export async function tmuxPaneOf(target, fmt) {
  const rows = String(await tmuxOut(['list-panes', '-t', target, '-F', `#{pane_active}\t#{pane_id}\t${fmt}`])).split('\n');
  const want = String(target).startsWith('%') ? (r) => r[1] === target : (r) => r[0] === '1';
  const row = rows.map((l) => l.split('\t')).find((r) => r.length >= 3 && want(r));
  if (!row) throw new TmuxError('pane-gone', `no pane for ${target}`, ['list-panes']);
  return row.slice(2).join('\t');
}


export function switchClientTo(tty, t, cb) {
  if (!tty) return cb(Object.assign(new Error('no client'), { noClient: true }));
  tmuxRun(['switch-client', '-c', tty, '-t', t], (e) => {
    if (!e) return cb(null);
    tmuxRun(['list-clients', '-F', '#{client_tty}'], (le, out) => {
      const live = String(out || '').split('\n').map((s) => s.trim());
      cb(Object.assign(e, { noClient: !!le || !live.includes(tty) }));
    });
  });
}
export function clientFormat(tty, fmt, cb) {
  const args = clientFormatArgs(tty, fmt);
  if (!args) return cb(null, '');
  tmuxRun(args, (e, out) => cb(e || null, e ? '' : clientFormatValue(out, tty)));
}
export { clientFormatArgs, clientFormatValue };
export function clientOut(tty, fmt, run = tmuxOut) { return clientOutWith(run, tty, fmt); }
export function currentWin(tty, cb) {
  if (!tty) return cb('');
  clientFormat(tty, '#{session_name}:#{window_index}', (e, w) => cb(!e && lastWinOk(w) ? w : ''));
}
