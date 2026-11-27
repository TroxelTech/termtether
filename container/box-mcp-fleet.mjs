import * as nodeFs from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { mayRequest } from './box-mcp-identity.mjs';
import { textTag } from './box-mcp-audit.mjs';
import { readFrom, readLastMessage, readEvents, ageOf, STALE_MS, LAST_MAX } from './box-mcp-agent-events.mjs';
import { EDGE_MS } from './box-mcp-fleet-bg.mjs';
import {
  loadPanes, resolvePane, inScope, proxyCall, auditAttempt, auditResult, auditRead, fenceUntrusted, AUDIT_DOWN_MSG,
  isShellCommand, agentOf, procRowsOf,
} from './box-mcp-tools.mjs';

export const ACK_MS = 15 * 1000;
export const STUCK_MS = STALE_MS;
export const WAIT_MAX_S = 120;
export const WAIT_IDS_MAX = 32;
export const TEXT_MAX = 4096;
export const TASKS_MAX = 500;
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const CONFLICT_MS = 30 * 60 * 1000;
const POLL_MS = 250;
const CAPTURE_LINES = 500;

export const TASK_RE = /^T-[0-9a-f]{6,12}$/;
const PANE_RE = /^%\d{1,6}$/;
const WS_RE = /^[A-Za-z0-9 ._-]{1,60}$/;
export const TERMINAL = Object.freeze(['done', 'failed', 'undelivered', 'unconfirmed', 'cancelled']);
const TERMINAL_SET = new Set(TERMINAL);
const OPEN_SET = new Set(['sent', 'running', 'needs_approval', 'waiting_input', 'cancelling']);
const QUEUED = 'queued';
const SETTLED_SET = new Set([...TERMINAL, 'needs_approval', 'waiting_input', 'stuck', 'hung', 'unknown']);
const NEEDS_PERSON = new Set(['needs_approval', 'waiting_input', 'stuck', 'hung']);
const NOTICE_PERSON = /^(input-|proxy-unavailable$)/;
const NOTIFY_SET = new Set([...TERMINAL, 'needs_approval', 'waiting_input', 'stuck', 'hung']);
export const CANCEL_MS = 30 * 1000;
export const CANCEL_WINDOWS = Object.freeze({ claude: 75 * 1000, codex: CANCEL_MS, grok: CANCEL_MS });
export const cancelWindow = (harness) => CANCEL_WINDOWS[harness] || CANCEL_MS;
export const INTERRUPT_KEYS = Object.freeze({ claude: 'Escape', codex: 'Escape', grok: 'C-c' });
export const RETRY_MS = 30 * 1000;
export const QUEUE_MAX = 100;
export const UNCONFIRMED_HOLD_MS = 2 * 60 * 1000;
export const DELIVERABLE = Object.freeze(['idle', 'waiting-input']);
export const NOTIFY_VIA = Object.freeze(['background', 'pane']);
export const BG_SCAN_MS = 2000;
export const BG_GRACE_MS = 15 * 1000;
export const SETTLE_MAX_MS = 30 * 60 * 1000;
const BG_NOTE_MS = 60 * 1000;
export const BG_LIVE_MS = 3 * BG_NOTE_MS;

export const marker = (id, from) => `[tt-task ${id} from ${from}]`;

export const SPAWN_TEMPLATES = Object.freeze({ claude: 'claude', codex: 'codex', grok: 'grok' });
export const SPAWN_WAIT_S = 30;
export const SPAWN_WAIT_MAX_S = 120;
export const HOOK_EVENTS = Object.freeze({
  claude: Object.freeze(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SessionEnd']),
  codex: Object.freeze(['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop', 'Interrupt', 'SessionEnd']),
  grok: Object.freeze(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'StopCancelled', 'SessionEnd']),
});

const SHOT_STATES = new Set(['done', 'failed', 'cancelled']);
const SHOT_SKIP = /^(followed-by-|resumed$|worker-exited$|worker-restarted$|pane-gone$)/;
const TURN_KINDS = new Set(['prompt-submitted', 'session-start', 'session-end']);
export const SHOT_MS = 2 * 60 * 1000;
export const SCREEN_LINES = 200;
export const SCREEN_TAIL = 60;
export const SCREEN_MAX = 16 * 1024;

export function finalTurn(capture, id) {
  const lines = String(capture || '').replace(/\s+$/, '').split('\n');
  const mine = (l) => l.includes(`[tt-task ${id} `);
  const any = (l) => l.includes('[tt-task T-');
  const at = lines.map(mine).lastIndexOf(true);
  let keep;
  let from;
  if (at >= 0) {
    if (lines.slice(at + 1).some(any)) return { text: '', from: 'later-task' };
    keep = lines.slice(at);
    from = 'marker';
  } else {
    keep = lines.slice(-SCREEN_TAIL);
    if (keep.some(any)) return { text: '', from: 'other-task' };
    from = 'tail';
  }
  let text = keep.join('\n').replace(/^\s*\n/, '');
  while (Buffer.byteLength(text, 'utf8') > SCREEN_MAX) {
    const nl = text.indexOf('\n');
    if (nl < 0) { text = text.slice(-Math.floor(SCREEN_MAX / 4)); break; }
    text = text.slice(nl + 1);
  }
  return { text, from };
}

export const notifyVia = (t) => (t && t.notify ? (t.notify_via === 'background' ? 'background' : 'pane') : null);

export function taskView(t, at, { stuckMs = STUCK_MS, cancelMs = null } = {}) {
  if (!t) return null;
  const bgLive = !!(t.settle && t.bg && t.bg.count > 0 && at - (t.bg.checked || 0) < BG_LIVE_MS);
  const stuck = t.state === 'running' && !bgLive && at - (t.progress || t.sent || 0) >= stuckMs;
  const hung = t.state === 'cancelling' && at - (t.cancel_at || 0) >= (cancelMs == null ? cancelWindow(t.harness) : cancelMs);
  return {
    task_id: t.id,
    state: stuck ? 'stuck' : hung ? 'hung' : t.state,
    pane: t.pane,
    window: t.window || null,
    workspace: t.workspace || null,
    from: t.from,
    harness: t.harness || null,
    attempt: t.attempt || 1,
    reason: t.reason || null,
    created: t.created,
    age_s: Math.floor(Math.max(0, at - (t.progress || t.sent || t.created || at)) / 1000),
    result: t.result ? { source: t.result, bytes: t.result_bytes || 0 } : null,
    ...(t.settle ? { settling: { since: t.settle.at, background: t.bg ? t.bg.count : 0 } } : {}),
    ...(t.q ? { queued: true } : {}),
    ...(t.notify ? { notify_me: true, notify_via: notifyVia(t) } : {}),
  };
}

export const isSettled = (state) => SETTLED_SET.has(state);
export const isNotifiable = (state) => NOTIFY_SET.has(state);


function readLines(file, fs) {
  try { return fs.readFileSync(file, 'utf8').split('\n'); } catch { return []; }
}

function cleanRow(o) {
  if (!o || typeof o !== 'object' || !TASK_RE.test(String(o.id || '')) || !PANE_RE.test(String(o.pane || ''))) return null;
  if (!OPEN_SET.has(o.state) && !TERMINAL_SET.has(o.state) && o.state !== QUEUED) return null;
  return o;
}

export const LEDGER_FILE = 'tasks.jsonl';

export function readLedger(dir, fs = nodeFs) {
  const out = new Map();
  for (const line of readLines(join(dir, LEDGER_FILE), fs)) {
    if (!line) continue;
    let o;
    try { o = cleanRow(JSON.parse(line)); } catch { o = null; }
    if (o) out.set(o.id, o);
  }
  return out;
}

