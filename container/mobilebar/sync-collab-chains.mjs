
import { canon } from './sync-version.mjs';
import { CHAIN_ID_RE, CHAIN_VIAS } from './collab-people.mjs';

export const COLLAB_CHAINS_NS = 'collab.chains';

const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
const ID_RE = /^[1-9][0-9]{0,15}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const NAME_MAX = 64;
const BAD_NAME_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const NOTICE_CAP = 20;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const nameOk = (v) => typeof v === 'string' && v.length <= NAME_MAX && !BAD_NAME_RE.test(v);
const pinOk = (seq, hash) => Number.isSafeInteger(seq) && seq >= 1 && typeof hash === 'string' && HASH_RE.test(hash);

export const validChainKey = (key) => typeof key === 'string' && CHAIN_ID_RE.test(key);

export function chainValueOk(v) {
  if (!isObj(v)) return false;
  const keys = Object.keys(v).sort().join(',');
  if (v.state === 'added') {
    const pinned = has(v, 'seq') || has(v, 'hash');
    if (keys !== (pinned ? 'added,hash,name,seq,state,via' : 'added,name,state,via')) return false;
    if (pinned && !pinOk(v.seq, v.hash)) return false;
    return nameOk(v.name) && CHAIN_VIAS.includes(v.via) && typeof v.added === 'string' && ISO_RE.test(v.added);
  }
  if (v.state === 'blocked') {
    return keys === 'at,name,state' && nameOk(v.name) && typeof v.at === 'string' && ISO_RE.test(v.at);
  }
  if (v.state === 'pin') {
    return keys === 'gh,hash,seq,state' && typeof v.gh === 'string' && ID_RE.test(v.gh) && pinOk(v.seq, v.hash);
  }
  return false;
}

function rank(v) {
  if (!v.del && v.val && v.val.state === 'blocked') return 3;
  if (v.del) return 2;
  if (!v.val || (v.val.state !== 'added' && v.val.state !== 'pin')) return 0;
  return 1;
}

const seqOf = (v) => (v && !v.del && v.val && Number.isSafeInteger(v.val.seq) ? v.val.seq : 0);

function withoutAt(v) {
  const copy = { ...v };
  delete copy.at;
  return canon(copy);
}

export function resolveChains(siblings) {
  let best = siblings[0];
  for (const v of siblings.slice(1)) {
    const d = rank(v) - rank(best);
    if (d > 0) { best = v; continue; }
    if (d < 0) continue;
    const s = seqOf(v) - seqOf(best);
    if (s !== 0) { if (s > 0) best = v; continue; }
    if (v.by !== best.by) { if (v.by > best.by) best = v; continue; }
    const bareV = withoutAt(v);
    const bareBest = withoutAt(best);
    if (bareV > bareBest || (bareV === bareBest && canon(v) > canon(best))) best = v;
  }
  return best;
}

export const chainsRules = Object.freeze({
  maxKeys: 1000, maxValueBytes: 1024, keepTombstones: false,
  keyOk: validChainKey,
  valueOk: chainValueOk,
  resolve: resolveChains,
});

export function chainEntries(doc) {
  const map = new Map();
  for (const [chain, b] of Object.entries((doc && doc.blocked_chains) || {})) {
    map.set(chain, { state: 'blocked', name: b.name || '', at: b.at });
  }
  for (const [chain, c] of Object.entries((doc && doc.chains) || {})) {
    if (map.has(chain)) continue;
    map.set(chain, {
      state: 'added', name: c.name || '', via: c.via, added: c.added,
      ...(pinOk(c.seq, c.hash) ? { seq: c.seq, hash: c.hash } : {}),
    });
  }
  for (const [gh, p] of Object.entries((doc && doc.people) || {})) {
    if (!p || typeof p.chain !== 'string' || !CHAIN_ID_RE.test(p.chain) || !pinOk(p.seq, p.hash) || map.has(p.chain)) continue;
    map.set(p.chain, { state: 'pin', gh, seq: p.seq, hash: p.hash });
  }
  return map;
}

