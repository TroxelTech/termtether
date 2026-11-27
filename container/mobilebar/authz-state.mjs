
export const AUTHZ_STATE_VERSION = 1;
export const AUTHZ_SIGNED_STATE_VERSION = 2;

export function serializeAuthz(dyn, handle) {
  return JSON.stringify({
    v: AUTHZ_STATE_VERSION,
    handle: String(handle),
    active: dyn.active !== false,
    superseded: dyn.superseded === true,
    revokeBefore: Number(dyn.revokeBefore) || 0,
    revokeSubs: [...(dyn.revokeSubs || [])].map((s) => String(s).toLowerCase()),
    lastOkAt: Number(dyn.lastOkAt) || 0,
  });
}

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

export function parseAuthzState(text, handle, now) {
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  if (d.v !== AUTHZ_STATE_VERSION) return null;
  if (typeof d.handle !== 'string' || d.handle !== String(handle)) return null;
  if (typeof d.active !== 'boolean' || typeof d.superseded !== 'boolean') return null;
  if (!isNum(d.revokeBefore) || d.revokeBefore < 0) return null;
  if (!Array.isArray(d.revokeSubs) || !d.revokeSubs.every((s) => typeof s === 'string')) return null;
  if (!isNum(d.lastOkAt) || d.lastOkAt <= 0) return null;
  return {
    ok: true,
    active: d.active,
    superseded: d.superseded,
    revokeBefore: d.revokeBefore,
    revokeSubs: new Set(d.revokeSubs.map((s) => s.toLowerCase())),
    // SAFETY: Clamped to now, so a clock stepped back cannot extend the staleness bound past this boot.
    lastOkAt: Math.min(d.lastOkAt, now),
  };
}

export function serializeSignedAuthz({ doc, sig }, handle) {
  return JSON.stringify({ v: AUTHZ_SIGNED_STATE_VERSION, handle: String(handle), doc: String(doc), sig: String(sig) });
}

export function parseSignedAuthzState(text, handle) {
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  if (d.v !== AUTHZ_SIGNED_STATE_VERSION) return null;
  if (typeof d.handle !== 'string' || d.handle !== String(handle)) return null;
  if (typeof d.doc !== 'string' || !d.doc || typeof d.sig !== 'string' || !d.sig) return null;
  return { doc: d.doc, sig: d.sig };
}

export function restoreAuthz(read, handle, now, fallback, signed = null) {
  const stale = (reason) => ({ dyn: { ...fallback, ok: false, lastOkAt: 0 }, outcome: 'stale', reason });
  if (signed) {
    // SAFETY: On a pinned tier a missing or unverifiable file is stale (deny all), so deleting or forging it cannot clear a held deny or reset the clock.
    if (read && read.missing) return stale('missing');
    if (!read || typeof read.text !== 'string') return stale('unreadable');
    const w = parseSignedAuthzState(read.text, handle);
    if (!w) return stale('not a signed document for this handle');
    const res = signed.verify(w.doc, w.sig);
    if (!res || !res.ok) return stale(`signature/binding check failed: ${(res && res.reason) || 'rejected'}`);
    return { dyn: res.dyn, outcome: 'restored', reason: '', signed: w };
  }
  if (read && read.missing) return { dyn: fallback, outcome: 'fresh', reason: '' };
  const dyn = read && typeof read.text === 'string' ? parseAuthzState(read.text, handle, now) : null;
  if (dyn) return { dyn, outcome: 'restored', reason: '' };
  // SAFETY: A corrupt file is stale, never fresh, so damaging it cannot reset the clock.
  return stale('unreadable or invalid');
}