export function createFleet({
  dir, eventsDir, now = () => Date.now(), fs = nodeFs, ackMs = ACK_MS, stuckMs = STUCK_MS, pollMs = 500,
  log = null, timers = true, cancelMs = null, retryMs = RETRY_MS, home = '', env = {},
  background = null, bgScanMs = BG_SCAN_MS, bgGraceMs = BG_GRACE_MS, settleMaxMs = SETTLE_MAX_MS, cli = 'termtether',
} = {}) {
  const tasks = new Map();
  const ctxOf = new Map();
  let cursor = '';
  let rows = 0;
  let syncing = null;
  let again = null;
  let timer = null;
  let stopped = false;
  let runtime = null;
  let paused = {};
  let holds = {};
  let members = {};
  const lastEv = new Map();
  const lastTurn = new Map();
  const noticeWait = new Map();
  const tried = new Map();
  let api = null;
  const file = join(dir, LEDGER_FILE);
  const resultsDir = join(dir, 'results');
  const queueDir = join(dir, 'queue');
  const cursorFile = join(dir, 'cursor');
  const panesFile = join(dir, 'queues.json');

  function ensureDir() {
    fs.mkdirSync(resultsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(queueDir, { recursive: true, mode: 0o700 });
    for (const d of [dir, resultsDir, queueDir]) try { fs.chmodSync(d, 0o700); } catch { /* empty */ }
    try { fs.chmodSync(file, 0o600); } catch { /* empty */ }
  }

  function note(msg) {
    try { if (typeof log === 'function') log(`box-mcp fleet: ${msg}`); } catch { /* empty */ }
  }

  function persist(t) {
    try {
      ensureDir();
      fs.appendFileSync(file, `${JSON.stringify(t)}\n`, { mode: 0o600 });
      rows += 1;
      if (rows > 2 * Math.max(tasks.size, 50)) compact();
    } catch (e) { note(`ledger not written: ${e && e.code}`); }
  }

  function compact() {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, [...tasks.values()].map((t) => `${JSON.stringify(t)}\n`).join(''), { mode: 0o600 });
    fs.renameSync(tmp, file);
    rows = tasks.size;
  }

  function prune() {
    const cut = now() - KEEP_MS;
    const done = [...tasks.values()].filter((t) => TERMINAL_SET.has(t.state)).sort((a, b) => (a.updated || 0) - (b.updated || 0));
    const over = Math.max(0, tasks.size - TASKS_MAX);
    const drop = done.filter((t, i) => i < over || (t.updated || 0) < cut).map((t) => t.id);
    for (const id of drop) {
      tasks.delete(id);
      ctxOf.delete(id);
      try { fs.rmSync(join(resultsDir, `${id}.txt`), { force: true }); } catch { /* empty */ }
      dropText(id);
    }
    return drop.length;
  }

  function load() {
    for (const line of readLines(file, fs)) {
      if (!line) continue;
      let o;
      try { o = cleanRow(JSON.parse(line)); } catch { o = null; }
      if (!o) continue;
      tasks.set(o.id, o);
      rows += 1;
    }
    const c = readLines(cursorFile, fs)[0] || '';
    cursor = /^\d{1,20}\.(?:e|[0-9a-f]{8}):\d{1,12}$/.test(c) ? c : '';
    try {
      const o = JSON.parse(fs.readFileSync(panesFile, 'utf8'));
      const clean = (m, ok) => Object.fromEntries(Object.entries(plain(m) ? m : {}).filter(([k, v]) => PANE_RE.test(k) && plain(v) && ok(v)));
      paused = clean(o.paused, (v) => TASK_RE.test(String(v.task || '')));
      holds = clean(o.holds, (v) => Number.isSafeInteger(v.at));
      members = clean(o.members, (v) => Object.prototype.hasOwnProperty.call(HOOK_EVENTS, v.harness) && Number.isSafeInteger(v.at));
      for (const m of [paused, holds, members]) for (const v of Object.values(m)) if (v.pane_pid !== undefined && !(Number.isSafeInteger(v.pane_pid) && v.pane_pid > 1)) delete v.pane_pid;
    } catch { /* empty */ }
    if (prune() || rows > tasks.size) try { if (tasks.size || rows) { ensureDir(); compact(); } } catch { /* empty */ }
  }

  function savePanes() {
    try {
      ensureDir();
      fs.writeFileSync(`${panesFile}.tmp`, `${JSON.stringify({ paused, holds, members })}\n`, { mode: 0o600 });
      fs.renameSync(`${panesFile}.tmp`, panesFile);
    } catch (e) { note(`queues.json not written: ${e && e.code}`); }
  }

  function update(t, patch) {
    const was = t.state;
    if (was === 'cancelling' && patch.state && patch.state !== 'cancelling') {
      if (patch.state === 'done') patch = { ...patch, state: 'cancelled', reason: patch.reason || 'interrupted' };
      else if (!TERMINAL_SET.has(patch.state)) { patch = { ...patch }; delete patch.state; }
    }
    Object.assign(t, patch, { updated: now() });
    if (!t.result && !t.shot && t.acked && SHOT_STATES.has(t.state) && !SHOT_SKIP.test(t.reason || '')) t.shot = 'due';
    persist(t);
    if (t.q && t.state !== was) {
      if ((t.state === 'undelivered' || t.state === 'unconfirmed') && was !== 'unconfirmed' && was !== 'undelivered') pauseQueue(t);
      else if (t.state === 'done' && paused[t.pane] && paused[t.pane].task === t.id) { delete paused[t.pane]; savePanes(); }
    }
    return t;
  }

  function pauseQueue(t) {
    paused[t.pane] = { task: t.id, reason: t.reason || t.state, state: t.state, at: now(), ...(t.pane_pid ? { pane_pid: t.pane_pid } : {}) };
    savePanes();
  }


  function writeText(id, text) {
    ensureDir();
    const out = join(queueDir, `${id}.txt`);
    fs.writeFileSync(`${out}.tmp`, text, { mode: 0o600 });
    fs.renameSync(`${out}.tmp`, out);
  }
  function readText(id) {
    try {
      const f = join(queueDir, `${id}.txt`);
      if (!fs.lstatSync(f).isFile()) return null;
      return fs.readFileSync(f, 'utf8');
    } catch { return null; }
  }
  function dropText(id) {
    try { fs.rmSync(join(queueDir, `${id}.txt`), { force: true }); } catch { /* empty */ }
  }

  function saveResult(t, ev) {
    const text = readLastMessage({ dir: eventsDir, pane: t.pane, fs });
    const bytes = text == null ? 0 : Buffer.byteLength(text, 'utf8');
    if (!text || !ev.last_message_bytes || bytes !== ev.last_message_bytes) return { result: null, result_bytes: 0 };
    try {
      ensureDir();
      const out = join(resultsDir, `${t.id}.txt`);
      fs.writeFileSync(`${out}.tmp`, text.slice(0, LAST_MAX), { mode: 0o600 });
      fs.renameSync(`${out}.tmp`, out);
      return { result: 'stop-hook', result_bytes: bytes };
    } catch (e) {
      note(`result not written: ${e && e.code}`);
      return { result: null, result_bytes: 0 };
    }
  }

  function openOn(pane) {
    const out = [];
    for (const t of tasks.values()) if (t.pane === pane && OPEN_SET.has(t.state)) out.push(t);
    return out;
  }

  function applyTagged(t, ev) {
    if (t.state === 'done' || t.state === 'failed') return;
    const base = { progress: Math.max(t.progress || 0, ev.ts), pane_state: ev.state };
    if (ev.session) base.session = ev.session;
    if (ev.harness) base.harness = ev.harness;
    if (!t.acked && ev.kind !== 'session-end') {
      base.acked = ev.ts;
      base.reason = t.state === 'undelivered' || t.state === 'unconfirmed' ? 'late-ack' : null;
    }
    if (ev.kind === 'prompt-submitted') {
      for (const o of openOn(t.pane)) {
        if (o !== t && o.state !== 'sent') update(o, { state: 'done', reason: `followed-by-${t.id}`, settle: null, ended: ev.ts });
      }
    }
    const going = t.settle ? { settle: null, bg: null } : {};
    switch (ev.kind) {
      case 'prompt-submitted':
      case 'working':
        update(t, { ...base, ...going, state: 'running' }); break;
      case 'needs-approval':
        update(t, { ...base, ...going, state: 'needs_approval' }); break;
      case 'waiting-input':
        update(t, { ...base, ...going, state: 'waiting_input' }); break;
      case 'finished':
        turnEnded(t, ev, base); break;
      case 'failed':
        update(t, { ...base, ...saveResult(t, ev), settle: null, state: 'failed', reason: 'turn-failed', ended: ev.ts }); break;
      case 'session-end':
        exited(t, ev, base); break;
      default: break;
    }
  }

  function turnEnded(t, ev, base, ...why) {
    const r = saveResult(t, ev);
    const res = r.result || !t.result ? r : {};
    const reason = why.length ? { reason: why[0] } : {};
    if (!background || t.state === 'cancelling') {
      update(t, { ...base, ...res, ...reason, settle: null, state: 'done', ended: ev.ts });
      return;
    }
    update(t, { ...base, ...res, state: 'running', settle: { at: ev.ts, ...reason } });
    kick();
  }

  function exited(t, ev, base) {
    if (t.settle && t.state === 'running') update(t, { ...base, settle: null, state: 'done', reason: 'worker-exited', ended: t.settle.at });
    else update(t, { ...base, settle: null, state: 'failed', reason: 'worker-exited', ended: ev.ts });
  }

  function applyUntagged(t, ev) {
    if (ev.ts < (t.sent || 0)) return;
    const base = { progress: Math.max(t.progress || 0, ev.ts), pane_state: ev.state };
    if (ev.kind === 'session-start' && ev.session && t.session && ev.session === t.session) {
      if (ev.source && ev.source !== 'compact') update(t, { ...base, settle: null, state: 'done', reason: 'resumed', ended: ev.ts });
      else update(t, { progress: base.progress, cont: ev.ts });
      return;
    }
    if (ev.kind === 'session-end') { exited(t, ev, base); return; }
    if (ev.kind === 'session-start') {
      update(t, { ...base, settle: null, state: 'failed', reason: 'worker-restarted', ended: ev.ts });
      return;
    }
    if (t.state === 'sent') {
      if (ev.kind === 'prompt-submitted' && !t.foreign) update(t, { foreign: ev.ts });
      return;
    }
    if (ev.kind === 'prompt-submitted') {
      const asked = t.state === 'waiting_input' || t.state === 'needs_approval';
      update(t, { ...base, settle: null, bg: null, state: 'running', ...(asked ? { answered: ev.ts } : { interjected: ev.ts }) });
      return;
    }
    if (!t.answered && !t.cont && !t.interjected && !t.woke && !t.settle) return;
    const going = t.settle ? { settle: null, bg: null, woke: ev.ts } : {};
    switch (ev.kind) {
      case 'working':
        update(t, { ...base, ...going, state: 'running' }); break;
      case 'needs-approval':
        update(t, { ...base, ...going, state: 'needs_approval' }); break;
      case 'waiting-input':
        update(t, { ...base, ...going, state: 'waiting_input' }); break;
      case 'finished':
        turnEnded(t, ev, base, t.answered ? 'answered-untagged' : null); break;
      case 'failed':
        update(t, { ...base, ...saveResult(t, ev), settle: null, state: 'failed', reason: 'turn-failed', ended: ev.ts }); break;
      default: break;
    }
  }

  function busyOn(pane) {
    const open = openOn(pane)[0];
    if (open) return open;
    for (const t of tasks.values()) if (t.pane === pane && t.state === 'unconfirmed' && !t.cleared) return t;
    return null;
  }

  function apply(ev) {
    if (ev.ts > (lastEv.get(ev.pane) || 0)) lastEv.set(ev.pane, ev.ts);
    if (TURN_KINDS.has(ev.kind) && ev.ts > (lastTurn.get(ev.pane) || 0)) lastTurn.set(ev.pane, ev.ts);
    const pz = paused[ev.pane];
    if (pz && ev.kind === 'prompt-submitted' && !ev.task && ev.ts > pz.at && !(holds[ev.pane] && ev.ts >= holds[ev.pane].at)) {
      delete paused[ev.pane];
      savePanes();
    }
    const h = holds[ev.pane];
    if (h && ev.ts >= h.at && (ev.kind === 'prompt-submitted' || ev.kind === 'finished' || ev.kind === 'session-end'
      || (ev.kind === 'session-start' && ev.source !== 'compact'))) {
      unhold(ev.pane, false);
    }
    for (const o of tasks.values()) {
      if (o.pane !== ev.pane || o.state !== 'unconfirmed' || o.cleared || ev.ts < (o.sent || 0)) continue;
      if (ev.kind === 'prompt-submitted' || ev.kind === 'finished') update(o, { cleared: ev.ts });
      else if (ev.kind === 'session-end' || (ev.kind === 'session-start' && !(ev.session && ev.session === o.session && ev.source === 'compact'))) {
        update(o, { state: 'undelivered', reason: 'session-changed', cleared: ev.ts });
      }
    }
    const t = ev.task ? tasks.get(ev.task) : null;
    if (t && t.pane === ev.pane) { applyTagged(t, ev); return; }
    for (const o of openOn(ev.pane)) applyUntagged(o, ev);
  }

  function follow() {
    if (!eventsDir) return;
    const keep = (e) => (!!e.task && tasks.has(e.task)) || panesWithTasks.has(e.pane);
    let panesWithTasks = new Set();
    for (let i = 0; i < 50; i++) {
      panesWithTasks = new Set([...tasks.values()].flatMap((t) => (t.notify ? [t.pane, t.notify] : [t.pane])));
      for (const p of Object.keys(holds)) panesWithTasks.add(p);
      const r = readFrom({ dir: eventsDir, cursor, limit: 500, keep, fs });
      for (const ev of r.events) apply(ev);
      if (r.cursor && r.cursor !== cursor) {
        cursor = r.cursor;
        try { ensureDir(); fs.writeFileSync(cursorFile, `${cursor}\n`, { mode: 0o600 }); } catch { /* empty */ }
      }
      if (!r.more) break;
    }
  }

  async function overdue(t) {
    const m = ctxOf.get(t.id);
    if (!m || (t.attempt || 1) >= 2) {
      update(t, { state: 'undelivered', reason: m ? 'no-ack' : 'no-ack-after-restart', ended: now() });
      ctxOf.delete(t.id);
      return;
    }
    const unconfirmed = (reason) => { update(t, { state: 'unconfirmed', reason, ended: now() }); ctxOf.delete(t.id); };
    if (t.foreign) { update(t, { cleared: t.foreign }); unconfirmed('prompt-after-send'); return; }
    const loaded = await panesOf(m.ctx);
    if (!loaded.ok) { unconfirmed('proxy-unavailable'); return; }
    const pane = loaded.panes.find((p) => p.id === t.pane);
    if (!pane) { update(t, { state: 'failed', reason: 'pane-gone', ended: now() }); ctxOf.delete(t.id); return; }
    const sig = paneSignal(pane, eventsDir, fs);
    if (!sig || !DELIVERABLE.includes(sig.state) || sig.ts >= (t.sent || 0)) { unconfirmed('pane-moved'); return; }
    const screen = await screenOf(m.ctx, t.pane);
    if (!screen || !m.screen || screen !== m.screen) { unconfirmed('screen-changed'); return; }
    follow();
    if (t.state !== 'sent' || t.foreign) return;
    update(t, { attempt: 2, sent: now() });
    const sent = await type(m.ctx, t, m.text);
    if (!sent) update(t, { state: 'undelivered', reason: 'retry-not-sent', ended: now() });
  }

  async function syncOnce() {
    follow();
    const due = [...tasks.values()].filter((t) => t.state === 'sent' && now() - (t.sent || 0) >= ackMs);
    for (const t of due) {
      try { await overdue(t); } catch (e) { note(`retry: ${e && e.message}`); }
    }
    if (due.length) follow();
    try { await settleDue(); } catch (e) { note(`settle: ${e && e.message}`); }
    try { await shootDue(); } catch (e) { note(`screen result: ${e && e.message}`); }
    for (const t of tasks.values()) if (TERMINAL_SET.has(t.state)) ctxOf.delete(t.id);
    if (runtime) {
      try { await service(); } catch (e) { note(`queue/notice: ${e && e.message}`); }
    }
  }

  function sync() {
    if (syncing) {
      if (!again) again = syncing.catch(() => {}).then(() => { again = null; return sync(); });
      return again;
    }
    syncing = syncOnce().finally(() => { syncing = null; });
    return syncing;
  }


  const scanAt = new Map();
  const goneAt = new Map();

  function settled(t, extra = {}) {
    const s = t.settle || {};
    scanAt.delete(t.id);
    goneAt.delete(t.id);
    const reason = Object.prototype.hasOwnProperty.call(s, 'reason') ? { reason: s.reason } : {};
    update(t, { ...reason, ...extra, settle: null, state: 'done', ended: s.at || now() });
  }

  async function settleDue() {
    for (const id of [...scanAt.keys()]) { const o = tasks.get(id); if (!o || !o.settle) { scanAt.delete(id); goneAt.delete(id); } }
    const open = [...tasks.values()].filter((t) => t.settle && t.state === 'running');
    if (!open.length) return;
    if (!background) { for (const t of open) settled(t); return; }
    if (!runtime) return;
    const at = now();
    const want = open.filter((t) => { const p = scanAt.get(t.id) || 0; return at - p >= bgScanMs || at < p; });
    if (!want.length) return;
    const loaded = await panesOf(daemonCtx(''));
    if (!loaded.ok) return;
    let snap = null;
    try { snap = await background.snapshot(); } catch { snap = null; }
    for (const t of want) {
      if (!t.settle || t.state !== 'running') continue;
      scanAt.set(t.id, at);
      const pane = loaded.panes.find((p) => p.id === t.pane);
      if (!pane || (Number.isSafeInteger(t.pane_pid) && Number.isSafeInteger(pane.pane_pid) && pane.pane_pid !== t.pane_pid)) continue;
      if (at - t.settle.at >= settleMaxMs) { settled(t, { reason: 'background-still-running' }); continue; }
      let pids = null;
      try { pids = snap && pane.pane_pid ? background.pids(snap, { panePid: pane.pane_pid, from: t.acked || t.sent || 0, to: t.settle.at - EDGE_MS }) : null; } catch { pids = null; }
      if (!Array.isArray(pids)) { settled(t, { bg_check: 'unknown' }); continue; }
      if (pids.length) {
        goneAt.delete(t.id);
        const b = t.bg || {};
        if (b.count !== pids.length || at - (b.checked || 0) >= BG_NOTE_MS) update(t, { bg: { count: pids.length, since: b.since || at, checked: at } });
        continue;
      }
      if (t.bg && t.bg.count > 0) {
        if (!goneAt.has(t.id)) goneAt.set(t.id, at);
        if (at - goneAt.get(t.id) < bgGraceMs) continue;
      }
      settled(t);
    }
  }


  function shotGone(t) {
    const end = t.ended || 0;
    if ((lastTurn.get(t.pane) || 0) > end) return true;
    if (holds[t.pane] && holds[t.pane].at > end) return true;
    for (const o of tasks.values()) if (o !== t && o.pane === t.pane && (o.sent || 0) > end) return true;
    return false;
  }

  async function shoot(t, ctx) {
    if (!t || t.shot !== 'due') return t;
    if (now() - (t.ended || 0) > SHOT_MS || shotGone(t)) return update(t, { shot: 'missed' });
    if (!ctx || panes.has(t.pane)) return t;
    panes.add(t.pane);
    let cap;
    try { cap = await captureOf(ctx, t.pane, SCREEN_LINES); } finally { panes.delete(t.pane); }
    follow();
    if (t.shot !== 'due' || cap == null) return t;
    const newer = eventsDir && readEvents({ dir: eventsDir, pane: t.pane, fs }).some((e) => TURN_KINDS.has(e.kind) && e.ts > (t.ended || 0));
    if (newer || shotGone(t)) return update(t, { shot: 'missed', shot_why: 'newer-turn' });
    const { text, from } = finalTurn(cap, t.id);
    if (!text.trim()) return update(t, { shot: 'missed', shot_why: from === 'marker' || from === 'tail' ? 'empty' : from });
    try {
      ensureDir();
      const out = join(resultsDir, `${t.id}.txt`);
      fs.writeFileSync(`${out}.tmp`, text, { mode: 0o600 });
      fs.renameSync(`${out}.tmp`, out);
    } catch (e) {
      note(`screen result not written: ${e && e.code}`);
      return update(t, { shot: 'missed' });
    }
    return update(t, { shot: 'taken', shot_from: from, result: 'screen', result_bytes: Buffer.byteLength(text, 'utf8') });
  }

  async function shootDue() {
    for (const t of [...tasks.values()]) {
      if (t.shot !== 'due') continue;
      const m = ctxOf.get(t.id);
      await shoot(t, runtime ? daemonCtx(t.from) : m ? m.ctx : null);
    }
  }


  function setMember(pane, m) {
    if (m) members[pane] = m; else delete members[pane];
    savePanes();
  }


  function daemonCtx(from) {
    return { ...runtime, signal: undefined, caller: { verification: 'fleet', agent: 'fleet', pane: { id: from || '' }, scope: DAEMON_SCOPE } };
  }

  function queuedOn(pane) {
    return [...tasks.values()].filter((t) => t.pane === pane && t.state === QUEUED).sort((a, b) => (a.queued - b.queued) || (a.seq || 0) - (b.seq || 0));
  }

  function queuedPanes() {
    const out = new Set();
    for (const t of tasks.values()) if (t.state === QUEUED) out.add(t.pane);
    return [...out];
  }

  function pendingNotices() {
    const out = new Map();
    for (const t of tasks.values()) {
      if (notifyVia(t) !== 'pane') continue;
      const v = view(t);
      if (!NOTIFY_SET.has(v.state) || t.notified === v.state) continue;
      if (!out.has(t.notify)) out.set(t.notify, []);
      out.get(t.notify).push(v);
    }
    return out;
  }

  function due(key, sig, at) {
    const p = tried.get(key);
    if (p && p.sig === sig && at - p.at < retryMs && at >= p.at) return false;
    tried.set(key, { sig, at });
    return true;
  }

  async function service() {
    const at = now();
    const jobs = [];
    for (const pane of queuedPanes()) {
      if (paused[pane]) continue;
      const head = queuedOn(pane)[0];
      if (head && due(`q${pane}`, `${head.id}|${lastEv.get(pane) || 0}`, at)) jobs.push({ kind: 'queue', pane, head });
    }
    const pending = pendingNotices();
    for (const p of noticeWait.keys()) if (!pending.has(p)) noticeWait.delete(p);
    for (const [pane, list] of pending) {
      if (!noticeWait.has(pane)) noticeWait.set(pane, { since: at, reason: 'not-tried' });
      const sig = `${list.map((v) => `${v.task_id}:${v.state}`).join(',')}|${lastEv.get(pane) || 0}|${holds[pane] ? holds[pane].at : 0}`;
      if (due(`n${pane}`, sig, at)) jobs.push({ kind: 'notice', pane, list });
    }
    for (const j of jobs) {
      if (stopped) return;
      const loaded = await panesOf(daemonCtx(''));
      if (!loaded.ok) return;
      reap(loaded.panes);
      const pane = loaded.panes.find((p) => p.id === j.pane);
      if (j.kind === 'queue') {
        if (!pane || j.head.state !== QUEUED || paused[j.pane]) continue;
        const text = readText(j.head.id);
        if (text == null) { update(j.head, { state: 'failed', reason: 'queue-text-lost', ended: now() }); continue; }
        const head = j.head;
        const r = await deliver(api, daemonCtx(head.from), {
          pane, id: head.id, from: head.from, text, only: ['idle'], quiet: true,
          still: () => tasks.get(head.id) === head && head.state === QUEUED && !paused[head.pane],
        });
        if (r.state === 'sent' || r.state === 'unconfirmed') dropText(head.id);
      } else if (!pane) {
        for (const v of j.list) { const t = tasks.get(v.task_id); if (t) update(t, { notified: v.state, notice_lost: true }); }
      } else {
        const r = await notice(api, daemonCtx(j.pane), pane, j.list);
        if (r === 'sent') noticeWait.delete(j.pane);
        else if (noticeWait.has(j.pane)) noticeWait.get(j.pane).reason = r;
      }
    }
  }

  function reap(panes) {
    const pids = new Map((panes || []).map((p) => [p.id, Number.isSafeInteger(p.pane_pid) ? p.pane_pid : null]));
    const here = (id, rec) => pids.has(id) && !(rec && Number.isSafeInteger(rec.pane_pid) && pids.get(id) != null && pids.get(id) !== rec.pane_pid);
    let dirty = false;
    for (const p of Object.keys(holds)) if (!here(p, holds[p])) { delete holds[p]; dirty = true; }
    for (const p of Object.keys(members)) if (!here(p, members[p])) { delete members[p]; dirty = true; }
    for (const p of Object.keys(paused)) if (!here(p, paused[p])) { delete paused[p]; dirty = true; }
    for (const m of [holds, members, paused]) {
      for (const [p, rec] of Object.entries(m)) if (rec.pane_pid === undefined && pids.get(p)) { rec.pane_pid = pids.get(p); dirty = true; }
    }
    if (dirty) savePanes();
    for (const t of tasks.values()) {
      if (here(t.pane, t)) continue;
      if (OPEN_SET.has(t.state) || t.state === QUEUED) {
        update(t, { state: 'failed', reason: 'pane-gone', ended: now() });
        dropText(t.id);
      }
      else if (t.state === 'unconfirmed' && !t.cleared) update(t, { state: 'undelivered', reason: 'pane-gone', cleared: now() });
    }
  }

  function openCount() {
    let n = 0;
    for (const t of tasks.values()) if (OPEN_SET.has(t.state)) n += 1;
    return n;
  }

  function active() {
    if (openCount()) return true;
    for (const t of tasks.values()) if (t.state === QUEUED || t.shot === 'due' || (notifyVia(t) === 'pane' && t.notified !== view(t).state && NOTIFY_SET.has(view(t).state))) return true;
    return false;
  }

  function tick() {
    timer = null;
    if (stopped) return;
    sync().catch(() => {}).finally(() => { if (active()) kick(); });
  }

  function kick() {
    if (!timers || stopped || timer) return;
    timer = setTimeout(tick, pollMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function view(t) {
    return taskView(t, now(), { stuckMs, cancelMs });
  }

  function create(row, ctx, text, screen = null) {
    const prev = tasks.get(row.id);
    if (prev && prev.state !== QUEUED) return null;
    const base = prev || {};
    const t = Object.assign(base, { v: 1, ...row, screen, attempt: 1, created: base.created || now(), sent: now(), updated: now(), state: 'sent' });
    tasks.set(t.id, t);
    persist(t);
    ctxOf.set(t.id, { ctx: Object.assign(Object.create(null), ctx, { signal: undefined }), text, screen });
    prune();
    kick();
    return t;
  }

  function readResult(id) {
    try {
      const f = join(resultsDir, `${id}.txt`);
      const st = fs.lstatSync(f);
      if (!st.isFile()) return null;
      return fs.readFileSync(f, 'utf8');
    } catch { return null; }
  }

  function settle(t, patch) {
    ctxOf.delete(t.id);
    return update(t, { ...patch, ended: now() });
  }

  const ids = new Map();
  const panes = new Set();
  function reserveId(id) {
    let done;
    ids.set(id, new Promise((r) => { done = r; }));
    return () => { ids.delete(id); done(); };
  }

  let seq = 0;
  function enqueue(row, text) {
    writeText(row.id, text);
    const t = { v: 1, ...row, q: 1, seq: (seq += 1), created: now(), queued: now(), updated: now(), state: QUEUED };
    tasks.set(t.id, t);
    persist(t);
    kick();
    return t;
  }

  function dequeue(t, reason) {
    dropText(t.id);
    return settle(t, { state: 'cancelled', reason });
  }

  function cancelling(t, by) {
    update(t, { state: 'cancelling', cancel_at: now(), cancel_by: by, cancel_from: t.state });
    kick();
    return t;
  }

  function uncancel(t) {
    if (t.state !== 'cancelling') return t;
    const back = t.cancel_from && OPEN_SET.has(t.cancel_from) ? t.cancel_from : 'running';
    Object.assign(t, { state: back, cancel_at: null, cancel_by: null, cancel_from: null, updated: now() });
    persist(t);
    return t;
  }

  function resume(pane) {
    if (!paused[pane]) return false;
    delete paused[pane];
    tried.delete(`q${pane}`);
    savePanes();
    kick();
    return true;
  }

  function hold(pane, h) {
    if (h) holds[pane] = h; else delete holds[pane];
    savePanes();
  }

  function unhold(pane, back) {
    const h = holds[pane];
    if (!h) return;
    delete holds[pane];
    savePanes();
    if (back && h.unsure) for (const id of h.tasks || []) { const t = tasks.get(id); if (t) update(t, { notified: null }); }
  }

  function attach(rt) {
    if (!rt || typeof rt !== 'object' || runtime) return;
    runtime = rt;
    if (active()) kick();
  }

  function stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; }

  load();
  for (const t of tasks.values()) if (Number.isSafeInteger(t.seq) && t.seq > seq) seq = t.seq;
  api = {
    get: (id) => tasks.get(id) || null,
    all: () => [...tasks.values()],
    openOn, busyOn, openCount, view, create, settle, sync, reap, readResult, stop, kick, now, eventsDir, fs,
    enqueue, dequeue, queuedOn, cancelling, resume, attach, hold, unhold, readText, patch: update, cli,
    pausedOn: (pane) => paused[pane] || null,
    pendingNotices: () => [...pendingNotices()].map(([pane, list]) => {
      const w = noticeWait.get(pane) || { since: now(), reason: 'not-tried' };
      return { pane, since: w.since, reason: holds[pane] ? 'notice-unconfirmed' : w.reason, tasks: list.map((v) => ({ task_id: v.task_id, state: v.state, pane: v.pane })) };
    }),
    uncancel,
    heldOn: (pane) => holds[pane] || null,
    allPaused: () => ({ ...paused }),
    allHolds: () => ({ ...holds }),
    attached: () => !!runtime,
    idPending: (id) => ids.get(id) || null,
    reserveId,
    shoot,
    member: (pane) => members[pane] || null,
    allMembers: () => ({ ...members }),
    setMember,
    home, env,
    paneReserved: (id) => panes.has(id),
    reservePane: (id) => { panes.add(id); return () => panes.delete(id); },
  };
  if (active()) kick();
  return api;
}

const DAEMON_SCOPE = Object.freeze({ tools: '*', write: true, workspaces: '*' });


export const PROXY_MS = 5000;
const SLOW = Object.freeze({ ok: false, error: 'The box proxy did not answer in time.' });

function bounded(p, ms, fallback, signal = null) {
  return new Promise((resolve) => {
    let t = null;
    const done = (v) => { if (t) clearTimeout(t); if (signal) signal.removeEventListener('abort', onAbort); resolve(v); };
    const onAbort = () => done(fallback);
    t = setTimeout(() => done(fallback), Math.max(0, ms));
    if (signal) { if (signal.aborted) { done(fallback); return; } signal.addEventListener('abort', onAbort, { once: true }); }
    Promise.resolve(p).then(done, () => done(fallback));
  });
}

const pcall = (ctx, method, path, body) => bounded(proxyCall(ctx, method, path, body), PROXY_MS, SLOW);
const panesOf = (ctx) => bounded(loadPanes(ctx), PROXY_MS, SLOW);

async function screenOf(ctx, pane) {
  const cap = await pcall(ctx, 'GET', `/__termtether/capture?t=${encodeURIComponent(pane)}&lines=${CAPTURE_LINES}`);
  return cap.ok ? createHash('sha256').update(String(cap.text)).digest('hex').slice(0, 16) : null;
}

async function type(ctx, t, text) {
  const line = { tool: 'dispatch', args: { text }, target: { pane: t.pane, window: t.window || '', task: t.id } };
  if (!auditAttempt(ctx, line)) return false;
  const sent = await pcall(ctx, 'POST', '/__termtether/send', { win: t.pane, text: `${marker(t.id, t.from)} ${text}`, enter: true });
  const good = !!(sent.ok && sent.json && sent.json.ok === true);
  auditResult(ctx, { ...line, outcome: good ? 'ok' : 'error' });
  return good;
}

function paneSignal(pane, eventsDir, fs) {
  const opt = pane.agentState || null;
  let ev = null;
  if (eventsDir) {
    const evs = readEvents({ dir: eventsDir, pane: pane.id, fs });
    if (evs.length) ev = evs[evs.length - 1];
  }
  if (!ev) return opt;
  if (!opt) return ev;
  if (ev.ts === opt.ts && ev.harness && ev.harness !== opt.harness) return { ...opt, harness: ev.harness };
  return opt;
}


const schema = (properties, required = []) => ({
  type: 'object', properties, additionalProperties: false, ...(required.length ? { required } : {}),
});
const str = (min, max, pattern) => ({ type: 'string', minLength: min, maxLength: max, ...(pattern ? { pattern } : {}) });
const ann = (readOnly) => Object.freeze({ readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false });
const TASK_ID = str(8, 14, '^T-[0-9a-f]{6,12}$');
const VIA = Object.freeze({ type: 'string', enum: [...NOTIFY_VIA] });

export const FLEET_CATALOG = Object.freeze([
  {
    name: 'dispatch', write: true,
    description: 'Give an agent pane (Claude Code, Codex, Grok with TermTether hooks) a task. With notify_me: true you can end your turn instead of holding a wait. notify_via defaults to background when you are Claude Code, else pane. With background nothing is typed into your pane: the reply names a shell command, `<cli> fleet wait <task_id>`, to run in the background (Claude Code: Bash with run_in_background), which exits when the task ends or needs a person, or keep one `<cli> fleet watch` running under a Monitor for all your notify_me tasks; your harness shows that as a background event, not as a user turn. notify_via pane types one line into your own pane instead (`[tt-fleet] T-... done (pane %N). get_result to read.`), only when your pane is idle and its input line is shown empty; otherwise that notice waits, and fleet_status, wait and queue_status list it in pending_notices. A task is done when the worker is idle with no background work (a background shell, a Monitor) left from its turn, not at its first turn end; until then it is running with `settling`. Types `[tt-task <id> from <your pane>] <text>` and Enter, only when the pane\'s last hook signal is idle or waiting-input, it has no open task and its processes do not show a shell there now; otherwise returns state `refused` and types nothing (a refusal is not final: dispatch again later). Returns at once with state `sent`: the task becomes `running` when the worker\'s prompt hook reports its id, and `undelivered` or `unconfirmed` (it may have landed; check the pane) when none does within 15 s. To answer a task\'s question, type into its pane with send_to_pane: the task stays open and ends with that turn. Pass your own task_id (T- plus 6-12 hex digits) to make a retry safe: the same id returns the existing task and types nothing. `warnings` names other orchestrators dispatching to the same pane or workspace; they never block. Then call wait.',
    inputSchema: schema({ target: str(1, 80), text: str(1, TEXT_MAX), task_id: TASK_ID, notify_me: { type: 'boolean', default: false }, notify_via: VIA }, ['target', 'text']),
    annotations: ann(false),
  },
  {
    name: 'enqueue', write: true,
    description: 'Put a task on an agent pane\'s queue (first in, first out, kept across daemon restarts). Each time that worker\'s turn ends (idle), the daemon types the next one through the same path and checks as dispatch, keeping the worker\'s context (no /clear). A refused try stays queued and is tried again on the next idle. A task that ends undelivered or unconfirmed pauses the queue and shows in fleet_status needs_person: check the pane, then enqueue with resume: true (text optional); a person\'s own prompt in that pane also lifts the pause. task_id, notify_me and notify_via as in dispatch. Returns the task: `sent` when it went out at once, else `queued` with its position.',
    inputSchema: schema({ target: str(1, 80), text: str(1, TEXT_MAX), task_id: TASK_ID, notify_me: { type: 'boolean', default: false }, notify_via: VIA, resume: { type: 'boolean', default: false } }, ['target']),
    annotations: ann(false),
  },
  {
    name: 'queue_status', write: false,
    description: 'The task queues in scope, of one pane (target) or one workspace: depth, the oldest item\'s age, the head, the items, the worker\'s hook state, and whether the queue is paused (by which task, and why).',
    inputSchema: schema({ target: str(1, 80), workspace: str(1, 60, '^[A-Za-z0-9 ._-]{1,60}$') }),
    annotations: ann(true),
  },
  {
    name: 'cancel', write: true,
    description: 'Cancel a task. A queued one is taken out of its queue. A running one (or one waiting on a question or a permission prompt) gets its harness\'s interrupt key once (Escape for Claude Code and Codex, Ctrl+C for Grok) and is `cancelling`; it becomes `cancelled` when its turn ends, and `hung` (in needs_person) if no end comes within 75 s for Claude Code or 30 s for Codex and Grok. Nothing more is sent and the process is never killed. A task not acknowledged yet is refused: wait, then cancel again.',
    inputSchema: schema({ task_id: TASK_ID }, ['task_id']),
    annotations: ann(false),
  },
  {
    name: 'wait', write: false,
    description: 'Wait for dispatched tasks. Returns when any (mode any, default) or all (mode all) of task_ids is done, failed, undelivered, unconfirmed, cancelled, needs_approval, waiting_input, hung (cancelled with no turn end in 75 s for Claude Code, 30 s otherwise) or stuck (running with no hook event for 10 minutes), or when timeout_s (1-120, default 60) passes, and always with every id\'s state. Call again to keep waiting; do not loop on read_pane.',
    inputSchema: schema({
      task_ids: { type: 'array', items: TASK_ID, minItems: 1, maxItems: WAIT_IDS_MAX },
      mode: { type: 'string', enum: ['any', 'all'], default: 'any' },
      timeout_s: { type: 'integer', minimum: 1, maximum: WAIT_MAX_S, default: 60 },
    }, ['task_ids']),
    annotations: ann(true),
  },
  {
    name: 'fleet_status', write: false,
    description: 'The agent panes in scope (or in one workspace): harness, hook state, seconds since the last event, `stale` (working or waiting with no event for 10 minutes), and the current task and who dispatched it. Also each pane\'s queue, the open tasks, `needs_person` (tasks waiting on a permission prompt or a question, stuck or hung, and paused queues: tell the owner), `pending_notices` (notices not typed yet into an orchestrator pane in scope, and into the caller\'s own pane even when a workspace filter leaves that pane out; the same notices wait and queue_status report to that caller), and `conflicts`: two orchestrators dispatching to the same pane or into the same workspace (a warning, never a block).',
    inputSchema: schema({ workspace: str(1, 60, '^[A-Za-z0-9 ._-]{1,60}$') }),
    annotations: ann(true),
  },
  {
    name: 'spawn_agent', write: true,
    description: 'Start a new agent in a workspace: opens a window there and types the harness\'s fixed command into its shell (`command claude`, `command codex` or `command grok`; no flags can be passed), in cwd (a directory under your home, not hidden; default home), and names the window `name`. Waits until the agent\'s own hook reports its first idle (up to timeout_s, default 30, at most 120) and returns its pane, ready for dispatch. If it does not get there (the CLI is not installed, a folder-trust or login prompt, hooks missing or not trusted), returns state `not-ready` with the reason and what is on screen (untrusted: the visible pane plus recent scrollback, bounded, so a menu above a footer is included), and fleet_status lists the pane in needs_person: tell the owner. Refused at once, starting nothing, when the harness\'s TermTether hooks are not installed.',
    inputSchema: schema({
      workspace: str(1, 60, '^[A-Za-z0-9 ._-]{1,60}$'),
      harness: { type: 'string', enum: Object.keys(SPAWN_TEMPLATES) },
      cwd: str(1, 1024),
      name: str(1, 40, '^[A-Za-z0-9._-]{1,40}$'),
      timeout_s: { type: 'integer', minimum: 5, maximum: SPAWN_WAIT_MAX_S, default: SPAWN_WAIT_S },
    }, ['workspace', 'harness']),
    annotations: ann(false),
  },
  {
    name: 'attach_agent', write: true,
    description: 'Adopt an agent pane already running Claude Code, Codex or Grok into the fleet (with an optional label that fleet_status shows). Checks that the harness\'s TermTether hooks are installed and that the pane reports hook state; when either is missing, says how to fix it (install the hooks, trust them in Codex, restart the agent). dispatch and enqueue work on any agent pane that reports hook state; attach is the check and the label.',
    inputSchema: schema({ pane: str(1, 80), label: str(1, 40, '^[A-Za-z0-9._-]{1,40}$') }, ['pane']),
    annotations: ann(false),
  },
  {
    name: 'get_result', write: false,
    description: 'A task\'s state and, once it is done (or failed), the worker\'s last reply as its Stop hook reported it (at most 64 KiB), fenced as untrusted data, `source: stop-hook`. When the turn ended with no Stop message (a harness that sends none, a failed or interrupted turn), it is the pane\'s screen of that final turn instead, taken at its end and bounded (from the task\'s marker when visible, else the last 60 lines when no other task\'s marker is among them; at most 16 KiB), `source: screen`. `max_chars` (default 16000) cuts it.',
    inputSchema: schema({ task_id: TASK_ID, max_chars: { type: 'integer', minimum: 1, maximum: LAST_MAX, default: 16000 } }, ['task_id']),
    annotations: ann(true),
  },
].map((t) => Object.freeze(t)));

const BY_NAME = new Map(FLEET_CATALOG.map((t) => [t.name, t]));
export const FLEET_TOOLS = Object.freeze(FLEET_CATALOG.map((t) => t.name));
export const isFleetTool = (name) => BY_NAME.has(name);

function ownPane(caller) {
  const p = caller && caller.pane;
  return caller && caller.verification === 'attested' && p && p.claim !== true && typeof p.id === 'string' && PANE_RE.test(p.id)
    ? p.id : '';
}

export function fleetToolAllowed(scope, name, caller) {
  const spec = BY_NAME.get(name);
  if (!spec || !scope || typeof scope !== 'object' || !caller || typeof caller !== 'object') return false;
  if (spec.write && scope.write !== true) return false;
  if (!mayRequest(scope, name)) return false;
  return !!ownPane(caller);
}

export function listFleetTools(scope, caller) {
  return FLEET_CATALOG.filter((t) => fleetToolAllowed(scope, t.name, caller)).map((t) => ({
    name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations,
  }));
}

const fail = (text, data = {}) => ({ isError: true, text, data: { ok: false, error: text, ...data } });
const ok = (text, data) => ({ isError: false, text, data: { ok: true, ...data } });
const plain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const cps = (s) => [...s].length;

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) { resolve(); return; }
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); if (signal) signal.removeEventListener('abort', done); resolve(); }
    if (signal) signal.addEventListener('abort', done, { once: true });
  });
}

