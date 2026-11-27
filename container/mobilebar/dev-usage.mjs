
export const DEV_USAGE_IDLE_MS = 10 * 60_000;
export const DEV_USAGE_TICK_MS = 60_000;
export const DEV_USAGE_ATTACH_GRACE_MS = 5_000;
export const DEV_USAGE_MAX_VERSIONS = 20;
export const DEV_USAGE_VER_RE = /^\d{4}\.\d{2}\.\d{2}\d{0,4}$/;

const INPUT = 0x30;

export function isTtydInput(msg) {
  if (typeof msg === 'string') return msg.length > 0 && msg.charCodeAt(0) === INPUT;
  if (msg instanceof ArrayBuffer) return msg.byteLength > 0 && new Uint8Array(msg)[0] === INPUT;
  if (ArrayBuffer.isView(msg)) return msg.byteLength > 0 && new Uint8Array(msg.buffer, msg.byteOffset, 1)[0] === INPUT;
  return false;
}

function trimVersions(byVer, max) {
  const keys = Object.keys(byVer);
  if (keys.length <= max) return;
  keys.sort((a, b) => String(byVer[b].since).localeCompare(String(byVer[a].since)));
  for (const k of keys.slice(max)) delete byVer[k];
}

const utcDay = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 10)}T00:00:00.000Z` : iso; };

function fromStore(raw, max) {
  const out = {};
  const vs = raw && typeof raw === 'object' && raw.versions && typeof raw.versions === 'object' ? raw.versions : {};
  for (const [ver, v] of Object.entries(vs)) {
    if (!DEV_USAGE_VER_RE.test(ver) || !v || typeof v !== 'object') continue;
    const ms = Number(v.activeMs);
    if (!Number.isFinite(ms) || ms < 0) continue;
    if (typeof v.since !== 'string' || !Number.isFinite(Date.parse(v.since))) continue;
    out[ver] = { activeMs: Math.floor(ms), since: v.since };
  }
  trimVersions(out, max);
  return out;
}

export function createUsageMeter({
  now = Date.now, version = () => null, load = () => null, paused = false,
  idleMs = DEV_USAGE_IDLE_MS, tickMs = DEV_USAGE_TICK_MS, graceMs = DEV_USAGE_ATTACH_GRACE_MS,
  maxVersions = DEV_USAGE_MAX_VERSIONS,
} = {}) {
  let byVer = {};
  try { byVer = fromStore(load(), maxVersions); } catch { byVer = {}; }
  let attached = 0;
  let lastInputAt = null;
  let lastTick = now();
  let isPaused = !!paused;
  let ver = version;
  let loader = load;

  function attach() {
    const at = now();
    let live = true;
    attached++;
    return {
      input() { if (live && now() - at >= graceMs) lastInputAt = now(); },
      detach() { if (!live) return; live = false; attached = Math.max(0, attached - 1); },
    };
  }

  function tick() {
    const t = now();
    const gap = Math.max(0, Math.min(t - lastTick, 2 * tickMs));
    lastTick = t;
    if (isPaused || attached <= 0 || lastInputAt == null || t - lastInputAt > idleMs || gap <= 0) return false;
    let v = null;
    try { v = ver(); } catch { v = null; }
    if (typeof v !== 'string' || !DEV_USAGE_VER_RE.test(v)) return false;
    if (!byVer[v]) byVer[v] = { activeMs: 0, since: new Date(t).toISOString() };
    byVer[v].activeMs += gap;
    trimVersions(byVer, maxVersions);
    return true;
  }

  function snapshot() {
    const out = {};
    for (const [v, e] of Object.entries(byVer)) out[v] = { activeSec: Math.floor(e.activeMs / 1000), since: utcDay(e.since) };
    return out;
  }

  return {
    attach, tick, snapshot,
    store() { return { v: 1, versions: JSON.parse(JSON.stringify(byVer)) }; },
    pause() { isPaused = true; },
    resume() { if (isPaused) { isPaused = false; lastTick = now(); } },
    paused() { return isPaused; },
    reset() { byVer = {}; lastInputAt = null; },
    attachedCount() { return attached; },
    configure({ version: v, load: l } = {}) {
      if (typeof v === 'function') ver = v;
      if (typeof l === 'function') { loader = l; try { byVer = fromStore(loader(), maxVersions); } catch { byVer = {}; } }
    },
  };
}

export const usage = createUsageMeter({ paused: true });

export function createWsClientSniffer(onInput) {
  let dead = false;
  const hdr = [];
  let need = 2;
  let skip = 0;
  let firstPending = false;
  let mask = null;

  function stop() { dead = true; }

  function headerDone() {
    const b0 = hdr[0], b1 = hdr[1];
    const op = b0 & 0x0f;
    const rsv1 = (b0 & 0x40) !== 0;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let i = 2;
    if (len === 126) { len = (hdr[2] << 8) | hdr[3]; i = 4; }
    else if (len === 127) {
      let n = 0;
      for (let k = 2; k < 10; k++) n = n * 256 + hdr[k];
      if (!Number.isSafeInteger(n)) return stop();
      len = n; i = 10;
    }
    mask = masked ? hdr.slice(i, i + 4) : [0, 0, 0, 0];
    const control = op >= 0x8;
    if ((op > 0x2 && op < 0x8) || op > 0xa) return stop();
    if (control && len > 125) return stop();
    const data = op === 0x1 || op === 0x2;
    hdr.length = 0; need = 2;
    if (data && rsv1) { safeCall(); firstPending = false; }
    else firstPending = data && len > 0;
    skip = len;
  }

  function headerLen() {
    const l7 = hdr[1] & 0x7f;
    return 2 + (l7 === 126 ? 2 : l7 === 127 ? 8 : 0) + ((hdr[1] & 0x80) ? 4 : 0);
  }

  function safeCall() { try { onInput(); } catch { /* empty */ } }

  function push(chunk) {
    if (dead || !chunk) return;
    try {
      const buf = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
      let p = 0;
      while (p < buf.length && !dead) {
        if (skip > 0) {
          if (firstPending) {
            if (((buf[p] ^ mask[0]) & 0xff) === INPUT) safeCall();
            firstPending = false;
          }
          const n = Math.min(skip, buf.length - p);
          skip -= n; p += n;
          continue;
        }
        hdr.push(buf[p++]);
        if (hdr.length === 2) need = headerLen();
        if (hdr.length >= need) headerDone();
      }
    } catch { stop(); }
  }

  return { push, dead: () => dead };
}
