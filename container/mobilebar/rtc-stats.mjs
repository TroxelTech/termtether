import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import nodePath from 'node:path';
import { CONFIG_DIR, HOME, RELAY_BASE, cfg } from './config.mjs';
import { json, JSON_HEADERS, readJsonBody } from './http-util.mjs';
import { boundWsReasons } from './ws-reasons.mjs';
import { boundPushRefused } from './push-refused.mjs';
import { logStr, logNum } from './log-safe.mjs';
import { netBlockedNotice } from './box-link.mjs';
import { registerRoutes } from './route-registry.mjs';
import { boundLinkQ, noteLinkQ, qualityCols, qNum, qRecord } from './link-quality.mjs';

const TT_HANDLE = String(cfg('TT_HANDLE', '')).trim().toLowerCase();
const TT_CRED = String(cfg('TT_CONNECTOR_CRED', ''));
const dir = fileURLToPath(new URL('.', import.meta.url));
const AGENT_VERSION_FILE = process.env.TT_AGENT_VERSION_FILE
  || [`${dir}VERSION`, `${HOME}/.local/share/termtether/connector/VERSION`, '/opt/termtether/connector/VERSION'].find((p) => existsSync(p))
  || `${HOME}/.local/share/termtether/connector/VERSION`;

const RTC_STATS_FILE = `${process.env.TT_INSTALL_ROOT || `${HOME}/.local/share/termtether`}/rtc-stats.json`;
let rtcStats = { direct: 0, turn: 0, ws: 0, since: null, last: null, byDevice: {} };
try { const s = JSON.parse(readFileSync(RTC_STATS_FILE, 'utf8')); if (s && typeof s === 'object') rtcStats = Object.assign(rtcStats, s); } catch (e) {}
if (rtcStats.wsReasons) rtcStats.wsReasons = boundWsReasons(rtcStats.wsReasons);
if (rtcStats.pushRefused) rtcStats.pushRefused = boundPushRefused(rtcStats.pushRefused);
if (!rtcStats.byDevice) rtcStats.byDevice = {};
rtcStats.linkQ = boundLinkQ(rtcStats.linkQ);
rtcStats.breaker = boundBreaker(rtcStats.breaker);
let rtcDiag = [];
let _rtcStatsTimer = null;
function deviceClass(ua) {
  const s = String(ua || '').trim();
  if (!s) return 'unknown';
  return /\bMobile\b|Android|iPhone|iPad|iPod/i.test(s) ? 'mobile' : 'desktop';
}
function resolveDevice(meta, ua) {
  const d = meta && typeof meta.dev === 'string' ? meta.dev.trim().toLowerCase() : '';
  if (d === 'mobile' || d === 'desktop') return d;
  return deviceClass(ua);
}
function candTypes(list, cap) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const c of list) {
    let t = '';
    if (typeof c === 'string') { const m = /\btyp\s+([a-z]+)/i.exec(c); t = m ? m[1] : c; }
    else if (c && typeof c === 'object' && typeof c.type === 'string') t = c.type;
    t = String(t || '').toLowerCase();
    if (!/^[a-z]{2,12}$/.test(t)) continue;
    if (out.indexOf(t) < 0) out.push(t);
    if (out.length >= (cap || 8)) break;
  }
  return out;
}
const diagStr = (v, n) => (v == null ? undefined : String(v).slice(0, n));
const diagNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const diagBool = (v) => (v == null ? undefined : !!v);
const PHASE_KEYS = ['resolve', 'doc', 'ice', 'gather', 'answer', 'icedc', 'verify', 'auth', 'app', 'term', 'byte'];
const PHASE_MAX_MS = 600000;
function diagPhases(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = {};
  let n = 0;
  for (let i = 0; i < PHASE_KEYS.length; i++) {
    const k = PHASE_KEYS[i];
    const x = diagNum(v[k]);
    if (x === undefined) continue;
    const r = Math.round(x);
    if (r < 0 || r > PHASE_MAX_MS) continue;
    out[k] = r;
    n++;
  }
  return n ? out : undefined;
}
function phaseLog(v) {
  const p = diagPhases(v);
  if (!p) return '';
  const parts = [];
  for (let i = 0; i < PHASE_KEYS.length; i++) {
    const k = PHASE_KEYS[i];
    if (p[k] !== undefined) parts.push(k + ':' + p[k]);
  }
  return parts.length ? ' ph=' + parts.join(',') : '';
}
function diagPairs(list) {
  if (!Array.isArray(list)) return undefined;
  return list.slice(0, 24)
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({ st: diagStr(p.st, 16), nom: !!p.nom, sel: !!p.sel, lt: candTypes([p.lt], 1)[0], rt: candTypes([p.rt], 1)[0], pr: diagStr(p.pr, 8),
      bs: diagNum(p.bs), br: diagNum(p.br), rq: diagNum(p.rq), rs: diagNum(p.rs) }));
}
const DIAG_BUNDLE = ['hit', 'miss'], DIAG_BUNDLE_WHY = ['first', 'changed', 'evicted', 'no-attest'], DIAG_BG_LEASE = ['ok', 'denied'], DIAG_RELAY = ['stored', 'reminted', 'refresh-failed', 'rejected', 'unavailable', 'offline'], DIAG_LAN_HINT = ['certain', 'likely'];
const diagEnum = (v, allowed) => (allowed.indexOf(v) >= 0 ? v : undefined);
const DIAG_DEAD = ['no-first-byte', 'ice-disconnected', 'ice-failed', 'dc-closed', 'attempt-failed', 'contended', 'replay-failed', 'replay-no-byte'], diagPair = (v) => (typeof v === 'string' && /^(host|srflx|prflx|relay)\/(host|srflx|prflx|relay)\/(udp|tcp|tls)$/.test(v) ? v : undefined);
function diagRecord(m, dev, at) {
  const net = (m.net && typeof m.net === 'object')
    ? { type: diagStr(m.net.type, 16), eff: diagStr(m.net.eff, 16) } : undefined;
  const c = m.churn && typeof m.churn === 'object' ? m.churn : null;
  const churn = c ? {
    stalls: diagNum(c.stalls), recovered: diagNum(c.recovered), escalated: diagNum(c.escalated),
    raced: diagNum(c.raced), racesWon: diagNum(c.racesWon), racesLost: diagNum(c.racesLost),
    lastStallMs: diagNum(c.lastStallMs),
    tunReqs: diagNum(c.tunReqs), tunOk: diagNum(c.tunOk), tunSlow: diagNum(c.tunSlow),
    tunTimeout: diagNum(c.tunTimeout), tunAborted: diagNum(c.tunAborted), tunMaxMs: diagNum(c.tunMaxMs),
    transportChanges: diagNum(c.transportChanges), netChanges: diagNum(c.netChanges), upMin: diagNum(c.upMin),
    reload: c.reload === 1 ? 1 : (c.reload === 0 ? 0 : undefined),
    bundle: diagEnum(c.bundle, DIAG_BUNDLE), bundleWhy: diagEnum(c.bundleWhy, DIAG_BUNDLE_WHY),
    ctrlAuthToSettleMs: diagNum(c.ctrlAuthToSettleMs),
    gatherMs: diagNum(c.gatherMs),
    switches: diagNum(c.switches), switchWarm: diagNum(c.switchWarm), switchCold: diagNum(c.switchCold),
    lastSwitchMs: diagNum(c.lastSwitchMs), lastBgMs: diagNum(c.lastBgMs), bgLease: diagEnum(c.bgLease, DIAG_BG_LEASE),
    phases: typeof diagPhases === 'function' ? diagPhases(c.phases) : undefined,
    deadStreak: diagNum(c.deadStreak), lastDead: diagEnum(c.lastDead, DIAG_DEAD), pair: diagPair(c.pair),
    sameNat: typeof c.sameNat === 'boolean' ? c.sameNat : undefined,
    netBlocked: c.netBlocked === 'same-nat' || c.netBlocked === 'path' ? c.netBlocked : undefined,
  } : undefined;
  return {
    at,
    dev,
    sel: diagStr(m.sel, 24),
    phase: diagStr(m.phase, 24),
    reason: diagStr(m.reason, 80),
    net,
    churn,
    remoteTypes: Array.isArray(m.remoteTypes) ? candTypes(m.remoteTypes) : undefined,
    succNonRelay: diagBool(m.succNonRelay),
    pairs: diagPairs(m.pairs),
    ice: diagStr(m.ice, 24),
    gather: diagStr(m.gather, 24),
    turnAllocated: diagBool(m.turnAllocated),
    localCands: Array.isArray(m.localCands) ? candTypes(m.localCands) : undefined,
    relay: diagEnum(m.relay, DIAG_RELAY),
    lanHint: diagEnum(m.lanHint, DIAG_LAN_HINT),
    q: (function () {
      const src = m.q;
      if (!src || typeof src !== 'object' || Array.isArray(src)) return undefined;
      const keys = ['rttMs', 'outBps', 'conRq', 'conRs', 'pktTx', 'pktRx', 'pktLost', 'beatMs', 'echoP50', 'echoP95', 'echoMax', 'longN', 'longMax', 'writeMs', 'stallMs', 'pageAgeMin'];
      const out = {};
      let any = false;
      for (let i = 0; i < keys.length; i++) {
        const n = diagNum(src[keys[i]]);
        if (n === undefined || n < 0 || n > 1e9) continue;
        out[keys[i]] = n;
        any = true;
      }
      return any ? out : undefined;
    })(),
    qswitch: (m.qswitch === 'relay' || m.qswitch === 'direct') ? m.qswitch : undefined,
    qreason: (['stalls', 'rtt', 'fewer-stalls', 'lower-rtt', 'not-better', 'remembered', 'netchange', 'race-failed', 'tcp443', 'tcptls', 'no-tcp443'].indexOf(m.qreason) >= 0) ? m.qreason : undefined,
  };
}
const DIAG_ICE_POL = ['relay', 'retry', 'all'];
const BOX_PAIR_RE = /^(host|srflx|prflx|relay)\/(host|srflx|prflx|relay)\/(udp|tcp)$/;
function linkCols(m, bx) {
  const p = Array.isArray(m.pairs) ? m.pairs.find((x) => x && typeof x === 'object' && x.sel === true) : null;
  const pair = bx && typeof bx.pair === 'string' && BOX_PAIR_RE.test(bx.pair) ? bx.pair : '?';
  const qOk = m && (m.qswitch === 'relay' || m.qswitch === 'direct') ? m.qswitch : '';
  const qWhy = ['stalls', 'rtt', 'fewer-stalls', 'lower-rtt', 'not-better', 'remembered', 'netchange', 'race-failed', 'tcp443', 'tcptls', 'no-tcp443'];
  const q = qOk ? (' qswitch=' + qOk + ' reason=' + (qWhy.indexOf(m.qreason) >= 0 ? m.qreason : '-')) : '';
  return ' icePol=' + (diagEnum(m.icePol, DIAG_ICE_POL) || '-')
    + ' pairTx=' + logNum(p ? p.bs : null) + ' pairRx=' + logNum(p ? p.br : null)
    + ' boxPair=' + pair + ' boxTx=' + logNum(bx ? bx.tx : null) + ' boxRx=' + logNum(bx ? bx.rx : null)
    + ' boxRtt=' + logNum(bx ? bx.rttMs : null)
    + q;
}
function linkRing(m, bx) {
  const out = { icePol: diagEnum(m.icePol, DIAG_ICE_POL) };
  if (bx && typeof bx === 'object') out.box = { pair: typeof bx.pair === 'string' && BOX_PAIR_RE.test(bx.pair) ? bx.pair : undefined, tx: diagNum(bx.tx), rx: diagNum(bx.rx), rttMs: diagNum(bx.rttMs), open: !!bx.open };
  return out;
}
function noteTransport(t, ua, meta) {
  if (t !== 'direct' && t !== 'turn') return;
  const now = new Date().toISOString();
  if (!rtcStats.since) rtcStats.since = now;
  rtcStats[t]++;
  const dev = resolveDevice(meta, ua);
  const b = rtcStats.byDevice[dev] || (rtcStats.byDevice[dev] = { direct: 0, turn: 0, ws: 0 });
  b[t]++;
  rtcStats.last = { t, dev, at: now };
  console.log('[termtether/rtc-stat] transport=' + t, 'dev=' + dev, 'tally', JSON.stringify(rtcStats.byDevice));
  saveRtcStatsSoon();
}
const TRIP_COLS = ['lagMs', 'beatMs', 'longN', 'longMax', 'writeMax', 'echoMax', 'up', 'selfMs'];
const TRIP_WHY = ['cpu', 'net', 'both'];
const TRIP_ROWS = 64;
const TRIP_QN = 10;
const TRIP_PER_HOUR = 12;
let _tripHour = 0, _tripN = 0;
function tripAllowed(now) {
  if (now - _tripHour >= 3600000) { _tripHour = now; _tripN = 0; }
  if (_tripN >= TRIP_PER_HOUR) return false;
  _tripN++;
  return true;
}
function tripRecord(m, dev, at) {
  const src = m && m.cols && typeof m.cols === 'object' && !Array.isArray(m.cols) ? m.cols : {};
  const cols = {};
  let rows = 0;
  for (const c of TRIP_COLS) {
    const a = Array.isArray(src[c]) ? src[c].slice(-TRIP_ROWS) : [];
    cols[c] = a.map((v) => { const n = qNum(v); return n === undefined ? 0 : Math.round(n); });
    if (cols[c].length > rows) rows = cols[c].length;
  }
  for (const c of TRIP_COLS) while (cols[c].length < rows) cols[c].unshift(0);
  const q = [];
  if (Array.isArray(m && m.q)) for (const r of m.q.slice(-TRIP_QN)) { const x = qRecord(r); if (x) q.push(x); }
  const more = qNum(m && m.more);
  return { phase: 'trip', at, dev, why: diagEnum(m && m.why, TRIP_WHY) || null, rows, cols, q, more: more === undefined ? 0 : Math.round(more) };
}
function boundBreaker(raw) {
  const out = { trips: 0, cpu: 0, net: 0, both: 0, lastDay: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const k of ['trips', 'cpu', 'net', 'both']) { const n = qNum(raw[k]); if (n !== undefined) out[k] = Math.floor(n); }
  if (typeof raw.lastDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastDay)) out.lastDay = raw.lastDay;
  return out;
}
function noteTrip(m, ua) {
  const rec = tripRecord(m, resolveDevice(m, ua), new Date().toISOString());
  for (let i = rtcDiag.length - 1; i >= 0; i--) if (rtcDiag[i] && rtcDiag[i].phase === 'trip') rtcDiag.splice(i, 1);
  rtcDiag.push(rec);
  while (rtcDiag.length > 20) rtcDiag.shift();
  const b = rtcStats.breaker = boundBreaker(rtcStats.breaker);
  b.trips++;
  if (rec.why) b[rec.why]++;
  b.lastDay = rec.at.slice(0, 10);
  saveRtcStatsSoon();
  const max = (c) => rec.cols[c].reduce((x, v) => (v > x ? v : x), 0);
  console.log('[termtether/breaker] trip dev=' + rec.dev + ' why=' + (rec.why || '-') + ' rows=' + logNum(rec.rows)
    + ' lagMax=' + logNum(max('lagMs')) + ' longMax=' + logNum(max('longMax')) + ' writeMax=' + logNum(max('writeMax'))
    + ' beatMax=' + logNum(max('beatMs')) + ' echoMax=' + logNum(max('echoMax'))
    + ' selfMs=' + logNum(rec.cols.selfMs.reduce((x, v) => x + v, 0)) + ' more=' + logNum(rec.more));
}
function saveRtcStatsSoon() {
  if (!_rtcStatsTimer) _rtcStatsTimer = setTimeout(() => {
    _rtcStatsTimer = null;
    try { mkdirSync(nodePath.dirname(RTC_STATS_FILE), { recursive: true }); writeFileSync(RTC_STATS_FILE, JSON.stringify(rtcStats)); } catch (e) {}
  }, 1000);
}

