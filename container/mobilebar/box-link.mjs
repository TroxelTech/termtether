
export const LINK_KEY_RE = /^[0-9a-f]{16}$/;

export function linkKey(fp) {
  const m = /^sha-256 ((?:[0-9A-F]{2}:){7}[0-9A-F]{2})/i.exec(String(fp || ''));
  return m ? m[1].replace(/:/g, '').toLowerCase() : '';
}

const TYPES = ['host', 'srflx', 'prflx', 'relay'];
export function pairTag(sel) {
  if (!sel || typeof sel !== 'object' || !sel.local || !sel.remote) return undefined;
  const lt = sel.local.type, rt = sel.remote.type, tr = String(sel.local.transportType || '');
  const proto = /^udp$/i.test(tr) ? 'udp' : (/^tcp/i.test(tr) ? 'tcp' : '');
  return TYPES.includes(lt) && TYPES.includes(rt) && proto ? `${lt}/${rt}/${proto}` : undefined;
}

export function pairTransport(sel) {
  if (!pairTag(sel)) return 'turn';
  return sel.local.type === 'relay' || sel.remote.type === 'relay' ? 'turn' : 'direct';
}
export function pcTransport(pc) {
  let sel = null;
  try { sel = pc && pc.getSelectedCandidatePair(); } catch {}
  return pairTransport(sel);
}

const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

export function createLinkBook({ max = 64 } = {}) {
  const book = new Map();
  const read = (e) => {
    if (!e.pc) return;
    let sel = null;
    try { sel = e.pc.getSelectedCandidatePair(); } catch {}
    const pair = pairTag(sel);
    if (pair) e.pair = pair;
    try { const tx = count(e.pc.bytesSent()); if (tx !== undefined && tx >= (e.tx || 0)) e.tx = tx; } catch {}
    try { const rx = count(e.pc.bytesReceived()); if (rx !== undefined && rx >= (e.rx || 0)) e.rx = rx; } catch {}
    try { const rtt = count(e.pc.rtt()); if (rtt !== undefined) e.rtt = rtt; } catch {}
  };
  const evict = () => {
    while (book.size > max) {
      let victim = null;
      for (const [k, e] of book) { if (!e.pc) { victim = k; break; } }
      book.delete(victim === null ? book.keys().next().value : victim);
    }
  };
  return {
    track(key, pc) {
      if (typeof key !== 'string' || !LINK_KEY_RE.test(key) || !pc) return;
      book.delete(key);
      book.set(key, { pc });
      evict();
    },
    sample(key) { const e = book.get(key); if (e) read(e); },
    close(key) { const e = book.get(key); if (!e || !e.pc) return; read(e); e.pc = null; },
    get(key) {
      if (typeof key !== 'string' || !LINK_KEY_RE.test(key)) return null;
      const e = book.get(key);
      if (!e) return null;
      read(e);
      return { pair: e.pair, tx: e.tx, rx: e.rx, rttMs: e.rtt, open: !!e.pc };
    },
    size: () => book.size,
  };
}

export const REAP_REASONS = ['auth-hold', 'no-ctrl-open', 'no-ctrl-auth'];
const PC_STATES = ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'];
const ICE_STATES = ['new', 'checking', 'connected', 'completed', 'failed', 'disconnected', 'closed'];
const oneOf = (v, set) => (set.includes(v) ? v : '?');
export function reapLine(reason, { pc, via, ms, ctrl } = {}) {
  let st, ice, sel = null;
  try { st = pc.state(); } catch {}
  try { ice = pc.iceState(); } catch {}
  try { sel = pc.getSelectedCandidatePair(); } catch {}
  return '[termtether/rtc] reaped an unauthenticated peer:'
    + ' reason=' + oneOf(reason, REAP_REASONS)
    + ' via=' + (via === 'fwd' ? 'fwd' : 'ui')
    + ' pc=' + oneOf(st, PC_STATES)
    + ' ice=' + oneOf(ice, ICE_STATES)
    + ' pair=' + (pairTag(sel) || '-')
    + ' ctrl=' + (ctrl ? 1 : 0)
    + ' ms=' + (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : '?');
}

export function reapNotice({ perMin = 10, now = Date.now, log = (line) => console.log(line) } = {}) {
  let winAt = -Infinity, n = 0, held = 0;
  return (line) => {
    const t = now();
    if (t - winAt >= 60000) { winAt = t; n = 0; }
    if (n >= perMin) { held++; return false; }
    n++;
    log(held ? line + ' suppressed=' + held : line);
    held = 0;
    return true;
  };
}

export const NET_BLOCKED = ['same-nat', 'path'];
export function netBlockedNotice({ perMin = 10, now = Date.now, log = (line) => console.log(line) } = {}) {
  const shown = new Set();
  const cap = reapNotice({ perMin, now, log });
  return (dev, c, line) => {
    const k = String(dev);
    if (c && c.deadStreak === 0) { shown.delete(k); return false; }
    if (!c || !NET_BLOCKED.includes(c.netBlocked) || shown.has(k)) return false;
    if (shown.size >= 64) shown.clear();
    shown.add(k);
    return cap(line());
  };
}
