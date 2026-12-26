import { randomBytes } from 'node:crypto';
import { OWNER_TAG_RE } from './client-owner.mjs';

export const SHARE_ID_RE = /^[A-Za-z0-9_-]{16}$/;
export const MAX_SHARES = 16;
export const SHARE_CODE_TTL_MS = 3 * 60 * 60 * 1000;
export const SHARE_TOKEN_TTL_MS = 100 * 365 * 24 * 60 * 60 * 1000;
export const USED_WRITE_MS = 10 * 60 * 1000;

export const mintShareId = (random = randomBytes) => Buffer.from(random(12)).toString('base64url');

const maker = (by) => (typeof by === 'string' && OWNER_TAG_RE.test(by) ? { by } : {});
const time = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);

export function parseShares(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (!s || !SHARE_ID_RE.test(String(s.id)) || out.some((x) => x.id === s.id)) continue;
    out.push({ id: s.id, created: time(s.created), redeemed: time(s.redeemed), used: time(s.used), ...maker(s.by) });
  }
  return out.slice(-MAX_SHARES);
}

export function pruneShares(e, now, live = null) {
  const before = (e.shares || []).length;
  e.shares = (e.shares || []).filter((s) => s.ended || s.redeemed || (now - s.created < SHARE_CODE_TTL_MS && (!live || live(s.id) === true)));
  return e.shares.length !== before;
}

export function addShare(e, now, random = randomBytes, live = null, by = '') {
  pruneShares(e, now, live);
  if (e.shares.length >= MAX_SHARES) return { error: `too many shared links for this forward (${MAX_SHARES}) — revoke one first` };
  const s = { id: mintShareId(random), created: now, redeemed: 0, used: 0, ...maker(by) };
  e.shares.push(s);
  return { id: s.id };
}

export function setMaker(s, by) {
  if (s.by || !maker(by).by) return false;
  s.by = by;
  return true;
}

export const listedShare = (e, id) => (e && SHARE_ID_RE.test(String(id || '')) ? (e.shares || []).find((s) => s.id === id) : undefined) || null;
export const findShare = (e, id) => {
  const s = listedShare(e, id);
  // SAFETY: a share the owner ended gives no access, also while the box could not save that.
  return s && !s.ended ? s : null;
};

export function shareView(s) {
  return { id: s.id, created: s.created, redeemed: s.redeemed, used: s.used, ...(s.redeemed ? {} : { expires: s.created + SHARE_CODE_TTL_MS }), ...(s.ended ? { unsaved: true } : {}) };
}
