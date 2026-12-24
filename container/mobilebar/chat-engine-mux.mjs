
import { EventEmitter } from 'node:events';
import { KEEPALIVE_REQUEST, KEEPALIVE_RESPONSE } from './keepalive.mjs';
import { HANDSHAKE_TIMEOUT_MS } from './rendezvous.mjs';
import { isRvId, retryAfterS } from './collab-link.mjs';

export const MUX_PERSONS_MAX = 128;
export const MUX_FRAMES_PER_MIN = 20;
const MINUTE_MS = 60_000;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const OUT_TYPES = new Set(['answer', 'candidate', 'reject']);
const IN_TYPES = new Set(['paired', 'offer', 'candidate']);

export function muxUrl(host, { handle, ttl }) {
  const q = new URLSearchParams({ handle, role: 'open' });
  if (ttl != null) q.set('ttl', String(Math.floor(ttl)));
  q.set('lane', 'chat');
  return `wss://${host}/rv?${q.toString()}`;
}

export function openMuxSocket({ host, cred, handle, ttl = null, WS }) {
  const ev = new EventEmitter();
  let ws = null;
  let up = false;
  let done = false;
  let keepalive = null;
  const finish = (name, ...args) => {
    if (done) return;
    done = true;
    up = false;
    if (keepalive) { clearInterval(keepalive); keepalive = null; }
    try { if (ws) ws.close(); } catch { /* empty */ }
    ev.emit(name, ...args);
  };
  if (!HANDLE_RE.test(handle)) throw new Error('handle');
  try {
    ws = new WS(muxUrl(host, { handle, ttl }), { headers: { 'x-tt-cred': cred }, handshakeTimeout: HANDSHAKE_TIMEOUT_MS });
  } catch {
    queueMicrotask(() => finish('down', 'dial-failed'));
    return Object.assign(ev, { send: () => false, close: () => finish('down', 'closed'), get open() { return false; } });
  }
  ws.on('unexpected-response', (req, res) => {
    const status = res && res.statusCode;
    try { req.destroy(); } catch { /* empty */ }
    finish('refused', Number(status) || 0, retryAfterS(res && res.headers && res.headers['retry-after']));
  });
  ws.on('open', () => {
    if (done) { try { ws.close(); } catch { /* empty */ } return; }
    up = true;
    keepalive = setInterval(() => { try { ws.send(KEEPALIVE_REQUEST); } catch { /* empty */ } }, 30_000);
    if (typeof keepalive.unref === 'function') keepalive.unref();
    ev.emit('waiting');
  });
  ws.on('message', (data, isBinary) => {
    if (done || isBinary) return;
    const text = String(data);
    if (text !== KEEPALIVE_RESPONSE) ev.emit('message', text);
  });
  ws.on('close', (code, reason) => finish('down', reason && String(reason) ? `rv-closed:${String(reason).slice(0, 32)}` : 'rv-closed'));
  ws.on('error', () => finish('down', 'rv-error'));
  return Object.defineProperties(ev, Object.getOwnPropertyDescriptors({
    send(text) {
      if (!up || done) return false;
      try { ws.send(text); return true; } catch { return false; }
    },
    close() { finish('down', 'closed'); },
    get open() { return up && !done; },
  }));
}

