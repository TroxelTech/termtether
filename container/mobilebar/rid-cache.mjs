
export const RID_MAX = 4096;

export function createRidCache({ ttl, max = RID_MAX, now = Date.now } = {}) {
  if (!(ttl > 0)) throw new Error('createRidCache: ttl must be a positive number of ms');
  if (!(max >= 1)) throw new Error('createRidCache: max must be at least 1');
  const m = new Map();
  const expired = (e, t) => t - e.ts > ttl;
  return {
    get(rid) {
      if (!rid) return null;
      const e = m.get(rid);
      if (!e) return null;
      if (expired(e, now())) { m.delete(rid); return null; }
      return e.target;
    },
    set(rid, target) {
      if (!rid || !target) return;
      const t = now();
      m.delete(rid);
      for (const [k, e] of m) { if (!expired(e, t)) break; m.delete(k); }
      m.set(rid, { target, ts: t });
      while (m.size > max) m.delete(m.keys().next().value);
    },
    get size() { return m.size; },
  };
}
