/* termtether service worker: PWA install, Web Push, and the TRUSTED BOOT CACHE.
 *
 * The trusted boot cache. On a per-box origin (sec-<label>.<base>) this worker answers the page's
 * navigation with the entry page the browser already trusted (index.html plus the bootstrap.js it
 * SRI-pins), not with whatever the origin serves today. That cached copy then hashes what the origin is
 * serving and asks the BOX, over the ctrl channel bound to the box key pinned by "Trust this box",
 * whether those hashes are in its signed pin set. Only a yes replaces the cache. Where this worker answers,
 * the served bytes are only ever hashed as data by the trusted copy; they never decide (web/README.md lists
 * what a worker cannot cover).
 *
 * What this worker cannot do, stated so nobody relies on it: the browser re-fetches this script on its
 * own schedule (at least every 24h), the origin can replace it outright, and the origin can send
 * Clear-Site-Data. A replaced worker can serve anything. That residual is accepted; the box pins this
 * file too and fails closed, and alarms, when its own fetch of it is not in the signed set.
 *
 * Compatibility contract: a cached copy replaces itself only after it has connected to the box and asked.
 * So every later release must keep an older cached bootstrap able to connect (the tier's signal and id hosts,
 * the offer, ICE and ctrl-auth wire formats, and /__termtether/pin-check). A release that cannot keep that
 * must ship a signed sw.js that retires BOOT_CACHE (it takes over once every tab on the origin has closed);
 * an owner can also clear the site's data, which returns them to first contact.
 */

// SAFETY: A new worker does NOT take over a page the trusted copy is running. It waits until the trusted
// page has had the box confirm the served sw.js (tt-sw-activate), or until every page using the old
// worker has closed, which is as far as the platform lets a worker gate its own replacement. The very
// first install has nothing to replace and activates at once. This guards against lag and accidents, not
// a hostile origin: a hostile sw.js simply calls skipWaiting() itself.
self.addEventListener('install', () => {});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const BOOT_CACHE = 'tt-boot-v1';
// The bodies are stored under their own hashes and the meta entry names them, so a write in progress
// never changes what a reader of the current meta finds.
const BOOT_META = '/__tt_boot__/meta.json';
const _ttBootIndexKey = (sha) => '/__tt_boot__/index.' + sha + '.html';
const _ttBootJsKey = (sha) => '/__tt_boot__/bootstrap.' + sha + '.js';
// Which window clients were handed the cached entry page, and which of those also got the cached
// bootstrap.js. Memory only: a worker restarted between the navigation and the page's question answers
// "not cached", and the page falls back to the manual card. That failure direction is the safe one, and the
// page still runs (the script URL is answered from the cache).
const _ttBootNav = new Map();
const _ttBootRun = new Map();
function _ttBootNote(map, id, extra) {
  if (!id) return;
  map.set(id, Object.assign({ at: Date.now() }, extra || {}));
  if (map.size > 64) for (const [k, v] of map) if (Date.now() - v.at > 60000) map.delete(k);
}
function _ttOnBoxOrigin() { return /^sec-[0-9a-f]{32}\./.test(String(self.location.hostname || '').toLowerCase()); }
async function _ttHex(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// The cached entry page's SRI for its bootstrap must name the cached bootstrap body. Each path is signed on
// its own, so a mismatched pair is possible; serving one would give a page whose script never runs.
async function _ttPairOk(indexBuf, bootBuf, bootSrc) {
  const html = new TextDecoder().decode(indexBuf);
  const m = /<script src="(\/assets\/bootstrap\.js\?v=[0-9a-f]+)" integrity="(sha256-[A-Za-z0-9+/]+=*)"/.exec(html);
  if (!m || m[1] !== bootSrc) return false;
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bootBuf));
  let bin = ''; for (let i = 0; i < d.length; i++) bin += String.fromCharCode(d[i]);
  return ('sha256-' + btoa(bin)) === m[2];
}
// The cached pair, only when both bodies still hash to what the trusted page recorded. A half-evicted or
// edited cache reads as no cache, and the origin is fetched as before.
async function _ttBootTrusted() {
  try {
    const c = await caches.open(BOOT_CACHE);
    const mr = await c.match(BOOT_META);
    if (!mr) return null;
    const meta = await mr.json();
    if (!meta || meta.v !== 1 || typeof meta.bootSrc !== 'string' || !meta.bootSrc) return null;
    if (!/^[0-9a-f]{64}$/.test(String(meta['/'])) || !/^[0-9a-f]{64}$/.test(String(meta['/assets/bootstrap.js']))) return null;
    const ir = await c.match(_ttBootIndexKey(meta['/'])), jr = await c.match(_ttBootJsKey(meta['/assets/bootstrap.js']));
    if (!ir || !jr) return null;
    const ib = await ir.arrayBuffer(), jb = await jr.arrayBuffer();
    if ((await _ttHex(ib)) !== meta['/'] || (await _ttHex(jb)) !== meta['/assets/bootstrap.js']) return null;
    if (!(await _ttPairOk(ib, jb, meta.bootSrc))) return null;
    return { meta, index: new Response(ib, { status: 200, headers: ir.headers }), boot: new Response(jb, { status: 200, headers: jr.headers }) };
  } catch (e) { return null; }
}

