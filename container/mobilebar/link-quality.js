(function () {

const Q_MS = 60000;
const Q_MAX = 1e9;
const SLOW_ECHO_MS = 500;
const SLOW_RTT_MS = 400;
const SLOW_HOLD_MS = 10000;
const RTT_EDGES = Object.freeze([50, 100, 200, 400, 800, 1600]);
const LONG_BUSY_MS = 1000;

const Q_KEYS = ['rttMs', 'outBps', 'conRq', 'conRs', 'pktTx', 'pktRx', 'pktLost', 'beatMs', 'echoP50', 'echoP95', 'echoMax', 'longN', 'longMax', 'writeMs', 'stallMs', 'pageAgeMin', 'selfMs'];
const BP_KEYS = ['bpN', 'bpMs', 'bpPeak', 'bpMin'];
const GAUGES = ['rttMs', 'outBps'];
const DELTAS = ['conRq', 'conRs', 'pktTx', 'pktRx', 'pktLost'];
const LOSS_KEYS = ['z', 'u1', 'u5', 'u10', 'hi'];
const CLASSES = ['direct', 'turn'];
const SLOW_LABELS = [
  ['rttMs', 'RTT'], ['echoP50', 'echo p50'], ['echoP95', 'echo p95'], ['echoMax', 'echo max'],
  ['beatMs', 'heartbeat'], ['outBps', 'out'], ['pktLost', 'lost'], ['pktRx', 'rx'],
  ['longN', 'long tasks'], ['longMax', 'long max'], ['writeMs', 'write'], ['stallMs', 'stall'],
];

function qNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > Q_MAX) return undefined;
  return v;
}

function finiteNonNeg(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function qRecord(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return undefined;
  const out = {};
  let any = false;
  for (let i = 0; i < Q_KEYS.length; i++) {
    const n = qNum(src[Q_KEYS[i]]);
    if (n === undefined) continue;
    out[Q_KEYS[i]] = n;
    any = true;
  }
  return any ? out : undefined;
}

function qualityCols(q, bp) {
  let s = '';
  if (q && typeof q === 'object' && !Array.isArray(q)) {
    for (let i = 0; i < Q_KEYS.length; i++) {
      const n = qNum(q[Q_KEYS[i]]);
      if (n === undefined) continue;
      s += ' ' + Q_KEYS[i] + '=' + Math.round(n);
    }
  }
  if (bp && typeof bp === 'object' && !Array.isArray(bp)) {
    for (let i = 0; i < BP_KEYS.length; i++) {
      const n = qNum(bp[BP_KEYS[i]]);
      if (n === undefined) continue;
      s += ' ' + BP_KEYS[i] + '=' + Math.round(n);
    }
  }
  return s;
}

function readPairStats(records) {
  const list = [];
  if (records && typeof records.forEach === 'function') records.forEach((r) => { list.push(r); });
  else if (Array.isArray(records)) {
    for (let i = 0; i < records.length; i++) list.push(records[i]);
  }
  let selId = null;
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (r && r.type === 'transport' && r.selectedCandidatePairId) selId = r.selectedCandidatePairId;
  }
  let pair = null;
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (!r || r.type !== 'candidate-pair') continue;
    const hit = selId ? r.id === selId : !!(r.selected || (r.nominated && r.state === 'succeeded'));
    if (!hit) continue;
    pair = r;
    if (selId || r.selected) break;
  }
  const snap = {};
  if (pair) {
    const rtt = finiteNonNeg(pair.currentRoundTripTime);
    if (rtt !== undefined) snap.rttMs = rtt * 1000;
    const out = finiteNonNeg(pair.availableOutgoingBitrate);
    if (out !== undefined) snap.outBps = out;
    const rq = pair.consentRequestsSent != null ? pair.consentRequestsSent : pair.requestsSent;
    const conRq = finiteNonNeg(rq);
    const conRs = finiteNonNeg(pair.responsesReceived);
    if (conRq !== undefined) snap.conRq = conRq;
    if (conRs !== undefined) snap.conRs = conRs;
  }
  let pktTx = 0, pktRx = 0, pktLost = 0, txN = 0, rxN = 0, lostN = 0;
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    if (!r) continue;
    if (r.type === 'transport') {
      const tx = finiteNonNeg(r.packetsSent);
      const rx = finiteNonNeg(r.packetsReceived);
      if (tx !== undefined) { pktTx += tx; txN++; }
      if (rx !== undefined) { pktRx += rx; rxN++; }
    }
    if (r.type === 'inbound-rtp') {
      const lost = finiteNonNeg(r.packetsLost);
      if (lost !== undefined) { pktLost += lost; lostN++; }
    }
  }
  if (txN) snap.pktTx = pktTx;
  if (rxN) snap.pktRx = pktRx;
  if (lostN) snap.pktLost = pktLost;
  return snap;
}

