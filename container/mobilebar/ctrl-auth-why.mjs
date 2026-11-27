
import { evalSub } from './authz.mjs';

export const CTRL_AUTH_WHY = Object.freeze(['token', 'not-allowed', 'revoked-before', 'revoked-sub', 'suspended', 'superseded']);
const WHY = new Set(CTRL_AUTH_WHY);

export const isCtrlAuthWhy = (w) => typeof w === 'string' && WHY.has(w);

export function ctrlRefusalWhy(az, s) {
  if (!s || !s.sub) return 'token';
  const asCaller = az ? evalSub({ ...az, active: true, superseded: false }, s.sub, s.iat) : 'not-allowed';
  if (asCaller === 'not-allowed' || asCaller === 'empty') return 'not-allowed';
  const verdict = evalSub(az, s.sub, s.iat);
  if (verdict === 'ok') return 'token';
  return isCtrlAuthWhy(verdict) ? verdict : 'not-allowed';
}
