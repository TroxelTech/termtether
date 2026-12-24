import { eventForGuest } from './owner-guard.mjs';

export const EVENTS_MIN_GAP_MS = 1000;
const PATH_MAX = 4096;
const SESSION_MAX = 200;
const CHAT_ID_RE = /^[0-9A-Za-z]{1,64}$/;
const CHAT_NUDGES = new Set(['presence', 'delivered', 'switch']);

export const PART_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const PART_RESERVED = Object.freeze(['event', 'openfiles', 'chat', 'part-event']);
const PART_FIELD_RE = /^[a-z][A-Za-z0-9_]{0,31}$/;
const PART_FIELDS_MAX = 24;
const PART_TEXT_MAX = 128;

export function partEventName(what) {
  return typeof what === 'string' && PART_NAME_RE.test(what) && !PART_RESERVED.includes(what) ? what : '';
}

export function partEventFields(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const out = {};
  const keys = Object.keys(obj).filter((k) => k !== 'type' && k !== 'what');
  if (keys.length > PART_FIELDS_MAX) return null;
  for (const k of keys) {
    const v = obj[k];
    if (!PART_FIELD_RE.test(k)) return null;
    const ok = v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
      || (typeof v === 'string' && v.length <= PART_TEXT_MAX);
    if (!ok) return null;
    out[k] = v;
  }
  return out;
}

export function parseEventsSub(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  const keys = Object.keys(m);
  return keys.length === 2 && m.type === 'sub' && m.topic === 'events';
}

export function ctrlEventFrame(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.type === 'openfiles') {
    const path = typeof obj.path === 'string' ? obj.path : '';
    if (!path.startsWith('/') || path.length > PATH_MAX || path.includes('\0')) return null;
    const session = typeof obj.session === 'string' && obj.session.length <= SESSION_MAX ? obj.session : '';
    return { type: 'box-event', what: 'openfiles', path, session };
  }
  if (obj.type === 'event') return { type: 'box-event', what: 'event' };
  if (obj.type === 'chat') {
    if (obj.what === 'message') {
      const from = obj.from;
      if (!Number.isSafeInteger(from) || from <= 0 || typeof obj.id !== 'string' || !CHAT_ID_RE.test(obj.id)) return null;
      return { type: 'box-event', what: 'chat', kind: 'message', from, id: obj.id };
    }
    return CHAT_NUDGES.has(obj.what) ? { type: 'box-event', what: 'chat', kind: obj.what } : null;
  }
  if (obj.type === 'part-event') {
    const what = partEventName(obj.what);
    const fields = what ? partEventFields(obj) : null;
    return fields ? { ...fields, type: 'box-event', what } : null;
  }
  return null;
}

export function createCtrlEvents(o = {}) {
  const minGap = o.minGapMs || EVENTS_MIN_GAP_MS;
  const now = o.now || (() => Date.now());
  const setTimer = o.setTimer || ((f, ms) => { const t = setTimeout(f, ms); if (t && t.unref) t.unref(); return t; });
  const clearTimer = o.clearTimer || ((t) => clearTimeout(t));
  let isOwner = o.isOwner || null;
  const guestView = o.guestView || eventForGuest;

  const subs = new Map();
  let lastNudge = -Infinity, nudgeT = null, pendOwnerOnly = true;

  function ownerOf(sub) {
    let subject = '';
    try { subject = String(sub.subject() || ''); } catch (e) { subject = ''; }
    if (!subject || typeof isOwner !== 'function') return false;
    try { return isOwner(subject) === true; } catch (e) { return false; }
  }

  function fan(frame, ownerOnly) {
    for (const [send, sub] of [...subs]) {
      if (ownerOnly && !ownerOf(sub)) continue;
      try { send(frame); } catch (e) {}
    }
  }

  function nudgeNow(ownerOnly) {
    lastNudge = now();
    fan({ type: 'box-event', what: 'event' }, ownerOnly);
  }

  function publish(obj) {
    if (!subs.size) return;
    const f = ctrlEventFrame(obj);
    if (!f) return;
    const ownerOnly = guestView(obj) === null;
    if (f.what === 'openfiles') { fan(f, ownerOnly); return; }
    if (f.what === 'chat') { fan(f, true); return; }
    if (obj.type === 'part-event') { fan(f, true); return; }
    if (nudgeT) { pendOwnerOnly = pendOwnerOnly && ownerOnly; return; }
    const wait = lastNudge + minGap - now();
    if (wait <= 0) { nudgeNow(ownerOnly); return; }
    pendOwnerOnly = ownerOnly;
    nudgeT = setTimer(() => { nudgeT = null; if (subs.size) nudgeNow(pendOwnerOnly); }, wait);
  }

  function subscribe(send, subject) {
    if (typeof send !== 'function') return () => {};
    const get = typeof subject === 'function' ? subject : () => subject;
    subs.set(send, { subject: get });
    let gone = false;
    return () => {
      if (gone) return; gone = true;
      subs.delete(send);
      if (!subs.size && nudgeT) { clearTimer(nudgeT); nudgeT = null; }
    };
  }

  return {
    subscribe,
    publish,
    owner(f) { isOwner = typeof f === 'function' ? f : null; },
    isSub: parseEventsSub,
    size: () => subs.size,
  };
}

export const boxEvents = createCtrlEvents();