function deltaStats(prev, snap) {
  const out = {};
  if (!snap || typeof snap !== 'object') return out;
  for (let i = 0; i < GAUGES.length; i++) {
    const n = finiteNonNeg(snap[GAUGES[i]]);
    if (n !== undefined) out[GAUGES[i]] = n;
  }
  if (!prev || typeof prev !== 'object') return out;
  for (let i = 0; i < DELTAS.length; i++) {
    const cur = finiteNonNeg(snap[DELTAS[i]]);
    const was = finiteNonNeg(prev[DELTAS[i]]);
    if (cur === undefined || was === undefined) continue;
    const d = cur - was;
    if (d < 0) continue;
    out[DELTAS[i]] = d;
  }
  return out;
}

function pct(xs, p) {
  const i = Math.ceil(p * xs.length) - 1;
  return xs[Math.max(0, Math.min(xs.length - 1, i))];
}

function createEcho() {
  const open = [];
  const closed = [];
  function dropStale(now) {
    const lim = now - 30000;
    while (open.length && open[0].t < lim) open.shift();
  }
  function pruneClosed(now) {
    const lim = now - 60000;
    let i = 0;
    while (i < closed.length && closed[i].t < lim) i++;
    if (i) closed.splice(0, i);
    if (closed.length > 256) closed.splice(0, closed.length - 256);
  }
  return {
    stamp(now) {
      if (typeof now !== 'number' || !Number.isFinite(now)) return;
      dropStale(now);
      if (open.length >= 64) open.shift();
      open.push({ t: now });
    },
    close(now) {
      if (typeof now !== 'number' || !Number.isFinite(now)) return;
      dropStale(now);
      if (!open.length) return;
      const s = open[0];
      open.length = 0;
      const ms = now - s.t;
      if (ms < 0 || ms > 60000) return;
      closed.push({ t: now, ms });
      pruneClosed(now);
      return ms;
    },
    summary(now) {
      const t = typeof now === 'number' && Number.isFinite(now) ? now : 0;
      pruneClosed(t);
      const lim = t - 60000;
      const xs = [];
      for (let i = 0; i < closed.length; i++) if (closed[i].t >= lim) xs.push(closed[i].ms);
      if (!xs.length) return null;
      xs.sort((a, b) => a - b);
      return { p50: pct(xs, 0.5), p95: pct(xs, 0.95), max: xs[xs.length - 1], n: xs.length };
    },
    take(now) {
      const s = this.summary(now);
      closed.length = 0;
      return s;
    },
    reset() { open.length = 0; closed.length = 0; },
  };
}

function createLongtasks() {
  let n = 0, max = 0, lastAt = null;
  return {
    note(ms, at) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > Q_MAX) return;
      n++;
      if (ms > max) max = ms;
      if (typeof at === 'number' && Number.isFinite(at)) lastAt = at;
    },
    recent(now) {
      return lastAt != null && typeof now === 'number' && now - lastAt < LONG_BUSY_MS;
    },
    take() {
      if (!n) return null;
      const out = { n, max };
      n = 0; max = 0;
      return out;
    },
  };
}

