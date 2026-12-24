
import { canonicalJson, parseCanonical } from './chain-core.mjs';
import { ulidOk } from './chat-msg.mjs';
import { openSignedLine } from './chat-sign.mjs';
import { chatSyncActive } from './chat-settings.mjs';
import {
  CHAT_LOG_CACHE, appendChat, chatProductOf, chatStateDir, readChatNamed, readChatRecords, readRetention,
  removeChatNamed, wipeChatState, writeChatNamed,
} from './chat-store.mjs';
import { verifyChatMessage } from './chat-verify.mjs';
import {
  MAX_PAGE_RECORDS, RECORD_MAX_BYTES, emptySyncDoc, localWrite, recordBytes,
} from './sync-store.mjs';
import { checkVersion } from './sync-version.mjs';

export const CHAT_LOG_NS = 'chat.log';
export const CHAT_LOG_VALUE_MAX = 24 * 1024;
export const CHAT_LOG_PROJECT_MAX = 2000;
export const CHAT_LOG_PROJECT_BYTES = 8 * 1024 * 1024;

function valueOk(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== 2 || !Object.hasOwn(v, 'at') || !Object.hasOwn(v, 'line')) return false;
  if (!Number.isSafeInteger(v.at) || v.at < 0) return false;
  return typeof v.line === 'string' && v.line.length >= 2;
}

export const chatLogRules = Object.freeze({
  maxKeys: 10_000,
  maxValueBytes: CHAT_LOG_VALUE_MAX,
  keepTombstones: false,
  keyOk: (k) => ulidOk(k),
  valueOk,
});

const NAMESPACES = Object.freeze({ [CHAT_LOG_NS]: chatLogRules });

function dirs(opts) {
  return {
    stateDir: opts.stateDir || chatStateDir(opts.env, opts.home, chatProductOf(opts.configDir)),
    configDir: opts.configDir,
  };
}

function clockOf(opts) {
  const src = Object.hasOwn(opts, 'now') ? opts.now : opts.clock;
  if (typeof src === 'function') {
    const n = src();
    if (Number.isSafeInteger(n) && n >= 0) return n;
  } else if (Number.isSafeInteger(src) && src >= 0) return src;
  return Date.now();
}

function chainLinesFor(opts, author) {
  if (typeof opts.chainFor === 'function') return opts.chainFor(author);
  if (typeof opts.chainLines === 'function') return opts.chainLines(author);
  return opts.chainLines;
}

function partiesFor(opts, conv) {
  if (typeof opts.parties === 'function') return opts.parties(conv);
  if (typeof opts.githubIds === 'function') return opts.githubIds(conv);
  return opts.githubIds;
}

function suspendedFor(opts) {
  return typeof opts.suspendedKeys === 'function' ? opts.suspendedKeys() : opts.suspendedKeys;
}

function copyWith(doc, recs) {
  const ns = Object.create(null);
  for (const name of Object.keys(doc.ns)) ns[name] = doc.ns[name];
  if (recs && Object.keys(recs).length) ns[CHAT_LOG_NS] = recs;
  return { ...doc, ns };
}

function loadCache(stateDir, self) {
  const got = readChatNamed(stateDir, CHAT_LOG_CACHE);
  if (!got.ok) return { refused: got.rule === 'refused', items: null };
  if (got.absent) return { refused: false, items: null };
  const body = got.raw.endsWith('\n') ? got.raw.slice(0, -1) : got.raw;
  const parsed = parseCanonical(body);
  const items = parsed && parsed.items;
  const plain = items && typeof items === 'object' && !Array.isArray(items);
  if (!parsed || parsed.v !== 1 || parsed.self !== self || !plain) return { refused: false, items: null };
  if (Object.keys(parsed).length !== 3) return { refused: false, items: null };
  return { refused: false, items };
}

function saveCache(stateDir, self, items, blocked) {
  if (blocked) return;
  const text = canonicalJson({ items, self, v: 1 });
  if (text == null) return;
  const body = text + '\n';
  if (!Object.keys(items).length) {
    removeChatNamed(stateDir, CHAT_LOG_CACHE);
    return;
  }
  const cur = readChatNamed(stateDir, CHAT_LOG_CACHE);
  if (!cur.ok || cur.raw === body) return;
  writeChatNamed(stateDir, CHAT_LOG_CACHE, body);
}

