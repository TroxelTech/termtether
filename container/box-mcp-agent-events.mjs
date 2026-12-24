import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const EVENTS_DIR_REL = join('.local', 'state', 'termtether-agent-hooks');
export const EVENTS_FILE = 'events.jsonl';
export const LAST_MAX = 64 * 1024;
export const STATES = Object.freeze(['idle', 'working', 'needs-approval', 'waiting-input', 'limited', 'ended']);
export const KINDS = Object.freeze([
  'session-start', 'prompt-submitted', 'working', 'needs-approval', 'waiting-input', 'finished', 'failed', 'session-end',
]);
export const SETTLED = Object.freeze(['idle', 'needs-approval', 'waiting-input', 'limited', 'ended']);

const STATE_SET = new Set(STATES);
const KIND_SET = new Set(KINDS);
const HARNESS_SET = new Set(['claude', 'codex', 'grok']);
const PANE_RE = /^%\d{1,6}$/;
const TOKEN_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const TASK_RE = /^T-[0-9a-f]{6,12}$/;
const WS_RE = /^[A-Za-z0-9 ._-]{1,60}$/;
const READ_MAX = 2 * 1024 * 1024;

export const STALE_MS = 10 * 60 * 1000;
const LIVE = new Set(['working', 'needs-approval', 'waiting-input']);

export function ageOf(ev, now, staleMs = STALE_MS) {
  const age = Math.max(0, now - (ev && Number.isSafeInteger(ev.ts) ? ev.ts : now));
  return { age_s: Math.floor(age / 1000), stale: !!ev && LIVE.has(ev.state) && age >= staleMs };
}

export function limitOver(s, now) { return !!s && s.state === 'limited' && now >= s.resets_at * 1000; }
export function limitNote(s, now) {
  if (!s || s.state !== 'limited') return '';
  const at = new Date(s.resets_at * 1000).toISOString().replace('.000Z', 'Z');
  return limitOver(s, now) ? ` (reset ${at})` : ` until ${at}`;
}

export function eventsDir(home) { return join(String(home || ''), EVENTS_DIR_REL); }

export function parseEvent(line) {
  let o;
  try { o = JSON.parse(line); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  if (!Number.isSafeInteger(o.ts) || o.ts <= 0) return null;
  if (!PANE_RE.test(String(o.pane || ''))) return null;
  if (!HARNESS_SET.has(o.harness) || !KIND_SET.has(o.kind) || !STATE_SET.has(o.state)) return null;
  const ev = { ts: o.ts, pane: o.pane, harness: o.harness, kind: o.kind, state: o.state };
  if (o.state === 'limited') {
    if (!Number.isSafeInteger(o.resets_at) || o.resets_at <= 0) return null;
    ev.resets_at = o.resets_at;
  }
  if (/^\$\d{1,6}$/.test(String(o.tmux_session || ''))) ev.tmux_session = o.tmux_session;
  if (/^@\d{1,6}$/.test(String(o.window_id || ''))) ev.window_id = o.window_id;
  if (WS_RE.test(String(o.workspace || ''))) {
    ev.workspace = o.workspace;
    if (typeof o.window === 'string' && o.window.startsWith(`${o.workspace}:`) && /^\d{1,4}$/.test(o.window.slice(o.workspace.length + 1))) ev.window = o.window;
  }
  if (TOKEN_RE.test(String(o.event || ''))) ev.event = o.event;
  if (Number.isSafeInteger(o.server_pid) && o.server_pid > 1) ev.server_pid = o.server_pid;
  if (TOKEN_RE.test(String(o.session || ''))) ev.session = o.session;
  if (TOKEN_RE.test(String(o.turn || ''))) ev.turn = o.turn;
  if (o.kind === 'session-start' && /^[a-z_]{1,20}$/.test(String(o.source || ''))) ev.source = o.source;
  if (TASK_RE.test(String(o.task || ''))) ev.task = o.task;
  if (Number.isSafeInteger(o.last_message_bytes) && o.last_message_bytes > 0) ev.last_message_bytes = o.last_message_bytes;
  return ev;
}

function readTail(file, fs) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, READ_MAX);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    let text = buf.toString('utf8');
    if (len < size) text = text.slice(text.indexOf('\n') + 1);
    return text;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* empty */ }
  }
}

