(function () {
  "use strict";
  if (typeof window === "undefined" || window.__ttQSwitch) return;


const STALL_N = 3;
const STALL_MS = 5 * 60 * 1000;
const RTT_P95 = 1500;
const RTT_HOLD = 60 * 1000;
const COMPARE_MS = 30 * 1000;
const REMEMBER_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_MS = 10 * 60 * 1000;
const RTT_MIN_N = 6;
const RTT_SLOW_N = 2;
const CMP_MIN_N = 4;
const RTT_GAIN_MS = 100;
const RTT_GAIN = 0.8;
const STORE_KEY = 'termtether.qswitch';
const NET_CAP = 8;
const QSWITCH = ['relay', 'direct'];
const QREASON = ['stalls', 'rtt', 'fewer-stalls', 'lower-rtt', 'not-better', 'remembered', 'netchange', 'race-failed', 'tcp443', 'tcptls', 'no-tcp443'];

const WIFI_NOTICE = 'Using relay (Wi-Fi blocking direct)';
const CELL_NOTICE = 'Using relay (this network blocking direct)';

function finite(t, fallback) {
  return typeof t === 'number' && Number.isFinite(t) ? t : fallback;
}

function netId(k) {
  return typeof k === 'string' && /^[0-9a-f]{4}$/.test(k) ? k : '';
}

function toHex(bytes) {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

const SALT_RE = /^[0-9a-f]{32}$/;

function blank() {
  return { v: 2, salt: toHex(crypto.getRandomValues(new Uint8Array(16))), nets: {} };
}

function publicV4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return false;
  const a = o[0], b = o[1];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return true;
}

function p95(samples) {
  const xs = [];
  for (const n of samples || []) if (typeof n === 'number' && Number.isFinite(n)) xs.push(n);
  if (!xs.length) return null;
  xs.sort((a, b) => a - b);
  return xs[Math.max(0, Math.ceil(0.95 * xs.length) - 1)];
}

async function networkHash(ip, type, salt) {
  if (!publicV4(ip) || !SALT_RE.test(salt)) return '';
  const buf = new TextEncoder().encode(salt + '|' + String(ip) + '|' + String(type || ''));
  const dig = await crypto.subtle.digest('SHA-256', buf);
  return toHex(new Uint8Array(dig)).slice(0, 4);
}

function turnUrls(cfg) {
  const out = [];
  for (const s of (cfg && cfg.iceServers) || []) {
    for (const u of [].concat(s.urls || [])) {
      const url = String(u);
      if (/^turns?:/i.test(url)) out.push({ url, username: s.username, credential: s.credential });
    }
  }
  return out;
}

function portOf(url) {
  const m = /:(\d+)(?:\?|$)/.exec(url);
  return m ? Number(m[1]) : 0;
}

function tcpish(url) {
  return /transport=tcp/i.test(url) || /^turns:/i.test(url);
}

function relayPlan(cfg) {
  const all = turnUrls(cfg);
  const urls443 = all.filter((x) => portOf(x.url) === 443 && tcpish(x.url)).map((x) => x.url);
  const tlsUrls = all.filter((x) => tcpish(x.url) && portOf(x.url) !== 443).map((x) => x.url);
  return { offered443: urls443.length > 0, urls443, tlsUrls };
}

function sanitizeIce(json) {
  const list = json && Array.isArray(json.iceServers) ? json.iceServers : [];
  const iceServers = [];
  for (const s of list) {
    if (iceServers.length >= 8) break;
    if (!s || typeof s !== 'object') continue;
    const urls = [].concat(s.urls == null ? [] : s.urls)
      .filter((u) => typeof u === 'string' && /^(stun|turn|turns):/i.test(u)).slice(0, 8);
    if (!urls.length) continue;
    const n = { urls };
    if (typeof s.username === 'string') n.username = s.username;
    if (typeof s.credential === 'string') n.credential = s.credential;
    iceServers.push(n);
  }
  return iceServers.length ? { iceServers } : null;
}

function iceFor(cfg, proto) {
  cfg = sanitizeIce(cfg);
  if (!cfg || !turnUrls(cfg).length) return null;
  if (!proto || proto === 'udp') return { iceServers: cfg.iceServers, iceTransportPolicy: 'relay' };
  const want = proto === 'tcp443'
    ? (url) => portOf(url) === 443 && tcpish(url)
    : (url) => tcpish(url) && portOf(url) !== 443;
  const iceServers = [];
  for (const s of cfg.iceServers || []) {
    const urls = [].concat(s.urls || []).map(String).filter(want);
    if (!urls.length) continue;
    const n = { urls };
    if (s.username != null) n.username = s.username;
    if (s.credential != null) n.credential = s.credential;
    iceServers.push(n);
  }
  if (!iceServers.length) return null;
  return { iceServers, iceTransportPolicy: 'relay' };
}

function clean(raw, t) {
  const out = blank();
  if (!raw || raw.v !== 2 || !SALT_RE.test(String(raw.salt)) || !raw.nets || typeof raw.nets !== 'object') return out;
  out.salt = raw.salt;
  const rows = [];
  for (const k of Object.keys(raw.nets)) {
    const id = netId(k);
    const row = raw.nets[k];
    if (!id || !row || row.pick !== 'relay') continue;
    if (row.proto !== 'udp' && row.proto !== 'tcp443' && row.proto !== 'tcptls') continue;
    if (typeof row.at !== 'number' || !Number.isFinite(row.at)) continue;
    if (row.at > t || t - row.at >= REMEMBER_MS) continue;
    rows.push([id, { pick: 'relay', proto: row.proto, at: row.at }]);
  }
  rows.sort((a, b) => b[1].at - a[1].at);
  for (const [id, row] of rows.slice(0, NET_CAP)) out.nets[id] = row;
  return out;
}

function better(liveStalls, altStalls, liveRtt, altRtt) {
  let higher = false, lower = false;
  if (liveRtt.length && altRtt.length) {
    const lp = p95(liveRtt), ap = p95(altRtt);
    higher = ap > lp;
    lower = liveRtt.length >= CMP_MIN_N && altRtt.length >= CMP_MIN_N &&
      lp - ap >= RTT_GAIN_MS && ap <= lp * RTT_GAIN;
  }
  if (altStalls > liveStalls || higher) return null;
  if (altStalls < liveStalls) return 'fewer-stalls';
  if (lower) return 'lower-rtt';
  return null;
}

function directWorse(liveStalls, altStalls, liveRtt, altRtt) {
  if (altStalls > liveStalls) return true;
  if (liveRtt.length < CMP_MIN_N || altRtt.length < CMP_MIN_N) return false;
  const lp = p95(liveRtt), ap = p95(altRtt);
  return ap - lp >= RTT_GAIN_MS && lp <= ap * RTT_GAIN;
}

function createQualitySwitch(opts) {
  const o = opts || {};
  const clock = typeof o.now === 'function' ? o.now : () => Date.now();
  const schedule = typeof o.schedule === 'function' ? o.schedule : null;
  const cancel = typeof o.cancel === 'function' ? o.cancel : null;
  const load = typeof o.load === 'function' ? o.load : null;
  const save = typeof o.save === 'function' ? o.save : null;
  let onV = typeof o.onVerdict === 'function' ? o.onVerdict : null;
  let book;
  try {
    const raw = load ? load() : null;
    book = clean(raw, clock());
    if (save && raw && JSON.stringify(raw) !== JSON.stringify(book)) save(book);
  } catch (e) { book = blank(); }

  let key = '';
  let netType = '';
  let live = 'direct';
  let proto = '';
  let stalls = [];
  let rtt = [];
  let coolUntil = 0;
  let comparing = null;
  let racing = false;
  let decision = null;
  let tcpBlocked = false;
  let tcpAsked = false;
  const tried = Object.create(null);

  function persist() { try { if (save) save(book); } catch (e) {} }

  function setDecision(qswitch, reason) {
    if (QSWITCH.indexOf(qswitch) < 0 || QREASON.indexOf(reason) < 0) return;
    decision = { qswitch, reason };
  }

  function dropCompare() {
    if (comparing && comparing.timer != null && cancel) { try { cancel(comparing.timer); } catch (e) {} }
    comparing = null;
    racing = false;
  }

  function saveRelay(k, p, t) {
    const id = netId(k);
    if (!id) return;
    const pr = p === 'tcp443' || p === 'tcptls' ? p : 'udp';
    book.nets[id] = { pick: 'relay', proto: pr, at: t };
    const ids = Object.keys(book.nets).sort((a, b) => book.nets[a].at - book.nets[b].at);
    while (ids.length > NET_CAP) delete book.nets[ids.shift()];
    persist();
  }

  function fresh(row, t) {
    return !!(row && row.pick === 'relay' && t >= row.at && t - row.at < REMEMBER_MS);
  }

  function noteStall(t) {
    t = finite(t, clock());
    if (t > clock() + 1000) return null;
    if (comparing) { comparing.liveStalls++; return null; }
    if (racing || t < coolUntil) return null;
    if (live === 'relay') {
      if (proto === 'tcp443' || proto === 'tcptls' || tcpBlocked || tcpAsked) return null;
      stalls.push(t);
      const cut = t - STALL_MS;
      stalls = stalls.filter((x) => x >= cut && x <= t);
      if (stalls.length >= STALL_N) {
        stalls = [];
        racing = true;
        tcpAsked = true;
        return { type: 'race-tcp', reason: 'stalls' };
      }
      return null;
    }
    stalls.push(t);
    const cut = t - STALL_MS;
    stalls = stalls.filter((x) => x >= cut && x <= t);
    if (stalls.length >= STALL_N) {
      stalls = [];
      racing = true;
      return { type: 'race-relay', proto: 'udp', reason: 'stalls', alt: 'relay' };
    }
    return null;
  }

  function noteAltStall(t) {
    if (!comparing) return;
    t = finite(t, clock());
    if (t > clock() + 1000) return;
    comparing.altStalls++;
  }

  function noteAltBeat(ms) {
    if (!comparing) return;
    ms = Number(ms);
    if (!Number.isFinite(ms) || ms < 0 || ms > 60000) return;
    comparing.altRtt.push(ms);
  }

  function noteBeat(ms, t) {
    ms = Number(ms);
    t = finite(t, clock());
    if (!Number.isFinite(ms) || ms < 0 || ms > 60000) return null;
    if (comparing) { comparing.liveRtt.push(ms); return null; }
    if (live !== 'direct' || racing || t < coolUntil) return null;
    rtt.push({ ms, t });
    const cut = t - RTT_HOLD;
    rtt = rtt.filter((s) => s.t >= cut && s.t <= t);
    if (rtt.length < RTT_MIN_N) return null;
    if (rtt[rtt.length - 1].t - rtt[0].t < RTT_HOLD - 5000) return null;
    const xs = rtt.map((s) => s.ms);
    if (xs.filter((x) => x > RTT_P95).length < RTT_SLOW_N) return null;
    if (p95(xs) <= RTT_P95) return null;
    rtt = [];
    racing = true;
    return { type: 'race-relay', proto: 'udp', reason: 'rtt', alt: 'relay' };
  }

  function noteNet(k, type, t) {
    t = finite(t, clock());
    const nk = netId(k);
    const ty = typeof type === 'string' ? type : '';
    if (!nk) return null;
    if (nk === key && ty === netType) return null;
    const prevLive = live;
    const prevKey = key;
    let cancelAction = null;
    if (comparing || racing) { dropCompare(); cancelAction = { type: 'cancel' }; }
    key = nk;
    netType = ty;
    stalls = [];
    rtt = [];
    coolUntil = 0;
    tcpAsked = false;
    const row = book.nets[nk];
    if (row && !fresh(row, t)) { delete book.nets[nk]; persist(); }
    const mem = book.nets[nk];
    if (mem && !tried[nk]) {
      if (live === 'relay' && (proto || 'udp') === (mem.proto || 'udp')) return cancelAction;
      racing = true;
      return { type: 'race-relay', proto: mem.proto || 'udp', reason: 'remembered', alt: 'relay' };
    }
    if (prevLive === 'relay' && prevKey && prevKey !== nk) {
      racing = true;
      return { type: 'race-direct', reason: 'netchange', alt: 'direct' };
    }
    return cancelAction;
  }

  function beginCompare(t, spec) {
    t = finite(t, clock());
    if (comparing) return null;
    const s = spec || {};
    const measured = (s.measured && typeof s.measured === 'object') ? s.measured : null;
    comparing = {
      proto: s.proto || 'udp',
      alt: s.alt === 'direct' ? 'direct' : 'relay',
      liveStalls: 0, altStalls: 0, liveRtt: [], altRtt: [], started: t, timer: null,
      measured,
    };
    racing = true;
    if (schedule) {
      const mine = comparing;
      comparing.timer = schedule(() => {
        if (comparing !== mine) return;
        let current = true;
        try {
          if (mine.measured && typeof mine.measured.same === 'function') current = !!mine.measured.same();
        } catch (e) { current = false; }
        if (!current) {
          dropCompare();
          try { if (mine.measured && typeof mine.measured.stale === 'function') mine.measured.stale(); } catch (e) {}
          return;
        }
        const v = verdict(clock());
        if (v && onV) onV(v);
      }, COMPARE_MS);
    }
    return { proto: comparing.proto, alt: comparing.alt };
  }

  function verdict(t) {
    t = finite(t, clock());
    if (!comparing) return null;
    const c = comparing;
    comparing = null;
    if (c.timer != null && cancel) { try { cancel(c.timer); } catch (e) {} }
    racing = false;
    const why = c.alt === 'direct'
      ? (directWorse(c.liveStalls, c.altStalls, c.liveRtt, c.altRtt) ? null : 'netchange')
      : better(c.liveStalls, c.altStalls, c.liveRtt, c.altRtt);
    if (!why) {
      if (c.alt === 'direct') {
        setDecision('relay', 'not-better');
        return { type: 'abandon', qswitch: 'relay', reason: 'not-better' };
      }
      if (live === 'direct') coolUntil = t + COOLDOWN_MS;
      setDecision(live === 'relay' ? 'relay' : 'direct', 'not-better');
      return { type: 'abandon', qswitch: live === 'relay' ? 'relay' : 'direct', reason: 'not-better' };
    }
    if (c.alt === 'direct') {
      live = 'direct';
      proto = '';
      stalls = [];
      rtt = [];
      setDecision('direct', 'netchange');
      return { type: 'promote', qswitch: 'direct', reason: 'netchange', proto: '' };
    }
    const pr = c.proto || 'udp';
    live = 'relay';
    proto = pr;
    stalls = [];
    rtt = [];
    saveRelay(key, pr, t);
    const reason = pr === 'udp' ? why : pr;
    setDecision('relay', reason);
    return { type: 'promote', qswitch: 'relay', reason, proto: pr };
  }

  function raceFailed(t) {
    t = finite(t, clock());
    dropCompare();
    coolUntil = t + COOLDOWN_MS;
    if (key) tried[key] = true;
    const which = live === 'relay' ? 'relay' : 'direct';
    setDecision(which, 'race-failed');
    return { type: 'stay', qswitch: which, reason: 'race-failed' };
  }

  function hold(t) {
    t = finite(t, clock());
    dropCompare();
    coolUntil = t + COOLDOWN_MS;
    return null;
  }

  function noTcp() {
    dropCompare();
    tcpBlocked = true;
    tcpAsked = true;
    const which = live === 'relay' ? 'relay' : 'direct';
    setDecision(which, 'no-tcp443');
    return { type: 'stay', qswitch: which, reason: 'no-tcp443' };
  }

  function adopt(reason, p) {
    dropCompare();
    const pr = p === 'tcp443' || p === 'tcptls' ? p : 'udp';
    live = 'relay';
    proto = pr;
    stalls = [];
    rtt = [];
    const why = QREASON.indexOf(reason) >= 0 ? reason : 'remembered';
    saveRelay(key, pr, clock());
    setDecision('relay', why);
    return { type: 'promote', qswitch: 'relay', reason: why, proto: pr };
  }

  function liveIs(kind, t) {
    t = finite(t, clock());
    if (comparing || racing) return null;
    if (kind === 'relay') {
      if (live !== 'relay') {
        live = 'relay';
        proto = proto || 'udp';
        stalls = [];
        rtt = [];
      }
      return null;
    }
    if (kind !== 'direct') return null;
    if (live !== 'direct') {
      live = 'direct';
      proto = '';
      stalls = [];
      rtt = [];
      tcpAsked = false;
      if (decision && decision.qswitch === 'relay') decision = null;
    }
    const mem = key ? book.nets[key] : null;
    if (mem && fresh(mem, t) && !tried[key]) {
      racing = true;
      return { type: 'race-relay', proto: mem.proto || 'udp', reason: 'remembered', alt: 'relay' };
    }
    return null;
  }

  function beacon() {
    if (!decision) return {};
    return { qswitch: decision.qswitch, qreason: decision.reason };
  }

  function notice() {
    if (live !== 'relay' || !decision || decision.qswitch !== 'relay') return '';
    return netType === 'cellular' ? CELL_NOTICE : WIFI_NOTICE;
  }

  function immediate(action) {
    return !!(action && action.reason === 'remembered');
  }

  return {
    noteStall, noteAltStall, noteAltBeat, noteBeat, noteNet, beginCompare, verdict,
    raceFailed, hold, noTcp, adopt, cancel: () => { dropCompare(); return { type: 'cancel' }; },
    bind: (fn) => { onV = typeof fn === 'function' ? fn : null; },
    beacon, notice, immediate, liveIs,
    book: () => book,
    hash: (ip, type) => networkHash(ip, type, book.salt),
  };
}

  const qs = createQualitySwitch({
    now: function () { return Date.now(); },
    schedule: function (fn, ms) { return setTimeout(fn, ms); },
    cancel: function (id) { clearTimeout(id); },
    load: function () {
      try { return JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch (e) { return null; }
    },
    save: function (book) {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(book)); } catch (e) {}
    },
  });
  qs.plan = relayPlan;
  qs.iceFor = iceFor;
  qs.sanitizeIce = sanitizeIce;
  window.__ttQSwitch = qs;
})();
