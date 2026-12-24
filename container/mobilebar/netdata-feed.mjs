
import { existsSync, readFileSync } from 'node:fs';
import { SCOPE_PRODUCT, settingsFile, readStore, effectiveSettings } from './settings.mjs';
import { NETDATA_DEFAULT_PORT, netdataAddrOr, isLoopbackAddr, validPort } from './netdata-addr.mjs';

export { NETDATA_DEFAULT_PORT, validPort };
export const NETDATA_PORT_KEY = 'metrics.netdataPort';
export const METRICS_INTERVAL_MS = 2000;
export const INFO_TTL_MS = 60000;
const FETCH_TIMEOUT_MS = 1500;
export const DATA_MAX = 64 * 1024;
export const INFO_MAX = 256 * 1024;
const BASE = ['system.cpu', 'system.ram', 'system.load', 'system.net'];
export const MISS_GRACE = 2;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const r1 = (n) => num(Math.round(n * 10) / 10);
const rint = (n) => num(Math.round(n));

export function parseData(body) {
  const d = body && typeof body === 'object' && body.result && typeof body.result === 'object' ? body.result : body;
  if (!d || !Array.isArray(d.labels) || !Array.isArray(d.data) || !d.data.length) return null;
  let row = d.data[0];
  for (const r of d.data) if (Array.isArray(r) && Array.isArray(row) && r[0] > row[0]) row = r;
  if (!Array.isArray(row)) return null;
  const out = {};
  for (let i = 1; i < d.labels.length; i++) { const v = num(row[i]); if (v != null) out[String(d.labels[i])] = v; }
  return out;
}

export function parseInfo(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.version !== 'string') return null;
  const c = Number(body.cores_total);
  const where = [body.container, body.host_labels && typeof body.host_labels === 'object' ? body.host_labels._container : undefined]
    .filter((v) => typeof v === 'string' && v && v !== 'unknown');
  return { cores: Number.isInteger(c) && c > 0 && c < 1e5 ? c : null, inContainer: where.length ? where.some((v) => v !== 'none') : null };
}

export function sourceOf(boxInContainer, info, a) {
  if (a && !isLoopbackAddr(a)) return 'remote';
  if (!boxInContainer) return 'this';
  return info && info.inContainer === false ? 'host' : 'unsure';
}

export function detectContainer({ exists = existsSync, read = (f) => readFileSync(f, 'utf8') } = {}) {
  try {
    if (exists('/.dockerenv') || exists('/run/.containerenv') || exists('/dev/lxd')) return true;
    try { if (/(^|\0)container=/.test(read('/proc/1/environ'))) return true; } catch { /* empty */ }
    try { if (/docker|kubepods|containerd|libpod|lxc/.test(read('/proc/self/cgroup'))) return true; } catch { /* empty */ }
  } catch { /* fall through */ }
  return false;
}
let boxContainer = null;
const boxInContainer = () => (boxContainer == null ? (boxContainer = detectContainer()) : boxContainer);

export function pointFrom(dims, cores, t) {
  const cpu = dims['system.cpu'], ram = dims['system.ram'], load = dims['system.load'], net = dims['system.net'];
  const pr = dims['system.processes'];
  const p = { t, cpu: null, steal: null, iowait: null, memUsed: null, memTotal: null, load: null, cores: cores || null,
    netIn: null, netOut: null, blocked: null };
  if (cpu) {
    let busy = 0; for (const k of Object.keys(cpu)) if (k !== 'idle') busy += cpu[k];
    p.cpu = r1(Math.min(100, Math.max(0, busy)));
    p.steal = r1(cpu.steal || 0); p.iowait = r1(cpu.iowait || 0);
  }
  if (ram) {
    let total = 0; for (const k of Object.keys(ram)) total += Math.max(0, ram[k]);
    if (total > 0 && Number.isFinite(total)) { p.memTotal = rint(total); p.memUsed = rint(Math.max(0, ram.used || 0)); }
  }
  if (load && load.load1 != null) p.load = num(Math.round(load.load1 * 100) / 100);
  if (net) { p.netIn = rint(Math.abs(net.received || 0)); p.netOut = rint(Math.abs(net.sent || 0)); }
  if (pr && pr.blocked != null) p.blocked = rint(pr.blocked);
  return p;
}

