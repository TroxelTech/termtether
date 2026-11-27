
const WIN_OK = /^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/;
const MAX_PREV = 16;

export function winOk(t) { return WIN_OK.test(String(t || '')); }

export function createLastWinStore() {
  const byCid = new Map();
  return {
    noteSwitch(cid, from, to) {
      if (!cid || !winOk(from) || !winOk(to) || from === to) return;
      const st = byCid.get(cid);
      if (!st) {
        byCid.set(cid, { current: to, prev: [from] });
        return;
      }
      const prev = [from, ...st.prev.filter((x) => x !== from && x !== to)].slice(0, MAX_PREV);
      byCid.set(cid, { current: to, prev });
    },
    pickJump(cid, isLive, here) {
      const st = byCid.get(cid);
      if (!st || !st.prev.length) return '';
      const live = typeof isLive === 'function' ? isLive : () => true;
      const skip = winOk(here) ? String(here) : '';
      for (const t of st.prev) if (t !== skip && live(t)) return t;
      return '';
    },
    dropCid(cid) { return byCid.delete(cid); },
    retain(alive) {
      const keep = typeof alive === 'function' ? alive : () => true;
      for (const cid of [...byCid.keys()]) if (!keep(cid)) byCid.delete(cid);
      return byCid.size;
    },
    size() { return byCid.size; },
    snapshot(cid) {
      const st = byCid.get(cid);
      return st ? { current: st.current, prev: st.prev.slice() } : null;
    },
  };
}
