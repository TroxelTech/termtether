
import { EventEmitter } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { createHash, randomBytes as cryptoRandom } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { checkHelloV2, buildHelloV2, decideChain, ownerHoldNotice, peerHoldSentence } from './collab-hello.mjs';
import {
  parseFrame, checkOutboundText, createInboundMeter, msgFrame, heldFrame, ackFrame, byeFrame, pingFrame, pongFrame,
  fileFrame, ulid, utf8Bytes, REJECTS_TO_CLOSE, chainFrames, takeChainPart, CHAIN_PARTS_MAX, CHAIN_TOTAL_MAX,
} from './collab-wire.mjs';
import { chooseCopy, verifyChain } from './chain-core.mjs';
import { connectLink, newRvId } from './collab-link.mjs';
import { CAP_READ, READ_RECEIPTS_KEY, capsFrame, readFrame, parseCapsFrame, maxCursor, acceptRead } from './collab-receipts.mjs';
import { createCollabStore, collabStateBases, isRelayRow } from './collab-store.mjs';
import { effectiveSettings, readStore, settingsFile, SCOPE_PRODUCT } from './settings.mjs';
import { createTransfers, TRANSFERS_MAX } from './collab-transfers.mjs';
import { openSource, closeSource } from './collab-file-source.mjs';
import { saveQuarantined, saveRoots } from './collab-save.mjs';
import { isTrustedPerson, isBlockedId, peersPath } from './collab-peers.mjs';
import { CHAIN_ID_RE, advanceChainPin, createPeopleStore, peoplePath, liftedChainsIn } from './collab-people.mjs';

const hasOwn = (o, k) => !!o && typeof o === 'object' && typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
import { socialDir, readChain, readState, CHAIN_FILE, STATE_FILE } from './social-store.mjs';
import { createSyncStore, syncPath } from './sync-store.mjs';
import { flaggedTrusts, revokedKeyFps } from './trust-review.mjs';
import { boxOwnFingerprint } from './identity.mjs';

export const COLLAB_MAX = 8;
export const RELAY_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;
export const HANDSHAKE_MS = 15_000;
export const JOIN_TTL_DEFAULT_S = 3600;
export const JOIN_TTL_MIN_S = 60;
export const LIFE_DEFAULT_S = 8 * 3600;
export const LIFE_MAX_S = 24 * 3600;
export const IDLE_DEFAULT_S = 1800;
export const JOIN_WAIT_DEFAULT_S = 60;
export const GLARE_FAST_MS = Object.freeze([5_000, 10_000, 20_000, 40_000, 60_000]);
export const GLARE_RECHECK_MS = GLARE_FAST_MS[0];
export const GLARE_SLOW_MS = 300_000;
export const GLARE_TRIES_PER_HOUR = 24;
export const GLARE_RATE_LIMITED_MS = 300_000;
const HOUR_MS = 3_600_000;
export const PING_MS = 30_000;
export const RECHECK_MS = 5_000;
export const PERSON_RETRY_MS = 5 * 60 * 1000;
export const OPENER_REJECTS_MAX = 5;
const PERSON_SLOT = Symbol('person-slot');
const CHAIN_SLOT = Symbol('chain-slot');
const FINAL_REFUSALS = new Set(['bad-chain']);
export const PACE_MSGS_PER_S = 8;
export const PACE_BYTES_PER_MIN = 896 * 1024;
export const SEND_QUEUE_MAX = 64;
export const QUEUE_SAVE_MS = 1000;
export const BYE_LINGER_MS = 500;
export const BYE_LINGER_MAX_MS = 3000;
export const RECONNECT_MAX_MS = 30 * 60 * 1000;
export const RID_BUMPS_MAX = 8;

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
export const NOTE_MAX = 200;
export const CURSORS_MAX = 32;
const CURSOR_KEY_RE = /^[A-Za-z0-9:%._-]{1,128}$/;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const FINAL = new Set(['closed', 'expired']);
const LIVE_AFTER_VERIFY = new Set(['open', 'confirming', 'held', 'reconnecting']);

const clampInt = (v, lo, hi, dflt) => {
  const n = Number(v);
  if (v == null || !Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, Math.floor(n)));
};

export function collabMax(env = process.env) {
  return clampInt(env.TT_COLLAB_MAX, 1, COLLAB_MAX, COLLAB_MAX);
}

class CollabError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const proofAttempts = new Map();
export function proofAttempt(fp) {
  return typeof fp === 'string' ? (proofAttempts.get(fp) || null) : null;
}

