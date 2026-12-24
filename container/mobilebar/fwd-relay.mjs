import http from 'node:http';
import net from 'node:net';
import WebSocket from 'ws';
import { LOCAL_HOST } from './fwd-target.mjs';
import { htmlInjector, shimTag } from './fwd-shim.mjs';
import { tlsConnector, probeTls, mayBeHttpsPort, saysHttpsPort } from './fwd-tls.mjs';
import { parseEncoding, decodeBody, decodeErrorText, unknownEncodingText } from './fwd-decode.mjs';

export const AUTH_MS = 5000;
export const CHUNK = 32 * 1024;
export const UP_WINDOW = 1024 * 1024;
export const MAX_UPLOADS = 4;
export const MAX_BODY = 2 * 1024 * 1024 * 1024;
export const MAX_DECODED = 512 * 1024 * 1024;
export const MAX_REQ_HEADERS = 100;
export const MAX_INFLIGHT = 64;
export const HEAD_TIMEOUT_MS = 60000;
export const IDLE_MS = 5 * 60 * 1000;
const BUF_HIGH = 8 * 1024 * 1024;
export const MAX_WS = 16;
export const MAX_WS_MSG = 16 * 1024 * 1024;
export const MAX_WS_BYTES = 2 * MAX_WS_MSG;
const unrefTimer = (f, ms) => { const t = setTimeout(f, ms); if (t && typeof t.unref === 'function') t.unref(); return t; };

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const REQ_DROP = new Set([...HOP, 'host', 'cookie', 'referer', 'content-length', 'accept-encoding', 'x-termtether-token', 'x-termtether-sub', 'x-termtether-subject', 'x-termtether-iat', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded']);
const RES_DROP = new Set([...HOP, 'set-cookie', 'set-cookie2', 'content-encoding', 'content-length', 'x-frame-options']);

export function relayPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.length > 8192) return null;
  if (!/^[\x21-\x7e]+$/.test(p)) return null;
  return p;
}
const HEADER_VALUE_RE = /^[\t\x20-\x7e\x80-\xff]*$/;

const authority = (port, host) => (!host || host === LOCAL_HOST ? `localhost:${port}` : `${host}:${port}`);

export function upstreamHeaders(h, port, host = LOCAL_HOST, scheme = 'http') {
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(h || {})) {
    const lk = String(k).toLowerCase();
    if (REQ_DROP.has(lk) || typeof v !== 'string' || !HEADER_VALUE_RE.test(v) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(lk)) continue;
    // SAFETY: the page's header map is capped; the rest are dropped, never forwarded.
    if (++n > MAX_REQ_HEADERS) break;
    out[lk] = v;
  }
  out.host = authority(port, host);
  if (out.origin) out.origin = `${scheme === 'https' ? 'https' : 'http'}://${authority(port, host)}`;
  out['accept-encoding'] = 'identity';
  return out;
}

export function frameCsp(v) {
  const kept = String(v || '').split(';').map((d) => d.trim()).filter((d) => d && !/^frame-ancestors(\s|$)/i.test(d));
  kept.push("frame-ancestors 'self'");
  return kept.join('; ');
}

const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function ownRedirect(v, port, host = LOCAL_HOST) {
  if (!host || host === LOCAL_HOST) {
    const m = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?(\/[^\s]*)?$/i.exec(v);
    return (m && (!m[1] || Number(m[1]) === port)) ? (m[2] || '/') : null;
  }
  const m = new RegExp(`^(https?)://${escRe(host)}(?::(\\d+))?(/[^\\s]*)?$`, 'i').exec(v);
  if (!m) return null;
  const p = m[2] ? Number(m[2]) : (m[1].toLowerCase() === 'https' ? 443 : 80);
  return p === port ? (m[3] || '/') : null;
}

const HTTPS_PORT = 'that port speaks HTTPS — use “Switch to HTTPS” on this forward in HTTP Forwarding';

export function upstreamError(e, { headSent = false, scheme = 'http' } = {}) {
  if (headSent) return 'upstream reset';
  const code = String((e && e.code) || '');
  if (code.startsWith('ERR_FWD_CERT_')) return e.message;
  if (code === 'ECONNREFUSED') return 'nothing is listening on that port';
  if (e && e.message === 'timeout') return 'the app stopped responding';
  if (scheme === 'https' && (code.startsWith('ERR_SSL') || code === 'ECONNRESET' || /socket disconnected before secure TLS/.test(String(e && e.message)))) return 'that port did not complete an HTTPS handshake — does it speak plain HTTP?';
  return 'upstream failed';
}

