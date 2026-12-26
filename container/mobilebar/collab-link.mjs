
import { EventEmitter } from 'node:events';
import { dtlsFingerprint } from './identity.mjs';
import { KEEPALIVE_REQUEST, KEEPALIVE_RESPONSE } from './keepalive.mjs';
import { HANDSHAKE_TIMEOUT_MS } from './rendezvous.mjs';
import { CAPS_LABEL, CAPS_FRAME_MAX } from './collab-receipts.mjs';

export const CONNECT_BUDGET_MS = 30_000;
export const GATHER_CAP_MS = 3_000;
export const DISCONNECT_GRACE_MS = 10_000;
export const PEER_MAX_MESSAGE = 64 * 1024;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const MAX_CANDIDATES = 64;
const CHAIN_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const REFUSED_BODY_MAX = 64;
const REFUSED_BODY_MS = 2_000;

export const isRvId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{22}$/.test(s) && Buffer.from(s, 'base64url').length === 16;
export const newRvId = (randomBytes) => Buffer.from(randomBytes(16)).toString('base64url');

export function retryAfterS(v) {
  const n = Number(String(v == null ? '' : v).trim());
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 3600) : null;
}

export function rvUrl(host, { handle, peer, person, chain = null, role, ttl, lane = null }) {
  const q = chain != null ? new URLSearchParams({ handle, chain, role })
    : person != null ? new URLSearchParams({ handle, person: String(person), role }) : new URLSearchParams({ handle, peer, role });
  if (role === 'open' && ttl != null) q.set('ttl', String(Math.floor(ttl)));
  if (lane === 'sync' || lane === 'chat') q.set('lane', lane);
  return `wss://${host}/rv?${q.toString()}`;
}

export function iceFromPaired(ice) {
  const out = [];
  const servers = ice && Array.isArray(ice.iceServers) ? ice.iceServers : [];
  for (const s of servers) {
    if (!s || typeof s !== 'object') continue;
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    for (const u of urls) {
      if (typeof u !== 'string' || u.length > 512 || /\s/.test(u)) continue;
      const [scheme, hostport] = u.split(/:(.+)/);
      if (!hostport || hostport.includes('@')) continue;
      if (scheme === 'stun') out.push(`stun:${hostport}`);
      else if (scheme === 'turn' && typeof s.username === 'string' && typeof s.credential === 'string') {
        out.push(`turn:${encodeURIComponent(s.username)}:${encodeURIComponent(s.credential)}@${hostport}`);
      }
      if (out.length >= 16) return out;
    }
  }
  return out;
}

export function sdpFingerprint(sdp) {
  const lines = String(sdp || '').split(/\r?\n/).filter((l) => /^a=fingerprint:/i.test(l));
  if (!lines.length) return null;
  const fps = new Set(lines.map((l) => dtlsFingerprint(l)));
  if (fps.size !== 1 || fps.has(null)) return null;
  return [...fps][0];
}

function cleanCandidates(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const c of list.slice(0, MAX_CANDIDATES)) {
    if (c && typeof c.candidate === 'string' && c.candidate.length <= 1024) {
      out.push({ candidate: c.candidate, mid: typeof c.mid === 'string' && c.mid.length <= 32 ? c.mid : '0' });
    }
  }
  return out;
}

function peerChainLines(body) {
  const lines = body && Array.isArray(body.lines) ? body.lines : null;
  if (!lines || lines.length > 4096) return [];
  let total = 0;
  for (const line of lines) {
    if (typeof line !== 'string' || line.length < 1 || /[\r\n]/.test(line)) return [];
    total += Buffer.byteLength(line, 'utf8');
    if (total > 1024 * 1024) return [];
  }
  return lines;
}

function shortBody(res, later, cb) {
  let text = '';
  let over = false;
  const end = () => { if (over) return; over = true; cb(text.slice(0, REFUSED_BODY_MAX).trim()); };
  try { res.setEncoding('utf8'); } catch { /* empty */ }
  res.on('data', (c) => { text += String(c); if (text.length >= REFUSED_BODY_MAX) end(); });
  res.on('end', end);
  res.on('error', end);
  res.on('close', end);
  later(REFUSED_BODY_MS, end);
}