export function createCollabEngine(deps) {
  const {
    host, cred, ownHandle,
    collabOn = () => false, ownGist = () => null, ownGithubId = () => null,
    proof, sign, peersFile = peersPath(), store = createCollabStore(), people: peopleStore = createPeopleStore({ file: peoplePath(peersFile) }),
    ownChain = () => [], readChainCache = () => [], writeChainCache = () => {}, ownFp = () => null,
    link: linkFactory = connectLink, WS, ndc,
    now = Date.now, randomBytes = cryptoRandom, setTimer = setTimeout, clearTimer = clearTimeout,
    max = collabMax(), log = () => {},
    fileLimits = {}, saveRoots: rootsFn = saveRoots, saveDeny = [], relay = '', readReceipts = () => false,
  } = deps;
  const relayName = typeof relay === 'string' && RELAY_RE.test(relay) ? relay.toLowerCase() : '';
  let selfFp = null;
  if (typeof relay === 'string' && relay !== '' && !relayName) {
    log(`[termtether/collab] RELAY_BASE ${JSON.stringify(relay.slice(0, 253))} is malformed; this engine has no relay and resumes legacy rows`);
  }
  const events = new EventEmitter();
  const channels = new Map();
  let pendingJoins = 0;
  const glareSaved = typeof store.readGlare === 'function' ? store.readGlare() : null;
  const glareTries = glareSaved ? glareSaved.tries.filter((x) => x > now() - HOUR_MS).map((x) => Math.min(x, now())) : [];
  let glarePausedUntil = glareSaved ? Math.min(glareSaved.pausedUntil, now() + HOUR_MS) : 0;
  let openPausedUntil = glareSaved ? Math.min(glareSaved.openPausedUntil, now() + HOUR_MS) : 0;
  let relayHasChainSlots = true;
  const saveGlare = () => {
    if (typeof store.writeGlare === 'function') store.writeGlare({ tries: glareTries, pausedUntil: glarePausedUntil, openPausedUntil });
  };
  function glareWait({ open = false } = {}) {
    const t = now();
    while (glareTries.length && glareTries[0] <= t - HOUR_MS) glareTries.shift();
    const paused = Math.max(glarePausedUntil, open ? openPausedUntil : 0);
    if (t < paused) return paused - t;
    if (glareTries.length >= GLARE_TRIES_PER_HOUR) return glareTries[0] + HOUR_MS - t;
    return 0;
  }
  function spendGlare() {
    glareTries.push(now());
    saveGlare();
  }
  const carried = (c) => c.seqOut > 0 || c.seqIn > 0 || c.seqSeen > 0;
  let recheckTimer = null;

  const iso = (ms) => new Date(ms).toISOString();
  const active = () => [...channels.values()].filter((c) => !FINAL.has(c.state)).length + pendingJoins;
  const timer = (ch, name, ms, fn) => {
    if (ch.timers[name]) clearTimer(ch.timers[name]);
    ch.timers[name] = setTimer(() => { ch.timers[name] = null; fn(); }, Math.max(0, ms));
  };
  const untimer = (ch, name) => { if (ch.timers[name]) { clearTimer(ch.timers[name]); ch.timers[name] = null; } };

  const transfers = createTransfers({
    dir: store.dir,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    limits: Object.fromEntries(Object.entries(fileLimits).filter(([k, v]) => ['file', 'channel', 'total'].includes(k) && Number.isSafeInteger(v) && v >= 0)
      .map(([k, v]) => [k, Math.min(v, { file: 100 * 1024 * 1024, channel: 1024 ** 3, total: 2 * 1024 ** 3 }[k])])),
    sendFrame: (ch, f) => sendFrame(ch, f),
    record: (ch, rec) => record(ch, rec),
    note: (ch, event, detail) => sys(ch, event, detail),
    reject: (ch, why) => reject(ch, why),
    markDone: (ch, seq) => markDone(ch, seq),
    ack: (ch) => sendFrame(ch, ackFrame(ch.seqIn)),
    persist: (ch) => persist(ch),
    armIdle: (ch) => armIdle(ch),
    timer: (ch, name, ms, fn) => timer(ch, name, ms, fn),
    untimer: (ch, name) => untimer(ch, name),
    emit: (name, payload) => events.emit(name, payload),
    channels: () => [...channels.values()],
  });

  function markDone(ch, seq) {
    if (seq > ch.seqIn) ch.doneAbove.add(seq);
    while (ch.doneAbove.has(ch.seqIn + 1)) { ch.seqIn += 1; ch.doneAbove.delete(ch.seqIn); }
    persist(ch);
    sendFrame(ch, ackFrame(ch.seqIn));
  }

  function row(ch) {
    return {
      rid: ch.rid, role: ch.role, peer: ch.peer, state: ch.state, reason: ch.reason || null,
      opened: iso(ch.created), expires_at: ch.expiresAt ? iso(ch.expiresAt) : null,
      max_life_s: ch.lifeS, idle_s: ch.idleS, deadline: iso(ch.deadline),
      peer_github: ch.identity ? ch.identity.githubId : null, peer_key: ch.identity ? ch.identity.keyFp : null,
      seq_out: ch.seqOut, seq_in: ch.seqIn, counts: { in: ch.countIn, out: ch.countOut },
      cursors: ch.cursors || {}, last_ack: ch.lastAck || 0, ...(ch.note ? { note: ch.note } : {}),
      ...(ch.supersededBy ? { superseded_by: ch.supersededBy } : {}),
      read_receipts: !!ch.readReceipts, peer_read: ch.peerRead || 0,
      ...(ch.to ? { to: { github_id: ch.to.id, login: ch.to.login, ...(ch.to.chain ? { chain: ch.to.chain } : {}) } } : {}),
      ...(ch.reconnectSince != null ? { reconnecting_since: iso(ch.reconnectSince) } : {}),
      ...(relayName ? { relay: relayName } : {}),
      ...transfers.rowFields(ch),
    };
  }
  function persist(ch) {
    if (!ch.rid) return;
    const rows = store.readChannels();
    rows[ch.rid] = row(ch);
    store.writeChannels(rows);
  }
  function record(ch, rec) {
    const r = store.append(ch.rid, rec);
    if (!r.ok) { finish(ch, 'closed', r.reason === 'quota' ? 'quota' : 'store'); return false; }
    return true;
  }
  const sys = (ch, event, detail) => {
    const r = store.sys(ch.rid, event, detail);
    if (!r.ok && !FINAL.has(ch.state)) finish(ch, 'closed', r.reason === 'quota' ? 'quota' : 'store');
  };

  function setState(ch, state, extra = {}) {
    if (state !== 'reconnecting') { ch.reconnectSince = null; untimer(ch, 'reconnect'); }
    ch.state = state;
    Object.assign(ch, extra);
    persist(ch);
    log(`[termtether/collab] rid=${ch.rid ? ch.rid.slice(0, 6) : '-'} role=${ch.role} state=${state}${ch.reason ? ` reason=${ch.reason}` : ''}`);
    events.emit('state', view(ch));
    if (ch.role === 'open' && !FINAL.has(state)) settleGlare(ch, state);
  }

  function settleGlare(ch, state) {
    if (state === 'open' && ch.glareJoin) {
      const g = channels.get(ch.glareJoin);
      ch.glareJoin = null;
      if (!g || FINAL.has(g.state)) return;
      if (g.state === 'open') {
        if (!carried(ch)) { ch.supersededBy = g.rid; finish(ch, 'closed', 'superseded'); }
        return;
      }
      if (!carried(g)) { try { close(g.rid, 'superseded'); } catch { /* empty */ } }
      return;
    }
    if (state === 'waiting' && !ch.everVerified && ch.glareJoin) {
      const j = channels.get(ch.glareJoin);
      if (j && j.state === 'open') { ch.glareJoin = null; ch.supersededBy = j.rid; finish(ch, 'closed', 'superseded'); }
    }
  }

  const TRUST_REVIEW_WARNING = 'This person\'s trust was written by a revoked box. Keep or remove it in Social.';

  function suspendedNow() {
    if (typeof deps.suspendedIds !== 'function') return [];
    try {
      const ids = deps.suspendedIds();
      if (!Array.isArray(ids)) return [];
      const seen = new Set();
      for (const id of ids) {
        const s = String(id);
        if (/^[1-9][0-9]{0,15}$/.test(s)) seen.add(s);
      }
      return [...seen].sort();
    } catch { return []; }
  }

  function suspendedChainsNow() {
    if (typeof deps.suspendedIds !== 'function') return [];
    try {
      const ids = deps.suspendedIds();
      return Array.isArray(ids) ? [...new Set(ids.map(String).filter((s) => CHAIN_ID_RE.test(s)))].sort() : [];
    } catch { return []; }
  }

  function trustForDecision() {
    const trust = trustState();
    if (!trust.ok || !trust.people) return trust;
    const drop = suspendedNow();
    const dropChains = suspendedChainsNow();
    if (!drop.length && !dropChains.length) return trust;
    const people = { ...trust.people };
    for (const id of drop) delete people[id];
    const chains = { ...trust.chains };
    for (const c of dropChains) delete chains[c];
    const blockedChains = { ...trust.blockedChains };
    for (const c of dropChains) if (hasOwn(trust.liftedChains, c)) blockedChains[c] = trust.liftedChains[c];
    return { ...trust, people, chains, blockedChains };
  }

  function ownNow(ch) {
    return ch.state === 'open' && !ch.trustReview && typeof ch.ownVerifiedFp === 'string' && ch.ownVerifiedFp !== ''
      && !!ch.identity && ch.identity.keyFp === ch.ownVerifiedFp;
  }

  function view(ch) {
    const reviewing = !!ch.trustReview && !FINAL.has(ch.state);
    return {
      channel_id: ch.rid, role: ch.role, peer: ch.peer, state: reviewing ? 'held' : ch.state, reason: reviewing ? 'trust-review' : (ch.reason || null),
      opened: iso(ch.created), last_ack: ch.lastAck || 0, seq_in: ch.seqIn, seq_out: ch.seqOut,
      read_receipts: !!ch.readReceipts, peer_read: ch.peerRead || 0,
      waiting_on: reviewing ? 'self' : (ch.waitOn || null), expires_at: ch.expiresAt ? iso(ch.expiresAt) : null, deadline: iso(ch.deadline),
      join_until: ch.role === 'open' && !ch.everVerified && ch.expiresAt && !FINAL.has(ch.state) ? iso(ch.expiresAt) : null,
      own_account: ownNow(ch),
      max_life_s: ch.lifeS, idle_s: ch.idleS, idle_until: ch.idleAt && !FINAL.has(ch.state) ? iso(ch.idleAt) : null,
      warning: reviewing ? TRUST_REVIEW_WARNING : (ch.warning || null), prompt: ch.prompt || null, superseded_by: ch.supersededBy || null,
      peer_github: ch.identity ? ch.identity.githubId : null, peer_key: ch.identity ? ch.identity.keyFp : null,
      strikes: ch.rejects, queued: ch.pending.length, unacked: ch.outbox.length,
      transfers: transfers.view(ch),
      ...(ch.to ? { to: { github_id: ch.to.id, login: ch.to.login } } : {}),
      ...(relayName ? { relay: relayName } : {}),
    };
  }

  function trustState() {
    const r = peopleStore.read();
    return r.ok
      ? { ok: true, people: r.doc.people, blocked: r.doc.blocked, chains: r.doc.chains || {}, blockedChains: r.doc.blocked_chains || {}, liftedChains: r.doc.lifted_chains || {} }
      : { ok: false, reason: r.reason, people: null, blocked: null, chains: null, blockedChains: null };
  }

  function clearedNow(ch) {
    if (!ch.identity || ch.identity.githubId === ownGithubId()) return null;
    const trust = trustForDecision();
    if (!trust.ok) return null;
    const person = trust.people ? trust.people[String(ch.identity.githubId)] : null;
    if (ch.reason === 'chain-reset') {
      if (person && person.chain) return null;
    }
    if (!isTrustedPerson(trust.people, ch.identity.githubId)) return null;
    const t = ch.personTried;
    const added = person && person.added;
    if (!t || t.added !== added || now() - t.at >= PERSON_RETRY_MS) return 'person';
    return null;
  }

  let peopleSeen = null;
  function sweepTrust() {
    const trust = trustState();
    const suspended = suspendedNow();
    const suspendedChains = suspendedChainsNow();
    const mark = (trust.ok ? String(peopleStore.version()) : 'bad') + '\n' + suspended.join(',') + '\n' + suspendedChains.join(',');
    if (mark === peopleSeen) return;
    peopleSeen = mark;
    if (!trust.ok) return;
    const own = ownGithubId();
    const held = new Set(suspended);
    for (const ch of [...channels.values()]) {
      if (FINAL.has(ch.state) || !ch.identity) continue;
      if (ch.via === 'chain') {
        const c = ch.identity.chain;
        if (hasOwn(trust.blockedChains, c) || isBlockedId(trust.blocked, ch.identity.eldestId)) {
          ch.trustReview = false;
          finish(ch, 'closed', 'blocked');
        } else if (!hasOwn(trust.chains, c)) finish(ch, 'closed', 'untrusted');
        else if (suspendedChains.includes(c)) ch.trustReview = true;
        else if (ch.trustReview) {
          ch.trustReview = false;
          if (ch.state === 'open') reconnect(ch, 'trust-review');
        }
        continue;
      }
      const id = ch.identity.githubId;
      if (id !== own && isBlockedId(trust.blocked, id)) {
        ch.trustReview = false;
        finish(ch, 'closed', 'blocked');
        continue;
      }
      const suspend = ch.via === 'person' && held.has(String(id)) && isTrustedPerson(trust.people, id);
      if (suspend) {
        ch.trustReview = true;
        continue;
      }
      if (ch.trustReview) {
        ch.trustReview = false;
        if (ch.via === 'person' && isTrustedPerson(trust.people, id) && ch.state === 'open') {
          reconnect(ch, 'trust-review');
          continue;
        }
      }
      if (ch.via !== 'person' || isTrustedPerson(trust.people, id)) continue;
      finish(ch, 'closed', 'untrusted');
    }
  }

  function newChannel({ rid, role, peer, to = null, lifeS, idleS, expiresAt = null, created = now() }) {
    const ch = {
      rid, role, peer, to, state: 'connecting', reason: null, created, expiresAt, lifeS, idleS,
      deadline: created + lifeS * 1000, identity: null, everVerified: false, everOpen: false, reconnectSince: null,
      seqOut: 0, seqIn: 0, countIn: 0, countOut: 0, pending: [], outbox: [], paced: [], cursors: {},
      link: null, att: null, timers: {}, rejects: 0, meter: createInboundMeter({ now }), backoff: 1000, openerRejects: 0, waitOn: null, warning: null, prompt: null,
    };
    transfers.init(ch);
    return ch;
  }

  function canBye(ch) {
    return !!(ch.att && ch.att.peerHello && ch.link && ch.link.open);
  }

  function finish(ch, state, reason, { linger = false } = {}) {
    if (FINAL.has(ch.state)) return;
    if (!linger && state === 'closed' && !String(reason || '').startsWith('closed-by-peer:') && canBye(ch)) {
      linger = sendFrame(ch, byeFrame(reason));
    }
    for (const k of Object.keys(ch.timers)) untimer(ch, k);
    dropLink(ch, linger ? BYE_LINGER_MS : 0);
    ch.reason = reason || null;
    ch.waitOn = null;
    ch.outbox = [];
    ch.pending = [];
    transfers.onFinish(ch);
    if (ch.rid) store.writeQueue(ch.rid, ch.seqOut, []);
    if (ch.rid) store.sys(ch.rid, state === 'expired' ? 'expired' : 'closed', reason || '');
    setState(ch, state);
    syncRecheck();
  }

  function dropLink(ch, lingerMs = 0) {
    const l = ch.link;
    ch.link = null;
    if (ch.att) { untimer(ch, 'handshake'); ch.att = null; }
    untimer(ch, 'ping');
    transfers.onDrop(ch);
    if (!l) return;
    l.removeAllListeners();
    const shut = () => { try { l.close(); } catch { /* empty */ } };
    if (!lingerMs) { shut(); return; }
    const until = now() + BYE_LINGER_MAX_MS;
    const drained = () => {
      let b = 0;
      try { b = typeof l.buffered === 'function' ? l.buffered() : 0; } catch { b = 0; }
      if (b > 0 && now() < until) setTimer(drained, 100);
      else shut();
    };
    setTimer(drained, lingerMs);
  }

  function armLife(ch) {
    timer(ch, 'life', ch.deadline - now(), () => {
      const bye = canBye(ch) && sendFrame(ch, byeFrame('max-life'));
      finish(ch, 'closed', 'max-life', { linger: bye });
    });
  }
  function armIdle(ch) {
    ch.idleAt = now() + ch.idleS * 1000;
    timer(ch, 'idle', ch.idleS * 1000, () => {
      const bye = canBye(ch) && sendFrame(ch, byeFrame('idle'));
      finish(ch, 'closed', 'idle', { linger: bye });
    });
  }

  function sendFrame(ch, frame) {
    if (!ch.link) return false;
    return ch.link.send(JSON.stringify(frame));
  }

  function dial(ch) {
    if (FINAL.has(ch.state)) return;
    const nO = ch.role === 'open' ? newRvId(randomBytes) : null;
    const t = now();
    const ttl = ch.role !== 'open' ? null
      : ch.everVerified ? clampInt((ch.deadline - t) / 1000, JOIN_TTL_MIN_S, LIFE_MAX_S, JOIN_TTL_MIN_S)
        : clampInt((ch.expiresAt - t) / 1000, JOIN_TTL_MIN_S, LIFE_MAX_S, JOIN_TTL_MIN_S);
    let rrOn = false;
    try { rrOn = readReceipts() === true; } catch { rrOn = false; }
    const slot = slotOf(ch);
    const bySlot = slot === PERSON_SLOT || slot === CHAIN_SLOT;
    if (bySlot) ch.peer = null;
    let l;
    try {
      l = linkFactory({
        host, cred, handle: ownHandle,
        ...(slot === CHAIN_SLOT ? { chain: ch.to.chain } : slot === PERSON_SLOT ? { person: ch.to.id } : { peer: ch.peer }),
        role: ch.role, rid: ch.rid, nO, ttl, caps: rrOn,
        WS, ndc, randomBytes, setTimer, clearTimer,
      });
    } catch { retryOrFail(ch, 'dial-failed'); return; }
    ch.link = l;
    ch.rr = { link: l, mine: rrOn, peer: false, sent: 0 };
    if (!rrOn && ch.readReceipts) { ch.readReceipts = false; persist(ch); }
    const mine = (fn) => (...a) => { if (ch.link === l && !FINAL.has(ch.state)) fn(...a); };
    l.on('waiting', mine(() => {
      ch.backoff = 1000;
      if (!ch.everVerified) { setState(ch, 'waiting'); ch.onWaiting && ch.onWaiting(); return; }
      sys(ch, 'waiting', 'redial');
    }));
    l.on('paired', mine((p) => {
      if (bySlot) ch.peer = p.peer;
      if (ch.role === 'join' && !ch.rid) adoptJoin(ch, p.rid);
      if (bySlot) sys(ch, 'answered', p.peer);
      if (!ch.everVerified) setState(ch, 'connecting');
    }));
    l.on('open', mine((info) => startHandshake(ch, info)));
    l.on('open', mine(() => { if (rrOn && typeof l.capsSend === 'function') l.capsSend(capsFrame([CAP_READ])); }));
    l.on('caps', mine((raw) => onCaps(ch, l, raw)));
    l.on('message', mine((raw) => { ch.queue = (ch.queue || Promise.resolve()).then(() => onFrame(ch, l, raw)).catch(() => fail(ch, 'internal')); }));
    l.on('expired', mine(() => {
      ch.link = null;
      if (ch.everVerified) finish(ch, 'closed', 'max-life');
      else finish(ch, 'expired', 'join-window');
    }));
    l.on('nochannel', mine(() => { ch.link = null; if (nextForm(ch)) { dial(ch); return; } retryOrFail(ch, 'no-channel'); }));
    l.on('refused', mine((status, afterS, body) => {
      if (slot === CHAIN_SLOT && status === 400 && body === 'bad handle') {
        ch.link = null;
        relayHasChainSlots = false;
        ch.formAt = 0;
        if (ch.rid) sys(ch, 'waiting', 'relay-without-chain-slots');
        dial(ch);
        return;
      }
      if (slot === CHAIN_SLOT && status === 400 && body === 'bad chain') { ch.link = null; personRefused(ch, 'bad-chain'); return; }
      if (slot === CHAIN_SLOT && (status === 400 || (status === 403 && body === 'no box key'))) {
        ch.link = null;
        ch.noChainSlot = true;
        ch.formAt = 0;
        dial(ch);
        return;
      }
      if (bySlot && (status === 400 || status === 409)) { ch.link = null; personRefused(ch, status === 400 ? 'person-unsupported' : 'slot-busy'); return; }
      if (status === 429) {
        const until = now() + (afterS ? afterS * 1000 : GLARE_RATE_LIMITED_MS);
        if (ch.role === 'join') glarePausedUntil = Math.max(glarePausedUntil, until);
        else openPausedUntil = Math.max(openPausedUntil, until);
        saveGlare();
      }
      ch.link = null;
      retryOrFail(ch, `rv-${status}`);
    }));
    l.on('rejected', mine(() => { ch.link = null; fail(ch, 'rejected-by-opener'); }));
    l.on('down', mine((reason) => {
      ch.queue = (ch.queue || Promise.resolve()).then(() => {
        if (ch.link !== l || FINAL.has(ch.state)) return;
        ch.link = null;
        onDown(ch, reason);
      });
    }));
  }

  function slotOf(ch) {
    if (!ch.to || ch.everVerified) return null;
    if (ch.role === 'join' && ch.rid) return null;
    const forms = personForms(ch);
    return forms[(ch.formAt || 0) % forms.length];
  }

  function personForms(ch) {
    if (typeof ch.to.chain !== 'string' || !relayHasChainSlots || ch.role === 'open' || ch.noChainSlot) return [PERSON_SLOT];
    return [CHAIN_SLOT, PERSON_SLOT];
  }

  function nextForm(ch) {
    if (ch.role !== 'join' || ch.rid || !ch.to) return false;
    const n = personForms(ch).length;
    if (n < 2) return false;
    ch.formAt = ((ch.formAt || 0) + 1) % n;
    return ch.formAt !== 0;
  }

  function personRefused(ch, reason) {
    if (ch.role === 'join' && !ch.rid) {
      if (reason === 'slot-busy' && nextForm(ch)) { dial(ch); return; }
      failJoin(ch, reason);
      return;
    }
    if (ch.onWaitFail) { ch.onWaitFail(reason); return; }
    finish(ch, 'closed', reason);
  }

  function adoptJoin(ch, rid) {
    ch.rid = rid;
    channels.set(rid, ch);
    pendingJoins = Math.max(0, pendingJoins - 1);
    ch.pendingSlot = false;
    store.writeQueue(rid, 0, []);
    store.sys(rid, 'waiting', 'joined');
    if (ch.onJoined) ch.onJoined();
  }

  function supersedeWaiting(joined) {
    if (joined.role !== 'join' || joined.superseded) return;
    joined.superseded = true;
    for (const c of channels.values()) {
      const same = c.peer === joined.peer || (!!c.to && !!joined.identity && c.to.id === joined.identity.githubId);
      if (c === joined || !same || c.role !== 'open' || c.state !== 'waiting' || c.everVerified) continue;
      c.supersededBy = joined.rid;
      finish(c, 'closed', 'superseded');
    }
  }

  function retryOrFail(ch, reason) {
    if (ch.onWaitFail) { ch.onWaitFail(reason); return; }
    const t = now();
    const limit = ch.everVerified ? ch.deadline : (ch.role === 'join' ? ch.waitUntil : ch.expiresAt);
    if (t >= limit) {
      if (ch.role === 'join' && !ch.everVerified && !ch.rid) { failJoin(ch, reason); return; }
      if (ch.everVerified) finish(ch, 'closed', 'max-life');
      else finish(ch, ch.role === 'open' ? 'expired' : 'closed', reason);
      return;
    }
    const d = Math.min(ch.backoff, 30_000);
    ch.backoff = Math.min(ch.backoff * 2, 30_000);
    timer(ch, 'redial', Math.min(d, Math.max(0, limit - t)), () => dial(ch));
  }

  function failJoin(ch, reason) {
    if (ch.pendingSlot) { pendingJoins = Math.max(0, pendingJoins - 1); ch.pendingSlot = false; }
    for (const k of Object.keys(ch.timers)) untimer(ch, k);
    dropLink(ch);
    ch.state = 'closed';
    ch.reason = reason;
    if (ch.onJoinFail) ch.onJoinFail(reason);
  }

  function onDown(ch, reason) {
    if (ch.att) untimer(ch, 'handshake');
    ch.att = null;
    untimer(ch, 'ping');
    transfers.onDrop(ch);
    if (ch.onWaitFail) { ch.onWaitFail(reason); return; }
    if (reason === 'rid-mismatch') {
      ch.ridBumps = (ch.ridBumps || 0) + 1;
      if (ch.ridBumps > RID_BUMPS_MAX) { fail(ch, 'binding:rid'); return; }
      if (ch.everVerified) { reconnect(ch, 'slot-busy'); return; }
      retryOrFail(ch, 'slot-busy');
      return;
    }
    if (ch.everVerified) { reconnect(ch, reason); return; }
    if (ch.role === 'open') { backToWaiting(ch, reason); return; }
    if (!ch.rid) { retryOrFail(ch, reason); return; }
    finish(ch, 'closed', `connect-failed:${reason}`);
  }

  function backToWaiting(ch, reason) {
    if (now() >= ch.expiresAt) { finish(ch, 'expired', 'join-window'); return; }
    if (ch.rid) store.sys(ch.rid, 'waiting', reason);
    timer(ch, 'redial', 1000, () => dial(ch));
  }

  function reconnect(ch, reason) {
    const t = now();
    if (t >= ch.deadline) { finish(ch, 'closed', 'max-life'); return; }
    if (ch.reconnectSince == null) ch.reconnectSince = t;
    if (t - ch.reconnectSince >= RECONNECT_MAX_MS) { peerGone(ch); return; }
    untimer(ch, 'idle');
    ch.idleAt = null;
    dropLink(ch);
    ch.openChainAcc = null;
    ch.chainPace = null;
    ch.waitOn = null;
    ch.warning = null;
    ch.prompt = null;
    sys(ch, 'reconnecting', reason);
    if (FINAL.has(ch.state)) return;
    setState(ch, 'reconnecting', { reason });
    if (!ch.timers.reconnect) timer(ch, 'reconnect', ch.reconnectSince + RECONNECT_MAX_MS - now(), () => peerGone(ch));
    syncRecheck();
    const d = Math.min(ch.backoff, 30_000);
    ch.backoff = Math.min(ch.backoff * 2, 30_000);
    timer(ch, 'redial', d, () => dial(ch));
  }

  function peerGone(ch) {
    if (FINAL.has(ch.state)) return;
    const bye = canBye(ch) && sendFrame(ch, byeFrame('peer-gone'));
    finish(ch, 'closed', 'peer-gone', { linger: bye });
  }

  function fail(ch, reason) {
    if (FINAL.has(ch.state)) return;
    ch.ownVerifiedFp = null;
    if (ch.rid) sys(ch, 'rejected', reason);
    if (FINAL.has(ch.state)) return;
    dropLink(ch);
    if (ch.role === 'open') {
      ch.openerRejects += 1;
      if (ch.openerRejects >= OPENER_REJECTS_MAX) { finish(ch, 'closed', `rejected:${reason}`); return; }
      if (ch.everVerified) { reconnect(ch, `rejected:${reason}`); return; }
      setState(ch, 'waiting', { reason: `rejected:${reason}` });
      backToWaiting(ch, `rejected:${reason}`);
      return;
    }
    finish(ch, 'closed', `rejected:${reason}`);
  }

  function startHandshake(ch, info) {
    if (ch.role === 'join' && ch.rid && info.rid !== ch.rid) { fail(ch, 'binding:rid'); return; }
    ch.att = {
      nO: info.nO, nJ: info.nJ, localDtls: info.localDtls, remoteDtls: info.remoteDtls,
      peerHello: false, decided: null, peerSignal: null,
      peerChain: Array.isArray(info.peerChain) ? info.peerChain : [],
      chainAcc: null, chainLines: null, peerHelloFrame: null, sentHello: false,
    };
    timer(ch, 'handshake', HANDSHAKE_MS, () => fail(ch, 'handshake-timeout'));
    if (ch.role === 'join' && !sendHello(ch)) fail(ch, 'no-hello');
  }

  let ownCached = null;
  let ownKey = '';
  function currentChain() {
    let lines = [];
    try { lines = ownChain(); } catch { lines = []; }
    if (!Array.isArray(lines)) return { ok: false, lines: [] };
    const key = chainKey(lines);
    if (ownCached && ownKey === key) return ownCached;
    const verified = verifyChain(lines);
    ownCached = verified.ok ? { ...verified, lines } : { ok: false, lines };
    ownKey = key;
    return ownCached;
  }

  function chainKey(lines) {
    const h = createHash('sha256');
    h.update(String(lines.length));
    for (const line of lines) h.update('\n').update(line);
    return h.digest('base64url');
  }

  function sendHello(ch) {
    const a = ch.att;
    const mine = currentChain();
    if (!mine.ok) return false;
    const gistId = ownGist();
    const hello = buildHelloV2({
      rid: ch.rid, role: ch.role, handle: ownHandle, peerHandle: ch.peer,
      dtlsSelf: a.localDtls, dtlsPeer: a.remoteDtls, nO: a.nO, nJ: a.nJ,
      gist: gistId, chain: mine.chain, seq: mine.seq, head: mine.head, sign,
    });
    if (!hello || !mine.active.includes(hello.fp)) return false;
    selfFp = hello.fp;
    if (!record(ch, { dir: 'out', hello: helloRec(hello) })) return false;
    if (!sendFrame(ch, hello)) return false;
    const parts = chainFrames(mine.lines);
    if (!parts) return false;
    for (const frame of parts) {
      if (!sendFrame(ch, frame)) return false;
    }
    a.sentHello = true;
    return true;
  }

  const helloRec = (h) => ({
    role: h.role, handle: h.handle, peer_handle: h.peer_handle, fp: h.fp, gist: h.gist,
    dtls_self: h.dtls_self, dtls_peer: h.dtls_peer,
  });

  const inHandshake = (a) => !a.decided || (a.decided === 'ok' && !a.peerSignal);

  async function onFrame(ch, l, raw) {
    if (ch.link !== l || !ch.att || FINAL.has(ch.state)) return;
    const a = ch.att;
    const p = parseFrame(typeof raw === 'string' ? raw : null);
    if (!p.ok) {
      if (inHandshake(a)) { fail(ch, `frame:${p.reason}`); return; }
      reject(ch, p.reason);
      return;
    }
    const f = p.frame;
    if (f.t === 'hello') { await onHello(ch, l, f); return; }
    if (!a.peerHello) {
      if (f.t === 'chain' && ch.state !== 'open' && !a.chainLines) { await onChainFrame(ch, l, f); return; }
      fail(ch, `frame:before-hello:${f.t}`);
      return;
    }
    switch (f.t) {
      case 'held':
        if (a.peerSignal) { reject(ch, 'out-of-order'); return; }
        a.peerSignal = 'held';
        onPeerHeld(ch, f.reason);
        return;
      case 'ack':
        if (!a.peerSignal) {
          if (f.seq > ch.seqOut) { fail(ch, 'frame:ack-ahead'); return; }
          a.peerSignal = 'ack';
          trimOutbox(ch, f.seq);
          evaluate(ch);
          return;
        }
        if (ch.state !== 'open' || f.seq > ch.seqOut) { reject(ch, 'out-of-order'); return; }
        trimOutbox(ch, f.seq);
        return;
      case 'msg':
        onMsg(ch, f);
        return;
      case 'file': case 'chunk': case 'file_end': case 'file_bad': case 'resume':
        onFileFrame(ch, f);
        return;
      case 'ping':
        if (inHandshake(a)) { fail(ch, 'frame:ping-in-handshake'); return; }
        { const over = ch.meter.admit(0); if (over) { reject(ch, over); return; } }
        sendFrame(ch, pongFrame());
        return;
      case 'pong':
        return;
      case 'bye':
        finish(ch, 'closed', `closed-by-peer:${f.reason}`);
        return;
      case 'chain':
        await onChainFrame(ch, l, f);
        return;
      default:
        reject(ch, 'unknown-type');
    }
  }

  function reject(ch, why) {
    if (!ch.att) return;
    ch.rejects += 1;
    if (ch.rejects >= REJECTS_TO_CLOSE) {
      const bye = sendFrame(ch, byeFrame('rejects'));
      finish(ch, 'closed', `rejects:${why}`, { linger: bye });
    }
  }

  async function onHello(ch, l, f) {
    const a = ch.att;
    if (a.peerHello) { if (inHandshake(a)) fail(ch, 'frame:second-hello'); else reject(ch, 'out-of-order'); return; }
    const ctx = {
      rid: ch.rid, role: ch.role, ownHandle, peerHandle: ch.peer, nO: a.nO, nJ: a.nJ,
      remoteDtls: a.remoteDtls, localDtls: a.localDtls,
    };
    const r = checkHelloV2(f, ctx);
    if (ch.link !== l || ch.att !== a || FINAL.has(ch.state)) return;
    if (!r.ok) { fail(ch, `${r.name}:${r.reason}`); return; }
    a.peerHello = true;
    a.peerHelloFrame = f;
    if (!record(ch, { dir: 'in', peer: ch.peer, peer_key: r.fp, hello: helloRec(f) })) return;
    if (FINAL.has(ch.state)) return;
    if (ch.role === 'open' && !a.sentHello && !sendHello(ch)) { fail(ch, 'no-hello'); return; }
    if (a.chainLines) await finishChain(ch, l);
  }

  async function onChainFrame(ch, l, f) {
    const a = ch.att;
    if (!a || ch.link !== l) return;
    const handshake = ch.state !== 'open';
    const firstOfHandshake = handshake && !a.chainAssembly;
    const start = firstOfHandshake || (f.part === 1 && (!handshake || !!a.chainLines));
    if (firstOfHandshake) a.chainAssembly = true;
    const over = admitChain(ch, f, { force: firstOfHandshake, start });
    if (over) {
      if (ch.state !== 'open') fail(ch, over);
      else reject(ch, over);
      return;
    }
    if (!handshake) { await onOpenChain(ch, f); return; }
    if (start) a.chainAcc = null;
    const got = takeChainPart(a.chainAcc, f);
    if (!got.ok) { a.chainAcc = null; ch.chainPace = null; fail(ch, got.reason); return; }
    a.chainAcc = got.acc;
    if (!got.done) return;
    a.chainLines = got.lines;
    if (a.peerHello) await finishChain(ch, l);
  }

  function cacheLines(chainId) {
    try {
      const lines = readChainCache(chainId);
      return Array.isArray(lines) ? lines : [];
    } catch { return []; }
  }

  function rememberChain(lines, chainId) {
    try { writeChainCache(chainId, lines); } catch { /* empty */ }
  }

  function admitChain(ch, frame, { force = false, start = frame.part === 1 } = {}) {
    const bytes = utf8Bytes(JSON.stringify(frame));
    if (start) {
      const t = now();
      ch.chainStarts = (ch.chainStarts || []).filter((at) => t - at < 60_000);
      if (ch.chainStarts.length >= 4 && !force) return 'chain-rate';
      ch.chainStarts.push(t);
      ch.chainPace = { parts: 0, bytes: 0 };
    }
    const pace = ch.chainPace || { parts: 0, bytes: 0 };
    if (pace.parts >= CHAIN_PARTS_MAX || pace.bytes + bytes > CHAIN_TOTAL_MAX) return 'chain-rate';
    pace.parts += 1;
    pace.bytes += bytes;
    ch.chainPace = pace;
    return null;
  }

  function writeChainPin(pin) {
    let conflict = false;
    const wrote = peopleStore.update((doc) => {
      if (!doc.chains || !hasOwn(doc.chains, pin.chain)) { conflict = true; return null; }
      return advanceChainPin(doc, pin);
    });
    if (!wrote.ok || conflict) return { ok: false, reason: conflict ? 'pin-conflict' : wrote.reason };
    return wrote;
  }

  function writePersonPin(githubId, pin) {
    const key = String(githubId);
    let conflict = false;
    const wrote = peopleStore.update((doc) => {
      const rec = doc.people[key];
      if (!rec) { conflict = true; return null; }
      const seq = Number.isSafeInteger(rec.seq) ? rec.seq : 0;
      if (rec.chain && (rec.chain !== pin.chain || seq > pin.seq)) { conflict = true; return null; }
      const inChains = !!(doc.chains && hasOwn(doc.chains, pin.chain));
      if (rec.chain === pin.chain && seq === pin.seq && rec.hash === pin.hash && !inChains) return null;
      const chains = { ...(doc.chains || {}) };
      delete chains[pin.chain];
      return { ...doc, people: { ...doc.people, [key]: { ...rec, chain: pin.chain, seq: pin.seq, hash: pin.hash } }, chains };
    });
    if (!wrote.ok || conflict) return { ok: false, reason: conflict ? 'pin-conflict' : wrote.reason };
    return wrote;
  }

  function closeForChain(ch, reason) {
    const bye = canBye(ch) && sendFrame(ch, byeFrame(reason));
    finish(ch, 'closed', reason, { linger: !!bye });
  }

  function sweepInactive(chainId, active, except) {
    if (!chainId || !Array.isArray(active)) return;
    for (const ch of [...channels.values()]) {
      if (ch === except || FINAL.has(ch.state) || !ch.identity) continue;
      if (ch.identity.chain !== chainId) continue;
      if (!active.includes(ch.identity.keyFp)) closeForChain(ch, 'peer-revoked');
    }
  }

  const CHAIN_HOLDS = new Set(['chain-rollback', 'chain-fork', 'chain-reset']);

  function emitChainHold(ch, reason) {
    const bare = String(reason || '').startsWith('peer:') ? String(reason).slice(5) : String(reason || '');
    if (!CHAIN_HOLDS.has(bare) || typeof ch.warning !== 'string' || !ch.warning) return;
    events.emit('notice', { text: ch.warning, reason, peer: ch.peer });
  }

  function holdChannel(ch, reason) {
    ch.ownVerifiedFp = null;
    ch.waitOn = 'self';
    ch.warning = ownerHoldNotice(reason);
    ch.prompt = null;
    sendFrame(ch, heldFrame(reason));
    sys(ch, 'held', reason);
    if (FINAL.has(ch.state)) return;
    setState(ch, 'held', { reason });
    emitChainHold(ch, reason);
    startPing(ch);
    syncRecheck();
  }

  async function finishChain(ch, l) {
    const a = ch.att;
    if (!a || a.decided || !a.peerHelloFrame || !a.chainLines) return;
    const hello = a.peerHelloFrame;
    const trust = trustForDecision();
    if (!trust.ok) { fail(ch, `people-store-${trust.reason}`); return; }
    const mine = currentChain();
    const reconnecting = !!(ch.everVerified && ch.identity && (ch.identity.githubId != null || ch.via === 'chain'));
    if (typeof hello.fp === 'string') proofAttempts.set(hello.fp, a);
    let result;
    try {
      result = await decideChain({
        hello,
        copies: { peer: a.chainLines, rv: a.peerChain, cache: cacheLines(hello.chain) },
        own: mine.ok ? { chain: mine.chain, seq: mine.seq, head: mine.head, lines: mine.lines } : null,
        people: trust.people,
        blocked: trust.blocked,
        chains: trust.chains,
        blockedChains: trust.blockedChains,
        proof,
        toId: ch.to ? ch.to.id : (reconnecting && ch.via === 'person' ? ch.identity.githubId : null),
      });
    } finally {
      if (typeof hello.fp === 'string' && proofAttempts.get(hello.fp) === a) proofAttempts.delete(hello.fp);
    }
    if (ch.link !== l || ch.att !== a || FINAL.has(ch.state) || a.decided) return;
    if (ch.to && (result.via === 'chain' || (result.githubId != null && result.githubId !== ch.to.id))) { fail(ch, 'person-mismatch'); return; }
    if (result.outcome === 'held') {
      a.decided = result.reason;
      ch.identity = {
        githubId: result.githubId || null, keyFp: hello.fp, login: '', chain: hello.chain,
        ...(result.via === 'chain' ? { eldestId: result.eldestId != null ? result.eldestId : null } : {}),
      };
      ch.via = mine.ok && hello.chain === mine.chain ? 'own' : (result.via === 'chain' ? 'chain' : 'person');
      ch.ownVerifiedFp = null;
      ch.everVerified = true;
      untimer(ch, 'handshake');
      holdChannel(ch, result.reason);
      return;
    }
    if (!result.ok) { ch.ownVerifiedFp = null; fail(ch, result.reason); return; }
    if (reconnecting && (result.githubId !== ch.identity.githubId || (result.via === 'chain') !== (ch.via === 'chain')
      || (ch.identity.chain && result.chain !== ch.identity.chain))) {
      fail(ch, 'peer-changed');
      return;
    }
    if (result.pin) {
      const wrote = result.via === 'chain' ? writeChainPin(result) : writePersonPin(result.githubId, result);
      if (!wrote.ok) { fail(ch, wrote.reason === 'pin-conflict' ? 'pin-conflict' : 'people-store-write'); return; }
      sweepInactive(result.chain, result.active, ch);
    }
    if (result.lines) rememberChain(result.lines, result.chain);
    ch.identity = {
      githubId: result.githubId, keyFp: result.keyFp, login: result.githubLogin || '', chain: result.chain,
      ...(result.via === 'chain' ? { eldestId: result.eldestId == null ? null : result.eldestId } : {}),
    };
    ch.everVerified = true;
    ch.via = result.via === 'own' ? 'own' : (result.via === 'chain' ? 'chain' : 'person');
    ch.ownVerifiedFp = result.ok === true && result.via === 'own' && typeof result.keyFp === 'string' ? result.keyFp : null;
    sys(ch, 'verified', `${result.via}${reconnecting ? ' (reconnect)' : ''}`);
    if (FINAL.has(ch.state)) return;
    a.decided = 'ok';
    ch.warning = null;
    ch.prompt = null;
    sendFrame(ch, ackFrame(ch.seqIn));
    evaluate(ch);
  }

  async function onOpenChain(ch, f) {
    if (f.part === 1) ch.openChainAcc = null;
    const got = takeChainPart(ch.openChainAcc, f);
    if (!got.ok) {
      ch.openChainAcc = null;
      ch.chainPace = null;
      reject(ch, 'chain-part');
      return;
    }
    ch.openChainAcc = got.acc;
    if (!got.done) return;
    ch.openChainAcc = null;
    ch.chainPace = null;
    if (!verifyChain(got.lines).ok) { reject(ch, 'chain-part'); return; }
    const hello = ch.att && ch.att.peerHelloFrame;
    if (!hello || !ch.identity) return;
    if (ch.trustReview) return;
    const mine = currentChain();
    const trust = trustForDecision();
    const person = trust.ok && trust.people ? trust.people[String(ch.identity.githubId)] : null;
    const copies = [got.lines];
    let pin = null;
    if (ch.via === 'own' && mine.ok && hello.chain === mine.chain) {
      copies.push(mine.lines);
      pin = { chain: mine.chain, seq: mine.seq, hash: mine.head };
    } else if (ch.via === 'chain') {
      const rec = trust.ok && trust.chains ? trust.chains[ch.identity.chain] : null;
      if (!rec) { closeForChain(ch, 'untrusted'); return; }
      pin = Number.isSafeInteger(rec.seq) ? { chain: ch.identity.chain, seq: rec.seq, hash: rec.hash } : null;
    } else if (person && person.chain) {
      pin = { chain: person.chain, seq: person.seq, hash: person.hash };
    }
    const cached = cacheLines(hello.chain);
    if (cached.length) copies.push(cached);
    const picked = chooseCopy(copies, pin, hello.chain);
    if (!picked.ok) {
      if (picked.rule === 'chain-fork' || picked.rule === 'chain-rollback' || picked.rule === 'chain-reset') {
        holdChannel(ch, picked.rule);
        return;
      }
      reject(ch, 'chain-part');
      return;
    }
    const fp = selfFp || ownFp();
    if (ch.via === 'own' && fp && !picked.active.includes(fp)) {
      for (const other of [...channels.values()]) {
        if (!FINAL.has(other.state)) closeForChain(other, 'revoked');
      }
      return;
    }
    if (!picked.active.includes(ch.identity.keyFp) || !picked.active.includes(hello.fp)) {
      closeForChain(ch, 'peer-revoked');
      return;
    }
    if (ch.via === 'person') {
      const wrote = writePersonPin(ch.identity.githubId, { chain: picked.chain, seq: picked.seq, hash: picked.head });
      if (!wrote.ok && wrote.reason !== 'pin-conflict') { closeForChain(ch, 'untrusted'); return; }
      if (wrote.ok) sweepInactive(picked.chain, picked.active, ch);
    } else if (ch.via === 'chain') {
      const wrote = writeChainPin({ chain: picked.chain, seq: picked.seq, hash: picked.head });
      if (!wrote.ok && wrote.reason !== 'pin-conflict') { closeForChain(ch, 'untrusted'); return; }
      if (wrote.ok) sweepInactive(picked.chain, picked.active, ch);
    } else if (ch.via === 'own') {
      sweepInactive(picked.chain, picked.active, ch);
    }
    rememberChain(picked.lines, picked.chain);
  }

  function onPeerHeld(ch, reason) {
    untimer(ch, 'handshake');
    const a = ch.att;
    sys(ch, 'held', `peer:${reason}`);
    if (FINAL.has(ch.state)) return;
    if (a.decided && a.decided !== 'ok') return;
    ch.waitOn = 'peer';
    ch.warning = peerHoldSentence(reason);
    setState(ch, reason === 'confirming' ? 'confirming' : 'held', { reason: `peer:${reason}` });
    startPing(ch);
  }

  function evaluate(ch) {
    const a = ch.att;
    if (!a || a.decided !== 'ok' || a.peerSignal !== 'ack') return;
    untimer(ch, 'handshake');
    const wasOpen = ch.everOpen;
    ch.everOpen = true;
    ch.personTried = null;
    ch.backoff = 1000;
    ch.openerRejects = 0;
    ch.waitOn = null;
    sys(ch, wasOpen || ch.state === 'reconnecting' ? 'reconnected' : 'verified', 'open');
    if (FINAL.has(ch.state)) return;
    if (ch.stateLost) {
      const bye = sendFrame(ch, byeFrame('state-lost'));
      finish(ch, 'closed', `resume-state-invalid:${ch.stateLost}`, { linger: bye });
      return;
    }
    ch.ridBumps = 0;
    setState(ch, 'open', { reason: null });
    supersedeWaiting(ch);
    if (FINAL.has(ch.state)) return;
    armIdle(ch);
    startPing(ch);
    receiptsOnOpen(ch);
    ch.pending = [...ch.outbox, ...ch.pending].sort((x, y) => x.seq - y.seq);
    ch.outbox = [];
    pump(ch);
    transfers.onOpen(ch);
    syncRecheck();
  }

  function startPing(ch) {
    const tick = () => {
      if (!ch.link || FINAL.has(ch.state)) return;
      sendFrame(ch, pingFrame());
      timer(ch, 'ping', PING_MS, tick);
    };
    timer(ch, 'ping', PING_MS, tick);
  }

  function trimOutbox(ch, seq) {
    const advanced = seq > (ch.lastAck || 0);
    if (advanced) ch.lastAck = seq;
    ch.outbox = ch.outbox.filter((o) => o.seq > seq);
    ch.pending = ch.pending.filter((o) => o.seq > seq);
    transfers.onAcked(ch, seq);
    saveQueueSoon(ch);
    if (advanced) {
      persist(ch);
      events.emit('acked', { channel_id: ch.rid, peer: ch.peer, last_ack: seq, seq_out: ch.seqOut });
    }
  }

  const unackedFrames = (ch) => [...ch.outbox, ...ch.pending].sort((x, y) => x.seq - y.seq);
  function saveQueueSoon(ch) {
    if (!ch.timers.qsave) timer(ch, 'qsave', QUEUE_SAVE_MS, () => store.writeQueue(ch.rid, ch.seqOut, unackedFrames(ch)));
  }

  function paceWait(ch, bytes) {
    const t = now();
    ch.paced = ch.paced.filter((e) => t - e.t < 60_000);
    const lastSecond = ch.paced.filter((e) => t - e.t < 1000);
    let wait = 0;
    if (lastSecond.length >= PACE_MSGS_PER_S) wait = lastSecond[lastSecond.length - PACE_MSGS_PER_S].t + 1000 - t;
    let used = ch.paced.reduce((a, e) => a + e.n, 0);
    for (const e of ch.paced) {
      if (used + bytes <= PACE_BYTES_PER_MIN) break;
      used -= e.n;
      wait = Math.max(wait, e.t + 60_000 - t);
    }
    return wait;
  }

  function pump(ch) {
    untimer(ch, 'pace');
    if (ch.trustReview || ch.state !== 'open' || !ch.link) return;
    while (ch.pending.length) {
      const f = ch.pending[0];
      const bytes = f.t === 'msg' ? utf8Bytes(f.text) : 0;
      const wait = paceWait(ch, bytes);
      if (wait > 0) { timer(ch, 'pace', wait, () => pump(ch)); return; }
      if (!sendFrame(ch, f)) return;
      ch.pending.shift();
      ch.outbox.push(f);
      ch.paced.push({ t: now(), n: bytes });
      if (f.t === 'file') transfers.onAnnounced(ch, f);
    }
  }

  function openForPeer(ch, t) {
    if (ch.trustReview) return false;
    if (ch.state === 'open') return true;
    if (inHandshake(ch.att)) fail(ch, `frame:${t}-before-open`);
    else reject(ch, 'not-open');
    return false;
  }

  function onFileFrame(ch, f) {
    if (!openForPeer(ch, f.t)) return;
    if (f.t === 'file') { const over = ch.meter.admit(0); if (over) { reject(ch, over); return; } }
    transfers.onFrame(ch, f);
  }

  function onMsg(ch, f) {
    if (!openForPeer(ch, 'msg')) return;
    const bytes = utf8Bytes(f.text);
    const over = ch.meter.admit(bytes);
    if (over) { reject(ch, over); return; }
    if (f.seq <= ch.seqSeen) { sendFrame(ch, ackFrame(ch.seqIn)); return; }
    if (f.seq !== ch.seqSeen + 1) { reject(ch, 'out-of-order'); return; }
    const rec = {
      dir: 'in', seq: f.seq, id: f.id, peer: ch.peer, peer_github: ch.identity.githubId, peer_key: ch.identity.keyFp,
      peer_ts: f.ts, text: f.text, ...(f.reply_to ? { reply_to: f.reply_to } : {}),
    };
    if (!record(ch, rec)) return;
    ch.seqSeen = f.seq;
    ch.countIn += 1;
    markDone(ch, f.seq);
    armIdle(ch);
    events.emit('message', {
      channel_id: ch.rid, peer: ch.peer, peer_github: ch.identity.githubId, peer_key: ch.identity.keyFp,
      seq: f.seq, id: f.id, text: f.text, reply_to: f.reply_to || null,
    });
  }

  function recheck() {
    sweepTrust();
    for (const ch of channels.values()) {
      if (FINAL.has(ch.state) || ch.waitOn !== 'self') continue;
      if (ch.state !== 'confirming' && ch.state !== 'held') continue;
      const cleared = clearedNow(ch);
      if (!cleared) continue;
      if (cleared === 'person') {
        const ppl = trustForDecision().people;
        ch.personTried = { added: ppl && ppl[String(ch.identity.githubId)] ? ppl[String(ch.identity.githubId)].added : '', at: now() };
        ch.liveCheck = true;
        reconnect(ch, 'person-trusted');
        continue;
      }
      sys(ch, ch.state === 'confirming' ? 'confirmed' : 'key-trusted', 'pin store');
      if (!FINAL.has(ch.state)) reconnect(ch, 'cleared');
    }
    syncRecheck();
  }

  function syncRecheck() {
    const need = [...channels.values()].some((c) => !FINAL.has(c.state) && (c.waitOn === 'self' || c.identity));
    if (need && !recheckTimer) {
      const tick = () => { recheckTimer = null; recheck(); };
      recheckTimer = setTimer(tick, RECHECK_MS);
    } else if (!need && recheckTimer) {
      clearTimer(recheckTimer);
      recheckTimer = null;
    }
  }

  function checkPeer(peer) {
    if (typeof peer !== 'string' || !HANDLE_RE.test(peer)) throw new CollabError('bad-handle');
    if (peer === ownHandle) throw new CollabError('self');
    if (!collabOn()) throw new CollabError('collab-off');
  }

  function checkTo(to) {
    if (!to || typeof to !== 'object' || !Number.isSafeInteger(to.id) || to.id <= 0 || typeof to.login !== 'string') throw new CollabError('bad-person');
    if (to.chain != null && (typeof to.chain !== 'string' || !CHAIN_ID_RE.test(to.chain))) throw new CollabError('bad-person');
    if (to.id === ownGithubId()) throw new CollabError('self');
    if (!collabOn()) throw new CollabError('collab-off');
  }
  const cleanTo = (to) => ({ id: to.id, login: String(to.login).slice(0, 39), ...(typeof to.chain === 'string' ? { chain: to.chain } : {}) });
  const withPerson = (c, id) => (c.to && c.to.id === id) || (c.identity && c.identity.githubId === id);
  function liveWithPerson(id) {
    const live = [...channels.values()].filter((c) => c.rid && withPerson(c, id) && !FINAL.has(c.state))
      .sort((a, b) => b.created - a.created);
    return live.find((c) => c.state === 'open') || live[0] || null;
  }
  function personSlotHolder(id) {
    return [...channels.values()].find((c) => c.rid && c.to && c.to.id === id && c.role === 'open'
      && c.state === 'waiting' && !c.everVerified) || null;
  }

  function liveWith(peer) {
    const live = [...channels.values()].filter((c) => c.rid && c.peer === peer && !FINAL.has(c.state))
      .sort((a, b) => b.created - a.created);
    return live.find((c) => c.state === 'open') || live[0] || null;
  }

  function slotHolder(peer) {
    return [...channels.values()].find((c) => c.rid && c.peer === peer && c.role === 'open'
      && (c.state === 'waiting' || c.state === 'reconnecting')) || null;
  }

  const existing = (c) => ({ channel_id: c.rid, state: c.state, expires_at: c.expiresAt ? iso(c.expiresAt) : null, existing: true });

  function probeJoin(peer, lifeS, idleS) {
    return startJoin({ peer, waitMs: 0, lifeS, idleS }).then((r) => r, () => null);
  }

  function open({ peer, to, ttl_s: ttlS, max_life_s: lifeS, idle_s: idleS, note, force = false } = {}) {
    if (to !== undefined) return openPerson({ to, ttlS, lifeS, idleS, note, force });
    try { checkPeer(peer); } catch (e) { return Promise.reject(e); }
    const have = force ? slotHolder(peer) : liveWith(peer);
    if (have) return Promise.resolve(existing(have));
    if (active() >= max) return Promise.reject(new CollabError('too-many-channels'));
    let probe = Promise.resolve(null);
    if (glareWait({ open: true }) === 0) { spendGlare(); probe = probeJoin(peer, lifeS, idleS); }
    return probe.then((j) => {
      if (j) return { channel_id: j.channel_id, state: j.state, expires_at: null, joined: true };
      const again = force ? slotHolder(peer) : liveWith(peer);
      if (again) return existing(again);
      return openSlot({ peer, ttlS, lifeS, idleS, note });
    });
  }

  function openPerson({ to, ttlS, lifeS, idleS, note, force }) {
    try { checkTo(to); } catch (e) { return Promise.reject(e); }
    const who = cleanTo(to);
    const have = force ? personSlotHolder(who.id) : liveWithPerson(who.id);
    if (have) return Promise.resolve(existing(have));
    if (active() >= max) return Promise.reject(new CollabError('too-many-channels'));
    let probe = Promise.resolve(null);
    if (glareWait({ open: true }) === 0) {
      spendGlare();
      probe = startJoin({ to: who, waitMs: 0, lifeS, idleS }).then((r) => r, (e) => (e && FINAL_REFUSALS.has(e.code) ? { refused: e } : null));
    }
    return probe.then((j) => {
      if (j && j.refused) throw j.refused;
      if (j) return { channel_id: j.channel_id, state: j.state, expires_at: null, joined: true };
      const again = force ? personSlotHolder(who.id) : liveWithPerson(who.id);
      if (again) return existing(again);
      return openSlot({ peer: null, to: who, ttlS, lifeS, idleS, note });
    });
  }

  function openSlot({ peer, to = null, ttlS, lifeS, idleS, note }) {
    if (active() >= max) return Promise.reject(new CollabError('too-many-channels'));
    const t = now();
    const ttl = clampInt(ttlS, JOIN_TTL_MIN_S, LIFE_MAX_S, JOIN_TTL_DEFAULT_S);
    const ch = newChannel({
      rid: newRvId(randomBytes), role: 'open', peer, to, created: t, expiresAt: t + ttl * 1000,
      lifeS: clampInt(lifeS, JOIN_TTL_MIN_S, LIFE_MAX_S, LIFE_DEFAULT_S), idleS: clampInt(idleS, 60, LIFE_MAX_S, IDLE_DEFAULT_S),
    });
    if (typeof note === 'string' && note) ch.note = note.slice(0, NOTE_MAX);
    channels.set(ch.rid, ch);
    persist(ch);
    store.writeQueue(ch.rid, 0, []);
    armLife(ch);
    timer(ch, 'window', ttl * 1000 + 5000, () => { if (!ch.everVerified) finish(ch, 'expired', 'join-window'); });
    return new Promise((resolve, reject) => {
      ch.onWaiting = () => {
        ch.onWaiting = null;
        ch.onWaitFail = null;
        store.sys(ch.rid, 'waiting', `ttl=${ttl}`);
        startGlare(ch);
        resolve({ channel_id: ch.rid, state: 'waiting', expires_at: iso(ch.expiresAt) });
      };
      ch.onWaitFail = (reason) => {
        ch.onWaiting = null;
        ch.onWaitFail = null;
        finish(ch, 'closed', reason);
        reject(new CollabError(reason));
      };
      dial(ch);
    });
  }

  function glareRetries(ch) {
    if (ch.to) {
      const own = ownGithubId();
      return Number.isSafeInteger(own) && own > ch.to.id;
    }
    return ownHandle < ch.peer;
  }

  function startGlare(ch) {
    if (!glareRetries(ch)) return;
    const age = Math.max(0, now() - ch.created);
    let at = 0;
    for (let i = 0; i < GLARE_FAST_MS.length; i++) {
      at += GLARE_FAST_MS[i];
      if (at > age) { ch.glareTry = i; timer(ch, 'glare', at - age, () => recheckGlare(ch)); return; }
    }
    ch.glareTry = GLARE_FAST_MS.length;
    timer(ch, 'glare', GLARE_SLOW_MS, () => recheckGlare(ch));
  }

  function recheckGlare(ch) {
    if (ch.state !== 'waiting' || ch.everVerified) return;
    const next = (ms) => {
      if (ch.state !== 'waiting' || ch.everVerified) return;
      timer(ch, 'glare', Math.max(1000, ms), () => recheckGlare(ch));
    };
    const step = () => {
      ch.glareTry = (ch.glareTry || 0) + 1;
      return ch.glareTry < GLARE_FAST_MS.length ? GLARE_FAST_MS[ch.glareTry] : GLARE_SLOW_MS;
    };
    const wait = glareWait();
    if (wait > 0) { next(wait); return; }
    const same = (c) => (ch.to ? withPerson(c, ch.to.id) : c.peer === ch.peer);
    const busy = [...channels.values()].some((c) => c !== ch && same(c) && !FINAL.has(c.state));
    if (busy || active() >= max) { next(step()); return; }
    spendGlare();
    const target = ch.to ? { to: ch.to } : { peer: ch.peer };
    startJoin({ ...target, waitMs: 0, lifeS: ch.lifeS, idleS: ch.idleS }).then((j) => {
      if (FINAL.has(ch.state) || ch.state === 'open') { try { close(j.channel_id, 'superseded'); } catch { /* empty */ } return; }
      ch.glareJoin = j.channel_id;
      next(step());
    }, () => { next(step()); });
  }

  function join({ peer, to, wait_s: waitS, max_life_s: lifeS, idle_s: idleS } = {}) {
    const waitMs = clampInt(waitS, 1, 600, JOIN_WAIT_DEFAULT_S) * 1000;
    if (to !== undefined) {
      try { checkTo(to); } catch (e) { return Promise.reject(e); }
      return startJoin({ to: cleanTo(to), waitMs, lifeS, idleS });
    }
    try { checkPeer(peer); } catch (e) { return Promise.reject(e); }
    return startJoin({ peer, waitMs, lifeS, idleS });
  }

  function startJoin({ peer = null, to = null, waitMs, lifeS, idleS }) {
    if (active() >= max) return Promise.reject(new CollabError('too-many-channels'));
    const t = now();
    const ch = newChannel({
      rid: null, role: 'join', peer: to ? null : peer, to, created: t,
      lifeS: clampInt(lifeS, JOIN_TTL_MIN_S, LIFE_MAX_S, LIFE_DEFAULT_S), idleS: clampInt(idleS, 60, LIFE_MAX_S, IDLE_DEFAULT_S),
    });
    if (to) ch.formAt = 0;
    ch.waitUntil = t + waitMs;
    ch.pendingSlot = true;
    pendingJoins += 1;
    return new Promise((resolve, reject) => {
      ch.onJoined = () => {
        ch.onJoined = null;
        ch.onJoinFail = null;
        armLife(ch);
        persist(ch);
        resolve({ channel_id: ch.rid, state: ch.state, peer: ch.peer });
      };
      ch.onJoinFail = (reason) => { ch.onJoined = null; ch.onJoinFail = null; reject(new CollabError(reason)); };
      dial(ch);
    });
  }

  function send(rid, { text, reply_to: replyTo, by } = {}) {
    const ch = channels.get(rid);
    if (!ch) throw new CollabError('no-channel');
    if (ch.trustReview || ch.state !== 'open') {
      throw Object.assign(new CollabError('not-open'), {
        state: ch.trustReview ? 'held' : ch.state,
        reason: ch.trustReview ? 'trust-review' : (ch.reason || null),
        warning: ch.trustReview ? TRUST_REVIEW_WARNING : (ch.warning || null),
      });
    }
    const bad = checkOutboundText(text);
    if (bad) throw new CollabError(bad);
    if (replyTo != null && !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(String(replyTo))) throw new CollabError('bad-reply-to');
    if (ch.pending.length + ch.outbox.length >= SEND_QUEUE_MAX) throw new CollabError('backlog');
    const t = now();
    const frame = msgFrame({ id: ulid(t, randomBytes), seq: ch.seqOut + 1, ts: iso(t), text, replyTo });
    if (!store.writeQueue(rid, frame.seq, [...unackedFrames(ch), frame])) throw new CollabError('store');
    const rec = { dir: 'out', seq: frame.seq, id: frame.id, text, ...(replyTo ? { reply_to: replyTo } : {}), ...(byOk(by) ? { by } : {}) };
    if (!record(ch, rec)) throw new CollabError(ch.reason || 'store');
    ch.seqOut = frame.seq;
    ch.countOut += 1;
    ch.pending.push(frame);
    persist(ch);
    pump(ch);
    armIdle(ch);
    return { channel_id: rid, seq: frame.seq, id: frame.id, queued: ch.pending.includes(frame) };
  }

  async function sendFile(rid, { path, reply_to: replyTo, by } = {}) {
    const ch = channels.get(rid);
    if (!ch) throw new CollabError('no-channel');
    if (ch.trustReview || ch.state !== 'open') {
      throw Object.assign(new CollabError('not-open'), {
        state: ch.trustReview ? 'held' : ch.state,
        reason: ch.trustReview ? 'trust-review' : (ch.reason || null),
        warning: ch.trustReview ? TRUST_REVIEW_WARNING : (ch.warning || null),
      });
    }
    if (replyTo != null && !ULID_RE.test(String(replyTo))) throw new CollabError('bad-reply-to');
    if (transfers.inFlightOut(ch) >= TRANSFERS_MAX) throw new CollabError('too-many-transfers');
    if (ch.pending.length + ch.outbox.length >= SEND_QUEUE_MAX) throw new CollabError('backlog');
    ch.preparing += 1;
    let src;
    try {
      src = await openSource(path, { max: transfers.limits.file });
    } catch (e) {
      throw Object.assign(new CollabError(e && e.code ? e.code : 'unreadable'), { detail: (e && e.detail) || '' });
    } finally {
      ch.preparing -= 1;
    }
    const again = (ch.trustReview || ch.state !== 'open') ? 'not-open'
      : transfers.inFlightOut(ch) >= TRANSFERS_MAX ? 'too-many-transfers'
        : ch.pending.length + ch.outbox.length >= SEND_QUEUE_MAX ? 'backlog' : null;
    if (again) { closeSource(src.fd); throw new CollabError(again); }
    const t = now();
    const frame = fileFrame({
      id: ulid(t, randomBytes), seq: ch.seqOut + 1, name: src.name, size: src.size, sha256: src.sha256, replyTo,
    });
    if (!store.writeQueue(rid, frame.seq, [...unackedFrames(ch), frame])) { closeSource(src.fd); throw new CollabError('store'); }
    const rec = {
      dir: 'out', seq: frame.seq, id: frame.id, file: { name: src.name, size: src.size, sha256: src.sha256, path: src.realPath },
      ...(replyTo ? { reply_to: replyTo } : {}), ...(byOk(by) ? { by } : {}),
    };
    if (!record(ch, rec)) { closeSource(src.fd); throw new CollabError(ch.reason || 'store'); }
    ch.seqOut = frame.seq;
    ch.countOut += 1;
    transfers.addOutbound(ch, { id: frame.id, seq: frame.seq, size: src.size, sha256: src.sha256, fd: src.fd });
    ch.pending.push(frame);
    persist(ch);
    pump(ch);
    armIdle(ch);
    return { channel_id: rid, id: frame.id, seq: frame.seq, size: src.size, sha256: src.sha256, state: 'sending' };
  }

  function saveFile(rid, { seq, dest } = {}) {
    if (typeof rid !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(rid)) throw new CollabError('no-channel');
    try {
      const deny = typeof saveDeny === 'function' ? saveDeny() : saveDeny;
      return saveQuarantined({ dir: store.dir, rid, seq, dest, roots: rootsFn(), deny });
    } catch (e) {
      throw Object.assign(new CollabError(e && e.code ? e.code : 'unwritable'), { detail: (e && e.detail) || '' });
    }
  }

  function close(rid, reason = 'closed') {
    const ch = channels.get(rid);
    if (!ch) throw new CollabError('no-channel');
    if (FINAL.has(ch.state)) return view(ch);
    const g = ch.glareJoin ? channels.get(ch.glareJoin) : null;
    ch.glareJoin = null;
    if (g && !FINAL.has(g.state) && g.state !== 'open' && !carried(g)) close(g.rid, 'superseded');
    const bye = canBye(ch) && sendFrame(ch, byeFrame(reason));
    finish(ch, 'closed', reason, { linger: bye });
    return view(ch);
  }

  function resume() {
    const t = now();
    const rows = store.readChannels();
    const out = [];
    for (const r of Object.values(rows)) {
      if (FINAL.has(r.state) || channels.has(r.rid)) continue;
      if (relayName && !isRelayRow(r, relayName)) continue;
      const created = Date.parse(r.opened);
      const deadline = Date.parse(r.deadline);
      const expiresAt = r.expires_at ? Date.parse(r.expires_at) : null;
      const to = r.to && typeof r.to === 'object' && Number.isSafeInteger(r.to.github_id) && r.to.github_id > 0
        && typeof r.to.login === 'string' ? {
          id: r.to.github_id, login: r.to.login.slice(0, 39),
          ...(typeof r.to.chain === 'string' && CHAIN_ID_RE.test(r.to.chain) ? { chain: r.to.chain } : {}),
        } : null;
      const handleOk = typeof r.peer === 'string' && HANDLE_RE.test(r.peer);
      const peerOk = handleOk || (to && r.peer == null && r.role === 'open' && !LIVE_AFTER_VERIFY.has(r.state));
      if ((r.role !== 'open' && r.role !== 'join') || !peerOk || !Number.isFinite(created) || !Number.isFinite(deadline)) continue;
      const ch = newChannel({
        rid: r.rid, role: r.role, peer: handleOk ? r.peer : null, to, created, expiresAt,
        lifeS: clampInt(r.max_life_s, JOIN_TTL_MIN_S, LIFE_MAX_S, LIFE_DEFAULT_S), idleS: clampInt(r.idle_s, 60, LIFE_MAX_S, IDLE_DEFAULT_S),
      });
      ch.deadline = Math.min(deadline, created + LIFE_MAX_S * 1000);
      ch.seqOut = clampInt(r.seq_out, 0, Number.MAX_SAFE_INTEGER, 0);
      ch.seqIn = clampInt(r.seq_in, 0, Number.MAX_SAFE_INTEGER, 0);
      ch.seqSeen = ch.seqIn;
      ch.countIn = clampInt(r.counts && r.counts.in, 0, Number.MAX_SAFE_INTEGER, 0);
      ch.countOut = clampInt(r.counts && r.counts.out, 0, Number.MAX_SAFE_INTEGER, 0);
      ch.cursors = r.cursors && typeof r.cursors === 'object' ? r.cursors : {};
      ch.lastAck = clampInt(r.last_ack, 0, Number.MAX_SAFE_INTEGER, 0);
      ch.peerRead = clampInt(r.peer_read, 0, ch.seqOut || 0, 0);
      ch.readReceipts = r.read_receipts === true;
      if (typeof r.note === 'string') ch.note = r.note.slice(0, NOTE_MAX);
      ch.state = r.state;
      const since = r.state === 'reconnecting' && typeof r.reconnecting_since === 'string' ? Date.parse(r.reconnecting_since) : NaN;
      if (Number.isFinite(since) && since <= t) ch.reconnectSince = since;
      channels.set(ch.rid, ch);
      const verified = LIVE_AFTER_VERIFY.has(r.state) && Number.isSafeInteger(r.peer_github) && typeof r.peer_key === 'string';
      if (verified) ch.identity = { githubId: r.peer_github, keyFp: r.peer_key };
      if (t >= ch.deadline) { finish(ch, 'closed', 'max-life'); out.push(view(ch)); continue; }
      if (active() > max) { finish(ch, 'closed', 'too-many-channels'); out.push(view(ch)); continue; }
      armLife(ch);
      if (verified) {
        transfers.restore(ch, r);
        if (FINAL.has(ch.state)) { out.push(view(ch)); continue; }
        const q = store.readQueue(ch.rid);
        if (q.ok && (q.seqOut === ch.seqOut || q.seqOut === ch.seqOut + 1)) {
          ch.seqOut = q.seqOut;
          ch.pending = q.frames;
          transfers.restoreOutbound(ch, q.frames);
        } else if (!(q.reason === 'missing' && ch.seqOut === 0)) {
          ch.stateLost = q.ok ? 'seq' : q.reason;
        }
        ch.everVerified = true;
        ch.everOpen = r.state === 'open' || r.state === 'reconnecting';
        reconnect(ch, 'proxy-restart');
      } else if (ch.role === 'open' && expiresAt && t < expiresAt) {
        setState(ch, 'waiting', { reason: 'proxy-restart' });
        timer(ch, 'window', expiresAt - t + 5000, () => { if (!ch.everVerified) finish(ch, 'expired', 'join-window'); });
        dial(ch);
        startGlare(ch);
      } else {
        finish(ch, ch.role === 'open' ? 'expired' : 'closed', 'proxy-restart');
      }
      out.push(view(ch));
    }
    return out;
  }

  function cursor(rid, key, seq) {
    const ch = channels.get(rid);
    if (!ch || typeof key !== 'string' || !CURSOR_KEY_RE.test(key)) return null;
    const cur = ch.cursors && Number.isSafeInteger(ch.cursors[key]) ? ch.cursors[key] : 0;
    if (seq === undefined) return cur;
    if (!Number.isSafeInteger(seq) || seq < 0) return cur;
    const next = { ...(ch.cursors || {}) };
    delete next[key];
    next[key] = Math.max(cur, seq);
    const keys = Object.keys(next);
    for (const k of keys.slice(0, Math.max(0, keys.length - CURSORS_MAX))) delete next[k];
    ch.cursors = next;
    persist(ch);
    sendRead(ch);
    return next[key];
  }

  const negotiated = (ch) => !!(ch.rr && ch.rr.mine && ch.rr.peer && ch.link === ch.rr.link);

  function setReceipts(ch, on) {
    if (!!ch.readReceipts === on) return;
    ch.readReceipts = on;
    persist(ch);
  }

  function receiptsOnOpen(ch) {
    setReceipts(ch, negotiated(ch));
    sendRead(ch);
  }

  function sendRead(ch) {
    if (ch.trustReview || !negotiated(ch) || ch.state !== 'open') return;
    const high = Math.max(ch.readHigh || 0, maxCursor(ch.cursors));
    ch.readHigh = high;
    if (high <= ch.rr.sent) return;
    if (ch.rr.link.capsSend(readFrame(high))) ch.rr.sent = high;
  }

  function onCaps(ch, l, raw) {
    const rr = ch.rr;
    if (!rr || rr.link !== l || !rr.mine) return;
    const f = parseCapsFrame(raw);
    if (!f) return;
    if (f.t === 'caps') {
      if (rr.capsSeen) return;
      rr.capsSeen = true;
      rr.peer = f.caps.includes(CAP_READ);
      if (ch.state === 'open') { setReceipts(ch, negotiated(ch)); sendRead(ch); }
      if (rr.earlyRead != null) { const seq = rr.earlyRead; rr.earlyRead = null; takeRead(ch, seq); }
      return;
    }
    if (!rr.capsSeen) { rr.earlyRead = Math.max(rr.earlyRead || 0, f.seq); return; }
    takeRead(ch, f.seq);
  }

  function takeRead(ch, seq) {
    if (ch.state !== 'open') return;
    const next = acceptRead(seq, { negotiated: negotiated(ch), seqOut: ch.seqOut, peerRead: ch.peerRead });
    if (next == null) return;
    ch.peerRead = next;
    persist(ch);
    events.emit('read', { channel_id: ch.rid, peer: ch.peer, peer_read: next });
  }

  function shutdown() {
    if (recheckTimer) { clearTimer(recheckTimer); recheckTimer = null; }
    for (const ch of channels.values()) {
      for (const k of Object.keys(ch.timers)) untimer(ch, k);
      dropLink(ch);
      transfers.onShutdown(ch);
    }
  }

  function announceChain(lines) {
    if (!Array.isArray(lines)) return;
    const verified = verifyChain(lines);
    if (!verified.ok) return;
    ownCached = { ...verified, lines };
    ownKey = chainKey(lines);
    const parts = chainFrames(lines);
    const fp = selfFp || ownFp();
    const selfGone = !!(fp && !verified.active.includes(fp));
    for (const ch of [...channels.values()]) {
      if (FINAL.has(ch.state)) continue;
      if (parts && ch.state === 'open' && ch.link && !ch.trustReview) {
        for (const frame of parts) {
          if (!sendFrame(ch, frame)) break;
        }
      }
      if (selfGone) { closeForChain(ch, 'revoked'); continue; }
      if (ch.via === 'own' && ch.identity && !verified.active.includes(ch.identity.keyFp)) {
        closeForChain(ch, 'peer-revoked');
      }
    }
  }

  return {
    events,
    open,
    join,
    send,
    sendFile,
    saveFile,
    close,
    resume,
    recheck,
    cursor,
    announceChain,
    shutdown,
    list: () => [...channels.values()].filter((c) => c.rid).map(view),
    get: (rid) => (channels.has(rid) ? view(channels.get(rid)) : null),
  };
}