export const WRITE_TRIES = 3;
const RETRYABLE = new Set(['store-busy', 'store-lock-lost']);
export function chainsChangeWriter(syncStore, { onWrite = () => {}, onRefused = () => {}, tries = WRITE_TRIES } = {}) {
  const write = (fn) => {
    for (let i = 1; ; i++) {
      try { return fn(); } catch (e) {
        if (i >= tries || !RETRYABLE.has(e && e.code)) throw e;
      }
    }
  };
  return (before, after) => {
    const a = chainEntries(before);
    const b = chainEntries(after);
    const keys = [...new Set([...a.keys(), ...b.keys()])].filter(validChainKey);
    let wrote = 0;
    const refused = [];
    for (const key of keys) {
      const x = a.get(key);
      const y = b.get(key);
      if (x && y && canon(x) === canon(y)) continue;
      try {
        write(() => (y ? syncStore.set(COLLAB_CHAINS_NS, key, y) : syncStore.delete(COLLAB_CHAINS_NS, key)));
        wrote += 1;
      } catch {
        refused.push(key);
      }
    }
    if (wrote) { try { onWrite(); } catch { /* empty */ } }
    const out = { ok: refused.length === 0, wrote, refused };
    if (refused.length) { try { onRefused(out); } catch { /* empty */ } }
    return out;
  };
}

const dropKey = (map, key) => {
  if (!has(map, key)) return map;
  const next = { ...map };
  delete next[key];
  return next;
};

function withMaps(doc, chains, blockedChains) {
  const next = { ...doc };
  if (chains && Object.keys(chains).length) next.chains = chains; else delete next.chains;
  if (blockedChains && Object.keys(blockedChains).length) next.blocked_chains = blockedChains; else delete next.blocked_chains;
  return next;
}

const pinnedUnder = (doc, chain) => Object.entries(doc.people || {}).find(([, p]) => p && p.chain === chain);

const BOX_FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;

function withLift(doc, next, key, by) {
  const base = next || doc;
  const lifted = { ...(doc.lifted_chains || {}) };
  const had = has(lifted, key) ? canon(lifted[key]) : null;
  const block = doc.blocked_chains && doc.blocked_chains[key];
  if (has(base.blocked_chains, key)) delete lifted[key];
  else if (block && typeof by === 'string' && BOX_FP_RE.test(by)) lifted[key] = { name: block.name || '', at: block.at, by };
  else if (has(lifted, key) && lifted[key].by !== by) delete lifted[key];
  if ((has(lifted, key) ? canon(lifted[key]) : null) === had) return next;
  const out = { ...base };
  if (Object.keys(lifted).length) out.lifted_chains = lifted; else delete out.lifted_chains;
  return out;
}

export function projectChain(doc, change) {
  const key = String(change.key);
  const after = change.after;
  if (!after || !validChainKey(key)) return null;
  return withLift(doc, projectValue(doc, key, after), key, after.by);
}

function projectValue(doc, key, after) {
  if (after.del) {
    const people = { ...(doc.people || {}) };
    let unpinned = false;
    for (const [gh, p] of Object.entries(people)) {
      if (!p || p.chain !== key) continue;
      const next = { ...p };
      delete next.chain; delete next.seq; delete next.hash;
      people[gh] = next;
      unpinned = true;
    }
    if (!unpinned && !has(doc.chains, key) && !has(doc.blocked_chains, key)) return null;
    return withMaps({ ...doc, people }, dropKey(doc.chains, key), dropKey(doc.blocked_chains, key));
  }
  const val = after.val;
  if (!val || !chainValueOk(val)) return null;
  if (val.state === 'blocked') {
    const cur = doc.blocked_chains && doc.blocked_chains[key];
    const people = { ...doc.people };
    for (const [gh, p] of Object.entries(people)) if (p && p.chain === key) delete people[gh];
    const dropped = Object.keys(people).length !== Object.keys(doc.people || {}).length;
    if (cur && cur.name === val.name && cur.at === val.at && !has(doc.chains, key) && !dropped) return null;
    return withMaps({ ...doc, people }, dropKey(doc.chains, key), { ...(doc.blocked_chains || {}), [key]: { name: val.name, at: val.at } });
  }
  if (val.state === 'added') {
    if (pinnedUnder(doc, key)) return null;
    const cur = doc.chains && doc.chains[key];
    let pin = pinOk(val.seq, val.hash) ? { seq: val.seq, hash: val.hash } : null;
    if (cur && pinOk(cur.seq, cur.hash) && (!pin || cur.seq >= pin.seq)) pin = { seq: cur.seq, hash: cur.hash };
    const next = { name: val.name, via: val.via, ...(pin || {}), added: val.added };
    if (cur && canon(cur) === canon(next) && !has(doc.blocked_chains, key)) return null;
    return withMaps(doc, { ...(doc.chains || {}), [key]: next }, dropKey(doc.blocked_chains, key));
  }
  const rec = doc.people && doc.people[val.gh];
  if (!rec || has(doc.blocked_chains, key)) return null;
  if (rec.chain && rec.chain !== key) return null;
  if (rec.chain === key && Number.isSafeInteger(rec.seq) && rec.seq >= val.seq) return null;
  const people = { ...doc.people, [val.gh]: { ...rec, chain: key, seq: val.seq, hash: val.hash } };
  return withMaps({ ...doc, people }, dropKey(doc.chains, key), doc.blocked_chains);
}