self.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || typeof d !== 'object') return;
  // Only a page of this origin can reach a worker's message handler at all.
  if (d.type === 'tt-sw-activate') { self.skipWaiting(); return; }
  if (d.type === 'tt-boot-q' && e.ports && e.ports[0]) {
    const id = e.source && e.source.id;
    try { e.ports[0].postMessage({ type: 'tt-boot-a', cached: !!(id && _ttBootRun.has(id)) }); } catch (er) {}
  }
});

// Navigation fallback: a top-level load can briefly fail at the network level (the phone's radio is
// still waking), so an outright fetch failure gets a branded "Connecting..." page that polls and reloads
// the moment the origin answers, instead of the browser's raw error page. Every real response passes
// through untouched.
const CONNECTING_HTML = `<!doctype html><html lang=en><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Connecting…</title><style>
html,body{height:100%;margin:0}
body{background:#0a0c0f;color:#e9edf1;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px}
.sp{width:34px;height:34px;border:3px solid #232a31;border-top-color:#3fdc84;border-radius:50%;animation:s .8s linear infinite}
@keyframes s{to{transform:rotate(360deg)}}
.b{font-weight:700;color:#3fdc84;font-size:15px}.t{font-size:14px;color:#93a0ad}
</style></head><body>
<div class=b>&gt;_ termtether</div><div class=sp></div><div class=t>Connecting to your terminal…</div>
<script>
/* Poll the origin; reload to the real page the moment it answers (no flashing reloads while it's down). */
(function poll(){fetch(location.href,{cache:'no-store'}).then(function(){location.reload();}).catch(function(){setTimeout(poll,1200);});})();
</script></body></html>`;
// Web Share Target (Android): the app receives a shared file (Share sheet -> termtether). The POST lands
// here BEFORE the network. The worker has no ctrl channel to the box, so it stashes the bytes in the Cache
// and hands off to the page, which owns the connection and shows the destination picker.
const SHARE_CACHE = 'tt-share-v1';
async function handleShare(request) {
  try {
    const form = await request.formData();
    const files = form.getAll('files').filter((f) => f && typeof f.arrayBuffer === 'function' && (f.size || f.name));
    const cache = await caches.open(SHARE_CACHE);
    const key = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const meta = { key: key, ts: Date.now(), files: [] };
    for (let i = 0; i < files.length; i++) {
      // The cache key is this id plus the file's index, never the attacker's name. A name of
      // `../` therefore cannot leave /__tt_share__/<id>/.
      const f = files[i], p = '/__tt_share__/' + key + '/' + i;
      await cache.put(new Request(p), new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream' } }));
      meta.files.push({ path: p, name: f.name || ('shared-' + i), type: f.type || '', size: f.size || 0 });
    }
    await cache.put(new Request('/__tt_share__/' + key + '/meta'), new Response(JSON.stringify(meta), { headers: { 'content-type': 'application/json' } }));

    // Hand the share to a window that is ALREADY open, as notificationclick below does: a redirect is a
    // top-level navigation that throws the live connection away. The manifest's
    // launch_handler:{client_mode:'focus-existing'} keeps a second app instance from opening, so there is
    // a window to hand to. Only with no window do we navigate, straight to /<handle>.
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const handle = (all[0] && _ttHandleFromClient(all[0])) || '';
    for (const c of all) {
      // 204 is a null-body status: '' is a body and the constructor throws, and the catch below
      // would then navigate — the handoff this return exists to avoid.
      try { c.postMessage({ type: 'tt-share', key: key }); await c.focus(); return new Response(null, { status: 204 }); } catch (e) {}
    }
    const dest = (handle ? '/' + handle : '') + '/?tt_share=' + encodeURIComponent(key);
    return Response.redirect(dest.replace('//', '/'), 303);
  } catch (e) {
    return Response.redirect('/?tt_share=error', 303);
  }
}
// A POST /share-target is the OS share sheet, which sends no referrer and no Sec-Fetch-Site (or
// `none`). Chrome also attributes that navigation to the app's own origin, so `same-origin` with an
// empty referrer is the sheet too. A page can omit Referer and cannot clear Sec-Fetch-Site, so each
// signal drops the POST on its own. `same-site` is not the sheet: a sibling sec- host, or sh.<base>,
// can submit this form. Any other value fails closed. The denial is answered here — falling through
// would POST the body at the origin when no trusted copy exists, and handleShare would stash the file
// and postMessage a window.
function _ttShareReferrer(request) {
  let ref = '';
  try { ref = request && request.referrer != null ? String(request.referrer) : ''; } catch (e) { return 'unreadable'; }
  if (ref) return ref;
  const headers = request && request.headers;
  if (!headers || typeof headers.get !== 'function') return '';
  let fromHeader = '';
  try { fromHeader = headers.get('referer') || ''; } catch (e) { return 'unreadable'; }
  return fromHeader ? String(fromHeader) : '';
}
function _ttShareSite(request) {
  const headers = request && request.headers;
  if (!headers || typeof headers.get !== 'function') return '';
  let site = null;
  try { site = headers.get('sec-fetch-site'); } catch (e) { return 'unreadable'; }
  if (site == null || site === '') return '';
  return String(site).trim().toLowerCase();
}
function _ttSharePostAllowed(request) {
  let originOk = false;
  try { originOk = new URL(request.url).origin === self.location.origin; } catch (e) { return false; }
  if (!originOk) return false;
  if (_ttShareReferrer(request)) return false;
  const site = _ttShareSite(request);
  if (!site) return true;
  return site === 'none' || site === 'same-origin';
}
function _ttShareDenied() {
  return new Response('Forbidden\n', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'" } });
}
self.addEventListener('fetch', (event) => {
  // Share-target POST: intercept before the network (see handleShare). Must run before the navigate guard.
  if (event.request.method === 'POST') {
    let path = ''; try { path = new URL(event.request.url).pathname; } catch (e) {}
    if (path === '/share-target') {
      event.respondWith(_ttSharePostAllowed(event.request) ? handleShare(event.request) : _ttShareDenied());
      return;
    }
  }
  let url = null; try { url = new URL(event.request.url); } catch (e) { return; }
  // SAFETY: A navigation by ANY method on the box origin is handled before the GET-only rules below. With a
  // trusted copy present a non-GET navigation gets a fixed page from this worker, never the network: the
  // origin's answer to a POST would otherwise be a document with the full box origin, beside the copy.
  if (event.request.mode === 'navigate' && event.request.method !== 'GET' && _ttOnBoxOrigin() && url.origin === self.location.origin) {
    event.respondWith((async () => {
      if (await _ttBootTrusted()) return new Response('Method not allowed\n', { status: 405, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'" } });
      return fetch(event.request);
    })());
    return;
  }
  if (event.request.method !== 'GET') return;
  // The cached bootstrap.js answers its exact script URL. The `?v=` is the bootstrap's own hash, so that URL
  // names these bytes and no others; the network would serve whatever is current, which SRI in the cached
  // page would refuse. The document is recorded as running the trusted copy only when this worker also
  // answered its navigation from the cache.
  if (event.request.destination === 'script' && _ttOnBoxOrigin() && url.origin === self.location.origin
      && url.pathname === '/assets/bootstrap.js') {
    event.respondWith((async () => {
      // A document handed an older copy (another tab flipped the meta since) still gets ITS bootstrap, by the
      // hash recorded for it, while that body is in the cache.
      const rec = event.clientId ? _ttBootNav.get(event.clientId) : null;
      if (rec && rec.src === url.pathname + url.search && rec.js) {
        try {
          const old = await (await caches.open(BOOT_CACHE)).match(_ttBootJsKey(rec.js));
          if (old) {
            const b = await old.arrayBuffer();
            if ((await _ttHex(b)) === rec.js) { _ttBootNote(_ttBootRun, event.clientId); return new Response(b, { status: 200, headers: old.headers }); }
          }
        } catch (e) {}
      }
      const t = await _ttBootTrusted();
      if (t && url.pathname + url.search === t.meta.bootSrc) {
        if (event.clientId && _ttBootNav.has(event.clientId)) _ttBootNote(_ttBootRun, event.clientId);
        return t.boot;
      }
      return fetch(event.request);
    })());
    return;
  }
  if (event.request.mode !== 'navigate') return;   // only top-level navigations; WS/API/assets pass through
  event.respondWith((async () => {
    // SAFETY: EVERY GET navigation on the box origin (any path, any query) gets the cached copy once one
    // exists, so no navigated document of the origin runs beside it (non-GET navigations are handled above;
    // web/README.md lists what a worker cannot cover). The probes that hash the served bytes are
    // fetch() calls, not navigations, and never come through here.
    // A browser that gives no resultingClientId cannot be told which document got the cached copy, so it
    // keeps the network page and the manual cards it had before (the cached copy could never ask the box).
    if (_ttOnBoxOrigin() && url.origin === self.location.origin && event.resultingClientId) {
      const t = await _ttBootTrusted();
      if (t) { _ttBootNote(_ttBootNav, event.resultingClientId, { src: t.meta.bootSrc, js: t.meta['/assets/bootstrap.js'] }); return t.index; }
    }
    // No trusted copy: the network, bypassing the HTTP cache. index.html carries the tier's hosts and is
    // not content-hashed, so a cached copy outside this trusted cache would pin a client to stale infra.
    try { return await fetch(event.request, { cache: 'reload' }); }
    catch { return new Response(CONNECTING_HTML, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }); }
  })());
});

// Show a notification pushed by the proxy (termtether-notify -> /__termtether/push).
// Payload: {title,body,win,tag,handle}. handle is required on sh.<base> so the tap lands on
// /<handle>?win= (kept in lockstep with notif.mjs). There is no Approve action: it is parked, and a
// notification never presses a key (docs/parked-notification-approve.md).
function _ttValidHandle(h) {
  h = String(h || '').toLowerCase();
  const reserved = { sh:1, t:1, www:1, auth:1, signal:1, id:1, app:1, get:1, registry:1, install:1, assets:1, __termtether:1, token:1, 'favicon.ico':1, 'index.html':1, 'manifest.webmanifest':1, 'sw.js':1, '.well-known':1, 'share-target':1 };
  return (/^[a-z0-9-]+$/.test(h) && !reserved[h]) ? h : '';
}
function _ttHandleFromClient(c) {
  try { return _ttValidHandle(new URL(c.url).pathname.split('/')[1]); } catch (e) { return ''; }
}
function _ttClickUrl(data, action) {
  const h = _ttValidHandle(data && data.handle);
  const win = (data && data.win) || '';
  const prefix = h ? '/' + encodeURIComponent(h) : '';
  // Kept in lockstep with notif.mjs.
  if (!win) return prefix || '/';
  let url = prefix + '?win=' + encodeURIComponent(win);
  if (action === 'play') url += '&play=1';
  return url;
}
// A worker registered from the per-box frame lives on sec-<label>.<base>, so a relative openWindow()
// would open that frame origin top-level. A NEW window goes to the canonical https://sh.<base>/<handle>?win=…
// instead. Navigating an already-open client keeps the relative URL: that client may be the frame itself,
// and pointing it at sh.<base> would nest the locator inside it.
function _ttTopUrl(url, hostname) {
  const labels = String(hostname || '').toLowerCase().split('.');
  if (!/^sec-[0-9a-f]{32}$/.test(labels[0] || '')) return url;
  const base = labels.slice(1).join('.');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(base)) return url;
  return 'https://sh.' + base + (String(url).charAt(0) === '/' ? url : '/' + url);
}
self.addEventListener('push', (event) => {
  let d = {}; try { d = event.data ? event.data.json() : {}; } catch (e) {}
  const win = d.win || '';
  const actions = [];
  if (win) actions.push({ action: 'play', title: '▶ Play' }); // open the window and read its last reply aloud
  if (win) actions.push({ action: 'open', title: 'Open' });
  event.waitUntil(self.registration.showNotification(d.title || 'termtether', {
    body: d.body || '',
    tag: d.tag || 'termtether',
    renotify: true,
    icon: '/__termtether/icon-192.png',
    badge: '/__termtether/notif-badge.png', // monochrome silhouette for the Android status bar (not the opaque app icon)
    data: { win, handle: _ttValidHandle(d.handle) },
    actions: actions,
  }));
});

// Hand the tap to the page in an open window, which switches there without a reload: a navigation would drop the
// live connection and whatever is typed and not sent. The page answers on the port. No answer in TAP_MS (no toolbar
// there yet, or an older one) is false, and the window is navigated instead.
const TAP_MS = 2500;
function _ttHandTap(c, win, play) {
  return new Promise((done) => {
    const ch = new MessageChannel();
    const end = (ok) => { clearTimeout(t); try { ch.port1.close(); } catch (e) {} done(ok); };
    const t = setTimeout(() => end(false), TAP_MS);
    ch.port1.onmessage = () => end(true);
    try { c.postMessage({ type: 'tt-win', win, play }, [ch.port2]); } catch (e) { end(false); }
  });
}
// Tapping the notification (or an action) deep-links into the app: an open window of that box takes the tap
// (_ttHandTap), else the toolbar reads ?win= after a navigation. Reuses an open window if any.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const handle = data.handle || (all[0] && _ttHandleFromClient(all[0])) || '';
    const url = _ttClickUrl({ ...data, handle: handle }, event.action);
    // A window already on this box first: another box's page could only be navigated.
    const here = (c) => !handle || _ttHandleFromClient(c) === handle;
    for (const c of [...all.filter(here), ...all.filter((x) => !here(x))]) {
      try {
        await c.focus();
        if (data.win && !(here(c) && await _ttHandTap(c, data.win, event.action === 'play')) && 'navigate' in c) await c.navigate(url);
        return;
      } catch (e) {}
    }
    await self.clients.openWindow(_ttTopUrl(url, self.location.hostname));
  })());
});
