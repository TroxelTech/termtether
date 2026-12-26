
import { canon } from './sync-version.mjs';
import { blockId } from './collab-people.mjs';

export const COLLAB_PEOPLE_NS = 'collab.people';

const ID_RE = /^[1-9][0-9]{0,15}$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const MAX_LOGINS = 16;
const NOTICE_CAP = 20;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function validPeopleId(key) {
  if (typeof key !== 'string' || !ID_RE.test(key)) return false;
  const n = Number(key);
  return Number.isSafeInteger(n) && n > 0;
}

function loginList(raw, login) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_LOGINS) return null;
  const seen = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !LOGIN_RE.test(item) || seen.includes(item)) return null;
    seen.push(item);
  }
  if (!seen.includes(login)) return null;
  return seen;
}

function trimLogins(login, raw) {
  const seen = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string' || !LOGIN_RE.test(item) || seen.includes(item)) continue;
      seen.push(item);
    }
  }
  if (typeof login === 'string' && LOGIN_RE.test(login) && !seen.includes(login)) seen.push(login);
  let kept = seen.slice(-MAX_LOGINS);
  if (typeof login === 'string' && LOGIN_RE.test(login) && !kept.includes(login)) {
    kept = kept.slice(-(MAX_LOGINS - 1));
    kept.push(login);
  }
  return kept;
}

function cappedNotices(notices) {
  if (notices.length <= NOTICE_CAP) return notices;
  const shown = NOTICE_CAP - 1;
  const extra = notices.length - shown;
  return [
    ...notices.slice(0, shown),
    { tag: 'collab.people:more', text: `${extra} more changes to GitHub accounts on your other boxes.` },
  ];
}

export function peopleValueOk(v) {
  if (!isObj(v) || typeof v.login !== 'string' || !LOGIN_RE.test(v.login)) return false;
  const keys = Object.keys(v).sort();
  if (v.state === 'trusted') {
    if (keys.join(',') !== 'added,login,logins_seen,state') return false;
    if (typeof v.added !== 'string' || !ISO_RE.test(v.added)) return false;
    return loginList(v.logins_seen, v.login) !== null;
  }
  if (v.state === 'blocked') {
    if (keys.join(',') !== 'at,login,state') return false;
    return typeof v.at === 'string' && ISO_RE.test(v.at);
  }
  return false;
}

function rank(v) {
  if (!v.del && v.val && v.val.state === 'blocked') return 3;
  if (v.del) return 2;
  if (!v.val || v.val.state !== 'trusted') return 0;
  return 1;
}

function withoutAt(v) {
  const copy = { ...v };
  delete copy.at;
  return canon(copy);
}

export function resolvePeople(siblings) {
  let best = siblings[0];
  for (const v of siblings.slice(1)) {
    const d = rank(v) - rank(best);
    if (d > 0) { best = v; continue; }
    if (d < 0) continue;
    if (v.by !== best.by) { if (v.by > best.by) best = v; continue; }
    const bareV = withoutAt(v);
    const bareBest = withoutAt(best);
    if (bareV > bareBest || (bareV === bareBest && canon(v) > canon(best))) best = v;
  }
  return best;
}

function loginOf(change) {
  const after = change && change.after && change.after.val;
  const before = change && change.before && change.before.val;
  if (after && typeof after.login === 'string') return after.login;
  if (before && typeof before.login === 'string') return before.login;
  return change && change.key ? String(change.key) : 'unknown';
}

function boxOf(change) {
  const by = change && change.after && change.after.by;
  return typeof by === 'string' && by ? by : 'another of your boxes';
}

export function describePeople(change) {
  if (!change || !change.after) return null;
  const login = loginOf(change);
  const box = boxOf(change);
  const after = change.after;
  if (after.conflict && after.del) {
    return `Trusted on one box and untrusted on another at the same time: kept untrusted. GitHub user ${login}.`;
  }
  if (after.conflict && after.val && after.val.state === 'blocked') {
    return `A trust and a block arrived together: kept blocked. GitHub user ${login}.`;
  }
  if (after.del) return `Untrusted GitHub user ${login}, from box ${box}.`;
  if (after.val && after.val.state === 'blocked') return `Blocked GitHub user ${login}, from box ${box}.`;
  if (after.val && after.val.state === 'trusted') return `Trusted GitHub user ${login}, from box ${box}.`;
  return null;
}

export function noticeTag(change) {
  const after = change && change.after;
  const state = after && after.del ? 'untrusted' : (after && after.val && after.val.state) || 'unknown';
  return `collab.people:${change.key}:${state}`;
}

function readMap(people) {
  const loaded = people.read();
  if (!loaded.ok) {
    const err = new Error('people-store');
    err.code = loaded.reason;
    throw err;
  }
  return peopleEntries(loaded.doc);
}

