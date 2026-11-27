import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { readLedger, taskView, isSettled, isNotifiable, LEDGER_FILE, TASK_RE, WAIT_IDS_MAX } from './box-mcp-fleet.mjs';

export const POLL_MS = 1000;
export const WAIT_TIMEOUT_S = 3600;
const PANE_RE = /^%\d{1,6}$/;

export function fleetUsage(cli = 'termtether') {
  return [
    `usage: ${cli} fleet wait <task_id>... [--all] [--timeout S] [--json]`,
    `       ${cli} fleet watch [--pane %N] [--all] [--since S] [--json]`,
    '  wait   blocks until a task ends or needs a person (with --all: every task), prints the states, exits 0;',
    '         exit 1 when --timeout seconds pass first (default 3600, 0 = no limit), 3 for a task id the ledger lacks (also one pruned during the wait).',
    '         Run it in the background.',
    '  watch  prints one line per state change of the notify_me tasks your pane (or --pane) dispatched;',
    '         --all: every task it dispatched. Runs until stopped: keep it under a Monitor.',
  ].join('\n');
}

export function parseFleetArgs(args, env = {}) {
  const [cmd, ...rest] = args;
  if (cmd !== 'wait' && cmd !== 'watch') return { error: cmd ? `unknown fleet command: ${cmd}` : 'a fleet command is required' };
  const o = { cmd, ids: [], all: false, json: false, timeoutS: WAIT_TIMEOUT_S, pane: '', sinceS: 0 };
  const num = (v) => (/^\d{1,7}$/.test(String(v)) ? Number(v) : null);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--json') o.json = true;
    else if (a === '--all') o.all = true;
    else if (a === '--timeout' && cmd === 'wait') { o.timeoutS = num(rest[++i]); if (o.timeoutS == null) return { error: '--timeout takes whole seconds' }; }
    else if (a === '--since' && cmd === 'watch') { o.sinceS = num(rest[++i]); if (o.sinceS == null) return { error: '--since takes whole seconds' }; }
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
  const sleep = deps.sleep || ((ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); }));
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

  const since = now() - o.sinceS * 1000;
  const told = new Map();
  for (;;) {
    const at = now();
    for (const t of load().values()) {
      if (t.from !== o.pane || (!o.all && !t.notify)) continue;
      const v = taskView(t, at);
      if (!isNotifiable(v.state) || told.get(t.id) === v.state) continue;
      if (!told.has(t.id) && (t.updated || 0) < since && v.state === t.state) { told.set(t.id, v.state); continue; }
      told.set(t.id, v.state);
      out(o.json ? JSON.stringify(pick(v)) : noticeText(v));
    }
    if (stopped()) return 0;
    await sleep(pollMs);
  }
}
