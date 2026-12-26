
import { join } from 'node:path';
import { maskIdentityLinks } from './identity-link-mask.mjs';
import { homedir } from 'node:os';
import { chatShareAway, chatSwitchOn } from './chat-switch.mjs';

export const SESSION_LEASE_MS = 15 * 60_000;
export const PAGE_REFRESH_MS = 5 * 60_000;
export const DELIVERED_MAX = 4096;
export const THREAD_MAX = 200;

let _engine = null;
let _ctx = null;
let _starting = null;
let _gen = 0;
export const chatEngine = () => _engine;

async function loadBox() {
  const WS = (await import('ws').catch(() => null))?.WebSocket;
  const ndcMod = await import('node-datachannel').catch(() => null);
  const ndc = ndcMod && (ndcMod.default || ndcMod);
  if (!WS || !ndc) return null;
  const { randomBytes } = await import('node:crypto');
  const { connectLink } = await import('./collab-link.mjs');
  const { openMuxSocket } = await import('./chat-engine-mux.mjs');
  const { createChatEngine } = await import('./chat-engine.mjs');
  const { createChatTrust } = await import('./chat-engine-trust.mjs');
  const { chatLogInputs } = await import('./chat-log-inputs.mjs');
  const { dmConv } = await import('./chat-msg.mjs');
  const { boxIdentity, signCollabV2 } = await import('./identity.mjs');
  const { chainProof } = await import('./chain-proof.mjs');
  const { collabGistId, githubIdForBox } = await import('./github-identity.mjs');
  const { readChain, readPeer, writePeer, socialDir, socialStateDir } = await import('./social-store.mjs');
  const { createPeopleStore, peoplePath } = await import('./collab-people.mjs');
  const { peersPath } = await import('./collab-peers.mjs');
  const { suspendedIdsForBox } = await import('./collab.mjs');
  const { chatProductOf, chatStateDir, readChat } = await import('./chat-store.mjs');
  return {
    WS, ndc, randomBytes, connectLink, openMuxSocket, createChatEngine, createChatTrust, chatLogInputs, dmConv, boxIdentity, signCollabV2,
    chainProof, collabGistId, githubIdForBox, readChain, readPeer, writePeer, socialDir, socialStateDir,
    createPeopleStore, peoplePath, peersPath, suspendedIdsForBox, chatProductOf, chatStateDir, readChat,
  };
}

export async function startChatEngine(opts = {}) {
  const { SIGNAL_HOST, TT_HANDLE, TT_CRED, CONFIG_DIR, load = loadBox, log = console.log } = opts;
  const configDir = CONFIG_DIR || process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');
  const switchOn = Object.hasOwn(opts, 'switchOn') ? opts.switchOn : chatSwitchOn({ configDir });
  if (switchOn !== true) return null;
  if (_engine) return _engine;
  if (_starting) return _starting;
  if (!SIGNAL_HOST || !TT_HANDLE || !TT_CRED) return null;
  const p = build({ ...opts, configDir, load, log, gen: _gen }).finally(() => { if (_starting === p) _starting = null; });
  _starting = p;
  return p;
}

async function build({ SIGNAL_HOST, TT_HANDLE, TT_CRED, RELAY_BASE, configDir, load, log, shareAway, notify, gen, now = Date.now, setTimer = setInterval, clearTimer = clearInterval }) {
  const m = await load();
  if (gen !== _gen) return null;
  if (!m) { log('[termtether/chat] ws or node-datachannel unavailable: chat off'); return null; }
  const peerDir = m.socialStateDir(process.env, homedir());
  const keyOf = () => {
    const id = m.boxIdentity();
    return id ? { fp: id.fp, privJwk: id.priv.export({ format: 'jwk' }) } : null;
  };
  const ownId = () => m.githubIdForBox({ configDir });
  const ownChain = () => { try { return m.readChain(m.socialDir(configDir)); } catch { return []; } };
  const peopleStore = m.createPeopleStore({ file: m.peoplePath(m.peersPath(configDir)), onChange: null });
  const suspendedIds = m.suspendedIdsForBox(configDir);
  const store = { stateDir: m.chatStateDir(process.env, homedir(), m.chatProductOf(configDir)), configDir };
  const engine = m.createChatEngine({
    switchOn: true,
    dial: (o) => (o.person == null
      ? m.openMuxSocket({ host: SIGNAL_HOST, cred: TT_CRED, handle: TT_HANDLE, WS: m.WS, ttl: o.ttl })
      : m.connectLink({
        host: SIGNAL_HOST, cred: TT_CRED, handle: TT_HANDLE, WS: m.WS, ndc: m.ndc, randomBytes: m.randomBytes,
        label: 'chat', lane: 'chat', ...o,
      })),
    ownHandle: TT_HANDLE,
    ownId,
    ownGist: () => { const id = m.boxIdentity(); return m.collabGistId({ configDir, boxGist: id && id.gist && id.gist.id }); },
    key: keyOf,
    sign: m.signCollabV2,
    ownChain,
    peopleStore,
    suspendedIds,
    proof: m.chainProof({ base: RELAY_BASE }),
    readChainCache: (id) => m.readPeer(peerDir, id),
    writeChainCache: (id, lines) => { try { m.writePeer(peerDir, id, lines); } catch { /* empty */ } },
    store,
    shareAway: shareAway || (() => chatShareAway({ configDir })),
    log,
  });
  if (!engine) return null;
  const inputs = m.chatLogInputs({ configDir, deps: { ownId, ownChain, peopleStore, suspendedIds } });
  const delivered = new Set();
  engine.events.on('delivered', (d) => {
    if (!d || typeof d.id !== 'string') return;
    delivered.add(d.id);
    while (delivered.size > DELIVERED_MAX) delivered.delete(delivered.values().next().value);
  });
  if (typeof notify === 'function') {
    const tell = (e) => { try { notify(e); } catch (err) { log('[termtether/chat] notify failed: ' + (err && err.message)); } };
    engine.events.on('message', (d) => {
      const id = d && d.message && d.message.id;
      const from = d ? Number(d.from) : NaN;
      if (typeof id === 'string' && Number.isSafeInteger(from) && from > 0) tell({ what: 'message', from, id });
    });
    engine.events.on('presence', () => tell({ what: 'presence' }));
    engine.events.on('delivered', () => tell({ what: 'delivered' }));
  }
  const leases = new Map();
  const sweep = setTimer(() => {
    const t = now();
    for (const [sid, at] of [...leases]) {
      if (t - at < SESSION_LEASE_MS) continue;
      leases.delete(sid);
      try { engine.presence(sid, 'gone'); } catch { /* empty */ }
    }
  }, 60_000);
  if (sweep && typeof sweep.unref === 'function') sweep.unref();
  _ctx = {
    trust: m.createChatTrust({ peopleStore, suspendedIds, ownGithubId: ownId }),
    conv: (id) => { const own = ownId(); return own ? m.dmConv(own, id) : null; },
    convs: (id) => {
      const got = typeof inputs.convsFor === 'function' ? inputs.convsFor(id) : null;
      if (Array.isArray(got) && got.length) return got;
      const own = ownId();
      const one = own ? m.dmConv(own, id) : null;
      return one ? [one] : [];
    },
    ownIds: () => (typeof inputs.ownIds === 'function' ? inputs.ownIds() : { githubId: ownId(), chainId: null }),
    ownId,
    readThread: (conv) => m.readChat(conv, { ...store, chainFor: inputs.chainFor, parties: inputs.parties }),
    delivered, leases, sweep, clearTimer, now,
  };
  _engine = engine;
  return _engine;
}

