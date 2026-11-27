
export function sessionClaims(payload, nowSec = Math.floor(Date.now() / 1000)) {
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || nowSec > payload.exp) return null;
  if (typeof payload.sub !== 'string' || !payload.sub) return null;
  if (payload.cap === 1 || payload.h != null) return null;
  if (payload.typ && payload.typ !== 'session') return null;
  return { sub: payload.sub, iat: Number(payload.iat) || 0 };
}
