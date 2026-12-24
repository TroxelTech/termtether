
import {
  chmodSync, closeSync, constants as FS, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, readFileSync, readdirSync, unlinkSync, writeSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { writeFileAtomic } from './http-util.mjs';
import { untrustedReason } from './gh-owner-store.mjs';
import { canonicalJson, entryHash, parseCanonical } from './chain-core.mjs';
import { convOk, ulidOk } from './chat-msg.mjs';
import { compareHlc } from './chat-hlc.mjs';
import { acceptsStoredAt, retentionCutoff } from './chat-retain.mjs';
import { chatSettingsText, parseChatSettings } from './chat-settings.mjs';
import { openSignedLine } from './chat-sign.mjs';
import { verifyChatMessage, verifyChatRecord } from './chat-verify.mjs';

export const CHAT_INDEX = 'index.json';
export const CHAT_SETTINGS = 'settings.json';
export const CHAT_LOG_CACHE = 'log-sync.json';
export const CHAT_CONV_MAX = 32 * 1024 * 1024;
const CONV_FILE_RE = /^[A-Za-z0-9_-]{43}\.jsonl$/;

const PRODUCT_RE = /^termtether(?:-[a-z0-9][a-z0-9-]{0,62})?$/;
export function chatStateDir(env = process.env, home, product = 'termtether') {
  const name = typeof product === 'string' && PRODUCT_RE.test(product) ? product : 'termtether';
  const xdg = env && env.XDG_STATE_HOME;
  const base = typeof xdg === 'string' && isAbsolute(xdg) ? xdg : join(home || homedir(), '.local', 'state');
  return join(base, name, 'chat');
}

export function chatProductOf(configDir) {
  if (typeof configDir !== 'string' || !configDir) return 'termtether';
  const name = basename(configDir);
  if (PRODUCT_RE.test(name)) return name;
  return 'termtether-cfg-' + createHash('sha256').update(resolve(configDir)).digest('hex').slice(0, 16);
}

export function chatConfigDir(configDir) {
  return join(configDir, 'chat');
}

function fail(rule, reason) {
  return reason ? { ok: false, rule, reason } : { ok: false, rule };
}

function uidNow() {
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

export function convRoom(size, extra) {
  if (!Number.isSafeInteger(size) || size < 0) return false;
  if (!Number.isSafeInteger(extra) || extra < 0) return false;
  return size <= CHAT_CONV_MAX && extra <= CHAT_CONV_MAX - size;
}

function ensureDir(dir) {
  let st = null;
  try { st = lstatSync(dir); } catch (e) {
    if (e.code !== 'ENOENT') return 'io';
  }
  if (st) {
    if (st.isSymbolicLink()) return 'symlink';
    if (!st.isDirectory()) return 'not-dir';
    const uid = uidNow();
    if (uid != null && st.uid !== uid) return `is owned by uid ${st.uid}, not ${uid}`;
    if (st.mode & 0o022) return 'mode';
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  try { chmodSync(dir, 0o700); } catch { return 'mode'; }
  let again;
  try { again = lstatSync(dir); } catch { return 'io'; }
  if (again.isSymbolicLink() || !again.isDirectory()) return 'not-dir';
  if (again.mode & 0o022) return 'mode';
  return null;
}

function readPrivateFile(file) {
  let fd;
  try { fd = openSync(file, FS.O_RDONLY | FS.O_NONBLOCK | (FS.O_NOFOLLOW || 0)); }
  catch (e) {
    if (e.code === 'ENOENT') return { absent: true };
    if (e.code === 'ELOOP') return { refused: 'is a symlink' };
    return { error: e.code || 'open' };
  }
  try {
    const st = fstatSync(fd);
    const why = untrustedReason(st, uidNow());
    if (why) return { refused: why };
    if (st.mode & 0o077) return { refused: 'is group/world-readable' };
    if (st.size > CHAT_CONV_MAX) return { error: 'size' };
    return { raw: readFileSync(fd, 'utf8'), size: st.size };
  } catch (e) {
    return { error: (e && e.code) || 'read' };
  } finally { try { closeSync(fd); } catch { /* empty */ } }
}

function writePrivate(path, data) {
  let st = null;
  try { st = lstatSync(path); } catch (e) {
    if (e.code !== 'ENOENT') return fail('io');
  }
  if (st) {
    if (st.isSymbolicLink()) return fail('refused', 'is a symlink');
    if (!st.isFile()) return fail('refused', 'is not a regular file');
    const why = untrustedReason(st, uidNow());
    if (why) return fail('refused', why);
    if (st.mode & 0o077) return fail('refused', 'is group/world-readable');
  }
  const text = typeof data === 'string' ? data : String(data);
  if (Buffer.byteLength(text, 'utf8') > CHAT_CONV_MAX) return fail('size');
  writeFileAtomic(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
  return { ok: true };
}

function appendRecord(path, text) {
  const flag = FS.O_WRONLY | FS.O_APPEND | (FS.O_NOFOLLOW || 0);
  let fd;
  let created = false;
  try {
    fd = openSync(path, flag);
  } catch (e) {
    if (e.code === 'ELOOP') return fail('refused', 'is a symlink');
    if (e.code !== 'ENOENT') return fail('io');
    try {
      fd = openSync(path, flag | FS.O_CREAT | FS.O_EXCL, 0o600);
      created = true;
    } catch (e2) {
      if (e2.code === 'EEXIST') return appendRecord(path, text);
      return fail('io');
    }
  }
  try {
    if (created) fchmodSync(fd, 0o600);
    const st = fstatSync(fd);
    const why = untrustedReason(st, uidNow());
    if (why) return fail('refused', why);
    if ((st.mode & 0o777) !== 0o600) return fail('refused', 'is group/world-readable');
    const buf = Buffer.from(text, 'utf8');
    if (!convRoom(st.size, buf.length)) return fail('size');
    for (let off = 0; off < buf.length;) off += writeSync(fd, buf, off, buf.length - off);
    fsyncSync(fd);
    return { ok: true };
  } finally { try { closeSync(fd); } catch { /* empty */ } }
}

function emptyIndex() {
  return { v: 1, pruned_before: 0, ids: {}, gone: [] };
}

function indexText(index) {
  const gone = [...new Set(index.gone)].sort();
  const ids = {};
  for (const id of Object.keys(index.ids).sort()) ids[id] = index.ids[id];
  return canonicalJson({ gone, ids, pruned_before: index.pruned_before, v: 1 });
}

function parseIndex(raw) {
  const body = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  const parsed = parseCanonical(body);
  if (!parsed || parsed.v !== 1) return null;
  const keys = Object.keys(parsed);
  if (keys.length !== 4) return null;
  if (!Object.hasOwn(parsed, 'gone') || !Object.hasOwn(parsed, 'ids')) return null;
  if (!Object.hasOwn(parsed, 'pruned_before') || !Object.hasOwn(parsed, 'v')) return null;
  if (!Number.isSafeInteger(parsed.pruned_before) || parsed.pruned_before < 0) return null;
  if (!Array.isArray(parsed.gone) || parsed.gone.some((id) => !ulidOk(id))) return null;
  if (parsed.ids === null || typeof parsed.ids !== 'object' || Array.isArray(parsed.ids)) return null;
  const gone = new Set(parsed.gone);
  if (gone.size !== parsed.gone.length) return null;
  const ids = {};
  for (const id of Object.keys(parsed.ids)) {
    if (!ulidOk(id) || gone.has(id)) return null;
    const row = parsed.ids[id];
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const rk = Object.keys(row);
    if (rk.length !== 2 || !convOk(row.conv) || !convOk(row.sum)) return null;
    ids[id] = { conv: row.conv, sum: row.sum };
  }
  return { v: 1, pruned_before: parsed.pruned_before, ids, gone: [...gone] };
}

function loadIndex(stateDir) {
  const got = readPrivateFile(join(stateDir, CHAT_INDEX));
  if (got.absent) return { ok: true, index: emptyIndex() };
  if (got.refused) return fail('refused', got.refused);
  if (got.error === 'size') return fail('size');
  if (got.error) return fail('index');
  const index = parseIndex(got.raw);
  if (!index) return fail('index');
  return { ok: true, index };
}

function saveIndex(stateDir, index) {
  const text = indexText(index);
  if (text == null) return fail('index');
  return writePrivate(join(stateDir, CHAT_INDEX), text + '\n');
}

function rememberGone(stateDir, index, id) {
  if (!index.gone.includes(id)) index.gone.push(id);
  delete index.ids[id];
  return saveIndex(stateDir, index);
}

export function readRetention(opts) {
  const configDir = opts && opts.configDir;
  if (!configDir) return fail('paths');
  const dir = chatConfigDir(configDir);
  let st = null;
  try { st = lstatSync(dir); } catch (e) {
    if (e.code === 'ENOENT') return parseChatSettings(null);
    return fail('io');
  }
  if (st.isSymbolicLink()) return fail('refused', 'is a symlink');
  const got = readPrivateFile(join(dir, CHAT_SETTINGS));
  if (got.absent) return parseChatSettings(null);
  if (got.refused) return fail('refused', got.refused);
  if (got.error) return fail('settings');
  return parseChatSettings(got.raw);
}

function writeSettings(body, opts) {
  const text = chatSettingsText(body);
  if (text == null) return fail('settings');
  const dir = chatConfigDir(opts.configDir);
  const why = ensureDir(dir);
  if (why) return fail('refused', why);
  return writePrivate(join(dir, CHAT_SETTINGS), text + '\n');
}

export function setRetentionDays(days, opts) {
  if (!opts || !opts.configDir) return fail('paths');
  const cur = readRetention(opts);
  if (!cur.ok) return cur;
  return writeSettings({ retention_days: days, opt_out: cur.opt_out }, opts);
}

const NAMED_RE = /^[a-z0-9][a-z0-9.-]{0,40}$/;

function chatNamedPath(stateDir, name) {
  if (!stateDir || typeof name !== 'string' || !NAMED_RE.test(name)) return null;
  return join(stateDir, name);
}

export function readChatNamed(stateDir, name) {
  const path = chatNamedPath(stateDir, name);
  if (!path) return fail('shape');
  const got = readPrivateFile(path);
  if (got.absent) return { ok: true, absent: true };
  if (got.refused) return fail('refused', got.refused);
  if (got.error) return fail('io');
  return { ok: true, raw: got.raw };
}

export function writeChatNamed(stateDir, name, text) {
  const path = chatNamedPath(stateDir, name);
  if (!path || typeof text !== 'string') return fail('shape');
  const why = ensureDir(stateDir);
  if (why) return fail('refused', why);
  return writePrivate(path, text);
}

export function removeChatNamed(stateDir, name) {
  const path = chatNamedPath(stateDir, name);
  if (!path) return fail('shape');
  let st = null;
  try { st = lstatSync(path); } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, removed: false };
    return fail('io');
  }
  if (st.isSymbolicLink()) return fail('refused', 'is a symlink');
  if (!st.isFile()) return fail('refused', 'is not a regular file');
  const why = untrustedReason(st, uidNow());
  if (why) return fail('refused', why);
  if (st.mode & 0o077) return fail('refused', 'is group/world-readable');
  try { unlinkSync(path); } catch { return fail('io'); }
  return { ok: true, removed: true };
}

export function wipeChatState(stateDir) {
  if (!stateDir) return fail('paths');
  let st = null;
  try { st = lstatSync(stateDir); } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, wiped: 0 };
    return fail('io');
  }
  if (st.isSymbolicLink()) return fail('refused', 'is a symlink');
  if (!st.isDirectory()) return fail('refused', 'is not a directory');
  const uid = uidNow();
  if (uid != null && st.uid !== uid) return fail('refused', `is owned by uid ${st.uid}, not ${uid}`);
  let names;
  try { names = readdirSync(stateDir); } catch { return fail('io'); }
  const doomed = [];
  for (const name of names) {
    if (name !== CHAT_INDEX && name !== CHAT_LOG_CACHE && !CONV_FILE_RE.test(name)) continue;
    const path = join(stateDir, name);
    let fst;
    try { fst = lstatSync(path); } catch { return fail('io'); }
    if (fst.isSymbolicLink()) return fail('refused', 'is a symlink');
    if (!fst.isFile()) return fail('refused', 'is not a regular file');
    const why = untrustedReason(fst, uid);
    if (why) return fail('refused', why);
    doomed.push(path);
  }
  for (const path of doomed) {
    try { unlinkSync(path); } catch { return fail('io'); }
  }
  return { ok: true, wiped: doomed.length };
}

