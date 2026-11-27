
const RETRY_MAX_SEC = 24 * 3600;

export function parseRetryAfter(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > RETRY_MAX_SEC) return null;
  return Math.ceil(n);
}

export function retryPhrase(sec) {
  if (sec == null) return null;
  if (sec < 90) return `${Math.max(1, sec)} second${Math.max(1, sec) === 1 ? '' : 's'}`;
  const min = Math.ceil(sec / 60);
  return `${min} minute${min === 1 ? '' : 's'}`;
}

export function revokeAllOutcome(status, retryAfter, appHost) {
  if (status === 403) {
    const manage = appHost ? ` (manage devices at ${appHost})` : '';
    return {
      status: 403,
      code: 'superseded',
      error: `this box was replaced by a newer enrolment — sign out all from the box that is currently live${manage}`,
    };
  }
  if (status === 429) {
    const sec = parseRetryAfter(retryAfter);
    const when = retryPhrase(sec);
    const out = {
      status: 429,
      code: 'throttled',
      error: when
        ? `already signed out everyone recently — try again in ${when}`
        : 'already signed out everyone recently — try again later',
    };
    if (sec != null) out.retryAfterSec = sec;
    return out;
  }
  return { status: 502, code: 'failed', error: 'could not sign out' };
}
