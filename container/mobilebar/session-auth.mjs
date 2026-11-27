import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR, RELAY_BASE, cfg } from './config.mjs';
import { JSON_HEADERS, writeFileAtomic } from './http-util.mjs';
import { evalSub, authzStale, entitlementActive, mergeUnsignedAuthz, MAX_AUTHZ_AGE_MS } from './authz.mjs';
import * as authzState from './authz-state.mjs';
import * as authzSig from './authz-sig.mjs';
import * as authzLive from './authz-live.mjs';
import { serialGate } from './serial-gate.mjs';
import { describeFetchError } from './fetch-cause.mjs';
import { logStr, logNum } from './log-safe.mjs';
import { revokeAllOutcome } from './revoke-status.mjs';
import { callerOwner } from './client-owner.mjs';
import * as pinSet from './pinset.mjs';
import { registerRoutes } from './route-registry.mjs';

let acceptedPinset = null;
let acceptedFwdPinset = null;
let PINSET_ON = false;
let BOOTSTRAP_PIN_ON = false;
let FWD_BASE = '';
let FWD_PIN_ON = false;
let FWD_PINSET_ON = false;
let adoptPinset = () => ({ ok: false, reason: 'unbound' });
let adoptFwdPinset = () => ({ ok: false, reason: 'unbound' });
let OIDC_ON = false;
let verifyAccessToken = () => null;
let verifySession = () => null;
let ghOwner = { ownerEmailSubs() { return new Set(); }, noteMiss() {}, githubId() { return 0; } };
let shares = { subs() { return new Set(); } };
let ownerIdentitySubs = () => new Set();
let TT_OWNER = '';
let ALLOWED_SUBS = new Set();
let recheckLive = () => 0;
let onAuthzOidc = () => {};

export function bindSessionAuth(deps) {
  if ('ghOwner' in deps) ghOwner = deps.ghOwner;
  if ('shares' in deps) shares = deps.shares;
  if ('ownerIdentitySubs' in deps) ownerIdentitySubs = deps.ownerIdentitySubs;
  if ('TT_OWNER' in deps) TT_OWNER = deps.TT_OWNER;
  if ('ALLOWED_SUBS' in deps) ALLOWED_SUBS = deps.ALLOWED_SUBS;
  if ('PINSET_ON' in deps) PINSET_ON = deps.PINSET_ON;
  if ('BOOTSTRAP_PIN_ON' in deps) BOOTSTRAP_PIN_ON = deps.BOOTSTRAP_PIN_ON;
  if ('FWD_BASE' in deps) FWD_BASE = deps.FWD_BASE;
  if ('FWD_PIN_ON' in deps) FWD_PIN_ON = deps.FWD_PIN_ON;
  if ('FWD_PINSET_ON' in deps) FWD_PINSET_ON = deps.FWD_PINSET_ON;
  if ('adoptPinset' in deps) adoptPinset = deps.adoptPinset;
  if ('adoptFwdPinset' in deps) adoptFwdPinset = deps.adoptFwdPinset;
  if ('OIDC_ON' in deps) OIDC_ON = deps.OIDC_ON;
  if ('verifyAccessToken' in deps) verifyAccessToken = deps.verifyAccessToken;
  if ('verifySession' in deps) verifySession = deps.verifySession;
  if ('recheckLive' in deps) recheckLive = deps.recheckLive;
  if ('onAuthzOidc' in deps) onAuthzOidc = deps.onAuthzOidc;
}

export function dynAuthzNow() { return dynAuthz; }
export function getAcceptedPinset() { return acceptedPinset; }
export function setAcceptedPinset(v) { acceptedPinset = v; }
export function getAcceptedFwdPinset() { return acceptedFwdPinset; }
export function setAcceptedFwdPinset(v) { acceptedFwdPinset = v; }