function createWrites() {
  let max = null;
  return {
    note(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > Q_MAX) return;
      if (max == null || ms > max) max = ms;
    },
    take() {
      if (max == null) return null;
      const out = { max };
      max = null;
      return out;
    },
  };
}

function createBeats() {
  let last = null;
  return {
    note(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > 60000) return;
      last = ms;
    },
    take() {
      if (last == null) return null;
      const out = { ms: last };
      last = null;
      return out;
    },
  };
}

function createQualitySampler({ every, stop, onSample, ms = Q_MS } = {}) {
  let timer = null;
  let isConn = false;
  let isVis = false;
  let isOn = true;
  function arm() {
    const want = isConn && isVis && isOn;
    if (want && timer == null) timer = every(() => { try { onSample(); } catch (e) {} }, ms);
    else if (!want && timer != null) { stop(timer); timer = null; }
  }
  return {
    connected(v) { isConn = !!v; arm(); },
    visible(v) { isVis = !!v; arm(); },
    enabled(v) { isOn = !!v; arm(); },
    healed() { if (isConn && isVis && isOn) { try { onSample(); } catch (e) {} } },
    stop() { isConn = false; isVis = false; if (timer != null) { stop(timer); timer = null; } },
  };
}

function slowText(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms >= 1000) return (Math.round(ms / 100) / 10).toFixed(1) + ' s';
  return Math.round(ms) + ' ms';
}

function slowDetail(q) {
  if (!q || typeof q !== 'object') return '';
  const lines = [];
  for (let i = 0; i < SLOW_LABELS.length; i++) {
    const n = qNum(q[SLOW_LABELS[i][0]]);
    if (n === undefined) continue;
    const shown = SLOW_LABELS[i][0] === 'outBps' || SLOW_LABELS[i][0] === 'pktLost' || SLOW_LABELS[i][0] === 'pktRx' || SLOW_LABELS[i][0] === 'longN'
      ? String(Math.round(n)) : slowText(n);
    lines.push(SLOW_LABELS[i][1] + ' ' + shown);
  }
  return lines.join('\n');
}

function slowWorst(sample) {
  if (!sample || typeof sample !== 'object') return null;
  let worst = 0;
  let hot = false;
  if (typeof sample.echoP95 === 'number' && sample.echoP95 > SLOW_ECHO_MS) { hot = true; if (sample.echoP95 > worst) worst = sample.echoP95; }
  if (typeof sample.rttMs === 'number' && sample.rttMs > SLOW_RTT_MS) { hot = true; if (sample.rttMs > worst) worst = sample.rttMs; }
  return hot ? worst : null;
}

function slowStep(state, sample, now) {
  const prev = state && typeof state.since === 'number' ? state.since : null;
  const worst = slowWorst(sample);
  const since = worst == null ? null : (prev == null ? now : prev);
  const show = since != null && (now - since) >= SLOW_HOLD_MS;
  return { since, show, text: show ? ('Slow connection · ' + slowText(worst)) : '', detail: slowDetail(sample) };
}

const SLOW_STALE_MS = 20000;

function createSlow() {
  let since = null;
  let last = null;
  let lastAt = null;
  return {
    note(sample, now) {
      last = sample;
      lastAt = now;
      const r = slowStep({ since }, sample, now);
      since = r.since;
      return r;
    },
    view(now, visible) {
      if (!visible) return { since, show: false, text: '', detail: last ? slowDetail(last) : '' };
      if (lastAt != null && typeof now === 'number' && now - lastAt > SLOW_STALE_MS) {
        since = null; last = null; lastAt = null;
        return { since: null, show: false, text: '', detail: '' };
      }
      const r = slowStep({ since }, last, now);
      since = r.since;
      return r;
    },
  };
}

function bucketKey(ms) {
  for (let i = 0; i < RTT_EDGES.length; i++) if (ms <= RTT_EDGES[i]) return String(RTT_EDGES[i]);
  return 'max';
}

function bucketKeys() {
  const keys = [];
  for (let i = 0; i < RTT_EDGES.length; i++) keys.push(String(RTT_EDGES[i]));
  keys.push('max');
  return keys;
}

