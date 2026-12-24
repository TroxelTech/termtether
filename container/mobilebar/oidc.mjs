
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { foldIdentity } from './ident-fold.mjs';
import { issuedAt, timeProblem } from './session-claims.mjs';

export const HDN_TYP = 'tt-hdn';

const b64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

export function decodeJwt(tok) {
  if (typeof tok !== 'string') return null;
  const parts = tok.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1]) return null;
  try {
    return { hdr: JSON.parse(b64url(parts[0]).toString('utf8')), payload: JSON.parse(b64url(parts[1]).toString('utf8')), parts };
  } catch { return null; }
}

export function parseBindJwk(s) {
  s = String(s || '').trim();
  if (!s) return null;
  try { return createPublicKey({ key: JSON.parse(s), format: 'jwk' }); } catch { return null; }
}

// SAFETY: ASCII space and C0/C1 control characters in an asserted identity are refused, so an IdP claim cannot forge log lines or tmux arguments or compare oddly with the pinned owner.
const BAD_IDENTITY = /[\u0000-\u0020\u007f-\u009f]/;

export function oidcIdentity(payload, idClaim = 'email') {
  const claim = String(idClaim || 'email').trim() || 'email';
  const v = payload && payload[claim];
  if (v == null || v === '') return null;
  const val = String(v).trim();
  if (!val || BAD_IDENTITY.test(val)) return null;
  // SAFETY: An IdP that says the address is unverified does not get to assert it as an identity.
  if (claim === 'email' && payload.email_verified === false) return null;
  const scheme = claim === 'email' ? 'email' : claim;
  return scheme + ':' + foldIdentity(val);
}

// SAFETY: Only RS256 and ES256 verify; `none` and HMAC algorithms (key confusion with a public key) never do.
function verifySig(hdr, parts, key) {
  if (!key || (hdr.alg !== 'RS256' && hdr.alg !== 'ES256')) return false;
  const data = Buffer.from(parts[0] + '.' + parts[1]);
  const sig = b64url(parts[2]);
  try {
    return hdr.alg === 'ES256'
      ? cryptoVerify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, sig)
      : cryptoVerify('sha256', data, key, sig);
  } catch { return false; }
}

function verifyInner(tok, { issuer, auds, keys, now, idClaim, onUnknownKid, onBadTime }) {
  const d = decodeJwt(tok);
  if (!d) return null;
  // SAFETY: A bind wrapper is never accepted as the identity itself; only the third-party-signed inner token names the user.
  if (d.payload.typ === HDN_TYP) return null;
  if (d.hdr.alg !== 'RS256' && d.hdr.alg !== 'ES256') return null;
  // SAFETY: Keys come only from the configured issuer's JWKS, looked up by kid; nothing in the token chooses where a key comes from.
  const key = keys && keys.get(d.hdr.kid);
  if (!key) { if (typeof onUnknownKid === 'function') onUnknownKid(d.hdr.kid); return null; }
  if (!verifySig(d.hdr, d.parts, key)) return null;
  // SAFETY: Issuer and audience must match the pinned values, so a token from another IdP or for another application cannot sign in here.
  if (d.payload.iss !== issuer) return null;
  const got = Array.isArray(d.payload.aud) ? d.payload.aud : (d.payload.aud != null ? [d.payload.aud] : []);
  const want = auds instanceof Set ? auds : new Set(auds || []);
  if (!got.some((a) => want.has(String(a)))) return null;
  const ts = Number(now) || Math.floor(Date.now() / 1000);
  const bad = timeProblem(d.payload, ts);
  if (bad && typeof onBadTime === 'function') onBadTime(bad);
  // SAFETY: exp is required and must be finite, so a token without a usable expiry cannot stay valid forever.
  if (!Number.isFinite(d.payload.exp) || ts > d.payload.exp) return null;
  if (d.payload.nbf != null && !(Number.isFinite(d.payload.nbf) && ts + 60 >= d.payload.nbf)) return null;
  // SAFETY: a token dated more than 5 minutes ahead is refused until its date comes near, so it cannot be used now to pass sign-out-all cutoffs.
  const iat = issuedAt(d.payload, ts);
  if (iat === null) return null;
  const sub = oidcIdentity(d.payload, idClaim);
  if (!sub) return null;
  return { sub, iat };
}

export function verifyAccessToken(tok, opts = {}) {
  if (typeof tok !== 'string' || !opts.issuer || !opts.auds || !opts.keys) return null;
  const d = decodeJwt(tok);
  if (!d) return null;
  const bindRequired = !!opts.bindRequired;
  const handle = String(opts.handle || '').toLowerCase();
  const looksWrapped = d.payload.typ === HDN_TYP || d.payload.hdn != null;
  if (looksWrapped) {
    if (bindRequired) {
      // SAFETY: With bind pinned, the wrapper must be ES256-signed by the pinned bind key and name this box's handle, so a token minted for another handle cannot be replayed here.
      if (!opts.bindKey || !handle) return null;
      if (d.hdr.alg !== 'ES256' || d.payload.typ !== HDN_TYP) return null;
      if (!verifySig(d.hdr, d.parts, opts.bindKey)) return null;
      if (String(d.payload.hdn || '').toLowerCase() !== handle) return null;
      const hdnAud = String(opts.hdnAud || '').trim();
      // SAFETY: When the box knows its own origin, the wrapper's aud must equal it exactly, so a wrapper minted for another box's origin is refused.
      if (hdnAud && String(d.payload.aud || '') !== hdnAud) return null;
      const ts = Number(opts.now) || Math.floor(Date.now() / 1000);
      // SAFETY: The wrapper's own exp is required too, so a wrapper cannot outlive its validity by riding the inner token.
      if (!Number.isFinite(d.payload.exp) || ts > d.payload.exp) return null;
      return verifyInner(d.payload.at, opts);
    }
    if (d.payload.typ !== HDN_TYP || typeof d.payload.at !== 'string') return null;
    return verifyInner(d.payload.at, opts);
  }
  // SAFETY: With bind pinned, an unwrapped token is refused outright; accepting it would skip the handle binding.
  if (bindRequired) return null;
  return verifyInner(tok, opts);
}