export const TT_HANDLE = String(cfg('TT_HANDLE', '')).trim().toLowerCase();
export const TT_CRED = String(cfg('TT_CONNECTOR_CRED', ''));
// SAFETY: The authz key file ships inside the signed agent, so deleting config cannot downgrade a pinned tier to accepting unsigned deny state.
const AUTHZ_TRUST = authzSig.trustFor({
  keysText: (() => { try { return readFileSync(fileURLToPath(new URL('./authz-keys.json', import.meta.url)), 'utf8'); } catch { return null; } })(),
  tier: RELAY_BASE, handle: TT_HANDLE, cred: TT_CRED,
});
// SAFETY: On a pinned tier only an https authz URL is accepted, so a config override cannot move deny state onto plaintext.
const AUTHZ_URL_PICK = authzLive.resolveAuthzUrl({ override: process.env.TT_AUTHZ_URL, relayBase: RELAY_BASE, pinned: AUTHZ_TRUST.required });
export const AUTHZ_URL = AUTHZ_URL_PICK.url;
if (AUTHZ_URL_PICK.refused) console.error(`[termtether/authz] !!! ${AUTHZ_URL_PICK.refused} — refused on a tier this agent pins; polling ${AUTHZ_URL} instead`);
let dynAuthz = { ok: false, active: true, superseded: false, revokeBefore: 0, revokeSubs: new Set(), lastOkAt: Date.now() };
const AUTHZ_FILE = `${CONFIG_DIR}/authz.json`;
if (TT_HANDLE && TT_CRED && AUTHZ_URL) {
  const read = (() => {
    try { return { text: readFileSync(AUTHZ_FILE, 'utf8') }; }
    catch (e) { return e && e.code === 'ENOENT' ? { missing: true } : { error: e }; }
  })();
  if (AUTHZ_TRUST.required) {
    if (AUTHZ_TRUST.problem) console.error(`[termtether/authz] !!! this agent pins ${RELAY_BASE} but its authz key is unusable (${AUTHZ_TRUST.problem}) — no deny document can verify, so this box will go STALE and DENY ALL (fail-closed). Reinstall/update the agent.`);
    else console.log(`[termtether/authz] ${RELAY_BASE} pins ${AUTHZ_TRUST.keys.length} authz key(s) [${AUTHZ_TRUST.kids.join(', ')}] — only SIGNED deny documents count as a refresh`);
  }
  const seed = authzState.restoreAuthz(read, TT_HANDLE, Date.now(), dynAuthz, AUTHZ_TRUST.required
    ? { verify: (doc, sig) => authzSig.verifyAuthzDoc({ raw: doc, sig, trust: AUTHZ_TRUST, now: Date.now() }) } : null);
  dynAuthz = seed.dyn;
  if (seed.outcome === 'restored') {
    console.log(`[termtether/authz] restored last-known ${seed.signed ? 'SIGNED ' : ''}infra deny state from ${AUTHZ_FILE} (last ok ${Math.round((Date.now() - dynAuthz.lastOkAt) / 60_000)}m ago; active=${dynAuthz.active} superseded=${dynAuthz.superseded} revokeSubs=${dynAuthz.revokeSubs.size})`);
  } else if (seed.outcome === 'stale') {
    console.error(`[termtether/authz] !!! ${AUTHZ_FILE} ${seed.reason === 'missing' ? 'is missing on a tier that requires a signed deny document' : `is ${seed.reason}`}${read.error ? ` (${read.error.message})` : ''} — treating the infra signal as STALE: this box DENIES ALL connections until one /__authz refresh succeeds (fail-closed).`);
  }
}
let authzPersistFailing = false;
function persistAuthz(signed) {
  try {
    writeFileAtomic(AUTHZ_FILE, signed ? authzState.serializeSignedAuthz(signed, TT_HANDLE) : authzState.serializeAuthz(dynAuthz, TT_HANDLE), { mode: 0o600 });
    authzPersistFailing = false;
  } catch (e) {
    if (!authzPersistFailing) console.error(`[termtether/authz] could not persist deny state to ${AUTHZ_FILE} (${e.message}) — a restart while auth.<base> is unreachable would lose it`);
    authzPersistFailing = true;
  }
}
let authzRefusal = '';
let fwdPinsetNoKeyLogged = false;
const authzGate = serialGate();
let authzClockAheadMs = 0;
export async function refreshAuthz() {
  if (!TT_HANDLE || !TT_CRED || !AUTHZ_URL) return;
  if (!authzGate.tryEnter()) return authzGate.queue(refreshAuthz);
  try {
    const ack = (acceptedPinset ? `&pinset=${encodeURIComponent(String(acceptedPinset.seq))}` : '')
      + (acceptedFwdPinset ? `&fwdPinset=${encodeURIComponent(String(acceptedFwdPinset.seq))}` : '');
    const r = await fetch(`${AUTHZ_URL}?handle=${encodeURIComponent(TT_HANDLE)}${ack}`, { headers: { 'x-tt-cred': TT_CRED }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const wasSuperseded = dynAuthz.superseded === true;
    const unsigned = {
      ok: true,
      ...mergeUnsignedAuthz(dynAuthz, j),
      lastOkAt: Date.now(),
    };
    let counted = false;
    if (!AUTHZ_TRUST.required) {
      dynAuthz = unsigned;
      persistAuthz();
      counted = true;
    } else {
      const res = authzLive.verifyLiveAuthz({ raw: j.authz, sig: j.authzSig, trust: AUTHZ_TRUST, held: dynAuthz, now: Date.now() });
      if (res.ok) {
        dynAuthz = res.dyn;
        persistAuthz({ doc: j.authz, sig: j.authzSig });
        authzRefusal = '';
        counted = true;
        const ahead = authzLive.clockAheadMs(res.dyn.issuedAt, Date.now());
        if (ahead && !authzClockAheadMs) console.error(authzLive.describeClockAhead(ahead));
        authzClockAheadMs = ahead;
      } else {
        dynAuthz = authzSig.tightenOnly(dynAuthz, unsigned);
        if (authzRefusal !== res.reason) console.error(authzLive.describeLiveRejection(res, `from ${authzLive.logSafeUrl(AUTHZ_URL)}`) + ` — NOT counted as a refresh; last ok ${Math.round((Date.now() - (dynAuthz.lastOkAt || 0)) / 60_000)}m ago.`);
        authzRefusal = res.reason;
      }
    }
    if (counted) { try { onAuthzOidc(j && j.oidc); } catch (e) { console.error(`[termtether/oidc] hdn-bind origin check failed: ${e && e.message}`); } }
    if (PINSET_ON && BOOTSTRAP_PIN_ON && j.pinset && j.pinsetSig) {
      const res = adoptPinset({ raw: j.pinset, sig: j.pinsetSig, persist: true });
      if (res.ok) {
        console.log(`[termtether/pinset] accepted pin set seq=${res.pinset.seq} (issued ${res.pinset.issued}) for ${RELAY_BASE} — now enforcing it`);
      } else if (res.reason !== 'stale-seq') {
        console.error(pinSet.describeRejection(res, RELAY_BASE));
      }
    }
    if (FWD_BASE && FWD_PIN_ON && FWD_PINSET_ON && j.fwdPinset && j.fwdPinsetSig) {
      const res = adoptFwdPinset({ raw: j.fwdPinset, sig: j.fwdPinsetSig, persist: true });
      if (res.ok) console.log(`[termtether/fwd-pinset] accepted seq=${res.pinset.seq} (issued ${res.pinset.issued}) for ${FWD_BASE} — now enforcing it for forwards`);
      else if (res.reason === 'no-verification-key') {
        if (!fwdPinsetNoKeyLogged) console.error(pinSet.describeRejection(res, FWD_BASE, 'fwd-pinset'));
        fwdPinsetNoKeyLogged = true;
      } else if (res.reason !== 'stale-seq') console.error(pinSet.describeRejection(res, FWD_BASE, 'fwd-pinset'));
    }
    if (dynAuthz.superseded && !wasSuperseded) {
      console.error(`[termtether/authz] !!! SUPERSEDED — a newer device is enrolled for handle '${TT_HANDLE}'; this box is no longer the box for it and now DENIES ALL connections (fail-closed). To make THIS box live again, re-enroll it from https://${RELAY_BASE}/dashboard (+ Add a box, or reinstall/replace on the tile) or retire the newer device from the dashboard.`);
    } else if (!dynAuthz.superseded && wasSuperseded) {
      console.error(`[termtether/authz] superseded cleared — this box is the live device for handle '${TT_HANDLE}' again; serving connections.`);
    }
  } catch (err) {
    const e = { message: describeFetchError(err) };
    console.log(`[termtether/passthrough] authz refresh failed (serving last-known, last ok ${Math.round((Date.now() - (dynAuthz.lastOkAt || 0)) / 60_000)}m ago):`, e.message);
  } finally { authzGate.leave(); }
}

const EMPTY_SET = new Set();
export function authzSnapshot() {
  const subs = new Set();
  if (TT_OWNER) subs.add(TT_OWNER);
  for (const s of ghOwner.ownerEmailSubs()) subs.add(s);
  for (const s of ALLOWED_SUBS) subs.add(s);
  for (const s of shares.subs()) subs.add(s);
  // SAFETY: A subject in the box's own `local:` namespace is never in the allow set, whatever TT_OWNER, TT_ALLOWED_SUBS or the share list say, so no token from any identity provider is admitted as a subject of local mode.
  for (const s of [...subs]) if (/^local:/i.test(String(s).trim())) subs.delete(s);
  return {
    subs,
    owners: ownerIdentitySubs(),
    active: (TT_HANDLE && TT_CRED && AUTHZ_URL)
      ? entitlementActive(dynAuthz, Date.now())
      : (dynAuthz.ok ? dynAuthz.active !== false : true),
    superseded: dynAuthz.superseded === true,
    revokeBefore: dynAuthz.revokeBefore || 0,
    revokeSubs: dynAuthz.revokeSubs || EMPTY_SET,
  };
}
export function authorizeSub(sub, iat) {
  const verdict = evalSub(authzSnapshot(), sub, iat);
  if (verdict === 'not-allowed') ghOwner.noteMiss(sub);
  return verdict === 'ok';
}
export function passGate(req) {
  const az = authzSnapshot();
  // SAFETY: Box-wide denies are checked before the session is read, so passthrough never admits "any authenticated user".
  if (az.superseded) return { ok: false, status: 403 };
  if (!az.active) return { ok: false, status: 403 };
  if (!az.subs.size) return { ok: false, status: 403 };
  // SAFETY: On an OIDC box only a verified access token is accepted; an infra-minted session cookie is no fallback, since infra must not be able to mint entry.
  if (OIDC_ON) {
    const hdr = String(req.headers['cf-access-jwt-assertion'] || req.headers['authorization'] || '');
    const tok = hdr.startsWith('Bearer ') ? hdr.slice(7) : hdr;
    const s = tok ? verifyAccessToken(tok) : null;
    const verdict = s ? evalSub(az, s.sub, s.iat) : 'not-allowed';
    if (verdict === 'ok') return { ok: true, sub: s.sub, iat: s.iat };
    if (s && verdict === 'not-allowed') ghOwner.noteMiss(s.sub);
    return { ok: false, status: 403 };
  }
  const sess = verifySession(req);
  if (!sess) return { ok: false, redirect: `https://${RELAY_BASE}/__auth/start?ret=` + encodeURIComponent(`https://${req.headers.host}/`) };
  const verdict = evalSub(az, sess.sub, sess.iat);
  if (verdict === 'ok') return { ok: true, sub: sess.sub, iat: sess.iat };
  if (verdict === 'revoked-before') {
    return { ok: false, redirect: `https://${RELAY_BASE}/__auth/start?ret=` + encodeURIComponent(`https://${req.headers.host}/`) };
  }
  return { ok: false, status: 403 };
}
let authzWasStale = false;
export function noteAuthzStaleness(now = Date.now()) {
  const stale = authzStale(dynAuthz, now);
  const hours = Math.round(MAX_AUTHZ_AGE_MS / 3_600_000);
  if (stale && !authzWasStale) {
    console.error(`[termtether/authz] !!! STALE — no successful /__authz refresh for over ${hours}h for handle '${TT_HANDLE}'; the entitlement signal can no longer be trusted, so this box now DENIES ALL connections (fail-closed). ${authzLive.staleRemedy({ aheadMs: authzClockAheadMs, url: AUTHZ_URL })}`);
  } else if (!stale && authzWasStale) {
    console.error(`[termtether/authz] staleness cleared — reached auth again for handle '${TT_HANDLE}'; serving connections.`);
  }
  authzWasStale = stale;
}


const REVOKE_SELF_GRACE_MS = 1500;
let onRevokedAll = () => {};
export function setRevokeAllHook(fn) { onRevokedAll = typeof fn === 'function' ? fn : () => {}; }
let localSignOut = () => false;
export function setLocalSignOutHook(fn) { localSignOut = typeof fn === 'function' ? fn : () => false; }

export function serveRevokeAll(req, res) {
  const j = (status, o) => { try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch (e) {} };
  if (req.method !== 'POST') return j(405, { ok: false, error: 'POST required' });
  const who = callerOwner(req) || (req._ttMcp === true ? 'box-mcp' : '');
  if (!who) return j(403, { ok: false, error: 'login required' });
  let localDone = false;
  try { localDone = localSignOut(REVOKE_SELF_GRACE_MS) === true; } catch (e) {}
  if (localDone) console.log(`[termtether/revoke-all] local mode: every browser session and open terminal ended by ${logStr(who, 16)}`);
  if (!RELAY_BASE || !TT_HANDLE || !TT_CRED) return localDone ? j(200, { ok: true, local: true }) : j(503, { ok: false, error: 'not configured' });
  (async () => {
    try {
      const r = await fetch(`https://auth.${RELAY_BASE}/__revoke-all?handle=${encodeURIComponent(TT_HANDLE)}`, {
        method: 'POST', headers: { 'x-tt-cred': TT_CRED }, signal: AbortSignal.timeout(8000),
      });
      let d = {}; try { d = await r.json(); } catch (e) {}
      if (!r.ok || !d.ok) return refuseRevokeAll(res, r.ok ? null : r.status, r.headers?.get?.('retry-after'));
      await refreshAuthz();
      dynAuthz = authzLive.raiseRevokeBefore(dynAuthz, d.revokeBefore);
      try { onRevokedAll(); } catch (e) {}
      console.log(`[termtether/revoke-all] all sessions revoked for ${TT_HANDLE} by ${logStr(who, 16)} (revokeBefore=${d.revokeBefore})`);
      j(200, { ok: true });
      setTimeout(recheckLive, REVOKE_SELF_GRACE_MS).unref();
      return;
    } catch (e) { return refuseRevokeAll(res, null, null); }
  })();
}
function refuseRevokeAll(res, upstreamStatus, retryAfterHdr) {
  const o = revokeAllOutcome(upstreamStatus, retryAfterHdr, RELAY_BASE ? `app.${RELAY_BASE}` : '');
  const headers = { ...JSON_HEADERS };
  if (o.retryAfterSec != null) headers['retry-after'] = String(o.retryAfterSec);
  console.warn(`[termtether/revoke-all] refused upstream=${logNum(upstreamStatus)} code=${logStr(o.code, 16)} retry=${logNum(o.retryAfterSec ?? null)}`);
  try {
    res.writeHead(o.status, headers);
    res.end(JSON.stringify({ ok: false, code: o.code, error: o.error, ...(o.retryAfterSec != null ? { retryAfterSec: o.retryAfterSec } : {}) }));
  } catch (e) {}
}

registerRoutes('session-auth.mjs', [
  { path: '/__termtether/revoke-all', handler: serveRevokeAll },
]);