function reusable(ver, rec, self, accept) {
  const checked = checkVersion(ver, { maxValueBytes: CHAT_LOG_VALUE_MAX });
  if (!checked || checked.del || checked.by !== self) return null;
  if (!checked.val || checked.val.line !== rec.signed || checked.val.at !== rec.at) return null;
  if (recordBytes(CHAT_LOG_NS, rec.id, [checked]) > RECORD_MAX_BYTES) return null;
  if (typeof accept !== 'function') return checked;
  try {
    if (accept(CHAT_LOG_NS, rec.id, checked, emptySyncDoc()) !== true) return null;
  } catch {
    return null;
  }
  return checked;
}

function signOne(rec, self, sign, stamp) {
  try {
    const wrote = localWrite(emptySyncDoc(), {
      namespaces: NAMESPACES, self, now: () => stamp, sign,
    }, CHAT_LOG_NS, rec.id, { value: { at: rec.at, line: rec.signed } });
    const ver = wrote.doc.ns[CHAT_LOG_NS][rec.id].vs[0];
    if (!ver || recordBytes(CHAT_LOG_NS, rec.id, [ver]) > RECORD_MAX_BYTES) return null;
    return ver;
  } catch {
    return null;
  }
}

function newest(records) {
  const out = [];
  let bytes = 0;
  for (let i = records.length - 1; i >= 0 && out.length < CHAT_LOG_PROJECT_MAX; i--) {
    const n = Buffer.byteLength(records[i].signed, 'utf8');
    if (bytes + n > CHAT_LOG_PROJECT_BYTES) break;
    bytes += n;
    out.push(records[i]);
  }
  return out.reverse();
}

function remembered(memo, rec, self) {
  const held = memo && memo.vers.get(rec.id);
  return held && held.signed === rec.signed && held.at === rec.at && held.self === self ? held.ver : null;
}

function project(doc, opts, memo) {
  const where = dirs(opts);
  const kept = readRetention(where);
  if (!kept.ok) return doc;
  if (!chatSyncActive({ switchOn: true, opt_out: kept.opt_out })) {
    wipeChatState(where.stateDir);
    return doc;
  }
  if (typeof opts.sign !== 'function' || typeof opts.self !== 'string') return doc;
  const got = readChatRecords({
    ...where,
    chainFor: (author) => chainLinesFor(opts, author),
    parties: (conv) => partiesFor(opts, conv),
    ...(memo ? { memo: memo.files } : {}),
  });
  if (!got.ok) return doc;
  const cache = loadCache(where.stateDir, opts.self);
  if (cache.refused) return doc;
  const stamp = clockOf(opts);
  const items = {};
  const recs = Object.create(null);
  const vers = new Map();
  for (const rec of newest(got.records)) {
    let ver = remembered(memo, rec, opts.self);
    if (!ver) {
      const held = cache.items && cache.items[rec.id];
      ver = held ? reusable(held, rec, opts.self, opts.accept) : null;
    }
    if (!ver) ver = signOne(rec, opts.self, opts.sign, stamp);
    if (!ver) continue;
    items[rec.id] = ver;
    recs[rec.id] = { vs: [ver] };
    vers.set(rec.id, { signed: rec.signed, at: rec.at, self: opts.self, ver });
  }
  if (memo) memo.vers = vers;
  saveCache(where.stateDir, opts.self, items, false);
  return copyWith(doc, recs);
}

function projectChat(doc, opts, memo) {
  if (!doc || !doc.ns) return doc;
  try { return project(doc, opts, memo); } catch { return doc; }
}

