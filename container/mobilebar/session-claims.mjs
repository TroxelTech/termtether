
export const IAT_SKEW_SEC = 300;

export function issuedAt(payload, nowSec) {
  if (payload.iat == null) return 0;
  if (typeof payload.iat !== 'number' || !(payload.iat <= nowSec + IAT_SKEW_SEC)) return null;
  return payload.iat;
}

export function timeProblem(payload, nowSec = Math.floor(Date.now() / 1000)) {
  const p = payload || {};
  if (p.exp == null) return 'it has no exp; fix the issuer';
  for (const c of ['exp', 'iat', 'nbf']) if (p[c] != null && typeof p[c] !== 'number') return `its ${c} is not a JSON number; fix the issuer`;
  const ahead = p.iat > nowSec + IAT_SKEW_SEC ? p.iat - nowSec : p.nbf > nowSec + 60 ? p.nbf - nowSec : 0;
  return ahead ? `it is dated ${Math.round(ahead)} s ahead of this box's clock; check this box's clock (NTP), then the issuer's` : '';
}

export function badTimeLog(warn = console.warn, clock = () => performance.now()) {
  let last = -Infinity;
  return (why) => {
    if (!why || clock() - last < 60_000) return;
    last = clock();
    warn(`[termtether/auth] sign-in token REFUSED: ${why}`);
  };
}

export function sessionClaims(payload, nowSec = Math.floor(Date.now() / 1000)) {
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || nowSec > payload.exp) return null;
  if (typeof payload.sub !== 'string' || !payload.sub) return null;
  if (payload.cap === 1 || payload.h != null) return null;
  if (payload.typ && payload.typ !== 'session') return null;
  const iat = issuedAt(payload, nowSec);
  return iat === null ? null : { sub: payload.sub, iat };
}
