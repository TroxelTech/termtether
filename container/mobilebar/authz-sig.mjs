
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';

export const AUTHZ_DOC_VERSION = 1;
export const AUTHZ_DOC_TYPE = 'tt-authz';
// SAFETY: Two pinned keys at most, so the trust set never holds more than the current and previous key.
export const AUTHZ_MAX_KEYS = 2;
// SAFETY: A future-dated issuedAt would become the replay floor and lock out every correct later document; beyond this skew it is not a refresh.
export const AUTHZ_MAX_FUTURE_MS = 3_600_000;

// SAFETY: Box and signer must normalise the tier identically; a trailing dot or case change must not make a pinned tier read as unpinned (signatures off).
export function authzTier(s) {
  return String(s == null ? '' : s).trim().toLowerCase().replace(/\.+$/, '');
}

const HEX64 = /^[0-9a-f]{64}$/;
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

export function credHash(cred) {
  return createHash('sha256').update(String(cred || ''), 'utf8').digest('hex');
}

export function loadAuthzKeys(text, tier) {
  const base = authzTier(tier);
  const none = { required: false, keys: [], kids: [], problem: '' };
  const broken = (problem) => ({ required: true, keys: [], kids: [], problem });
  // SAFETY: A missing key file is a damaged install, not an unpinned tier: if absence meant "not required", deleting the file would switch signature checks off.
  if (text == null) return broken('authz-keys.json is missing or unreadable (it ships with the agent)');
  let j;
  try { j = JSON.parse(String(text)); } catch { return broken('authz-keys.json is not JSON'); }
  if (!j || typeof j !== 'object' || Array.isArray(j) || !j.tiers || typeof j.tiers !== 'object') return broken('authz-keys.json has no tiers map');
  if (!base || !Object.prototype.hasOwnProperty.call(j.tiers, base)) return none;
  const entry = j.tiers[base];
  const list = entry && Array.isArray(entry.keys) ? entry.keys : null;
  if (!list || !list.length) return broken(`tier ${base} is listed with no keys`);
  if (list.length > AUTHZ_MAX_KEYS) return broken(`tier ${base} lists ${list.length} keys (max ${AUTHZ_MAX_KEYS})`);
  const keys = [], kids = [];
  for (const k of list) {
    // SAFETY: Only public P-256 keys are accepted, and one malformed pin fails the whole tier closed instead of being skipped.
    if (!k || k.kty !== 'EC' || k.crv !== 'P-256' || typeof k.x !== 'string' || typeof k.y !== 'string' || 'd' in k) {
      return broken(`tier ${base} has a key that is not a public P-256 JWK`);
    }
    try { keys.push(createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y }, format: 'jwk' })); }
    catch (e) { return broken(`tier ${base} key unusable (${e.message})`); }
    kids.push(String(k.kid || ''));
  }
  return { required: true, keys, kids, problem: '' };
}

export function trustFor({ keysText, tier, handle, cred }) {
  const k = loadAuthzKeys(keysText, tier);
  return { ...k, tier: authzTier(tier), handle: String(handle || '').toLowerCase(), dev: cred ? credHash(cred) : '' };
}

function fail(reason, detail) { return { ok: false, reason, detail: detail || '', dyn: null }; }

