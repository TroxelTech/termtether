import * as nodeFs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readLedger, taskView, isSettled, isNotifiable, LEDGER_FILE, TASK_RE, WAIT_IDS_MAX } from './box-mcp-fleet.mjs';

export const POLL_MS = 1000;
export const WAIT_TIMEOUT_S = 3600;
const PANE_RE = /^%\d{1,6}$/;
const SINCE_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const PERSON_NOW = new Set(['needs_approval', 'waiting_input']);

export function tmuxServerStart(env, exec = execFileSync) {
  const s = tmuxServer(env, exec);
  return s ? s.start : null;
}

export function tmuxServer(env, exec = execFileSync) {
  if (!env.TMUX) return null;
  try {
    const [s, p] = String(exec('tmux', ['display-message', '-p', '#{start_time} #{pid}'], { encoding: 'utf8', timeout: 2000, env, stdio: ['ignore', 'pipe', 'ignore'] })).trim().split(' ').map(Number);
    if (!(Number.isSafeInteger(s) && s > 0)) return null;
    return { start: s * 1000, id: Number.isSafeInteger(p) && p > 1 ? `${s}:${p}` : null };
  } catch { return null; }
}

export function fleetUsage(cli = 'termtether') {
  return [
    `usage: ${cli} fleet wait <task_id>... [--all] [--timeout S] [--json]`,
    `       ${cli} fleet watch [--pane %N] [--all] [--since S|TIME] [--json]`,
    '  wait   blocks until a task ends or needs a person (with --all: every task), prints the states, exits 0;',
    '         exit 1 when --timeout seconds pass first (default 3600, 0 = no limit), 3 for a task id the ledger lacks (also one pruned during the wait).',
    '         Run it in the background.',
    '  watch  prints one line per state change of the notify_me tasks your pane (or --pane) dispatched;',
    '         --all: every task it dispatched. Runs until stopped: keep it under a Monitor. At start it prints the tasks',
    '         that need a person now; other states count from --since (seconds back, or a UTC time like 2026-12-08T22:50:01Z).',
  ].join('\n');
}

export function parseFleetArgs(args, env = {}) {
  const [cmd, ...rest] = args;
  if (cmd !== 'wait' && cmd !== 'watch') return { error: cmd ? `unknown fleet command: ${cmd}` : 'a fleet command is required' };
  const o = { cmd, ids: [], all: false, json: false, timeoutS: WAIT_TIMEOUT_S, pane: '', sinceS: 0, sinceAt: null };
  const num = (v) => (/^\d{1,7}$/.test(String(v)) ? Number(v) : null);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--json') o.json = true;
    else if (a === '--all') o.all = true;
    else if (a === '--timeout' && cmd === 'wait') { o.timeoutS = num(rest[++i]); if (o.timeoutS == null) return { error: '--timeout takes whole seconds' }; }
    else if (a === '--since' && cmd === 'watch') {
      const v = String(rest[++i] ?? '');
      const at = SINCE_AT_RE.test(v) ? Date.parse(v) : NaN;
      if (Number.isFinite(at)) { o.sinceAt = at; o.sinceS = 0; } else { o.sinceS = num(v); o.sinceAt = null; }
      if (o.sinceS == null) return { error: '--since takes whole seconds or a UTC time like 2026-12-08T22:50:01Z' };
    }
    else if (a === '--pane' && cmd === 'watch') { o.pane = String(rest[++i] || ''); if (!PANE_RE.test(o.pane)) return { error: '--pane takes a pane id like %12' }; }
    else if (cmd === 'wait' && TASK_RE.test(a)) { if (!o.ids.includes(a)) o.ids.push(a); }
    else return { error: `unexpected argument: ${a}` };
  }
  if (cmd === 'wait' && !o.ids.length) return { error: 'fleet wait needs at least one task id (T- plus 6-12 hex digits)' };
  if (o.ids.length > WAIT_IDS_MAX) return { error: `at most ${WAIT_IDS_MAX} task ids` };
  if (cmd === 'watch' && !o.pane) {
    const p = String(env.TMUX_PANE || '');
    if (!PANE_RE.test(p)) return { error: 'fleet watch needs --pane %N outside tmux' };
    o.pane = p;
  }
  return o;
}