export function setChatOptOut(on, opts) {
  if (!opts || !opts.configDir || typeof on !== 'boolean') return fail(typeof on === 'boolean' ? 'paths' : 'settings');
  if (on && !opts.stateDir) return fail('paths');
  const cur = readRetention(opts);
  if (!cur.ok) return cur;
  const wrote = writeSettings({ retention_days: cur.days, opt_out: on }, opts);
  if (!wrote.ok) return wrote;
  if (!on) return { ok: true, opt_out: false };
  if (!opts.stateDir) return fail('paths');
  const wiped = wipeChatState(opts.stateDir);
  if (!wiped.ok) return wiped;
  return { ok: true, opt_out: true, wiped: wiped.wiped };
}

function signedOf(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
  return canonicalJson(msg);
}

function readEnvelopes(raw) {
  if (raw === '') return { ok: true, rows: [] };
  if (!raw.endsWith('\n')) return fail('canonical');
  const lines = raw.slice(0, -1).split('\n');
  const rows = [];
  for (const line of lines) {
    if (!line) return fail('canonical');
    const env = parseCanonical(line);
    if (!env) return fail('canonical');
    const keys = Object.keys(env);
    if (keys.length !== 2 || !Object.hasOwn(env, 'at') || !Object.hasOwn(env, 'msg')) return fail('canonical');
    if (!Number.isSafeInteger(env.at) || env.at < 0) return fail('canonical');
    const signed = signedOf(env.msg);
    if (signed == null) return fail('canonical');
    const opened = openSignedLine(signed);
    if (!opened.ok) return opened;
    rows.push({ at: env.at, signed, message: opened.message });
  }
  return { ok: true, rows };
}