function withApi(ev, api) {
  return Object.defineProperties(ev, Object.getOwnPropertyDescriptors(api));
}

export function connectLink({
  host, cred, handle, peer, person = null, chain = null, role, rid = null, nO = null, ttl = null, caps = false, label = 'collab', lane = null,
  WS, ndc, randomBytes, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  const ev = new EventEmitter();
  let ws = null;
  let pc = null;
  let dc = null;
  let done = false;
  let answered = false;
  let opened = false;
  let nJ = null;
  let localSdp = null;
  let remoteDtls = null;
  let peerChain = [];
  let capsIn = null;
  let capsOut = null;
  let capsOpen = false;
  let capsDead = false;
  const capsQueue = [];
  const timers = new Set();
  const later = (ms, fn) => { const t = setTimer(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
  const cancel = (t) => { if (t) { clearTimer(t); timers.delete(t); } };
  let keepalive = null;
  let connectTimer = null;
  let graceTimer = null;

  const teardown = () => {
    for (const t of timers) clearTimer(t);
    timers.clear();
    if (keepalive) { clearInterval(keepalive); keepalive = null; }
    try { if (ws) ws.close(); } catch { /* empty */ }
    try { if (capsIn) capsIn.close(); } catch { /* empty */ }
    try { if (capsOut) capsOut.close(); } catch { /* empty */ }
    try { if (dc) dc.close(); } catch { /* empty */ }
    try { if (pc) pc.close(); } catch { /* empty */ }
  };
  const finish = (name, ...args) => {
    if (done) return;
    done = true;
    teardown();
    ev.emit(name, ...args);
  };
  const down = (reason) => finish('down', reason);
  const sendRv = (obj) => { try { ws.send(JSON.stringify(obj)); return true; } catch { return false; } };

  if (role !== 'open' && role !== 'join') throw new Error('role');
  const byPerson = person != null || chain != null;
  if (chain != null) {
    if (!HANDLE_RE.test(handle) || typeof chain !== 'string' || !CHAIN_ID_RE.test(chain) || person != null || lane != null) throw new Error('chain');
  } else if (person != null) {
    if (!HANDLE_RE.test(handle) || !Number.isSafeInteger(person) || person <= 0) throw new Error('person');
  } else if (!HANDLE_RE.test(handle) || !HANDLE_RE.test(peer) || handle === peer) throw new Error('handle');
  let named = null;
  if (role === 'open' && (!isRvId(rid) || !isRvId(nO))) throw new Error('rid');
  if (typeof label !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(label) || label === CAPS_LABEL) throw new Error('label');
  if (role === 'join' && rid != null && !isRvId(rid)) throw new Error('rid');

  const makePeer = (ice) => {
    pc = new ndc.PeerConnection(`${label}-${role}`, { iceServers: iceFromPaired(ice), maxMessageSize: PEER_MAX_MESSAGE });
    pc.onStateChange((s) => {
      if (s === 'connected') { cancel(graceTimer); graceTimer = null; return; }
      if (s === 'failed' || s === 'closed') { down(`ice-${s}`); return; }
      if (s === 'disconnected' && !graceTimer) graceTimer = later(DISCONNECT_GRACE_MS, () => down('ice-disconnected'));
    });
    pc.onDataChannel((incoming) => {
      let got = '';
      try { got = String(incoming.getLabel()); } catch { /* empty */ }
      if (caps && got === CAPS_LABEL && dc && !capsIn && !done) { wireCapsIn(incoming); return; }
      if (role !== 'open' || dc || got !== label) { try { incoming.close(); } catch { /* empty */ } return; }
      wire(incoming);
    });
  };

  const wireCapsIn = (channel) => {
    capsIn = channel;
    channel.onMessage((m) => {
      if (done || typeof m !== 'string' || m.length > CAPS_FRAME_MAX) return;
      ev.emit('caps', m);
    });
    channel.onClosed(() => { /* empty */ });
    if (typeof channel.onError === 'function') channel.onError(() => { /* empty */ });
  };

  const flushCaps = () => {
    while (capsOpen && capsQueue.length && !done) {
      try { capsOut.sendMessage(capsQueue.shift()); } catch { return; }
    }
  };

  const wire = (channel) => {
    dc = channel;
    dc.onOpen(() => {
      if (done || opened) return;
      const localDtls = sdpFingerprint(localSdp);
      if (!localDtls || !remoteDtls) { down('no-fingerprint'); return; }
      opened = true;
      cancel(connectTimer);
      ev.emit('open', { rid, nO, nJ, localDtls, remoteDtls, peerChain });
    });
    dc.onMessage((m) => {
      if (done) return;
      ev.emit('message', typeof m === 'string' ? m : { binary: true });
    });
    dc.onClosed(() => down('channel-closed'));
    if (typeof dc.onError === 'function') dc.onError(() => down('channel-error'));
  };

  const gather = (want) => new Promise((resolve) => {
    const candidates = [];
    let settled = false;
    const settle = () => { if (!settled) { settled = true; resolve(candidates); } };
    later(GATHER_CAP_MS, settle);
    pc.onLocalDescription((sdp, type) => { if (type === want) localSdp = sdp; });
    pc.onLocalCandidate((candidate, mid) => { if (candidates.length < MAX_CANDIDATES) candidates.push({ candidate, mid }); });
    pc.onGatheringStateChange((s) => { if (s === 'complete') settle(); });
  });

  const onPaired = async (m) => {
    if (pc) { down('rv-protocol'); return; }
    if (role === 'join') {
      if (!isRvId(m.rid) || !isRvId(m.n_o)) { down('rv-protocol'); return; }
      if (rid != null && m.rid !== rid) { down('rid-mismatch'); return; }
      rid = m.rid;
      nO = m.n_o;
      nJ = newRvId(randomBytes);
    }
    if (byPerson) {
      if (typeof m.peer !== 'string' || !HANDLE_RE.test(m.peer) || m.peer === handle) { down('rv-protocol'); return; }
      named = m.peer;
    }
    peerChain = peerChainLines(m.peer_chain);
    ev.emit('paired', { rid, nO, ...(named ? { peer: named } : {}) });
    connectTimer = later(CONNECT_BUDGET_MS, () => down('connect-timeout'));
    try {
      makePeer(m.ice);
      if (role === 'join') {
        const g = gather('offer');
        wire(pc.createDataChannel(label, {}));
        const candidates = await g;
        if (done) return;
        if (!localSdp || !sdpFingerprint(localSdp)) { down('no-offer'); return; }
        if (!sendRv({ type: 'offer', sdp: localSdp, candidates, n_j: nJ })) down('rv-closed');
      }
    } catch { down('peer-error'); }
  };

  const onOffer = async (m) => {
    if (role !== 'open' || !pc || answered || typeof m.sdp !== 'string' || !isRvId(m.n_j)) { down('rv-protocol'); return; }
    remoteDtls = sdpFingerprint(m.sdp);
    if (!remoteDtls) { down('bad-fingerprint'); return; }
    nJ = m.n_j;
    try {
      const g = gather('answer');
      pc.setRemoteDescription(m.sdp, 'offer');
      for (const c of cleanCandidates(m.candidates)) { try { pc.addRemoteCandidate(c.candidate, c.mid); } catch { /* empty */ } }
      const candidates = await g;
      if (done) return;
      if (!localSdp || !sdpFingerprint(localSdp)) { down('no-answer'); return; }
      answered = true;
      if (!sendRv({ type: 'answer', sdp: localSdp, candidates })) down('rv-closed');
    } catch { down('peer-error'); }
  };

  const onAnswer = (m) => {
    if (role !== 'join' || !pc || answered || typeof m.sdp !== 'string') { down('rv-protocol'); return; }
    remoteDtls = sdpFingerprint(m.sdp);
    if (!remoteDtls) { down('bad-fingerprint'); return; }
    answered = true;
    try {
      pc.setRemoteDescription(m.sdp, 'answer');
      for (const c of cleanCandidates(m.candidates)) { try { pc.addRemoteCandidate(c.candidate, c.mid); } catch { /* empty */ } }
    } catch { down('peer-error'); }
  };

  const onRv = (raw) => {
    const text = String(raw);
    if (text === KEEPALIVE_RESPONSE) return;
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'paired') onPaired(m);
    else if (m.type === 'offer') onOffer(m);
    else if (m.type === 'answer') onAnswer(m);
    else if (m.type === 'expired' && role === 'open' && !pc) finish('expired');
    else if (m.type === 'reject' && role === 'join') finish('rejected');
  };

  try {
    ws = new WS(rvUrl(host, { handle, peer, person, chain, role, ttl, lane }), { headers: { 'x-tt-cred': cred }, handshakeTimeout: HANDSHAKE_TIMEOUT_MS });
  } catch {
    queueMicrotask(() => down('dial-failed'));
    return withApi(ev, { send: () => false, close: () => down('closed'), get open() { return false; } });
  }
  ws.on('unexpected-response', (req, res) => {
    const status = res && res.statusCode;
    const afterS = retryAfterS(res && res.headers && res.headers['retry-after']);
    const refused = (body) => {
      try { req.destroy(); } catch { /* empty */ }
      finish('refused', Number(status) || 0, afterS, body);
    };
    if (status === 404) { try { req.destroy(); } catch { /* empty */ } finish('nochannel'); return; }
    if (chain == null || (status !== 400 && status !== 403) || !res || typeof res.on !== 'function') { refused(''); return; }
    shortBody(res, later, refused);
  });
  ws.on('open', () => {
    if (done) { try { ws.close(); } catch { /* empty */ } return; }
    keepalive = setInterval(() => { try { ws.send(KEEPALIVE_REQUEST); } catch { /* empty */ } }, 30_000);
    if (typeof keepalive.unref === 'function') keepalive.unref();
    if (role === 'open') {
      sendRv({ type: 'meta', rid, n_o: nO });
      ev.emit('waiting');
    }
  });
  ws.on('message', (data, isBinary) => { if (!done && !isBinary) onRv(data); });
  ws.on('close', () => {
    if (keepalive) { clearInterval(keepalive); keepalive = null; }
    if (!answered && !done) down('rv-closed');
  });
  ws.on('error', () => { if (!answered && !done) down('rv-error'); });

  return withApi(ev, {
    send(text) {
      if (done || !opened || !dc) return false;
      try { return dc.sendMessage(text) !== false; } catch { return false; }
    },
    capsSend(text) {
      if (!caps || done || !opened || !pc || capsDead || typeof text !== 'string' || text.length > CAPS_FRAME_MAX) return false;
      if (!capsOut) {
        try { capsOut = pc.createDataChannel(CAPS_LABEL, {}); } catch { capsDead = true; return false; }
        const dead = () => {
          const first = !capsDead;
          capsOpen = false; capsDead = true; capsQueue.length = 0;
          if (first && !done) ev.emit('capsclosed');
        };
        capsOut.onOpen(() => { capsOpen = true; flushCaps(); });
        capsOut.onClosed(dead);
        if (typeof capsOut.onError === 'function') capsOut.onError(dead);
      }
      capsQueue.push(text);
      while (capsQueue.length > 4) capsQueue.splice(1, 1);
      flushCaps();
      return true;
    },
    close() { down('closed'); },
    buffered() {
      if (done || !dc) return 0;
      try { return typeof dc.bufferedAmount === 'function' ? dc.bufferedAmount() : (dc.bufferedAmount || 0); } catch { return 0; }
    },
    get open() { return opened && !done; },
  });
}