export function noticeText(v) {
  return `[tt-fleet] ${v.task_id} ${v.state}${v.reason ? ` (${v.reason})` : ''} (pane ${v.pane || '?'}). get_result to read.`;
}

const pick = (v) => ({
  task_id: v.task_id, state: v.state, reason: v.reason, pane: v.pane, window: v.window, from: v.from,
  harness: v.harness, result: v.result, ...(v.settling ? { settling: v.settling } : {}),
});

export async function fleetMain(args, deps = {}) {
  const fs = deps.fs || nodeFs;
  const env = deps.env || process.env;
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || ((ms) => new Promise((r) => { setTimeout(r, ms); }));
  const out = (s) => (deps.stdout || process.stdout).write(`${s}\n`);
  const err = (s) => (deps.stderr || process.stderr).write(`${s}\n`);
  const cli = deps.product || 'termtether';
  if (!args.length || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') { out(fleetUsage(cli)); return args.length ? 0 : 2; }
  const o = parseFleetArgs(args, env);
  if (o.error) { err(`${cli} fleet: ${o.error}`); err(fleetUsage(cli)); return 2; }
  const dir = join(String(deps.home || ''), '.local', 'state', cli, 'fleet');
  const pollMs = deps.pollMs || POLL_MS;
  const stopped = () => !!(deps.signal && deps.signal.aborted);

  let seen = '';
  let ledger = new Map();
  const load = () => {
    let st = null;
    try { st = fs.statSync(join(dir, LEDGER_FILE)); } catch { st = null; }
    const key = st ? `${st.size}:${st.mtimeMs}:${st.ino}` : '';
    if (key !== seen) { seen = key; ledger = st ? readLedger(dir, fs) : new Map(); }
    return ledger;
  };

  if (o.cmd === 'wait') {
    const deadline = o.timeoutS ? now() + o.timeoutS * 1000 : Infinity;
    for (;;) {
      const tasks = load();
      const missing = o.ids.filter((id) => !tasks.has(id));
      if (missing.length) {
        if (o.json) out(JSON.stringify({ met: false, error: 'no-such-task', missing }));
        err(`${cli} fleet: no such task: ${missing.join(' ')}`);
        return 3;
      }
      const views = o.ids.map((id) => taskView(tasks.get(id), now()));
      const settled = views.filter((v) => isSettled(v.state)).length;
      const met = o.all ? settled === views.length : settled > 0;
      if (met || now() >= deadline || stopped()) {
        if (o.json) out(JSON.stringify({ met, timed_out: !met, mode: o.all ? 'all' : 'any', tasks: views.map(pick) }));
        else for (const v of views) out(isSettled(v.state) ? noticeText(v) : `${v.task_id} ${v.state}${v.settling ? ' (turn ended; waiting on background work)' : ''}: not finished yet`);
        return met ? 0 : 1;
      }
      await sleep(Math.max(1, Math.min(pollMs, deadline - now())));
    }
  }

  const since = o.sinceAt != null ? o.sinceAt : now() - o.sinceS * 1000;
  const server = deps.server !== undefined ? deps.server
    : deps.serverStart !== undefined ? (deps.serverStart == null ? null : { start: deps.serverStart, id: null }) : tmuxServer(env);
  const ours = (t, start) => {
    if (!server) return null;
    if (typeof t.from_server === 'string' && t.from_server) return server.id ? t.from_server === server.id : null;
    return start >= server.start;
  };
  const told = new Map();
  for (;;) {
    const at = now();
    for (const t of load().values()) {
      if (t.from !== o.pane || (!o.all && !t.notify)) continue;
      const v = taskView(t, at);
      if (!isNotifiable(v.state) || told.get(t.id) === v.state) continue;
      const start = t.sent || t.created || 0;
      const mine = ours(t, start);
      if (mine === false && start < since) continue;
      const personNow = PERSON_NOW.has(v.state) && mine === true;
      if (!told.has(t.id) && !personNow && Math.max(t.updated || 0, start) < since && v.state === t.state) { told.set(t.id, v.state); continue; }
      told.set(t.id, v.state);
      out(o.json ? JSON.stringify(pick(v)) : noticeText(v));
    }
    if (stopped()) return 0;
    await sleep(pollMs);
  }
}
