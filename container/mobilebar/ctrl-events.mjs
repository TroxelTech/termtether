import { eventForGuest } from './owner-guard.mjs';

export const EVENTS_MIN_GAP_MS = 1000;
const PATH_MAX = 4096;
const SESSION_MAX = 200;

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