function label(val, key) {
  return val && typeof val.name === 'string' && val.name ? `"${val.name}"` : `identity ${String(key).slice(0, 8)}…`;
}

export function describeChain(change) {
  if (!change || !change.after) return null;
  const after = change.after;
  const before = change.before && change.before.val;
  const box = typeof after.by === 'string' && after.by ? after.by : 'another of your boxes';
  if (after.del) {
    if (!before || before.state === 'pin') return null;
    return before.state === 'blocked'
      ? `Unblocked ${label(before, change.key)}, from box ${box}.`
      : `Removed ${label(before, change.key)} from your people, from box ${box}.`;
  }
  const val = after.val;
  if (!val) return null;
  if (val.state === 'blocked') return `Blocked ${label(val, change.key)}, from box ${box}.`;
  if (val.state === 'added' && (!before || before.state !== 'added')) return `Added ${label(val, change.key)} to your people, from box ${box}.`;
  return null;
}

function cappedNotices(notices) {
  if (notices.length <= NOTICE_CAP) return notices;
  const shown = NOTICE_CAP - 1;
  return [...notices.slice(0, shown), { tag: 'collab.chains:more', text: `${notices.length - shown} more changes to your people on your other boxes.` }];
}

function storeChains(syncStore) {
  const stored = syncStore.read();
  return (stored && stored.ns && stored.ns[COLLAB_CHAINS_NS]) || {};
}

export async function applyChainChanges(people, changes, { notify = () => {} } = {}) {
  const remote = (Array.isArray(changes) ? changes : []).filter((c) => c && c.local !== true && c.ns === COLLAB_CHAINS_NS);
  if (remote.length === 0) return { notices: [] };
  const notices = [];
  const wrote = people.update((doc) => {
    let next = doc;
    let changed = false;
    for (const change of remote) {
      const projected = projectChain(next, change);
      if (projected) { next = projected; changed = true; }
      const text = describeChain(change);
      if (text) notices.push({ tag: `collab.chains:${change.key}`, text });
    }
    return changed ? next : null;
  });
  if (!wrote.ok) {
    const err = new Error('people-store');
    err.code = wrote.reason;
    throw err;
  }
  const capped = cappedNotices(notices);
  for (const n of capped) notify(n);
  return { notices: capped };
}

export async function reconcileCollabChains(people, syncStore) {
  if (!people || !syncStore) throw new TypeError('collab.chains: reconcile needs people and store');
  const changes = [];
  for (const [key, entry] of Object.entries(storeChains(syncStore))) {
    if (!entry || !Array.isArray(entry.vs) || entry.vs.length === 0) continue;
    const best = resolveChains(entry.vs);
    if (best) changes.push({ key, after: best });
  }
  if (changes.length === 0) return { changed: false };
  const wrote = people.update((doc) => {
    let next = doc;
    let changed = false;
    for (const change of changes) {
      const projected = projectChain(next, change);
      if (projected) { next = projected; changed = true; }
    }
    return changed ? next : null;
  });
  if (!wrote.ok) {
    const err = new Error('people-store');
    err.code = wrote.reason;
    throw err;
  }
  return { changed: wrote.changed === true };
}

export async function seedCollabChains(syncStore, people) {
  const loaded = people.read();
  if (!loaded.ok) {
    const err = new Error('people-store');
    err.code = loaded.reason;
    throw err;
  }
  const have = storeChains(syncStore);
  const seeded = [];
  const refused = [];
  for (const [key, value] of chainEntries(loaded.doc)) {
    if (has(have, key)) continue;
    try {
      if (syncStore.set(COLLAB_CHAINS_NS, key, value)) seeded.push(key);
    } catch {
      refused.push(key);
    }
  }
  return { seeded, refused };
}