export function peopleEntries(doc) {
  const map = new Map();
  for (const [id, rec] of Object.entries((doc && doc.blocked) || {})) {
    map.set(id, { state: 'blocked', login: rec.login, at: rec.at });
  }
  for (const [id, rec] of Object.entries((doc && doc.people) || {})) {
    map.set(id, {
      state: 'trusted', login: rec.login, added: rec.added,
      logins_seen: trimLogins(rec.login, rec.logins_seen),
    });
  }
  return map;
}

export const WRITE_TRIES = 3;
const RETRYABLE = new Set(['store-busy', 'store-lock-lost']);
export function peopleChangeWriter(syncStore, mod, { onWrite = () => {}, onRefused = () => {}, tries = WRITE_TRIES } = {}) {
  const write = (fn) => {
    for (let i = 1; ; i++) {
      try { return fn(); } catch (e) {
        if (i >= tries || !RETRYABLE.has(e && e.code)) throw e;
      }
    }
  };
  return (before, after) => {
    const a = peopleEntries(before);
    const b = peopleEntries(after);
    const ids = [...new Set([...a.keys(), ...b.keys()])].filter(validPeopleId);
    let wrote = 0;
    const refused = [];
    for (const id of ids) {
      const x = a.get(id);
      const y = b.get(id);
      if (x && y && canon(x) === canon(y)) continue;
      try {
        write(() => (y ? syncStore.set(mod.ns, id, y) : syncStore.delete(mod.ns, id)));
        wrote += 1;
      } catch (e) {
        refused.push(id);
      }
    }
    if (wrote) { try { onWrite(); } catch { /* empty */ } }
    const out = { ok: refused.length === 0, wrote, refused };
    if (refused.length) { try { onRefused(out); } catch { /* empty */ } }
    return out;
  };
}

function projectOne(doc, change) {
  const id = String(change.key);
  const after = change.after;
  if (!after) return null;
  const people = { ...doc.people };
  const blocked = { ...doc.blocked };
  if (after.del) {
    if (!people[id] && !blocked[id]) return null;
    delete people[id];
    delete blocked[id];
    return { ...doc, people, blocked };
  }
  const val = after.val;
  if (!val || !peopleValueOk(val)) return null;
  if (val.state === 'trusted') {
    delete blocked[id];
    const prev = people[id];
    const next = { login: val.login, logins_seen: val.logins_seen.slice(), added: val.added };
    if (prev && typeof prev.chain === 'string' && Number.isSafeInteger(prev.seq) && prev.seq >= 1 && typeof prev.hash === 'string') {
      next.chain = prev.chain;
      next.seq = prev.seq;
      next.hash = prev.hash;
    }
    people[id] = next;
    return { ...doc, people, blocked };
  }
  delete people[id];
  blocked[id] = { login: val.login, at: val.at };
  return { ...doc, people, blocked };
}

export async function applyPeopleChanges(people, changes, { endSessions = () => {}, notify = () => {} } = {}) {
  const list = Array.isArray(changes) ? changes : [];
  const remote = list.filter((c) => c && c.local !== true && c.ns === COLLAB_PEOPLE_NS);
  if (remote.length === 0) return { ended: [], notices: [] };
  const ended = [];
  const notices = [];
  const wrote = people.update((doc) => {
    let next = doc;
    let changed = false;
    for (const change of remote) {
      const id = String(change.key);
      const wasTrusted = !!(next.people && next.people[id]);
      const projected = projectOne(next, change);
      if (projected) { next = projected; changed = true; }
      if (wasTrusted && !(next.people && next.people[id]) && !ended.includes(id)) ended.push(id);
      const text = describePeople(change);
      if (text) notices.push({ tag: noticeTag(change), text });
    }
    return changed ? next : null;
  });
  if (!wrote.ok) {
    const err = new Error('people-store');
    err.code = wrote.reason;
    throw err;
  }
  const capped = cappedNotices(notices);
  for (const id of ended) endSessions(id);
  for (const notice of capped) notify(notice);
  return { ended, notices: capped };
}

function storePeople(syncStore) {
  const stored = syncStore.read();
  return (stored && stored.ns && stored.ns[COLLAB_PEOPLE_NS]) || {};
}