function freshBuckets() {
  const o = {};
  const keys = bucketKeys();
  for (let i = 0; i < keys.length; i++) o[keys[i]] = 0;
  return o;
}

function freshLoss() {
  const o = {};
  for (let i = 0; i < LOSS_KEYS.length; i++) o[LOSS_KEYS[i]] = 0;
  return o;
}

function freshSide() {
  const stall = freshBuckets();
  stall.n = 0;
  return { rtt: freshBuckets(), echo: freshBuckets(), loss: freshLoss(), stall };
}

function emptyLinkQ() {
  return { direct: freshSide(), turn: freshSide() };
}

function lossKey(lost, rx) {
  const l = typeof lost === 'number' && lost > 0 ? lost : 0;
  const r = typeof rx === 'number' && rx > 0 ? rx : 0;
  if (!(l > 0) || !((l + r) > 0)) return 'z';
  const ratio = l / (l + r);
  if (ratio < 0.01) return 'u1';
  if (ratio < 0.05) return 'u5';
  if (ratio < 0.10) return 'u10';
  return 'hi';
}

function copyCounts(dst, src, keys) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return;
  for (let i = 0; i < keys.length; i++) {
    const n = qNum(src[keys[i]]);
    if (n !== undefined) dst[keys[i]] = Math.round(n);
  }
}

function boundLinkQ(raw) {
  const out = emptyLinkQ();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const bk = bucketKeys();
  const sk = bk.concat(['n']);
  for (let i = 0; i < CLASSES.length; i++) {
    const side = raw[CLASSES[i]];
    if (!side || typeof side !== 'object' || Array.isArray(side)) continue;
    copyCounts(out[CLASSES[i]].rtt, side.rtt, bk);
    copyCounts(out[CLASSES[i]].echo, side.echo, bk);
    copyCounts(out[CLASSES[i]].loss, side.loss, LOSS_KEYS);
    copyCounts(out[CLASSES[i]].stall, side.stall, sk);
  }
  return out;
}

function noteLinkQ(book, sel, q) {
  if (!book || (sel !== 'direct' && sel !== 'turn')) return;
  if (!book.linkQ || typeof book.linkQ !== 'object' || !book.linkQ[sel] || !book.linkQ[sel].rtt) book.linkQ = emptyLinkQ();
  const side = book.linkQ[sel];
  if (!q || typeof q !== 'object' || Array.isArray(q)) return;
  const rtt = qNum(q.rttMs);
  if (rtt !== undefined) side.rtt[bucketKey(rtt)]++;
  const echo = qNum(q.echoP95);
  if (echo !== undefined) side.echo[bucketKey(echo)]++;
  const lost = qNum(q.pktLost);
  if (lost !== undefined) side.loss[lossKey(lost, qNum(q.pktRx) || 0)]++;
  const stall = qNum(q.stallMs);
  if (stall !== undefined) {
    side.stall.n++;
    side.stall[bucketKey(stall)]++;
  }
}

const BRK_TICKS = 64;
const BRK_WIN = 6;
const BRK_HOT = 4;
const BRK_WARM_MS = 30000;
const BRK_LAG_MS = 1000;
const BRK_LONG_MS = 1000;
const BRK_WRITE_MS = 500;
const BRK_BEAT_MS = 2000;
const BRK_ECHO_MS = 2000;
const BRK_REPORT_MAX = 8192;
const BRK_PAUSE_MS = 24 * 60 * 60 * 1000;
const BRK_QN = 10;
const BRK_OK_BEAT_MS = 400;
const BRK_COLS = Object.freeze(['lagMs', 'beatMs', 'longN', 'longMax', 'writeMax', 'echoMax', 'up', 'selfMs']);
const BRK_WHYS = Object.freeze(['cpu', 'net', 'both']);
const BRK_KEY = 'tt.tbrk.';
const BRK_REP_KEY = 'tt.tbrk.rep.';

