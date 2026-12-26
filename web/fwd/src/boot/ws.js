// TermTether port-forwarding WebSocket shim. Pinned alongside fwd.js and sw.js.
//
// A browser never routes `new WebSocket()` through a service worker: it goes straight to the network,
// where the forwarding Worker has nothing to answer it with. So a forwarded app that needs a WebSocket
// (Cockpit runs its whole UI over `wss://<origin>/cockpit/socket`) could not connect. The box injects this
// file into the app's navigated HTML (container/mobilebar/fwd-shim.mjs), right after `<head>`, with an
// `integrity` built from the box's OWN pin — so infra serving other bytes gets it refused by the browser.
//
// It replaces `window.WebSocket`. A URL whose host is this page's own host (ws: or wss:; http(s): is
// mapped the way the WebSocket constructor maps it) gets a TTWebSocket: the same API, carried to the
// top-level bootstrap page (fwd.js) over a MessageChannel, which relays it over the forward's data
// channel to the box; the box opens the real socket to the app with the app's own Origin and its
// box-side cookie jar. Any other URL goes to the browser's own WebSocket, unchanged.
//
// Messages to the top page: `top.postMessage({type:'tt-fwd-ws', path, protocols}, location.origin, [port])`
// — targeted at this origin, so a top page of another origin never receives it; fwd.js in turn accepts
// it only from this origin. The port then carries:
//   shim -> page   {type:'send', data:string|ArrayBuffer|Blob, bin}  /  {type:'close', code?, reason?}
//                  / {type:'gone'}  /  {type:'pong'}
//   page -> shim   {type:'open', protocol} / {type:'msg', data:ArrayBuffer, bin} / {type:'sent', n}
//                  / {type:'error'} / {type:'close', code, reason}  /  {type:'ping'}
//
// A browser closes a document's sockets when the document goes (navigation, unload). The top page
// outlives the app's frame, so this does the same on `pagehide`: every live socket is reported 'gone'
// and the page closes it at the box (1001). Without it each socket of a page the app navigated away
// from would keep one of the box's 16 slots until the tab is reloaded. A page restored from the
// back/forward cache then sees those sockets dropped (error, close 1006) and reconnects as from any drop.
// 'ping' (the page's liveness check, for a document that went without a pagehide) is answered in any state.
//
// Known limits:
//   * WebSockets opened from a Worker (dedicated, shared or service) are not covered: this shim runs in
//     documents only. Such a socket fails as it does without the shim.
//   * An app whose CSP `script-src` does not allow 'self' (nonce-only, or 'strict-dynamic') blocks this
//     script; its WebSockets then fail as they do without the shim.
//   * `extensions` is always '' (the box asks the app for no permessage-deflate), and `bufferedAmount`
//     counts what has not yet been handed to the data channel.
(function () {
  'use strict';
  var CONNECTING = 0, OPEN = 1, CLOSING = 2, CLOSED = 3;
  var SUBPROTO_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/;
  var PATH_RE = /^\/[\x21-\x7e]{0,8191}$/;

  function domErr(win, msg, name) {
    try { return new win.DOMException(msg, name); } catch (e) { var er = new Error(msg); er.name = name; return er; }
  }
  // The WebSocket constructor's URL rules (WHATWG), and whether the socket is ours to carry.
  // -> { href, ours, path } ; throws a SyntaxError DOMException like the real constructor.
  function target(win, url, loc) {
    var u;
    try { u = new win.URL(String(url), loc.href); } catch (e) { throw domErr(win, "Failed to construct 'WebSocket': The URL '" + url + "' is invalid.", 'SyntaxError'); }
    if (u.protocol === 'http:') u.protocol = 'ws:';
    else if (u.protocol === 'https:') u.protocol = 'wss:';
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') throw domErr(win, "Failed to construct 'WebSocket': The URL's scheme must be either 'http', 'https', 'ws', or 'wss'.", 'SyntaxError');
    if (u.hash) throw domErr(win, "Failed to construct 'WebSocket': The URL contains a fragment identifier.", 'SyntaxError');
    var path = u.pathname + u.search;
    return { href: u.href, ours: u.host === loc.host && PATH_RE.test(path), path: path };
  }
  // The constructor's subprotocol rules: tokens, no duplicates. -> array ; throws SyntaxError.
  function protocolsOf(win, p) {
    var a = p === undefined ? [] : (typeof p === 'string' ? [p] : Array.prototype.slice.call(p));
    for (var i = 0; i < a.length; i++) {
      a[i] = String(a[i]);
      if (!SUBPROTO_RE.test(a[i]) || a.indexOf(a[i]) !== i) throw domErr(win, "Failed to construct 'WebSocket': The subprotocol '" + a[i] + "' is invalid or duplicated.", 'SyntaxError');
    }
    return a;
  }
  function utf8Len(s) { return new TextEncoder().encode(s).length; }

  function install(win) {
    if (!win || win.__ttFwdWs) return false;
    var Native = win.WebSocket;
    var top = null;
    try { top = win.top; } catch (e) { top = null; }
    // Not inside the forwarding bootstrap (no top page to carry it): leave the browser's own.
    if (!Native || !top || top === win || !win.MessageChannel || !win.EventTarget) { win.__ttFwdWs = { installed: false }; return false; }
    var S = new WeakMap();   // TTWebSocket -> its state
    var live = new Set();    // the state of every socket not yet CLOSED
    var hidden = [];         // sockets ended by pagehide, told on a back/forward-cache restore

    class TTWebSocket extends win.EventTarget {
      constructor(href, protocols, path) {
        super();
        var self = this;
        var st = { url: href, state: CONNECTING, protocol: '', binaryType: 'blob', buffered: 0, handlers: {}, port: null, origin: new win.URL(href).origin, ws: this };
        S.set(this, st);
        live.add(st);
        ['open', 'message', 'error', 'close'].forEach(function (t) {
          self.addEventListener(t, function (ev) { var h = st.handlers[t]; if (typeof h === 'function') h.call(self, ev); });
        });
        var ch = new win.MessageChannel();
        st.port = ch.port1;
        ch.port1.onmessage = function (e) { onPage(self, st, e.data || {}); };
        top.postMessage({ type: 'tt-fwd-ws', path: path, protocols: protocols }, win.location.origin, [ch.port2]);
      }
      get url() { return S.get(this).url; }
      get readyState() { return S.get(this).state; }
      get protocol() { return S.get(this).protocol; }
      get extensions() { return ''; }
      get bufferedAmount() { return S.get(this).buffered; }
      get binaryType() { return S.get(this).binaryType; }
      set binaryType(v) { if (v === 'blob' || v === 'arraybuffer') S.get(this).binaryType = v; }
      send(data) {
        var st = S.get(this);
        if (st.state === CONNECTING) throw domErr(win, "Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.", 'InvalidStateError');
        var msg, n, transfer = [];
        if (typeof data === 'string') { msg = { type: 'send', data: data, bin: false }; n = utf8Len(data); }
        else if (data instanceof win.ArrayBuffer) { var c = data.slice(0); msg = { type: 'send', data: c, bin: true }; n = c.byteLength; transfer = [c]; }
        else if (win.ArrayBuffer.isView(data)) { var v = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice(); msg = { type: 'send', data: v.buffer, bin: true }; n = v.byteLength; transfer = [v.buffer]; }
        else if (win.Blob && data instanceof win.Blob) { msg = { type: 'send', data: data, bin: true }; n = data.size; }
        else { var s = String(data); msg = { type: 'send', data: s, bin: false }; n = utf8Len(s); }
        st.buffered += n;
        // CLOSING or CLOSED: the API counts it in bufferedAmount and sends nothing.
        if (st.state !== OPEN) return;
        st.port.postMessage(msg, transfer);
      }
      close(code, reason) {
        var st = S.get(this);
        if (code !== undefined) {
          code = Number(code);
          if (!(code === 1000 || (code >= 3000 && code <= 4999)) || Math.floor(code) !== code) throw domErr(win, "Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999.", 'InvalidAccessError');
        }
        if (reason !== undefined) {
          reason = String(reason);
          if (utf8Len(reason) > 123) throw domErr(win, "Failed to execute 'close' on 'WebSocket': The close reason must not be greater than 123 UTF-8 bytes.", 'SyntaxError');
        }
        if (st.state === CLOSING || st.state === CLOSED) return;
        st.state = CLOSING;
        var m = { type: 'close' };
        if (code !== undefined) m.code = code;
        if (reason !== undefined) m.reason = reason;
        st.port.postMessage(m);
      }
    }
    ['open', 'message', 'error', 'close'].forEach(function (t) {
      Object.defineProperty(TTWebSocket.prototype, 'on' + t, {
        get: function () { var h = S.get(this).handlers[t]; return typeof h === 'function' ? h : null; },
        set: function (f) { S.get(this).handlers[t] = typeof f === 'function' ? f : null; },
        configurable: true, enumerable: true,
      });
    });
    var CONSTS = { CONNECTING: CONNECTING, OPEN: OPEN, CLOSING: CLOSING, CLOSED: CLOSED };
    Object.keys(CONSTS).forEach(function (k) {
      Object.defineProperty(TTWebSocket, k, { value: CONSTS[k], enumerable: true });
      Object.defineProperty(TTWebSocket.prototype, k, { value: CONSTS[k], enumerable: true });
    });

    function onPage(ws, st, d) {
      if (d.type === 'ping') { try { st.port.postMessage({ type: 'pong' }); } catch (e) {} return; }
      if (d.type === 'open') {
        if (st.state !== CONNECTING) return;
        st.state = OPEN; st.protocol = String(d.protocol || '');
        ws.dispatchEvent(new win.Event('open'));
      } else if (d.type === 'msg') {
        if (st.state !== OPEN) return;   // after close(): the API delivers no more messages
        var data;
        if (!d.bin) data = new TextDecoder().decode(d.data);
        else data = st.binaryType === 'arraybuffer' ? d.data : new win.Blob([d.data]);
        ws.dispatchEvent(new win.MessageEvent('message', { data: data, origin: st.origin }));
      } else if (d.type === 'sent') {
        st.buffered = Math.max(0, st.buffered - (Number(d.n) || 0));
      } else if (d.type === 'error') {
        if (st.state === CLOSED) return;
        ws.dispatchEvent(new win.Event('error'));
      } else if (d.type === 'close') {
        if (st.state === CLOSED) return;
        st.state = CLOSED; live.delete(st);
        try { st.port.close(); } catch (e) {}
        var code = Number(d.code) || 1006;
        ws.dispatchEvent(new win.CloseEvent('close', { code: code, reason: String(d.reason || ''), wasClean: code !== 1006 }));
      }
    }

    // The replacement constructor: ours for this host, the browser's own for everything else.
    function WebSocket(url, protocols) {
      if (!new.target) throw new TypeError("Failed to construct 'WebSocket': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
      var t = target(win, url, win.location);
      if (!t.ours) return protocols === undefined ? new Native(url) : new Native(url, protocols);
      return new TTWebSocket(t.href, protocolsOf(win, protocols), t.path);
    }
    Object.keys(CONSTS).forEach(function (k) { Object.defineProperty(WebSocket, k, { value: CONSTS[k], enumerable: true }); });
    WebSocket.prototype = TTWebSocket.prototype;
    // `x instanceof WebSocket` holds for both kinds the constructor hands out.
    Object.defineProperty(WebSocket, Symbol.hasInstance, { value: function (x) { return x instanceof TTWebSocket || x instanceof Native; } });
    Object.defineProperty(win, 'WebSocket', { value: WebSocket, writable: true, configurable: true });
    // This document is going: end its sockets at the box, as a browser would. No events now (nobody is
    // left to hear them); a page that comes back from the back/forward cache hears error + close 1006.
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('pagehide', function (e) {
        live.forEach(function (st) {
          st.state = CLOSED;
          try { st.port.postMessage({ type: 'gone' }); } catch (er) {}
          try { st.port.close(); } catch (er) {}
          if (e && e.persisted) hidden.push(st);   // only a cached page can come back
        });
        live.clear();
      });
      win.addEventListener('pageshow', function (e) {
        if (!e || !e.persisted) return;
        hidden.splice(0).forEach(function (st) {
          st.ws.dispatchEvent(new win.Event('error'));
          st.ws.dispatchEvent(new win.CloseEvent('close', { code: 1006, reason: '', wasClean: false }));
        });
      });
    }
    win.__ttFwdWs = { installed: true };
    return true;
  }

  // Tests load this with __TT_FWD_TEST set and drive install() on a fake window themselves.
  if (typeof self !== 'undefined' && self.__TT_FWD_TEST) { self.__ttFwdWsApi = { install: install, target: target, protocolsOf: protocolsOf }; return; }
  // Tell the worker which page owns this frame, then drop `__ttown` so the app does not see it.
  // If there is no controller yet, leave the marker: the worker can still read it off the client URL.
  var ownerId = '';
  try {
    var loc = window.location, tm = /(?:^|[?&])__ttown=([^&]*)/.exec(loc.search || '');
    if (tm && tm[1]) ownerId = decodeURIComponent(tm[1]);
    if (tm && tm[1] && navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'tt-fwd-frame', owner: ownerId });
      var search = loc.search.replace(/([?&])__ttown=[^&]*(&|$)/g, function (_, sep, tail) { return tail ? sep : ''; });
      if (search === '?') search = '';
      window.history.replaceState(null, '', loc.pathname + search + loc.hash);
    }
  } catch (e) {}
  // A restarted worker has forgotten which page owns this frame, and asks (sw.js askOwner).
  // The answer: the owner this document loaded with, else the one its top page (the forwarding page,
  // same origin) learned for itself (fwd.js __ttFwdOwner), as a frame the app navigated has no marker.
  try {
    if (navigator.serviceWorker && window.top !== window) {
      navigator.serviceWorker.addEventListener('message', function (e) {
        var d = e.data, port = e.ports && e.ports[0];
        if (!d || d.type !== 'tt-fwd-owner?' || !port) return;
        var id = ownerId;
        if (!id) { try { id = String(window.top.__ttFwdOwner || ''); } catch (er) { id = ''; } }
        try { port.postMessage({ type: 'tt-fwd-owner', owner: id }); } catch (er) {}
      });
      navigator.serviceWorker.startMessages();
    }
  } catch (e) {}
  if (typeof window !== 'undefined') install(window);
})();