export function verifyAuthzDoc({ raw, sig, trust, floorIssuedAt = 0, now }) {
  if (typeof raw !== 'string' || !raw || typeof sig !== 'string' || !sig) return fail('no-document');
  if (!trust || !trust.keys || !trust.keys.length) return fail('no-verification-key', trust && trust.problem);
  // SAFETY: The signature is checked over the exact raw bytes before parsing, so no field of an unverified document is ever read.
  const bytes = Buffer.from(raw, 'utf8');
  let sigBuf;
  try { sigBuf = Buffer.from(sig, 'base64url'); } catch { return fail('bad-signature'); }
  let sigOk = false;
  for (const key of trust.keys) {
    try { if (cryptoVerify('sha256', bytes, { key, dsaEncoding: 'ieee-p1363' }, sigBuf)) { sigOk = true; break; } } catch { /* empty */ }
  }
  if (!sigOk) return fail('bad-signature');

  let d;
  try { d = JSON.parse(raw); } catch (e) { return fail('bad-json', e.message); }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return fail('bad-json');
  if (d.v !== AUTHZ_DOC_VERSION) return fail('bad-version', `v=${JSON.stringify(d.v)}`);
  if (d.typ !== AUTHZ_DOC_TYPE) return fail('bad-type', String(d.typ));
  // SAFETY: Tier, handle and device bindings stop a valid document for another box being replayed here to clear this box's denies.
  if (typeof d.tier !== 'string' || d.tier !== trust.tier) return fail('wrong-tier', `doc=${d.tier} box=${trust.tier}`);
  if (typeof d.handle !== 'string' || d.handle !== trust.handle) return fail('wrong-handle', `doc=${d.handle} box=${trust.handle}`);
  if (typeof d.dev !== 'string' || !HEX64.test(d.dev) || d.dev !== trust.dev) return fail('wrong-device');
  if (typeof d.active !== 'boolean' || typeof d.superseded !== 'boolean') return fail('bad-fields', 'active/superseded');
  if (!isNum(d.revokeBefore) || d.revokeBefore < 0) return fail('bad-fields', 'revokeBefore');
  if (!Array.isArray(d.revokeSubs) || !d.revokeSubs.every((s) => typeof s === 'string')) return fail('bad-fields', 'revokeSubs');
  if (!Number.isSafeInteger(d.issuedAt) || d.issuedAt <= 0) return fail('bad-issued', String(d.issuedAt));
  // SAFETY: Checked live and on restore, so a future-dated document is never accepted, persisted or used as the floor.
  if (!isNum(now) || d.issuedAt > now + AUTHZ_MAX_FUTURE_MS) return fail('future-issued', `${d.issuedAt} > ${now} + ${AUTHZ_MAX_FUTURE_MS}`);
  // SAFETY: issuedAt never steps back, so a captured, less-denying document cannot be replayed.
  if (d.issuedAt < Number(floorIssuedAt || 0)) return fail('replayed-older', `${d.issuedAt} < ${floorIssuedAt}`);
  return {
    ok: true, reason: '', detail: '',
    dyn: {
      ok: true,
      active: d.active,
      superseded: d.superseded,
      revokeBefore: d.revokeBefore,
      revokeSubs: new Set(d.revokeSubs.map((s) => s.toLowerCase())),
      // SAFETY: The staleness clock comes from the signed issuedAt, never a local write, so it cannot be forged; clamped to now so it cannot stretch the bound.
      lastOkAt: Math.min(d.issuedAt, now),
      issuedAt: d.issuedAt,
    },
  };
}

// SAFETY: An unverified answer may only add denies; honouring its "not denied" would let an unsigned response widen access.
export function tightenOnly(held, unsigned) {
  const subs = new Set(held.revokeSubs || []);
  for (const s of (unsigned && unsigned.revokeSubs) || []) subs.add(String(s).toLowerCase());
  return {
    ...held,
    active: held.active !== false && !(unsigned && unsigned.active === false),
    superseded: held.superseded === true || !!(unsigned && unsigned.superseded === true),
    revokeBefore: Math.max(Number(held.revokeBefore) || 0, Number(unsigned && unsigned.revokeBefore) || 0),
    revokeSubs: subs,
  };
}

export function fmtAuthzSkew(ms) {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  return `${Math.round(ms / 1000)}s`;
}

export function describeAuthzRejection(res, where) {
  const why = {
    'no-document': 'infra sent no signed deny document (is AUTHZ_PRIVATE_JWK provisioned on the control worker?)',
    'no-verification-key': 'this agent pins this tier but has no usable authz key',
    'bad-signature': 'SIGNATURE DID NOT VERIFY against the key this agent pins',
    'bad-json': 'the document is not JSON',
    'bad-version': 'unknown document version',
    'bad-type': 'the document is not a tt-authz document',
    'wrong-tier': 'the document is for another tier',
    'wrong-handle': 'the document is for another handle',
    'wrong-device': 'the document is for another device of this handle',
    'bad-fields': 'the deny fields are malformed',
    'bad-issued': 'the document has no usable issue time',
    'future-issued': `the document is dated more than ${fmtAuthzSkew(AUTHZ_MAX_FUTURE_MS)} AHEAD of this box's clock (infra clock fault, signing bug, or this box's clock is behind)`,
    'replayed-older': 'the document is OLDER than one this box already holds (replay)',
  }[res && res.reason] || 'rejected';
  return `[termtether/authz] REFUSED a deny document ${where}: ${why} [${(res && res.reason) || 'rejected'}]${res && res.detail ? ` (${res.detail})` : ''}`;
}