function recent(t, at) {
  return OPEN_SET.has(t.state) || at - (t.created || 0) < CONFLICT_MS;
}

function conflictsFor(fleet, { pane, workspace, from }) {
  const at = fleet.now();
  const samePane = new Map();
  const sameWs = new Map();
  for (const t of fleet.all()) {
    if (t.from === from || !recent(t, at)) continue;
    if (t.pane === pane) samePane.set(t.from, t.id);
    else if (workspace && t.workspace === workspace) sameWs.set(t.from, t.id);
  }
  const out = [];
  for (const [who, id] of samePane) out.push({ kind: 'same-pane', pane, orchestrator: who, task_id: id });
  for (const [who, id] of sameWs) if (!samePane.has(who)) out.push({ kind: 'same-workspace', workspace, orchestrator: who, task_id: id });
  return out;
}

function warningText(c) {
  return c.kind === 'same-pane'
    ? `orchestrator ${c.orchestrator} also dispatched to ${c.pane} (${c.task_id})`
    : `orchestrator ${c.orchestrator} also dispatches into workspace ${c.workspace} (${c.task_id})`;
}

function visibleTask(ctx, t) {
  return !!t && inScope(ctx.caller.scope, t.workspace);
}

function duplicateAnswer(fleet, ctx, id, target) {
  const row = fleet.get(id);
  if (!visibleTask(ctx, row)) {
    return { isError: false, text: `${id} is already used by a task outside your scope. Nothing was typed.`, data: { ok: false, state: 'refused', reason: 'task-id-taken', task_id: id } };
  }
  const t = fleet.view(row);
  const note = t.pane === target || t.window === target ? '' : ` (it was dispatched to ${t.pane}, not ${target})`;
  return ok(`${t.task_id} already exists: ${t.state}${note}. Nothing was typed.`, { ...t, duplicate: true });
}

