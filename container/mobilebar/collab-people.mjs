import { dirname, join } from 'node:path';
import { statSync } from 'node:fs';
import {
  readStoreFile, writeStoreFile, validatePeople, peersPath, readPeerFile, writePeerFile, withPeers, requestExpired, REQUEST_TTL_MS,
} from './collab-peers.mjs';

export const PEOPLE_FILE_NAME = 'collab-people.json';

export const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const ID_KEY_RE = /^[1-9][0-9]{0,15}$/;
export const CHAIN_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
export const CHAIN_VIAS = Object.freeze(['link', 'code', 'invite', 'words']);
const NAME_MAX = 64;

export function peoplePath(peersFile) {
  return join(dirname(peersFile || peersPath()), PEOPLE_FILE_NAME);
}

export function emptyPeople() {
  return { v: 1, people: {}, blocked: {} };
}

function validateBlocked(raw) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [id, b] of Object.entries(raw)) {
    if (!ID_KEY_RE.test(id) || !Number.isSafeInteger(Number(id))) return null;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
    if (typeof b.login !== 'string' || !LOGIN_RE.test(b.login)) return null;
    if (typeof b.at !== 'string' || !ISO_RE.test(b.at)) return null;
    out[id] = { login: b.login, at: b.at };
  }
  return out;
}

function cleanName(v) {
  if (v == null || v === '') return '';
  if (typeof v !== 'string' || v.length > NAME_MAX || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v)) return null;
  return v;
}

function validateChains(raw) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [chain, c] of Object.entries(raw)) {
    if (!CHAIN_ID_RE.test(chain) || !c || typeof c !== 'object' || Array.isArray(c)) return null;
    const name = cleanName(c.name);
    if (name === null || !CHAIN_VIAS.includes(c.via)) return null;
    const pinned = c.seq != null || c.hash != null;
    if (pinned && (!Number.isSafeInteger(c.seq) || c.seq < 1 || typeof c.hash !== 'string' || !HASH_RE.test(c.hash))) return null;
    if (typeof c.added !== 'string' || !ISO_RE.test(c.added)) return null;
    out[chain] = { name, via: c.via, ...(pinned ? { seq: c.seq, hash: c.hash } : {}), added: c.added };
  }
  return out;
}

function validateBlockedChains(raw) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [chain, b] of Object.entries(raw)) {
    if (!CHAIN_ID_RE.test(chain) || !b || typeof b !== 'object' || Array.isArray(b)) return null;
    const name = cleanName(b.name);
    if (name === null || typeof b.at !== 'string' || !ISO_RE.test(b.at)) return null;
    out[chain] = { name, at: b.at };
  }
  return out;
}

const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const BOX_FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;

function validateLiftedChains(raw) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const [chain, b] of Object.entries(raw)) {
    if (!CHAIN_ID_RE.test(chain) || !b || typeof b !== 'object' || Array.isArray(b)) return null;
    const name = cleanName(b.name);
    if (name === null || typeof b.at !== 'string' || !ISO_RE.test(b.at)) return null;
    if (typeof b.by !== 'string' || !BOX_FP_RE.test(b.by)) return null;
    out[chain] = { name, at: b.at, by: b.by };
  }
  return out;
}

export function validatePeopleDoc(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.v !== 1) return null;
  const people = validatePeople(parsed.people);
  const blocked = validateBlocked(parsed.blocked);
  if (!people || !blocked) return null;
  if (Object.keys(people).some((id) => Object.prototype.hasOwnProperty.call(blocked, id))) return null;
  if (parsed.migrated != null && (typeof parsed.migrated !== 'string' || !ISO_RE.test(parsed.migrated))) return null;
  const chains = validateChains(parsed.chains);
  const blockedChains = validateBlockedChains(parsed.blocked_chains);
  if (!chains || !blockedChains) return null;
  if (Object.keys(chains).some((c) => has(blockedChains, c))) return null;
  const pinned = new Set(Object.values(people).map((p) => p.chain).filter(Boolean));
  if (Object.keys(chains).some((c) => pinned.has(c))) return null;
  const lifted = validateLiftedChains(parsed.lifted_chains);
  if (!lifted) return null;
  for (const c of Object.keys(lifted)) if (has(blockedChains, c)) delete lifted[c];
  return {
    v: 1, people, blocked,
    ...(parsed.migrated != null ? { migrated: parsed.migrated } : {}),
    ...(Object.keys(chains).length ? { chains } : {}),
    ...(Object.keys(blockedChains).length ? { blocked_chains: blockedChains } : {}),
    ...(Object.keys(lifted).length ? { lifted_chains: lifted } : {}),
  };
}

export function readPeopleFile(file, opts = {}) {
  return readStoreFile(file, validatePeopleDoc, emptyPeople, opts);
}