function readConvFile(path) {
  let st = null;
  try { st = lstatSync(path); } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, rows: [], absent: true };
    return fail('io');
  }
  if (st.isSymbolicLink()) return fail('refused', 'is a symlink');
  if (!st.isFile()) return fail('refused', 'is not a regular file');
  if (st.size > CHAT_CONV_MAX) return fail('size');
  const got = readPrivateFile(path);
  if (got.absent) return { ok: true, rows: [], absent: true };
  if (got.refused) return fail('refused', got.refused);
  if (got.error === 'size') return fail('size');
  if (got.error) return fail('io');
  return readEnvelopes(got.raw);
}

function verifyRows(rows, opts) {
  const out = [];
  for (const row of rows) {
    const checked = verifyChatRecord(row.signed, {
      ...opts, chainLines: chainFor(opts, row.message.author), githubIds: partiesFor(opts, row.message.conv),
    });
    if (!checked.ok) return checked;
    if (checked.message.conv !== row.message.conv) return fail('conv');
    out.push({ at: row.at, message: checked.message, signed: row.signed });
  }
  return { ok: true, rows: out };
}

function requirePaths(opts) {
  if (!opts || !opts.stateDir || !opts.configDir) return fail('paths');
  return null;
}

export function appendChat(line, opts) {
  const paths = requirePaths(opts);
  if (paths) return paths;
  const now = opts.now;
  const at = Object.hasOwn(opts, 'at') ? opts.at : now;
  const verified = verifyChatMessage(line, opts);
  if (!verified.ok) return verified;
  const kept = readRetention(opts);
  if (!kept.ok) return kept;
  if (kept.opt_out) return fail('opt-out');
  const whyState = ensureDir(opts.stateDir);
  if (whyState) return fail('refused', whyState);
  const loaded = loadIndex(opts.stateDir);
  if (!loaded.ok) return loaded;
  const index = loaded.index;
  const id = verified.message.id;
  if (index.gone.includes(id)) return fail('pruned');
  const sum = entryHash(line);
  if (sum == null) return fail('canonical');
  const known = index.ids[id];
  if (known) {
    if (known.sum === sum && known.conv === verified.message.conv) return { ok: true, stored: false, reason: 'duplicate', id };
    return fail('id-conflict');
  }
  const file = join(opts.stateDir, verified.message.conv + '.jsonl');
  const existing = readConvFile(file);
  if (!existing.ok) return existing;
  for (const row of existing.rows || []) {
    if (row.message.id !== id) continue;
    if (row.signed === line) {
      index.ids[id] = { conv: verified.message.conv, sum };
      const repaired = saveIndex(opts.stateDir, index);
      if (!repaired.ok) return repaired;
      return { ok: true, stored: false, reason: 'duplicate', id };
    }
    return fail('id-conflict');
  }
  const age = acceptsStoredAt(at, now, kept.days, index.pruned_before);
  if (age === 'pruned') {
    const saved = rememberGone(opts.stateDir, index, id);
    if (!saved.ok) return saved;
    return fail('pruned');
  }
  if (age) return fail(age);
  const opened = openSignedLine(line);
  if (!opened.ok) return opened;
  const env = canonicalJson({ at, msg: { p: opened.message, sig: opened.sig } });
  if (env == null) return fail('canonical');
  const record = env + '\n';
  let size = 0;
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink()) return fail('refused', 'is a symlink');
    size = st.size;
  } catch (e) {
    if (e.code !== 'ENOENT') return fail('io');
  }
  if (!convRoom(size, Buffer.byteLength(record, 'utf8'))) return fail('size');
  const wrote = appendRecord(file, record);
  if (!wrote.ok) return wrote;
  index.ids[id] = { conv: verified.message.conv, sum };
  const saved = saveIndex(opts.stateDir, index);
  if (!saved.ok) return saved;
  return { ok: true, stored: true, id, conv: verified.message.conv };
}

