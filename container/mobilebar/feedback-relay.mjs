import { Buffer } from 'node:buffer';

export const FEEDBACK_MSG_MAX = 4000;
export const FEEDBACK_PAGE_MAX = 200;

export const SHOT_MAX_BYTES = 2 * 1024 * 1024;
export const FEEDBACK_BODY_MAX = 3 * 1024 * 1024;
const SHOT_B64_MAX = Math.ceil(SHOT_MAX_BYTES / 3) * 4 + 4;

export function sniffImage(buf) {
  const b = buf;
  if (!b || b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

export function checkShot(shot) {
  if (shot == null || shot === false) return null;
  const b64 = shot && typeof shot === 'object' ? shot.b64 : null;
  if (typeof b64 !== 'string' || !b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { ok: false, reason: 'invalid image' };
  if (b64.length > SHOT_B64_MAX) return { ok: false, reason: 'too large' };
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length > SHOT_MAX_BYTES) return { ok: false, reason: 'too large' };
  if (!sniffImage(bytes)) return { ok: false, reason: 'invalid image' };
  const dim = (n) => (Number.isInteger(n) && n > 0 && n <= 20000 ? n : 0);
  return { ok: true, shot: { b64, w: dim(shot.w), h: dim(shot.h) } };
}

export const FEEDBACK_BOX_BUCKET = { capacity: 5, perSec: 5 / 60 };
export const FEEDBACK_CALLER_BUCKET = { capacity: 3, perSec: 3 / 60 };
const CALLERS_MAX = 256;

export function bucketStep(state, nowMs, { capacity, perSec }) {
  const ok = state && Number.isFinite(state.tokens) && Number.isFinite(state.at);
  const elapsed = ok ? Math.max(0, (nowMs - state.at) / 1000) : 0;
  const tokens = ok ? Math.min(capacity, state.tokens + elapsed * perSec) : capacity;
  if (tokens >= 1) return { allowed: true, state: { tokens: tokens - 1, at: nowMs }, retryAfter: 0 };
  return { allowed: false, state: { tokens, at: nowMs }, retryAfter: Math.max(1, Math.ceil((1 - tokens) / perSec)) };
}

export function makeFeedbackLimiter({ box = FEEDBACK_BOX_BUCKET, caller = FEEDBACK_CALLER_BUCKET, now = () => Date.now() } = {}) {
  let boxState = null;
  const callers = new Map();
  return {
    take(who, nowMs = now()) {
      const key = String(who || '');
      const c = bucketStep(callers.get(key), nowMs, caller);
      const b = bucketStep(boxState, nowMs, box);
      if (!c.allowed || !b.allowed) return { allowed: false, retryAfter: Math.max(c.retryAfter, b.retryAfter) };
      boxState = b.state;
      callers.delete(key); callers.set(key, c.state);
      while (callers.size > CALLERS_MAX) callers.delete(callers.keys().next().value);
      return { allowed: true, retryAfter: 0 };
    },
  };
}

export async function relayFeedback({ relayBase, handle, cred, caller, message, page, userAgent = '', shot, limiter, fetchImpl = globalThis.fetch }) {
  const msg = String(message || '').slice(0, FEEDBACK_MSG_MAX).trim();
  if (!msg) return { status: 400, body: { ok: false, error: 'message required' } };
  if (!caller) return { status: 401, body: { ok: false, error: 'login required' } };
  if (!relayBase || !handle || !cred) return { status: 503, body: { ok: false, error: 'not configured' } };
  if (limiter) {
    const t = limiter.take(caller);
    if (!t.allowed) return { status: 429, body: { ok: false, error: 'too much feedback for now' }, retryAfter: String(t.retryAfter) };
  }
  const checked = checkShot(shot);
  const fields = {
    handle, message: msg, page: String(page || '').slice(0, FEEDBACK_PAGE_MAX),
    sender: String(caller).slice(0, 100), userAgent: String(userAgent || '').slice(0, 200),
  };
  const send = (withShot) => fetchImpl(`https://auth.${relayBase}/__box-feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tt-cred': cred, 'x-tt-handle': handle },
    body: JSON.stringify(withShot ? { ...fields, shot: checked.shot } : fields),
    signal: AbortSignal.timeout(withShot ? 30000 : 8000),
  });
  const shotOut = (d, fallback) => {
    if (!checked) return {};
    if (!checked.ok) return { shot: false, shotReason: checked.reason };
    if (fallback) return { shot: false, shotReason: fallback };
    return d && d.shot === true ? { shot: true } : { shot: false, shotReason: String((d && d.shotReason) || 'not supported by server').slice(0, 40) };
  };
  try {
    let fallback = null;
    let r = await send(!!(checked && checked.ok));
    if (checked && checked.ok && (r.status === 413 || r.status === 400)) {
      fallback = 'not supported by server';
      r = await send(false);
    }
    if (r.status === 429) return { status: 429, body: { ok: false, error: 'too much feedback for now' }, retryAfter: r.headers.get('retry-after') || undefined };
    let d = {}; try { d = await r.json(); } catch { /* empty */ }
    if (r.status === 404) return { status: 502, body: { ok: false, error: 'feedback is not available on this server yet' } };
    if (!r.ok || !d.ok) return { status: 502, body: { ok: false, error: 'could not send' } };
    return { status: 200, body: { ok: true, ...shotOut(d, fallback) } };
  } catch {
    return { status: 502, body: { ok: false, error: 'could not send' } };
  }
}