export function downstreamHeaders(raw, port, host = LOCAL_HOST) {
  const out = {};
  for (const [k, v0] of Object.entries(raw || {})) {
    const lk = String(k).toLowerCase();
    if (RES_DROP.has(lk)) continue;
    const v = Array.isArray(v0) ? v0.join(', ') : String(v0);
    if (lk === 'location') {
      const own = ownRedirect(v, port, host);
      out.location = own != null ? own : v;
      continue;
    }
    if (lk === 'content-security-policy') { out[lk] = frameCsp(v); continue; }
    out[lk] = v;
  }
  if (!out['content-security-policy']) out['content-security-policy'] = "frame-ancestors 'self'";
  return out;
}

export function cookieAllowed(method, ctx) {
  if (method === 'GET' || method === 'HEAD') return true;
  if (!ctx || typeof ctx !== 'object') return false;
  return ctx.nav === false || (ctx.nav === true && ctx.sameRef === true);
}

export const errCode = (e) => String((e && e.code) || (e && e.name) || 'error').slice(0, 64);

const isHtml = (ct) => /^\s*text\/html\s*(;|$)/i.test(String(ct || ''));

export function bridgeForward(dc, { authorize, onAuthed = () => {}, onClosed = () => {}, closePc = () => {}, request = http.request, host = '127.0.0.1', maxDecoded = MAX_DECODED, log = console, idleMs = IDLE_MS, upWindow = UP_WINDOW, maxUploads = MAX_UPLOADS, headTimeoutMs = HEAD_TIMEOUT_MS, setTimer = unrefTimer, clearTimer = clearTimeout, report = () => {}, tlsCa, probe = probeTls, jars = null, jarKey = null, shimSri = '', maxWs = MAX_WS, maxWsMsg = MAX_WS_MSG, maxWsBytes = MAX_WS_BYTES } = {}) {
  let port = 0, target = { addr: host, host: LOCAL_HOST, scheme: 'http', pin: '' }, authed = false, authing = false, idle = null, gone = false, unflushed = 0;
  let label = '', current = null, httpsSeen = null, jarId = '', jarWho = null, shimOn = true;
  const jarNow = () => (jars && jarId ? jars.jar(jarId, jarWho) : null);
  const wsOpen = new Set();
  const tell = (info) => { try { report({ label, ...info }); } catch {} };
  const httpsCheck = () => httpsSeen || (httpsSeen = Promise.resolve().then(() => probe(target, { ca: tlsCa })).then((r) => { if (r && r.tls) tell({ suggest: 'https' }); return !!(r && r.tls); }, () => false));
  const inflight = new Map();
  const uploading = new Set();
  const queued = [];
  const isOpen = () => { try { return typeof dc.isOpen === 'function' ? dc.isOpen() : true; } catch { return false; } };
  const bufAmt = () => { try { return typeof dc.bufferedAmount === 'function' ? dc.bufferedAmount() : (dc.bufferedAmount || 0); } catch { return 0; } };
  const send = (o) => { try { if (isOpen()) dc.sendMessage(JSON.stringify(o)); } catch { /* empty */ } };
  const fail = () => { clearTimer(authTimer); clearTimer(idle); try { dc.close(); } catch {} closePc(); };
  const authTimer = setTimer(() => { if (!authed && !authing) fail(); }, AUTH_MS);

  const armIdle = () => { clearTimer(idle); idle = null; if (!authed || gone || inflight.size) return; idle = setTimer(() => { if (inflight.size) return; send({ type: 'bye', why: 'idle' }); setTimer(fail, 200); }, idleMs); };
  const busy = () => { clearTimer(idle); idle = null; };
  const release = (id) => {
    const f = inflight.get(id); if (!f) return null;
    inflight.delete(id);
    wsOpen.delete(id);
    if (f.up) { unflushed -= f.up.unflushed; f.up.unflushed = 0; }
    if (uploading.delete(id)) startQueued();
    const qi = queued.findIndex((q) => q[0] === id); if (qi >= 0) queued.splice(qi, 1);
    return f;
  };
  const finish = (id) => { release(id); armIdle(); };
  const abort = (id) => {
    const f = release(id);
    if (f) { try { f.req && f.req.destroy(); } catch {} try { f.ws && f.ws.terminate(); } catch {} try { f.decoder && f.decoder.destroy(); } catch {} }
    armIdle();
  };
  const refuse = (id, error) => { send({ id, error }); abort(id); };

  const bodyDone = (id, f) => { try { f.req.end(); } catch {} if (uploading.delete(id)) startQueued(); };
  const grant = (id, f, n) => {
    const g = Math.min(n, f.up.len - f.up.granted);
    if (g <= 0) return;
    f.up.granted += g; f.up.credit += g;
    send({ id, credit: g });
  };
  function startQueued() {
    while (queued.length && uploading.size < maxUploads) { const [id, m] = queued.shift(); if (inflight.has(id)) startUpload(id, m); }
  }
  function startUpload(id, m) {
    const f = inflight.get(id);
    uploading.add(id);
    if (!dispatch(id, m, null, m.len)) return;
    grant(id, f, upWindow);
  }

  const liveTarget = () => {
    if (!current) return true;
    let live = null; try { live = current(); } catch { live = null; }
    if (!live) return false;
    target = { ...target, scheme: live.scheme === 'https' ? 'https' : 'http', pin: live.pin || '' };
    return true;
  };
  const secureHop = (tgt) => tgt.scheme === 'https' || !tgt.host || tgt.host === LOCAL_HOST;

  const dispatch = (id, m, body, len) => {
    const f = inflight.get(id); if (!f) return false;
    const path = relayPath(m.path);
    const method = String(m.method || 'GET').toUpperCase();
    if (!path || !/^[A-Z]{1,16}$/.test(method)) { refuse(id, 'bad request'); return false; }
    if (!liveTarget()) { refuse(id, 'this port is no longer forwarded'); return false; }
    const tgt = target;
    const headers = upstreamHeaders(m.headers, port, tgt.host, tgt.scheme);
    const size = len != null ? len : (body ? body.length : 0);
    if (size) headers['content-length'] = String(size);
    const jar = jarNow();
    if (jar && cookieAllowed(method, m.ctx)) { const c = jar.header(path, secureHop(tgt)); if (c) headers.cookie = c; }
    const nav = !!(m.ctx && typeof m.ctx === 'object' && m.ctx.nav === true);
    let headSent = false, req;
    try {
      const tlsOpt = tgt.scheme === 'https'
        ? { createConnection: tlsConnector({ host: tgt.host, addr: tgt.addr, port, pin: tgt.pin }, { ca: tlsCa, timeoutMs: headTimeoutMs, onVerdict: (v) => tell({ tls: v }) }) }
        : {};
      req = request({ host: tgt.addr, port, method, path, headers, timeout: headTimeoutMs, ...tlsOpt }, (res) => {
        if (jar) { try { jar.store(res.headers['set-cookie'] || [], path); } catch {} }
        if (!inflight.has(id)) { res.destroy(); return; }
        const enc = parseEncoding(res.headers['content-encoding']);
        if (enc.unknown) {
          log.warn('[termtether/fwd] response refused: undecodable content-encoding');
          res.destroy(); refuse(id, unknownEncodingText(enc.unknown)); return;
        }
        headSent = true;
        if (!uploading.has(id)) req.setTimeout(0);
        send({ id, status: res.statusCode || 502, headers: downstreamHeaders(res.headers, port, tgt.host) });
        if (tgt.scheme !== 'https' && res.statusCode === 400) res.once('data', (b) => { if (saysHttpsPort(400, b.subarray(0, 2048).toString('latin1'))) httpsCheck(); });
        const inject = (nav && shimSri && shimOn && method !== 'HEAD' && isHtml(res.headers['content-type'])) ? htmlInjector(shimTag(shimSri)) : null;
        const out = (buf) => { for (let off = 0; off < buf.length; off += CHUNK) send({ id, c: buf.subarray(off, off + CHUNK).toString('base64') }); };
        const body = enc.codings.length ? decodeBody(res, enc.codings, { maxOut: maxDecoded }) : res;
        if (body !== res) f.decoder = body;
        body.on('data', (buf) => {
          if (!inflight.has(id)) return;
          if (!liveTarget()) { send({ id, error: 'this port is no longer forwarded' }); abort(id); return; }
          out(inject ? inject.push(buf) : buf);
          if (bufAmt() > BUF_HIGH) { body.pause(); const t = setInterval(() => { if (!isOpen() || bufAmt() <= BUF_HIGH / 2) { clearInterval(t); body.resume(); } }, 15); }
        });
        body.on('end', () => { if (inflight.has(id)) { if (inject) out(inject.end()); send({ id, fin: true }); } finish(id); });
        if (body === res) res.on('error', () => { if (inflight.has(id)) send({ id, error: 'upstream reset' }); finish(id); });
        else {
          body.on('error', (e) => {
            if (inflight.has(id)) send({ id, error: /^ERR_FWD_DECODE/.test(String(e && e.code)) ? decodeErrorText(e) : 'upstream reset' });
            abort(id);
          });
        }
      });
    } catch (e) {
      log.warn('[termtether/fwd] request refused by node:', errCode(e));
      refuse(id, 'bad request'); return false;
    }
    f.req = req;
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (e) => {
      if (!inflight.has(id)) return;
      const msg = upstreamError(e, { headSent, scheme: tgt.scheme });
      if (!headSent && tgt.scheme !== 'https' && mayBeHttpsPort(e)) {
        const f0 = inflight.get(id);
        httpsCheck().then((isTls) => { if (inflight.get(id) !== f0) return; send({ id, error: isTls ? HTTPS_PORT : msg }); abort(id); });
        return;
      }
      send({ id, error: msg });
      abort(id);
    });
    if (len == null) { try { if (body && body.length) req.end(body); else req.end(); } catch { refuse(id, 'bad request'); return false; } }
    else if (len === 0) bodyDone(id, f);
    else { try { req.flushHeaders(); } catch { /* empty */ } }
    return true;
  };

  const upChunk = (id, f, c) => {
    const buf = Buffer.from(String(c), 'base64');
    if (!f.req || buf.length > f.up.credit || f.up.recv + buf.length > f.up.len) { refuse(id, 'upload flow control violated'); return; }
    f.up.credit -= buf.length; f.up.recv += buf.length;
    f.up.unflushed += buf.length; unflushed += buf.length;
    try {
      f.req.write(buf, () => {
        if (inflight.get(id) !== f) return;
        f.up.unflushed -= buf.length; unflushed -= buf.length;
        grant(id, f, buf.length);
      });
    } catch { refuse(id, 'upstream failed'); return; }
    if (f.up.recv === f.up.len) bodyDone(id, f);
  };

  const wsOut = (id, f, data, isBinary) => {
    const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    let off = 0;
    do { const end = Math.min(off + CHUNK, buf.length); send({ id, ws: 'msg', c: buf.subarray(off, end).toString('base64'), bin: !!isBinary, more: end < buf.length }); off = end; } while (off < buf.length);
    if (bufAmt() > BUF_HIGH && !f.paused) {
      f.paused = true; try { f.ws.pause(); } catch {}
      const t = setInterval(() => { if (inflight.get(id) !== f || !isOpen() || bufAmt() <= BUF_HIGH / 2) { clearInterval(t); f.paused = false; try { f.ws.resume(); } catch {} } }, 15);
    }
  };
  const wsHeld = () => {
    let n = 0;
    for (const id of wsOpen) {
      const f = inflight.get(id); if (!f) continue;
      n += (f.rx ? f.rx.size : 0) + f.inHeld;
      try { n += (f.ws && f.ws.bufferedAmount) || 0; } catch {}
    }
    return n;
  };
  const overBudget = () => wsHeld() > maxWsBytes;
  const SUBPROTO = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;
  const pageCode = (c) => (Number.isInteger(c) && (c === 1000 || c === 1001 || (c >= 3000 && c <= 4999)) ? c : undefined);
  const wsGone = (id, f) => {
    if (liveTarget()) return false;
    if (inflight.get(id) === f) { send({ id, ws: 'close', code: 1001, reason: 'this port is no longer forwarded' }); abort(id); }
    return true;
  };
  const wsStart = (id, m) => {
    const path = relayPath(m.path);
    if (!path) { send({ id, error: 'bad request' }); return; }
    const protocols = Array.isArray(m.protocols) ? m.protocols : [];
    if (protocols.length > 16 || !protocols.every((p) => typeof p === 'string' && SUBPROTO.test(p)) || new Set(protocols).size !== protocols.length) { send({ id, error: 'bad request' }); return; }
    if (wsOpen.size >= maxWs) { send({ id, error: 'too many websockets' }); return; }
    if (!liveTarget()) { send({ id, error: 'this port is no longer forwarded' }); return; }
    const tgt = target;
    const headers = upstreamHeaders(m.headers, port, tgt.host, tgt.scheme);
    delete headers.host;
    for (const k of Object.keys(headers)) if (k.startsWith('sec-websocket-')) delete headers[k];
    headers.origin = `${tgt.scheme === 'https' ? 'https' : 'http'}://${authority(port, tgt.host)}`;
    const jar = jarNow();
    if (jar) { const c = jar.header(path, secureHop(tgt)); if (c) headers.cookie = c; }
    const url = `${tgt.scheme === 'https' ? 'wss' : 'ws'}://${authority(port, tgt.host)}${path}`;
    const f = { req: null, up: null, ws: null, rx: null, opened: false, paused: false, inHeld: 0, kill: null };
    const counted = (sock) => {
      sock.on('data', (b) => {
        f.inHeld += b.length;
        if (f.kill && overBudget()) f.kill();
      });
      return sock;
    };
    const tls = tgt.scheme === 'https' ? tlsConnector({ host: tgt.host, addr: tgt.addr, port, pin: tgt.pin }, { ca: tlsCa, timeoutMs: headTimeoutMs, onVerdict: (v) => tell({ tls: v }) }) : null;
    const createConnection = tls
      ? (o, cb) => tls(o, (err, sock) => cb(err, sock && counted(sock)))
      : () => counted(net.connect(port, tgt.addr));
    inflight.set(id, f); wsOpen.add(id); busy();
    let ws;
    try {
      ws = new WebSocket(url, protocols, { headers, createConnection, perMessageDeflate: false, maxPayload: maxWsMsg, handshakeTimeout: headTimeoutMs, followRedirects: false });
    } catch (e) {
      log.warn('[termtether/fwd] websocket refused by ws:', errCode(e));
      refuse(id, 'bad request'); return;
    }
    f.ws = ws;
    const mine = () => inflight.get(id) === f;
    let answered = false;
    f.kill = () => {
      if (!mine()) return;
      if (!answered) { answered = true; send({ id, ws: 'close', code: 1009, reason: 'over this forward\'s WebSocket memory budget' }); }
      abort(id);
    };
    const whole = () => { f.inHeld = 0; };
    const control = (d) => { f.inHeld = Math.max(0, f.inHeld - 2 - ((d && d.length) || 0)); };
    ws.on('ping', control); ws.on('pong', control);
    ws.on('upgrade', (res) => { if (jar) { try { jar.store(res.headers['set-cookie'] || [], path); } catch {} } });
    ws.on('unexpected-response', (req, res) => {
      if (jar) { try { jar.store(res.headers['set-cookie'] || [], path); } catch {} }
      if (mine() && !answered) { answered = true; send({ id, error: `the app refused the WebSocket (HTTP ${res.statusCode})` }); }
      try { res.resume(); res.destroy(); } catch {}
      try { req.destroy(); } catch {}
      if (mine()) finish(id);
    });
    ws.on('open', () => { whole(); if (!mine()) return; f.opened = true; send({ id, ws: 'open', protocol: ws.protocol || '' }); });
    ws.on('message', (data, isBinary) => { whole(); if (mine() && !wsGone(id, f)) wsOut(id, f, data, isBinary); });
    ws.on('error', (e) => {
      if (!mine() || answered || f.opened) return;
      answered = true;
      send({ id, error: upstreamError(e, { scheme: tgt.scheme }) });
    });
    ws.on('close', (code, reason) => {
      if (!mine()) return;
      if (!answered) { answered = true; send({ id, ws: 'close', code: code || 1006, reason: String(reason || '') }); }
      finish(id);
    });
  };
  const wsMsg = (id, f, m) => {
    if (!f.opened) return;
    if (wsGone(id, f)) return;
    const buf = Buffer.from(String(m.c || ''), 'base64');
    if (!f.rx) f.rx = { parts: [], size: 0 };
    f.rx.size += buf.length;
    if (f.rx.size > maxWsMsg) { f.rx = null; try { f.ws.close(1009, 'message too big'); } catch {} return; }
    f.rx.parts.push(buf);
    if (overBudget()) { f.kill(); return; }
    if (m.more) return;
    const data = Buffer.concat(f.rx.parts); f.rx = null;
    if (f.ws.bufferedAmount > maxWsMsg) { try { f.ws.close(1008, 'upstream is not reading'); } catch {} return; }
    try { f.ws.send(data, { binary: !!m.bin }); } catch {}
  };
  const wsClose = (id, f, m) => {
    if (!f.opened) { abort(id); return; }
    const reason = typeof m.reason === 'string' && Buffer.byteLength(m.reason) <= 123 ? m.reason : undefined;
    const code = pageCode(m.code);
    try { f.ws.close(code, code ? reason : undefined); } catch { abort(id); }
  };
  const wsFrame = (id, m) => {
    const f = inflight.get(id);
    if (m.ws === 'open') {
      if (f) return;
      if (inflight.size >= MAX_INFLIGHT) { send({ id, error: 'too many requests in flight' }); return; }
      wsStart(id, m);
      return;
    }
    if (!f || !f.ws) return;
    if (m.ws === 'msg') wsMsg(id, f, m);
    else if (m.ws === 'close') wsClose(id, f, m);
  };

  dc.onMessage(async (raw) => {
    let m; try { m = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString()); } catch { if (!authed) fail(); return; }
    if (!authed) {
      if (authing) return;
      const cred = (m && m.type === 'auth' && typeof m.token === 'string') ? { token: m.token }
        : (m && m.type === 'redeem' && typeof m.code === 'string') ? { code: m.code } : null;
      if (!cred) { fail(); return; }
      authing = true; clearTimer(authTimer);
      let who = null, why = cred.code ? 'code' : 'token';
      try { who = await authorize(cred); } catch (e) { log.warn('[termtether/fwd] authorize threw:', (e && e.message) || e); who = null; why = 'unavailable'; }
      if (who && who.why) { why = String(who.why); who = null; }
      if (!who || !who.port) { send({ type: 'auth', ok: false, why }); setTimer(fail, 200); return; }
      if (who.host && who.host !== LOCAL_HOST && !who.addr) { send({ type: 'auth', ok: false, why: 'unavailable' }); setTimer(fail, 200); return; }
      let admitted = true;
      try { admitted = onAuthed(who) !== false; } catch { admitted = false; }
      if (!admitted) { send({ type: 'auth', ok: false, why: 'busy' }); setTimer(fail, 200); return; }
      authed = true; port = who.port; label = String(who.label || '');
      shimOn = who.shim !== false;
      if (jars && typeof jarKey === 'function') { try { jarId = String(jarKey(who) || ''); } catch { jarId = ''; } }
      jarWho = { owner: String(who.owner || ''), iat: Number(who.iat) || 0 };
      if (who.host && who.host !== LOCAL_HOST) target = { ...target, addr: who.addr, host: who.host };
      target = { ...target, port, scheme: who.scheme === 'https' ? 'https' : 'http', pin: who.pin || '' };
      if (typeof who.current === 'function') current = who.current;
      send({ type: 'auth', ok: true, ...(who.token ? { token: who.token } : {}), ping: 1 });
      armIdle();
      return;
    }
    if (m && m.type === 'ping') { send({ type: 'pong', n: Number.isSafeInteger(m.n) ? m.n : 0 }); return; }
    if (!m || typeof m.id !== 'string' || m.id.length > 64) return;
    const id = m.id;
    if (m.abort) { abort(id); return; }
    if (typeof m.ws === 'string') { wsFrame(id, m); return; }
    const f = inflight.get(id);
    if (f && f.up) { if (m.c != null) upChunk(id, f, m.c); return; }
    if (f) return;
    if (m.c != null || m.fin) return;
    if (inflight.size >= MAX_INFLIGHT) { send({ id, error: 'too many requests in flight' }); return; }
    busy();
    if (m.up) {
      const len = m.len;
      if (!Number.isInteger(len) || len < 0) { send({ id, error: 'bad request' }); return; }
      if (len > MAX_BODY) { send({ id, error: 'request body too large' }); return; }
      inflight.set(id, { req: null, up: { len, recv: 0, granted: 0, credit: 0, unflushed: 0 } });
      if (uploading.size < maxUploads) startUpload(id, m); else queued.push([id, m]);
      return;
    }
    inflight.set(id, { req: null, up: null });
    let body = null;
    if (m.body != null) {
      body = Buffer.from(String(m.body), 'base64');
      if (body.length > CHUNK) { refuse(id, 'bad request'); return; }
    }
    dispatch(id, m, body);
  });
  dc.onClosed(() => { gone = true; clearTimer(authTimer); clearTimer(idle); for (const id of [...inflight.keys()]) abort(id); try { onClosed(); } catch {} });
  return { authed: () => authed, port: () => port, inflight: () => inflight.size, websockets: () => wsOpen.size, buffered: () => unflushed, uploading: () => uploading.size, queued: () => queued.length };
}
