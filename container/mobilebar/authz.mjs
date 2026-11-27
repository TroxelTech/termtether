
import { foldIdentity, foldSubject } from './ident-fold.mjs';

// SAFETY: An ASCII-only fold, so a lookalike Unicode login (KELVIN SIGN for `k`) cannot alias onto an allowlisted one.
export const normSub = (s) => { s = foldIdentity(String(s).trim()); return s && (s.includes(':') ? s : 'github:' + s); };

// SAFETY: Bounds how long the box serves on its last entitlement snapshot, so blocking its route to auth cannot make a suspension never take effect.
export const MAX_AUTHZ_AGE_MS = 72 * 60 * 60 * 1000;

export function authzStale(dyn, now, maxAgeMs = MAX_AUTHZ_AGE_MS) {
  const last = Number(dyn && dyn.lastOkAt) || 0;
  if (!last) return true;
  return now - last > maxAgeMs;
}

export function entitlementActive(dyn, now, maxAgeMs = MAX_AUTHZ_AGE_MS) {
  if (authzStale(dyn, now, maxAgeMs)) return false;
  return dyn && dyn.ok ? dyn.active !== false : true;
}

// SAFETY: The allow set is built only from box-local sources; nothing infra sends can add a grant.
export function buildAllowSet(owner, allowedCsv) {
  const subs = new Set();
  const o = normSub(owner || '');
  if (o) subs.add(o);
  for (const s of String(allowedCsv || '').split(',').map(normSub).filter(Boolean)) subs.add(s);
  return subs;
}

// SAFETY: Every deny field latches on absence, so an answer that omits a field (older server, rollback, partial shape) cannot lift a deny it never addressed.
export function mergeUnsignedAuthz(held, j) {
  held = held || {}; j = j || {};
  const wasSuperseded = held.superseded === true;
  const rb = Number(j.revokeBefore);
  const haveRb = j.revokeBefore !== undefined && j.revokeBefore !== null && Number.isFinite(rb) && rb >= 0;
  const haveRs = Array.isArray(j.revokeSubs);
  return {
    active: j.active === false ? false : j.active === true ? true : held.active !== false,
    superseded: j.superseded === true || (j.superseded !== false && wasSuperseded),
    revokeBefore: haveRb ? rb : (Number(held.revokeBefore) || 0),
    revokeSubs: haveRs ? new Set(j.revokeSubs.map((s) => String(s).toLowerCase())) : new Set(held.revokeSubs || []),
  };
}

export function evalSub(az, sub, iat) {
  if (!az) return 'suspended';
  // SAFETY: A newer enrolled device for this handle means this box is not the handle's box, so everyone is denied before any per-user check.
  if (az.superseded) return 'superseded';
  if (!az.active) return 'suspended';
  // SAFETY: An empty allow set (no owner pinned, no allowlist) denies everyone instead of defaulting open.
  if (!az.subs || !az.subs.size) return 'empty';
  const s = foldSubject(sub);
  if (!s || !az.subs.has(s)) return 'not-allowed';
  // SAFETY: Per-sub revokes are also matched under the broader Unicode fold; on the deny side a broader fold can only deny more.
  // SAFETY: The owner is never refused by infra's per-sub revoke (a deliberate choice for this iteration).
  const owner = !!(az.owners && az.owners.has(s));
  if (!owner && az.revokeSubs && (az.revokeSubs.has(s) || az.revokeSubs.has(s.toLowerCase()))) return 'revoked-sub';
  // SAFETY: A session minted in the same second as a sign-out-all, or with no numeric iat, is refused, so no pre-cutoff session survives the revoke.
  if (az.revokeBefore && !(Math.floor(Number(iat)) > az.revokeBefore)) return 'revoked-before';
  return 'ok';
}
