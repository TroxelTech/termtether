// TermTether port-forwarding bootstrap. Served by infra for EVERY `<label>.<fwd base>`;
// its bytes are pinned by the box agent (container/mobilebar/fwd-pin.json), which refuses forwards
// when what infra serves is not what the agent expects.
//
// What it does:
//   1. Reads `#v=2&h=<handle>&c=<code>&k=<box key fp>&r=<turn cap>` from the URL fragment (never sent
//      to any server), keeps h, k and an UNTAGGED turn cap in this origin's localStorage next to the
//      token (`ttfwd:v2`), and strips the fragment from the URL. The cap is what /ice and /offer send
//      as `x-tt-relay` while it is still live. A tagged cap (65 or 87 chars after the dot) is an
//      identity at the share gate and is dropped before it is stored: this page
//      shares its origin with the forwarded app. This page cannot mint one: the id host allows that
//      only from sec- origins.
//      `c` is a SINGLE-USE code good for about a minute, not a credential: the browser records the URL it
//      navigated to — fragment included — in its history no matter what replaceState does afterwards.
//   2. Registers the relay service worker (sw.js) at scope `/`, but only once sw.js hashes to SW_SHA256
//      sw.js cannot carry SRI, and the browser re-fetches it on its own (on navigations, and
//      at least daily) without the box's probe ever seeing it. So this SRI-pinned file carries its hash
//      (baked by build.mjs) and checks it at load. While the page runs, ANY later change of service worker
//      is refused: the browser installs a new worker only when the fetched bytes differ from the current
//      one, and this build pins exactly one sw.js. On a change the page stops relaying, drops its
//      credential, unregisters every worker on the origin and asks for a fresh link.
//   3. Opens its OWN WebRTC session to the box through the signaling Worker, with a DTLS certificate it
//      keeps in memory for this page and in IndexedDB for reloads (key non-extractable), and verifies the box BEFORE sending
//      anything: every DTLS fingerprint in the answer equals the one the box signed, the signature (over
//      dtls + our nonce) verifies, and the signing key is the key the TermTether UI already trusts for
//      this box (`k`, from the box over its verified ctrl channel). A signaling relay that swapped the
//      answer fails here, and never sees the code.
//   4. Redeems the code on the `fwd` channel; the box answers with the scoped token, bound to this
//      origin's certificate, which is kept for reloads. Then frames the app (same origin, full viewport)
//      and relays the service worker's requests over that channel.
//   5. When the box says this label is gone (the owner stopped or rotated it), wipes this origin —
//      storage, caches, IndexedDB, every service worker — so nothing the app left behind outlives it here.
//   6. Carries the app's WebSockets. A browser never routes `new WebSocket()` through a
//      service worker, so the box injects /__ttfwd/ws.js (pinned, SRI from the box's own pin) into the
//      app's navigated HTML. That shim replaces window.WebSocket for this origin's own host and hands each
//      socket here as a MessagePort (`{type:'tt-fwd-ws', path, protocols}`, accepted only from this
//      origin). This page maps it to the box's ws frames on the same `fwd` channel (fwd-relay.mjs); the box
//      opens the real socket with the app's Origin and its cookie jar. No new network request: the page's
//      own CSP (fwd-gate.mjs pageCsp) is unchanged.
//
// What it must NEVER hold: the Access JWT, the identity token, a session cookie, or a tagged relay
// cap. This origin is shared with the forwarded app's own JavaScript. A tagged cap is that identity
// at the share gate until it expires (168h). The token here is worth "this app, through this box" —
// the box refuses ctrl and terminal channels on a forwarding peer (container/mobilebar/fwd-peer.mjs).
// An untagged cap, if the link carried one, is TURN bandwidth only.
(function () {
  'use strict';
  var SIGNAL_HOST = '__TT_SIGNAL_HOST__';
  var SW_SHA256 = '__TT_SW_SHA256__';
  var STORE = 'ttfwd:v2', RCAP = 'ttfwd:relay', IDB = 'ttfwd', IDB_STORE = 'cert', HEAL = 'ttfwd:heal';
  // The test tier (base exactly termtether.test, container/mobilebar/test-tier.mjs) has no egress: STUN is the
  // stack's own coturn there. Every other tier keeps the public pair.
  var STUN = [{ urls: SIGNAL_HOST.toLowerCase() === 'signal.termtether.test' ? ['stun:turn.termtether.test:3478'] : ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  var CHUNK = 32 * 1024;
  // Above this much queued on the data channel, WebSocket sends wait for it to drain: a browser closes a
  // data channel whose buffer overflows (16 MiB in Chrome), which would end every request and socket.
  var WS_BUF_HIGH = 4 * 1024 * 1024;
  // A shim socket whose document went without a word (a crash, a frame removed before pagehide ran) is
  // found by silence: every WS_PING_MS each port is pinged, and one that missed WS_PING_MISSES in a row
  // is ended. A live shim answers from any state, so only a gone document is reaped.
  var WS_PING_MS = 20000, WS_PING_MISSES = 2;
  // A link can die while the page is in the background with nothing saying so (frozen tab, a
  // network change). Back in view, the page pings the box before it sends anything new. No pong within
  // PONG_MS: say so, and race a fresh link against the old one. Neither a late pong nor a fresh link by
  // LINK_GIVEUP_MS: the old link is dropped. In view, a request that waited STALL_MS with nothing heard
  // on the link asks too.
  var PONG_MS = 1500, LINK_GIVEUP_MS = 8000, STALL_MS = 10000;
  // A refused 'busy' (this label's peers are all held) is often a tab that just went: a discarded tab
  // whose peer the box has not reaped yet. Try again with the backoff, this many times, then say so.
  var BUSY_LIMIT = 6;
  // How long the page waits for its own service-worker update check before it connects anyway.
  var UPDATE_WAIT_MS = 3000;
  // No click waits for good. A request held for a link (one being built, or one in doubt)
  // that is still not sent after HOLD_MS ends with an error that says it was not sent, and the page says
  // so too; reconnecting goes on behind it. 20 s covers a doubt (LINK_GIVEUP_MS) plus a fresh link that
  // opens, with room: a working reconnect took 2-3 s in the bench, a 4 s wake about 2.5 s.
  // A replacement link that is not signed in TRIAL_OPEN_MS after the box answered its offer (ICE never
  // completed, or no auth answer) is closed and tried again, so one stuck attempt cannot block the rest.
  var HOLD_MS = 20000, TRIAL_OPEN_MS = 10000;
  var NOT_SENT = 'could not reach your box; it was not sent';
  var WS_PATH_RE = /^\/[\x21-\x7e]{0,8191}$/;          // fwd-relay.mjs relayPath's shape
  var SUBPROTO_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;

  // --- pure helpers (exported for the unit tests) -------------------------------------------------
  function parseFragment(hash) {
    var q = String(hash || '').replace(/^#/, '');
    if (!q) return null;
    var o = {};
    q.split('&').forEach(function (kv) {
      var i = kv.indexOf('='); if (i <= 0) return;
      try { o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (e) { /* skip */ }
    });
    if (o.v !== '2') return null;
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(o.h || '') || !/^[A-Za-z0-9_-]{43}$/.test(o.c || '') || !/^SHA256:[A-Za-z0-9_-]{43}$/.test(o.k || '')) return null;
    return { h: o.h, c: o.c, k: o.k, r: relayCapOk(o.r) };
  }
  // Untagged TURN cap only: `<exp>.<43-char hmac>`. A tagged cap is one dot too, but its second part
  // is 65 (email) or 87 (email + github id). That is an identity. Drop it, so a value the forwarded
  // app wrote — or an old link that still carried the owner's cap — is not stored or sent as a header.
  function relayCapOk(cap) { return /^\d+\.[A-Za-z0-9_-]{43}$/.test(cap || '') ? cap : ''; }
  // What the page keeps in localStorage: { h, k, t?, r? }. Anything else — including a record the app
  // itself wrote with the wrong shape — is treated as nothing. `r` is the untagged turn cap, kept next
  // to the token so a reopened tab can still send it until it expires.
  function parseStored(raw) {
    var o; try { o = JSON.parse(raw || 'null'); } catch (e) { return null; }
    if (!o || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(o.h || '') || !/^SHA256:[A-Za-z0-9_-]{43}$/.test(o.k || '')) return null;
    return { h: o.h, k: o.k, t: /^ttf1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(o.t || '') ? o.t : '', r: relayCapOk(o.r) };
  }
  // The box's refusal -> what this page does about it.
  //   wipe  'gone': the owner stopped forwarding this port or moved it to a new origin. Nothing on this
  //         origin is worth keeping, and what the app left here (its own service worker, rewritten
  //         settings) must not outlive the forward.
  //   drop  'token' / 'code': this page's credential is no good. Forget it — and the handle and box key
  //         with it, since nothing here can be trusted to have kept them — but leave the app's data.
  //   keep  'unavailable' / 'busy': nothing is wrong with the credential.
  function refusalAction(why) {
    if (why === 'gone') return 'wipe';
    if (why === 'unavailable' || why === 'busy') return 'keep';
    return 'drop';
  }
  function relayCapLive(cap, nowSec) { var exp = Number(String(cap || '').split('.')[0]); return !!exp && nowSec < exp - 30; }
  function sdpFingerprints(sdp) {
    var out = [], re = /^a=fingerprint:(\S+)\s+([0-9A-Fa-f:]+)/gim, m;
    while ((m = re.exec(String(sdp || '')))) out.push(m[1].toLowerCase() + ' ' + m[2].toUpperCase());
    return out;
  }
  function b64urlBytes(s) {
    var t = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '=';
    var b = atob(t), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u;
  }
  function bytesB64url(u8) { var s = ''; for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function bytesB64(u8) { var s = ''; for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function b64Bytes(s) { var b = atob(String(s)), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  // The box's key fingerprint, the same `SHA256:<b64url of SPKI DER>` identity.mjs prints and signs with.
  async function keyFingerprint(subtle, jwk) {
    var key = await subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
    var spki = new Uint8Array(await subtle.exportKey('spki', key));
    return 'SHA256:' + bytesB64url(new Uint8Array(await subtle.digest('SHA-256', spki)));
  }
  // -> '' when the box is the one we expected, else the reason.
  async function verifyBox(subtle, att, sdp, nonce, wantFp) {
    if (!att || att.alg !== 'ES256' || !att.pub || !att.dtls || !att.sig) return 'no-attestation';
    var fps = sdpFingerprints(sdp);
    if (!fps.length) return 'no-dtls';
    for (var i = 0; i < fps.length; i++) if (fps[i] !== String(att.dtls)) return 'dtls-mismatch';
    if (String(att.nonce || '') !== String(nonce)) return 'nonce-mismatch';
    if ((await keyFingerprint(subtle, att.pub)) !== wantFp) return 'key-mismatch';
    var key = await subtle.importKey('jwk', att.pub, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    var ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64urlBytes(att.sig), new TextEncoder().encode(att.dtls + '\n' + nonce));
    return ok ? '' : 'bad-sig';
  }
  // A request's first frame. `inline` is the whole body when it fits one frame; otherwise the head
  // announces a streamed upload of `len` bytes, sent later as the box grants credit (fwd-relay.mjs).
  function requestHead(id, req, len, inline) {
    var head = { id: id, method: req.method, path: req.path, headers: req.headers || {} };
    // sw.js's ctx, booleans only — the box's cookie rule and shim injection read it.
    var c = req.ctx;
    if (c && typeof c === 'object' && (typeof c.nav === 'boolean' || typeof c.sameRef === 'boolean')) {
      head.ctx = {};
      if (typeof c.nav === 'boolean') head.ctx.nav = c.nav;
      if (typeof c.sameRef === 'boolean') head.ctx.sameRef = c.sameRef;
    }
    if (!len) return head;
    if (inline) { head.body = bytesB64(inline); return head; }
    head.up = true; head.len = len;
    return head;
  }
  // How many bytes the next upload frame may carry: never past the credit, the body, or one frame.
  function nextSlice(off, len, credit) { return Math.max(0, Math.min(CHUNK, credit, len - off)); }
  function bytesHex(u8) { var s = ''; for (var i = 0; i < u8.length; i++) s += (u8[i] < 16 ? '0' : '') + u8[i].toString(16); return s; }
  // SAFETY: the service-worker guard. Relaying is allowed only after sw.js was checked against the
  // pinned hash (`checked`), and never again after a failure. Once the page has settled on its worker
  // (`settle`), a new worker installing (`updateFound`) or a controller REPLACING another one
  // (`controllerChange(hadOne)`) is a change of bytes, so it fails. Before that, the first install and
  // its clients.claim() (no controller -> ours) are expected. Each method returns true when it is the
  // first failure, so the caller tears down exactly once.
  // Stricter still: a page that LOADS with an active worker already registered (`loadedWith(true)`)
  // has nothing legitimate left to install, so ANY installing/waiting worker it sees before settling
  // (`pending`), an update found or a controller replaced, is a change too. That closes the split view on
  // the update check (good bytes to the page's plain fetch, other bytes to the browser's worker fetch).
  // Cost: one reopen per legitimate sw.js rotation. Only the very first install stays a residual.
  function swGuard(want) {
    var g = { verified: false, settled: false, existing: false, failed: '' };
    function fail(why) { if (g.failed) return false; g.failed = why; g.verified = false; return true; }
    g.checked = function (hex) { if (g.failed) return false; if (/^[0-9a-f]{64}$/.test(String(want)) && hex === want) { g.verified = true; return false; } return fail('mismatch'); };
    g.settle = function () { if (g.verified) g.settled = true; };
    g.loadedWith = function (hadActive) { if (hadActive) g.existing = true; };
    g.pending = function () { return g.existing ? fail('updated') : false; };
    g.updateFound = function () { return g.settled || g.existing ? fail('updated') : false; };
    g.controllerChange = function (hadOne) { return (g.settled || g.existing) && hadOne ? fail('replaced') : false; };
    g.mayRelay = function () { return g.verified && !g.failed; };
    return g;
  }
  // --- WebSockets ----------------------------------------------------------------------------------
  // A shim's open request -> { path, protocols } | null. The path is origin-form (as the box requires),
  // the subprotocols are distinct tokens. Anything else is refused before the box sees it.
  function wsOpenReq(d) {
    if (!d || d.type !== 'tt-fwd-ws' || typeof d.path !== 'string' || !WS_PATH_RE.test(d.path)) return null;
    var p = d.protocols == null ? [] : d.protocols;
    if (!Array.isArray(p) || p.length > 16) return null;
    for (var i = 0; i < p.length; i++) if (typeof p[i] !== 'string' || !SUBPROTO_RE.test(p[i]) || p.indexOf(p[i]) !== i) return null;
    return { path: d.path, protocols: p.slice() };
  }
  function utf8(s) { return new TextEncoder().encode(String(s)); }
  // The page's half of every shim socket. `o`: send(frame) puts one frame on the data channel;
  // buffered() is its bufferedAmount; drained(fn) runs fn once, when the channel's bufferedamountlow event
  // says its buffer is back at or under WS_BUF_HIGH (never, if the channel goes: closeAll ends every socket).
  // Each socket keeps the shim's MessagePort, an ordered send queue (a Blob is read before the next message
  // goes, so order holds) and the box's message being reassembled.
  //   shim -> page   {type:'send', data:string|ArrayBuffer|Blob, bin}  /  {type:'close', code?, reason?}
  //                  / {type:'gone'} (its document is going: pagehide)  /  {type:'pong'}
  //   page -> shim   {type:'open', protocol} / {type:'msg', data, bin} / {type:'sent', n} / {type:'error'}
  //                  / {type:'close', code, reason}   (last; the port is closed after it)  /  {type:'ping'}
  // A socket whose document is gone — 'gone', the port's own 'close' event (where the browser has it),
  // or silence through reap() — is closed at once with 1001 (going away), as a browser closes a page's
  // sockets when it navigates. Otherwise each would hold one of the box's 16 socket slots until reload.
  function wsHub(o) {
    var socks = {};
    function end(id, code, reason, err) {
      var s = socks[id]; if (!s) return;
      delete socks[id];
      try { if (err) s.port.postMessage({ type: 'error' }); s.port.postMessage({ type: 'close', code: code, reason: reason || '' }); } catch (e) {}
      try { s.port.close(); } catch (e) {}
    }
    // The shim's document is gone: nobody is listening, so tell only the box. What was queued is dropped.
    function away(id) {
      var s = socks[id]; if (!s) return;
      delete socks[id];
      if (!s.sentClose) o.send(s.open ? { id: id, ws: 'close', code: 1001, reason: '' } : { id: id, ws: 'close' });
      try { s.port.close(); } catch (e) {}
    }
    // Send the queue in order, one CHUNK frame at a time while the channel has room (a 16 MiB message is
    // 512 frames: sent at once it would overflow the channel). A close waits behind what was sent before it.
    function pump(id) {
      var s = socks[id];
      if (!s || s.busy || !s.open) return;
      while (s.cur || s.q.length) {
        if (o.buffered() > WS_BUF_HIGH) { s.busy = true; o.drained(function () { s.busy = false; pump(id); }); return; }
        if (!s.cur) {
          var it = s.q.shift(), d = it.data;
          if (typeof d === 'string') s.cur = { u8: utf8(d), off: 0, bin: it.bin };
          else if (Object.prototype.toString.call(d) === '[object ArrayBuffer]') s.cur = { u8: new Uint8Array(d), off: 0, bin: it.bin };
          else if (d && typeof d.arrayBuffer === 'function') {
            s.busy = true;
            d.arrayBuffer().then(function (ab) {
              s.busy = false;
              if (socks[id] !== s) return;
              s.cur = { u8: new Uint8Array(ab), off: 0, bin: it.bin };
              pump(id);
            }, function () { s.busy = false; if (socks[id] === s) { o.send({ id: id, abort: true }); end(id, 1006, 'could not read a Blob', true); } });
            return;
          } else continue;   // not a type the shim sends: skip it
        }
        var c = s.cur, e = Math.min(c.off + CHUNK, c.u8.length);
        o.send({ id: id, ws: 'msg', c: bytesB64(c.u8.subarray(c.off, e)), bin: c.bin, more: e < c.u8.length });
        c.off = e;
        if (c.off >= c.u8.length) { s.cur = null; try { s.port.postMessage({ type: 'sent', n: c.u8.length }); } catch (er) {} }
      }
      if (s.closing) { var cl = s.closing; s.closing = null; s.sentClose = true; o.send({ id: id, ws: 'close', code: cl.code, reason: cl.reason }); }
    }
    function fromShim(id, d) {
      var s = socks[id]; if (!s || !d) return;
      if (d.type === 'pong') { s.unanswered = 0; return; }
      if (d.type === 'gone') { away(id); return; }
      if (d.type === 'send') { if (s.open && !s.closing && !s.sentClose) { s.q.push({ data: d.data, bin: !!d.bin }); pump(id); } return; }
      if (d.type === 'close') {
        if (!s.open) { o.send({ id: id, ws: 'close' }); end(id, 1006, '', true); return; }   // closed while connecting: it fails
        if (s.closing || s.sentClose) return;
        s.closing = { code: d.code, reason: d.reason };
        pump(id);
      }
    }
    return {
      has: function (id) { return !!socks[id]; },
      size: function () { return Object.keys(socks).length; },
      open: function (id, port, req) {
        var s = socks[id] = { port: port, open: false, q: [], cur: null, busy: false, closing: null, sentClose: false, rx: [], rxLen: 0, unanswered: 0 };
        port.onmessage = function (e) { fromShim(id, e.data); };
        // The other end was closed or collected (a browser that fires MessagePort 'close'). Our own
        // close in end()/away() comes after the socket is deleted, so it never lands here.
        try { port.addEventListener('close', function () { if (socks[id] === s) away(id); }); } catch (e) {}
        o.send({ id: id, ws: 'open', path: req.path, headers: {}, protocols: req.protocols });
        return s;
      },
      // One box frame for socket `m.id` (ws:'open'|'msg'|'close', or error).
      frame: function (m) {
        var s = socks[m.id]; if (!s) return;
        if (m.ws === 'open') { s.open = true; try { s.port.postMessage({ type: 'open', protocol: String(m.protocol || '') }); } catch (e) {} pump(m.id); return; }
        if (m.ws === 'msg') {
          var u = b64Bytes(m.c || ''); s.rx.push(u); s.rxLen += u.length;
          if (m.more) return;
          var all = new Uint8Array(s.rxLen), off = 0;
          for (var i = 0; i < s.rx.length; i++) { all.set(s.rx[i], off); off += s.rx[i].length; }
          s.rx = []; s.rxLen = 0;
          try { s.port.postMessage({ type: 'msg', data: all.buffer, bin: !!m.bin }, [all.buffer]); } catch (e) {}
          return;
        }
        if (m.ws === 'close') { end(m.id, Number(m.code) || 1006, m.reason); return; }
        if (m.error != null) end(m.id, 1006, '', true);
      },
      // The channel went (or the page stopped relaying): every socket ends abnormally.
      closeAll: function () { Object.keys(socks).forEach(function (id) { end(id, 1006, '', true); }); },
      // One liveness round (the page runs it every WS_PING_MS): ping each shim; one that has not answered
      // the last WS_PING_MISSES pings is gone.
      reap: function () {
        Object.keys(socks).forEach(function (id) {
          var s = socks[id];
          if (s.unanswered >= WS_PING_MISSES) { away(id); return; }
          s.unanswered++;
          try { s.port.postMessage({ type: 'ping' }); } catch (e) { away(id); }
        });
      },
    };
  }

  // --- the link's liveness ---------------------------------------------------------------
  // A request that was sent on a link that then went: is it sent again on the next one? Only a GET or
  // HEAD with no body that got no answer yet, and only once. Anything else (a POST above all) may already
  // have run on the box, so the app gets an error instead: never a second run it did not ask for.
  function resendOnLoss(req, answered, retried) {
    var m = String((req && req.method) || '').toUpperCase();
    return !retried && !answered && (m === 'GET' || m === 'HEAD') && !(req && req.body);
  }
  // The doubt about one link. `o`: ping(n) sends a ping; mark() says the page is reconnecting; race()
  // starts a fresh link alongside; drop() gives the old link up; settle() is the old link answering
  // (a pong or any frame) after a doubt; setTimer/clearTimer. probe() starts a doubt (false if one is
  // already running); heard() ends it in the link's favour; end() ends it because the link was replaced
  // or lost. While doubting(), new requests wait instead of going on the link.
  function linkWatch(o) {
    var d = null, n = 0;
    function stop(me) { o.clearTimer(me.mark); o.clearTimer(me.drop); }
    return {
      doubting: function () { return !!d; },
      probe: function () {
        if (d) return false;
        var me = d = { n: ++n };
        me.mark = o.setTimer(function () { if (d === me) { o.mark(); o.race(); } }, PONG_MS);
        me.drop = o.setTimer(function () { if (d === me) { d = null; o.drop(); } }, LINK_GIVEUP_MS);
        o.ping(me.n);
        return true;
      },
      heard: function () { if (!d) return; var me = d; d = null; stop(me); o.settle(); },
      end: function () { if (!d) return; stop(d); d = null; },
    };
  }

  var api = { resendOnLoss: resendOnLoss, linkWatch: linkWatch, PONG_MS: PONG_MS, LINK_GIVEUP_MS: LINK_GIVEUP_MS, HOLD_MS: HOLD_MS, TRIAL_OPEN_MS: TRIAL_OPEN_MS, NOT_SENT: NOT_SENT, parseFragment: parseFragment, wsOpenReq: wsOpenReq, wsHub: wsHub, WS_PING_MISSES: WS_PING_MISSES, parseStored: parseStored, refusalAction: refusalAction, relayCapLive: relayCapLive, sdpFingerprints: sdpFingerprints, keyFingerprint: keyFingerprint, verifyBox: verifyBox, requestHead: requestHead, nextSlice: nextSlice, b64Bytes: b64Bytes, bytesHex: bytesHex, swGuard: swGuard, SW_SHA256: SW_SHA256 };
  if (typeof self !== 'undefined') self.__ttFwd = api;
  if (typeof document === 'undefined' || (typeof self !== 'undefined' && self.__TT_FWD_TEST)) return;

  // --- the page ------------------------------------------------------------------------------------
  var statusEl = null;
  function status(text, bad) {
    if (!statusEl) { statusEl = document.createElement('div'); statusEl.id = 'tt-s'; document.body.appendChild(statusEl); }
    statusEl.textContent = text; statusEl.className = bad ? 'bad' : ''; statusEl.hidden = !text;
  }
  if (window.top !== window) { status('This page cannot be framed.', true); return; }
  if (!window.isSecureContext || !navigator.serviceWorker || !window.RTCPeerConnection) { status('This browser cannot open forwarded apps (needs service workers and WebRTC).', true); return; }

  var cfg = null, code = '';
  try { localStorage.removeItem('ttfwd:v1'); } catch (e) {}   // a legacy key that held a long-lived token
  // The link as opened, so a self-heal reload (swChanged) can present the same unredeemed code again.
  var openedHash = location.hash || '';
  var frag = parseFragment(location.hash);
  if (frag) {
    // A fresh link: its code replaces whatever this origin held (a stale token, another box's key).
    // The cap is stored with the token, so a reopened tab can still prove sign-in on a later /offer.
    cfg = { h: frag.h, k: frag.k, t: '', r: frag.r || '' }; code = frag.c;
    try { localStorage.setItem(STORE, JSON.stringify(cfg)); } catch (e) {}
    try { sessionStorage.removeItem(RCAP); } catch (e) {}
  } else {
    var raw = null;
    try { raw = localStorage.getItem(STORE); cfg = parseStored(raw); } catch (e) { cfg = null; }
    // A tagged cap already in this origin is dropped before the app
    // frame exists. parseStored refuses it; rewrite the record so the app cannot read the old value.
    if (cfg && raw) {
      var had = '';
      try { had = (JSON.parse(raw) || {}).r || ''; } catch (e3) {}
      if (had && had !== cfg.r) { try { localStorage.setItem(STORE, JSON.stringify(cfg)); } catch (e4) {} }
    }
    // A page that stored the cap the old way (sessionStorage only) still has it after a reload.
    // Move an untagged one next to the token. Always drop the session copy: a tagged one must not
    // stay where the app can read it.
    if (cfg && !cfg.r) {
      var legacy = '';
      try { legacy = sessionStorage.getItem(RCAP) || ''; } catch (e) {}
      // A valid turn cap moves next to the token. A tagged one is refused: rewrite the record
      // with an empty r so those bytes are gone before the app frame exists.
      if (relayCapOk(legacy)) cfg.r = legacy;
      if (cfg.r || legacy) { try { localStorage.setItem(STORE, JSON.stringify(cfg)); } catch (e2) {} }
    }
    try { sessionStorage.removeItem(RCAP); } catch (e5) {}
  }
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  if (!cfg || (!cfg.t && !code)) { status('Open this app from TermTether\'s HTTP Forwarding panel.', true); return; }
  function saveCfg() { try { localStorage.setItem(STORE, JSON.stringify(cfg)); } catch (e) {} }

  // This origin's DTLS certificate, kept so a reload presents the same one: the box binds the token to
  // it. Non-extractable, so the token and the certificate together only work from this origin. If it
  // cannot be kept (no IndexedDB), the page still works until it is reloaded.
  function idb() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(IDB, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore(IDB_STORE); };
      r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
  }
  function idbDo(mode, fn) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(IDB_STORE, mode), q = fn(tx.objectStore(IDB_STORE));
        tx.oncomplete = function () { db.close(); res(q && q.result); }; tx.onerror = function () { db.close(); rej(tx.error); };
      });
    });
  }
  // More than a day left. Nearer than that, mint a new cert before a token is bound to it.
  function certFresh(c) { return !!(c && c.expires > Date.now() + 86400000); }
  // This page's cert, for every connect it makes. IndexedDB is shared by every tab on the origin:
  // re-reading it on each reconnect presents a cert another tab stored after this page's token was
  // bound to the one it first used. The promise is remembered so overlapping connects
  // share one cert; a failure is not remembered, so the next try can mint again.
  var certWait = null;
  function certificate() {
    if (certWait) return certWait;
    var p = loadCertificate();
    certWait = p.then(function (c) { return c; }, function (e) { certWait = null; throw e; });
    return certWait;
  }
  async function loadCertificate() {
    var have = null;
    try { have = await idbDo('readonly', function (st) { return st.get('dtls'); }); } catch (e) {}
    if (certFresh(have)) return have;
    var c = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256', expires: 30 * 86400000 });
    var chosen = c;
    try {
      await idbDo('readwrite', function (st) {
        var got = st.get('dtls');
        got.onsuccess = function () {
          // Another tab stored a fresh cert while we generated. Nothing has connected yet, so no
          // token is bound to ours: present theirs and do not overwrite it.
          if (certFresh(got.result)) { chosen = got.result; return; }
          st.put(c, 'dtls');
        };
        return got;
      });
    } catch (e) {}
    return chosen;
  }

  // Everything this origin holds, gone. Used when the box says the label is dead.
  async function wipeOrigin() {
    try { localStorage.clear(); } catch (e) {}
    try { sessionStorage.clear(); } catch (e) {}
    try { var regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(function (r) { return r.unregister(); })); } catch (e) {}
    try { if (self.caches) { var ks = await caches.keys(); await Promise.all(ks.map(function (k) { return caches.delete(k); })); } } catch (e) {}
    try { if (indexedDB.databases) { var dbs = await indexedDB.databases(); dbs.forEach(function (d) { if (d.name) indexedDB.deleteDatabase(d.name); }); } else indexedDB.deleteDatabase(IDB); } catch (e) {}
  }

  // dc: the link requests go on (adopted once the box said auth ok). trial: a link still being built or
  // signed in: the first one, or a replacement racing a doubted dc. gen: bumped when a race is called
  // off, so a connect() still in flight for it stops. canPing: the box answers pings (auth ok said so).
  var dc = null, trial = null, gen = 0, canPing = false, heardAt = 0, ready = false, refused = false, idle = false, nextId = 1, waiting = [], pending = {};
  var busyTries = 0;
  // A 'busy' or 'unavailable' refusal of a replacement while the link it raced was still in doubt. That
  // link may yet answer, so it is kept: an answer forgets this, a drop applies it (refuse()).
  var trialRefusal = null;
  // STORE is this origin's one credential, shared by every tab. A refusal forgets it only when it
  // is still this page's token, so a stale tab cannot erase a token another tab just saved.
  function forgetOwnCredential() {
    try {
      var cur = parseStored(localStorage.getItem(STORE));
      if (cur && cur.t === cfg.t) localStorage.removeItem(STORE);
    } catch (e) {}
  }
  // Refused. Retrying cannot change the answer, so stop — a reconnect loop would just hammer the box.
  function refuse(m) {
    if (trial) { var tr = trial; trial = null; closeLink(tr); }
    refused = true; trialRefusal = null;
    watch.end(); clearTimeout(retryTimer);
    if (dc) { var old = dc; dc = null; ready = false; closeLink(old); }
    // Queued while this connect was in flight: nothing else will answer them, so the app frame
    // stays at about:blank. go() sees `refused` and posts the error.
    Object.keys(pending).forEach(function (id) { pending[id].port.postMessage({ type: 'error', error: 'refused' }); delete pending[id]; });
    wsh.closeAll();
    waiting.splice(0).forEach(function (f) { f(); });
    var act = refusalAction(m.why);
    if (act === 'wipe') { if (appFrame) appFrame.remove(); wipeOrigin().then(function () { status('The owner stopped forwarding this app, or moved it to a new address. Open it again from TermTether.', true); }); }
    else if (act === 'drop') { forgetOwnCredential(); status('This link has expired or was revoked. Open it again from TermTether.', true); }
    else if (m.why === 'busy') status('This app is already open in too many tabs. Close one, then reload.', true);
    else status('Your box would not vouch for this page (its copy of TermTether may be older than this page). Update TermTether on the box, then open the app again.', true);
  }
  function frameIn(ch, raw) {
    if (ch !== dc && ch !== trial) return;   // a link already replaced or given up
    var m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m && m.type === 'auth') {
      if (m.ok && ch !== trial) return;   // only a link being signed in is adopted; a refusal ends either
      if (m.ok) {
        if (typeof m.token === 'string' && /^ttf1\./.test(m.token)) { cfg.t = m.token; saveCfg(); }
        adopt(ch, m.ping === 1); return;
      }
      if (ch === trial && m.why === 'busy' && ++busyTries <= BUSY_LIMIT) {
        // Not this page's fault, and usually over soon: the box reaps a gone tab's peer. Try again.
        trial = null; closeLink(ch);
        if (!dc) status('This app is open in too many tabs, or one just closed. Trying again…', true);
        schedule(backoff); backoff = Math.min(backoff * 2, 30000);
        return;
      }
      if (ch === trial && dc && watch.doubting() && refusalAction(m.why) === 'keep') {
        // Nothing says the doubted link is dead, and this refusal is about the box's room, not the
        // credential: keep that link until it answers (settle) or its doubt runs out (drop).
        trial = null; closeLink(ch); trialRefusal = m;
        return;
      }
      refuse(m);
      return;
    }
    if (ch !== dc) return;
    heardAt = Date.now(); watch.heard();   // anything at all from the box: the link is alive
    if (m && m.type === 'pong') return;
    if (m && m.type === 'bye') { idle = true; return; }   // closed for idleness: reconnect on the next request
    if (m && wsh.has(m.id)) { wsh.frame(m); return; }   // a WebSocket's frame
    var p = m && pending[m.id]; if (!p) return;
    if (m.status != null) { p.head = true; p.port.postMessage({ type: 'head', status: m.status, headers: m.headers || {} }); }
    else if (m.c != null) { var u = b64Bytes(m.c); p.port.postMessage({ type: 'chunk', data: u }, [u.buffer]); }
    else if (m.credit != null) { if (p.up) { p.up.credit += Number(m.credit) || 0; pump(m.id); } }
    else if (m.fin) { p.port.postMessage({ type: 'end' }); delete pending[m.id]; }
    else if (m.error) { p.port.postMessage({ type: 'error', error: m.error }); delete pending[m.id]; }
  }
  // Send as much of a streamed upload as the box's credit allows, one slice at a time from the Blob.
  function pump(id) {
    var p = pending[id], up = p && p.up;
    if (!up || up.reading) return;
    var n = nextSlice(up.off, up.len, up.credit);
    if (!n) return;
    up.reading = true;
    up.blob.slice(up.off, up.off + n).arrayBuffer().then(function (ab) {
      up.reading = false;
      if (pending[id] !== p || p.ch !== dc || !dc || dc.readyState !== 'open') return;
      up.credit -= n; up.off += n;
      dc.send(JSON.stringify({ id: id, c: bytesB64(new Uint8Array(ab)) }));
      pump(id);
    }, function () { up.reading = false; if (pending[id] === p) { delete pending[id]; p.port.postMessage({ type: 'error', error: 'could not read the upload' }); try { dc.send(JSON.stringify({ id: id, abort: true })); } catch (e) {} } });
  }
  // retried: this is the one resend of a GET/HEAD whose link went before it was answered (resendOnLoss).
  function relay(req, port, retried) {
    var go = function () {
      if (!sw.mayRelay()) { port.postMessage({ type: 'error', error: 'service worker not verified' }); return; }
      // A go() already on `waiting` does not pass the `refused` check above relay().
      if (refused) { port.postMessage({ type: 'error', error: 'refused' }); return; }
      if (!dc || dc.readyState !== 'open') { port.postMessage({ type: 'error', error: 'disconnected' }); return; }
      var id = String(nextId++);
      var blob = req.body || null, len = blob ? blob.size : 0;
      var p = pending[id] = { port: port, up: null, ch: dc, req: req, head: false, retried: !!retried };
      port.onmessage = function (e) { if (e.data && e.data.type === 'abort' && pending[id]) { delete pending[id]; try { dc.send(JSON.stringify({ id: id, abort: true })); } catch (er) {} } };
      if (len && len <= CHUNK) {
        blob.arrayBuffer().then(function (ab) { if (pending[id] === p && dc && dc.readyState === 'open') dc.send(JSON.stringify(requestHead(id, req, len, new Uint8Array(ab)))); });
        return;
      }
      if (len) p.up = { blob: blob, len: len, off: 0, credit: 0, reading: false };
      dc.send(JSON.stringify(requestHead(id, req, len, null)));
    };
    if (refused) { port.postMessage({ type: 'error', error: 'refused' }); return; }
    // SAFETY: nothing reaches the box unless the service worker handing us requests was checked.
    if (!sw.mayRelay()) { port.postMessage({ type: 'error', error: 'service worker not verified' }); return; }
    // Not connected, or back from the background and not yet sure of the link: the request WAITS. It was
    // never sent, so sending it once the link is up is not a replay.
    if (ready && !watch.doubting()) go(); else hold(go, function () { port.postMessage({ type: 'error', error: NOT_SENT }); }, port);
  }
  navigator.serviceWorker.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.type === 'tt-fwd-fetch' && e.ports && e.ports[0]) relay(d.req, e.ports[0]);
  });
  navigator.serviceWorker.startMessages();

  // The app's WebSockets, handed over by the ws.js shim in its frames. Same gates as relay():
  // refused, an unverified service worker, or no channel -> the shim's socket fails (error + close 1006).
  // drainWait: the sockets waiting for the channel's send buffer to drain. The channel's bufferedamountlow
  // (threshold WS_BUF_HIGH, set in connect()) runs them; its close drops them, as closeAll ends their sockets.
  var drainWait = [];
  var wsh = wsHub({
    send: function (f) { try { if (dc && dc.readyState === 'open') dc.send(JSON.stringify(f)); } catch (e) {} },
    buffered: function () { try { return dc ? dc.bufferedAmount : 0; } catch (e) { return 0; } },
    drained: function (fn) { drainWait.push(fn); },
  });
  setInterval(function () { wsh.reap(); }, WS_PING_MS);
  function wsFail(port) { try { port.postMessage({ type: 'error' }); port.postMessage({ type: 'close', code: 1006, reason: '' }); port.close(); } catch (e) {} }
  function wsOpen(req, port) {
    var go = function () {
      if (refused || !sw.mayRelay() || !dc || dc.readyState !== 'open') { wsFail(port); return; }
      wsh.open(String(nextId++), port, req);
    };
    if (refused || !sw.mayRelay()) { wsFail(port); return; }
    if (ready && !watch.doubting()) go(); else hold(go, function () { wsFail(port); });
  }
  window.addEventListener('message', function (e) {
    // Only this origin's own documents (the app's frames) may open a socket; another site's window that
    // holds a reference to this page cannot.
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (!d || d.type !== 'tt-fwd-ws' || !e.ports || !e.ports[0]) return;
    var req = wsOpenReq(d);
    if (!req) { wsFail(e.ports[0]); return; }
    wsOpen(req, e.ports[0]);
  });

  var mounted = false, appFrame = null;
  // The shared worker cannot see which top-level page opened a frame. Ask it for THIS page's client
  // id and put that on the frame URL (`__ttown`). The worker routes that frame's fetches here and
  // nowhere else. The marker is not copied into the address bar.
  function stripOwnerSearch(search) {
    return String(search || '').replace(/([?&])__ttown=[^&]*(&|$)/g, function (_, sep, tail) { return tail ? sep : ''; }).replace(/^\?$/, '');
  }
  function pageClientId(cb) {
    var done = false;
    var finish = function (id) { if (done) return; done = true; cb(id || ''); };
    var ask = function (target) {
      if (!target) { finish(''); return; }
      try {
        var ch = new MessageChannel();
        ch.port1.onmessage = function (e) { finish(e.data && e.data.id); };
        setTimeout(function () { finish(''); }, 400);
        target.postMessage({ type: 'tt-fwd-id' }, [ch.port2]);
      } catch (e) { finish(''); }
    };
    var swc = navigator.serviceWorker.controller;
    if (swc) ask(swc);
    else navigator.serviceWorker.ready.then(function (reg) { ask(reg.active); }, function () { finish(''); });
  }
  function mountApp() {
    if (mounted) return; mounted = true;
    pageClientId(function (id) {
      // The id lookup is async. swChanged can refuse the page while it is in flight, and it can
      // only remove a frame that already exists. Do not insert one onto a refused page.
      if (refused) return;
      var f = document.createElement('iframe');
      // ws.js in the app's frames reads this when a restarted worker asks which page owns them.
      if (id) { try { window.__ttFwdOwner = id; } catch (e) {} }
      // SAFETY: clipboard WRITE only: a forwarded app has no business reading the owner's clipboard.
      f.id = 'tt-app'; f.setAttribute('allow', 'clipboard-write; fullscreen');
      var path = location.pathname + location.search;
      if (id) path += (path.indexOf('?') >= 0 ? '&' : '?') + '__ttown=' + encodeURIComponent(id);
      f.src = path;
      // Keep the address bar on the app's page so a reload (or a shared link, minus its fragment) lands there.
      f.addEventListener('load', function () {
        try { var l = f.contentWindow.location; if (l.origin === location.origin && !/^\/__ttfwd\//.test(l.pathname)) history.replaceState(null, '', l.pathname + stripOwnerSearch(l.search) + l.hash); document.title = f.contentDocument.title || document.title; } catch (e) {}
      });
      document.body.appendChild(f); appFrame = f;
      if (refused) { f.remove(); appFrame = null; }
    });
  }

  // --- links: build, adopt, lose ------------------------------------------------------------------
  var connecting = false, retryTimer = null;
  function closeLink(ch) {
    if (!ch) return;
    ch.onclose = null; ch.onmessage = null;
    try { ch.close(); } catch (e) {}
    try { if (ch.__pc) ch.__pc.close(); } catch (e) {}
  }
  // A link went (closed, dropped, or replaced): what was in flight on it ends by resendOnLoss.
  function failPending(ch) {
    Object.keys(pending).forEach(function (id) {
      var p = pending[id];
      if (p.ch !== ch) return;
      delete pending[id];
      if (resendOnLoss(p.req, p.head, p.retried)) { relay(p.req, p.port, true); return; }
      p.port.postMessage({ type: 'error', error: p.head ? 'disconnected' : 'disconnected before the app answered; it was not sent again' });
    });
  }
  // The box signed this link in: it carries requests from now on. A link it replaces is closed, and
  // what was in flight on that one follows the loss rule (a GET is resent once, here; a POST is not).
  function adopt(ch, ping) {
    var old = dc;
    trial = null; watch.end(); clearTimeout(retryTimer); retryTimer = null;
    dc = ch; ready = true; canPing = !!ping; heardAt = Date.now(); busyTries = 0; trialRefusal = null; backoff = 1000; noAnswer = 0;
    if (old && old !== ch) { drainWait.length = 0; wsh.closeAll(); closeLink(old); failPending(old); }
    status('');
    waiting.splice(0).forEach(function (f) { f(); });
    mountApp();
  }
  // The link requests were going on is gone (its channel closed, or a doubt ran out).
  function lost(ch) {
    if (ch !== dc) return;
    watch.end();
    ready = false; dc = null; drainWait.length = 0;
    closeLink(ch);
    wsh.closeAll();   // the app's sockets end abnormally (1006); the app reconnects them as it would any drop
    failPending(ch);
    if (refused) return;
    if (trialRefusal) { refuse(trialRefusal); return; }   // its replacement was refused while it was doubted
    if (!cfg.t && !code) { refused = true; status('This link has expired or was revoked. Open it again from TermTether.', true); failWaiting(); return; }
    if (idle && !waiting.length) return;   // the box closed an idle forward; the next request (or a return) reconnects
    idle = false;
    status('Disconnected — reconnecting…', true);
    schedule(2000);
  }
  // Requests still waiting when nothing will connect: each go() now answers with the error.
  function failWaiting() { waiting.splice(0).forEach(function (f) { f(); }); }
  var watch = linkWatch({
    ping: function (n) { try { if (dc && dc.readyState === 'open') dc.send(JSON.stringify({ type: 'ping', n: n })); } catch (e) {} },
    mark: function () { status('Reconnecting to your box…', true); },
    race: function () { start(); },
    drop: function () { lost(dc); },
    // The old link answered after all: call off a replacement, and send what waited.
    settle: function () {
      gen++; clearTimeout(retryTimer); retryTimer = null; busyTries = 0; trialRefusal = null;
      if (trial) { var t = trial; trial = null; closeLink(t); }
      status('');
      waiting.splice(0).forEach(function (f) { f(); });
    },
    setTimer: function (f, ms) { return setTimeout(f, ms); },
    clearTimer: function (t) { clearTimeout(t); },
  });
  // A request waits for a link, at most HOLD_MS: then fail() answers it (it was never sent) and the
  // page says so. A link that comes up first runs it (go), once; the timer then does nothing.
  // port (a fetch's): the app may abort while it waits. Then it is dropped like a timeout, but quietly:
  // nothing goes to the box, ever, and the worker is answered so its fetch handler ends. go() sets the
  // port's own handler once it sends.
  function hold(go, fail, port) {
    var done = false;
    var run = function () { if (done) return; done = true; clearTimeout(t); go(); };
    var drop = function () {
      var i = waiting.indexOf(run);
      if (done || i < 0) return false;
      done = true; clearTimeout(t); waiting.splice(i, 1); return true;
    };
    var t = setTimeout(function () {
      if (!drop()) return;
      fail();
      if (!refused) status('Could not reach your box, so that was not sent. Still trying to reconnect…', true);
    }, HOLD_MS);
    if (port) port.onmessage = function (e) { if (e.data && e.data.type === 'abort' && drop()) port.postMessage({ type: 'error', error: 'aborted' }); };
    waiting.push(run); wake();
  }
  // A request is waiting and nothing is connecting: start now.
  function wake() { if (!dc && !trial && !connecting && !retryTimer) { idle = false; start(); } }
  async function connect(g) {
    var off = function () { var e = new Error('called off'); e.abandoned = true; return e; };
    if (!mounted) status('Connecting to your box…');
    var ice = { iceServers: STUN };
    var rc = cfg.r && relayCapLive(cfg.r, Date.now() / 1000) ? cfg.r : '';
    if (rc) {
      try { var ir = await fetch('https://' + SIGNAL_HOST + '/ice?handle=' + encodeURIComponent(cfg.h), { cache: 'no-store', headers: { 'x-tt-relay': rc } }); if (ir.ok) ice = await ir.json(); } catch (e) {}
    }
    var cert = await certificate();
    if (g !== gen) throw off();
    var pc = new RTCPeerConnection({ iceServers: ice.iceServers || STUN, certificates: [cert] });
    var ch = pc.createDataChannel('fwd');
    ch.__pc = pc;
    trial = ch;
    var cands = [];
    pc.onicecandidate = function (e) { if (e.candidate) cands.push({ candidate: e.candidate.candidate, mid: e.candidate.sdpMid }); };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise(function (res) { if (pc.iceGatheringState === 'complete') return res(); var t = setTimeout(res, 1500); pc.addEventListener('icegatheringstatechange', function () { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } }); });
      if (trial !== ch) throw off();
      var nonce = crypto.randomUUID();
      // The same cap /ice already sends. No header when it is missing or inside its 30s expiry skew,
      // never an empty one. Signal CORS already allows the header
      // from a forwarded origin; this page does not decide whether the Worker requires it.
      var offerHeaders = { 'content-type': 'application/json' };
      if (rc) offerHeaders['x-tt-relay'] = rc;
      var r = await fetch('https://' + SIGNAL_HOST + '/offer?handle=' + encodeURIComponent(cfg.h), { method: 'POST', cache: 'no-store', headers: offerHeaders, body: JSON.stringify({ sdp: pc.localDescription.sdp, candidates: cands, nonce: nonce }) });
      var raw = await r.text().catch(function () { return ''; });
      if (trial !== ch) throw off();
      // Plain text, not JSON. Retrying cannot help: this origin cannot mint a cap. Stop, and say so.
      if (r.status === 401 && String(raw).trim() === 'relay cap required') {
        var capErr = new Error('Sign-in expired. Open the app again from TermTether\'s HTTP Forwarding panel.');
        capErr.fatal = true; throw capErr;
      }
      var ans = null; try { ans = JSON.parse(raw); } catch (e) {}
      if (!ans || !ans.sdp) throw new Error(r.status === 503 ? 'your box is offline' : 'no answer from your box');
      var why = await verifyBox(crypto.subtle, ans.identity, ans.sdp, nonce, cfg.k);
      if (why) { var err = new Error('box identity check failed (' + why + ')'); err.fatal = true; throw err; }
      await pc.setRemoteDescription({ type: 'answer', sdp: ans.sdp });
      for (var i = 0; i < (ans.candidates || []).length; i++) { try { await pc.addIceCandidate({ candidate: ans.candidates[i].candidate, sdpMid: ans.candidates[i].mid }); } catch (e) {} }
      if (trial !== ch) throw off();
    } catch (e) {
      if (trial === ch) trial = null;
      closeLink(ch);
      throw e;
    }
    ch.onopen = function () {
      // The code is spent the moment it is sent, whatever the answer: never send it twice.
      if (code) { var c = code; code = ''; ch.send(JSON.stringify({ type: 'redeem', code: c })); }
      else ch.send(JSON.stringify({ type: 'auth', token: cfg.t }));
    };
    ch.onmessage = function (e) { frameIn(ch, e.data); };
    ch.bufferedAmountLowThreshold = WS_BUF_HIGH;
    ch.onbufferedamountlow = function () { if (dc === ch) drainWait.splice(0).forEach(function (f) { f(); }); };
    ch.onclose = function () {
      if (ch === dc) { lost(ch); return; }
      trialGone(ch, 2000);
    };
    // Not signed in by TRIAL_OPEN_MS (ICE never completed, or the box never answered the auth): this
    // attempt is given up, or it would block every other one (start() waits while `trial` is set).
    setTimeout(function () { if (trial === ch) trialGone(ch, backoff, true); }, TRIAL_OPEN_MS);
  }
  // A link that never signed in. With nothing else up (or the one up in doubt), try again in `ms`.
  function trialGone(ch, ms, slow) {
    if (ch !== trial) return;
    trial = null; closeLink(ch);
    if (refused) return;
    if (!cfg.t && !code) { refused = true; status('This link has expired or was revoked. Open it again from TermTether.', true); failWaiting(); return; }
    if (!dc) status(slow ? 'Could not open a link to your box — retrying…' : 'Disconnected — reconnecting…', true);
    if (!dc || watch.doubting()) { schedule(ms); if (slow) backoff = Math.min(backoff * 2, 30000); }
  }
  var backoff = 1000, noAnswer = 0;
  // A label older than the last 64 retired ones never gets `gone`. Eight misses
  // of "no answer from your box" is the existing backoff (about a minute and a half), then stop.
  // `fatal` (a bad box signature, an expired sign-in) and a spent link do not count, and do not retry.
  var NO_ANSWER_LIMIT = 8;
  function giveUpNoAnswer() {
    status('Your box did not answer. Open the app again from the panel', true);
    failWaiting();
    var a = document.createElement('a');
    a.textContent = 'Retry'; a.href = '#';
    a.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      noAnswer = 0; backoff = 1000; start();
    });
    if (statusEl) statusEl.appendChild(a);
  }
  function schedule(ms) { clearTimeout(retryTimer); retryTimer = setTimeout(function () { retryTimer = null; start(); }, ms); }
  function start() {
    if (connecting || trial || refused) return;
    clearTimeout(retryTimer); retryTimer = null;
    connecting = true;
    var g = gen;
    connect(g).then(function () { connecting = false; }).catch(function (e) {
      connecting = false;
      if (e && e.abandoned) return;
      if (e && e.fatal) { status(e.message, true); if (!dc) failWaiting(); return; }
      if (dc && !watch.doubting()) return;   // the link we had answered meanwhile
      if (!cfg.t && !code) { status('This link has expired or was revoked. Open it again from TermTether.', true); failWaiting(); return; }
      var msg = (e && e.message) || 'could not connect';
      if (msg === 'no answer from your box' && ++noAnswer >= NO_ANSWER_LIMIT) { giveUpNoAnswer(); return; }
      status(msg + ' — retrying…', true);
      schedule(backoff); backoff = Math.min(backoff * 2, 30000);
    });
  }
  // Back in view (or resumed from a freeze, restored from the back/forward cache, or back on
  // the network): find out NOW whether the link works, in the background. A link the page believes in is
  // pinged; requests wait meanwhile. With no link, a reconnect starts at once instead of at the next
  // click (or the end of a backoff).
  function onReturn() {
    if (document.hidden || refused || !started) return;
    if (dc && ready) { if (canPing) watch.probe(); return; }
    if (!trial && !connecting) { idle = false; noAnswer = 0; backoff = 1000; start(); }
  }
  document.addEventListener('visibilitychange', onReturn);
  document.addEventListener('resume', onReturn);
  window.addEventListener('pageshow', function (e) { if (e && e.persisted) onReturn(); });
  window.addEventListener('online', onReturn);
  // In view, a request that has waited STALL_MS with nothing at all heard on the link asks the box too.
  setInterval(function () {
    if (!document.hidden && dc && ready && canPing && Object.keys(pending).length && Date.now() - heardAt > STALL_MS) watch.probe();
  }, STALL_MS / 2);
  // --- the service worker, checked against the pinned hash ----------------------------------------------
  var sw = swGuard(SW_SHA256);
  var started = false;   // start() has run: from then on the box may have answered, so no self-heal
  // A change of worker while the page runs: stop relaying, drop the credential (the new worker could
  // have served the app frame a page of its own, which can read this origin's storage) and unregister
  // every worker, so the next navigation loads from the network again.
  function swChanged(why) {
    refused = true; ready = false;
    if (healOnce()) return;
    tearDown(why);
  }
  // The first Open after a fwd deploy that changed sw.js. The origin still has the previous
  // worker, so the guard (rightly) refuses the new one in flight. When that happens BEFORE start() (no
  // app frame, no connection, the link's code not redeemed, nothing relayed) and the page was opened from
  // a fresh link, the page opens that link again itself, once: unregister every worker, drop the saved
  // login, put the link back in the URL and reload. A page with no link (a restored or reloaded tab on the
  // saved login) never heals: it tears down and needs a fresh Open, as the service-worker guard requires. The reload is
  // a first install from the network, the same path a manual reopen takes, and every check runs again.
  // The reload re-seeds the login from the link. The per-tab flag stops a loop: a second change before start() in the reloaded page
  // tears down. A load that starts cleanly clears it.
  function healOnce() {
    if (started || !code) return false;   // only a page opened from a fresh link: a link-less page on the saved login tears down
    try { if (sessionStorage.getItem(HEAL)) return false; sessionStorage.setItem(HEAL, '1'); } catch (e) { return false; }
    // Drop the saved login in the same task as the event, as tearDown does: the new worker's script has
    // already run. The link put back in the URL re-seeds it.
    try { localStorage.removeItem(STORE); } catch (e) {}
    status('The forwarding service worker was updated. Reloading once…', false);
    navigator.serviceWorker.getRegistrations().then(function (regs) { return Promise.all(regs.map(function (r) { return r.unregister(); })); }).then(function () {
      history.replaceState(null, '', location.pathname + location.search + openedHash);
      location.reload();
    }, function () { tearDown('updated'); });
    return true;
  }
  function tearDown(why) {
    Object.keys(pending).forEach(function (id) { pending[id].port.postMessage({ type: 'error', error: 'service worker changed' }); delete pending[id]; });
    wsh.closeAll();
    waiting.splice(0).forEach(function (f) { f(); });   // queued requests: each go() now refuses
    try { if (dc) dc.close(); } catch (e) {}
    if (trial) { var t = trial; trial = null; closeLink(t); }
    if (appFrame) { appFrame.remove(); appFrame = null; }
    try { localStorage.removeItem(STORE); } catch (e) {}
    navigator.serviceWorker.getRegistrations().then(function (regs) { return Promise.all(regs.map(function (r) { return r.unregister(); })); }).catch(function () {}).then(function () {
      status('The forwarding service worker changed while this page was open (' + why + '), and it is not the one TermTether pinned. Nothing more was relayed. Open the app again from TermTether.', true);
    });
  }
  // The page settles on its worker once one is active and nothing is installing or waiting. On a FIRST
  // install, the worker in flight is part of loading (sw.js was just checked). When the page
  // loaded with a worker already active, one in flight is a change, so it tears down instead of waiting.
  function settleWhenQuiet(reg) {
    var w = reg.installing || reg.waiting;
    if (w && sw.pending()) { swChanged('updated'); return; }
    if (w) { w.addEventListener('statechange', function () { settleWhenQuiet(reg); }); return; }
    if (reg.active) sw.settle();
  }
  var hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (sw.controllerChange(hadController)) swChanged('replaced');
    hadController = !!navigator.serviceWorker.controller;
  });
  async function checkSw() {
    var r = await fetch('/__ttfwd/sw.js', { cache: 'no-store', credentials: 'omit' });
    if (!r.ok) throw new Error('sw.js: HTTP ' + r.status);
    return bytesHex(new Uint8Array(await crypto.subtle.digest('SHA-256', await r.arrayBuffer())));
  }
  checkSw().then(function (hex) {
    if (sw.checked(hex)) {
      // Not what this page pins. Nothing was registered by this load; remove what an earlier one left.
      navigator.serviceWorker.getRegistrations().then(function (regs) { regs.forEach(function (r) { r.unregister(); }); }).catch(function () {});
      status('The forwarding service worker this site served is not the one TermTether pinned, so nothing was relayed. Reload to try again.', true);
      return;
    }
    // Was a worker already active for this scope before this load registered anything?
    // If loadedWith() cannot tell, fail closed: treat it as a worker that was already there.
    var had = null, regStuck = false;
    return navigator.serviceWorker.getRegistration('/').then(function (r) { had = r || null; sw.loadedWith(!!(had && had.active)); }, function () { sw.loadedWith(true); })
      .then(function () {
        var reg = navigator.serviceWorker.register('/__ttfwd/sw.js', { scope: '/' });
        // On a restored tab register() was seen to hang with update() (the same stuck update job),
        // while the registration already in place answered. A page loaded with an active worker
        // waits UPDATE_WAIT_MS for register(), then goes on with that registration: the same scope and
        // worker, and every check below still runs on it.
        if (!(had && had.active)) return reg;
        return Promise.race([reg, new Promise(function (res) { setTimeout(function () { regStuck = true; res(had); }, UPDATE_WAIT_MS); })]);
      }).then(function (reg) {
      reg.addEventListener('updatefound', function () { if (sw.updateFound()) swChanged('updated'); });
      // register() on an existing registration resolves at once; the browser's own update
      // check runs later and could find a rotated sw.js only after start(). Run that check now, so a
      // rotation is seen before anything connects (and can self-heal). A failed check changes nothing:
      // the browser's later update still trips the guard.
      // On a tab the browser restored (discarded in the background, reopened), this update()
      // (and register(), above) was seen never to settle, and the page waited on it for good: no status,
      // no connect, no app. Only then (register() did not settle either: the same stuck job) does a check
      // that has not finished in UPDATE_WAIT_MS count as a failed one (above): it changes nothing. When
      // register() answered, the job queue works, and the check is waited for in full, however slow, as
      // a rotated sw.js must be seen before start() to heal.
      var check = sw.existing && typeof reg.update === 'function' ? Promise.resolve().then(function () { return reg.update(); }).catch(function () {}) : Promise.resolve();
      var upd = regStuck ? Promise.race([check, new Promise(function (res) { setTimeout(res, UPDATE_WAIT_MS); })]) : check;
      return upd.then(function () { return navigator.serviceWorker.ready; }).then(function () { settleWhenQuiet(reg); });
    }).then(function () {
      if (sw.failed) return;
      started = true;
      try { sessionStorage.removeItem(HEAL); } catch (e) {}
      start();
    }, function (e) {   // torn down while loading -> never connect
      status('Could not start the forwarding service worker: ' + ((e && e.message) || e), true);
    });
  }, function (e) {
    status('Could not check the forwarding service worker: ' + ((e && e.message) || e), true);
  });
})();