function brkHot(t) {
  if (!t || t.up !== 1) return 0;
  let w = 0;
  if (t.lagMs >= BRK_LAG_MS || t.longMax >= BRK_LONG_MS || t.writeMax >= BRK_WRITE_MS) w |= 1;
  if (t.beatMs >= BRK_BEAT_MS) w |= 2;
  else if (t.echoMax >= BRK_ECHO_MS && (w || t.beatMs >= BRK_OK_BEAT_MS)) w |= 2;
  return w;
}

function brkState(now) { return brkReset({ w: new Array(BRK_WIN).fill(0) }, now); }
function brkReset(st, now) { st.w.fill(0); st.i = 0; st.n = 0; st.warm = now; return st; }

function brkStep(st, tick, now) {
  st.w[st.i] = brkHot(tick);
  st.i = (st.i + 1) % BRK_WIN;
  if (st.n < BRK_WIN) st.n++;
  if (st.n < BRK_WIN || now - st.warm < BRK_WARM_MS) return null;
  let hot = 0, bits = 0;
  for (let k = 0; k < BRK_WIN; k++) if (st.w[k]) { hot++; bits |= st.w[k]; }
  if (hot < BRK_HOT) return null;
  return bits === 3 ? 'both' : (bits === 1 ? 'cpu' : 'net');
}

function createBrkRing(size) {
  const cap = size || BRK_TICKS;
  const cols = [];
  for (let c = 0; c < BRK_COLS.length; c++) cols.push(new Float64Array(cap));
  let at = 0, n = 0;
  return {
    push(t) {
      for (let c = 0; c < BRK_COLS.length; c++) {
        const v = t[BRK_COLS[c]];
        cols[c][at] = typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, Q_MAX) : 0;
      }
      at = (at + 1) % cap;
      if (n < cap) n++;
    },
    clear() { at = 0; n = 0; },
    size: () => n,
    snap() {
      const out = {};
      for (let c = 0; c < BRK_COLS.length; c++) {
        const a = [];
        for (let k = n; k > 0; k--) a.push(Math.round(cols[c][(at - k + cap) % cap]));
        out[BRK_COLS[c]] = a;
      }
      return out;
    },
  };
}

function brkReport(o) {
  const cols = o.cols || {};
  const rep = { v: 1, phase: 'trip', why: o.why, at: o.at, until: o.until, cols, rows: (cols.lagMs || []).length, q: o.q || [], more: 0, dev: o.dev || '' };
  while (JSON.stringify(rep).length > BRK_REPORT_MAX && (rep.rows > 0 || rep.q.length)) {
    if (rep.rows > 0) { for (let c = 0; c < BRK_COLS.length; c++) if (cols[BRK_COLS[c]]) cols[BRK_COLS[c]].shift(); rep.rows--; }
    else rep.q.shift();
  }
  return rep;
}

function createTelemetryGate() {
  let userOn = false;
  let paused = false;
  let was = false;
  const subs = [];
  const userSubs = [];
  function emit() {
    const on = userOn && !paused;
    if (on === was) return;
    was = on;
    for (let i = 0; i < subs.length; i++) { try { subs[i](on); } catch (e) {} }
  }
  return {
    on: () => userOn && !paused,
    userOn: () => userOn,
    paused: () => paused,
    setUser(v) {
      userOn = v === true;
      for (let i = 0; i < userSubs.length; i++) { try { userSubs[i](userOn); } catch (e) {} }
      emit();
    },
    subUser(fn) { if (typeof fn === 'function') userSubs.push(fn); },
    setPaused(v) { paused = v === true; emit(); },
    sub(fn) {
      if (typeof fn !== 'function') return;
      subs.push(fn);
      try { fn(userOn && !paused); } catch (e) {}
    },
  };
}