function byOk(by) {
  if (!by || typeof by !== 'object' || Array.isArray(by)) return false;
  return Object.entries(by).every(([k, v]) => ['pane', 'agent', 'verification'].includes(k) && typeof v === 'string' && v.length <= 64);
}

export function readReceiptsSetting({ configDir, env = process.env } = {}) {
  const row = effectiveSettings({ stores: { [SCOPE_PRODUCT]: readStore(settingsFile(SCOPE_PRODUCT, { configDir })) }, env })
    .find((r) => r.key === READ_RECEIPTS_KEY);
  return row ? row.value === true : true;
}

const SUSPEND_READ_SELF = 'SHA256:' + 'A'.repeat(43);

function fileStamp(file) {
  try {
    const st = statSync(file);
    return st.mtimeMs + ':' + st.size;
  } catch {
    return 'missing';
  }
}

export function suspendedIdsForBox(configDir) {
  let cache = null;
  let seen = '';
  return () => {
    try {
      const dir = socialDir(configDir);
      const file = syncPath(configDir);
      const peopleFile = peoplePath(peersPath(configDir));
      const mark = fileStamp(join(dir, CHAIN_FILE)) + '|' + fileStamp(join(dir, STATE_FILE)) + '|' + fileStamp(file) + '|' + fileStamp(peopleFile);
      if (cache && seen === mark) return cache;
      seen = mark;
      cache = [];
      if (!existsSync(file)) return cache;
      const lines = readChain(dir);
      const verified = verifyChain(lines);
      if (!verified || verified.ok !== true) return cache;
      const st = readState(dir);
      if (st && st.chain && st.chain !== verified.chain) return cache;
      const sync = createSyncStore({ file, self: SUSPEND_READ_SELF, unsigned: true });
      const doc = sync.read();
      cache = flaggedTrusts(doc, {
        active: verified.active,
        revoked: revokedKeyFps(lines, verified.active),
        priorActive: st.priorActive,
        self: boxOwnFingerprint(configDir),
        lifted: liftedChainsIn(peopleFile),
      }).map((row) => (row.githubId != null ? row.githubId : row.chain));
      return cache;
    } catch {
      cache = [];
      return cache;
    }
  };
}