export function readEvents({ dir, since = 0, pane = '', fs = nodeFs } = {}) {
  const out = [];
  for (const f of [`${EVENTS_FILE}.1`, EVENTS_FILE]) {
    const text = readTail(join(dir, f), fs);
    for (const line of text.split('\n')) {
      if (!line) continue;
      const ev = parseEvent(line);
      if (!ev || ev.ts <= since || (pane && ev.pane !== pane)) continue;
      out.push(ev);
    }
  }
  return out;
}

export function latestByPane(events) {
  const m = new Map();
  for (const ev of events || []) m.set(ev.pane, ev);
  return m;
}

export const CURSOR_RE = /^\d{1,20}\.(?:e|[0-9a-f]{8}):\d{1,12}$/;
const CHUNK_MAX = 4 * 1024 * 1024;

function openGen(file, fs) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const st = fs.fstatSync(fd, { bigint: true });
      const size = Number(st.size);
      const head = Buffer.alloc(Math.min(size, 4096));
      const n = head.length ? fs.readSync(fd, head, 0, head.length, 0) : 0;
      const nl = head.subarray(0, n).indexOf(0x0a);
      const tag = nl < 0 ? 'e' : createHash('sha256').update(head.subarray(0, nl)).digest('hex').slice(0, 8);
      return { fd, ino: String(st.ino), tag, id: `${st.ino}.${tag}`, size };
    } catch (e) { fs.closeSync(fd); throw e; }
  } catch { return null; }
}

function linesFrom(gen, off, fs) {
  const len = Math.max(0, Math.min(gen.size - off, CHUNK_MAX));
  const buf = Buffer.alloc(len);
  const n = len ? fs.readSync(gen.fd, buf, 0, len, off) : 0;
  const out = [];
  let start = 0;
  for (let i = 0; i < n; i++) {
    if (buf[i] !== 0x0a) continue;
    out.push({ line: buf.subarray(start, i).toString('utf8'), end: off + i + 1 });
    start = i + 1;
  }
  return out;
}

export function readFrom({ dir, cursor = '', limit = 100, keep = () => true, fs = nodeFs } = {}) {
  const cur = openGen(join(dir, EVENTS_FILE), fs);
  const old = openGen(join(dir, `${EVENTS_FILE}.1`), fs);
  try {
    let id = '';
    let off = 0;
    if (CURSOR_RE.test(String(cursor))) [id, off] = String(cursor).split(':').map((x, i) => (i ? Number(x) : x));
    const same = (g) => !!(g && id && off <= g.size
      && (g.id === id || (id === `${g.ino}.e` && (off === 0 || g.tag !== 'e'))));
    let gap = false;
    const plan = [];
    if (same(cur)) plan.push([cur, off]);
    else if (same(old)) { plan.push([old, off]); if (cur) plan.push([cur, 0]); }
    else {
      gap = !!id;
      if (old) plan.push([old, 0]);
      if (cur) plan.push([cur, 0]);
    }
    const events = [];
    const ends = [];
    const gens = [old, cur].filter(Boolean).map((g) => g.id);
    let next = cur ? `${cur.id}:0` : '';
    for (const [gen, start] of plan) {
      next = `${gen.id}:${start}`;
      for (const { line, end } of linesFrom(gen, start, fs)) {
        const ev = parseEvent(line);
        if (ev && keep(ev)) {
          if (events.length >= limit) return { events, ends, gens, cursor: next, more: true, gap };
          events.push(ev);
          ends.push(`${gen.id}:${end}`);
        }
        next = `${gen.id}:${end}`;
      }
    }
    return { events, ends, gens, cursor: next, more: false, gap };
  } finally {
    for (const g of [cur, old]) if (g) try { fs.closeSync(g.fd); } catch { /* empty */ }
  }
}

export function cursorAfter(pos, mark, gens) {
  const split = (c) => { const i = String(c).lastIndexOf(':'); return [String(c).slice(0, i), Number(String(c).slice(i + 1))]; };
  const at = (id) => (gens || []).findIndex((g) => g === id || id === `${g.slice(0, g.indexOf('.'))}.e`);
  const [mid, moff] = split(mark);
  const [pid, poff] = split(pos);
  const i = at(mid);
  if (i < 0) return true;
  const j = at(pid);
  return j === i ? poff > moff : j > i;
}

