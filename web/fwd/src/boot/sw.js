// TermTether port-forwarding service worker. Pinned alongside fwd.js.
//
// Every same-origin request the forwarded app makes (its frame's navigation, scripts, XHR, fetch, SSE)
// is handed to a top-level bootstrap page on this origin, which carries it to the box over WebRTC and
// streams the answer back through a MessageChannel. Two things are deliberately NOT intercepted:
//   * `/__ttfwd/*` — the bootstrap's own files, always from the network, so infra's pinned bytes are
//     what runs (and what the box checks);
//   * a TOP-LEVEL navigation — that always loads the bootstrap, which then frames the app at the same
//     path. That is what keeps a reload, a bookmark or a link the app opens in a new tab working.
// The service worker holds no credential and no state: which box, and the token, live in the page.
//
// Each request carries `ctx`: `nav` (the app's own frame navigating) and `sameRef` (its
// referrer is this origin). The box keeps the app's cookies and attaches them SameSite=Lax-style from
// these: a cross-site page can aim a frame navigation (a form POST into an iframe) at this origin, and
// that must not ride the app's session. `nav` also tells the box where to inject the WebSocket shim.
'use strict';
// 101 is not listed: a status outside 200..599 is already turned into 502, so a 101 entry never matches.
// 204/205/304 and HEAD are the null-body responses the stream must not write.
var NULL_BODY = { 204: 1, 205: 1, 304: 1 };

function intercepts(url, req, origin) {
  if (url.origin !== origin) return false;
  if (url.pathname.indexOf('/__ttfwd/') === 0) return false;
  if (req.mode === 'navigate' && req.destination === 'document') return false;
  return true;
}
// The box already dropped hop-by-hop and cookie headers; this only keeps one malformed name or value
// from turning the whole response into a network error.
function safeHeaders(h) {
  var out = new Headers();
  Object.keys(h || {}).forEach(function (k) { try { out.append(k, String(h[k])); } catch (e) { /* skip it */ } });
  return out;
}
// What the box is told about a request (see container/mobilebar/fwd-relay.mjs cookieAllowed).
// Booleans only. A referrer that is missing, 'about:client' or unparsable is not this origin.
function ctxFor(req, origin) {
  var ref = '';
  try { ref = req.referrer ? new URL(req.referrer).origin : ''; } catch (e) { ref = ''; }
  return { nav: req.mode === 'navigate', sameRef: !!ref && ref === origin };
}
self.__ttFwdSw = { intercepts: intercepts, safeHeaders: safeHeaders, ctxFor: ctxFor };
if (typeof self.addEventListener === 'function' && !self.__TT_FWD_TEST) {
  self.addEventListener('install', function () { self.skipWaiting(); });
  self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
  self.addEventListener('message', onSwMessage);
  self.addEventListener('fetch', function (e) {
    var url = new URL(e.request.url);
    if (!intercepts(url, e.request, self.location.origin)) return;
    e.respondWith(relay(e.request, url, { clientId: e.clientId || '', resultingClientId: e.resultingClientId || '', replacesClientId: e.replacesClientId || '' }));
  });
}

// Which top-level page owns a nested frame. Tabs on one origin share this worker, and nothing in the
// Clients API names a frame's parent, so the page puts its own client id in the frame URL (`__ttown`).
// Focus is not a tie-break: a focused tab is often the wrong one (and a background tab's `refused`
// or token must not answer the other). A single top-level page is unambiguous. Two or more, with no
// owner, fail closed (503) instead of guessing.
var frameOwner = Object.create(null); // nested client id -> owning top-level client id
var OWNER_RE = /(?:^|[?&])__ttown=([^&]*)/;

function ownerFromUrl(u) {
  var m; try { m = OWNER_RE.exec(u && u.search || ''); } catch (e) { return ''; }
  if (!m || !m[1]) return '';
  var id; try { id = decodeURIComponent(m[1]); } catch (e) { return ''; }
  return id && id.length <= 128 ? id : '';
}
function stripOwner(path) {
  return String(path || '').replace(/([?&])__ttown=[^&]*(&|$)/g, function (_, sep, tail) { return tail ? sep : ''; }).replace(/\?$/, '');
}
function onSwMessage(e) {
  var d = e.data || {};
  var port = e.ports && e.ports[0];
  if (d.type === 'tt-fwd-id' && e.source && port) {
    try { port.postMessage({ type: 'tt-fwd-id', id: e.source.id }); } catch (err) {}
    return;
  }
  // The frame (ws.js) reports the owner it loaded with, then drops the marker from its own URL.
  // Only a nested frame may claim an owner. A top-level page posting this must not retarget a tab.
  if (d.type === 'tt-fwd-frame' && e.source && e.source.frameType && e.source.frameType !== 'top-level' && typeof d.owner === 'string' && d.owner && d.owner.length <= 128) frameOwner[e.source.id] = d.owner;
}
// The browser stops an idle worker, and a restarted one has an empty frameOwner. A frame whose
// marker is long gone from its URL (ws.js drops it) would then be unroutable with two tabs open (503). So
// ask the frame: ws.js answers with the owner it loaded with, or its top page's id. Only a NESTED frame is
// asked, as only one may claim an owner above; its answer is worth what tt-fwd-frame's is.
var ASK_OWNER_MS = 1000;
function askOwner(client, wait) {
  if (!client || !client.frameType || client.frameType === 'top-level' || typeof client.postMessage !== 'function') return Promise.resolve('');
  return new Promise(function (resolve) {
    var done = false, ch = null;
    // Answered or not, the port is closed: a frame that never answers does not hold it open.
    var finish = function (v) { if (done) return; done = true; try { if (ch) ch.port1.close(); } catch (er) {} resolve(v); };
    try {
      ch = new MessageChannel();
      ch.port1.onmessage = function (e) {
        var d = e.data || {};
        finish(d.type === 'tt-fwd-owner' && typeof d.owner === 'string' && d.owner && d.owner.length <= 128 ? d.owner : '');
      };
      setTimeout(function () { finish(''); }, wait == null ? ASK_OWNER_MS : wait);
      client.postMessage({ type: 'tt-fwd-owner?' }, [ch.port2]);
    } catch (e) { finish(''); }
  });
}
function rememberFrame(meta, owner, tops) {
  var top = Object.create(null), i;
  for (i = 0; i < tops.length; i++) top[tops[i].id] = 1;
  function keep(id) { if (id && id !== owner && !top[id]) frameOwner[id] = owner; }
  keep(meta.clientId); keep(meta.resultingClientId); keep(meta.replacesClientId);
}