async function deliver(fleet, ctx, { pane, id, from, text, notify = '', via = 'background', only = DELIVERABLE, onCreate = null, quiet = false, still = null }) {
  const where = { pane: pane.id, window: pane.window, workspace: pane.session };
  const gone = () => (still && !still() ? { state: 'refused', reason: 'queue-changed', text: `${id} left its queue meanwhile.`, extra: {} } : null);
  const refuse = (reason, why, extra = {}) => {
    if (!quiet) auditResult(ctx, { tool: 'dispatch', args: { text }, target: { ...where, task: id }, outcome: 'refused' });
    return { state: 'refused', reason, text: why, extra };
  };
  const sig0 = paneSignal(pane, fleet.eventsDir, fleet.fs);
  const held = fleet.busyOn(pane.id);
  const noticeHeld = fleet.heldOn(pane.id);
  if (sig0 && sig0.state === 'idle' && ((held && held.state === 'unconfirmed' && held.screen) || (!held && noticeHeld && noticeHeld.screen))) {
    const screen = await screenOf(ctx, pane.id);
    if (held && fleet.busyOn(pane.id) === held && screen === held.screen) {
      fleet.settle(held, { state: 'undelivered', reason: 'input-empty', cleared: fleet.now() });
    } else if (!held && noticeHeld && fleet.heldOn(pane.id) === noticeHeld && screen === noticeHeld.screen) {
      fleet.unhold(pane.id, true);
    }
    if (gone()) return gone();
  }
  const open = fleet.busyOn(pane.id);
  const notice0 = fleet.heldOn(pane.id);
  if (open || notice0 || fleet.paneReserved(pane.id)) {
    const why = open && open.state === 'unconfirmed'
      ? `${pane.id} has task ${open.id} unconfirmed: its text may still be in the input. Look at the pane (read_pane). Submit the text, or clear the input; the pane is free again once a prompt is submitted, a turn ends, the session changes, or the pane is idle with its screen back to how it was before that send.`
      : open && open.settle ? `${pane.id} already has task ${open.id} (from ${open.from}): its turn ended, but it is still waiting on ${open.bg && open.bg.count ? `${open.bg.count} background process${open.bg.count === 1 ? '' : 'es'}` : 'background work'} it started. Wait for it; it is done once that work ends.`
      : open ? `${pane.id} already has task ${open.id} (${open.state}, from ${open.from}). To answer its question, type into the pane with send_to_pane; wait for it otherwise.`
        : notice0 ? `${pane.id} has a fleet notice that no prompt has shown submitted yet; it is free again once a prompt is submitted or a turn ends.`
          : `${pane.id} is being typed into by another call.`;
    return refuse('pane-busy', why, open ? { busy_task: open.id } : {});
  }
  const sig = paneSignal(pane, fleet.eventsDir, fleet.fs);
  const who = harnessOf(ctx, pane, sig);
  if (who.known === true && who.agent === null) {
    return refuse('pane-shell', `${pane.id} runs a shell now, not an agent (its last hook state, ${sig ? sig.state : 'none'}, is stale). Start one there with spawn_agent.`);
  }
  if (!sig || !only.includes(sig.state)) {
    return refuse(sig ? `pane-${sig.state}` : 'no-agent-signal', sig
      ? `${pane.id} is ${sig.state}; ${only.length === 1 ? 'a queue types only into a pane whose turn ended (idle)' : 'dispatch types only into a pane that is idle or waiting-input'}.`
      : `${pane.id} has reported no agent hook state, so it cannot acknowledge a task.`);
  }
  const releasePane = fleet.reservePane(pane.id);
  try {
    const conflicts = conflictsFor(fleet, { pane: pane.id, workspace: pane.session, from, id });
    const row = {
      id, from, pane: pane.id, window: pane.window, workspace: pane.session,
      ...(Number.isSafeInteger(pane.pane_pid) ? { pane_pid: pane.pane_pid } : {}),
      harness: who.harness || sig.harness || null, session: sig.session || null, text_len: cps(text), text_tag: textTag(text),
      ...(notify ? { notify, notify_via: via } : {}),
    };
    const line = { tool: 'dispatch', args: { text }, target: { ...where, task: id } };
    if (!auditAttempt(ctx, line)) return { error: AUDIT_DOWN_MSG };
    const screen = await screenOf(ctx, pane.id);
    const left = gone();
    if (left) { auditResult(ctx, { ...line, outcome: 'refused' }); return left; }
    const t = fleet.create(row, ctx, text, screen);
    if (!t) { auditResult(ctx, { ...line, outcome: 'refused' }); return { state: 'refused', reason: 'task-taken', text: `${id} is already used.`, extra: {} }; }
    if (onCreate) onCreate();
    const sent = await pcall(ctx, 'POST', '/__termtether/send', { win: pane.id, text: `${marker(id, from)} ${text}`, enter: true });
    const good = !!(sent.ok && sent.json && sent.json.ok === true);
    auditResult(ctx, { ...line, outcome: good ? 'ok' : 'error' });
    if (!good) {
      fleet.settle(t, { state: 'unconfirmed', reason: 'send-failed' });
      return { state: 'unconfirmed', task: t };
    }
    return { state: 'sent', task: t, conflicts };
  } finally { releasePane(); }
}

