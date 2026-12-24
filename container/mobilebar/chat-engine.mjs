
import { EventEmitter } from 'node:events';
import { randomBytes as cryptoRandom } from 'node:crypto';
import { newRvId } from './collab-link.mjs';
import { dmConv, ulid } from './chat-msg.mjs';
import { hlcRecv, hlcSend } from './chat-hlc.mjs';
import { signChatMessage } from './chat-sign.mjs';
import { appendChat } from './chat-store.mjs';
import { createChatSession } from './chat-engine-link.mjs';
import { createChatTrust } from './chat-engine-trust.mjs';
import { createPresence, createRelayLimiter, sharedState } from './chat-engine-presence.mjs';
import { msgFrame } from './chat-engine-wire.mjs';
import { MUX_PERSONS_MAX, createMux } from './chat-engine-mux.mjs';

export const WAITING_MAX = MUX_PERSONS_MAX;
export const SINGLE_WAITING_MAX = 4;
export const PAIRED_RETRY_MS = Object.freeze([5_000, 30_000, 120_000, 600_000]);
export const PRESENCE_DIALS_PER_HOUR = 20;
export const FANOUT_WAIT_MS = 3_000;
export const WAIT_TTL_S = 4 * 3600;
export const JOINS_PER_HOUR = 100;
export const OFFLINE_GRACE_MS = 5_000;
export const RECHECK_MS = 10_000;
export const RELAY_RETRY_MS = 3_600_000;
export const SLOT_BUSY_RETRY_MS = 5 * 60_000;
export const DENIED_RETRY_MS = 30 * 60_000;
export const DOWN_RETRY_MS = Object.freeze([5_000, 30_000, 120_000, 600_000]);
export const SENT_MAX = 4096;
export const REPAIR_MS = Object.freeze([10_000, 60_000, 300_000]);
export const REPAIR_MAX = REPAIR_MS.length;
const NOT_FAILED = new Set(['idle', 'peer-bye', 'shutdown', 'offline', 'untrusted', 'closed', 'mux', 'expired']);

export function failStep(reason) {
  const r = String(reason || '');
  if (/^down:(ice-|connect-timeout|no-offer|no-answer|peer-error|channel-|no-fingerprint|bad-fingerprint)/.test(r)) return 'webrtc';
  if (/^(refused:|down:|rejected$|slot:)/.test(r)) return r.startsWith('slot:') ? 'slot' : 'relay';
  if (/^(handshake-timeout|no-hello|frame:|shape:|binding:|fingerprint:|signature:|gist:|pin:)/.test(r)) return 'hello';
  if (/^(held:|person-mismatch|own-box|pin-conflict|people-store|refused$|decide$|not-trusted|blocked|not-verified|not-in-chain|chain|no-chain|identity-mismatch)/.test(r)) return 'chain';
  return 'frame';
}
const logSafe = (v) => String(v == null ? '' : v).replace(/[^a-z0-9:_.-]/gi, '?').slice(0, 48);
const HOUR_MS = 3_600_000;

