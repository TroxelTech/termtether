import { createHash, createHmac, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { unitNames } from './box-mcp-path.mjs';

export const AUDIT_FILE = 'box-mcp-audit.jsonl';
export const ROTATE_BYTES = 10 * 1024 * 1024;
export const KEEP_FILES = 3;
export const TEXT_PREFIX = 80;
export const HOUR_MS = 60 * 60 * 1000;
export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;

const GATES = new Set(['none', 'cross-agent', 'owner-only']);
const OUTCOMES = new Set(['attempt', 'ok', 'refused', 'denied', 'timeout', 'cancelled', 'error']);
const PRODUCT_RE = /^[a-z0-9][a-z0-9-]*$/;

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

export function lineHash(line) {
  return sha256(String(line).replace(/\n$/, ''));
}

const TEXT_TAG_KEY = randomBytes(32);

export function textTag(str) {
  return createHmac('sha256', TEXT_TAG_KEY).update(String(str ?? ''), 'utf8').digest('hex').slice(0, 16);
}

export function redactText(text, journal = false) {
  const str = String(text ?? '');
  const chars = [...str];
  const field = { len: chars.length, tag: textTag(str) };
  if (!journal) field.prefix = chars.slice(0, TEXT_PREFIX).join('');
  return field;
}

export function lastAnchor(text) {
  let hit = null;
  for (const line of String(text || '').split('\n')) {
    const m = /^box-mcp-audit anchor hash=([0-9a-f]{64}|none) lines=(\d+)$/.exec(line.trim());
    if (m) hit = { hash: m[1], lines: Number(m[2]) };
  }
  return hit;
}

export function journalMatches(product, uid = typeof process.getuid === 'function' ? process.getuid() : null) {
  if (!PRODUCT_RE.test(String(product || ''))) return null;
  if (!Number.isSafeInteger(uid) || uid < 0) return null;
  let unit;
  try { unit = unitNames(product).systemd; } catch { return null; }
  return ['--user', `_SYSTEMD_USER_UNIT=${unit}`, `_UID=${uid}`];
}

export function readSystemJournal(product, spawn = spawnSync, uid = undefined) {
  if (process.platform !== 'linux') return '';
  const match = journalMatches(product, uid);
  if (!match) return '';
  let r;
  try {
    r = spawn('journalctl', [
      ...match, '-o', 'cat', '--no-pager', '-n', '1', '--grep', '^box-mcp-audit anchor ',
    ], { encoding: 'utf8', timeout: 2000 });
  } catch { return ''; }
  if (!r || r.error) return '';
  return String(r.stdout || '');
}

export const MIRROR_MAX_BYTES = 64 * 1024 * 1024;
export const MIRROR_MAX_LINES = 20000;

export function readJournalMirror(product, since, spawn = spawnSync, uid = undefined) {
  if (process.platform !== 'linux') return null;
  const match = journalMatches(product, uid);
  if (!match) return null;
  const t = Date.parse(String(since || ''));
  if (Number.isNaN(t)) return null;
  const args = [...match, '-o', 'cat', '--no-pager', '--since', `@${Math.floor(t / 1000)}`, '-n', String(MIRROR_MAX_LINES)];
  let r;
  try {
    r = spawn('journalctl', args, { encoding: 'utf8', timeout: 3000, maxBuffer: MIRROR_MAX_BYTES });
  } catch { return null; }
  if (!r || r.error || r.status !== 0) return null;
  return String(r.stdout || '');
}

export function journalForm(raw) {
  let obj;
  try { obj = JSON.parse(raw); } catch { return null; }
  if (!obj || typeof obj !== 'object') return null;
  if (obj.args && obj.args.text && typeof obj.args.text === 'object') delete obj.args.text.prefix;
  return JSON.stringify(obj);
}

const MIRROR_SLACK_MS = 10 * 60 * 1000;

function boundValue(v, depth) {
  if (depth > 4) return undefined;
  if (v == null) return v;
  const t = typeof v;
  if (t === 'string') return v.length > 200 ? v.slice(0, 200) : v;
  if (t === 'number') return Number.isFinite(v) ? v : undefined;
  if (t === 'boolean') return v;
  if (Array.isArray(v)) {
    const out = [];
    for (const item of v.slice(0, 20)) {
      const b = boundValue(item, depth + 1);
      if (b !== undefined) out.push(b);
    }
    return out;
  }
  if (t !== 'object') return undefined;
  const o = {};
  let n = 0;
  for (const [k, val] of Object.entries(v)) {
    if (n >= 20) break;
    n += 1;
    const b = boundValue(val, depth + 1);
    if (b !== undefined) o[k] = b;
  }
  return o;
}

function redactArgs(args, journal) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === 'text' && typeof v === 'string') out.text = redactText(v, journal);
    else {
      const b = boundValue(v, 0);
      if (b !== undefined) out[k] = b;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function normCaller(c) {
  const o = c && typeof c === 'object' ? c : {};
  return {
    pane: String(o.pane ?? ''),
    agent: String(o.agent ?? ''),
    client: String(o.client ?? ''),
    verification: String(o.verification ?? ''),
  };
}

function normTarget(t) {
  if (t == null) return undefined;
  const o = typeof t === 'object' ? t : {};
  return { pane: String(o.pane ?? ''), window: String(o.window ?? ''), agent: String(o.agent ?? '') };
}

function normApproval(a) {
  if (!a || typeof a !== 'object') return undefined;
  const o = {};
  if (a.id != null && String(a.id)) o.id = String(a.id).slice(0, 200);
  const who = a.who != null ? a.who : a.by;
  if (who != null && String(who)) o.who = String(who).slice(0, 200);
  const ms = Number.isFinite(a.latencyMs) ? a.latencyMs : a.latency;
  if (Number.isFinite(ms)) o.latencyMs = Math.max(0, Math.floor(ms));
  return Object.keys(o).length ? o : undefined;
}

function pick(set, value) {
  return set.has(value) ? value : undefined;
}

function recordObject(fields, prev, journal) {
  const o = { ts: fields.ts, kind: fields.kind };
  if (fields.caller) o.caller = fields.caller;
  if (fields.tool) o.tool = fields.tool;
  if (fields.target) o.target = fields.target;
  const args = redactArgs(fields.args, journal);
  if (args) o.args = args;
  if (fields.gate) o.gate = fields.gate;
  if (fields.outcome) o.outcome = fields.outcome;
  if (fields.approval) o.approval = fields.approval;
  if (fields.count != null) o.count = fields.count;
  o.prev = prev;
  return o;
}

function splitComplete(text) {
  const src = String(text || '');
  if (!src) return { lines: [], torn: false };
  const torn = !src.endsWith('\n');
  const parts = src.split('\n');
  parts.pop();
  return { lines: parts.filter((l) => l.length > 0), torn };
}

export function createAudit(opt = {}) {
  const fs = opt.fs || nodeFs;
  const configDir = opt.configDir || '';
  const platform = opt.platform || process.platform;
  const mirror = opt.journal === true && platform === 'linux';
  const stdout = opt.stdout || process.stdout;
  const now = opt.now || (() => new Date());
  const rotateBytes = Number.isFinite(opt.rotateBytes) && opt.rotateBytes > 0 ? opt.rotateBytes : ROTATE_BYTES;
  const readJournal = opt.readJournal || (mirror ? () => readSystemJournal(opt.product) : () => '');
  const readMirror = opt.readMirror
    || (mirror && !opt.readJournal ? (since) => readJournalMirror(opt.product, since) : () => null);
  const flags = fs.constants || nodeFs.constants;
  const noFollow = flags.O_NOFOLLOW || 0;
  const state = { headHash: '', lineCount: 0, reads: new Map(), timer: null };

  const fileAt = (gen) => {
    if (!configDir) return '';
    return gen ? join(configDir, `${AUDIT_FILE}.${gen}`) : join(configDir, AUDIT_FILE);
  };

  function kindOf(file) {
    if (!file) return 'missing';
    try {
      const st = fs.lstatSync(file);
      if (st.isSymbolicLink()) return 'symlink';
      if (st.isFile()) return 'file';
      if (st.isDirectory()) return 'dir';
      return 'other';
    } catch (e) {
      if (e && e.code === 'ENOENT') return 'missing';
      return 'error';
    }
  }

  function readFileText(file) {
    const k = kindOf(file);
    if (k === 'missing') return { text: '', error: '' };
    if (k !== 'file') return { text: '', error: k === 'symlink' ? 'symlink' : 'not-file' };
    let fd;
    try {
      fd = fs.openSync(file, flags.O_RDONLY | noFollow);
      const text = fs.readFileSync(fd, 'utf8');
      return { text, error: '' };
    } catch (e) {
      const code = e && e.code === 'ELOOP' ? 'symlink' : 'unreadable';
      return { text: '', error: code };
    } finally {
      if (fd != null) { try { fs.closeSync(fd); } catch { /* empty */ } }
    }
  }

  function readKept() {
    const lines = [];
    let error = '';
    let torn = false;
    for (let gen = KEEP_FILES - 1; gen >= 0; gen -= 1) {
      const read = readFileText(fileAt(gen));
      if (read.error) return { lines, error: read.error, torn };
      const split = splitComplete(read.text);
      if (split.torn) torn = true;
      for (const raw of split.lines) lines.push(raw);
    }
    return { lines, error, torn };
  }

  function recount() {
    const kept = readKept();
    if (kept.error) return kept.error;
    state.lineCount = kept.lines.length;
    state.headHash = kept.lines.length ? lineHash(kept.lines[kept.lines.length - 1]) : '';
    return '';
  }

  function mirrorLine(text) {
    if (!mirror) return;
    try { stdout.write(text); } catch { /* empty */ }
  }

  function writeAnchor() {
    if (!mirror) return;
    const hash = state.headHash || 'none';
    mirrorLine(`box-mcp-audit anchor hash=${hash} lines=${state.lineCount}\n`);
  }

  function ensureDir() {
    if (!configDir) return 'no config dir';
    const k = kindOf(configDir);
    if (k === 'dir' || k === 'symlink') return '';
    if (k === 'file' || k === 'other') return 'config dir is not a directory';
    if (k === 'missing' || k === 'error') {
      try { fs.mkdirSync(configDir, { recursive: true, mode: 0o700 }); } catch (e) {
        return e && e.message ? e.message : 'mkdir';
      }
    }
    return '';
  }

  function appendRaw(fields) {
    const dirErr = ensureDir();
    if (dirErr) return { ok: false, error: dirErr };
    const active = fileAt(0);
    const k = kindOf(active);
    if (k === 'symlink') return { ok: false, error: 'symlink' };
    if (k === 'other' || k === 'dir') return { ok: false, error: 'not-file' };
    if (k === 'file') {
      let size = 0;
      try { size = fs.lstatSync(active).size; } catch { size = 0; }
      if (size >= rotateBytes) {
        const rotated = rotate();
        if (rotated) return { ok: false, error: rotated };
      }
    }
    const prev = state.headHash;
    const fileObj = recordObject(fields, prev, false);
    const line = JSON.stringify(fileObj);
    const written = writeLine(active, `${line}\n`);
    if (written) return { ok: false, error: written };
    state.headHash = lineHash(line);
    state.lineCount += 1;
    if (mirror) {
      const journalObj = recordObject(fields, prev, true);
      mirrorLine(`${JSON.stringify(journalObj)}\n`);
    }
    return { ok: true };
  }

  function writeLine(file, data) {
    let fd;
    try {
      fd = fs.openSync(file, flags.O_WRONLY | flags.O_APPEND | flags.O_CREAT | noFollow, 0o600);
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return 'not-file';
      if ((st.mode & 0o077) !== 0) fs.fchmodSync(fd, 0o600);
      fs.writeSync(fd, data);
      return '';
    } catch (e) {
      if (e && e.code === 'ELOOP') return 'symlink';
      return e && e.message ? e.message : 'write';
    } finally {
      if (fd != null) { try { fs.closeSync(fd); } catch { /* empty */ } }
    }
  }

  function rotate() {
    for (let gen = 0; gen < KEEP_FILES; gen += 1) {
      const k = kindOf(fileAt(gen));
      if (k === 'symlink' || k === 'other' || k === 'dir') return k === 'symlink' ? 'symlink' : 'not-file';
    }
    const oldest = fileAt(KEEP_FILES - 1);
    if (kindOf(oldest) === 'file') {
      try { fs.unlinkSync(oldest); } catch (e) { return e && e.message ? e.message : 'unlink'; }
    }
    for (let gen = KEEP_FILES - 2; gen >= 0; gen -= 1) {
      const src = fileAt(gen);
      if (kindOf(src) !== 'file') continue;
      try { fs.renameSync(src, fileAt(gen + 1)); } catch (e) { return e && e.message ? e.message : 'rename'; }
    }
    const err = recount();
    if (err) return err;
    writeAnchor();
    return '';
  }

  function eventFields(kind, ev) {
    const tool = ev && ev.tool != null ? String(ev.tool).slice(0, 80) : '';
    return {
      ts: now().toISOString(),
      kind,
      caller: normCaller(ev && ev.caller),
      tool: tool || undefined,
      target: normTarget(ev && ev.target),
      args: ev && ev.args,
      gate: pick(GATES, ev && ev.gate),
      outcome: pick(OUTCOMES, ev && ev.outcome),
      approval: normApproval(ev && ev.approval),
    };
  }

  function noteRead(caller, tool) {
    const c = normCaller(caller);
    const name = String(tool ?? '').slice(0, 80);
    const key = JSON.stringify([c.pane, c.agent, c.client, c.verification, name]);
    const row = state.reads.get(key) || { caller: c, tool: name, count: 0 };
    row.count += 1;
    state.reads.set(key, row);
    if (state.reads.size > 10000) flushReads();
    return { ok: true };
  }

  function flushReads() {
    if (!state.reads.size) return { ok: true, wrote: 0 };
    const rows = [...state.reads.values()];
    state.reads.clear();
    let wrote = 0;
    for (const row of rows) {
      const res = appendRaw({
        ts: now().toISOString(),
        kind: 'read',
        caller: row.caller,
        tool: row.tool || undefined,
        count: row.count,
      });
      if (!res.ok) return res;
      wrote += 1;
    }
    return { ok: true, wrote };
  }

  function view(query = {}) {
    const kept = readKept();
    if (kept.error) return { ok: false, error: kept.error, head: { hash: '', lines: 0 }, chain: 'broken', truncated: false, entries: [] };
    let chain = kept.torn ? 'broken' : 'ok';
    let prev = null;
    const parsed = [];
    let anchorStart = -1;
    const journal = lastAnchor(readJournal());
    const anchored = journal && journal.hash !== 'none';
    for (const raw of kept.lines) {
      let obj = null;
      try { obj = JSON.parse(raw); } catch { obj = null; }
      const h = lineHash(raw);
      if (!obj || typeof obj !== 'object' || (prev !== null && obj.prev !== prev)) chain = 'broken';
      if (anchored && h === journal.hash) anchorStart = parsed.length;
      parsed.push(obj && typeof obj === 'object' ? obj : { raw: true });
      prev = h;
    }
    let truncated = false;
    if (anchored) {
      if (anchorStart < 0) truncated = true;
      else {
        let link = journal.hash;
        for (let i = anchorStart + 1; i < kept.lines.length; i += 1) {
          let obj = null;
          try { obj = JSON.parse(kept.lines[i]); } catch { obj = null; }
          if (!obj || obj.prev !== link) { truncated = true; break; }
          link = lineHash(kept.lines[i]);
        }
      }
    }
    const mirrorState = mirror ? checkMirror(kept.lines, anchored && anchorStart >= 0 ? anchorStart : 0, parsed) : 'off';
    let entries = parsed.filter((e) => e && !e.raw);
    const since = query.since ? Date.parse(query.since) : NaN;
    if (query.since) entries = entries.filter((e) => Date.parse(e.ts) >= since);
    let limit = query.limit == null ? DEFAULT_LIMIT : query.limit;
    if (!Number.isFinite(limit) || limit < 0) limit = DEFAULT_LIMIT;
    limit = Math.min(Math.floor(limit), MAX_LIMIT);
    if (entries.length > limit) entries = entries.slice(entries.length - limit);
    const headHash = kept.lines.length ? lineHash(kept.lines[kept.lines.length - 1]) : '';
    return {
      ok: true,
      head: { hash: headHash, lines: kept.lines.length },
      chain,
      truncated,
      mirror: mirrorState,
      entries,
    };
  }

  function checkMirror(lines, from, parsed) {
    if (!lines.length) return 'ok';
    const first = parsed[from];
    const ts = first && typeof first.ts === 'string' ? Date.parse(first.ts) : NaN;
    if (Number.isNaN(ts)) return 'unavailable';
    const text = readMirror(new Date(ts - MIRROR_SLACK_MS).toISOString());
    if (text == null) return 'unavailable';
    const pred = new Set();
    const have = new Set();
    for (let i = from; i < lines.length; i += 1) {
      pred.add(lineHash(lines[i]));
      const form = journalForm(lines[i]);
      if (form != null) have.add(form);
    }
    if (from === 0 && first && typeof first.prev === 'string') pred.add(first.prev);
    for (const raw of String(text).split('\n')) {
      const line = raw.trim();
      if (!line.startsWith('{')) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      if (!obj || typeof obj !== 'object' || typeof obj.prev !== 'string' || !pred.has(obj.prev)) continue;
      if (!have.has(line)) return 'mismatch';
    }
    return 'ok';
  }

  function tick() {
    flushReads();
    writeAnchor();
  }

  function startHourly(ms = HOUR_MS) {
    stopHourly();
    state.timer = setInterval(() => { try { tick(); } catch { /* empty */ } }, ms);
    if (state.timer.unref) state.timer.unref();
  }

  function stopHourly() {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
  }

  function close() {
    stopHourly();
    tick();
  }

  recount();

  return {
    recordWrite(ev) { return appendRaw(eventFields('write', ev)); },
    recordApproval(ev) { return appendRaw(eventFields('approval', ev)); },
    recordDecision(ev) { return appendRaw(eventFields('decision', ev)); },
    noteRead,
    flushReads,
    writeAnchor,
    view,
    head() { return { hash: state.headHash, lines: state.lineCount }; },
    noteMismatch(v) {
      if (!mirror || !v) return;
      const hash = v.head && v.head.hash ? v.head.hash : 'none';
      const lines = v.head ? v.head.lines : 0;
      const anchor = v.truncated ? 'missing' : (v.mirror === 'mismatch' ? 'mirror' : 'chain');
      mirrorLine(`box-mcp-audit mismatch hash=${hash} lines=${lines} anchor=${anchor}\n`);
    },
    startHourly,
    close,
    file: fileAt(0),
  };
}

export const TAMPER_NOTE = 'Evidence of accidental damage or a clumsy edit only. A process running as you can rewrite '
  + 'this log, and on Linux can also add journal lines from inside the box MCP unit.';

export function formatAudit(view) {
  const hash = view && view.head && view.head.hash ? view.head.hash : 'none';
  const lines = view && view.head ? view.head.lines : 0;
  const out = [
    `head ${hash} lines ${lines}`,
    `chain ${view && view.chain === 'broken' ? 'broken' : 'ok'}`,
    `truncated ${view && view.truncated ? 'yes' : 'no'}`,
  ];
  if (view && view.mirror && view.mirror !== 'off') out.push(`journal ${view.mirror}`);
  out.push(`note ${TAMPER_NOTE}`);
  for (const e of (view && view.entries) || []) {
    const who = e.caller && e.caller.agent ? e.caller.agent : '';
    const prefix = e.args && e.args.text && e.args.text.prefix ? e.args.text.prefix : '';
    const count = e.kind === 'read' && e.count != null ? `x${e.count}` : '';
    out.push([e.ts, e.kind, e.tool || '', e.outcome || '', who, count, prefix].filter(Boolean).join(' '));
  }
  return `${out.join('\n')}\n`;
}

export function runAuditCli(argv, opt = {}) {
  const args = Array.isArray(argv) ? argv : [];
  if (args[0] !== 'audit') return { code: 2, error: 'usage' };
  let since = '';
  let limit;
  for (let i = 1; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--since') {
      since = args[i + 1];
      i += 1;
      if (!since || since.startsWith('-')) return { code: 2, error: 'usage' };
    } else if (a === '--limit') {
      const n = args[i + 1];
      i += 1;
      if (!/^\d+$/.test(String(n || ''))) return { code: 2, error: 'usage' };
      limit = Number(n);
    } else return { code: 2, error: 'usage' };
  }
  if (since && Number.isNaN(Date.parse(since))) return { code: 2, error: 'usage' };
  let view;
  try {
    const audit = createAudit({
      configDir: opt.configDir,
      platform: opt.platform,
      product: opt.product,
      stdout: opt.stdout,
      fs: opt.fs,
      now: opt.now,
      readJournal: opt.readJournal,
      journal: true,
    });
    view = audit.view({ since, limit });
  } catch {
    return { code: 1, error: 'audit log unreadable' };
  }
  if (!view.ok) return { code: 1, error: view.error === 'symlink' ? 'audit log is a symlink' : 'audit log unreadable' };
  return { code: 0, text: formatAudit(view) };
}