export function noticeLine(list) {
  const parts = list.slice(0, 6).map((v) => `${v.task_id} ${v.state} (pane ${v.pane})`);
  const more = list.length > 6 ? `; and ${list.length - 6} more (fleet_status)` : '';
  return `[tt-fleet] ${parts.join('; ')}${more}. get_result to read.`;
}


const CODEX_PLACEHOLDERS = Object.freeze(['Ask Codex to do anything', 'Ask a follow-up question']);
const RULE_RE = /^\s*─{8,}\s*$/;

export function inputEmpty(harness, text) {
  const lines = String(text || '').replace(/\s+$/, '').split('\n').slice(-40);
  if (harness === 'claude') {
    const rules = [];
    lines.forEach((l, i) => { if (RULE_RE.test(l)) rules.push(i); });
    if (rules.length >= 2) {
      const [i, j] = rules.slice(-2);
      const inside = lines.slice(i + 1, j);
      if (!inside.some((l) => /^\s*[❯>](\s|$)/.test(l))) return null;
      return inside.length === 1 && /^\s*[❯>]\s*$/.test(inside[0]);
    }
    const bottom = lines.map((l) => /^\s*╰─+╯\s*$/.test(l)).lastIndexOf(true);
    const top = lines.map((l) => /^\s*╭─+╮\s*$/.test(l)).lastIndexOf(true);
    if (top < 0 || bottom <= top) return null;
    const inside = lines.slice(top + 1, bottom);
    if (!inside.some((l) => /^\s*│\s*[❯>]/.test(l))) return null;
    return inside.length === 1 && /^\s*│\s*[❯>]\s*│\s*$/.test(inside[0]);
  }
  if (harness === 'codex') {
    const at = lines.map((l) => /^\s*›(\s|$)/.test(l)).lastIndexOf(true);
    if (at < 0) return null;
    const rest = lines[at].replace(/^\s*›/, '').trim();
    if (!CODEX_PLACEHOLDERS.includes(rest)) return false;
    for (let i = at + 1; i < lines.length && lines[i].trim() !== ''; i++) return false;
    return true;
  }
  if (harness === 'grok') {
    const bottom = lines.map((l) => /^\s*╰.*╯\s*$/.test(l)).lastIndexOf(true);
    if (bottom < 0) return null;
    const top = lines.slice(0, bottom).map((l) => /^\s*╭.*╮\s*$/.test(l)).lastIndexOf(true);
    if (top < 0) return null;
    const inside = lines.slice(top + 1, bottom);
    const prompts = [];
    inside.forEach((l, i) => { if (/^\s*│.*❯.*│\s*$/.test(l)) prompts.push(i); });
    if (prompts.length !== 1) return null;
    const at = prompts[0];
    if (!inside.every((l, i) => i === at || /^\s*│\s*│\s*$/.test(l))) return false;
    return /^\s*│\s*❯\s*│\s*$/.test(inside[at]);
  }
  return null;
}

async function captureOf(ctx, pane, lines = CAPTURE_LINES, { history = false } = {}) {
  const hist = history ? '&history=1' : '';
  const cap = await pcall(ctx, 'GET', `/__termtether/capture?t=${encodeURIComponent(pane)}&lines=${lines}${hist}`);
  return cap.ok ? String(cap.text) : null;
}
const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

async function notice(fleet, ctx, pane, list) {
  const sig0 = paneSignal(pane, fleet.eventsDir, fleet.fs);
  const prev = fleet.heldOn(pane.id);
  if (prev && prev.screen && sig0 && sig0.state === 'idle' && !fleet.busyOn(pane.id)) {
    if (await screenOf(ctx, pane.id) === prev.screen && fleet.heldOn(pane.id) === prev) fleet.unhold(pane.id, true);
  }
  const sig = paneSignal(pane, fleet.eventsDir, fleet.fs);
  if (fleet.busyOn(pane.id) || fleet.heldOn(pane.id) || fleet.paneReserved(pane.id)) return 'pane-busy';
  if (!sig || sig.state !== 'idle') return 'pane-not-idle';
  const releasePane = fleet.reservePane(pane.id);
  try {
    const cap = await captureOf(ctx, pane.id);
    if (cap == null) return 'proxy-unavailable';
    const empty = inputEmpty(sig.harness, cap);
    if (empty !== true) return empty === false ? 'input-not-empty' : 'input-unknown';
    if (fleet.busyOn(pane.id) || fleet.heldOn(pane.id)) return 'pane-busy';
    const text = noticeLine(list);
    const line = { tool: 'notify_me', args: { text }, target: { pane: pane.id, window: pane.window, task: list[0].task_id } };
    if (!auditAttempt(ctx, line)) return 'pane-busy';
    const h = { at: fleet.now(), screen: hashOf(cap), tasks: list.map((v) => v.task_id).slice(0, 32), ...(Number.isSafeInteger(pane.pane_pid) ? { pane_pid: pane.pane_pid } : {}) };
    fleet.hold(pane.id, h);
    const sent = await pcall(ctx, 'POST', '/__termtether/send', { win: pane.id, text, enter: true });
    const good = !!(sent.ok && sent.json && sent.json.ok === true);
    auditResult(ctx, { ...line, outcome: good ? 'ok' : 'error' });
    for (const v of list) { const t = fleet.get(v.task_id); if (t) fleet.patch(t, { notified: v.state }); }
    if (!good && fleet.heldOn(pane.id) === h) fleet.hold(pane.id, { ...h, unsure: true });
    return good ? 'sent' : 'pane-busy';
  } finally { releasePane(); }
}

function ownNotices(fleet, ctx) {
  const me = ownPane(ctx.caller);
  return me ? fleet.pendingNotices().filter((n) => n.pane === me) : [];
}


const HOOK_MARK = 'termtether-agent-hook';
const TS_SLACK = 2000;
const DIR_CHARS = /^[A-Za-z0-9 ._/@+,=-]+$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
const HARNESS_NAMES = Object.freeze({ claude: 'Claude Code', codex: 'Codex', grok: 'Grok' });

export function hookFile(harness, home, env = {}) {
  if (harness === 'claude') return join(home, '.claude', 'settings.json');
  if (harness === 'codex') return join(env.CODEX_HOME || join(home, '.codex'), 'hooks.json');
  return join(home, '.grok', 'hooks', 'termtether-agent.json');
}

export function hooksOf(harness, { home, env = {}, fs = nodeFs } = {}) {
  const file = hookFile(harness, home, env);
  const all = HOOK_EVENTS[harness] || [];
  let o;
  try {
    o = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e && e.code === 'ENOENT') return { harness, file, ok: false, missing: [...all], why: 'no-file' };
    return { harness, file, ok: null, missing: [], why: 'unreadable' };
  }
  const hooks = plain(o) && plain(o.hooks) ? o.hooks : {};
  const ours = (h) => plain(h) && typeof h.command === 'string' && h.command.includes(HOOK_MARK) && h.command.trim().endsWith(` ${harness}`);
  const missing = all.filter((ev) => !(Array.isArray(hooks[ev]) && hooks[ev].some((g) => plain(g) && Array.isArray(g.hooks) && g.hooks.some(ours))));
  return { harness, file, ok: missing.length === 0, missing, why: missing.length ? 'missing-events' : null };
}

const tilde = (file, home) => (home && file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file);

function hookFix(h, home) {
  const where = tilde(h.file, home);
  const pre = h.harness === 'codex' ? ' (Codex is set up only when its config directory exists)' : h.harness === 'grok' ? ' (Grok is set up only when ~/.grok exists)' : '';
  const trust = h.harness === 'codex' ? ' Codex then asks once to trust them: run /hooks in Codex.' : '';
  const what = h.ok === null
    ? `${where} could not be read as JSON, so the ${HARNESS_NAMES[h.harness]} hooks cannot be checked.`
    : `The TermTether hooks for ${HARNESS_NAMES[h.harness]} are not in ${where}${h.missing.length && h.why !== 'no-file' ? ` (missing: ${h.missing.join(', ')})` : ''}.`;
  return `${what} Install them in a shell on this box: termtether-agent-hooks install "$(command -v termtether-agent-hook)"${pre}, or run termtether update.${trust} An agent already running loads them only after a restart.`;
}

export function spawnDir(cwd, home, fs = nodeFs) {
  if (!home) return { error: 'This daemon does not know its home directory, so it cannot start an agent.' };
  let homeReal;
  try { homeReal = fs.realpathSync(home); } catch { return { error: 'The home directory could not be read.' }; }
  if (cwd === undefined) return { dir: homeReal, home: homeReal };
  let want = String(cwd);
  if (want === '~' || want.startsWith('~/')) want = join(homeReal, want.slice(1));
  else if (!isAbsolute(want)) want = join(homeReal, want);
  let real;
  try { real = fs.realpathSync(want); } catch { return { error: 'cwd does not exist.' }; }
  if (real !== homeReal && !real.startsWith(`${homeReal}/`)) return { error: 'cwd must be a directory under your home directory.' };
  if (real.slice(homeReal.length).split('/').some((c) => c.startsWith('.'))) return { error: 'cwd may not be, or be inside, a hidden directory.' };
  if (!DIR_CHARS.test(real)) return { error: 'cwd has a character the launch line cannot quote (allowed: letters, digits, space and . _ / @ + , = -).' };
  try { if (!fs.statSync(real).isDirectory()) return { error: 'cwd is not a directory.' }; } catch { return { error: 'cwd does not exist.' }; }
  return { dir: real, home: homeReal };
}

export function launchLine(harness, { dir = '', home = '', name = '' } = {}) {
  const parts = [];
  if (name) parts.push(`tmux rename-window -t "$TMUX_PANE" -- '${name}';`);
  const bin = `command ${SPAWN_TEMPLATES[harness]}`;
  parts.push(dir && dir !== home ? `cd -- '${dir}' && ${bin}` : bin);
  return parts.join(' ');
}

const missingRe = (bin) => new RegExp(`(^|\\s)${bin}: (command )?not found|command not found: ${bin}\\b|Command '${bin}' not found|Unknown command:? '?${bin}\\b|'${bin}' is not recognized`, 'm');
const SCREEN_HINTS = Object.freeze([
  ['cli-missing', null, (h) => `${SPAWN_TEMPLATES[h]} was not found: install ${HARNESS_NAMES[h]}, or put it on the PATH a new tmux window gets`],
  ['trust-prompt', /\btrust\b/i, (h) => `${HARNESS_NAMES[h]} is asking whether to trust this folder or its hooks: answer it in the pane`],
  ['login-prompt', /\b(log ?in|sign ?in|authenticat\w*|api key|login method)\b/i, (h) => `${HARNESS_NAMES[h]} wants a login: sign in in the pane yourself (TermTether never handles agent credentials)`],
]);
const REASON_TEXT = Object.freeze({
  'agent-needs-approval': (h) => `${HARNESS_NAMES[h]} is waiting on a permission prompt before its first idle: answer it in the pane`,
  'agent-waiting-input': (h) => `${HARNESS_NAMES[h]} asked a question before its first idle: answer it in the pane`,
  'agent-exited': (h) => `${HARNESS_NAMES[h]} reported its session ended`,
  'pane-gone': () => 'the new window closed',
  'not-a-shell': () => 'the new window does not run a shell, so nothing was typed into it',
  'send-failed': () => 'the launch line could not be typed into the new window',
  cancelled: (h) => `the call was cancelled before ${HARNESS_NAMES[h]} reported its first idle`,
  timeout: (h) => `${HARNESS_NAMES[h]} did not report its first idle in time; check its TermTether hooks${h === 'codex' ? ' (and trust them with /hooks in Codex)' : ''}`,
});

export function spawnReason(reason, harness, screen) {
  const text = String(screen || '').split('\n').slice(-30).join('\n');
  if (['timeout', 'agent-exited'].includes(reason)) {
    for (const [r, re] of SCREEN_HINTS) {
      if ((re || missingRe(SPAWN_TEMPLATES[harness])).test(text)) return r;
    }
  }
  return reason;
}

export function spawnHint(reason, harness) {
  const hint = SCREEN_HINTS.find(([r]) => r === reason);
  if (hint) return hint[2](harness);
  return (REASON_TEXT[reason] || REASON_TEXT.timeout)(harness);
}

const lastLines = (text, n) => String(text || '').replace(/\s+$/, '').split('\n').slice(-n).join('\n');

export function spawnScreen(text, maxLines = 40) {
  const lines = String(text || '').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() !== '');
  return lines.slice(-maxLines).join('\n');
}