function createBreakerCore(gate, acc) {
  const ring = createBrkRing(BRK_TICKS);
  const st = brkState(0);
  const tk = { lagMs: 0, beatMs: 0, longN: 0, longMax: 0, writeMax: 0, echoMax: 0, up: 0, selfMs: 0 };
  const qs = new Array(BRK_QN).fill(null);
  const okBeats = [Infinity, Infinity, Infinity];
  let qi = 0, bi = 0, io = null, pause = null, pending = null, tried = false, wasHidden = false, perfNow = 0;
  const load = (k) => { try { return io.store.get(k); } catch (e) { return null; } };
  const save = (k, v) => { try { io.store.set(k, v); } catch (e) {} };
  const drop = (k) => { try { io.store.del(k); } catch (e) {} };
  const clearAcc = () => { acc.longN = 0; acc.longMax = 0; acc.writeMax = 0; acc.echoMax = 0; acc.beatMs = 0; acc.selfMs = 0; };
  function resume() {
    pause = null;
    drop(BRK_KEY);
    brkReset(st, perfNow);
    gate.setPaused(false);
  }
  function check() { if (pause && io && io.wall() >= pause.until) resume(); }
  gate.subUser((on) => {
    if (on) return;
    ring.clear(); qs.fill(null); qi = 0; pending = null; pause = null;
    if (io) { drop(BRK_KEY); drop(BRK_REP_KEY); }
    gate.setPaused(false);
  });
  gate.sub((on) => { if (on) brkReset(st, perfNow); });
  function trip(why) {
    const at = io.wall();
    const until = at + BRK_PAUSE_MS;
    const q = [];
    for (let k = BRK_QN; k > 0; k--) { const r = qs[(qi - k + BRK_QN) % BRK_QN]; if (r) q.push(r); }
    let dev = '';
    try { dev = String(io.dev() || ''); } catch (e) {}
    if (pending) pending.more = (pending.more | 0) + 1;
    else pending = brkReport({ why, at, until, cols: ring.snap(), q, dev });
    save(BRK_REP_KEY, pending);
    pause = { v: 1, at, until, why };
    save(BRK_KEY, pause);
    ring.clear(); qs.fill(null); qi = 0;
    gate.setPaused(true);
  }
  function deliver(linkOk) {
    if (!pending || tried || !gate.userOn() || !linkOk) return;
    for (let k = 0; k < 3; k++) if (!(okBeats[k] < BRK_OK_BEAT_MS)) return;
    tried = true;
    const rep = pending;
    const go = () => {
      try {
        const p = io.post(rep);
        if (p && typeof p.then === 'function') p.then((ok) => { if (ok === true && pending === rep) { pending = null; drop(BRK_REP_KEY); } }, () => {});
      } catch (e) {}
    };
    try { io.idle(go); } catch (e) { go(); }
  }
  return {
    start(o) {
      io = o;
      const now = io.wall();
      const p = load(BRK_KEY);
      if (p && typeof p.until === 'number' && typeof p.at === 'number' && Number.isFinite(p.until)) {
        const until = Math.min(p.until, now + BRK_PAUSE_MS);
        if (now < until) {
          pause = { v: 1, at: p.at, until, why: BRK_WHYS.indexOf(p.why) >= 0 ? p.why : 'both' };
          if (until !== p.until) save(BRK_KEY, pause);
          gate.setPaused(true);
        } else drop(BRK_KEY);
      }
      const r = load(BRK_REP_KEY);
      if (r && typeof r === 'object' && r.phase === 'trip' && r.v === 1) pending = r;
    },
    attach(now) { perfNow = now; brkReset(st, now); },
    check,
    hidden() { wasHidden = true; },
    beat(ms) {
      if (typeof ms !== 'number' || !(ms >= 0)) return;
      if (ms > acc.beatMs) acc.beatMs = ms;
      okBeats[bi] = ms; bi = (bi + 1) % 3;
    },
    q(rec) { const r = qRecord(rec); if (r) { qs[qi] = r; qi = (qi + 1) % BRK_QN; } },
    tick(env, now) {
      perfNow = now;
      if (!io) { clearAcc(); return; }
      check();
      const vis = !(env && env.hidden);
      const up = !!(env && env.up);
      tk.lagMs = env && env.lagMs > 0 ? env.lagMs : 0;
      tk.beatMs = Math.max(acc.beatMs, env && env.pingAge > 0 ? env.pingAge : 0);
      tk.longN = acc.longN; tk.longMax = acc.longMax; tk.writeMax = acc.writeMax; tk.echoMax = acc.echoMax;
      tk.up = up ? 1 : 0; tk.selfMs = acc.selfMs;
      clearAcc();
      deliver(up && vis);
      if (!vis) { wasHidden = true; return null; }
      if (wasHidden) { wasHidden = false; brkReset(st, now); return null; }
      if (!gate.on()) return null;
      ring.push(tk);
      const why = brkStep(st, tk, now);
      if (why) trip(why);
      return why;
    },
    paused: () => (pause ? { at: pause.at, until: pause.until, why: pause.why } : null),
    pending: () => pending,
    ringSize: () => ring.size(),
  };
}