export function readLastMessage({ dir, pane, fs = nodeFs } = {}) {
  if (!PANE_RE.test(String(pane || ''))) return null;
  const file = join(dir, 'last', `${pane.slice(1)}.txt`);
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return null;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, LAST_MAX));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n).toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch {
    return null;
  }
}

function sizeOf(dir, fs) {
  try { return fs.statSync(join(dir, EVENTS_FILE)).size; } catch { return -1; }
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) { resolve(); return; }
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); if (signal) signal.removeEventListener('abort', done); resolve(); }
    if (signal) signal.addEventListener('abort', done, { once: true });
  });
}

export async function waitForPane({
  dir, pane, states = SETTLED, since = 0, timeoutMs = 60000, pollMs = 500, signal = null, now = () => Date.now(), fs = nodeFs,
} = {}) {
  const want = new Set(states);
  const deadline = now() + timeoutMs;
  let lastSize = -2;
  let latest = null;
  for (;;) {
    const size = sizeOf(dir, fs);
    if (size !== lastSize) {
      lastSize = size;
      const evs = readEvents({ dir, pane, fs });
      latest = evs.length ? evs[evs.length - 1] : null;
      if (latest && latest.ts > since && want.has(latest.state)) return { reached: true, event: latest };
    }
    if (signal && signal.aborted) return { reached: false, cancelled: true, event: latest };
    const left = deadline - now();
    if (left <= 0) return { reached: false, event: latest };
    await sleep(Math.min(pollMs, left), signal);
  }
}

export const MCP_MARK_DIR = 'mcp';
export const SEEN_EVERY_MS = 30 * 1000;
const MARKS = new Set(['seen', 'notified']);
const MARKED_MAX = 512;

export function attestedPaneNumber(caller) {
  if (!caller || caller.verification !== 'attested' || !caller.pane || caller.pane.claim === true) return '';
  const m = /^%(\d{1,6})$/.exec(typeof caller.pane.id === 'string' ? caller.pane.id : '');
  return m ? m[1] : '';
}

export function createMarkMemory(product = '') {
  return { at: new Map(), open: new Map(), product: /^[a-z][a-z0-9-]{0,40}$/.test(product || '') ? product : 'termtether' };
}

export function clearSeen(dir, memory, n = '', fs = nodeFs) {
  if (!dir || !memory) return;
  if (n) memory.at.delete(n); else memory.at.clear();
  const sub = join(dir, MCP_MARK_DIR);
  let names = [`${n}.${memory.product}.seen`];
  if (!n) { try { names = fs.readdirSync(sub).filter((f) => /^\d+$/.test(f.split('.')[0]) && f.slice(f.indexOf('.')) === `.${memory.product}.seen`); } catch { return; } }
  for (const f of names) { try { fs.unlinkSync(join(sub, f)); } catch { /* empty */ } }
}

export function trackConnection(dir, caller, memory) {
  const n = attestedPaneNumber(caller);
  if (!n || !memory || caller.viaDaemon) return () => {};
  memory.open.set(n, (memory.open.get(n) || 0) + 1);
  return () => {
    const left = memory.open.get(n) - 1;
    if (left > 0) { memory.open.set(n, left); return; }
    memory.open.delete(n);
    clearSeen(dir, memory, n);
  };
}

export function markMcp(dir, caller, what, now, memory = null, fs = nodeFs) {
  const n = attestedPaneNumber(caller);
  if (!dir || !n || !MARKS.has(what) || !Number.isSafeInteger(now) || now <= 0) return false;
  if (what === 'seen' && caller.viaDaemon) return false;
  if (what === 'seen' && memory) {
    const last = memory.at.get(n);
    if (Number.isSafeInteger(last) && now - last >= 0 && now - last < SEEN_EVERY_MS) return false;
  }
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    const sub = join(dir, MCP_MARK_DIR);
    fs.mkdirSync(sub, { recursive: true, mode: 0o700 });
    const file = join(sub, what === 'seen' ? `${n}.${memory ? memory.product : 'termtether'}.seen` : `${n}.${what}`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${now}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch { return false; }
  if (what === 'seen' && memory) {
    memory.at.delete(n);
    memory.at.set(n, now);
    while (memory.at.size > MARKED_MAX) memory.at.delete(memory.at.keys().next().value);
  }
  return true;
}
