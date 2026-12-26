
import { verifyChain } from './chain-core.mjs';
import { buildHelloV2, checkHelloV2, decideChain } from './collab-hello.mjs';
import { chainFrames, createInboundMeter, takeChainPart } from './collab-wire.mjs';
import { CHAT_MSG_V2, dmConv, dmConvChains } from './chat-msg.mjs';
import { verifyChatMessage } from './chat-verify.mjs';
import { bodyFrame, chatCapsFrame, parseChatCaps, parseChatFrame, verifyBodyFrame } from './chat-engine-wire.mjs';
import { writePersonPin } from './chat-engine-trust.mjs';

export const HANDSHAKE_MS = 15_000;
export const IDLE_MS = 20_000;
export const EARLY_MAX = 4;
export const OUT_QUEUE_MAX = 16;
export const CAPS_WAIT_MS = 3_000;

export function createChatSession(deps) {
  const {
    link, role, expect, ownHandle, ownId, ownGist = () => null, key, sign, ownChain, trust, peopleStore,
    proof, readChainCache = () => [], writeChainCache = () => {}, now = Date.now,
    setTimer = setTimeout, clearTimer = clearTimeout, idleMs = IDLE_MS, handshakeMs = HANDSHAKE_MS,
    presence = () => 'active', on = {},
  } = deps;
  const conv = dmConv(ownId, expect);
  const s = {
    role, expect, conv, state: role === 'open' ? 'waiting' : 'dialing', reason: null,
    peerHandle: null, peer: null, opened: now(), lastFrame: now(),
    peerReads: null, ownChainId: null, convV2: null,
  };
  const capsWait = [];
  const timers = new Map();
  const meter = createInboundMeter({ now });
  const early = [];
  const out = [];
  let att = null;
  let decided = false;
  let confirmed = false;

  const call = (name, ...args) => { try { if (typeof on[name] === 'function') on[name](...args); } catch { /* empty */ } };
  const arm = (name, ms, fn) => { disarm(name); timers.set(name, setTimer(() => { timers.delete(name); fn(); }, ms)); };
  function disarm(name) { const t = timers.get(name); if (t) { clearTimer(t); timers.delete(name); } }

  function close(reason, { bye = true } = {}) {
    if (s.state === 'closed') return;
    if (bye && s.state === 'ready') {
      const f = bodyFrame('bye', { v: 1, conv }, key.privJwk);
      if (f) { try { link.send(f); } catch { /* empty */ } }
    }
    s.state = 'closed';
    s.reason = reason;
    for (const t of timers.values()) clearTimer(t);
    timers.clear();
    out.length = 0;
    early.length = 0;
    settleCaps(s.peerReads || [1]);
    try { link.close(); } catch { /* empty */ }
    call('closed', api, reason);
  }

  function settleCaps(reads) {
    if (s.peerReads == null) s.peerReads = reads;
    disarm('caps');
    for (const fn of capsWait.splice(0)) { try { fn(); } catch { /* empty */ } }
  }

  function versionNow() {
    if (!s.convV2 || !s.peer) return 1;
    return Array.isArray(s.peerReads) && s.peerReads.includes(CHAT_MSG_V2) ? CHAT_MSG_V2 : 1;
  }

  function touch() {
    s.lastFrame = now();
    if (s.state === 'ready') arm('idle', idleMs, () => close('idle'));
  }

  function currentChain() {
    let lines = [];
    try { lines = ownChain(); } catch { lines = []; }
    if (!Array.isArray(lines) || !lines.length) return null;
    const v = verifyChain(lines);
    return v.ok ? { ...v, lines } : null;
  }

  function sendRaw(text) {
    try { return link.send(text) !== false; } catch { return false; }
  }

  function sendHello() {
    const mine = currentChain();
    if (!mine) return false;
    const hello = buildHelloV2({
      rid: att.rid, role, handle: ownHandle, peerHandle: s.peerHandle,
      dtlsSelf: att.localDtls, dtlsPeer: att.remoteDtls, nO: att.nO, nJ: att.nJ,
      gist: (() => { try { return ownGist() || null; } catch { return null; } })(),
      chain: mine.chain, seq: mine.seq, head: mine.head, sign,
    });
    if (!hello || !mine.active.includes(hello.fp)) return false;
    const parts = chainFrames(mine.lines);
    if (!parts || !sendRaw(JSON.stringify(hello))) return false;
    for (const p of parts) if (!sendRaw(JSON.stringify(p))) return false;
    att.sentHello = true;
    return true;
  }

  async function decide() {
    if (decided || !att.helloFrame || !att.chainLines) return;
    const hello = att.helloFrame;
    const t = trust.read();
    if (!t.ok) { close('people-store'); return; }
    const mine = currentChain();
    let cache = [];
    try { cache = readChainCache(hello.chain) || []; } catch { cache = []; }
    let result;
    try {
      result = await decideChain({
        hello,
        copies: { peer: att.chainLines, rv: att.rvChain, cache },
        own: mine ? { chain: mine.chain, seq: mine.seq, head: mine.head, lines: mine.lines } : null,
        people: t.people, blocked: t.blocked, blockedChains: t.blockedChains, proof,
      });
    } catch { result = { ok: false, reason: 'decide' }; }
    if (s.state === 'closed' || decided) return;
    if (!result || result.ok !== true) { close(result && result.outcome === 'held' ? `held:${result.reason}` : (result && result.reason) || 'refused'); return; }
    if (result.via !== 'person') { close('own-box'); return; }
    if (result.githubId !== expect || !t.contacts.includes(result.githubId)) { close('person-mismatch'); return; }
    if (result.pin) {
      const w = writePersonPin(peopleStore, result.githubId, result);
      if (!w.ok) { close(w.reason); return; }
    }
    try { writeChainCache(result.chain, result.lines); } catch { /* empty */ }
    s.peer = { githubId: result.githubId, keyFp: result.keyFp, pub: hello.pub, chain: result.chain, chainLines: result.lines, handle: s.peerHandle };
    s.ownChainId = mine ? mine.chain : null;
    s.convV2 = mine ? dmConvChains(mine.chain, result.chain) : null;
    decided = true;
    const f = bodyFrame('presence', { v: 1, conv, state: presence(), at: now() }, key.privJwk);
    if (!f || !sendRaw(f)) { close('send'); return; }
    const held = early.splice(0);
    for (const raw of held) { await onSigned(raw); if (s.state === 'closed') return; }
  }

  function revokedSince() {
    let lines;
    try { lines = readChainCache(s.peer.chain); } catch { return false; }
    if (!Array.isArray(lines) || lines.length <= s.peer.chainLines.length) return false;
    const v = verifyChain(lines);
    return v.ok && v.chain === s.peer.chain && !v.active.includes(s.peer.keyFp);
  }

  function checkSigned(p) {
    if (meter.admit(p.bytes || 0)) return 'rate';
    if (!trust.allowed(s.peer.githubId)) return 'untrusted';
    if (revokedSince()) return 'revoked';
    if (p.t === 'msg') {
      const v2 = p.body.v === CHAT_MSG_V2;
      if (p.body.conv !== (v2 ? s.convV2 : conv) || p.body.conv == null) return 'conv';
      if (p.body.author !== (v2 ? s.peer.chain : s.peer.githubId) || p.body.box !== s.peer.keyFp) return 'author';
      const v = verifyChatMessage(p.line, { chainLines: s.peer.chainLines, pair: pairFor(v2 ? CHAT_MSG_V2 : 1), now: now() });
      if (!v.ok) return `msg:${v.rule}`;
      return null;
    }
    if (p.body.conv !== conv) return 'conv';
    return verifyBodyFrame(p, s.peer.pub) ? null : 'sig';
  }

  function pairFor(v) {
    if (!s.peer) return null;
    return v === CHAT_MSG_V2 ? [s.ownChainId, s.peer.chain] : [ownId, s.peer.githubId];
  }

  async function onSigned(p) {
    const why = checkSigned(p);
    if (why) { close(why, { bye: false }); return; }
    touch();
    if (!confirmed) {
      confirmed = true;
      disarm('handshake');
      s.state = 'ready';
      touch();
      call('ready', api);
      for (const text of out.splice(0)) if (!sendRaw(text)) { close('send'); return; }
    }
    if (p.t === 'bye') { close('peer-bye', { bye: false }); return; }
    call('frame', api, p);
  }

  async function onMessage(raw) {
    if (s.state !== 'handshake' && s.state !== 'ready') return;
    const p = parseChatFrame(raw);
    if (!p.ok) { close(`frame:${p.reason}`, { bye: false }); return; }
    p.bytes = Buffer.byteLength(raw, 'utf8');
    if (p.kind === 'hello') {
      if (att.helloFrame) { close('frame:second-hello', { bye: false }); return; }
      const r = checkHelloV2(p.frame, {
        rid: att.rid, role, ownHandle, peerHandle: s.peerHandle, nO: att.nO, nJ: att.nJ,
        remoteDtls: att.remoteDtls, localDtls: att.localDtls,
      });
      if (!r.ok) { close(`${r.name}:${r.reason}`, { bye: false }); return; }
      att.helloFrame = p.frame;
      if (role === 'open' && !att.sentHello && !sendHello()) { close('no-hello', { bye: false }); return; }
      await decide();
      return;
    }
    if (p.kind === 'chain') {
      if (decided || att.chainLines) { close('frame:chain-after-handshake', { bye: false }); return; }
      const got = takeChainPart(att.chainAcc, p.frame);
      if (!got.ok) { close(got.reason, { bye: false }); return; }
      att.chainAcc = got.acc;
      if (!got.done) return;
      att.chainLines = got.lines;
      await decide();
      return;
    }
    if (!decided) {
      if (!att.helloFrame || early.length >= EARLY_MAX) { close('frame:before-hello', { bye: false }); return; }
      early.push(p);
      return;
    }
    await onSigned(p);
  }

  link.on('waiting', () => call('waiting', api));
  link.on('paired', (info) => {
    if (info && typeof info.peer === 'string') s.peerHandle = info.peer;
    call('paired', api);
  });
  link.on('open', (info) => {
    if (s.state === 'closed') return;
    if (!s.peerHandle) { close('rv-protocol', { bye: false }); return; }
    att = {
      rid: info.rid, nO: info.nO, nJ: info.nJ, localDtls: info.localDtls, remoteDtls: info.remoteDtls,
      rvChain: Array.isArray(info.peerChain) ? info.peerChain : [],
      helloFrame: null, chainAcc: null, chainLines: null, sentHello: false,
    };
    s.state = 'handshake';
    arm('handshake', handshakeMs, () => close('handshake-timeout', { bye: false }));
    let told = false;
    try { told = typeof link.capsSend === 'function' && link.capsSend(chatCapsFrame()) === true; } catch { told = false; }
    if (!told) settleCaps([1]);
    if (role === 'join' && !sendHello()) close('no-hello', { bye: false });
  });
  link.on('message', (raw) => { onMessage(raw).catch(() => close('error', { bye: false })); });
  link.on('caps', (raw) => { const reads = parseChatCaps(raw); if (reads && s.peerReads == null) settleCaps(reads.length ? reads : [1]); });
  link.on('capsclosed', () => settleCaps([1]));
  link.on('nochannel', () => close('offline', { bye: false }));
  link.on('refused', (status, retryAfter) => { s.retryAfter = retryAfter || null; close(`refused:${status}`, { bye: false }); });
  link.on('expired', () => close('expired', { bye: false }));
  link.on('rejected', () => close('rejected', { bye: false }));
  link.on('down', (reason) => close(`down:${reason}`, { bye: false }));

  const api = {
    get state() { return s.state; },
    get reason() { return s.reason; },
    get role() { return role; },
    get expect() { return expect; },
    get conv() { return conv; },
    get peer() { return s.peer; },
    get retryAfter() { return s.retryAfter || null; },
    get lastFrame() { return s.lastFrame; },
    send(text) {
      if (s.state === 'closed' || typeof text !== 'string') return false;
      if (s.state !== 'ready') {
        if (out.length >= OUT_QUEUE_MAX) return false;
        out.push(text);
        return true;
      }
      if (!sendRaw(text)) { close('send', { bye: false }); return false; }
      touch();
      return true;
    },
    msgVersion() {
      if (s.state === 'closed' || !s.peer || s.peerReads != null) return Promise.resolve(versionNow());
      return new Promise((resolve) => {
        capsWait.push(() => resolve(versionNow()));
        if (!timers.has('caps')) arm('caps', CAPS_WAIT_MS, () => settleCaps([1]));
      });
    },
    convFor(v) { return v === CHAT_MSG_V2 ? s.convV2 : conv; },
    pairFor,
    get ownChainId() { return s.ownChainId; },
    frame(t, body) { return bodyFrame(t, { v: 1, conv, ...body }, key.privJwk); },
    close: (reason = 'closed') => close(reason),
  };
  return api;
}