function applyOne(rec, raw, opts, now) {
  if (!rec || typeof rec.key !== 'string' || !Array.isArray(rec.vs) || rec.vs.length !== 1) {
    return { kind: 'refused', rule: 'shape' };
  }
  const ver = checkVersion(rec.vs[0], { maxValueBytes: CHAT_LOG_VALUE_MAX });
  if (!ver || !ulidOk(rec.key)) return { kind: 'refused', rule: 'shape' };
  if (ver.del) return { kind: 'ignored', rule: 'tombstone' };
  const where = dirs(opts);
  const kept = readRetention(where);
  if (!kept.ok) return { kind: 'refused', rule: kept.rule };
  if (!chatSyncActive({ switchOn: true, opt_out: kept.opt_out })) {
    wipeChatState(where.stateDir);
    return { kind: 'ignored', rule: 'opt-out' };
  }
  const val = ver.val;
  const valKeys = val && typeof val === 'object' ? Object.keys(val) : [];
  if (valKeys.length !== 2 || !Object.hasOwn(val, 'at') || !Object.hasOwn(val, 'line')) {
    return { kind: 'refused', rule: 'shape' };
  }
  if (typeof val.line !== 'string' || !Number.isSafeInteger(val.at) || val.at < 0) {
    return { kind: 'refused', rule: 'shape' };
  }
  const opened = openSignedLine(val.line);
  if (!opened.ok) return { kind: 'refused', rule: opened.rule };
  if (opened.message.id !== rec.key) return { kind: 'refused', rule: 'shape' };
  if (typeof opts.accept !== 'function') return { kind: 'refused', rule: 'sig' };
  let accepted = false;
  try { accepted = opts.accept(CHAT_LOG_NS, rec.key, ver, raw) === true; } catch { accepted = false; }
  if (!accepted) return { kind: 'refused', rule: 'sig' };
  const chainLines = chainLinesFor(opts, opened.message.author);
  const githubIds = partiesFor(opts, opened.message.conv);
  const suspendedKeys = suspendedFor(opts);
  const verified = verifyChatMessage(val.line, { chainLines, githubIds, suspendedKeys, now });
  if (!verified.ok) return { kind: 'refused', rule: verified.rule };
  const stored = appendChat(val.line, { ...where, at: val.at, now, chainLines, githubIds, suspendedKeys });
  if (!stored.ok) return { kind: 'refused', rule: stored.rule };
  if (stored.stored) return { kind: 'stored' };
  if (stored.reason === 'duplicate') return { kind: 'duplicate' };
  return { kind: 'refused', rule: stored.reason || 'shape' };
}

function applyChat(recs, raw, opts) {
  const out = { stored: 0, duplicate: 0, refused: 0, ignored: 0, rules: [] };
  const now = clockOf(opts);
  for (const rec of recs) {
    const one = applyOne(rec, raw, opts, now);
    if (one.kind === 'stored') out.stored += 1;
    else if (one.kind === 'duplicate') out.duplicate += 1;
    else if (one.kind === 'ignored') out.ignored += 1;
    else out.refused += 1;
    if (one.rule) out.rules.push(one.rule);
  }
  return out;
}

function rawDoc(read) {
  try {
    const doc = read();
    if (doc && doc.ns) return doc;
  } catch { /* empty */ }
  return emptySyncDoc();
}

function mergeChat(merge, read, from, page, opts, mo) {
  const bad = !page || typeof page !== 'object' || !Array.isArray(page.recs) || page.recs.length > MAX_PAGE_RECORDS;
  if (bad) return merge(from, page, mo);
  const rest = [];
  const chat = [];
  for (const rec of page.recs) {
    if (rec && rec.ns === CHAT_LOG_NS) chat.push(rec);
    else rest.push(rec);
  }
  const out = merge(from, { ...page, recs: rest }, mo);
  const chatResult = applyChat(chat, rawDoc(read), opts);
  return {
    ...out,
    refused: out.refused + chatResult.refused,
    chat: chatResult,
  };
}

export function attachChatLog(store, opts = {}) {
  const sw = opts.switchOn;
  if (sw !== true && typeof sw !== 'function') return store;
  const on = () => { if (sw === true) return true; try { return sw() === true; } catch { return false; } };
  const read = store.read;
  const merge = store.merge;
  const memo = { files: new Map(), vers: new Map() };
  return {
    ...store,
    read: () => (on() ? projectChat(read(), opts, memo) : read()),
    merge: (from, page, mo) => (on() ? mergeChat(merge, read, from, page, opts, mo) : merge(from, page, mo)),
  };
}