async function toolSpawn(fleet, ctx, args) {
  const from = ownPane(ctx.caller);
  const ws = args.workspace;
  if (typeof ws !== 'string' || !WS_RE.test(ws)) return fail('workspace must be a workspace (tmux session) name');
  if (!Object.prototype.hasOwnProperty.call(SPAWN_TEMPLATES, args.harness)) return fail('harness must be claude, codex or grok');
  if (args.cwd !== undefined && (typeof args.cwd !== 'string' || !args.cwd || cps(args.cwd) > 1024)) return fail('cwd must be a directory path');
  if (args.name !== undefined && (typeof args.name !== 'string' || !NAME_RE.test(args.name))) return fail('name must be 1 to 40 letters, digits, dots, dashes or underscores');
  const timeoutS = args.timeout_s === undefined ? SPAWN_WAIT_S : args.timeout_s;
  if (!Number.isInteger(timeoutS) || timeoutS < 5 || timeoutS > SPAWN_WAIT_MAX_S) return fail(`timeout_s must be an integer from 5 to ${SPAWN_WAIT_MAX_S}`);
  if (!inScope(ctx.caller.scope, ws)) return fail('No such workspace.');
  const harness = args.harness;
  const name = args.name || '';
  const place = spawnDir(args.cwd, fleet.home, fleet.fs);
  if (place.error) return fail(place.error);
  const hooks = hooksOf(harness, { home: fleet.home, env: fleet.env, fs: fleet.fs });
  if (hooks.ok === false) {
    return { isError: false, text: `${hookFix(hooks, place.home)} Nothing was started.`, data: { ok: false, state: 'refused', reason: 'hooks-missing', harness, hooks: { file: hooks.file, ok: false, missing: hooks.missing } } };
  }
  const signal = ctx.signal || null;
  const deadline = Date.now() + timeoutS * 1000;
  const left = () => deadline - Date.now();
  const cancelled = () => !!(signal && signal.aborted);
  const step = (p, fallback = SLOW) => bounded(p, Math.max(0, Math.min(PROXY_MS, left())), fallback, signal);
  const NOTHING = 'The call was cancelled before anything was started.';
  if (cancelled()) return fail(NOTHING);
  fleet.attach(ctx);
  const loaded = await step(panesOf(ctx));
  if (cancelled()) return fail(NOTHING);
  if (!loaded.ok) return fail(loaded.error);
  if (!loaded.panes.some((p) => p.session === ws)) return fail('No such workspace.');
  const line = { tool: 'spawn_agent', args: { harness, workspace: ws, ...(args.cwd !== undefined ? { cwd: place.dir } : {}), ...(name ? { name } : {}) }, target: { pane: '', window: '', agent: harness } };
  if (!auditAttempt(ctx, line)) return fail(AUDIT_DOWN_MSG);
  const created = await bounded(proxyCall(ctx, 'POST', `/__termtether/win?op=new&s=${encodeURIComponent(ws)}`), Math.max(0, Math.min(PROXY_MS, left())), SLOW);
  const target = created.ok && created.json && typeof created.json.target === 'string' ? created.json.target : '';
  const made = created.ok && created.json && created.json.ok === true && target.startsWith(`${ws}:`) && /^\d{1,4}$/.test(target.slice(ws.length + 1));
  if (!made) {
    auditResult(ctx, { ...line, outcome: 'error' });
    return fail(!created.ok ? 'The window was not confirmed created (the proxy did not answer in time); nothing was typed. Check the workspace for a new empty window.' : 'The window was not created.');
  }
  const paneId = typeof created.json.pane === 'string' && PANE_RE.test(created.json.pane) ? created.json.pane : '';
  if (!paneId) {
    auditResult(ctx, { ...line, target: { ...line.target, window: target }, outcome: 'error' });
    return fail(`Window ${target} was created, but the box proxy did not name its pane (an older proxy: update TermTether on this box), so nothing was typed into it. Close it if it is not needed.`);
  }
  const leftover = (why, more = '') => ({
    isError: false,
    text: `${why} Nothing was typed into ${paneId} (window ${target}); it is an unused window: close it if it is not needed.${more}`,
    data: { ok: false, state: 'not-started', reason: why === NOTHING_TYPED.cancelled ? 'cancelled' : why === NOTHING_TYPED.timeout ? 'timeout' : 'not-a-shell', harness, pane: paneId, window: target, workspace: ws },
  });
  let pane = null;
  const shellBy = Date.now() + 5000;
  while (!cancelled() && left() > 0 && Date.now() < shellBy) {
    const l = await step(panesOf(ctx));
    pane = l.ok ? l.panes.find((p) => p.id === paneId) || null : pane;
    if (pane && isShellCommand(pane.cmd)) {
      const cap = await step(captureOf(ctx, paneId), null);
      if (cap != null && cap.trim()) break;
    }
    await sleep(Math.min(250, Math.max(0, left())), signal);
  }
  if (cancelled() || (!pane && left() <= 0)) {
    auditResult(ctx, { ...line, target: { ...line.target, pane: paneId, window: target }, outcome: 'refused' });
    return leftover(cancelled() ? NOTHING_TYPED.cancelled : NOTHING_TYPED.timeout);
  }
  if (!pane) {
    auditResult(ctx, { ...line, target: { ...line.target, pane: paneId, window: target }, outcome: 'error' });
    return fail(`Window ${target} was created, but its pane ${paneId} is not listed (closed already?). Nothing was typed.`);
  }
  const where = { pane: pane.id, window: pane.window, workspace: pane.session };
  if (!isShellCommand(pane.cmd)) {
    auditResult(ctx, { ...line, target: { ...line.target, ...where }, outcome: 'refused' });
    return leftover(NOTHING_TYPED.shell, ` Its foreground command is ${JSON.stringify(pane.cmd.slice(0, 40))}.`);
  }
  const at = fleet.now();
  const member = { how: 'spawn', harness, label: name || null, by: from || null, at, ready: false, window: pane.window, ...(Number.isSafeInteger(pane.pane_pid) ? { pane_pid: pane.pane_pid } : {}) };
  const notReady = async (reason0) => {
    const cap = cancelled() ? null : await bounded(captureOf(ctx, pane.id, 80, { history: true }), Math.min(PROXY_MS, Math.max(left(), 2000)), null, signal);
    const screen = cap == null ? '' : spawnScreen(cap, 40);
    const reason = spawnReason(reason0, harness, screen);
    const hint = spawnHint(reason, harness);
    fleet.setMember(pane.id, { ...member, reason });
    const shown = screen ? `\n${fenceUntrusted(`Screen of ${pane.id} (${pane.window})`, screen)}` : '';
    return {
      isError: false,
      text: `${HARNESS_NAMES[harness]} in ${pane.id} (${pane.window}) is not ready: ${hint}. A person needs to look at it; fleet_status lists it in needs_person until it reports its first idle.${shown}`,
      data: { ok: false, state: 'not-ready', reason, hint, harness, ...where, needs_person: true, untrusted: true, screen },
    };
  };
  const releasePane = fleet.reservePane(pane.id);
  let sent;
  try {
    sent = await step(proxyCall(ctx, 'POST', '/__termtether/send', { win: pane.id, text: launchLine(harness, { dir: place.dir, home: place.home, name }), enter: true }));
  } finally { releasePane(); }
  const good = !!(sent.ok && sent.json && sent.json.ok === true);
  auditResult(ctx, { ...line, target: { ...line.target, ...where }, outcome: good ? 'ok' : 'error' });
  if (!good) {
    return {
      isError: false,
      text: `The launch line could not be confirmed typed into ${pane.id} (${pane.window})${cancelled() ? ': the call was cancelled' : ''}. It may or may not have landed: look at the window, and close it if it is not needed.`,
      data: { ok: false, state: 'not-started', reason: 'send-failed', harness, ...where },
    };
  }
  fleet.setMember(pane.id, member);
  let reason = '';
  let sig = null;
  let looked = 0;
  for (;;) {
    const l = await step(panesOf(ctx));
    if (l.ok) {
      const p = l.panes.find((x) => x.id === pane.id);
      if (!p) { reason = 'pane-gone'; break; }
      const s = paneSignal(p, fleet.eventsDir, fleet.fs);
      if (s && (s.ts || 0) >= at - TS_SLACK && (!s.harness || s.harness === harness)) {
        if (s.state === 'idle') { sig = s; break; }
        if (s.state === 'needs-approval' || s.state === 'waiting-input') { reason = `agent-${s.state}`; break; }
        if (s.state === 'ended') { reason = 'agent-exited'; break; }
      }
      if (isShellCommand(p.cmd) && Date.now() - looked >= 1000) {
        looked = Date.now();
        const cap = await step(captureOf(ctx, pane.id), null);
        if (cap != null && missingRe(SPAWN_TEMPLATES[harness]).test(lastLines(cap, 10))) { reason = 'cli-missing'; break; }
      }
    }
    if (cancelled()) { reason = 'cancelled'; break; }
    if (left() <= 0) { reason = 'timeout'; break; }
    await sleep(Math.min(500, left()), signal);
  }
  if (!sig) return notReady(reason);
  fleet.setMember(pane.id, { ...member, ready: true, ready_at: sig.ts });
  const warn = hooks.ok === null ? ` Note: ${hookFix(hooks, place.home)}` : '';
  return ok(`${HARNESS_NAMES[harness]} started in ${pane.id} (${pane.window}${name ? `, named ${name}` : ''}); it reported idle and is ready for dispatch.${warn}`, {
    state: 'ready', harness, ...where, session: sig.session || null, cwd: place.dir, name: name || null,
  });
}

const NOTHING_TYPED = Object.freeze({
  cancelled: 'The call was cancelled after the window was created.',
  timeout: 'The new window\'s pane was not listed before timeout_s ran out.',
  shell: 'The new window does not run a shell.',
});

function harnessOf(ctx, pane, sig) {
  const a = agentOf(ctx, pane);
  if (a.agent === null && a.known === true) return { harness: null, agent: null, known: true };
  const outer = outerAgent(ctx, pane);
  if (outer && HARNESS_NAMES[outer]) return { harness: outer, agent: outer, known: true };
  if (sig && sig.harness && HARNESS_NAMES[sig.harness]) return { harness: sig.harness, agent: sig.harness };
  const name = typeof a.agent === 'string' ? a.agent.toLowerCase() : a.agent;
  const m = typeof name === 'string' ? /^(claude|codex|grok)/.exec(name) : null;
  return { harness: m ? m[1] : null, agent: name, known: a.known };
}

export function isMcpServerArgv(argv) {
  const w = Array.isArray(argv) ? argv.map((x) => String(x)) : [];
  return w.some((x, i) => x === 'mcp-server' || (x === 'mcp' && /^(serve|server|start)$/.test(w[i + 1] || '')));
}

export function outerAgent(ctx, pane) {
  const mod = ctx && ctx.detector;
  if (!mod || typeof mod.treeFromRows !== 'function' || typeof mod.detectAgent !== 'function' || !pane || !pane.pane_pid) return null;
  const rows = procRowsOf(ctx);
  if (!Array.isArray(rows)) return null;
  const procs = mod.treeFromRows(pane.pane_pid, rows);
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const depth = (p) => { let d = 0; for (let q = p; q && q.pid !== pane.pane_pid && d < 64; q = byPid.get(q.ppid)) d += 1; return d; };
  for (const p of [...procs].sort((x, y) => depth(x) - depth(y))) {
    if (isMcpServerArgv(p.argv)) continue;
    let found = null;
    try { found = mod.detectAgent({ procs: [p] }); } catch { return null; }
    if (!found || found.agent === 'opaque') return null;
    if (typeof found.agent === 'string' && found.agent) {
      const m = /^(claude|codex|grok)/.exec(found.agent.toLowerCase());
      return m ? m[1] : found.agent.toLowerCase();
    }
  }
  return null;
}

async function toolAttach(fleet, ctx, args) {
  const from = ownPane(ctx.caller);
  if (typeof args.pane !== 'string' || !args.pane || cps(args.pane) > 80) return fail('pane must be a pane id like %12 or a window like main:2');
  if (args.label !== undefined && (typeof args.label !== 'string' || !NAME_RE.test(args.label))) return fail('label must be 1 to 40 letters, digits, dots, dashes or underscores');
  await bounded(fleet.sync(), PROXY_MS, null);
  const loaded = await panesOf(ctx);
  if (!loaded.ok) return fail(loaded.error);
  fleet.reap(loaded.panes);
  const pane = resolvePane(loaded.panes, ctx.caller.scope, args.pane);
  if (!pane) return fail('No such pane.');
  const where = { pane: pane.id, window: pane.window, workspace: pane.session };
  const sig = paneSignal(pane, fleet.eventsDir, fleet.fs);
  const who = harnessOf(ctx, pane, sig);
  if (!who.harness) {
    const what = who.agent === null ? 'a shell, not an agent: start one there with spawn_agent instead'
      : typeof who.agent === 'string' && who.agent !== 'opaque' ? `${who.agent}, which the fleet does not drive (Claude Code, Codex and Grok only)`
        : 'something the box cannot identify as Claude Code, Codex or Grok';
    return { isError: false, text: `${pane.id} (${pane.window}) runs ${what}. Nothing was changed.`, data: { ok: false, state: 'refused', reason: 'not-a-supported-agent', ...where, agent: who.agent || null } };
  }
  const harness = who.harness;
  const hooks = hooksOf(harness, { home: fleet.home, env: fleet.env, fs: fleet.fs });
  const reporting = !!(sig && sig.state !== 'ended' && (!sig.harness || sig.harness === harness));
  const line = { tool: 'attach_agent', args: { harness, ...(args.label ? { label: args.label } : {}) }, target: { ...where, agent: harness } };
  if (!auditAttempt(ctx, line)) return fail(AUDIT_DOWN_MSG);
  const prev = fleet.member(pane.id);
  fleet.setMember(pane.id, {
    how: prev ? prev.how : 'attach', harness, label: args.label || (prev && prev.label) || null, by: from || null,
    at: prev ? prev.at : fleet.now(), ready: reporting, window: pane.window, ...(reporting ? { ready_at: sig.ts } : {}),
    ...(Number.isSafeInteger(pane.pane_pid) ? { pane_pid: pane.pane_pid } : {}),
  });
  auditResult(ctx, { ...line, outcome: 'ok' });
  const fix = [];
  if (hooks.ok !== true) fix.push(hookFix(hooks, fleet.home));
  if (!reporting) {
    fix.push(hooks.ok === true
      ? `${pane.id} has reported no hook state yet. The agent was probably started before its hooks were installed${harness === 'codex' ? ', or Codex has not been told to trust them (/hooks)' : ''}: restart it in that pane (exit, then ${harness === 'claude' ? 'claude --continue' : harness === 'codex' ? 'codex resume --last' : 'grok -c'}) so it loads them.`
      : `${pane.id} has reported no hook state, so dispatch cannot use it until the hooks are in and the agent is restarted.`);
  }
  const state = reporting ? sig.state : null;
  const text = fix.length
    ? `${HARNESS_NAMES[harness]} in ${pane.id} (${pane.window}) is in the fleet, but not ready for dispatch.\n${fix.join('\n')}`
    : `${HARNESS_NAMES[harness]} in ${pane.id} (${pane.window}) is in the fleet${args.label ? ` as ${args.label}` : ''}: hooks installed, state ${state}. dispatch and enqueue can use it.`;
  return ok(text, {
    ...where, harness, label: args.label || (prev && prev.label) || null, state, ready: reporting && hooks.ok !== false,
    hooks: { file: hooks.file, ok: hooks.ok, missing: hooks.missing }, fix,
  });
}