export function liftedChainsIn(file) {
  try {
    const r = readPeopleFile(file);
    return (r && r.ok && r.doc.lifted_chains) || {};
  } catch { return {}; }
}

export function writePeopleFile(file, doc, opts = {}) {
  return writeStoreFile(file, doc, validatePeopleDoc, opts);
}

let peopleChangeHook = null;
export function setPeopleChangeHook(fn) { peopleChangeHook = typeof fn === 'function' ? fn : null; }

export function createPeopleStore({ file, uid, onChange } = {}) {
  const f = file || peoplePath();
  const opts = uid === undefined ? {} : { uid };
  return {
    file: f,
    read: () => readPeopleFile(f, opts),
    update(fn) {
      const loaded = readPeopleFile(f, opts);
      if (!loaded.ok) return { ok: false, reason: loaded.reason, doc: null, changed: false };
      const next = fn(clone(loaded.doc));
      if (!next) return { ok: true, doc: loaded.doc, changed: false };
      const wrote = writePeopleFile(f, next, opts);
      if (!wrote.ok) return { ok: false, reason: wrote.reason, doc: null, changed: false };
      const doc = validatePeopleDoc(next);
      const hook = onChange === undefined ? peopleChangeHook : onChange;
      let synced;
      if (typeof hook === 'function') {
        try { synced = hook(loaded.doc, doc); } catch (e) { synced = { ok: false, reason: (e && e.code) || 'error' }; }
      }
      return { ok: true, doc, changed: true, ...(synced !== undefined ? { synced } : {}) };
    },
    version() {
      try { const st = statSync(f); return `${st.ino}:${st.size}:${st.mtimeMs}`; } catch (e) { return e && e.code === 'ENOENT' ? 'none' : 'error'; }
    },
  };
}

function clone(doc) {
  return JSON.parse(JSON.stringify(doc));
}

const stamp = (now) => {
  if (typeof now === 'string' && ISO_RE.test(now)) return now;
  const d = now instanceof Date ? now : new Date(typeof now === 'number' ? now : Date.now());
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};

export function findId(map, target) {
  if (!map || typeof target !== 'string' || !target) return null;
  if (ID_KEY_RE.test(target)) return Object.prototype.hasOwnProperty.call(map, target) ? target : null;
  const t = target.toLowerCase();
  const hits = Object.keys(map).filter((id) => {
    const r = map[id];
    const logins = [r.login, ...(Array.isArray(r.logins_seen) ? r.logins_seen : [])];
    return logins.some((l) => typeof l === 'string' && l.toLowerCase() === t);
  });
  return hits.length === 1 ? hits[0] : null;
}

export function trustPerson(doc, { id, login, now }) {
  const key = String(id);
  const prev = doc.people[key];
  const seen = prev ? prev.logins_seen.slice() : [];
  if (!seen.includes(login)) seen.push(login);
  const people = { ...doc.people, [key]: { login, logins_seen: seen, added: stamp(now) } };
  const blocked = { ...doc.blocked };
  delete blocked[key];
  return { ...doc, people, blocked };
}

export function untrustPerson(doc, id) {
  const people = { ...doc.people };
  const pinned = people[String(id)] && people[String(id)].chain;
  delete people[String(id)];
  return pinned ? withChains({ ...doc, people }, dropKey(doc.chains, pinned), doc.blocked_chains) : { ...doc, people };
}

export function blockId(doc, { id, login, now }) {
  const key = String(id);
  const people = { ...doc.people };
  delete people[key];
  return { ...doc, people, blocked: { ...doc.blocked, [key]: { login, at: stamp(now) } } };
}

export function unblockId(doc, id) {
  const blocked = { ...doc.blocked };
  delete blocked[String(id)];
  return { ...doc, blocked };
}


export const profileUrl = (login) => `https://github.com/${login}`;

export async function resolveLogin(gh, login) {
  let r;
  try { r = await gh.userByLogin(login); } catch { return { ok: false, reason: 'unreachable' }; }
  if (!r || r.kind !== 'ok') {
    if (r && r.kind === 'error' && r.status === 404) return { ok: false, reason: 'not-found' };
    if (r && r.kind === 'rate-limited') return { ok: false, reason: 'rate-limited' };
    return { ok: false, reason: 'unreachable' };
  }
  const b = r.body || {};
  if (!Number.isSafeInteger(b.id) || b.id <= 0 || typeof b.login !== 'string' || !LOGIN_RE.test(b.login)) return { ok: false, reason: 'malformed' };
  return { ok: true, id: b.id, login: b.login, name: typeof b.name === 'string' ? b.name : '', type: typeof b.type === 'string' ? b.type : '' };
}

