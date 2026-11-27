import { readFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, sign as edSign } from 'node:crypto';

export const ENROLL_PROOF_PREFIX = 'tt-enroll-v1';
export const ENROLL_START_PROOF_PREFIX = 'tt-enroll-start-v1';
export const RETIRE_TIMEOUT_MS = 3000;
const REQUEST_ID_RE = /^[0-9a-f]{64}$/;

export function enrollProof(requestId, { file } = {}) {
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId) || typeof file !== 'string' || !file) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const priv = createPrivateKey({ key: raw.priv, format: 'jwk' });
    if (priv.asymmetricKeyType !== 'ec' || priv.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    const pub = createPublicKey(priv).export({ format: 'jwk' });
    const sig = edSign('sha256', Buffer.from(`${ENROLL_PROOF_PREFIX}\n${requestId}`, 'utf8'), { key: priv, dsaEncoding: 'ieee-p1363' });
    return { box_key: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }, box_sig: sig.toString('base64url') };
  } catch {
    return null;
  }
}

export function enrollStartProof(handle, { file, nowMs = Date.now() } = {}) {
  if (typeof handle !== 'string' || !handle || typeof file !== 'string' || !file) return null;
  try {
    const at = Math.floor(nowMs / 1000);
    if (!Number.isSafeInteger(at) || at <= 0) return null;
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const priv = createPrivateKey({ key: raw.priv, format: 'jwk' });
    if (priv.asymmetricKeyType !== 'ec' || priv.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    const pub = createPublicKey(priv).export({ format: 'jwk' });
    const sig = edSign('sha256', Buffer.from(`${ENROLL_START_PROOF_PREFIX}\n${handle.toLowerCase()}\n${at}`, 'utf8'), { key: priv, dsaEncoding: 'ieee-p1363' });
    return { box_key: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }, box_sig: sig.toString('base64url'), box_sig_at: at };
  } catch {
    return null;
  }
}

export async function retirePrevious(authBase, { handle, cred } = {}, { timeoutMs = RETIRE_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const c = typeof cred === 'string' ? cred : '';
  const h = typeof handle === 'string' ? handle : '';
  const base = typeof authBase === 'string' ? authBase.replace(/\/$/, '') : '';
  if (!c || !h || !base || typeof fetchImpl !== 'function') return null;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`${base}/__device/retire-previous`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-TT-Cred': c },
      body: JSON.stringify({ handle: h }),
      signal: ac.signal,
    });
    if (!r || r.status !== 200) return null;
    const j = await r.json();
    const n = j && j.ok === true ? Number(j.revoked) : NaN;
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
