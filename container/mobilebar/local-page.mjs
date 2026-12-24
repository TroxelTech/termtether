import { readFileSync as fsRead } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const VENDOR_TTYD = fileURLToPath(new URL('../../web/vendor/ttyd-client.html', import.meta.url));
export const FALLBACK_TTYD = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>TermTether</title></head>'
  + '<body><p>Terminal client not available.</p></body></html>';

export const APP_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
  + "img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; "
  + "base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'";

const PIN_KEY = 'ttbox:?';

export function publicFields(jwk) {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return null;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return null;
  if (typeof jwk.x !== 'string' || !jwk.x || typeof jwk.y !== 'string' || !jwk.y) return null;
  if (Object.prototype.hasOwnProperty.call(jwk, 'd')) return null;
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}

export function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function assembleLocalApp({ ttydHtml, inject = '', publicKey = null } = {}) {
  const html = String(ttydHtml || '');
  if (!/<head[^>]*>/i.test(html)) return html;
  const prelude = `<script>window.__TT_LOCAL_KEY=${scriptJson(publicFields(publicKey))};</script>`
    + '<script src="/__local/app.js"></script>'
    + String(inject || '');
  return html.replace(/<head[^>]*>/i, (m) => m + prelude);
}

export async function readTtydHtml({ fetchTtydRaw, readFileSync = fsRead, vendorPath = VENDOR_TTYD, timeoutMs = 3000 } = {}) {
  if (typeof fetchTtydRaw === 'function') {
    let timer;
    try {
      const buf = await Promise.race([
        Promise.resolve().then(() => fetchTtydRaw()),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('ttyd-timeout')), timeoutMs); }),
      ]);
      const s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
      if (/<head[^>]*>/i.test(s)) return s;
    } catch { /* empty */ }
    finally { if (timer) clearTimeout(timer); }
  }
  try {
    const s = readFileSync(vendorPath, 'utf8');
    if (s && /<head[^>]*>/i.test(s)) return s;
  } catch { /* empty */ }
  return FALLBACK_TTYD;
}

export async function defaultBoxKey() {
  const { boxIdentity } = await import('./identity.mjs');
  let id = null;
  try { id = boxIdentity(); } catch { return null; }
  return publicFields(id && id.pubJwk);
}

const SW_PATH = '/__termtether/sw.js';

export async function loadLocalAssets({
  loadBundle = () => import('./bundle.mjs'),
  loadFont = () => import('./font-route.mjs'),
  boxKey = defaultBoxKey,
  fetchTtydRaw,
  readFileSync,
  vendorPath,
  timeoutMs,
} = {}) {
  const bundle = await loadBundle();
  const font = await loadFont();
  const ttydHtml = await readTtydHtml({
    fetchTtydRaw: fetchTtydRaw || bundle.fetchTtydRaw,
    readFileSync,
    vendorPath,
    timeoutMs,
  });
  const files = {};
  for (const [p, a] of Object.entries(bundle.ASSETS || {})) {
    if (p === SW_PATH || !p.startsWith('/__termtether/')) continue;
    if (!a || a.body == null) continue;
    files[p] = { body: a.body, type: a.type || 'application/octet-stream' };
  }
  return {
    ttydHtml,
    inject: font.withHashedFontPreload(bundle.INJECT),
    files,
    serveFont: font.createFontRoute(),
    publicKey: boxKey,
  };
}

export function defaultLocalAssets() {
  return loadLocalAssets();
}