function checkArgs(args) {
  if (typeof args.target !== 'string' || !args.target || cps(args.target) > 80) return 'target must be a pane id like %12 or a window like main:2';
  if (args.text !== undefined && (typeof args.text !== 'string' || !args.text.trim() || cps(args.text) > TEXT_MAX)) return `text must be 1..${TEXT_MAX} characters`;
  if (args.task_id !== undefined && (typeof args.task_id !== 'string' || !TASK_RE.test(args.task_id))) return 'task_id must be T- plus 6 to 12 lowercase hex digits';
  if (args.notify_me !== undefined && typeof args.notify_me !== 'boolean') return 'notify_me must be true or false';
  if (args.notify_via !== undefined && !NOTIFY_VIA.includes(args.notify_via)) return 'notify_via must be background or pane';
  if (args.resume !== undefined && typeof args.resume !== 'boolean') return 'resume must be true or false';
  return '';
}

async function takeId(fleet, ctx, args) {
  let id = args.task_id || '';
  if (id) {
    for (let pending = fleet.idPending(id); pending; pending = fleet.idPending(id)) await pending;
    if (fleet.get(id)) return { dup: duplicateAnswer(fleet, ctx, id, args.target) };
  } else {
    do id = `T-${randomBytes(4).toString('hex')}`; while (fleet.get(id) || fleet.idPending(id));
  }
  return { id, release: fleet.reserveId(id) };
}

function notifyViaFor(fleet, ctx, panes, from, asked) {
  if (asked) return asked;
  const me = (panes || []).find((p) => p.id === from);
  if (!me) return 'pane';
  return harnessOf(ctx, me, paneSignal(me, fleet.eventsDir, fleet.fs)).harness === 'claude' ? 'background' : 'pane';
}

function waitCommands(fleet, id, from) {
  const cli = /^[a-z][a-z0-9-]{0,40}$/.test(fleet.cli || '') ? fleet.cli : 'termtether';
  return { wait_command: `${cli} fleet wait ${id}`, watch_command: `${cli} fleet watch${from ? ` --pane ${from}` : ''}` };
}

function notifyTail(fleet, id, notifyMe, via, from) {
  if (!notifyMe) return 'call wait with it';
  if (via === 'pane') return 'you will get a [tt-fleet] line in your pane when it ends, so you can end your turn';
  const c = waitCommands(fleet, id, from);
  return `nothing will be typed into your pane: run \`${c.wait_command}\` in the background (Claude Code: Bash with run_in_background) and you are told when it exits, at the task's end or when it needs a person; or keep one \`${c.watch_command}\` running under a Monitor for all your notify_me tasks. You can end your turn`;
}

function notifyData(fleet, id, notifyMe, via, from) {
  if (!notifyMe) return {};
  return via === 'pane' ? { notify_via: 'pane' } : { notify_via: 'background', ...waitCommands(fleet, id, from) };
}

async function toolDispatch(fleet, ctx, args) {
  const from = ownPane(ctx.caller);
  const bad = checkArgs(args) || (args.text === undefined ? 'text is required' : '');
  if (bad) return fail(bad);
  const got = await takeId(fleet, ctx, args);
  if (got.dup) return got.dup;
  const { id, release: releaseId } = got;
  try {
    fleet.attach(ctx);
    await bounded(fleet.sync(), PROXY_MS, null);
    const loaded = await panesOf(ctx);
    if (!loaded.ok) return fail(loaded.error);
    fleet.reap(loaded.panes);
    const pane = resolvePane(loaded.panes, ctx.caller.scope, args.target);
    if (!pane) return fail('No such pane.');
    const where = { pane: pane.id, window: pane.window, workspace: pane.session };
    const via = notifyViaFor(fleet, ctx, loaded.panes, from, args.notify_via);
    const r = await deliver(fleet, ctx, { pane, id, from, text: args.text, notify: args.notify_me ? from : '', via, onCreate: releaseId });
    if (r.error) return fail(r.error);
    if (r.state === 'refused') {
      return { isError: false, text: `${r.text} Nothing was typed.`, data: { ok: false, state: 'refused', reason: r.reason, ...where, ...r.extra } };
    }
    if (r.state === 'unconfirmed') {
      return fail('The send did not complete; the task is unconfirmed. Check the pane before sending again with a new task_id.', { ...where, task_id: id, state: 'unconfirmed' });
    }
    const warnings = r.conflicts.map(warningText);
    const text = `${id} sent to ${pane.id} (${pane.window}); ${notifyTail(fleet, id, args.notify_me, via, from)}.${warnings.length ? `\nWarning: ${warnings.join('; ')}.` : ''}`;
    return ok(text, { task_id: id, state: 'sent', ...where, notify_me: !!args.notify_me, ...notifyData(fleet, id, args.notify_me, via, from), warnings, conflicts: r.conflicts });
  } finally { releaseId(); }
}

async function toolEnqueue(fleet, ctx, args) {
  const from = ownPane(ctx.caller);
  const bad = checkArgs(args) || (args.text === undefined && args.resume !== true ? 'text is required (or resume: true alone)' : '');
  if (bad) return fail(bad);
  fleet.attach(ctx);
  await bounded(fleet.sync(), PROXY_MS, null);
  const loaded = await panesOf(ctx);
  if (!loaded.ok) return fail(loaded.error);
  fleet.reap(loaded.panes);
  const pane0 = resolvePane(loaded.panes, ctx.caller.scope, args.target);
  if (!pane0) return fail('No such pane.');
  const where = { pane: pane0.id, window: pane0.window, workspace: pane0.session };
  let resumed = false;
  if (args.resume === true) {
    const was = fleet.pausedOn(pane0.id);
    if (was) {
      if (!auditAttempt(ctx, { tool: 'enqueue', args: {}, target: { ...where, task: was.task } })) return fail(AUDIT_DOWN_MSG);
      resumed = fleet.resume(pane0.id);
      auditResult(ctx, { tool: 'enqueue', args: {}, target: { ...where, task: was.task }, outcome: 'ok' });
    }
    if (args.text === undefined) {
      await bounded(fleet.sync(), PROXY_MS, null);
      return ok(resumed ? `The queue on ${pane0.id} goes on.` : `The queue on ${pane0.id} was not paused.`, { ...where, resumed, depth: fleet.queuedOn(pane0.id).length });
    }
  }
  if (fleet.queuedOn(pane0.id).length >= QUEUE_MAX) return fail(`The queue on ${pane0.id} already holds ${QUEUE_MAX} tasks.`);
  const via = notifyViaFor(fleet, ctx, loaded.panes, from, args.notify_via);
  const got = await takeId(fleet, ctx, args);
  if (got.dup) return got.dup;
  const { id, release } = got;
  try {
    const conflicts = conflictsFor(fleet, { pane: pane0.id, workspace: pane0.session, from, id });
    const line = { tool: 'enqueue', args: { text: args.text }, target: { ...where, task: id } };
    if (!auditAttempt(ctx, line)) return fail(AUDIT_DOWN_MSG);
    try {
      fleet.enqueue({ id, from, ...where, text_len: cps(args.text), text_tag: textTag(args.text), ...(args.notify_me ? { notify: from, notify_via: via } : {}) }, args.text);
    } catch (e) {
      auditResult(ctx, { ...line, outcome: 'error' });
      return fail(`The queue could not be written (${e && e.code}).`);
    }
    auditResult(ctx, { ...line, outcome: 'ok' });
    release();
    await bounded(fleet.sync(), PROXY_MS, null);
    const t = fleet.get(id);
    const v = fleet.view(t);
    const position = t.state === QUEUED ? fleet.queuedOn(pane0.id).findIndex((x) => x.id === id) + 1 : 0;
    const p = fleet.pausedOn(pane0.id);
    const warnings = conflicts.map(warningText);
    const head = t.state === QUEUED
      ? `${id} queued on ${pane0.id} (${pane0.window}), position ${position}${p ? `; the queue is paused by ${p.task} (${p.state}): enqueue with resume: true once that pane is checked` : ''}`
      : `${id} ${v.state} on ${pane0.id} (${pane0.window})`;
    const tail = notifyTail(fleet, id, args.notify_me, via, from);
    return ok(`${head}; ${tail}.${warnings.length ? `\nWarning: ${warnings.join('; ')}.` : ''}`, {
      ...v, ...notifyData(fleet, id, args.notify_me, via, from), position, paused: p ? { task_id: p.task, state: p.state, reason: p.reason } : null, resumed, warnings, conflicts,
    });
  } finally { release(); }
}

function queueView(fleet, pane, at) {
  const items = fleet.queuedOn(pane);
  const p = fleet.pausedOn(pane);
  if (!items.length && !p) return null;
  return {
    depth: items.length,
    oldest_age_s: items.length ? Math.floor(Math.max(0, at - (items[0].queued || at)) / 1000) : 0,
    head: items.length ? items[0].id : null,
    paused: p ? { task_id: p.task, state: p.state, reason: p.reason, since: p.at } : null,
    items: items.map((t) => ({ task_id: t.id, from: t.from, age_s: Math.floor(Math.max(0, at - (t.queued || at)) / 1000), notify_me: !!t.notify })),
  };
}

async function toolQueueStatus(fleet, ctx, args) {
  if (args.target !== undefined && (typeof args.target !== 'string' || !args.target || cps(args.target) > 80)) return fail('target must be a pane id like %12 or a window like main:2');
  if (args.workspace !== undefined && (typeof args.workspace !== 'string' || !WS_RE.test(args.workspace))) return fail('workspace has an unexpected shape');
  if (args.workspace !== undefined && !inScope(ctx.caller.scope, args.workspace)) return fail('No such workspace.');
  await bounded(fleet.sync(), PROXY_MS, null);
  const loaded = await panesOf(ctx);
  if (!loaded.ok) return fail(loaded.error);
  fleet.reap(loaded.panes);
  let only = null;
  if (args.target !== undefined) {
    const p = resolvePane(loaded.panes, ctx.caller.scope, args.target);
    if (!p) return fail('No such pane.');
    only = p.id;
  }
  const at = fleet.now();
  const queues = [];
  for (const p of loaded.panes) {
    if (!inScope(ctx.caller.scope, p.session) || (only && p.id !== only) || (args.workspace && p.session !== args.workspace)) continue;
    const q = queueView(fleet, p.id, at);
    if (!q && p.id !== only) continue;
    const sig = paneSignal(p, fleet.eventsDir, fleet.fs);
    queues.push({ pane: p.id, window: p.window, workspace: p.session, state: sig ? sig.state : null, ...(q || { depth: 0, oldest_age_s: 0, head: null, paused: null, items: [] }) });
  }
  auditRead(ctx, { tool: 'queue_status' });
  const lines = queues.map((q) => `${q.pane} ${q.window} ${q.state || '?'} depth=${q.depth}${q.depth ? ` oldest=${q.oldest_age_s}s head=${q.head}` : ''}${q.paused ? ` PAUSED by ${q.paused.task_id} (${q.paused.state}, ${q.paused.reason})` : ''}`);
  const mine = ownNotices(fleet, ctx);
  if (mine.length) lines.push(`not typed into your pane yet (${mine[0].reason}): ${mine.flatMap((n) => n.tasks.map((x) => `${x.task_id} ${x.state}`)).join(', ')}`);
  return ok(lines.length ? lines.join('\n') : 'No queues in scope.', { queues, pending_notices: mine, now: at });
}

async function toolCancel(fleet, ctx, args) {
  if (typeof args.task_id !== 'string' || !TASK_RE.test(args.task_id)) return fail('task_id must be a task id like T-7f3a9c01');
  const from = ownPane(ctx.caller);
  await bounded(fleet.sync(), PROXY_MS, null);
  const t = fleet.get(args.task_id);
  if (!visibleTask(ctx, t)) return fail('No such task.');
  const where = { pane: t.pane, window: t.window || '', task: t.id };
  if (t.state === QUEUED) {
    if (!auditAttempt(ctx, { tool: 'cancel', args: {}, target: where })) return fail(AUDIT_DOWN_MSG);
    fleet.dequeue(t, 'dequeued');
    auditResult(ctx, { tool: 'cancel', args: {}, target: where, outcome: 'ok' });
    return ok(`${t.id} taken out of the queue on ${t.pane}; nothing was typed.`, { ...fleet.view(t), sent_key: null });
  }
  const v0 = fleet.view(t);
  if (TERMINAL_SET.has(t.state) || t.state === 'cancelling') {
    return ok(`${t.id} is ${v0.state}; nothing was sent.`, { ...v0, sent_key: null });
  }
  if (t.settle && t.state === 'running') {
    if (!auditAttempt(ctx, { tool: 'cancel', args: {}, target: where })) return fail(AUDIT_DOWN_MSG);
    fleet.settle(t, { state: 'cancelled', reason: 'cancelled-while-settling', settle: null });
    auditResult(ctx, { tool: 'cancel', args: {}, target: where, outcome: 'ok' });
    return ok(`${t.id}: its turn had ended and it was waiting on background work in ${t.pane}; it is cancelled. No key was sent, and that work was not stopped.`, { ...fleet.view(t), sent_key: null });
  }
  if (t.state === 'sent') {
    return { isError: false, text: `${t.id} is not acknowledged yet (it may still be in the input). Nothing was sent; wait for it, then cancel again.`, data: { ...v0, ok: false, state: 'refused', reason: 'not-acknowledged' } };
  }
  const key = INTERRUPT_KEYS[t.harness || ''];
  if (!key) return { isError: false, text: `${t.id}: no interrupt key is known for this pane's agent. Nothing was sent.`, data: { ...v0, ok: false, state: 'refused', reason: 'unknown-harness' } };
  if (!auditAttempt(ctx, { tool: 'cancel', args: {}, target: { ...where, key } })) return fail(AUDIT_DOWN_MSG);
  fleet.cancelling(t, from);
  const line = { tool: 'cancel', args: {}, target: { ...where, key } };
  const loaded = await panesOf(ctx);
  if (loaded.ok) fleet.reap(loaded.panes);
  if (!loaded.ok || !loaded.panes.some((p) => p.id === t.pane)) {
    auditResult(ctx, { ...line, outcome: 'error' });
    fleet.uncancel(t);
    const v = fleet.view(t);
    return ok(`${t.id}: ${loaded.ok ? 'its pane is gone' : loaded.error} No key was sent. It is ${v.state}.`, { ...v, sent_key: null, key_sent: false });
  }
  const releasePane = fleet.reservePane(t.pane);
  try {
    const sent = await pcall(ctx, 'POST', '/__termtether/send', { win: t.pane, key });
    const good = !!(sent.ok && sent.json && sent.json.ok === true);
    auditResult(ctx, { ...line, outcome: good ? 'ok' : 'error' });
    const h = fleet.heldOn(t.pane);
    if (h) {
      fleet.hold(t.pane, null);
      for (const id of h.tasks || []) { const o = fleet.get(id); if (o) fleet.patch(o, { notified: null }); }
    }
    const v = fleet.view(t);
    const how = good ? `${key} sent once to ${t.pane}` : `the ${key} send did not complete (it may have been pressed)`;
    const after = t.cancel_from === 'needs_approval' || t.cancel_from === 'waiting_input'
      ? ' From a permission prompt or a question an agent may report no end at all; then it stays hung until a person acts in the pane.' : '';
    return ok(`${t.id}: ${how}. It is ${v.state}: cancelled when its turn ends, hung if no end comes within ${Math.round(cancelWindow(t.harness) / 1000)} s. The process is never killed.${after}`, { ...v, sent_key: key, key_sent: good });
  } finally { releasePane(); }
}

