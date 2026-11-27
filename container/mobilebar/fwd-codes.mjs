import { randomBytes } from 'node:crypto';

export const CODE_TTL_MS = 60 * 1000;
export const MAX_CODES = 64;
export const CODE_RE = /^[A-Za-z0-9_-]{43}$/;

export function createCodeBook({ ttlMs = CODE_TTL_MS, max = MAX_CODES, now = Date.now, random = randomBytes } = {}) {
  const codes = new Map();
  const opening = new Set();
  const sweep = () => { const t = now(); for (const [c, v] of codes) if (v.exp <= t) codes.delete(c); };
  return {
    issue({ label, port, owner, share = false, sid = '', ttlMs: life = ttlMs }) {
      sweep();
      while (codes.size >= max) {
        let victim = null;
        for (const [c, v] of codes) if (!v.share) { victim = c; break; }
        codes.delete(victim != null ? victim : codes.keys().next().value);
      }
      const code = Buffer.from(random(32)).toString('base64url');
      const sh = share === true;
      codes.set(code, { label, port, owner, iat: Math.floor(now() / 1000), exp: now() + life, share: sh, ...(sh && sid ? { sid: String(sid) } : {}) });
      return code;
    },
    redeem(code) {
      if (typeof code !== 'string' || !CODE_RE.test(code)) return null;
      const v = codes.get(code);
      if (!v) return null;
      codes.delete(code);
      if (v.exp <= now()) return null;
      if (v.sid) opening.add(v.sid);
      return { label: v.label, port: v.port, owner: v.owner, iat: v.iat, share: v.share, ...(v.sid ? { sid: v.sid } : {}) };
    },
    forget(label) { for (const [c, v] of codes) if (v.label === label) codes.delete(c); },
    forgetShare(sid) { for (const [c, v] of codes) if (v.sid && v.sid === sid) codes.delete(c); },
    settle(sid) { opening.delete(sid); },
    shareLive(sid) {
      if (!sid) return false;
      if (opening.has(sid)) return true;
      const t = now();
      for (const v of codes.values()) if (v.sid === sid && v.exp > t) return true;
      return false;
    },
    size: () => { sweep(); return codes.size; },
  };
}