export const RESOLVE_WHY = Object.freeze({
  'not-found': 'GitHub has no account with that login',
  'rate-limited': 'GitHub is rate-limiting this box; try again in a few minutes',
  unreachable: 'GitHub could not be reached',
  malformed: 'GitHub returned an answer this box cannot use',
});


export function liveRequests(peersDoc, nowMs) {
  const peers = peersDoc && peersDoc.peers ? peersDoc.peers : {};
  const out = [];
  for (const h of Object.keys(peers).sort()) {
    const p = peers[h] && peers[h].pending;
    if (!p || requestExpired(p.at, nowMs)) continue;
    out.push({ handle: h, github_id: p.github_id, login: p.login, at: p.at, expires_at: new Date(Date.parse(p.at) + REQUEST_TTL_MS).toISOString() });
  }
  return out;
}

export function refuseRequest({ peersFile, store, handle, now }) {
  const pins = readPeerFile(peersFile);
  if (!pins.ok) return { ok: false, why: 'pin-store', reason: pins.reason };
  const rec = pins.doc.peers[handle];
  if (!rec || !rec.pending) return { ok: false, why: 'no-request' };
  const p = rec.pending;
  const r = store.update((doc) => blockId(doc, { id: p.github_id, login: p.login, now }));
  if (!r.ok) return { ok: false, why: 'people-store', reason: r.reason };
  const peers = { ...pins.doc.peers };
  delete peers[handle];
  const pinWrite = writePeerFile(peersFile, withPeers(pins.doc, peers));
  return { ok: true, github_id: p.github_id, login: p.login, pinWrite, ...(r.synced !== undefined ? { synced: r.synced } : {}) };
}


function dropKey(map, key) {
  const out = { ...(map || {}) };
  delete out[key];
  return out;
}

function withChains(doc, chains, blockedChains) {
  const out = { ...doc };
  delete out.chains;
  delete out.blocked_chains;
  if (chains && Object.keys(chains).length) out.chains = chains;
  if (blockedChains && Object.keys(blockedChains).length) out.blocked_chains = blockedChains;
  return out;
}

export function chainStanding(doc, chain, eldestGithubId = null) {
  if (!doc || typeof chain !== 'string') return null;
  if (has(doc.blocked_chains, chain)) return 'blocked';
  if (eldestGithubId != null && has(doc.blocked, String(eldestGithubId))) return 'blocked';
  if (has(doc.chains, chain)) return 'chain';
  if (Object.values(doc.people || {}).some((p) => p && p.chain === chain)) return 'pinned';
  return null;
}

export function addChainPerson(doc, { chain, eldestGithubId = null, name = '', via, seq, hash, now }) {
  const standing = chainStanding(doc, chain, eldestGithubId);
  if (standing === 'blocked') return { why: 'blocked' };
  if (standing) return { why: 'already' };
  const pin = seq != null || hash != null ? { seq, hash } : {};
  const chains = { ...(doc.chains || {}), [chain]: { name, via, ...pin, added: stamp(now) } };
  return { doc: withChains(doc, chains, doc.blocked_chains) };
}

export function advanceChainPin(doc, { chain, seq, hash }) {
  const rec = doc.chains && doc.chains[chain];
  if (!rec || !Number.isSafeInteger(seq) || seq < 1 || typeof hash !== 'string' || !HASH_RE.test(hash)) return null;
  if (seq < rec.seq || (seq === rec.seq && hash === rec.hash)) return null;
  if (seq === rec.seq) return null;
  return withChains(doc, { ...doc.chains, [chain]: { ...rec, seq, hash } }, doc.blocked_chains);
}

export function removeChainPerson(doc, chain) {
  const people = { ...doc.people };
  for (const [id, p] of Object.entries(people)) if (p && p.chain === chain) delete people[id];
  return withChains({ ...doc, people }, dropKey(doc.chains, chain), doc.blocked_chains);
}

function withoutLifted(doc, chain) {
  if (!has(doc.lifted_chains, chain)) return doc;
  const lifted = dropKey(doc.lifted_chains, chain);
  const out = { ...doc };
  if (Object.keys(lifted).length) out.lifted_chains = lifted; else delete out.lifted_chains;
  return out;
}

export function blockChain(doc, { chain, name = '', now, at = null }) {
  const removed = withoutLifted(removeChainPerson(doc, chain), chain);
  return withChains(removed, removed.chains, { ...(doc.blocked_chains || {}), [chain]: { name, at: at || stamp(now) } });
}

export function unblockChain(doc, chain) {
  return withChains(withoutLifted(doc, chain), doc.chains, dropKey(doc.blocked_chains, chain));
}

export function forgetLiftedChain(doc, chain) {
  return has(doc && doc.lifted_chains, chain) ? withoutLifted(doc, chain) : null;
}