const personOf = (v) => {
  const n = typeof v === 'string' && /^[1-9][0-9]{0,15}$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const ids = (v) => (Array.isArray(v) ? v.map(personOf).filter((x) => x != null) : []);

export function createMux({ socket, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, on = {} }) {
  const chans = new Map();
  const current = new Map();
  const inflight = new Map();
  const adds = new Map();
  const drops = new Set();
  const sentAt = [];
  let flushTimer = null;
  let flushQueued = false;
  let acked = false;
  let sentSlots = false;
  let gone = false;

  const key = (person, rid) => `${person}|${rid}`;
  const call = (name, ...args) => { try { if (typeof on[name] === 'function') on[name](...args); } catch { /* empty */ } };

  function end(reason, retryAfter = null, { notify = true } = {}) {
    if (gone) return;
    gone = true;
    if (flushTimer) { clearTimer(flushTimer); flushTimer = null; }
    adds.clear();
    drops.clear();
    if (notify) call('gone', reason, retryAfter);
    const all = [...chans.values()];
    chans.clear();
    current.clear();
    for (const ch of all) ch.lost();
    try { socket.close(); } catch { /* empty */ }
  }

  function scheduleFlush() {
    if (flushQueued || flushTimer || gone) return;
    flushQueued = true;
    queueMicrotask(() => { flushQueued = false; flush(); });
  }

  function flush() {
    if (gone || !socket.open || (!adds.size && !drops.size)) return;
    const t = now();
    while (sentAt.length && t - sentAt[0] >= MINUTE_MS) sentAt.shift();
    if (sentAt.length >= MUX_FRAMES_PER_MIN) {
      if (!flushTimer) flushTimer = setTimer(() => { flushTimer = null; flush(); }, Math.max(1, MINUTE_MS - (t - sentAt[0])));
      return;
    }
    const add = [...adds.values()].slice(0, MUX_PERSONS_MAX);
    const drop = [...drops].slice(0, MUX_PERSONS_MAX);
    for (const a of add) adds.delete(a.person);
    for (const p of drop) drops.delete(p);
    const frame = { type: 'slots' };
    if (add.length) frame.add = add;
    if (drop.length) frame.drop = drop;
    if (!socket.send(JSON.stringify(frame))) { end('down:send'); return; }
    sentAt.push(t);
    sentSlots = true;
    for (const a of add) {
      const q = inflight.get(a.person) || [];
      q.push(a.rid);
      inflight.set(a.person, q);
    }
    if (adds.size || drops.size) scheduleFlush();
  }

  function forget(ch) {
    if (chans.get(key(ch.person, ch.rid)) === ch) chans.delete(key(ch.person, ch.rid));
    if (current.get(ch.person) === ch) current.delete(ch.person);
  }

  function onAck(m) {
    acked = true;
    const retry = Number.isSafeInteger(m.retry_after) && m.retry_after > 0 ? Math.min(m.retry_after, 3600) : null;
    const kinds = [['waiting', m.waiting], ['busy', m.busy], ['over', m.over], ['refused', m.refused], ['rate', m.rate]];
    for (const [kind, list] of kinds) {
      for (const person of ids(list)) {
        const q = inflight.get(person);
        const rid = q ? q.shift() : null;
        if (q && !q.length) inflight.delete(person);
        const ch = rid ? chans.get(key(person, rid)) : null;
        if (!ch || ch.paired) continue;
        if (kind === 'waiting') ch.registered = true;
        else forget(ch);
        call('ack', person, kind, kind === 'rate' ? retry : null);
      }
    }
  }

  function onMessage(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;
    if (m.type === 'slots') { onAck(m); return; }
    if (m.type === 'expired') { end('expired'); return; }
    if (m.type === 'error' && m.person == null) {
      if (sentSlots && !acked) end('unsupported');
      return;
    }
    const person = personOf(m.person);
    const ch = person == null || !isRvId(m.rid) ? null : chans.get(key(person, m.rid));
    if (!ch) return;
    if (m.type === 'closed') { forget(ch); ch.lost(); return; }
    if (!IN_TYPES.has(m.type)) return;
    if (m.type === 'paired') {
      if (ch.paired) return;
      ch.paired = true;
      ch.registered = false;
      if (current.get(person) === ch) current.delete(person);
    } else if (!ch.paired) return;
    ch.deliver(text);
  }

  socket.on('waiting', () => {
    for (const ch of chans.values()) ch.up();
    flush();
  });
  socket.on('message', onMessage);
  socket.on('refused', (status, retryAfter) => end(`refused:${status}`, retryAfter || null));
  socket.on('down', (reason) => end(`down:${reason}`));

  function release(ch) {
    if (chans.get(key(ch.person, ch.rid)) !== ch) return;
    const newest = current.get(ch.person) === ch;
    forget(ch);
    if (gone || ch.paired || !newest) return;
    if (adds.get(ch.person)?.rid === ch.rid) { adds.delete(ch.person); return; }
    if (ch.registered || (inflight.get(ch.person) || []).includes(ch.rid)) { drops.add(ch.person); scheduleFlush(); }
  }

  function channel(person, rid, nO) {
    if (personOf(person) !== person || !isRvId(rid) || !isRvId(nO)) throw new Error('channel');
    return class MuxChannel extends EventEmitter {
      constructor() {
        super();
        if (gone) throw new Error('mux gone');
        const prev = current.get(person);
        if (prev) { forget(prev); prev.lost(); }
        this.person = person;
        this.rid = rid;
        this.paired = false;
        this.registered = false;
        this.closed = false;
        this.opened = false;
        chans.set(key(person, rid), this);
        current.set(person, this);
        drops.delete(person);
        adds.set(person, { person, rid, n_o: nO });
        scheduleFlush();
        if (socket.open) queueMicrotask(() => this.up());
      }

      up() { if (!this.closed && !this.opened) { this.opened = true; this.emit('open'); } }

      deliver(text) { if (!this.closed) this.emit('message', text, false); }

      lost() {
        if (this.closed) return;
        this.closed = true;
        this.emit('close', 1000, '');
      }

      send(text) {
        if (this.closed || gone || !socket.open) throw new Error('closed');
        if (text === KEEPALIVE_REQUEST) return;
        let m;
        try { m = JSON.parse(text); } catch { throw new Error('frame'); }
        if (m && m.type === 'meta') return;
        if (!m || !OUT_TYPES.has(m.type) || !this.paired) throw new Error('frame');
        if (!socket.send(JSON.stringify({ ...m, person, rid }))) throw new Error('closed');
      }

      close() {
        this.closed = true;
        release(this);
      }
    };
  }

  return {
    channel,
    get acked() { return acked; },
    get gone() { return gone; },
    close() { end('closed', null, { notify: false }); },
  };
}