export function topFrom(appsCpu, appsMem, n = 5) {
  const top = (o) => Object.keys(o || {}).map((k) => ({ name: k.slice(0, 40), v: r1(o[k]) }))
    .filter((x) => x.v != null && x.v > 0).sort((a, b) => b.v - a.v).slice(0, n);
  return { cpu: top(appsCpu), mem: top(appsMem) };
}

export async function readCapped(r, max) {
  const len = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
  const big = () => { const e = new Error('too big'); e.tooBig = true; return e; };
  if (Number.isFinite(len) && len > max) { try { await r.body?.cancel(); } catch { /* empty */ } throw big(); }
  if (!r.body || typeof r.body.getReader !== 'function') {
    const t = await r.text();
    if (Buffer.byteLength(t) > max) throw big();
    return t;
  }
  const rd = r.body.getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { rd.cancel().catch(() => {}); throw big(); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

async function getJson(fetchFn, url, max, timeoutMs) {
  const r = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!r || !r.ok) {
    try { await r?.body?.cancel(); } catch { /* empty */ }
    const e = new Error('http ' + (r && r.status)); e.status = r && r.status; throw e;
  }
  return JSON.parse(await readCapped(r, max));
}
const isAuth = (e) => !!e && (e.status === 401 || e.status === 403);

export function createNetdataReader({ addr = () => NETDATA_DEFAULT_PORT, fetch: fetchFn = globalThis.fetch, now = Date.now,
  inContainer = boxInContainer, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  let info = null, infoAt = 0, infoUrl = '', missing = new Set(), why = null;
  const base = () => { let v; try { v = typeof addr === 'function' ? addr() : addr; } catch { v = null; } const a = netdataAddrOr(v); return { url: a.url, a }; };
  const get = (url, max) => getJson(fetchFn, url, max, timeoutMs);
  async function ensureInfo(at = base()) {
    const { url } = at;
    if (info && infoUrl === url && now() - infoAt < INFO_TTL_MS) return url;
    missing = new Set();
    try {
      info = parseInfo(await get(url + '/api/v1/info', INFO_MAX));
    } catch (e) {
      if (!isAuth(e)) { info = null; throw e; }
      info = { cores: null, inContainer: null, locked: true };
    }
    if (!info) throw new Error('not netdata');
    infoAt = now(); infoUrl = url;
    return url;
  }
  const dataUrl = (url, id) => url + '/api/v1/data?chart=' + encodeURIComponent(id) + '&after=-4&points=1&group=average&format=json';
  async function dimsOf(url, ids) {
    const out = {};
    let locked = false;
    await Promise.all(ids.filter((id) => !missing.has(id)).map(async (id) => {
      try { const d = parseData(await get(dataUrl(url, id), DATA_MAX)); if (d) out[id] = d; } catch (e) {
        if (e && (e.status === 404 || e.status === 400)) missing.add(id);
        else if (isAuth(e)) locked = true;
      }
    }));
    return { dims: out, locked };
  }
  return {
    why: () => why,
    async read() {
      why = null;
      let url;
      const at = base();
      try { url = await ensureInfo(at); } catch { info = null; return null; }
      const { dims, locked } = await dimsOf(url, [...BASE, 'system.processes']);
      if (!Object.keys(dims).length) {
        if (locked || info.locked) why = 'auth';
        info = null;
        return null;
      }
      const p = pointFrom(dims, info.cores, now());
      p.src = sourceOf(inContainer(), info, at.a);
      if (p.src === 'remote') p.at = at.a.text;
      if (locked || info.locked) p.locked = true;
      return p;
    },
    async top(n = 5) {
      let url; try { url = await ensureInfo(); } catch { return null; }
      const { dims } = await dimsOf(url, ['apps.cpu', 'apps.mem']);
      if (!dims['apps.cpu'] && !dims['apps.mem']) return null;
      return topFrom(dims['apps.cpu'], dims['apps.mem'], n);
    },
  };
}

export function parseMetricsSub(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.type !== 'sub' || m.topic !== 'metrics') return null;
  const keys = Object.keys(m);
  if (keys.length === 2) return { detail: false };
  if (keys.length === 3 && typeof m.detail === 'boolean') return { detail: m.detail };
  return null;
}
export function parseMetricsUnsub(m) {
  return !!m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length === 2 && m.type === 'unsub' && m.topic === 'metrics';
}

export function createMetricsFeed({ reader, intervalMs = METRICS_INTERVAL_MS, isOwner = null,
  setTimer = (f, ms) => { const t = setInterval(f, ms); if (t && t.unref) t.unref(); return t; },
  clearTimer = (t) => clearInterval(t) } = {}) {
  let owner = isOwner;
  const subs = new Set();
  let timer = null, inflight = null, reads = 0;
  let good = false, misses = 0;
  const rd = reader || createNetdataReader();

  const ownerOf = (sub) => {
    if (sub.check) { try { return sub.check() === true; } catch { return false; } }
    let s = ''; try { s = String(sub.subject() || ''); } catch { s = ''; }
    if (!s || typeof owner !== 'function') return false;
    try { return owner(s) === true; } catch { return false; }
  };

  function tick() {
    if (inflight) return inflight;
    if (!subs.size) return Promise.resolve();
    inflight = readAndPush().finally(() => { inflight = null; });
    return inflight;
  }
  async function readAndPush() {
    reads++;
    const p = await rd.read().catch(() => null);
    const why = !p && typeof rd.why === 'function' ? rd.why() : null;
    if (p) { good = true; misses = 0; } else if (good && misses < MISS_GRACE) { misses++; return; } else good = false;
    let top;
    if (p && [...subs].some((s) => s.detail)) top = await rd.top(5).catch(() => null);
    for (const sub of [...subs]) {
      if (!ownerOf(sub)) continue;
      const f = !p ? (why ? { type: 'metrics', state: 'absent', why } : { type: 'metrics', state: 'absent' }) : (sub.detail ? { type: 'metrics', p, top: top || null } : { type: 'metrics', p });
      try { sub.send(f); } catch { /* empty */ }
    }
  }
  const start = () => { if (!timer) { timer = setTimer(() => { tick(); }, intervalMs); } };
  const stopIfIdle = () => { if (!subs.size && timer) { clearTimer(timer); timer = null; good = false; misses = 0; } };

  return {
    isSub: parseMetricsSub,
    isUnsub: parseMetricsUnsub,
    owner(f) { owner = typeof f === 'function' ? f : null; },
    get running() { return !!timer; },
    get reads() { return reads; },
    size: () => subs.size,
    tick,
    subscribe(send, subject, { detail = false, ownerCheck = null } = {}) {
      const get = typeof subject === 'function' ? subject : () => subject;
      const sub = { send, subject: get, detail: !!detail, check: typeof ownerCheck === 'function' ? ownerCheck : null };
      if (typeof send !== 'function' || !ownerOf(sub)) return { setDetail() {}, close() {} };
      subs.add(sub);
      start();
      tick();
      let gone = false;
      return {
        setDetail(v) { if (!gone) { sub.detail = !!v; if (sub.detail) tick(); } },
        close() { if (gone) return; gone = true; subs.delete(sub); stopIfIdle(); },
      };
    },
  };
}

export const boxMetrics = createMetricsFeed({ reader: createNetdataReader({ addr: () => boxMetricsAddr().text }) });
let addrFn = () => NETDATA_DEFAULT_PORT;
export function boxMetricsAddr() { try { return netdataAddrOr(addrFn()); } catch { return netdataAddrOr(null); } }
export function setBoxMetricsAddr(f) { addrFn = typeof f === 'function' ? f : () => NETDATA_DEFAULT_PORT; }

export function netdataAddrSetting({ configDir, env = process.env } = {}) {
  try {
    const row = effectiveSettings({ stores: { [SCOPE_PRODUCT]: readStore(settingsFile(SCOPE_PRODUCT, { configDir })) }, env })
      .find((r) => r.key === NETDATA_PORT_KEY);
    return row && row.value != null ? row.value : NETDATA_DEFAULT_PORT;
  } catch { return NETDATA_DEFAULT_PORT; }
}