async function pickBootstrap(url, meta) {
  var all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  var tops = all.filter(function (c) { return c.frameType === 'top-level'; });
  meta = meta || {};
  var owner = url ? ownerFromUrl(url) : '';
  if (!owner && meta.clientId && frameOwner[meta.clientId]) owner = frameOwner[meta.clientId];
  if (!owner && meta.replacesClientId && frameOwner[meta.replacesClientId]) owner = frameOwner[meta.replacesClientId];
  if (!owner && meta.clientId && self.clients && typeof self.clients.get === 'function') {
    try {
      var cl = await self.clients.get(meta.clientId);
      if (cl && cl.url) owner = ownerFromUrl(new URL(cl.url));
      if (!owner && tops.length > 1) owner = await askOwner(cl);
    } catch (e) {}
  }
  if (owner) {
    var hit = null, j;
    for (j = 0; j < tops.length; j++) if (tops[j].id === owner) { hit = tops[j]; break; }
    if (!hit) return null;
    rememberFrame(meta, owner, tops);
    return hit;
  }
  return tops.length === 1 ? tops[0] : null;
}

async function relay(req, url, meta) {
  var client = await pickBootstrap(url, meta);
  if (!client) return new Response('TermTether: no forwarding page is open for this app.\n', { status: 503, headers: { 'content-type': 'text/plain' } });
  var headers = {};
  req.headers.forEach(function (v, k) { headers[k] = v; });
  // The body goes to the page as a Blob, not bytes: the page reads it slice by slice as the box grants
  // credit (fwd-relay.mjs), so a large upload is never copied into memory here or there as a whole.
  // (A browser keeps a large Blob on disk.)
  var body = (req.method === 'GET' || req.method === 'HEAD') ? null : await req.blob();
  var ch = new MessageChannel();
  var path = stripOwner(url.pathname + url.search);
  var msg = { type: 'tt-fwd-fetch', req: { method: req.method, path: path, headers: headers, body: body, ctx: ctxFor(req, self.location.origin) } };
  client.postMessage(msg, [ch.port2]);
  // The app cancelled the request (AbortController, navigation): tell the page, which tells the box,
  // which destroys the upstream request — mid-upload included.
  try { if (req.signal) req.signal.addEventListener('abort', function () { try { ch.port1.postMessage({ type: 'abort' }); } catch (e) {} }); } catch (e) {}
  return new Promise(function (resolve) {
    var ctl = null, done = false;
    var stream = null;
    ch.port1.onmessage = function (e) {
      var d = e.data || {};
      if (d.type === 'head') {
        var st = d.status >= 200 && d.status <= 599 ? d.status : 502;
        if (NULL_BODY[st] || req.method === 'HEAD') { resolve(new Response(null, { status: st, headers: safeHeaders(d.headers) })); done = true; ch.port1.close(); return; }
        stream = new ReadableStream({
          start: function (c) { ctl = c; },
          cancel: function () { if (!done) { done = true; try { ch.port1.postMessage({ type: 'abort' }); } catch (er) {} ch.port1.close(); } },
        });
        resolve(new Response(stream, { status: st, headers: safeHeaders(d.headers) }));
      } else if (d.type === 'chunk' && ctl) {
        try { ctl.enqueue(new Uint8Array(d.data)); } catch (er) { /* reader gone */ }
      } else if (d.type === 'end') {
        done = true; if (ctl) { try { ctl.close(); } catch (er) {} } ch.port1.close();
      } else if (d.type === 'error') {
        done = true;
        if (ctl) { try { ctl.error(new Error(d.error)); } catch (er) {} }
        else resolve(new Response('TermTether: ' + (d.error || 'request failed') + '\n', { status: 502, headers: { 'content-type': 'text/plain' } }));
        ch.port1.close();
      }
    };
  });
}