export async function reconcileCollabPeople(people, syncStore, mod, { endSessions = () => {}, notify = () => {} } = {}) {
  if (!people || !syncStore || !mod) throw new TypeError('collab.people: reconcile needs people, store and module');
  const actions = [];
  for (const [id, entry] of Object.entries(storePeople(syncStore))) {
    if (!entry || !Array.isArray(entry.vs) || entry.vs.length === 0) continue;
    const best = resolvePeople(entry.vs);
    if (!best) continue;
    if (best.del) {
      actions.push({ id, kind: 'drop-trust', by: best.by, conflict: entry.vs.length > 1 });
      continue;
    }
    if (best.val && best.val.state === 'blocked' && peopleValueOk(best.val)) {
      actions.push({
        id, kind: 'block', login: best.val.login, at: best.val.at, by: best.by,
        conflict: entry.vs.length > 1,
      });
    }
  }
  if (actions.length === 0) return { ended: [], notices: [] };
  const ended = [];
  const notices = [];
  const wrote = people.update((doc) => {
    let next = doc;
    let changed = false;
    for (const act of actions) {
      const wasTrusted = !!(next.people && next.people[act.id]);
      const login = wasTrusted ? next.people[act.id].login : act.login;
      if (act.kind === 'drop-trust') {
        if (!wasTrusted) continue;
        const peopleMap = { ...next.people };
        delete peopleMap[act.id];
        next = { ...next, people: peopleMap };
        changed = true;
        ended.push(act.id);
        const text = describePeople({
          key: act.id,
          before: { del: false, val: { login } },
          after: { del: true, by: act.by, conflict: act.conflict },
        });
        if (text) notices.push({ tag: noticeTag({ key: act.id, after: { del: true } }), text });
      } else if (act.kind === 'block') {
        if (next.blocked && next.blocked[act.id] && !wasTrusted) continue;
        const peopleMap = { ...next.people };
        delete peopleMap[act.id];
        next = {
          ...next,
          people: peopleMap,
          blocked: { ...next.blocked, [act.id]: { login: act.login, at: act.at } },
        };
        changed = true;
        if (wasTrusted) ended.push(act.id);
        const text = describePeople({
          key: act.id,
          before: wasTrusted ? { del: false, val: { login } } : null,
          after: { del: false, val: { state: 'blocked', login: act.login, at: act.at }, by: act.by, conflict: act.conflict },
        });
        if (text) notices.push({ tag: noticeTag({ key: act.id, after: { del: false, val: { state: 'blocked' } } }), text });
      }
    }
    return changed ? next : null;
  });
  if (!wrote.ok) {
    const err = new Error('people-store');
    err.code = wrote.reason;
    throw err;
  }
  const capped = cappedNotices(notices);
  if (wrote.changed) {
    for (const id of ended) endSessions(id);
    for (const notice of capped) notify(notice);
  }
  return { ended: wrote.changed ? ended : [], notices: wrote.changed ? capped : [] };
}

export async function seedCollabPeople(syncStore, mod) {
  const map = await mod.readLocal();
  const have = storePeople(syncStore);
  const blocked = [];
  const trusted = [];
  for (const entry of map) {
    if (entry[1] && entry[1].state === 'blocked') blocked.push(entry);
    else trusted.push(entry);
  }
  const seeded = [];
  const refused = [];
  for (const [id, value] of blocked.concat(trusted)) {
    if (Object.prototype.hasOwnProperty.call(have, id)) continue;
    try {
      if (syncStore.set(mod.ns, id, value)) seeded.push(id);
    } catch {
      refused.push(id);
    }
  }
  return { seeded, refused };
}

export function blockCollabPerson(syncStore, mod, people, { id, login, now, endSessions = () => {} } = {}) {
  const key = String(id);
  let wasTrusted = false;
  const wrote = people.update((doc) => {
    wasTrusted = !!(doc.people && doc.people[key]);
    return blockId(doc, { id, login, now });
  });
  if (!wrote.ok) return { ok: false, synced: false, refused: null, reason: wrote.reason };
  const rec = wrote.doc.blocked[key];
  let synced = false;
  let refused = null;
  try {
    synced = !!syncStore.set(mod.ns, key, { state: 'blocked', login: rec.login, at: rec.at });
  } catch (e) {
    refused = e && e.code ? String(e.code) : 'refused';
  }
  if (wasTrusted) endSessions(key);
  return { ok: true, synced, refused };
}

export const peopleRules = Object.freeze({
  maxKeys: 1000, maxValueBytes: 1024, keepTombstones: false,
  keyOk: validPeopleId,
  valueOk: peopleValueOk,
  resolve: resolvePeople,
});

export function createCollabPeopleModule({ people, endSessions = () => {}, notify = () => {} } = {}) {
  if (!people || typeof people.read !== 'function' || typeof people.update !== 'function') {
    throw new TypeError('collab.people: people store required');
  }
  return Object.freeze({
    ns: COLLAB_PEOPLE_NS,
    readLocal: async () => readMap(people),
    applyRemote: (changes) => applyPeopleChanges(people, changes, { endSessions, notify }),
  });
}