export function collabEngineDeps(configDir, opts) {
  return { ...(opts || {}), suspendedIds: suspendedIdsForBox(configDir) };
}

export function collabChannelRouteDeps(configDir, opts) {
  return { ...(opts || {}), suspendedIds: suspendedIdsForBox(configDir) };
}

let _engine = null;
export const collabEngine = () => _engine;

export async function startCollabEngine({ SIGNAL_HOST, TT_HANDLE, TT_CRED, CONFIG_DIR, RELAY_BASE = '', STATE_DIR = '', link = null, log = console.log }) {
  if (_engine) return _engine;
  const WS = (await import('ws').catch(() => null))?.WebSocket;
  const ndcMod = await import('node-datachannel').catch(() => null);
  const ndc = ndcMod && (ndcMod.default || ndcMod);
  if (!WS || !ndc) { log('[termtether/collab] ws or node-datachannel unavailable: collaboration channels off'); return null; }
  const { boxIdentity, signCollabV2 } = await import('./identity.mjs');
  const { chainProof } = await import('./chain-proof.mjs');
  const { collabSwitchOn } = await import('./collab-switch.mjs');
  const { collabGistId, githubIdForBox } = await import('./github-identity.mjs');
  const { readPeer, writePeer, socialStateDir } = await import('./social-store.mjs');
  const configDir = CONFIG_DIR || process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');
  const peerDir = socialStateDir(process.env, homedir());
  _engine = createCollabEngine(collabEngineDeps(configDir, {
    host: SIGNAL_HOST, cred: TT_CRED, ownHandle: TT_HANDLE, WS, ndc,
    collabOn: () => collabSwitchOn({ configDir }),
    ownGist: () => {
      const id = boxIdentity();
      return collabGistId({ configDir, boxGist: id && id.gist && id.gist.id });
    },
    ownGithubId: () => githubIdForBox({ configDir }),
    proof: chainProof({ base: RELAY_BASE }),
    sign: signCollabV2,
    ownChain: () => { try { return readChain(socialDir(configDir)); } catch { return []; } },
    readChainCache: (id) => readPeer(peerDir, id),
    writeChainCache: (id, lines) => { try { writePeer(peerDir, id, lines); } catch { /* empty */ } },
    ownFp: () => { const id = boxIdentity(); return id && id.fp; },
    peersFile: peersPath(configDir),
    ...(STATE_DIR ? { store: createCollabStore({ dir: STATE_DIR }) } : {}),
    relay: RELAY_BASE,
    saveDeny: () => [configDir, ...collabStateBases(process.env)],
    readReceipts: () => readReceiptsSetting({ configDir, env: process.env }),
    ...(typeof link === 'function' ? { link } : {}),
    log,
  }));
  _engine.resume();
  return _engine;
}

export function stopCollabEngine() {
  if (_engine && typeof _engine.shutdown === 'function') {
    try { _engine.shutdown(); } catch { /* empty */ }
  }
  _engine = null;
}