export function readChat(conv, opts) {
  if (!opts || !opts.stateDir) return fail('paths');
  if (!convOk(conv)) return fail('shape');
  if (opts.configDir) {
    const kept = readRetention(opts);
    if (!kept.ok) return kept;
    if (kept.opt_out) return { ok: true, messages: [] };
  }
  let dirSt = null;
  try { dirSt = lstatSync(opts.stateDir); } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, messages: [] };
    return fail('io');
  }
  if (dirSt.isSymbolicLink()) return fail('refused', 'is a symlink');
  const file = join(opts.stateDir, conv + '.jsonl');
  const existing = readConvFile(file);
  if (!existing.ok) return existing;
  if (existing.absent) return { ok: true, messages: [] };
  const checked = verifyRows(existing.rows, opts);
  if (!checked.ok) return checked;
  for (const row of checked.rows) {
    if (row.message.conv !== conv) return fail('conv');
  }
  const messages = checked.rows.map((row) => ({ at: row.at, message: row.message }));
  messages.sort((a, b) => {
    const cmp = compareHlc(a.message.hlc, b.message.hlc);
    if (cmp == null) return 0;
    if (cmp !== 0) return cmp;
    if (a.message.id < b.message.id) return -1;
    if (a.message.id > b.message.id) return 1;
    return 0;
  });
  return { ok: true, messages };
}