const TELEMETRY_OFF = /^(off|0|false|no)$/i.test(String(process.env.TT_TELEMETRY || ''));
const TELEMETRY_URL = (process.env.TT_TELEMETRY_URL || (RELAY_BASE ? `https://auth.${RELAY_BASE}/__telemetry` : '')).trim();
function boxAgentVersion() { try { return readFileSync(AGENT_VERSION_FILE, 'utf8').trim() || null; } catch (e) { return null; } }
function telemetryPayload() { return { handle: TT_HANDLE, ver: boxAgentVersion(), stats: rtcStats }; }
async function reportTelemetry() {
  if (telemetryDisabled() || !TT_HANDLE || !TT_CRED || !TELEMETRY_URL) return;
  try {
    const body = JSON.stringify(telemetryPayload());
    const r = await fetch(TELEMETRY_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tt-cred': TT_CRED }, body, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  } catch (e) { console.log('[termtether/telemetry] report failed (will retry):', e.message); }
}
if (!TELEMETRY_OFF && TT_HANDLE && TT_CRED && TELEMETRY_URL) {
  setTimeout(reportTelemetry, 30_000).unref();
  setInterval(reportTelemetry, 15 * 60_000).unref();
  console.log('[termtether/telemetry] opt-out reporting enabled -> ' + TELEMETRY_URL);
} else if (TELEMETRY_OFF) {
  console.log('[termtether/telemetry] disabled (TT_TELEMETRY=off)');
}

const TELEMETRY_OFF_FILE = `${CONFIG_DIR}/telemetry-off`;
function telemetryUserOff() { return existsSync(TELEMETRY_OFF_FILE); }
function telemetryDisabled() { return TELEMETRY_OFF || telemetryUserOff(); }
function telemetryShareView() {
  const s = rtcStats || {};
  return { direct: s.direct || 0, turn: s.turn || 0, ws: s.ws || 0, byDevice: s.byDevice || {}, wsReasons: s.wsReasons || {}, pushRefused: s.pushRefused || {}, since: s.since || null, ver: boxAgentVersion() };
}
function serveTelemetry(req, res) {
  const j = (o) => json(res, o);
  if (req.method === 'POST') {
    return readJsonBody(req, res, (m) => {
      const wantOff = !!(m && m.off);
      if (!TELEMETRY_OFF) {
        try {
          if (wantOff) { mkdirSync(nodePath.dirname(TELEMETRY_OFF_FILE), { recursive: true }); writeFileSync(TELEMETRY_OFF_FILE, String(Date.now())); }
          else if (telemetryUserOff()) { unlinkSync(TELEMETRY_OFF_FILE); }
        } catch (e) {}
        if (!wantOff) reportTelemetry();
      }
      j({ off: telemetryDisabled(), envForced: TELEMETRY_OFF });
    });
  }
  const sends = !telemetryDisabled() && !!TT_HANDLE && !!TT_CRED;
  j({ off: telemetryDisabled(), envForced: TELEMETRY_OFF, url: TELEMETRY_URL || null, shares: telemetryShareView(),
    payload: sends ? telemetryPayload() : null, everyMin: 15 });
}

function currentRtcStats() { return rtcStats; }
function rtcDiagRing() { return rtcDiag; }

export function serveRtcStat(req, res) {
  const ua = req.headers['user-agent']; return readJsonBody(req, res, (m) => { try { noteTransport(String((m && m.transport) || ''), ua, m); } catch (e) {} res.writeHead(204); res.end(); });
}

export function serveRtcStats(req, res) {
  res.writeHead(200, { ...JSON_HEADERS }); return res.end(JSON.stringify(rtcStats));
}

const netBlockedLog = netBlockedNotice();
export function serveRtcDiag(req, res, rtc) {
  const ua = req.headers['user-agent']; return readJsonBody(req, res, (m) => { try { if (m) {
    if ((m.phase === 'q' || m.phase === 'trip') && telemetryDisabled()) { res.writeHead(204); return res.end(); }
    if (m.phase === 'trip') { if (!telemetryDisabled() && tripAllowed(Date.now())) noteTrip(m, ua); res.writeHead(204); return res.end(); }
    const dev = resolveDevice(m, ua);
    const bx = (rtc && typeof rtc.boxLink === 'function') ? rtc.boxLink(m.lk) : null;
    rtcDiag.push(diagRecord(m, dev, new Date().toISOString()));
    Object.assign(rtcDiag[rtcDiag.length - 1], linkRing(m, bx));
    if (m.phase === 'q') {
      for (let qi = rtcDiag.length - 2; qi >= 0; qi--) {
        if (rtcDiag[qi] && rtcDiag[qi].phase === 'q') { rtcDiag.splice(qi, 1); break; }
      }
      try { noteLinkQ(rtcStats, m.sel, m.q); saveRtcStatsSoon(); } catch (e) {}
    }
    let bp = null;
    if (m.phase === 'q' && rtc && typeof rtc.linkBp === 'function') { try { bp = rtc.linkBp(m.lk); } catch (e) {} }
    while (rtcDiag.length > 20) rtcDiag.shift();
    if (m.churn) {
      const c = (m.churn && typeof m.churn === 'object') ? m.churn : {};
      const n = (m.net && typeof m.net === 'object') ? m.net : {};
      console.log('[termtether/link] ' + (logStr(m.phase, 24) || 'connect') + ' dev=' + dev
        + ' sel=' + (logStr(m.sel, 24) || '-') + ' net=' + (logStr(n.type, 16) || '?') + '/' + (logStr(n.eff, 16) || '?')
        + ' stalls=' + logNum(c.stalls) + ' healed=' + logNum(c.recovered) + ' escalated=' + logNum(c.escalated)
        + ' raced=' + logNum(c.raced) + ' racesWon=' + logNum(c.racesWon) + ' racesLost=' + logNum(c.racesLost)
        + ' stallMs=' + logNum(c.lastStallMs)
        + ' dead=' + (diagEnum(c.lastDead, DIAG_DEAD) || '-') + ' streak=' + logNum(c.deadStreak) + ' pair=' + (diagPair(c.pair) || '-')
        + ' sameNat=' + (c.sameNat === true ? '1' : (c.sameNat === false ? '0' : '?'))
        + ' tunReqs=' + logNum(c.tunReqs) + ' tunOk=' + logNum(c.tunOk) + ' tunSlow=' + logNum(c.tunSlow)
        + ' tunTimeout=' + logNum(c.tunTimeout) + ' tunAborted=' + logNum(c.tunAborted) + ' tunMaxMs=' + logNum(c.tunMaxMs)
        + ' transportChanges=' + logNum(c.transportChanges) + ' netChanges=' + logNum(c.netChanges) + ' upMin=' + logNum(c.upMin)
        + ' reload=' + logNum(c.reload === 1 ? 1 : (c.reload === 0 ? 0 : null))
        + ' bundle=' + (diagEnum(c.bundle, DIAG_BUNDLE) || '-') + (diagEnum(c.bundleWhy, DIAG_BUNDLE_WHY) ? '/' + diagEnum(c.bundleWhy, DIAG_BUNDLE_WHY) : '')
        + ' ctrlAuthMs=' + logNum(c.ctrlAuthToSettleMs)
        + ' switches=' + logNum(c.switches) + ' warm=' + logNum(c.switchWarm) + ' cold=' + logNum(c.switchCold)
        + ' switchMs=' + logNum(c.lastSwitchMs) + ' bgMs=' + logNum(c.lastBgMs) + ' lease=' + (diagEnum(c.bgLease, DIAG_BG_LEASE) || '-')
        + (typeof phaseLog === 'function' ? phaseLog(c.phases) : '')
        + (c.gatherMs != null ? ' gatherMs=' + logNum(c.gatherMs) : '')
        + ' relay=' + (diagEnum(m.relay, DIAG_RELAY) || '-')
        + ' lan=' + (m.lanHint === 'certain' ? 'c' : (m.lanHint === 'likely' ? 'l' : '-'))
        + (typeof linkCols === 'function' ? linkCols(m, bx) : '')
        + (typeof qualityCols === 'function' ? qualityCols(m.q, (typeof bp === 'undefined' ? null : bp)) : ''));
      netBlockedLog(dev, c, () => '[termtether/link] network-blocked dev=' + dev + ' class=' + c.netBlocked
        + ' sel=' + (logStr(m.sel, 24) || '-') + ' pair=' + (diagPair(c.pair) || '-') + ' streak=' + logNum(c.deadStreak) + ' tunOk=' + logNum(c.tunOk));
    }
  } } catch (e) {} res.writeHead(204); res.end(); });
}

export function serveRtcDiagGet(req, res) {
  res.writeHead(200, { ...JSON_HEADERS }); return res.end(JSON.stringify(rtcDiag));
}

export { saveRtcStatsSoon, serveTelemetry, boxAgentVersion, reportTelemetry, telemetryPayload, currentRtcStats, rtcDiagRing, telemetryDisabled, tripRecord, boundBreaker, TRIP_PER_HOUR };

registerRoutes('rtc-stats.mjs', [
  { path: '/__termtether/telemetry', handler: serveTelemetry },
]);
