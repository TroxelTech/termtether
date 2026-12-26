
import { EventEmitter } from 'node:events';
import { randomBytes as cryptoRandom, createHash } from 'node:crypto';
import { readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { connectLink, newRvId } from './collab-link.mjs';
import { buildSyncHello, checkSyncHello } from './sync-members.mjs';
import { pagesOf, digestOf, topOf } from './sync-store.mjs';

const HOUR_MS = 3_600_000;
export const SYNC_LABEL = 'sync';
export const FRAME_MAX_BYTES = 48 * 1024;
export const TICK_MS = 5 * 60_000;
export const BACKOFF_MIN = Object.freeze([1, 2, 4, 8, 16, 32, 60]);
export const SYNC_LANE = 'sync';
export const SYNC_WAITING_MAX = 4;
export const OPEN_TTL_S = 900;
export const HANDSHAKE_MS = 15_000;
export const PING_MS = 30_000;
export const IDLE_MS = 95_000;
export const RATE_LIMITED_MS = 5 * 60_000;
export const RECHECK_MS = 5_000;
export const BUFFER_HIGH = 256 * 1024;
export const STABLE_MS = 60_000;
export const REPLAN_MS = 1000;
export const HELLO_QUEUE_MAX = 4;
export const PENDING_MAX = 1024;
export const REWANT_MIN_MS = HOUR_MS;
export const PUMP_QUIET_MS = 300;
export const PUMP_MAX_MS = 2000;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

export const backoffMs = (failures) => BACKOFF_MIN[Math.min(Math.max(failures, 1), BACKOFF_MIN.length) - 1] * 60_000;
export const roleFor = (own, peer) => (own < peer ? 'open' : 'join');

export const logId = (handle) => createHash('sha256').update(String(handle)).digest('hex').slice(0, 8);

function loadAdmitted(path) {
  const fps = new Set();
  const names = new Map();
  const pending = new Set();
  if (!path) return { fps, names, pending };
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (!raw || raw.v !== 1 || !Array.isArray(raw.fps)) return { fps, names, pending };
    for (const fp of raw.fps) if (typeof fp === 'string' && fp) fps.add(fp);
    if (Array.isArray(raw.pending)) for (const fp of raw.pending.slice(0, PENDING_MAX)) if (fps.has(fp)) pending.add(fp);
    if (raw.names && typeof raw.names === 'object' && !Array.isArray(raw.names)) {
      for (const [fp, name] of Object.entries(raw.names)) {
        if (typeof name === 'string' && name) names.set(fp, name);
      }
    }
  } catch { /* empty */ }
  return { fps, names, pending };
}
function saveAdmitted(path, fps, names, pending) {
  const body = {
    v: 1,
    fps: [...fps].sort(),
    pending: [...pending].filter((fp) => fps.has(fp)).sort(),
    names: Object.fromEntries([...names.entries()].filter(([fp]) => fps.has(fp)).sort((a, b) => (a[0] < b[0] ? -1 : 1))),
  };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, JSON.stringify(body) + '\n', { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function createSyncEngine({
  host, cred, ownHandle, self, store, WS, ndc,
  listHandles, ownGist = () => null, sign, activeOf = null, activeSet = null, helloGate = null, admittedPath = null,
  enabled = () => true,
  omitRecord = null,
  acceptNs = null,
  link: linkFactory = connectLink,
  now = Date.now, randomBytes = cryptoRandom, setTimer = setTimeout, clearTimer = clearTimeout, log = () => {},
}) {
  const chainGate = typeof activeOf === 'function';
  const chainLook = (fp) => {
    if (!chainGate) return null;
    try { return activeOf(fp) === true ? true : false; } catch { return null; }
  };
  const onChain = (fp) => chainLook(fp) === true;
  const itemGate = typeof acceptNs === 'function';
  const nsOn = (ns) => {
    if (!itemGate) return true;
    try { return acceptNs(ns) === true; } catch { return false; }
  };
  const events = new EventEmitter();
  const peers = new Map();
  let pausedUntil = 0;
  let removed = false;
  let stopped = true;
  let halted = false;
  let tickTimer = null;
  let recheckTimer = null;
  let lastDigest = null;
  let mergedSince = false;
  const rewantAt = new Map();
  const loaded = loadAdmitted(admittedPath);
  const unannounced = loaded.pending;
  const admitted = loaded.fps;
  const admittedNames = loaded.names;
  const remember = (fp, handle) => {
    admitted.add(fp);
    if (typeof handle === 'string' && handle) admittedNames.set(fp, handle);
    save();
  };
  function save() {
    if (!admittedPath) return;
    try { saveAdmitted(admittedPath, admitted, admittedNames, unannounced); } catch { /* empty */ }
  }

  const peerOf = (handle) => {
    let p = peers.get(handle);
    if (!p) {
      p = { handle, online: false, link: null, state: 'idle', role: roleFor(ownHandle, handle), failures: 0, nextAt: 0,
        fp: null, blocked: null, att: null, wanted: false, sent: null, outbox: null, again: false, held: null, queued: 0, announce: false, timer: null, ping: null, lastRx: 0, queue: Promise.resolve(), upAt: 0, reason: '' };
      peers.set(handle, p);
    }
    return p;
  };
  const say = (p, state, reason = '') => {
    p.state = state; p.reason = reason;
    log(`[termtether/sync] peer=${logId(p.handle)} role=${p.role} state=${state}${reason ? ' reason=' + reason : ''}`);
    events.emit('link', { handle: p.handle, state, reason });
  };

  function drop(p, reason, { failed = true } = {}) {
    const l = p.link;
    p.link = null; p.att = null; p.wanted = false; p.sent = null; p.outbox = null; p.again = false; p.held = null; p.fp = null; p.queued = 0; p.announce = false;
    if (p.timer) { clearTimer(p.timer); p.timer = null; }
    if (p.ping) { clearTimer(p.ping); p.ping = null; }
    if (l) { try { l.removeAllListeners(); l.on('error', () => {}); l.close(); } catch { /* empty */ } }
    if (failed) { p.failures += 1; p.nextAt = now() + backoffMs(p.failures); }
    say(p, 'idle', reason);
  }
  const sendFrame = (p, obj) => {
    if (!p.link || !p.link.open) return false;
    const text = JSON.stringify(obj);
    if (Buffer.byteLength(text, 'utf8') > FRAME_MAX_BYTES) return false;
    return p.link.send(text) !== false;
  };
  const bye = (p, reason, opts) => { sendFrame(p, { t: 'bye', reason }); drop(p, reason, opts); };

  function dial(p) {
    const role = p.role;
    let l;
    try {
      l = linkFactory({
        host, cred, handle: ownHandle, peer: p.handle, role, label: SYNC_LABEL, lane: SYNC_LANE,
        rid: role === 'open' ? newRvId(randomBytes) : null, nO: role === 'open' ? newRvId(randomBytes) : null,
        ttl: role === 'open' ? OPEN_TTL_S : null, WS, ndc, randomBytes, setTimer, clearTimer,
      });
    } catch { p.failures += 1; p.nextAt = now() + backoffMs(p.failures); say(p, 'idle', 'dial-failed'); return; }
    p.link = l;
    say(p, 'dialing');
    l.on('waiting', () => { if (p.link === l) say(p, 'waiting'); });
    l.on('open', (att) => { if (p.link === l) startHandshake(p, att); });
    l.on('message', (m) => {
      if (p.link !== l) return;
      if (p.state !== 'up' && p.queued >= HELLO_QUEUE_MAX) { drop(p, 'hello-flood'); return; }
      p.queued += 1;
      p.queue = p.queue.then(() => onFrame(p, l, m)).catch(() => { if (p.link === l) drop(p, 'frame-error'); }).finally(() => { if (p.link === l) p.queued -= 1; });
    });
    l.on('expired', () => { if (p.link === l) drop(p, 'expired'); });
    l.on('nochannel', () => { if (p.link === l) drop(p, 'no-channel'); });
    l.on('rejected', () => { if (p.link === l) drop(p, 'rejected'); });
    l.on('refused', (status, afterS) => {
      if (p.link !== l) return;
      if (status === 429) pausedUntil = now() + (afterS ? afterS * 1000 : RATE_LIMITED_MS);
      if (status === 403) p.failures = Math.max(p.failures, BACKOFF_MIN.length - 1);
      drop(p, `rv-${status}`);
    });
    l.on('down', (reason) => { if (p.link === l) drop(p, p.state === 'unconfirmed' ? 'unconfirmed' : String(reason || 'down'), { failed: !(p.state === 'up' && now() - p.upAt >= STABLE_MS) }); });
  }

  function startHandshake(p, att) {
    p.att = att;
    say(p, 'hello');
    p.timer = setTimer(() => { p.timer = null; bye(p, p.state === 'unconfirmed' ? 'unconfirmed' : 'hello-timeout'); }, HANDSHAKE_MS);
    if (p.role === 'join' && !sendHello(p)) bye(p, 'no-identity');
  }
  function sendHello(p) {
    const a = p.att;
    const h = buildSyncHello({
      rid: a.rid, role: p.role, handle: ownHandle, peerHandle: p.handle, dtlsSelf: a.localDtls, dtlsPeer: a.remoteDtls,
      nO: a.nO, nJ: a.nJ, gist: ownGist(), ...(sign ? { sign } : {}),
    });
    return !!h && sendFrame(p, h);
  }

  async function onHello(p, l, f) {
    const a = p.att;
    const ctx = { rid: a.rid, role: p.role, ownHandle, peerHandle: p.handle, nO: a.nO, nJ: a.nJ, remoteDtls: a.remoteDtls, localDtls: a.localDtls };
    if (typeof helloGate === 'function') { try { await helloGate(); } catch { /* empty */ } }
    const r = await checkSyncHello(f, ctx, { activeOf: onChain });
    if (p.link !== l) return;
    if (!r.ok) { bye(p, `hello-${r.name}:${r.reason}`); return; }
    if (p.role === 'open' && !sendHello(p)) { bye(p, 'no-identity'); return; }
    const fp = r.identity.keyFp;
    if (p.timer) { clearTimer(p.timer); p.timer = null; }
    p.fp = fp; p.failures = 0; p.nextAt = 0; p.upAt = now(); p.lastRx = now();
    if (!admitted.has(fp)) {
      unannounced.add(fp);
      if (unannounced.size > PENDING_MAX) unannounced.clear();
      remember(fp, p.handle);
    }
    p.announce = unannounced.has(fp);
    say(p, 'up');
    schedulePing(p);
    recheck();
    sendWant(p);
    pumpAll();
  }

  function schedulePing(p) {
    p.ping = setTimer(() => {
      p.ping = null;
      if (p.state !== 'up') return;
      if (now() - p.lastRx > IDLE_MS) { drop(p, 'idle-timeout', { failed: false }); kick(); return; }
      sendFrame(p, { t: 'ping' });
      schedulePing(p);
    }, PING_MS);
  }

  const sendWant = (p) => sendFrame(p, { t: 'want' });

  function pump(p, doc, preempt = false) {
    if (p.state !== 'up' || !p.wanted) return;
    if (p.fp) {
      const on = chainLook(p.fp);
      if (on === false) {
        p.blocked = p.fp;
        bye(p, 'not-in-chain', { failed: false });
        return;
      }
      if (on !== true) return;
    }
    if (doc) {
      if (p.outbox && !preempt) p.again = true;
      else {
        const d = digestOf(doc);
        if (d !== p.sent) {
          p.sent = d;
          const omit = (typeof omitRecord === 'function' || itemGate) ? { omit: (ns, key) => !nsOn(ns) || (typeof omitRecord === 'function' && omitRecord(ns, key) === true) } : {};
          p.outbox = pagesOf(doc, omit);
        }
      }
    }
    while (p.outbox && p.outbox.length) {
      if (p.link.buffered() > BUFFER_HIGH) {
        if (!p.timer) p.timer = setTimer(() => { p.timer = null; pump(p); }, 50);
        return;
      }
      if (!sendFrame(p, { t: 'page', ...p.outbox.shift() })) { drop(p, 'send-failed', { failed: false }); kick(); return; }
    }
    p.outbox = null;
    if (p.again) {
      p.again = false;
      let cur;
      try { cur = store.read(); } catch { return; }
      pump(p, cur);
    }
  }
  let pumpTimer = null;
  let pumpFirst = 0;
  function pumpSoon() {
    const t = now();
    if (pumpTimer) clearTimer(pumpTimer);
    else pumpFirst = t;
    const wait = Math.max(0, Math.min(PUMP_QUIET_MS, pumpFirst + PUMP_MAX_MS - t));
    pumpTimer = setTimer(() => { pumpTimer = null; if (!removed) pumpAll(); }, wait);
  }
  function pumpAll({ preempt = false } = {}) {
    let doc;
    try { doc = store.read(); } catch { return; }
    const d = digestOf(doc);
    if (lastDigest !== null && d !== lastDigest && !mergedSince) preempt = true;
    lastDigest = d;
    mergedSince = false;
    for (const p of peers.values()) pump(p, doc, preempt);
    const top = topOf(doc);
    for (const p of peers.values()) {
      if (p.state !== 'up' || p.held === null || top === null || top < p.held || chainLook(p.fp) !== true) continue;
      const last = rewantAt.get(p.fp);
      if (last !== undefined && Math.abs(now() - last) < REWANT_MIN_MS) { log(`[termtether/sync] peer=${logId(p.handle)} rewant-held`); continue; }
      rewantAt.set(p.fp, now());
      if (rewantAt.size > 1024) rewantAt.clear();
      p.held = null;
      sendWant(p);
    }
  }

  function onWant(p) {
    if (p.announce) {
      p.announce = false;
      if (unannounced.delete(p.fp)) {
        save();
        events.emit('joined', { handle: p.handle, fp: p.fp, from: ownHandle });
      }
    }
    p.wanted = true;
    p.sent = null;
    pump(p, store.read());
  }

  function onPage(p, f) {
    let r;
    try { r = store.merge(p.fp, { recs: f.recs }, itemGate ? { acceptNs: nsOn } : undefined); }
    catch (e) { if (e && e.code === 'bad-page') { bye(p, 'bad-page'); return; } throw e; }
    if (r.refused) log(`[termtether/sync] peer=${logId(p.handle)} refused=${r.refused}`);
    if (r.skipped) log(`[termtether/sync] peer=${logId(p.handle)} skipped=${r.skipped}`);
    if (r.changes.length) { mergedSince = true; events.emit('changes', r.changes, { from: p.handle }); }
    if (removed) return;
    if (r.held !== null && p.state === 'up') p.held = p.held === null ? r.held : Math.min(p.held, r.held);
    members();
    if (removed) return;
    pumpSoon();
  }

  let activeMark = null;
  function releaseIfChainChanged() {
    if (typeof activeSet !== 'function') return;
    let ids;
    try { ids = activeSet(); } catch { return; }
    if (!Array.isArray(ids)) return;
    const mark = ids.filter((fp) => typeof fp === 'string').sort().join('\n');
    if (activeMark === null) { activeMark = mark; return; }
    if (mark === activeMark) return;
    activeMark = mark;
    for (const q of peers.values()) q.blocked = null;
  }
  function members() {
    if (!chainGate) return true;
    const here = chainLook(self);
    if (here === true && removed) removed = false;
    if (here === null) return true;
    if (!here) { leave(); return false; }
    releaseIfChainChanged();
    for (const q of peers.values()) {
      if (!q.fp || !q.link) continue;
      if (chainLook(q.fp) === false) {
        q.blocked = q.fp;
        bye(q, 'not-in-chain', { failed: false });
      }
    }
    return true;
  }

  async function onFrame(p, l, raw) {
    if (p.link !== l) return;
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > FRAME_MAX_BYTES) { bye(p, 'bad-frame'); return; }
    let f;
    try { f = JSON.parse(raw); } catch { bye(p, 'bad-frame'); return; }
    if (!f || typeof f !== 'object' || Array.isArray(f)) { bye(p, 'bad-frame'); return; }
    p.lastRx = now();
    if (p.state === 'hello') {
      if (f.t !== 'hello') { bye(p, 'hello-first'); return; }
      await onHello(p, l, f);
      return;
    }
    if (p.state === 'unconfirmed') { if (f.t === 'bye') drop(p, 'unconfirmed'); return; }
    if (p.state !== 'up') return;
    if (f.t === 'want') onWant(p);
    else if (f.t === 'page') onPage(p, f);
    else if (f.t === 'ping') sendFrame(p, { t: 'pong' });
    else if (f.t === 'pong') { /* empty */ }
    else if (f.t === 'bye') drop(p, 'peer-bye:' + String(f.reason || '').slice(0, 40), { failed: f.reason !== 'closed' });
    else bye(p, 'bad-frame');
  }

  function leave() {
    if (removed) return;
    removed = true;
    for (const p of peers.values()) if (p.link) bye(p, 'removed', { failed: false });
    events.emit('removed');
  }

  let ticking = false;
  let listed = null;
  async function tick({ read = true } = {}) {
    if (halted || ticking) return;
    ticking = true;
    try {
      members();
      if (removed || !enabled()) {
        for (const p of peers.values()) if (p.link) bye(p, 'closed', { failed: false });
        return;
      }
      if (!read && !listed) return;
      if (read) {
        let list = null;
        try { list = await listHandles(); } catch { list = null; }
        if (halted) return;
        if (!Array.isArray(list)) { listed = null; return; }
        const on = new Set();
        for (const h of list) if (h && typeof h.handle === 'string' && HANDLE_RE.test(h.handle) && h.handle !== ownHandle && h.online === true) on.add(h.handle);
        listed = { at: now(), online: on };
      }
      const online = listed.online;
      for (const p of peers.values()) {
        if (online.has(p.handle)) continue;
        if (p.online) { p.online = false; p.failures = 0; p.nextAt = 0; }
        if (p.link && p.state !== 'up') drop(p, 'peer-offline', { failed: false });
      }
      const t = now();
      for (const handle of [...online].sort()) {
        const p = peerOf(handle);
        p.online = true;
        if (p.blocked) {
          const back = chainLook(p.blocked);
          if (back === true) p.blocked = null;
          else continue;
        }
        if (p.link || t < p.nextAt || t < pausedUntil) continue;
        if (p.role === 'open' && [...peers.values()].filter((q) => q.link && q.role === 'open' && q.state !== 'up').length >= SYNC_WAITING_MAX) continue;
        dial(p);
      }
    } finally { ticking = false; }
  }

  let nextRead = 0;
  function kick() {
    if (stopped) return;
    if (tickTimer) clearTimer(tickTimer);
    const t = now();
    if (nextRead <= t) nextRead = t + TICK_MS;
    let due = nextRead;
    if (!removed && listed) {
      for (const p of peers.values()) {
        if (!p.online || p.link) continue;
        const at = Math.max(p.nextAt, pausedUntil);
        if (at > t) due = Math.min(due, at);
      }
    }
    tickTimer = setTimer(() => {
      tickTimer = null;
      const read = now() >= nextRead;
      if (read) nextRead = now() + TICK_MS;
      tick({ read }).finally(kick);
    }, Math.max(1000, due - t));
  }
  let replanTimer = null;
  function replan() {
    if (stopped || replanTimer) return;
    replanTimer = setTimer(() => { replanTimer = null; tick({ read: false }).finally(kick); }, REPLAN_MS);
  }

  function recheck() {
    if (stopped || recheckTimer) return;
    recheckTimer = setTimer(() => {
      recheckTimer = null;
      members();
      if (removed || ![...peers.values()].some((p) => p.state === 'up')) return;
      try { if (digestOf(store.read()) !== lastDigest) pumpAll(); } catch { /* empty */ }
      recheck();
    }, RECHECK_MS);
  }

  events.on('link', ({ state }) => { if (state === 'idle' && !ticking) replan(); });

  return {
    events,
    async start() { if (!stopped) return; stopped = false; halted = false; nextRead = now() + TICK_MS; recheck(); await tick(); kick(); },
    stop() {
      stopped = true; halted = true;
      if (tickTimer) { clearTimer(tickTimer); tickTimer = null; }
      if (recheckTimer) { clearTimer(recheckTimer); recheckTimer = null; }
      if (replanTimer) { clearTimer(replanTimer); replanTimer = null; }
      if (pumpTimer) { clearTimer(pumpTimer); pumpTimer = null; }
      for (const p of peers.values()) if (p.link) bye(p, 'closed', { failed: false });
    },
    tick,
    changed: () => pumpAll({ preempt: true }),
    itemsChanged() {
      if (removed) return;
      for (const p of peers.values()) {
        if (p.state !== 'up' || chainLook(p.fp) !== true) continue;
        p.sent = null;
        sendWant(p);
      }
      pumpAll({ preempt: true });
    },
    chainChanged() {
      if (!chainGate) return;
      if (chainLook(self) === true) {
        for (const q of peers.values()) q.blocked = null;
        activeMark = null;
      }
      members();
    },
    status: () => ({
      enabled: !!enabled(), removed, pausedUntil,
      peers: [...peers.values()].map((p) => ({ handle: p.handle, online: p.online, role: p.role, state: p.state, reason: p.reason, fp: p.fp, failures: p.failures, nextAt: p.nextAt, upAt: p.upAt, lastRx: p.lastRx })),
    }),
  };
}