function listConvFiles(stateDir) {
  let names;
  try { names = readdirSync(stateDir); } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, names: [] };
    return fail('io');
  }
  return { ok: true, names: names.filter((name) => CONV_FILE_RE.test(name)).sort() };
}

function envelopeText(row) {
  const opened = openSignedLine(row.signed);
  if (!opened.ok) return null;
  return canonicalJson({ at: row.at, msg: { p: opened.message, sig: opened.sig } });
}

function chainFor(opts, author) {
  if (typeof opts.chainFor === 'function') return opts.chainFor(author);
  return opts.chainLines;
}

function partiesFor(opts, conv) {
  if (typeof opts.parties === 'function') return opts.parties(conv);
  return opts.githubIds;
}

function fileStamp(file) {
  try {
    const st = lstatSync(file);
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch { return null; }
}

function chainKey(lines) {
  if (!Array.isArray(lines)) return 'none';
  const h = createHash('sha256');
  h.update(String(lines.length));
  for (const line of lines) h.update('\n').update(String(line));
  return h.digest('base64url');
}

function memoHolds(held, stamp, opts) {
  if (!held || held.stamp !== stamp) return false;
  for (const [author, key] of held.chains) {
    if (chainKey(chainFor(opts, author)) !== key) return false;
  }
  return true;
}

export function readChatRecords(opts) {
  const paths = requirePaths(opts);
  if (paths) return paths;
  const kept = readRetention(opts);
  if (!kept.ok) return kept;
  if (kept.opt_out) return { ok: true, records: [] };
  const memo = opts.memo instanceof Map ? opts.memo : null;
  let dirSt = null;
  try { dirSt = lstatSync(opts.stateDir); } catch (e) {
    if (memo) memo.clear();
    if (e.code === 'ENOENT') return { ok: true, records: [] };
    return fail('io');
  }
  if (dirSt.isSymbolicLink()) return fail('refused', 'is a symlink');
  const listed = listConvFiles(opts.stateDir);
  if (!listed.ok) return listed;
  if (memo) for (const name of [...memo.keys()]) if (!listed.names.includes(name)) memo.delete(name);
  const records = [];
  for (const name of listed.names) {
    const file = join(opts.stateDir, name);
    const stamp = memo ? fileStamp(file) : null;
    const held = memo ? memo.get(name) : null;
    if (stamp && memoHolds(held, stamp, opts)) { records.push(...held.records); continue; }
    if (memo) memo.delete(name);
    const existing = readConvFile(file);
    if (!existing.ok) return existing;
    if (existing.absent) continue;
    const mine = [];
    const chains = new Map();
    for (const row of existing.rows) {
      const lines = chainFor(opts, row.message.author);
      const checked = verifyChatRecord(row.signed, {
        chainLines: lines,
        githubIds: partiesFor(opts, row.message.conv),
      });
      if (!checked.ok) return checked;
      if (checked.message.conv + '.jsonl' !== name) return fail('conv');
      if (memo && !chains.has(checked.message.author)) chains.set(checked.message.author, chainKey(lines));
      mine.push({
        id: checked.message.id, conv: checked.message.conv, at: row.at, signed: row.signed,
      });
    }
    records.push(...mine);
    if (memo && stamp && stamp === fileStamp(file)) memo.set(name, { stamp, records: mine, chains });
  }
  records.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { ok: true, records };
}

export function readChatStored(opts) {
  const paths = requirePaths(opts);
  if (paths) return paths;
  const conv = opts.conv;
  if (conv !== undefined && !convOk(conv)) return fail('shape');
  const kept = readRetention(opts);
  if (!kept.ok) return kept;
  if (kept.opt_out) return { ok: true, messages: [] };
  let dirSt = null;
  try { dirSt = lstatSync(opts.stateDir); } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, messages: [] };
    return fail('io');
  }
  if (dirSt.isSymbolicLink()) return fail('refused', 'is a symlink');
  if (!dirSt.isDirectory()) return fail('refused', 'is not a directory');
  let names;
  if (conv !== undefined) names = [conv + '.jsonl'];
  else {
    const listed = listConvFiles(opts.stateDir);
    if (!listed.ok) return listed;
    names = listed.names;
  }
  const messages = [];
  for (const name of names) {
    const existing = readConvFile(join(opts.stateDir, name));
    if (!existing.ok) return existing;
    for (const row of existing.rows) {
      if (row.message.conv + '.jsonl' !== name) return fail('conv');
      messages.push({ at: row.at, message: row.message });
    }
  }
  messages.sort((a, b) => chatOrder(a.message, b.message));
  return { ok: true, messages };
}