export function createChatEngine(deps = {}) {
  if (deps.switchOn !== true) return null;
  const {
    dial, ownHandle, ownId, ownGist = () => null, key, sign, ownChain, peopleStore, suspendedIds,
    proof, readChainCache, writeChainCache, store, shareAway = () => true, readReceipts = () => false,
    maxWaiting = WAITING_MAX, waitTtlS = WAIT_TTL_S, idleMs, randomBytes = cryptoRandom,
    now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = () => {},
  } = deps;
  const events = new EventEmitter();
  const trust = createChatTrust({ peopleStore, suspendedIds, ownGithubId: ownId });
  const presence = createPresence();
  const limiter = createRelayLimiter({ now });
  const seen = new Map();
  const waiting = new Map();
  const live = new Map();
  const joins = new Map();
  const backoff = new Map();
  const lastTalk = new Map();
  const sent = new Map();
  const timers = new Map();
  const joinsSpent = [];
  const presenceSpent = [];
  const churn = new Map();
  const muxed = new WeakSet();
  const readied = new WeakSet();
  const fails = new Map();
  const repairs = new Map();
  let muxNoted = null;
  const slotNoted = new Map();
  const muxBack = { until: 0, n: 0 };
  let fanoutDue = false;
  let mode = 'mux';
  let mux = null;
  let hlc = null;
  let relay = 'ok';
  let stopped = false;

  const arm = (name, ms, fn) => { disarm(name); timers.set(name, setTimer(() => { timers.delete(name); fn(); }, Math.max(0, ms))); };
  function disarm(name) { const t = timers.get(name); if (t) { clearTimer(t); timers.delete(name); } }
  const me = () => { try { return ownId(); } catch { return null; } };
  const boxState = () => presence.state();
  const told = () => sharedState(boxState(), (() => { try { return shareAway() !== false; } catch { return true; } })());
  const emit = (name, v) => { try { events.emit(name, v); } catch { /* empty */ } };

  function setSeen(id, state) {
    const prev = seen.get(id);
    seen.set(id, { state, at: now() });
    if (!prev || prev.state !== state) emit('presence', { id, state });
  }

  function readySession(id) {
    const set = live.get(id);
    if (!set) return null;
    let best = null;
    for (const s of set) if (s.state === 'ready' && (!best || s.lastFrame > best.lastFrame)) best = s;
    return best;
  }

  function sessionDeps(role, id, link) {
    let k = null;
    try { k = key(); } catch { k = null; }
    return {
      link, role, expect: id, ownHandle, ownId: me(), ownGist, key: { privJwk: k && k.privJwk }, sign, ownChain,
      trust, peopleStore, proof, readChainCache, writeChainCache, now, setTimer, clearTimer,
      ...(idleMs ? { idleMs } : {}),
      presence: told,
      on: {
        paired: (s) => onPaired(s),
        ready: (s) => onReady(s),
        frame: (s, p) => onFrame(s, p),
        closed: (s, reason) => onClosed(s, reason),
      },
    };
  }

  function track(s) {
    let set = live.get(s.expect);
    if (!set) { set = new Set(); live.set(s.expect, set); }
    set.add(s);
  }

  function onPaired(s) {
    if (s.role !== 'open') return;
    const id = s.expect;
    if (waiting.get(id) === s) waiting.delete(id);
    track(s);
    const n = churn.get(id) || 0;
    churn.set(id, n + 1);
    if (n > 0) {
      const b = backoff.get(id) || { until: 0, n: 0 };
      b.until = Math.max(b.until, now() + PAIRED_RETRY_MS[Math.min(n - 1, PAIRED_RETRY_MS.length - 1)]);
      backoff.set(id, b);
    }
    queueMicrotask(() => ensureSlots());
  }

  function onReady(s) {
    track(s);
    readied.add(s);
    fails.delete(s.expect);
    repairs.delete(s.expect);
    disarm(`r:${s.expect}`);
    churn.delete(s.expect);
    lastTalk.set(s.expect, now());
    limiter.told(s.expect, told());
  }

  function onClosed(s, reason) {
    const id = s.expect;
    const set = live.get(id);
    if (set) { set.delete(s); if (!set.size) live.delete(id); }
    const slot = waiting.get(id) === s;
    if (slot) {
      waiting.delete(id);
      if (!NOT_FAILED.has(reason) && !String(reason).startsWith('slot:')) slotNote(id, logSafe(reason), `[termtether/chat] slot failed: peer=${id} step=${failStep(reason)} reason=${logSafe(reason)}`);
      onSlotClosed(id, reason, s.retryAfter);
    } else if (!readied.has(s) && !NOT_FAILED.has(reason) && !String(reason).startsWith('slot:')) pairingFailed(s, reason);
    if (reason === 'offline') setSeen(id, 'offline');
    emit('closed', { id, role: s.role, reason });
  }

  function pairingFailed(s, reason) {
    const id = s.expect;
    const step = failStep(reason);
    fails.set(id, { step, reason: logSafe(reason), at: now() });
    log(`[termtether/chat] pairing failed: peer=${id} role=${s.role} step=${step} reason=${logSafe(reason)}`);
    if (s.role === 'join') limiter.lost(id);
    repair(id);
  }

  function slotNote(id, kind, line) {
    if (slotNoted.get(id) === kind) return;
    slotNoted.set(id, kind);
    log(line);
  }

  function slotHeld(id) {
    const kind = slotNoted.get(id);
    if (kind == null) return;
    slotNoted.delete(id);
    log(`[termtether/chat] slot held: peer=${id} after=${kind}`);
  }

  function repair(id) {
    if (stopped || boxState() === 'offline' || relay !== 'ok') return;
    if (timers.has(`r:${id}`)) return;
    const n = repairs.get(id) || 0;
    if (n >= REPAIR_MAX) return;
    repairs.set(id, n + 1);
    arm(`r:${id}`, REPAIR_MS[n], () => {
      if (stopped || boxState() === 'offline' || readySession(id) || joins.has(id) || !trust.allowed(id)) return;
      limiter.again(id, told());
      pump(id);
    });
  }

  function onSlotClosed(id, reason, retryAfter) {
    if (stopped || boxState() === 'offline') return;
    if (reason === 'refused:400') { relayDown(); return; }
    const b = backoff.get(id) || { until: 0, n: 0 };
    let wait;
    if (reason === 'expired') wait = 0;
    else if (reason === 'refused:409') wait = SLOT_BUSY_RETRY_MS;
    else if (reason === 'refused:429') wait = retryAfter ? retryAfter * 1000 : SLOT_BUSY_RETRY_MS;
    else if (reason === 'refused:401' || reason === 'refused:403') wait = DENIED_RETRY_MS;
    else if (reason === 'untrusted' || reason === 'shutdown') return;
    else { wait = DOWN_RETRY_MS[Math.min(b.n, DOWN_RETRY_MS.length - 1)]; b.n += 1; }
    b.until = now() + wait;
    backoff.set(id, b);
    arm('slots', wait, ensureSlots);
  }

  function relayDown() {
    if (relay === 'no-chat-lane') return;
    relay = 'no-chat-lane';
    log('[termtether/chat] the relay has no chat lane: chat holds no slots until the relay gains a chat lane');
    closeSlots('shutdown');
    emit('relay', { state: relay });
    disarm('mux-probe');
    arm('relay', RELAY_RETRY_MS, () => { relay = 'ok'; mode = 'mux'; emit('relay', { state: relay }); ensureSlots(); });
  }

  function closeSlots(reason) {
    const slots = [...waiting.values()];
    waiting.clear();
    for (const s of slots) s.close(reason);
    if (mux) { const m = mux; mux = null; m.close(); }
  }

  function openMux() {
    let socket;
    try { socket = dial({ role: 'open', ttl: waitTtlS }); } catch { muxGone(null, 'down:dial-failed'); return false; }
    const m = createMux({
      socket, now, setTimer, clearTimer,
      on: { ack: (id, kind, retryAfter) => onAck(m, id, kind, retryAfter), gone: (reason, retryAfter) => muxGone(m, reason, retryAfter) },
    });
    mux = m;
    return true;
  }

  function onAck(m, id, kind, retryAfter) {
    if (mux !== m) return;
    if (fanoutDue) queueMicrotask(fanout);
    if (kind === 'waiting') {
      muxBack.n = 0;
      if (muxNoted != null) { log(`[termtether/chat] relay socket held: after=${muxNoted}`); muxNoted = null; }
      const b = backoff.get(id);
      if (b) b.n = 0;
      slotHeld(id);
      return;
    }
    const s = waiting.get(id);
    if (s && muxed.has(s)) { waiting.delete(id); s.close(`slot:${kind}`); }
    slotNote(id, logSafe(kind), `[termtether/chat] slot refused: peer=${id} step=slot reason=${logSafe(kind)}${retryAfter ? ` retry_after=${retryAfter}` : ''}`);
    if (kind === 'rate') onSlotClosed(id, 'refused:429', retryAfter);
    else if (kind === 'refused') onSlotClosed(id, 'refused:403');
    else onSlotClosed(id, 'refused:409');
  }

  function muxGone(m, reason, retryAfter) {
    if (m && mux !== m) return;
    mux = null;
    if (fanoutDue) queueMicrotask(fanout);
    for (const [id, s] of [...waiting]) if (muxed.has(s)) { waiting.delete(id); s.close('mux'); }
    if (stopped || boxState() === 'offline' || relay !== 'ok') return;
    if ((reason === 'refused:400' || reason === 'unsupported') && !(m && m.acked)) { singleMode(); return; }
    if (reason !== 'expired' && muxNoted !== logSafe(reason)) {
      muxNoted = logSafe(reason);
      log(`[termtether/chat] relay socket failed: step=relay reason=${muxNoted}`);
    }
    let wait;
    if (reason === 'expired') wait = 0;
    else if (reason === 'refused:409') wait = SLOT_BUSY_RETRY_MS;
    else if (reason === 'refused:429') wait = retryAfter ? retryAfter * 1000 : SLOT_BUSY_RETRY_MS;
    else if (reason === 'refused:401' || reason === 'refused:403') wait = DENIED_RETRY_MS;
    else { wait = DOWN_RETRY_MS[Math.min(muxBack.n, DOWN_RETRY_MS.length - 1)]; muxBack.n += 1; }
    muxBack.until = now() + wait;
    arm('slots', wait, ensureSlots);
  }

  function singleMode() {
    mode = 'single';
    log('[termtether/chat] the relay does not hold many chat slots on one socket: one socket per slot');
    arm('mux-probe', RELAY_RETRY_MS, () => {
      if (mode !== 'single') return;
      mode = 'mux';
      for (const [id, s] of [...waiting]) { waiting.delete(id); s.close('shutdown'); }
      ensureSlots();
    });
    queueMicrotask(() => ensureSlots());
  }

  const slotCap = () => Math.max(0, Math.min(maxWaiting, mode === 'mux' ? MUX_PERSONS_MAX : SINGLE_WAITING_MAX));

  function wanted(contacts) {
    return [...contacts].sort((a, b) => ((lastTalk.get(b) || 0) - (lastTalk.get(a) || 0)) || a - b).slice(0, slotCap());
  }

  function ensureSlots() {
    if (stopped || boxState() === 'offline' || relay !== 'ok') return;
    const t = trust.read();
    const want = new Set(wanted(t.contacts));
    for (const [id, s] of [...waiting]) {
      if (!t.contacts.includes(id)) { waiting.delete(id); s.close('untrusted'); }
    }
    if (mode === 'mux' && !mux) {
      if (muxBack.until > now()) { arm('slots', muxBack.until - now(), ensureSlots); return; }
      if (!want.size || !openMux()) return;
    }
    const cap = slotCap();
    let soonest = null;
    for (const id of want) {
      if (waiting.has(id)) continue;
      if (waiting.size >= cap) break;
      const b = backoff.get(id);
      if (b && b.until > now()) { soonest = soonest == null ? b.until : Math.min(soonest, b.until); continue; }
      openSlot(id);
    }
    if (soonest != null) arm('slots', soonest - now(), ensureSlots);
  }

  function openSlot(id) {
    const rid = newRvId(randomBytes);
    const nO = newRvId(randomBytes);
    const viaMux = mode === 'mux' && mux;
    let link;
    try {
      const o = { role: 'open', person: id, rid, nO, ttl: waitTtlS, caps: true };
      if (viaMux) o.WS = mux.channel(id, rid, nO);
      link = dial(o);
    } catch { onSlotClosed(id, 'dial-failed'); return; }
    const s = createChatSession(sessionDeps('open', id, link));
    if (viaMux) muxed.add(s);
    waiting.set(id, s);
    link.on('waiting', () => {
      const b = backoff.get(id);
      if (b) b.n = 0;
      if (viaMux) return;
      slotHeld(id);
      if (fanoutDue) queueMicrotask(fanout);
    });
  }

  function budgetWait(spent, max) {
    const t = now();
    while (spent.length && t - spent[0] >= HOUR_MS) spent.shift();
    return spent.length < max ? 0 : Math.max(1, HOUR_MS - (t - spent[0]));
  }

  function spend(spent, max) {
    if (budgetWait(spent, max) > 0) return false;
    spent.push(now());
    return true;
  }

  function sessionWith(id, { presence: forPresence = false } = {}) {
    const up = readySession(id);
    if (up) return Promise.resolve({ session: up });
    if (joins.has(id)) return joins.get(id);
    if (relay !== 'ok') return Promise.resolve({ session: null, reason: 'relay' });
    const paid = forPresence ? spend(presenceSpent, PRESENCE_DIALS_PER_HOUR) : spend(joinsSpent, JOINS_PER_HOUR);
    if (!paid) return Promise.resolve({ session: null, reason: 'rate' });
    const p = new Promise((resolve) => {
      let link;
      try { link = dial({ role: 'join', person: id, caps: true }); } catch { resolve({ session: null, reason: 'dial-failed' }); return; }
      const d = sessionDeps('join', id, link);
      const inner = d.on;
      d.on = {
        ...inner,
        ready: (s) => { inner.ready(s); resolve({ session: s }); },
        closed: (s, reason) => {
          inner.closed(s, reason);
          if (reason === 'refused:400') relayDown();
          resolve({ session: null, reason });
        },
      };
      track(createChatSession(d));
    });
    const done = p.then((r) => { joins.delete(id); return r; });
    joins.set(id, done);
    return done;
  }

  function pump(id, contacts = null) {
    if (stopped) return;
    if (!(contacts ? contacts.includes(id) : trust.allowed(id))) { limiter.forget(id); return; }
    if (!readySession(id) && !joins.has(id) && limiter.pending(id) != null) {
      const wait = budgetWait(presenceSpent, PRESENCE_DIALS_PER_HOUR);
      if (wait > 0) { arm(`p:${id}`, wait, () => pump(id)); return; }
    }
    const state = limiter.take(id);
    if (state == null) {
      const wait = limiter.waitMs(id);
      if (wait != null) arm(`p:${id}`, wait, () => pump(id));
      return;
    }
    const up = readySession(id);
    if (up) {
      const f = up.frame('presence', { state, at: now() });
      if (f) up.send(f);
      return;
    }
    if (state === 'offline' || boxState() !== 'offline') sessionWith(id, { presence: true });
  }

  function relayPresence(ids, contacts = null) {
    const state = told();
    for (const id of ids) {
      if (!limiter.want(id, state)) continue;
      contacts ??= trust.read().contacts;
      pump(id, contacts);
    }
  }

  function fanout() {
    if (!fanoutDue) return;
    fanoutDue = false;
    disarm('fanout');
    if (stopped || boxState() === 'offline') return;
    const { contacts } = trust.read();
    relayPresence(contacts, contacts);
  }

  function believedOnline() {
    return [...seen].filter(([, v]) => v.state === 'active' || v.state === 'away').map(([id]) => id);
  }

  function goOffline() {
    relayPresence(believedOnline());
    arm('offline', OFFLINE_GRACE_MS, () => {
      if (boxState() !== 'offline') return;
      closeAll('offline');
    });
  }

  function closeAll(reason) {
    closeSlots(reason);
    for (const set of [...live.values()]) for (const s of [...set]) s.close(reason);
    live.clear();
    for (const name of [...timers.keys()]) if (name.startsWith('p:') || name.startsWith('r:') || name === 'slots' || name === 'recheck' || name === 'fanout') disarm(name);
  }

  function recheck() {
    if (stopped) return;
    const t = trust.read();
    for (const [id, set] of [...live]) {
      if (t.contacts.includes(id)) continue;
      for (const s of [...set]) s.close('untrusted');
      seen.delete(id);
      limiter.forget(id);
    }
    for (const id of new Set([...fails.keys(), ...repairs.keys(), ...slotNoted.keys()])) {
      if (t.contacts.includes(id)) continue;
      fails.delete(id);
      repairs.delete(id);
      slotNoted.delete(id);
      disarm(`r:${id}`);
    }
    ensureSlots();
    if (boxState() !== 'offline') arm('recheck', RECHECK_MS, recheck);
  }

  function onFrame(s, p) {
    const id = s.peer.githubId;
    if (p.t === 'presence') { setSeen(id, p.body.state); return; }
    if (p.t === 'msg') { onMsg(s, p); return; }
    if (p.t === 'rcpt-delivered') {
      const mine = sent.get(p.body.id);
      if (!mine || mine.to !== id) return;
      emit('delivered', { conv: s.conv, id: p.body.id, from: id, delivered_at: p.body.delivered_at });
      return;
    }
    if (p.t === 'rcpt-read') emit('read', { conv: s.conv, from: id, up_to_hlc: p.body.up_to_hlc, read_at: p.body.read_at });
  }

  function onMsg(s, p) {
    const id = s.peer.githubId;
    const t = now();
    const merged = hlcRecv(hlc, p.body.hlc, t);
    if (merged.ok) hlc = merged.hlc;
    const got = appendChat(p.line, { ...store, now: t, chainLines: s.peer.chainLines, pair: s.pairFor(p.body.v) });
    const optOut = !got.ok && got.rule === 'opt-out';
    if (!got.ok && !optOut) { log(`[termtether/chat] message not stored: ${got.rule}`); return; }
    lastTalk.set(id, t);
    setSeen(id, (seen.get(id) && seen.get(id).state !== 'offline') ? seen.get(id).state : 'active');
    const f = s.frame('rcpt-delivered', { id: p.body.id, delivered_at: t });
    if (f) s.send(f);
    if (got.ok && got.stored === false) return;
    emit('message', { conv: s.conv, from: id, message: p.body, stored: got.ok && got.stored === true });
  }

  async function send({ to, text, replyTo } = {}) {
    if (stopped) return { ok: false, reason: 'stopped' };
    if (boxState() === 'offline') return { ok: false, reason: 'no-session' };
    if (!trust.allowed(to)) return { ok: false, reason: 'not-a-contact' };
    const own = me();
    let k = null;
    try { k = key(); } catch { k = null; }
    if (!own || !k || !k.privJwk || !k.fp) return { ok: false, reason: 'identity' };
    if (!signChatMessage(k.privJwk, draft(1, dmConv(own, to), own, k.fp, now(), text, replyTo))) return { ok: false, reason: 'shape' };
    const got = await sessionWith(to);
    if (!got.session) {
      if (got.reason === 'offline') setSeen(to, 'offline');
      return { ok: false, reason: got.reason === 'offline' ? 'offline' : (got.reason || 'offline') };
    }
    const v = await got.session.msgVersion();
    if (stopped) return { ok: false, reason: 'stopped' };
    const conv = got.session.convFor(v);
    const pair = got.session.pairFor(v);
    if (!conv || !pair) return { ok: false, reason: 'identity' };
    const t = now();
    const next = hlcSend(hlc, t);
    if (!next.ok) return { ok: false, reason: 'hlc' };
    const id = ulid(t, randomBytes(10));
    const line = signChatMessage(k.privJwk, { ...draft(v, conv, pair[0], k.fp, t, text, replyTo), id, hlc: next.hlc });
    const frame = line && msgFrame(line);
    if (!frame) return { ok: false, reason: 'shape' };
    hlc = next.hlc;
    sent.set(id, { to, conv });
    while (sent.size > SENT_MAX) sent.delete(sent.keys().next().value);
    if (!got.session.send(frame)) { sent.delete(id); return { ok: false, reason: 'send' }; }
    lastTalk.set(to, now());
    const stored = appendChat(line, { ...store, now: now(), chainLines: ownChain(), pair });
    return { ok: true, id, conv, state: 'sent', stored: stored.ok && stored.stored === true, ...(stored.ok ? {} : { store: stored.rule }) };
  }

  function draft(v, conv, author, box, t, text, replyTo) {
    const m = { v, conv, id: ulid(t, Buffer.alloc(10)), author, box, hlc: { t, c: 0 }, sent_at: t, kind: 'text', text };
    if (replyTo != null) m.reply_to = replyTo;
    return m;
  }

  async function sendRead({ to, upToHlc } = {}) {
    let enabled = false;
    try { enabled = readReceipts() === true; } catch { enabled = false; }
    if (!enabled) return { ok: false, reason: 'read-receipts-off' };
    if (stopped || boxState() === 'offline') return { ok: false, reason: 'no-session' };
    if (!trust.allowed(to)) return { ok: false, reason: 'not-a-contact' };
    const got = await sessionWith(to);
    if (!got.session) return { ok: false, reason: got.reason || 'offline' };
    const f = got.session.frame('rcpt-read', { up_to_hlc: upToHlc, read_at: now() });
    if (!f) return { ok: false, reason: 'shape' };
    return { ok: got.session.send(f) };
  }

  function onPresence(sessionId, input) {
    if (stopped) return { ok: false, reason: 'stopped' };
    const r = presence.update(sessionId, input);
    if (!r.ok || !r.changed) return r;
    if (r.to === 'offline') { goOffline(); return r; }
    disarm('offline');
    if (r.from === 'offline') {
      repairs.clear();
      slotNoted.clear();
      muxNoted = null;
      fanoutDue = true;
      arm('fanout', FANOUT_WAIT_MS, fanout);
      ensureSlots();
      arm('recheck', RECHECK_MS, recheck);
      if (relay !== 'ok') fanout();
      return r;
    }
    relayPresence(believedOnline());
    return r;
  }

  function status() {
    return {
      presence: boxState(), shared: told(), relay, slots: mode === 'single' ? 'single' : (mux ? 'mux' : 'none'),
      waiting: [...waiting.keys()].sort((a, b) => a - b),
      live: [...live.keys()].sort((a, b) => a - b),
      contacts: [...seen].map(([id, v]) => ({ id, state: v.state, at: v.at })).sort((a, b) => a.id - b.id),
      failed: [...fails].map(([id, f]) => ({ id, step: f.step, reason: f.reason, at: f.at })).sort((a, b) => a.id - b.id),
    };
  }

  function shutdown() {
    if (stopped) return;
    closeAll('shutdown');
    for (const name of [...timers.keys()]) disarm(name);
    presence.clear();
    stopped = true;
  }

  return { events, presence: onPresence, send, sendRead, status, recheck, shutdown };
}
