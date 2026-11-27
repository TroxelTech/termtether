import { dirname, join } from 'node:path';
import { statSync } from 'node:fs';
import {
  readStoreFile, writeStoreFile, validatePeople, peersPath, readPeerFile, writePeerFile, withPeers, requestExpired, REQUEST_TTL_MS,
} from './collab-peers.mjs';

export const PEOPLE_FILE_NAME = 'collab-people.json';

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const ID_KEY_RE = /^[1-9][0-9]{0,15}$/;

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

export function validatePeopleDoc(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.v !== 1) return null;
  const people = validatePeople(parsed.people);
  const blocked = validateBlocked(parsed.blocked);
  if (!people || !blocked) return null;
  if (Object.keys(people).some((id) => Object.prototype.hasOwnProperty.call(blocked, id))) return null;
  if (parsed.migrated != null && (typeof parsed.migrated !== 'string' || !ISO_RE.test(parsed.migrated))) return null;
  return { v: 1, people, blocked, ...(parsed.migrated != null ? { migrated: parsed.migrated } : {}) };
}

export function readPeopleFile(file, opts = {}) {
  return readStoreFile(file, validatePeopleDoc, emptyPeople, opts);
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
  delete people[String(id)];
  return { ...doc, people };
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

export function handlesOf(peersDoc, id) {
  const peers = peersDoc && peersDoc.peers ? peersDoc.peers : {};
  return Object.keys(peers).sort().filter((h) => {
    const r = peers[h];
    return r && r.github && r.github.id === Number(id) && Array.isArray(r.keys) && r.keys.length > 0;
  });
}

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
