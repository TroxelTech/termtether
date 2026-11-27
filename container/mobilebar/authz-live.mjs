
import { verifyAuthzDoc, describeAuthzRejection, AUTHZ_MAX_FUTURE_MS } from './authz-sig.mjs';
import { MAX_AUTHZ_AGE_MS } from './authz.mjs';

export function verifyLiveAuthz({ raw, sig, trust, held, now }) {
  const floor = Number((held && held.issuedAt) || 0);
  const res = verifyAuthzDoc({ raw, sig, trust, floorIssuedAt: floor, now });
  if (!res.ok) return res;
  // SAFETY: A live poll must bring a strictly newer document; playing back the held one is not a refresh and cannot renew the staleness clock.
  if (floor > 0 && res.dyn.issuedAt <= floor) {
    return { ok: false, reason: 'replayed-same', detail: `${res.dyn.issuedAt} = held ${floor}`, dyn: null };
  }
  return { ...res, dyn: { ...res.dyn, lastOkAt: liveLastOkAt(res.dyn.issuedAt, now) } };
}

// SAFETY: A live refresh counts only up to issuedAt plus the skew allowance, so a stockpile of older signed documents cannot stretch the offline grace.
export function liveLastOkAt(issuedAt, now) {
  return Math.min(now, issuedAt + AUTHZ_MAX_FUTURE_MS);
}

export function clockAheadMs(issuedAt, now) {
  const ahead = now - issuedAt;
  return Number.isFinite(ahead) && ahead > AUTHZ_MAX_FUTURE_MS ? ahead : 0;
}

export function describeClockAhead(aheadMs) {
  const min = Math.round(aheadMs / 60_000);
  const lost = Math.round((aheadMs - AUTHZ_MAX_FUTURE_MS) / 60_000);
  const graceH = Math.round(MAX_AUTHZ_AGE_MS / 3_600_000);
  const whole = aheadMs - AUTHZ_MAX_FUTURE_MS > MAX_AUTHZ_AGE_MS;
  return `[termtether/authz] !!! this box's clock is ${min} min ahead of infra's (allowance ${Math.round(AUTHZ_MAX_FUTURE_MS / 60_000)} min): a live refresh counts only up to infra's issuedAt + 1h, so the ${graceH}h offline grace is ${lost} min shorter`
    + (whole ? ` — more than the whole grace, so this box is STALE and DENIES ALL connections even while it reaches auth` : '')
    + `. Fix the box clock (NTP), or this box is being served old signed answers; network reach is not the cause.`;
}

export function staleRemedy({ aheadMs = 0, url = '' } = {}) {
  const net = `Restore this box's network reach to ${url ? logSafeUrl(url) : 'auth.<base>'} — any single successful refresh clears this immediately.`;
  if (!(aheadMs > 0)) return net;
  const min = Math.round(aheadMs / 60_000);
  if (aheadMs - AUTHZ_MAX_FUTURE_MS > MAX_AUTHZ_AGE_MS) {
    return `This box's clock is ${min} min ahead of infra's, so each refresh counts only up to infra's issuedAt + 1h: fix the box clock (NTP), or it is being served old signed answers; network reach is not the cause.`;
  }
  return `${net} Its clock is also ${min} min ahead of infra's, which cut the grace by ${Math.round((aheadMs - AUTHZ_MAX_FUTURE_MS) / 60_000)} min: fix the clock too.`;
}

// SAFETY: Logged URLs keep scheme, host and path only, so credentials or tokens in a URL never reach the journal.
export function logSafeUrl(u) {
  try {
    const x = new URL(String(u));
    return `${x.protocol}//${x.host}${x.pathname}`;
  } catch { return '(unparseable URL)'; }
}

// SAFETY: The sign-out-all cutoff only moves forward; a lower or malformed value never un-revokes sessions.
export function raiseRevokeBefore(dyn, revokeBefore) {
  const held = Number(dyn && dyn.revokeBefore) || 0;
  if (typeof revokeBefore !== 'number' || !Number.isFinite(revokeBefore) || revokeBefore <= held) return dyn;
  return { ...dyn, revokeBefore };
}

export function describeLiveRejection(res, where) {
  if (res && res.reason === 'replayed-same') {
    return `[termtether/authz] REFUSED a deny document ${where}: it is the document this box already holds, played back (replay) [replayed-same]${res.detail ? ` (${res.detail})` : ''}`;
  }
  return describeAuthzRejection(res, where);
}

export function resolveAuthzUrl({ override, relayBase, pinned }) {
  const fallback = relayBase ? `https://auth.${relayBase}/__authz` : '';
  if (!pinned) return { url: String(override || fallback).trim(), refused: '' };
  if (override == null || override === '') return { url: fallback, refused: '' };
  const o = String(override).trim();
  let u = null;
  try { u = new URL(o); } catch { /* empty */ }
  if (!u) return { url: fallback, refused: 'TT_AUTHZ_URL is not a URL' };
  // SAFETY: On a pinned tier deny state is fetched only over https; a plaintext override falls back to the default URL.
  if (u.protocol !== 'https:') return { url: fallback, refused: `TT_AUTHZ_URL is ${u.protocol.replace(/:$/, '')}, not https` };
  return { url: o, refused: '' };
}
