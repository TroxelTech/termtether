export const MAX_FWD_PEERS = 16;
export const MAX_FWD_PER_LABEL = 2;
export const MAX_PENDING_PEERS = 8;
export const MAX_FWD_PENDING_PEERS = 8;

export const pendingCapOf = (maxPending) => Math.max(1, Math.floor(Number(maxPending)) || MAX_PENDING_PEERS);

export function createPeerBudget({
  maxUi = 32, maxPending = MAX_PENDING_PEERS, maxFwd = MAX_FWD_PEERS, perLabel = MAX_FWD_PER_LABEL,
  maxFwdPending = MAX_FWD_PENDING_PEERS, onPendingEvict = () => {}, onFwdPendingEvict = () => {},
} = {}) {
  const ui = new Set(), pending = new Set(), fwd = new Set(), fwdPending = new Set();
  const pendingCap = pendingCapOf(maxPending);
  const fwdPendingCap = pendingCapOf(maxFwdPending);
  let seq = 0;
  const evictSlot = (old) => { old.release(); try { old.evict(); } catch { /* empty */ } };
  const sameLabel = (pool, label, except) => [...pool].filter((s) => s !== except && s.label === label).sort((a, b) => a.n - b.n);
  const makeRoom = (pool, label, except) => {
    const peers = sameLabel(pool, label, except);
    while (peers.length >= perLabel) evictSlot(peers.shift());
  };
  const fwdPendingVictim = () => {
    const n = new Map();
    for (const s of fwdPending) n.set(s.label, (n.get(s.label) || 0) + 1);
    const most = Math.max(...n.values());
    for (const s of fwdPending) if (n.get(s.label) === most) return s;
    return null;
  };
  const move = (s, to) => { s.pool.delete(s); s.pool = to; to.add(s); };
  const slot = (pool, label, evict) => {
    const s = {
      n: ++seq, pool, label, evict, done: false,
      release() { if (s.done) return; s.done = true; s.pool.delete(s); },
      becomeFwd(lbl) {
        if (s.done || !lbl) return false;
        if (s.label && s.label !== lbl) return false;
        if (s.pool === fwd) return true;
        makeRoom(fwd, lbl, s);
        if (fwd.size >= maxFwd) return false;
        move(s, fwd); s.label = lbl;
        return true;
      },
      authed() {
        if (s.done || s.pool === fwd || s.pool === fwdPending) return false;
        if (s.pool === ui) return true;
        if (ui.size >= maxUi) return false;
        move(s, ui);
        return true;
      },
    };
    pool.add(s);
    return s;
  };
  return {
    admit({ via = '', label = '', evict = () => {}, authed = false } = {}) {
      if (via === 'fwd' && label) {
        makeRoom(fwdPending, label, null);
        while (fwdPending.size >= fwdPendingCap) { evictSlot(fwdPendingVictim()); try { onFwdPendingEvict(); } catch { /* empty */ } }
        return slot(fwdPending, label, evict);
      }
      if (authed) return ui.size >= maxUi ? null : slot(ui, '', evict);
      while (pending.size >= pendingCap) { evictSlot(pending.values().next().value); try { onPendingEvict(); } catch { /* empty */ } }
      return slot(pending, '', evict);
    },
    counts: () => ({ ui: ui.size, pending: pending.size, fwd: fwd.size, fwdPending: fwdPending.size }),
    caps: () => ({ ui: maxUi, pending: pendingCap, fwd: maxFwd, fwdPending: fwdPendingCap, perLabel }),
    uiSize: () => ui.size,
    pendingSize: () => pending.size,
  };
}

const unrefTimer = (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h; };
const monotonicNow = () => performance.now();

function countedNotice({ everyMs, now = monotonicNow, log, line, setTimer = unrefTimer, clearTimer = clearTimeout }) {
  let last = -Infinity, count = 0, timer = null;
  const write = (t) => {
    log(line(count, last === -Infinity ? 'first report' : `since ${Math.round(Math.max(0, t - last) / 1000)}s ago`));
    last = t; count = 0;
  };
  const flush = () => { timer = null; if (count > 0) { try { write(now()); } catch { /* empty */ } } };
  return {
    note() {
      count++;
      const t = now();
      if (t - last < everyMs) {
        if (timer === null) timer = setTimer(flush, Math.min(everyMs, Math.max(0, last + everyMs - t)));
        return false;
      }
      if (timer !== null) { clearTimer(timer); timer = null; }
      write(t);
      return true;
    },
  };
}

export function pendingSaturationNotice({ maxPending = MAX_PENDING_PEERS, pool = 'pending-peer', everyMs = 60000, now = monotonicNow, log = (line) => console.warn(line), setTimer, clearTimer } = {}) {
  const capOf = typeof maxPending === 'function' ? maxPending : () => maxPending;
  return countedNotice({
    everyMs, now, log, setTimer, clearTimer,
    line: (count, since) => `[termtether/rtc] ${pool} pool saturated: ${count} unauthenticated peer(s) evicted to admit newer offers`
      + ` (pool ${capOf()}; ${since}).`
      + ' Something is sending offers for this handle faster than they authenticate.',
  });
}

export function unknownLabelNotice({ everyMs = 60000, now = monotonicNow, log = (line) => console.warn(line), setTimer, clearTimer } = {}) {
  return countedNotice({
    everyMs, now, log, setTimer, clearTimer,
    line: (count, since) => `[termtether/rtc] ${count} forwarded-port offer(s) refused for a label this box does not forward (${since}).`
      + ' A page on a port forwarded long ago, or offers with made-up labels.',
  });
}
