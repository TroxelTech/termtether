import { evalSub } from './authz.mjs';

export const REVOKED_WS_CODE = 4403;
export const REVOKED_WS_REASON = 'revoked';

export function revokedCtrlFrame(reason) {
  return JSON.stringify({ type: 'revoked', reason: String(reason || 'revoked') });
}

export function wsCloseFrame(code = REVOKED_WS_CODE, reason = REVOKED_WS_REASON) {
  const why = Buffer.from(String(reason), 'utf8').subarray(0, 123);
  const payload = Buffer.alloc(2 + why.length);
  payload.writeUInt16BE(code, 0);
  why.copy(payload, 2);
  return Buffer.concat([Buffer.from([0x88, payload.length]), payload]);
}

export const ROLE_CHANGED = 'role-changed';

export function createLiveSessions({ evaluate = evalSub, log = () => {}, roleOf = null } = {}) {
  const live = new Set();
  const roleChanged = (e) => {
    if (e.role === undefined || typeof roleOf !== 'function') return false;
    try { return roleOf(e.sub) !== e.role; } catch { return true; }
  };
  return {
    track({ kind = 'conn', sub, iat, role, close }) {
      const e = { kind, sub: String(sub || ''), iat: Number(iat) || 0, close };
      if (role !== undefined) e.role = role;
      live.add(e);
      return () => { live.delete(e); };
    },
    recheck(az) {
      let closed = 0;
      for (const e of [...live]) {
        let verdict = evaluate(az, e.sub, e.iat);
        if (verdict === 'ok' && roleChanged(e)) verdict = ROLE_CHANGED;
        if (verdict === 'ok') continue;
        live.delete(e);
        closed++;
        try { e.close(verdict); } catch (err) { /* empty */ }
        log(e.kind, verdict);
      }
      return closed;
    },
    size: () => live.size,
  };
}