const REAP_MS = 5000;

async function toolWait(fleet, ctx, args) {
  const ids = args.task_ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > WAIT_IDS_MAX || ids.some((x) => typeof x !== 'string' || !TASK_RE.test(x))) {
    return fail(`task_ids must be 1 to ${WAIT_IDS_MAX} task ids`);
  }
  const mode = args.mode === undefined ? 'any' : args.mode;
  if (mode !== 'any' && mode !== 'all') return fail('mode must be any or all');
  const timeoutS = args.timeout_s === undefined ? 60 : args.timeout_s;
  if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > WAIT_MAX_S) return fail(`timeout_s must be an integer from 1 to ${WAIT_MAX_S}`);
  const unique = [...new Set(ids)];
  const signal = ctx.signal || null;
  const deadline = Date.now() + timeoutS * 1000;
  const left = () => deadline - Date.now();
  let views;
  let met = false;
  let reaped = 0;
  for (;;) {
    await bounded(fleet.sync(), left(), null, signal);
    if (Date.now() - reaped >= REAP_MS && left() > 0 && !(signal && signal.aborted)) {
      reaped = Date.now();
      const loaded = await bounded(panesOf(ctx), left(), SLOW, signal);
      if (loaded.ok) fleet.reap(loaded.panes);
    }
    views = unique.map((id) => {
      const t = fleet.get(id);
      return visibleTask(ctx, t) ? fleet.view(t) : { task_id: id, state: 'unknown' };
    });
    const settled = views.filter((v) => SETTLED_SET.has(v.state)).length;
    met = mode === 'any' ? settled > 0 : settled === views.length;
    if (met || (signal && signal.aborted) || left() <= 0) break;
    await sleep(Math.min(POLL_MS, left()), signal);
  }
  auditRead(ctx, { tool: 'wait' });
  const cancelled = !met && !!(signal && signal.aborted);
  const text = views.map((v) => `${v.task_id} ${v.state}${v.reason ? ` (${v.reason})` : ''}${v.pane ? ` ${v.pane}` : ''}`).join('\n');
  const mine = ownNotices(fleet, ctx);
  const note = mine.length ? `\nNot typed into your pane yet (${mine[0].reason}): ${mine.flatMap((n) => n.tasks.map((x) => `${x.task_id} ${x.state}`)).join(', ')}.` : '';
  return ok(text + note, { met, timed_out: !met && !cancelled, ...(cancelled ? { cancelled: true } : {}), mode, tasks: views, pending_notices: mine });
}

async function toolStatus(fleet, ctx, args) {
  let only = '';
  if (args.workspace !== undefined) {
    if (typeof args.workspace !== 'string' || !WS_RE.test(args.workspace)) return fail('workspace has an unexpected shape');
    if (!inScope(ctx.caller.scope, args.workspace)) return fail('No such workspace.');
    only = args.workspace;
  }
  await bounded(fleet.sync(), PROXY_MS, null);
  const loaded = await panesOf(ctx);
  if (!loaded.ok) return fail(loaded.error);
  fleet.reap(loaded.panes);
  const at = fleet.now();
  const visible = loaded.panes.filter((p) => inScope(ctx.caller.scope, p.session) && (!only || p.session === only));
  const ids = new Set(visible.map((p) => p.id));
  const tasks = fleet.all().filter((t) => ids.has(t.pane));
  const openOn = new Map();
  const latest = new Map();
  for (const t of tasks) {
    if (OPEN_SET.has(t.state)) openOn.set(t.pane, t);
    if (t.state !== QUEUED && (!latest.has(t.pane) || (latest.get(t.pane).sent || 0) <= (t.sent || 0))) latest.set(t.pane, t);
  }
  const panes = [];
  const spawnWaits = [];
  for (const p of visible) {
    const sig0 = paneSignal(p, fleet.eventsDir, fleet.fs);
    let m = fleet.member(p.id);
    if (m && !m.ready && sig0 && sig0.state === 'idle' && (sig0.ts || 0) >= m.at - TS_SLACK && (!sig0.harness || sig0.harness === m.harness)) {
      m = { ...m, ready: true, ready_at: sig0.ts, reason: null };
      fleet.setMember(p.id, m);
    }
    if (m && m.how === 'spawn' && !m.ready && m.reason) spawnWaits.push({ task_id: null, pane: p.id, window: p.window, state: 'spawn-not-ready', reason: m.reason, harness: m.harness });
    if (!sig0 && !m) continue;
    const sig = sig0 || { state: 'no-hook-state', harness: m.harness, ts: null };
    const cur = openOn.get(p.id) || latest.get(p.id) || null;
    panes.push({
      pane: p.id, window: p.window, workspace: p.session,
      ...(m ? { member: { how: m.how, label: m.label || null, by: m.by || null, ready: !!m.ready } } : {}),
      harness: (sig0 ? harnessOf(ctx, p, sig0).harness : null) || sig.harness || null, state: sig.state, last_event_ts: sig.ts || null, ...(sig0 ? ageOf(sig0, at) : {}),
      task: cur ? fleet.view(cur) : (sig.task ? { task_id: sig.task, state: 'unknown' } : null),
      queue: (() => { const q = queueView(fleet, p.id, at); return q ? { depth: q.depth, head: q.head, paused: q.paused } : null; })(),
    });
  }
  const byPane = new Map();
  const byWs = new Map();
  for (const t of tasks) {
    if (!recent(t, at)) continue;
    if (!byPane.has(t.pane)) byPane.set(t.pane, new Map());
    byPane.get(t.pane).set(t.from, t.id);
    if (!byWs.has(t.workspace)) byWs.set(t.workspace, new Map());
    byWs.get(t.workspace).set(t.from, t.id);
  }
  const conflicts = [];
  for (const [pane, m] of byPane) if (m.size > 1) conflicts.push({ kind: 'same-pane', pane, orchestrators: [...m.keys()], task_ids: [...m.values()] });
  for (const [ws, m] of byWs) if (m.size > 1) conflicts.push({ kind: 'same-workspace', workspace: ws, orchestrators: [...m.keys()], task_ids: [...m.values()] });
  const open = tasks.filter((t) => OPEN_SET.has(t.state)).map((t) => fleet.view(t));
  const needsPerson = open.filter((v) => NEEDS_PERSON.has(v.state))
    .map((v) => ({ task_id: v.task_id, pane: v.pane, window: v.window, state: v.state }));
  needsPerson.push(...spawnWaits);
  for (const p of panes) {
    const u = fleet.busyOn(p.pane);
    if (!u || u.state !== 'unconfirmed') continue;
    const quiet = at - Math.max(p.last_event_ts || 0, u.ended || 0, u.sent || 0);
    if (quiet >= UNCONFIRMED_HOLD_MS) needsPerson.push({ task_id: u.id, pane: u.pane, window: u.window, state: 'unconfirmed', reason: 'unconfirmed-input' });
  }
  for (const p of panes) {
    if (p.queue && p.queue.paused) needsPerson.push({ task_id: p.queue.paused.task_id, pane: p.pane, window: p.window, state: 'paused', reason: `queue-paused-${p.queue.paused.state}` });
    const h = fleet.heldOn(p.pane);
    if (h && at - Math.max(p.last_event_ts || 0, h.at) >= UNCONFIRMED_HOLD_MS) needsPerson.push({ task_id: (h.tasks || [])[0] || null, pane: p.pane, window: p.window, state: 'unconfirmed', reason: 'notice-unconfirmed' });
  }
  const listed = fleet.pendingNotices().filter((n) => ids.has(n.pane));
  const seen = new Set(listed.map((n) => n.pane));
  const pendingNotices = [...listed, ...ownNotices(fleet, ctx).filter((n) => !seen.has(n.pane))];
  for (const n of pendingNotices) {
    if (n.reason === 'notice-unconfirmed' || !NOTICE_PERSON.test(n.reason || '') || at - n.since < UNCONFIRMED_HOLD_MS) continue;
    const p = visible.find((x) => x.id === n.pane);
    needsPerson.push({ task_id: n.tasks[0].task_id, pane: n.pane, window: p ? p.window : null, state: 'notice-pending', reason: n.reason });
  }
  for (const p of panes) p.needs_person = !!(p.task && NEEDS_PERSON.has(p.task.state)) || needsPerson.some((n) => n.pane === p.pane);
  auditRead(ctx, { tool: 'fleet_status' });
  const lines = panes.map((p) => `${p.pane} ${p.window}${p.member && p.member.label ? ` [${p.member.label}]` : ''} ${p.harness || '?'} ${p.state}${p.stale ? ' (stale)' : ''}${p.task ? ` task=${p.task.task_id}:${p.task.state}${p.task.settling ? ` (turn ended; ${p.task.settling.background || 'no'} background)` : ''}${p.task.from ? ` from ${p.task.from}` : ''}` : ''}${p.queue ? ` queue=${p.queue.depth}${p.queue.paused ? ' PAUSED' : ''}` : ''}`);
  for (const n of needsPerson) lines.push(`needs a person: ${n.task_id ? `${n.task_id} ` : ''}${n.state}${n.task_id ? '' : ` (${n.reason})`} on ${n.pane} (${n.window})`);
  for (const n of pendingNotices) lines.push(`notice not typed yet into ${n.pane} (${n.reason}): ${n.tasks.map((x) => `${x.task_id} ${x.state}`).join(', ')}`);
  for (const c of conflicts) lines.push(`warning: ${c.kind} ${c.pane || c.workspace}: orchestrators ${c.orchestrators.join(', ')}`);
  return ok(lines.length ? lines.join('\n') : 'No agent panes with hook state in scope.', { panes, tasks: open, needs_person: needsPerson, pending_notices: pendingNotices, conflicts, now: at });
}

async function toolResult(fleet, ctx, args) {
  if (typeof args.task_id !== 'string' || !TASK_RE.test(args.task_id)) return fail('task_id must be a task id like T-7f3a9c01');
  const max = args.max_chars === undefined ? 16000 : args.max_chars;
  if (!Number.isInteger(max) || max < 1 || max > LAST_MAX) return fail(`max_chars must be an integer from 1 to ${LAST_MAX}`);
  await bounded(fleet.sync(), PROXY_MS, null);
  const t = fleet.get(args.task_id);
  if (!visibleTask(ctx, t)) return fail('No such task.');
  if (t.shot === 'due') await bounded(fleet.shoot(t, ctx), PROXY_MS, null);
  const v = fleet.view(t);
  auditRead(ctx, { tool: 'get_result' });
  const body = t.result ? fleet.readResult(t.id) : null;
  if (body == null) {
    const why = TERMINAL_SET.has(t.state) ? 'no result was recorded' : 'not finished yet';
    return ok(`${t.id} is ${v.state}: ${why}.`, { ...v, text: null });
  }
  const chars = [...body];
  const cut = chars.length > max;
  const text = cut ? chars.slice(0, max).join('') : body;
  const label = t.result === 'screen'
    ? `Screen of ${t.id}'s final turn in ${t.pane} (${v.state}; no Stop message was reported, so this is the pane as shown, not the agent's own reply)`
    : `Result of ${t.id} from ${t.pane} (${v.state})`;
  return ok(fenceUntrusted(`${label}${cut ? `, first ${max} characters` : ''}`, text), {
    ...v, untrusted: true, source: t.result, truncated: cut, text, ...(t.result === 'screen' ? { screen_from: t.shot_from || null } : {}),
  });
}

export async function callFleetTool(name, args, ctx) {
  const caller = ctx && ctx.caller;
  if (!caller || !fleetToolAllowed(caller.scope, name, caller)) return fail('Unknown tool');
  const fleet = ctx.fleet;
  if (!fleet) return fail('The fleet ledger is not available on this daemon.');
  if (!plain(args)) return fail('arguments must be an object');
  const allowed = Object.keys(BY_NAME.get(name).inputSchema.properties);
  const unknown = Object.keys(args).find((k) => !allowed.includes(k));
  if (unknown) return fail(`Unknown argument ${unknown}`);
  if (name === 'dispatch') return toolDispatch(fleet, ctx, args);
  if (name === 'enqueue') return toolEnqueue(fleet, ctx, args);
  if (name === 'queue_status') return toolQueueStatus(fleet, ctx, args);
  if (name === 'cancel') return toolCancel(fleet, ctx, args);
  if (name === 'wait') return toolWait(fleet, ctx, args);
  if (name === 'fleet_status') return toolStatus(fleet, ctx, args);
  if (name === 'spawn_agent') return toolSpawn(fleet, ctx, args);
  if (name === 'attach_agent') return toolAttach(fleet, ctx, args);
  return toolResult(fleet, ctx, args);
}