export function chatOrder(a, b) {
  const cmp = compareHlc(a.hlc, b.hlc);
  if (cmp) return cmp;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function pruneChat(opts) {
  const paths = requirePaths(opts);
  if (paths) return paths;
  if (!Number.isSafeInteger(opts.now) || opts.now < 0) return fail('at');
  const kept = readRetention(opts);
  if (!kept.ok) return kept;
  if (kept.opt_out) {
    const wiped = wipeChatState(opts.stateDir);
    if (!wiped.ok) return wiped;
    return { ok: true, removed: 0, pruned_before: 0, optedOut: true };
  }
  const cutoff = retentionCutoff(opts.now, kept.days);
  if (cutoff == null) return fail('settings');
  const why = ensureDir(opts.stateDir);
  if (why) return fail('refused', why);
  const loaded = loadIndex(opts.stateDir);
  if (!loaded.ok) return loaded;
  const index = loaded.index;
  const listed = listConvFiles(opts.stateDir);
  if (!listed.ok) return listed;

  const plans = [];
  for (const name of listed.names) {
    const file = join(opts.stateDir, name);
    const existing = readConvFile(file);
    if (!existing.ok) return existing;
    const checked = verifyRows(existing.rows, opts);
    if (!checked.ok) return checked;
    const keep = [];
    const drop = [];
    for (const row of checked.rows) {
      if (row.message.conv + '.jsonl' !== name) return fail('conv');
      if (index.gone.includes(row.message.id) || row.at < cutoff) drop.push(row);
      else keep.push(row);
    }
    plans.push({ name, file, keep, drop });
  }

  let removed = 0;
  const ids = {};
  const seen = new Set();
  for (const plan of plans) {
    for (const row of plan.drop) {
      seen.add(row.message.id);
      if (!index.gone.includes(row.message.id)) index.gone.push(row.message.id);
      removed += 1;
    }
    for (const row of plan.keep) {
      seen.add(row.message.id);
      const sum = entryHash(row.signed);
      if (sum == null) return fail('canonical');
      ids[row.message.id] = { conv: row.message.conv, sum };
    }
  }
  for (const id of Object.keys(index.ids)) {
    if (!seen.has(id) && !index.gone.includes(id)) index.gone.push(id);
  }
  index.ids = ids;
  index.pruned_before = Math.max(index.pruned_before, cutoff);
  const saved = saveIndex(opts.stateDir, index);
  if (!saved.ok) return saved;
  for (const plan of plans) {
    if (!plan.drop.length) continue;
    const lines = [];
    for (const row of plan.keep) {
      const text = envelopeText(row);
      if (text == null) return fail('canonical');
      lines.push(text);
    }
    const wrote = writePrivate(plan.file, lines.length ? lines.join('\n') + '\n' : '');
    if (!wrote.ok) return wrote;
  }
  return { ok: true, removed, pruned_before: index.pruned_before };
}