function createLinkQuality() {
  const echo = createEcho();
  const longs = createLongtasks();
  const writes = createWrites();
  const beats = createBeats();
  const slow = createSlow();
  const gate = createTelemetryGate();
  gate.sub((on) => { if (!on) { echo.reset(); longs.take(); writes.take(); } });
  const acc = { longN: 0, longMax: 0, writeMax: 0, echoMax: 0, beatMs: 0, selfMs: 0 };
  const brk = createBreakerCore(gate, acc);
  const slowSubs = [];
  return {
    gate,
    brk,
    stampEcho: (t) => { if (gate.on()) echo.stamp(t); },
    closeEcho: (t) => {
      if (!gate.on()) return;
      const ms = echo.close(t);
      if (typeof ms === 'number' && ms > acc.echoMax) acc.echoMax = ms;
    },
    echoView: (t) => echo.summary(t),
    takeEcho: (t) => echo.take(t),
    noteLong: (ms, at) => {
      longs.note(ms, at);
      if (typeof ms === 'number' && ms >= 0) { acc.longN++; if (ms > acc.longMax) acc.longMax = ms; }
    },
    longRecent: (now) => longs.recent(now),
    takeLong: () => longs.take(),
    noteWrite: (ms) => { writes.note(ms); if (typeof ms === 'number' && ms > acc.writeMax) acc.writeMax = ms; },
    noteSelf: (ms) => { if (typeof ms === 'number' && ms > 0 && ms < Q_MAX) acc.selfMs += ms; },
    takeWrite: () => writes.take(),
    noteBeat: (ms) => { beats.note(ms); brk.beat(ms); },
    takeBeat: () => beats.take(),
    noteSlow: (sample, now) => {
      const r = slow.note(sample, now);
      for (let i = 0; i < slowSubs.length; i++) { try { slowSubs[i](r); } catch (e) {} }
      return r;
    },
    onSlow: (fn) => { if (typeof fn === 'function') slowSubs.push(fn); },
    slowView: (now, visible) => slow.view(now, visible),
    readPairStats, deltaStats, createQualitySampler, slowStep, slowText, slowDetail, qRecord, qualityCols,
    bucketKey, emptyLinkQ, lossKey, noteLinkQ, boundLinkQ, qNum,
    Q_MS, SLOW_ECHO_MS, SLOW_RTT_MS, SLOW_HOLD_MS, SLOW_STALE_MS,
  };
}

  try { window.__ttLinkQ = createLinkQuality(); } catch (e) {}
  try {
    var Q = window.__ttLinkQ;
    var obs = null, observing = false, buffered = true;
    Q.observeLong = function (on) {
      try {
        if (!on) { if (obs && observing) obs.disconnect(); observing = false; return; }
        if (observing || typeof PerformanceObserver !== "function") return;
        if (!obs) {
          obs = new PerformanceObserver(function (list) {
            var es = list.getEntries();
            for (var i = 0; i < es.length; i++) {
              try { Q.noteLong(es[i].duration, es[i].startTime + es[i].duration); } catch (e2) {}
            }
          });
        }
        obs.observe({ type: "longtask", buffered: buffered });
        buffered = false;
        observing = true;
      } catch (e) {}
    };
    Q.gate.sub(Q.observeLong);
  } catch (e) {}
})();
