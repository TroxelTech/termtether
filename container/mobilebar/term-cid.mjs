
export function createTermTable() {
  const table = new Map();
  return {
    clash(cid, { inst = '', prev = '' } = {}) {
      if (!cid) return false;
      const cur = table.get(cid);
      if (!cur || !inst || !cur.inst) return false;
      if (inst === cur.inst || (prev && prev === cur.inst)) return false;
      try { return !!cur.live(); } catch { return false; }
    },
    claim(cid, closer, { inst = '', prev = '', live = () => true, peer = null, sub = '' } = {}) {
      if (!cid) return { displaced: null, stalePeer: null, release: () => false };
      const prior = table.get(cid);
      const entry = { closer, inst, live, peer, sub };
      table.set(cid, entry);
      let stalePeer = null;
      try {
        const old = prior && prior.peer;
        if (old && peer && old.pc !== peer.pc && sub && prior.sub === sub && inst && prior.inst
          && (inst === prior.inst || prev === prior.inst) && old.terms() <= 1) stalePeer = old;
      } catch { stalePeer = null; }
      return {
        displaced: prior ? prior.closer : null,
        stalePeer,
        release() { return table.get(cid) === entry && table.delete(cid); },
      };
    },
    size: () => table.size,
  };
}

export const cidConflictFrame = (cid) => JSON.stringify({ type: 'cid-conflict', cid: String(cid || '') });