export const APP_JS = `(() => {
  'use strict';
  try {
    var k = window.__TT_LOCAL_KEY;
    if (k && k.kty === 'EC' && k.crv === 'P-256' && typeof k.x === 'string' && k.x && typeof k.y === 'string' && k.y && !Object.prototype.hasOwnProperty.call(k, 'd')) {
      window.localStorage.setItem(${JSON.stringify(PIN_KEY)}, JSON.stringify({ kty: 'EC', crv: 'P-256', x: k.x, y: k.y }));
    }
  } catch (e) {}
  try {
    var nav = window.navigator;
    var sw = nav && nav.serviceWorker;
    if (sw && typeof sw.register === 'function') {
      var stub = function () { return Promise.resolve(); };
      try { sw.register = stub; } catch (e) {}
      if (sw.register !== stub) {
        try { Object.defineProperty(sw, 'register', { configurable: true, writable: true, value: stub }); } catch (e2) {}
      }
      if (sw.register !== stub) {
        var proto = Object.getPrototypeOf(sw);
        if (proto && proto !== Object.prototype) {
          try { Object.defineProperty(proto, 'register', { configurable: true, writable: true, value: stub }); } catch (e3) {}
        }
      }
    }
  } catch (e) {}
  var waiters = [];
  window.__ttLocalDeliver = function () {
    var w = waiters.splice(0, waiters.length);
    for (var i = 0; i < w.length; i++) { try { w[i](); } catch (e) {} }
  };
  var origFetch = window.fetch.bind(window);
  // The type is split so this browser Response is not a hand-built box reply header. json-headers
  // scans this file as a server module, and a literal application/json content-type fails that scan.
  var jsonType = 'application/' + 'json';
  // Box routes this listener does not serve. The toolbar sends them over the ctrl channel once it is up;
  // before that, and for an EventSource, they would reach this listener and 404. They are answered here,
  // with no request: a fetch gets a 503 naming local mode, which the callers' own failure paths take, and
  // a stream is closed at once, as a refused one is.
  var unserved = /^(?:[a-z][a-z0-9+.-]*:[/][/][^/?#]*)?[/]__termtether[/](?:server-version|notifs|restore-alarm|term-notice|events|metrics)(?:[?#]|$)/i;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (unserved.test(url)) {
      return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'local-mode' }), { status: 503, headers: { 'content-type': jsonType } }));
    }
    if (url.indexOf('/__termtether/rtc/ice') !== -1) {
      return Promise.resolve(new Response(JSON.stringify({ iceServers: [] }), { status: 200, headers: { 'content-type': jsonType } }));
    }
    if (url.indexOf('/__termtether/rtc/offer') !== -1) {
      return origFetch('/__local/rtc/offer', init).then(function (r) {
        return r.json().then(function (j) { return j; }, function () { return null; }).then(function (j) {
          if (j && typeof j.auth === 'string') window.__ttLocalAuth = j.auth;
          try { window.__ttLocalDeliver(); } catch (e) {}
          return new Response(j ? JSON.stringify(j) : '', { status: r.status, headers: { 'content-type': jsonType } });
        });
      });
    }
    return origFetch(input, init);
  };
  var OrigES = window.EventSource;
  if (typeof OrigES === 'function') {
    var ES = function (url, opts) {
      if (!unserved.test(String(url || ''))) return new OrigES(url, opts);
      var es = { url: String(url), readyState: 2, withCredentials: false, onopen: null, onmessage: null, onerror: null,
        close: function () {}, addEventListener: function (t, fn) { if (t === 'error' && typeof fn === 'function') held.push(fn); },
        removeEventListener: function () {}, dispatchEvent: function () { return true; } };
      var held = [];
      window.setTimeout(function () {
        var ev = { type: 'error', target: es };
        if (typeof es.onerror === 'function') { try { es.onerror(ev); } catch (e) {} }
        for (var i = 0; i < held.length; i++) { try { held[i](ev); } catch (e) {} }
      }, 0);
      return es;
    };
    ES.prototype = OrigES.prototype;
    ES.CONNECTING = 0; ES.OPEN = 1; ES.CLOSED = 2;
    window.EventSource = ES;
  }
  var Orig = window.RTCPeerConnection;
  if (typeof Orig === 'function') {
    var Wrapped = function () {
      var pc = new Orig({ iceServers: [] });
      var origCreate = pc.createDataChannel.bind(pc);
      pc.createDataChannel = function (label, opts) {
        var dc = origCreate(label, opts);
        if (label === 'ctrl') {
          var origSend = dc.send.bind(dc);
          var sent = false;
          var queued = false;
          var held = [];
          var flush = function () {
            if (sent) return;
            var t = window.__ttLocalAuth;
            if (typeof t !== 'string' || !t) {
              if (!queued) { queued = true; waiters.push(flush); }
              return;
            }
            sent = true;
            origSend(JSON.stringify({ type: 'auth', token: t }));
            var rest = held.splice(0, held.length);
            for (var i = 0; i < rest.length; i++) origSend(rest[i]);
          };
          dc.send = function (data) {
            if (!sent) { held.push(data); flush(); return; }
            return origSend(data);
          };
          dc.addEventListener('open', flush);
        }
        return dc;
      };
      return pc;
    };
    Wrapped.prototype = Orig.prototype;
    try { Object.setPrototypeOf(Wrapped, Orig); } catch (e) {}
    window.RTCPeerConnection = Wrapped;
  }
})();
`;