export function stopChatEngine() {
  _gen += 1;
  _starting = null;
  if (_engine) { try { _engine.shutdown(); } catch { /* empty */ } }
  if (_ctx) { try { _ctx.clearTimer(_ctx.sweep); } catch { /* empty */ } }
  _engine = null;
  _ctx = null;
}

export async function applyChatSwitch({ running = () => true, configDir, start = {}, on = chatSwitchOn } = {}) {
  const want = running() === true && on({ configDir }) === true;
  if (!want) { stopChatEngine(); return { on: false }; }
  const e = await startChatEngine({ ...start, CONFIG_DIR: configDir, switchOn: true });
  return { on: !!e };
}

export function chatPresence(sessionId, input) {
  if (!_engine) return { ok: false, reason: 'off' };
  const r = _engine.presence(sessionId, input);
  if (_ctx && r && r.ok) {
    if (input === 'gone') _ctx.leases.delete(sessionId);
    else _ctx.leases.set(sessionId, _ctx.now());
  }
  return r;
}

function personLogin(rec) {
  return rec && typeof rec.login === 'string' ? rec.login : '';
}

export function chatView() {
  if (!_engine || !_ctx) return { on: false };
  const st = _engine.status();
  const t = _ctx.trust.read();
  const seen = new Map((st.contacts || []).map((c) => [c.id, c.state]));
  const failed = new Map((st.failed || []).map((f) => [f.id, f.step]));
  const contacts = t.contacts.map((id) => {
    const c = { id, login: personLogin(t.people && t.people[String(id)]), state: seen.get(id) || 'offline' };
    if (failed.has(id) && c.state === 'offline') c.why = failed.get(id);
    return c;
  });
  return {
    on: true, presence: st.presence, shared: st.shared, relay: st.relay,
    slots: st.slots || 'none', waiting: Array.isArray(st.waiting) ? st.waiting.length : 0, contacts,
  };
}

function threadOrder(a, b) {
  const x = a.message.hlc || {}; const y = b.message.hlc || {};
  if (x.t !== y.t) return x.t < y.t ? -1 : 1;
  if (x.c !== y.c) return x.c < y.c ? -1 : 1;
  return a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0;
}

export function chatThread(contactId) {
  if (!_engine || !_ctx) return { ok: false, reason: 'off' };
  if (!_ctx.trust.allowed(contactId)) return { ok: false, reason: 'not-a-contact' };
  const convs = _ctx.convs(contactId);
  if (!convs.length) return { ok: false, reason: 'identity' };
  const conv = convs[0];
  let all = [];
  for (const c of convs) {
    const got = _ctx.readThread(c);
    if (!got.ok) return { ok: false, reason: got.rule || 'store' };
    all = all.concat(got.messages);
  }
  if (convs.length > 1) all.sort(threadOrder);
  let own = { githubId: null, chainId: null };
  try { own = _ctx.ownIds() || own; } catch { /* empty */ }
  const messages = all.slice(-THREAD_MAX).map(({ message }) => {
    const mine = message.author === own.githubId || (own.chainId != null && message.author === own.chainId);
    const out = { id: message.id, mine, text: maskIdentityLinks(message.text), sent_at: message.sent_at };
    if (mine) out.state = _ctx.delivered.has(message.id) ? 'delivered' : 'sent';
    return out;
  });
  return convs.length > 1 ? { ok: true, conv, convs, messages } : { ok: true, conv, messages };
}

export async function chatSend(to, text) {
  if (!_engine) return { ok: false, reason: 'off' };
  if (maskIdentityLinks(text) !== text) return { ok: false, reason: 'identity-link' };
  return _engine.send({ to, text });
}
