
export const CHAT_HLC_SKEW_MS = 5 * 60 * 1000;

function clockOk(h) {
  if (h === null || typeof h !== 'object' || Array.isArray(h)) return false;
  const proto = Object.getPrototypeOf(h);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Object.keys(h);
  if (keys.length !== 2 || !Object.hasOwn(h, 't') || !Object.hasOwn(h, 'c')) return false;
  return Number.isSafeInteger(h.t) && h.t >= 0 && Number.isSafeInteger(h.c) && h.c >= 0;
}

function nowOk(now) {
  return Number.isSafeInteger(now) && now >= 0;
}

export function compareHlc(a, b) {
  if (!clockOk(a) || !clockOk(b)) return null;
  if (a.t !== b.t) return a.t < b.t ? -1 : 1;
  if (a.c !== b.c) return a.c < b.c ? -1 : 1;
  return 0;
}

export function hlcSkewed(hlc, now) {
  if (!clockOk(hlc) || !nowOk(now)) return true;
  if (hlc.t <= now) return false;
  return hlc.t - now > CHAT_HLC_SKEW_MS;
}

function copy(h) {
  return { t: h.t, c: h.c };
}

export function hlcSend(state, now) {
  const base = state == null ? { t: 0, c: 0 } : state;
  if (!clockOk(base) || !nowOk(now)) return { ok: false, rule: 'hlc' };
  if (now > base.t) return { ok: true, hlc: { t: now, c: 0 } };
  if (base.c >= Number.MAX_SAFE_INTEGER) return { ok: false, rule: 'hlc' };
  return { ok: true, hlc: { t: base.t, c: base.c + 1 } };
}

export function hlcRecv(state, remote, now) {
  const base = state == null ? { t: 0, c: 0 } : state;
  if (!clockOk(base) || !clockOk(remote) || !nowOk(now)) return { ok: false, rule: 'hlc' };
  if (hlcSkewed(remote, now)) return { ok: false, rule: 'hlc-skew', hlc: copy(base) };
  const t = Math.max(now, base.t, remote.t);
  let c;
  if (t === base.t && t === remote.t) c = Math.max(base.c, remote.c) + 1;
  else if (t === base.t) c = base.c + 1;
  else if (t === remote.t) c = remote.c + 1;
  else c = 0;
  if (!Number.isSafeInteger(c)) return { ok: false, rule: 'hlc' };
  return { ok: true, hlc: { t, c } };
}
