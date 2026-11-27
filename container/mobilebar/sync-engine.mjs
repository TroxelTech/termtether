
import { EventEmitter } from 'node:events';
import { randomBytes as cryptoRandom, createHash } from 'node:crypto';
import { connectLink, newRvId } from './collab-link.mjs';
import { MEMBERS_NS, buildSyncHello, checkSyncHello, admitPeer, selfState, memberOf, tombsOf, createVerifier } from './sync-members.mjs';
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
export const REWANT_MIN_MS = HOUR_MS;
export const PUMP_QUIET_MS = 300;
export const PUMP_MAX_MS = 2000;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

export const backoffMs = (failures) => BACKOFF_MIN[Math.min(Math.max(failures, 1), BACKOFF_MIN.length) - 1] * 60_000;
export const roleFor = (own, peer) => (own < peer ? 'open' : 'join');

export const logId = (handle) => createHash('sha256').update(String(handle)).digest('hex').slice(0, 8);

export function createSyncEngine({
  host, cred, ownHandle, self, store, WS, ndc,
  listHandles, gist, ownGithubId = () => null, ownGist = () => null, sign,
  enabled = () => true,
  link: linkFactory = connectLink,
  now = Date.now, randomBytes = cryptoRandom, setTimer = setTimeout, clearTimer = clearTimeout, log = () => {},
}) {
  const events = new EventEmitter();
  const peers = new Map();
  let pausedUntil = 0;
  let removed = false;
  let stopped = true;
  let halted = false;
  let tickTimer = null;
  let recheckTimer = null;
  let lastDigest = null;
  const rewantAt = new Map();
  const unannounced = new Set();

  const peerOf = (handle) => {
    let p = peers.get(handle);
    if (!p) {
      p = { handle, online: false, link: null, state: 'idle', role: roleFor(ownHandle, handle), failures: 0, nextAt: 0,
        fp: null, ask: null, att: null, wanted: false, sent: null, outbox: null, again: false, held: null, queued: 0, announce: false, timer: null, ping: null, lastRx: 0, queue: Promise.resolve(), upAt: 0, reason: '' };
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
    const before = typeof f.fp === 'string' ? tombsOf(store, f.fp) : [];
    const r = await checkSyncHello(f, ctx, { gist, ownGithubId, stateOf: (fp) => memberOf(store.read(), fp).state });
    if (p.link !== l) return;
    if (!r.ok) { bye(p, `hello-${r.name}:${r.reason}`); return; }
    if (p.role === 'open' && !sendHello(p)) { bye(p, 'no-identity'); return; }
    const fp = r.identity.keyFp;
    const was = memberOf(store.read(), fp).state;
    if (was === 'unknown') {
      p.ask = fp;
      events.emit('request', { handle: p.handle, fp, gist: r.identity.gistId, pub: f.pub });
      if (p.role === 'open') { say(p, 'unconfirmed'); return; }
      bye(p, 'unconfirmed');
      return;
    }
    let how;
    try { how = admitPeer(store, { fp, handle: p.handle, gist: r.identity.gistId, pub: f.pub }, { self, now, before }); }
    catch (e) {
      if (!e || (e.code !== 'member-cap' && e.code !== 'too-many-keys')) throw e;
      log(`[termtether/sync] peer=${logId(p.handle)} no-entry=${e.code}`);
      how = was === 'member' ? 'known' : 'joined';
    }
    if (how === 'removed') { bye(p, 'removed'); return; }
    if (how === 'pending') { bye(p, 'recheck', { failed: false }); return; }
    if (p.timer) { clearTimer(p.timer); p.timer = null; }
    p.fp = fp; p.ask = null; p.failures = 0; p.nextAt = 0; p.upAt = now(); p.lastRx = now();
    say(p, 'up');
    known.set(fp, 'member');
    if (how === 'joined' || how === 'readmitted') { unannounced.add(fp); if (unannounced.size > 1024) unannounced.clear(); }
    p.announce = unannounced.has(fp);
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
    if (doc) {
      if (p.outbox && !preempt) p.again = true;
      else {
        const d = digestOf(doc);
        if (d !== p.sent) { p.sent = d; p.outbox = pagesOf(doc); }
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
    lastDigest = digestOf(doc);
    for (const p of peers.values()) pump(p, doc, preempt);
    const top = topOf(doc);
    for (const p of peers.values()) {
      if (p.state !== 'up' || p.held === null || top === null || top < p.held) continue;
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
      if (unannounced.delete(p.fp)) events.emit('joined', { handle: p.handle, fp: p.fp, from: ownHandle });
    }
    p.wanted = true;
    p.sent = null;
    pump(p, store.read());
  }

  function onPage(p, f) {
    let r;
    try { r = store.merge(p.fp, { recs: f.recs }); }
    catch (e) { if (e && e.code === 'bad-page') { bye(p, 'bad-page'); return; } throw e; }
    if (r.refused) log(`[termtether/sync] peer=${logId(p.handle)} refused=${r.refused}`);
    if (r.changes.length) events.emit('changes', r.changes, { from: p.handle });
    if (removed) return;
    if (r.held !== null && p.state === 'up') p.held = p.held === null ? r.held : Math.min(p.held, r.held);
    members(p.handle);
    if (removed) return;
    verify();
    pumpSoon();
  }

  const known = new Map();
  function members(from) {
    const doc = store.read();
    const recs = doc.ns && Object.hasOwn(doc.ns, MEMBERS_NS) ? Object.keys(doc.ns[MEMBERS_NS]) : [];
    let grew = false;
    for (const fp of recs) {
      const m = memberOf(doc, fp);
      const was = known.get(fp);
      if (m.state === was) continue;
      known.set(fp, m.state);
      if (fp === self) { if (m.state === 'removed') { leave(); return false; } continue; }
      if (m.state === 'removed') { for (const q of peers.values()) if (q.fp === fp && q.link) bye(q, 'removed'); }
      else if (m.state === 'member') { grew = true; events.emit('joined', { handle: m.handle, fp, from }); }
    }
    if (known.size > 1024) known.clear();
    if (grew) for (const q of peers.values()) if (q.state === 'up') sendWant(q);
  }
  const verifier = createVerifier({ store, gist, ownGithubId, self, now });
  function verify() {
    verifier.scan().then((got) => { if (got.length && !halted && !removed) { members('verified'); pumpAll(); } }).catch(() => { /* empty */ });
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
      if (!removed && selfState(store, self) === 'removed') leave();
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
      let doc = null;
      for (const p of peers.values()) {
        if (!p.ask || p.link || t >= p.nextAt) continue;
        try { doc = doc || store.read(); } catch { break; }
        if (memberOf(doc, p.ask).state !== 'unknown') { p.ask = null; p.failures = 0; p.nextAt = 0; }
      }
      for (const handle of [...online].sort()) {
        const p = peerOf(handle);
        p.online = true;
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
      if (![...peers.values()].some((p) => p.state === 'up')) return;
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
    status: () => ({
      enabled: !!enabled(), removed, pausedUntil,
      peers: [...peers.values()].map((p) => ({ handle: p.handle, online: p.online, role: p.role, state: p.state, reason: p.reason, fp: p.fp, failures: p.failures, nextAt: p.nextAt, upAt: p.upAt, lastRx: p.lastRx })),
    }),
  };
}
