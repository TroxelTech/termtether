import { existsSync, readFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { HOME, TMUX_SOCKET } from './config.mjs';
import { keptTmux } from './tmux-kept.mjs';
import { ownerMismatch, OWNER_TAG_RE } from './client-owner.mjs';
import { paneIdOk } from './pane-target.mjs';
import { winOk as lastWinOk } from './last-win.mjs';
import { tmuxEnv, utf8Args, scopeRunner, spawnPlan, scopeFailed, leakedGlobals } from './tmux-env.mjs';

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
  tmuxRun(['display-message', '-c', tty, '-p', '#{pane_id}'], (e, out) => {
    const id = (out || '').trim();
    cb(paneIdOk(id) ? id : '');
  });
}


const TMUX_CANDIDATES = ['/opt/homebrew/bin/tmux', '/home/linuxbrew/.linuxbrew/bin/tmux', '/usr/local/bin/tmux', '/snap/bin/tmux', '/usr/bin/tmux'];
function resolveTmux() {
  if (process.env.TT_TMUX) return process.env.TT_TMUX;
  const kept = keptTmux(HOME);
  const present = [...(kept ? [kept] : []), ...TMUX_CANDIDATES.filter((p) => { try { return existsSync(p); } catch (e) { return false; } })];
  if (!present.length) return 'tmux';
  const speaks = (p) => {
    const env = tmuxEnv(process.env);
    try { execFileSync(p, [...TMUX_SOCKET.args, 'has-session'], { env, stdio: 'ignore', timeout: 3000 }); return true; } catch (e) { return false; }
  };
  return present.find(speaks) || present[0];
}
export const TMUX = resolveTmux();
console.log(`[termtether/tmux] using ${TMUX}${TMUX_SOCKET.mode === 'own' ? ` -L ${TMUX_SOCKET.socket}` : ''} (${TMUX_SOCKET.mode} server)`);
let _tmuxMissing = false;
const TMUX_ENV = Object.freeze(tmuxEnv(process.env));
const TMUX_LEAD = Object.freeze([...utf8Args(TMUX_ENV), ...TMUX_SOCKET.args]);
let _scopeRunner = scopeRunner({ platform: process.platform, env: process.env, exists: (p) => { try { return existsSync(p); } catch (e) { return false; } } });
let _scopeSeq = 0;
let _scopeFallback = null;
export const tmuxScopeStatus = () => (_scopeFallback ? { ..._scopeFallback } : null);
export function tmuxRun(args, cb) {
  runTmux(TMUX_LEAD, args, cb);
}
export function updateTmuxRunner(name) {
  return makeTmuxRunner([...utf8Args(TMUX_ENV), '-L', String(name), '-f', '/dev/null']);
}
function makeTmuxRunner(lead) {
  const l = Object.freeze([...lead]);
  return (args, cb) => runTmux(l, args, cb);
}
function runTmux(lead, args, cb) {
  const argv = [...lead, ...args];
  const run = (plan) => execFile(plan.file, plan.args, { env: TMUX_ENV, timeout: 3000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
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
  });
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
export const tmuxP = (args) => new Promise((r) => tmuxRun(args, (e, o) => r(e ? '' : o)));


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
export function currentWin(tty, cb) {
  if (!tty) return cb('');
  tmuxRun(['display-message', '-c', tty, '-p', '#{session_name}:#{window_index}'], (e, out) => {
    const w = (!e && (out || '').trim()) || '';
    cb(lastWinOk(w) ? w : '');
  });
}
