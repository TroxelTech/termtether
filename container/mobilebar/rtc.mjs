import nodeDataChannel from 'node-datachannel';
import WebSocket from 'ws';
import { coturnCred, createCfTurn, createTurnLedger, BOX_CALLER } from './turn-creds.mjs';
import { join } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { networkInterfaces } from 'node:os';
import { signAnswer } from './identity.mjs';
import { createTermTable, cidConflictFrame } from './term-cid.mjs';
import { ownerTag } from './client-owner.mjs';
import { RELAYED_NO_CALLER } from './owner-guard.mjs';
import { authRefusedFrame } from './owner-hint.mjs';
import { SHARED_TERM_DIR, TMUX_SOCKET, ttydUpstream, CONFIG_DIR, RELAY_BASE } from './config.mjs';
import { tierPolicy, stunUrls, staticTurn } from './tier-policy.mjs';
import { issueGrant, withGrantArg } from './ttyd-grant.mjs';
import { usage, isTtydInput } from './dev-usage.mjs';
import { wsDial, upstreamDownReason } from './ttyd-upstream.mjs';
let ttydDownLoggedAt = 0;
import { revokedCtrlFrame, ROLE_CHANGED } from './live-revoke.mjs';
import { createReadOnlyInputFilter, withRoleArg } from './readonly-term.mjs';
import { parseRole, leastRole, ROLE_READ_ONLY, ROLE_OWNER, READ_ONLY_ANY_WORKSPACE } from './share-role-gate.mjs';
import { createOutputCoalescer } from './term-coalesce.mjs';
import { wireTermBackpressure } from './term-backpressure.mjs';
import { readTermAck } from './term-ack.mjs';
import { createTermCompressor, createSwitchLog, Z_OPTIN } from './term-compress.mjs';
import { APP_LEASE, BG_LEASE_MS, bgLeaseMax, createLeasePool, parseLeaseFrame } from './bg-lease.mjs';
import { boxAlerts } from './alert-feed.mjs';
import { boxEvents } from './ctrl-events.mjs';
import { boxMetrics } from './netdata-feed.mjs';
import { bridgeForward } from './fwd-relay.mjs';
import { channelVerdict, offerFingerprint } from './fwd-peer.mjs';
import { createPeerBudget, pendingSaturationNotice, unknownLabelNotice, pendingCapOf, MAX_PENDING_PEERS } from './fwd-budget.mjs';
import { CTRL_MAX_UPLOADS, CTRL_MAX_REQUESTS, CTRL_PEER_BUF_MAX, CTRL_UPLOAD_IDLE_MS, CTRL_BOX_BUF_MAX, ctrlBoxQueue, createUploadBody, pumpResponse, createCapLog, loopbackFailure } from './ctrl-stream.mjs';
import { createLinkBook, linkKey, reapLine, reapNotice, pcTransport } from './box-link.mjs';
import { createVoiceHub, voiceEnabled } from './voice.mjs';
import { clientFormat, clientTty, tmuxOut } from './tmux.mjs';
import { createTabRecords, LEFT_FMT } from './tab-record.mjs';
import { spawn, execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

const terms = createTermTable();


function primaryLanIp() {
  const ifs = networkInterfaces();
  for (const [name, addrs] of Object.entries(ifs)) {
    if (/^(lo|docker|br-|tailscale|veth|virbr|cni|flannel|kube|zt|wg)/i.test(name)) continue;
    for (const a of (addrs || [])) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return null;
}
const RTC_BIND = (() => {
  const v = process.env.TT_RTC_BIND;
  if (!v || /^(off|0|false|no)$/i.test(v)) return null;
  if (/^(auto|on)$/i.test(v)) return primaryLanIp();
  return v;
})();
if (RTC_BIND) console.log('[termtether/rtc] binding ICE to', RTC_BIND, '(escape hatch; disables non-bound direct paths)');

const TIER = tierPolicy(RELAY_BASE);
const STATIC_TURN = TIER.turn === 'static';
const STUN = stunUrls(TIER, process.env);

function turnCred(caller) {
  if (STATIC_TURN) return staticTurn(TIER, process.env);
  return coturnCred({ secret: process.env.TT_TURN_SECRET, urls: process.env.TT_TURN_URL, ttl: process.env.TT_TURN_TTL, caller });
}

const TURN_TLS_443 = 'turns:turn.cloudflare.com:443?transport=tcp';

function iceUrls(entry) {
  if (!entry || typeof entry !== 'object') return [];
  if (Array.isArray(entry.urls)) return entry.urls.filter((u) => typeof u === 'string' && u);
  if (typeof entry.urls === 'string' && entry.urls) return [entry.urls];
  return [];
}

function withTurnTls443(iceServers, skip) {
  if (skip) return iceServers;
  const list = Array.isArray(iceServers) ? iceServers : (iceServers ? [iceServers] : []);
  if (!list.length || list.some((e) => iceUrls(e).includes(TURN_TLS_443))) return iceServers;
  const idx = list.findIndex((e) => iceUrls(e).some((u) => /^turns?:/i.test(u)));
  if (idx < 0) return iceServers;
  const next = { ...list[idx], urls: [...iceUrls(list[idx]), TURN_TLS_443] };
  if (!Array.isArray(iceServers)) return next;
  const copy = list.slice();
  copy[idx] = next;
  return copy;
}

function cfTurnNo443() {
  return process.env.TT_CF_TURN_NO_443 === '1';
}

const TURN_LEDGER_FILE = join(CONFIG_DIR, 'turn-ledger.json');
const cfTurn = createCfTurn({
  base: RELAY_BASE,
  ledger: createTurnLedger({
    store: {
      load: () => { try { return JSON.parse(readFileSync(TURN_LEDGER_FILE, 'utf8')); } catch { return null; } },
      save: (obj) => writeFileAtomic(TURN_LEDGER_FILE, JSON.stringify(obj), { mode: 0o600 }),
    },
  }),
});
async function cloudflareIce(caller, who = {}) {
  const kid = process.env.TT_CF_TURN_KEY_ID, tok = process.env.TT_CF_TURN_TOKEN;
  if (STATIC_TURN || !kid || !tok) return null;
  const got = await cfTurn.get({ kid, tok, ttl: process.env.TT_CF_TURN_TTL, caller, sub: who.sub || '', iat: who.iat || 0 });
  if (!got) return null;
  if (got.stale) console.error('[termtether/rtc] cloudflare TURN: serving a STALE cached credential (past its reuse window by ' + Math.round(got.staleFor / 1000) + 's)');
  return { server: withTurnTls443(got.server, cfTurnNo443()), stale: !!got.stale };
}

export async function clientIceConfig(caller, who = {}) {
  const iceServers = [{ urls: STUN }];
  const cfConfigured = !STATIC_TURN && !!(process.env.TT_CF_TURN_KEY_ID && process.env.TT_CF_TURN_TOKEN);
  const got = await cloudflareIce(caller, who), cf = got && got.server; if (cf) iceServers.push(cf);
  const t = turnCred(caller); if (t) iceServers.push({ urls: t.urls, username: t.username, credential: t.credential });
  const registered = ['cloudflare', 'coturn'], configured = [], minted = [], failed = [];
  if (cfConfigured) { configured.push('cloudflare'); (cf ? minted : failed).push('cloudflare'); }
  if (t) { configured.push('coturn'); minted.push('coturn'); }
  return {
    iceServers,
    providers: { registered, configured, minted, failed, unconfigured: registered.filter((n) => !configured.includes(n)), stale: (got && got.stale) ? ['cloudflare'] : [] },
  };
}

export function revokeTurnDenied(denied) {
  return cfTurn.revokeDenied(denied, { kid: process.env.TT_CF_TURN_KEY_ID, tok: process.env.TT_CF_TURN_TOKEN });
}

async function iceStrings() {
  const list = [...STUN];
  const cf = ((await cloudflareIce(BOX_CALLER)) || {}).server;
  if (cf) for (const u of (cf.urls || [])) {
    if (!u.startsWith('turn:')) continue;
    const [scheme, hostport] = u.split(/:(.+)/);
    if (scheme && hostport) list.push(`${scheme}:${encodeURIComponent(cf.username)}:${encodeURIComponent(cf.credential)}@${hostport}`);
  }
  const t = turnCred(BOX_CALLER);
  if (t) for (const u of t.urls) {
    const [scheme, hostport] = u.split(/:(.+)/);
    if (scheme && hostport) list.push(`${scheme}:${encodeURIComponent(t.username)}:${encodeURIComponent(t.credential)}@${hostport}`);
  }
  return list;
}

const MAX_PEERS = Number(process.env.TT_RTC_MAX_PEERS || 32);
const MAX_PENDING = pendingCapOf(process.env.TT_RTC_MAX_PENDING || MAX_PENDING_PEERS);
const pendingNotice = pendingSaturationNotice({ maxPending: MAX_PENDING });
const fwdPendingNotice = pendingSaturationNotice({ maxPending: () => peerBudget.caps().fwdPending, pool: 'forwarded-port pending-peer' });
const peerBudget = createPeerBudget({ maxUi: MAX_PEERS, maxPending: MAX_PENDING, onPendingEvict: () => pendingNotice.note(), onFwdPendingEvict: () => fwdPendingNotice.note() });
const unknownFwdNotice = unknownLabelNotice();
const FWD_PEER_AUTH_MS = 10000;
const PENDING_OPEN_MS = 5000;
const PEER_AUTH_MS = 12000;
export const HELD_TERM_MAX = 2;
export const TERM_LIVE_MAX = 8;
const PEER_IDLE_MS = 20000;
const REVOKE_FLUSH_MS = 300;
const bgLeases = createLeasePool(bgLeaseMax(MAX_PEERS));
const linkBook = createLinkBook();
export function createTermBpBook() {
  const termBps = new Map();
  return {
    track(key, bp) {
      if (!key || !bp) return () => {};
      termBps.set(key, bp);
      return () => { if (termBps.get(key) === bp) termBps.delete(key); };
    },
    clear(key) { if (key) termBps.delete(key); },
    take(key) {
      const bp = key ? termBps.get(key) : null;
      if (!bp || typeof bp.takeMinute !== 'function') return null;
      try { return bp.takeMinute(); } catch (e) { return null; }
    },
  };
}
const termBpBook = createTermBpBook();
export const trackTermBp = (key, bp) => termBpBook.track(key, bp);
export const clearTermBp = (key) => termBpBook.clear(key);
export const linkBp = (key) => termBpBook.take(key);
const reapLog = reapNotice();
export const boxLink = (key) => linkBook.get(key);
const voiceHub = voiceEnabled(process.env) ? createVoiceHub({ ndc: nodeDataChannel, iceStrings, tmuxOut, clientTty, ownerTag, spawn, execFile, readFileSync, readdirSync }) : null;

function peerLifecycle({ closePc, idleMs = PEER_IDLE_MS, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now, onLeaseEnd = () => {} }) {
  let live = 0, idle = null, closed = false, leaseUntil = 0, leasable = false;
  let appLeased = false, appFirst = null, appAt = 0;
  const endLease = () => { if (!leaseUntil) return; leaseUntil = 0; appLeased = false; try { onLeaseEnd(); } catch {} };
  const arm = () => { clearTimer(idle); const wait = Math.max(idleMs, leaseUntil ? leaseUntil - now() : 0); idle = setTimer(() => { if (!live) close(); }, wait); };
  const close = () => { if (closed) return; closed = true; clearTimer(idle); endLease(); closePc(); };
  const hold = () => {
    live++; clearTimer(idle);
    let gone = false;
    return () => { if (gone) return; gone = true; if (--live <= 0) { live = 0; arm(); } };
  };
  arm();
  return {
    close,
    termOpened() { endLease(); leasable = true; return hold(); },
    hold,
    onState(s) { if (s === 'failed' || s === 'closed') close(); },
    liveTerms: () => live,
    background(ms) { if (closed || leaseUntil || !leasable) return false; leasable = false; leaseUntil = now() + ms; if (!live) arm(); return true; },
    foreground() { if (closed) return; const had = !!leaseUntil; endLease(); if (had && !live) arm(); },
    leased: () => !!leaseUntil,
    appLease({ termMs, renewGapMs, maxMs }) {
      if (closed || (leaseUntil && !appLeased)) return null;
      const t = now();
      if (appFirst === null) appFirst = t;
      const cap = appFirst + maxMs;
      if (t >= cap) return null;
      if (appLeased && t - appAt < renewGapMs) return { ms: 0 };
      leaseUntil = Math.min(t + termMs, cap); appLeased = true; appAt = t;
      if (!live) arm();
      return { ms: leaseUntil - t };
    },
    appLeased: () => appLeased,
  };
}

let roleResolver = null;
export function setRoleResolver(fn) { roleResolver = typeof fn === 'function' ? fn : null; }
function roleFor(sub, opts = {}) {
  try {
    const f = typeof opts.roleFor === 'function' ? opts.roleFor : roleResolver;
    return (f && parseRole(f(String(sub || '')))) || ROLE_READ_ONLY;
  } catch {
    return ROLE_READ_ONLY;
  }
}

export async function handleOffer(offerSdp, offerCandidates = [], opts = {}) {
  if ((opts.via || '') === 'fwd' && !(typeof opts.fwdLabelKnown === 'function' && opts.fwdLabelKnown(opts.label || ''))) {
    unknownFwdNotice.note();
    throw Object.assign(new Error('unknown forwarded origin'), { logged: true });
  }
  const ownIce = Array.isArray(opts.iceServers);
  const ice = ownIce ? opts.iceServers : await iceStrings();
  return new Promise((resolve, reject) => {
    const via = opts.via || '';
    const offerAt = Date.now();
    let closePcLater = () => {};
    const slot = peerBudget.admit({ via, label: opts.label || '', evict: () => closePcLater(), authed: !opts.authorize });
    if (!slot) { reject(new Error('too many active peers')); return; }
    let pc;
    try { pc = new nodeDataChannel.PeerConnection('box', RTC_BIND ? { iceServers: ice, bindAddress: RTC_BIND } : { iceServers: ice }); }
    catch (e) { slot.release(); reject(e); return; }
    let closed = false;
    let peerAuthTimer = null;
    let openTimer = null;
    let ctrlDc = null;
    let untrackLive = () => {};
    let voice = null;
    const lk = via === 'fwd' ? '' : linkKey(offerFingerprint(offerSdp));
    if (lk) { linkBook.track(lk, pc); pc.__ttLk = lk; }
    const closePc = () => { if (closed) return; closed = true; slot.release(); clearTimeout(peerAuthTimer); clearTimeout(openTimer); untrackLive(); if (voice) { try { voice.close(); } catch {} } if (lk) { linkBook.close(lk); clearTermBp(lk); } try { pc.close(); } catch {} life.close(); };
    closePcLater = closePc;
    const revokePeer = (why) => {
      const signOut = why !== ROLE_CHANGED;
      try { if (signOut && ctrlDc && (typeof ctrlDc.isOpen !== 'function' || ctrlDc.isOpen())) ctrlDc.sendMessage(revokedCtrlFrame(why)); } catch {}
      setTimeout(closePc, signOut ? REVOKE_FLUSH_MS : 0);
    };
    const trackLive = (sub, iat, role) => {
      if (!opts.live || !sub) return;
      untrackLive();
      untrackLive = opts.live.track({ kind: 'rtc', sub, iat, role, close: revokePeer });
    };
    const life = peerLifecycle({ closePc, onLeaseEnd: () => bgLeases.release() });
    const onLease = (kind) => {
      if (kind === 'fg') { life.foreground(); return null; }
      if (kind === 'app' || kind === 'ui') {
        const tag = kind === 'ui' ? { ui: true } : { app: true };
        if (!life.leased() && !bgLeases.acquire()) return { type: 'lease', ok: false, ...tag };
        const had = life.leased();
        const g = life.appLease(APP_LEASE);
        if (!g) { if (!had) bgLeases.release(); return { type: 'lease', ok: false, ...tag }; }
        return { type: 'lease', ok: true, ms: g.ms, ...tag };
      }
      if (life.leased()) return { type: 'lease', ok: true, ms: 0 };
      if (!bgLeases.acquire()) return { type: 'lease', ok: false };
      if (!life.background(BG_LEASE_MS)) { bgLeases.release(); return { type: 'lease', ok: false }; }
      return { type: 'lease', ok: true, ms: BG_LEASE_MS };
    };
    let authedSub = String(opts.sub || '');
    let authedIat = Number(opts.iat) || 0;
    let authedRole = authedSub ? roleFor(authedSub, opts) : ROLE_READ_ONLY;
    if (voiceHub && via !== 'fwd') voice = voiceHub.forPeer({ sub: () => authedSub, ...(ownIce ? { ice } : {}) });
    const bridgeTerm = (dc) => {
      const role = leastRole(authedRole, roleFor(authedSub, opts));
      const args = { ...termArgsFromDc(dc, opts), sub: authedSub, readOnly: role === ROLE_READ_ONLY, owner: role === ROLE_OWNER };
      if (terms.clash(args.cid, args)) { refuseClash(dc, args.cid); return; }
      bridgeToTtyd(pc, dc, life.termOpened(), { ...args, peer: { pc, close: closePc, terms: life.liveTerms } });
    };
    const refuseClash = (dc, cid) => {
      try { if (ctrlDc && (typeof ctrlDc.isOpen !== 'function' || ctrlDc.isOpen())) ctrlDc.sendMessage(cidConflictFrame(cid)); } catch {}
      try { dc.close(); } catch {}
      console.log('[termtether/rtc] cid-conflict: refused a second window\'s terminal on a tab id another live window holds');
    };
    const promote = () => {
      if (slot.authed()) return true;
      if (!closed) console.warn(`[termtether/rtc] authenticated peer refused: all ${MAX_PEERS} UI peer slots are held by authenticated peers`);
      return false;
    };
    const gate = opts.authorize ? { authorize: opts.authorize, closePc, promote, reap: (why) => reap(why) } : null;
    let authed = !gate;
    const heldTerm = [];
    const onAuthed = (who) => {
      authed = true; if (who && who.sub) { authedSub = String(who.sub); authedIat = Number(who.iat) || 0; } clearTimeout(peerAuthTimer);
      authedRole = roleFor(authedSub, opts);
      trackLive(authedSub, who && who.iat, authedRole);
      for (const t of heldTerm.splice(0)) bridgeTerm(t);
    };
    if (!gate) trackLive(authedSub, opts.iat, authedRole);
    let channelOpened = false;
    const reap = (why) => {
      if (closed) return;
      try { reapLog(reapLine(why, { pc, via, ms: Date.now() - offerAt, ctrl: channelOpened })); } catch {}
      closePc();
    };
    if (gate) peerAuthTimer = setTimeout(() => { if (!authed) reap('auth-hold'); }, PEER_AUTH_MS);
    if (gate && via === 'fwd') { clearTimeout(peerAuthTimer); peerAuthTimer = setTimeout(() => { if (!authed) reap('auth-hold'); }, FWD_PEER_AUTH_MS); }
    const armOpenDeadline = () => {
      if (!gate || authed || channelOpened || openTimer || closed) return;
      openTimer = setTimeout(() => { if (!authed && !channelOpened) reap('no-ctrl-open'); }, PENDING_OPEN_MS);
    };
    const candidates = [];
    let answer = null, done = false;
    const settle = () => {
      if (done) return; done = true;
      if (closed) { clearTimeout(guard); reject(new Error('peer closed before its answer')); return; }
      if (answer) resolve({ sdp: answer, candidates, identity: signAnswer(answer, opts.nonce) });
      else { closePc(); reject(new Error('no answer generated')); }
    };
    const guard = setTimeout(settle, 3000);

    pc.onLocalDescription((sdp, type) => { if (type === 'answer') answer = sdp; });
    pc.onLocalCandidate((candidate, mid) => candidates.push({ candidate, mid }));
    pc.onGatheringStateChange((s) => { if (s === 'complete') { clearTimeout(guard); settle(); } });
    pc.onStateChange((s) => { life.onState(s); if (s === 'connected') { armOpenDeadline(); if (lk) linkBook.sample(lk); } });
    let kind = null;
    const peerFp = offerFingerprint(offerSdp);
    const onFwdAuthed = (who) => {
      const handedOut = !!(who && who.share === true);
      const fwdRole = handedOut ? undefined : roleFor(who && who.sub, opts);
      if (!handedOut && fwdRole === ROLE_READ_ONLY) { console.warn('[termtether/rtc] forward refused: its caller has view-only access'); return null; }
      if (!slot.becomeFwd(String(who.label || ''))) {
        if (!closed) console.warn(`[termtether/rtc] authenticated forward refused: all ${peerBudget.caps().fwd} forwarded-port peer slots are held by authenticated forwards, or its label is not the one the relay named`);
        return null;
      }
      clearTimeout(peerAuthTimer);
      for (const t of heldTerm.splice(0)) { try { t.close(); } catch {} }
      trackLive(String(who.sub || ''), who.iat, fwdRole);
      return life.hold();
    };
    pc.onDataChannel((dc) => {
      const label = (typeof dc.getLabel === 'function' ? dc.getLabel() : (dc.label || 'term'));
      const verdict = channelVerdict({ label, kind, fwdEnabled: !!opts.authorizeFwd, via });
      if (verdict === 'refuse') { if (kind === null && via !== 'fwd' && label !== 'fwd') kind = 'ui'; try { dc.close(); } catch {} return; }
      kind = verdict;
      if (verdict === 'fwd' || label === 'ctrl') { channelOpened = true; clearTimeout(openTimer); }
      if (verdict === 'fwd') {
        let gone = () => {};
        bridgeForward(dc, {
          authorize: (cred) => opts.authorizeFwd({ ...cred, peerFp, via: { via, label: opts.label || '' } }),
          onAuthed: (who) => { const g = onFwdAuthed(who); if (!g) return false; gone = g; return true; },
          onClosed: () => gone(), closePc,
          ...(opts.fwdReport ? { report: opts.fwdReport } : {}),
          ...(opts.fwdJars ? { jars: opts.fwdJars, jarKey: (who) => (who.label && who.owner && peerFp ? `${who.label}|${who.owner}|${peerFp}` : '') } : {}),
          ...(opts.fwdShimSri ? { shimSri: opts.fwdShimSri } : {}),
        });
        return;
      }
      if (label === 'ctrl' && ctrlDc) { try { dc.close(); } catch {} return; }
      if (label === 'ctrl') bridgeControl(ctrlDc = dc, opts.session, gate ? { ...gate, onAuthed } : null, () => authedSub, onLease, boxAlerts, () => authedIat, voice, boxEvents, () => pcTransport(pc), () => authedRole, boxMetrics);
      // SAFETY: terminal channels are capped per peer. Before ctrl auth a peer is anonymous, and each held
      else if (authed) { if (life.liveTerms() >= TERM_LIVE_MAX) { try { dc.close(); } catch {} } else bridgeTerm(dc); }
      else if (heldTerm.length >= HELD_TERM_MAX) { try { dc.close(); } catch {} }
      else heldTerm.push(dc);
    });
    try {
      pc.setRemoteDescription(offerSdp, 'offer');
      for (const c of offerCandidates) { try { pc.addRemoteCandidate(c.candidate, c.mid || '0'); } catch {} }
    } catch (e) { clearTimeout(guard); closePc(); reject(e); }
  });
}

function termArgsFromDc(dc, fallback = {}) {
  let label = '';
  try { label = String((typeof dc.getLabel === 'function' ? dc.getLabel() : (dc.label || '')) || ''); } catch {}
  const cid = (/[?&]cid=([A-Za-z0-9._-]{1,64})/.exec(label) || [])[1] || '';
  const ws = (/[?&]ws=([A-Za-z0-9._-]{1,60})/.exec(label) || [])[1] || '';
  const inst = (/[?&]inst=([A-Za-z0-9._-]{1,64})/.exec(label) || [])[1] || '';
  const prev = (/[?&]prev=([A-Za-z0-9._-]{1,64})/.exec(label) || [])[1] || '';
  const fbCid = String(fallback.cid || '');
  const fbWs = String(fallback.ws || '');
  return {
    cid: cid || (/^[A-Za-z0-9._-]{1,64}$/.test(fbCid) ? fbCid : ''),
    ws: ws || (/^[A-Za-z0-9._-]{1,60}$/.test(fbWs) ? fbWs : ''),
    inst, prev,
  };
}
export function ttydWsUrl(args = {}, TTYD_WS = 'ws://localhost/ws') {
  const parts = [];
  const ws = (args.readOnly && !READ_ONLY_ANY_WORKSPACE) ? '' : args.ws;
  if (ws && /^[A-Za-z0-9._-]{1,60}$/.test(ws)) parts.push('arg=' + ws);
  if (args.cid && /^[A-Za-z0-9._-]{1,64}$/.test(args.cid)) parts.push('arg=cid:' + args.cid);
  const tag = ownerTag(args.sub);
  if (tag) parts.push('arg=sub:' + tag);
  if (TMUX_SOCKET.socket) parts.push('arg=sock:' + TMUX_SOCKET.socket);
  return withRoleArg(parts.length ? `${TTYD_WS}?${parts.join('&')}` : TTYD_WS, args.readOnly === true, args.owner === true);
}

const tabRecs = createTabRecords(TMUX_SOCKET.termDir);

function bridgeToTtyd(pc, dc, onGone = () => {}, args = {}) {
  const pending = [];
  let wsOpen = false;
  let ws = null;
  let term = null;
  let bp = null;
  let unBp = () => {};
  const forgetBp = () => { try { unBp(); } catch {} unBp = () => {}; };
  const closeBridge = () => { forgetBp(); try { if (bp) bp.close(); } catch {} try { if (ws) ws.close(); } catch {} try { dc.close(); } catch {} };
  const slot = terms.claim(args.cid, closeBridge, { inst: args.inst, prev: args.prev, live: () => dc.isOpen(), peer: args.peer || null, sub: args.sub || '' });
  if (slot.displaced) { try { slot.displaced(); } catch {} }
  if (slot.stalePeer) {
    console.log('[termtether/rtc] terminal re-attached on a new peer: closing the previous peer and its queued output');
    try { slot.stalePeer.close(); } catch {}
  }

  const upstream = ttydUpstream();
  const dial = wsDial(upstream);
  ws = new WebSocket(withGrantArg(ttydWsUrl(args, dial.base), issueGrant(SHARED_TERM_DIR)), ['tty'], { perMessageDeflate: false, ...dial.options, allowSynchronousEvents: true });
  ws.binaryType = 'arraybuffer';

  ws.on('open', () => { wsOpen = true; term = usage.attach(); for (const m of pending.splice(0)) sendToTtyd(m); });
  bp = wireTermBackpressure(dc, ws);
  unBp = trackTermBp(pc && pc.__ttLk, bp);
  const tz = createTermCompressor({ state: () => bp.state, onSwitch: createSwitchLog() });
  const out = createOutputCoalescer({ sendBinary: (b) => { b = tz.encode(b); dc.sendMessageBinary(b); bp.sent(b.byteLength); }, sendText: (s) => { dc.sendMessage(s); bp.sent(Buffer.byteLength(s)); }, isOpen: () => dc.isOpen() });
  ws.on('message', (data, isBinary) => out.push(data, isBinary));
  ws.on('close', () => { slot.release(); if (term) term.detach(); forgetBp(); bp.close(); out.flush(); tz.close(); try { dc.close(); } catch {} });
  ws.on('error', () => {
    const why = upstreamDownReason(upstream);
    if (why && Date.now() - ttydDownLoggedAt > 60_000) { ttydDownLoggedAt = Date.now(); console.error(`[termtether/rtc] ${why}`); }
    forgetBp();
    bp.close();
    out.flush();
    tz.close();
    try { dc.close(); } catch {}
  });

  const sendToTtyd = (m) => { try { ws.send(m); } catch {} };
  const roForward = args.readOnly ? createReadOnlyInputFilter() : null;
  dc.onMessage((msg) => {
    const m = typeof msg === 'string' ? msg : Buffer.from(msg);
    if (m === Z_OPTIN) { tz.enable(); return; }
    const ack = readTermAck(m);
    if (ack !== null) { bp.ack(ack); return; }
    if (roForward && !roForward(m)) return;
    if (term && isTtydInput(m)) term.input();
    if (wsOpen) sendToTtyd(m); else pending.push(m);
  });
  const leave = () => {
    const end = () => { slot.release(); try { if (ws) ws.close(); } catch {} };
    const own = ownerTag(args.sub), tty = wsOpen && !args.readOnly ? clientTty(args.cid, own) : '';
    if (!tty) return end();
    clientFormat(tty, LEFT_FMT, (e, at) => { if (!e && at && slot.release()) tabRecs.leave(args.cid, own, at); end(); });
  };
  dc.onClosed(() => { if (term) term.detach(); forgetBp(); bp.close(); tz.close(); leave(); onGone(); });
}

const CTRL_LOOPBACK = `http://127.0.0.1:${Number(process.env.LISTEN_PORT || 4020)}`;
const CTRL_HOST = process.env.TT_HANDLE
  ? `${process.env.TT_HANDLE}.${process.env.RELAY_BASE_DOMAIN || 'termtether.io'}`
  : '127.0.0.1';
const CTRL_CHUNK = 32 * 1024;
const CTRL_MAX_BODY = 256 * 1024 * 1024;
const CTRL_BUF_HIGH = 8 * 1024 * 1024;

function bridgeControl(dc, session, gate, currentSub = () => '', onLease = null, alerts = null, currentIat = () => 0, voice = null, events = null, transport = () => 'turn', currentRole = () => 'read-only', metrics = null) {
  const role = () => { try { const r = currentRole(); return ['owner', 'co-owner', 'standard', 'read-only'].includes(r) ? r : 'read-only'; } catch { return 'read-only'; } };
  const inflight = new Map();
  const active = new Set();
  const capLog = createCapLog();
  const bufAmt = () => { try { return typeof dc.bufferedAmount === 'function' ? dc.bufferedAmount() : (dc.bufferedAmount || 0); } catch { return 0; } };
  const isOpen = () => { try { return typeof dc.isOpen === 'function' ? dc.isOpen() : true; } catch { return false; } };
  const drain = async (live = isOpen) => { let g = 0; while (live() && bufAmt() > CTRL_BUF_HIGH && g++ < 5000) await new Promise((r) => setTimeout(r, 15)); };
  const send = (o) => { try { dc.sendMessage(JSON.stringify(o)); } catch {} };
  const refusal = (id, status, error) => send({ id, status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ ok: false, error })).toString('base64') });
  let authed = !gate;
  let unsubAlerts = null;
  let unsubEvents = null;
  let metricsSub = null;
  const closeUnauthed = () => { clearTimeout(authTimer); try { dc.close(); } catch {} if (gate && gate.closePc) gate.closePc(); };
  const authTimer = gate ? setTimeout(() => { if (!authed) { try { if (gate.reap) gate.reap('no-ctrl-auth'); } catch {} closeUnauthed(); } }, 10000) : null;

  const prepare = (m) => {
    if (typeof m.path !== 'string' || !m.path.startsWith('/__termtether/')) return null;
    let target; try { target = new URL(CTRL_LOOPBACK + m.path); } catch { return null; }
    if (/(?:^|[/%])(?:\.\.|%2e)/i.test(m.path) || !target.pathname.startsWith('/__termtether/')) return null;
    if (target.pathname === '/__termtether/push' || target.pathname === '/__termtether/winevent'
      || target.pathname === '/__termtether/question-over') return { deny: 403 };
    if (target.pathname.startsWith('/__termtether/collab/') && target.pathname !== '/__termtether/collab/transcript'
      && !/^\/__termtether\/collab\/setup(?:\/begin|\/poll)?$/.test(target.pathname)) return { deny: 403 };
    if (target.pathname === '/__termtether/chat-read') return { deny: 403 };
    const headers = {};
    for (const [k, v] of Object.entries(m.headers || {})) { const lk = k.toLowerCase(); if (typeof v === 'string' && (lk === 'content-type' || lk === 'accept')) headers[k] = v; }
    headers.host = CTRL_HOST;
    let tr = 'turn'; try { tr = transport() === 'direct' ? 'direct' : 'turn'; } catch {}
    let said = '';
    for (const [k, v] of Object.entries(m.headers || {})) { if (k.toLowerCase() === 'x-tt-transport' && typeof v === 'string') said = v.trim().toLowerCase(); }
    if (said === 'turn' || said === 'ws') tr = 'turn';
    headers['x-tt-transport'] = tr;
    headers['accept-encoding'] = 'identity';
    if (session) headers.cookie = 'tt_session=' + session;
    if (process.env.PUSH_TOKEN) headers['x-termtether-token'] = process.env.PUSH_TOKEN;
    const tag = ownerTag(currentSub());
    headers['x-termtether-sub'] = tag || RELAYED_NO_CALLER;
    if (tag) headers['x-termtether-subject'] = encodeURIComponent(currentSub());
    const iat = Number(currentIat());
    if (tag && Number.isFinite(iat) && iat > 0) headers['x-termtether-iat'] = String(Math.floor(iat));
    headers['x-termtether-role'] = role();
    return { target, headers };
  };

  const uploads = () => { let n = 0; for (const rq of active) if (rq.body) n++; return n; };
  const peerQueued = () => { let n = 0; for (const rq of active) if (rq.body) n += rq.body.queued(); return n; };
  const finish = (rq) => {
    if (rq.done) return; rq.done = true;
    clearTimeout(rq.idle); active.delete(rq);
    if (inflight.get(rq.id) === rq) inflight.delete(rq.id);
  };
  const refuse = (rq, status, error, reason, detail) => {
    capLog(reason, detail);
    if (!rq.replied) { rq.replied = true; refusal(rq.id, status, error); }
    if (rq.body) rq.body.fail(new Error(reason));
    try { rq.ac.abort(); } catch {}
    finish(rq);
  };
  const drop = (rq, why) => { if (rq.body) rq.body.fail(new Error(why)); try { rq.ac.abort(); } catch {} finish(rq); };
  const armIdle = (rq) => {
    clearTimeout(rq.idle);
    rq.idle = setTimeout(() => refuse(rq, 408, rq.body.queued() ? 'the box could not keep up with this upload; try again' : 'the upload stalled for a minute', 'upload idle', `no chunk for ${CTRL_UPLOAD_IDLE_MS / 1000}s`), CTRL_UPLOAD_IDLE_MS);
    if (rq.idle && rq.idle.unref) rq.idle.unref();
  };

  const CTRL_ROOM = CTRL_PEER_BUF_MAX * 3 / 4 / CTRL_MAX_UPLOADS;
  const giveRoom = (rq) => {
    if (!rq.paced || inflight.get(rq.id) !== rq) return;
    const room = rq.size - rq.body.queued() + CTRL_ROOM;
    if (room - rq.room < CTRL_ROOM / 4) return;
    rq.room = room; send({ id: rq.id, room });
    armIdle(rq);
  };

  const doRequest = async (rq, p, method, body) => {
    let pumping = false;
    try {
      if (body && !p.headers['content-type']) p.headers['content-type'] = 'application/octet-stream';
      const init = { method, headers: p.headers, body, redirect: 'manual', signal: rq.ac.signal };
      if (body && typeof body.getReader === 'function') init.duplex = 'half';
      const r = await fetch(p.target, init);
      if (rq.replied) { try { await r.body?.cancel(); } catch {} return; }
      rq.replied = true; pumping = true;
      if (rq.body && inflight.get(rq.id) === rq) { inflight.delete(rq.id); clearTimeout(rq.idle); rq.body.end(); }
      const live = () => isOpen() && !rq.done;
      await pumpResponse(r, { id: rq.id, send: (o) => { if (!rq.done) send(o); }, drain: () => drain(live), isOpen: live, bufAmt, chunk: CTRL_CHUNK, high: CTRL_BUF_HIGH });
    } catch (e) {
      if (e && e.reason === 'stalled') capLog('response stalled', `the channel stayed above ${CTRL_BUF_HIGH >> 20} MB buffered for the whole drain window; response dropped`);
      if (isOpen() && !rq.done && (!rq.replied || pumping)) {
        if (!rq.ac.signal.aborted && !(e && e.reason === 'stalled')) capLog(pumping ? 'response failed part-way' : 'loopback fetch failed', loopbackFailure(p.target.pathname, e));
        send({ id: rq.id, status: 502, headers: {}, body: '' });
      }
      rq.replied = true;
    } finally {
      if (rq.body) rq.body.fail(new Error('done'));
      finish(rq);
    }
  };
  const admit = (m) => {
    const id = m.id;
    if (active.size >= CTRL_MAX_REQUESTS) { capLog('too many requests', `${CTRL_MAX_REQUESTS} in flight on this peer`); refusal(id, 429, 'too many requests at once'); return null; }
    const p = prepare(m);
    if (!p) { send({ id, status: 400, headers: {}, body: '' }); return null; }
    if (p.deny) { send({ id, status: p.deny, headers: {}, body: '' }); return null; }
    const rq = { id, ac: new AbortController(), body: null, size: 0, maxBody: CTRL_MAX_BODY, paced: false, room: 0, idle: null, replied: false, done: false };
    active.add(rq);
    return { rq, p, method: String(m.method || 'GET').toUpperCase() };
  };

  dc.onMessage((raw) => {
    if (!authed) {
      let a; try { a = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString()); } catch { closeUnauthed(); return; }
      if (!a || a.type !== 'auth' || typeof a.token !== 'string') { closeUnauthed(); return; }
      const who = gate.authorize(a.token);
      if (!who || !who.sub) { send(authRefusedFrame(who)); closeUnauthed(); return; }
      if (gate.promote && !gate.promote()) { closeUnauthed(); return; }
      authed = true; clearTimeout(authTimer); send({ type: 'auth', ok: true });
      try { gate.onAuthed(who); } catch (e) {}
      return;
    }
    let m; try { m = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString()); } catch { return; }
    const lease = parseLeaseFrame(m);
    if (lease === 'app' && role() === 'read-only') { send({ type: 'lease', ok: false, app: true }); return; }
    if (lease === 'ui' && role() !== 'owner') { send({ type: 'lease', ok: false, ui: true }); return; }
    if (lease) { if (onLease) { const ack = onLease(lease); if (ack) send(ack); } return; }
    if (alerts && alerts.isSub(m)) { if (!unsubAlerts) unsubAlerts = alerts.subscribe((f) => { if (isOpen()) send(f); }, currentSub); return; }
    if (events && events.isSub(m)) { if (!unsubEvents) unsubEvents = events.subscribe((f) => { if (isOpen()) send(f); }, currentSub); return; }
    if (metrics && metrics.isSub(m)) {
      if (role() !== 'owner') { send({ type: 'metrics', state: 'refused' }); return; }
      const want = metrics.isSub(m);
      if (metricsSub) metricsSub.setDetail(want.detail);
      else metricsSub = metrics.subscribe((f) => { if (isOpen()) send(f); }, currentSub, want);
      return;
    }
    if (metrics && metrics.isUnsub(m)) { if (metricsSub) { metricsSub.close(); metricsSub = null; } return; }
    if (voice && m && m.type === 'voice') {
      if (role() === 'read-only') { send({ type: 'voice', op: 'error', why: 'read-only' }); return; }
      voice.handle(m, (f) => { if (isOpen()) send(f); });
      return;
    }
    if (m && m.type === 'ping' && Object.keys(m).length === 1) { send({ type: 'pong' }); return; }
    if (m && m.type === 'caps' && Object.keys(m).length === 1) { send({ type: 'caps', caps: ['tack', 'tz'] }); return; }
    if (!m || !m.id) return;
    if (m.cancel === true) { for (const rq of [...active]) if (rq.id === m.id) { rq.replied = true; drop(rq, 'cancelled'); } return; }
    if (m.c != null) {
      const rq = inflight.get(m.id); if (!rq) return;
      const chunk = Buffer.from(String(m.c), 'base64'); rq.size += chunk.length;
      if (rq.size > rq.maxBody) { refuse(rq, 413, `over ${CTRL_MAX_BODY >> 20} MB in one request`, 'request body over cap', `${CTRL_MAX_BODY >> 20} MB per request`); return; }
      rq.body.push(chunk); armIdle(rq); giveRoom(rq);
      if (peerQueued() > CTRL_PEER_BUF_MAX) refuse(rq, 413, 'the box could not keep up with this upload; try again', 'peer upload buffer full', `over ${CTRL_PEER_BUF_MAX >> 20} MB queued and not drained`);
      else if (ctrlBoxQueue.total() > CTRL_BOX_BUF_MAX) refuse(rq, 413, 'the box could not keep up with this upload; try again', 'box upload buffer full', `over ${CTRL_BOX_BUF_MAX >> 20} MB queued box-wide and not drained`);
      return;
    }
    if (m.fin) {
      const rq = inflight.get(m.id); if (!rq) return;
      inflight.delete(m.id); clearTimeout(rq.idle); rq.body.end();
      return;
    }
    if (m.chunked) {
      if (inflight.has(m.id)) { capLog('duplicate request id'); send({ id: m.id, status: 409, headers: {}, body: '' }); return; }
      if (uploads() >= CTRL_MAX_UPLOADS) { capLog('too many uploads', `${CTRL_MAX_UPLOADS} chunked requests already open on this peer`); refusal(m.id, 429, 'too many uploads at once'); return; }
      const a = admit(m); if (!a) return;
      if (a.method === 'GET' || a.method === 'HEAD') { doRequest(a.rq, a.p, a.method, undefined); return; }
      if (a.method === 'POST' && a.p.target.pathname === '/__termtether/upload' && a.p.headers['x-tt-transport'] === 'direct' && role() !== 'read-only') a.rq.maxBody = Infinity;
      a.rq.paced = m.room === true;
      a.rq.body = createUploadBody(() => giveRoom(a.rq));
      inflight.set(m.id, a.rq); armIdle(a.rq); giveRoom(a.rq);
      doRequest(a.rq, a.p, a.method, a.rq.body.stream);
      return;
    }
    const a = admit(m); if (!a) return;
    const bodyBuf = (m.body != null) ? Buffer.from(String(m.body), 'base64') : null;
    doRequest(a.rq, a.p, a.method, (a.method !== 'GET' && a.method !== 'HEAD' && bodyBuf && bodyBuf.length) ? bodyBuf : undefined);
  });
  ctrlBoxQueue.add(peerQueued);
  dc.onClosed(() => {
    ctrlBoxQueue.remove(peerQueued);
    if (unsubAlerts) { unsubAlerts(); unsubAlerts = null; }
    if (unsubEvents) { unsubEvents(); unsubEvents = null; }
    if (metricsSub) { metricsSub.close(); metricsSub = null; }
    for (const rq of [...active]) drop(rq, 'channel closed');
    inflight.clear();
  });
  return { inflight, active, uploads, peerQueued };
}
