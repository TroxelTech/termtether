/* termtether infra bootstrap - the ONLY JS Cloudflare is allowed to serve that can
 * open a session. Tiny, slow-changing: handle locator, WebRTC, box Trust, ctrl
 * fetch of the real app from the box, TOFU-pin of this file. No window list, no
 * ttyd UI. See web/README.md. */
(function () {
  'use strict';
  if (window.__TT_BOOTSTRAP) return;
  window.__TT_BOOTSTRAP = 1;

  const _TT_RESERVED = { sh: 1, t: 1, www: 1, auth: 1, signal: 1, id: 1, app: 1, get: 1, registry: 1, install: 1, assets: 1, __termtether: 1, token: 1, 'favicon.ico': 1, 'index.html': 1, 'manifest.webmanifest': 1, 'sw.js': 1, '.well-known': 1, 'share-target': 1 };
  const _ttValidHandle = (h) => { h = String(h || '').toLowerCase(); return (/^[a-z0-9-]+$/.test(h) && !_TT_RESERVED[h]) ? h : ''; };
  const ttHandle = () => {
    if (window.__TT_HANDLE) return _ttValidHandle(window.__TT_HANDLE);
    const seg = _ttValidHandle(location.pathname.split('/')[1] || '');
    if (seg) return seg;
    return _ttValidHandle(new URLSearchParams(location.search).get('h') || '');
  };
  // ---- per-box origin --------------------------------------------------------------------------
  //
  // `sh.<base>/<handle>` is path-based routing, so it is ONE browser origin for every box the user
  // has ever opened — and loadApp() below deliberately hands box-served code that origin. The
  // `tt_at:` / `tt_owner:` / `tt_bootpin:` / `tt_bundle:` prefixes are names inside one
  // localStorage, not a boundary.
  //
  // So this file runs in two completely different modes, decided by the hostname it was served
  // from and nothing else:
  //
  //   sh.<base>/<handle>           the KERNEL. Resolves handle -> per-box label and embeds
  //                                `sec-<label>.<base>/<handle>` in a frame. It touches no box
  //                                storage, runs no box code, and holds no credential.
  //   sec-<label>.<base>/<handle>  the APP. The session itself, at an origin only
  //                                THIS box's code can ever reach.
  //
  // Safari 26.2 / ITP: a same-site cross-origin frame does NOT get the origin's
  // first-party storage bucket — it gets a PARTITION keyed on (top-level site, frame origin).
  // Measured durable within a session (reload / navigate-away-and-back); durability across browser
  // restarts is unmeasured and MUST NOT be assumed. Origin isolation still holds the boundary: box A
  // cannot write box B's origin. Do not reintroduce a shared-origin fallback for "durability".
  //
  // The label is 32 lowercase hex (128 random bits minted by the registry, never H(handle), so a
  // label cannot be derived from a handle). Matching the exact minted shape, not a loose `sec-*`,
  // keeps the two modes from ever being ambiguous.
  const _TT_SEC_LABEL = /^sec-[0-9a-f]{32}$/;
  const _TT_ORIGIN_HASH = /^[0-9a-f]{32}$/;
  const ttOriginLabel = () => String(location.hostname.split('.')[0] || '').toLowerCase();
  const ttOnBoxOrigin = () => _TT_SEC_LABEL.test(ttOriginLabel());
  // The tier's base domain. Derived from the baked signal host rather than from location, so the
  // kernel cannot be talked into resolving against a zone it was not built for.
  const ttBase = () => String(window.__TT_SIGNAL_HOST || '').toLowerCase().replace(/^signal\./, '');
  // The test tier (base exactly termtether.test, test-tier.mjs) has no egress: gists come from its in-stack
  // GitHub stand-ins. Literal origins so web/connect-src.test.mjs sees each one.
  const ttGhTest = () => ttBase() === 'termtether.test';
  const ttGhApi = () => (ttGhTest() ? 'https://api.github.termtether.test' : 'https://api.github.com');
  const ttGhRaw = () => (ttGhTest() ? 'https://gist.github.termtether.test' : 'https://gist.githubusercontent.com');

  // Remember last-handle on the locator only. On a sec-<label> origin, writing BEFORE the
  // origin-mismatch guard poisons box A's storage with handle B from a dead-ended
  // `/<handleB>` load — and the share-target / bare-origin bounces then send the user into that
  // wall. The box-origin write happens in main() only after the label is confirmed.
  // The kernel calls this too on every raise, since a switch between boxes does not reload the kernel.
  // Locator storage only — never called on a sec-<label> origin.
  function rememberLocatorHandle(h) { try { if (h) localStorage.setItem('tt_handle', h); } catch (e) {} }
//#if TT_BOOT_NEXT
//+  // Nothing is remembered on load. A ?h= or a path is only a request; the kernel remembers a
//+  // box once its frame reports live (armKernelBridge tt-state, kernel onRaise).
//#else
  if (!ttOnBoxOrigin()) rememberLocatorHandle(ttHandle());
//#endif
  if (!ttHandle()) {
    try {
      const last = _ttValidHandle(localStorage.getItem('tt_handle') || '');
      if (last) {
        // On a sec-<label> origin, bouncing to `/<last>` stays on THIS origin — and because the
        // in-frame handle switcher can change it, `tt_handle` may name a different box than
        // the one this origin was minted for. The fail-closed origin check then dead-ends the user on a URL
        // that looks right. Send them to the kernel (sh.<base>/<last>), which re-resolves.
        // Prefer top-level navigation when framed so we do not nest a locator inside the existing frame.
        if (ttOnBoxOrigin()) {
          const base = ttBase();
          if (base) {
            const dest = 'https://sh.' + base + '/' + last + location.search + location.hash;
            try { (window.top || window).location.replace(dest); } catch (e2) { location.replace(dest); }
          }
        } else {
          location.replace('/' + last + location.search + location.hash);
        }
      }
    } catch (e) {}
  }
  const ttAtKey = () => 'tt_at:' + (ttHandle() || '?');
  const ttRelayKey = () => 'tt_relay:' + (ttHandle() || '?');
  const ttOwnerKey = (h) => 'tt_owner:' + (_ttValidHandle(h) || ttHandle() || '?');
  const ttBoxKey = (h) => 'ttbox:' + (_ttValidHandle(h) || ttHandle() || '?');
  const ttBootPinKey = () => 'tt_bootpin:' + (ttHandle() || '?');
  function rememberOwner(login, h) {
    const handle = _ttValidHandle(h) || ttHandle();
    const o = String(login || '').trim().toLowerCase();
    if (!handle || !o) return;
    try { localStorage.setItem(ttOwnerKey(handle), o); } catch (e) {}
    window.__TT_OWNER = o;
  }
  try { if (!window.__TT_OWNER) window.__TT_OWNER = localStorage.getItem(ttOwnerKey()) || ''; } catch (e) {}
  // A share link (the owner's Settings -> Share with) is `<page>/<handle>#tto=<login>` — the
  // owner's GitHub login, so a guest's FIRST connect checks the box key against the owner's account (verifyBox
  // step 3) instead of a bare Trust prompt. Only an EXPECTED owner, never evidence: it is held in memory, and
  // tt_owner:<handle> is still written only after a live gist confirmation (rememberOwner). Adopted only when
  // this browser holds NO owner anchor and NO key pin for the handle — a link can never replace or contradict
  // what this browser already established. A fragment never reaches a server; it is cleared from the bar.
  // Read on the box origin only, where the pins live: on the locator the kernel hands the fragment to the
  // frame it mounts (its tail), and only then clears its own bar.
  //
  // The same fragment may also carry `#ttk=<43 base64url chars>` (the box key's fingerprint,
  // no `SHA256:` prefix) and, alone, `#ttv=1` (Settings → Verify this box). Combined form is
  // `#tto=<login>&ttk=<fp>` in either order. Anything else — an extra key, a repeat, a bad value — drops
  // the whole fragment, so a share link is still exactly a login and a pairing link is still exactly a
  // fingerprint. Both values are memory for this load only.
  function fragmentFields(hash) {
    const empty = { tto: '', ttk: '', ttv: false };
    const s = String(hash || '');
    if (s.charAt(0) !== '#') return empty;
    const parts = s.slice(1).split('&');
    if (!parts.length || parts.length > 2) return empty;
    let tto = '', ttk = '', ttv = false;
    const seen = Object.create(null);
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const eq = p.indexOf('=');
      if (eq <= 0) return empty;
      const k = p.slice(0, eq), v = p.slice(eq + 1);
      if (seen[k]) return empty;
      seen[k] = 1;
      if (k === 'tto') {
        const login = v.toLowerCase();
        if (!/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/.test(login)) return empty;
        tto = login;
      } else if (k === 'ttk') {
        if (!/^[A-Za-z0-9_-]{43}$/.test(v)) return empty;
        ttk = v;
      } else if (k === 'ttv') {
        if (v !== '1' || parts.length !== 1) return empty;
        ttv = true;
      } else return empty;
    }
    if (ttv && (tto || ttk)) return empty;
    return { tto: tto, ttk: ttk, ttv: ttv };
  }
  function shareAnchor(hash, storedOwner, storedPin) {
    const login = fragmentFields(hash).tto;
    if (!login) return '';
    return storedOwner || storedPin ? '' : login;
  }
  // The login a #tto link supplied, while it is still unconfirmed: once verifyBox accepts the box against it,
  // the app shows a one-time notice naming whose box this is, so a guest who expected
  // alice notices mallory.
  let _ttShareAnchor = '';
  // A device revoke rotates this box's origin (PER-BOX-ORIGIN.md invariant 6), and the fresh
  // origin's storage has no pin. The kernel (sh.<base>, the one origin a rotation does not wipe) keeps a
  // public per-handle anchor, {keyId, owner}, that this handle's frame reported after a LIVE gist match,
  // and hands it to the frame it mounts (armFgBridge). It is NOT a pin and NOT an owner anchor: it lets
  // verifyBox skip the Trust prompt only for the exact key it names, only when GitHub confirms that key
  // under the anchor's owner in the same verification (carriedTrust). Memory only, never written to this
  // origin's storage by the hand-over itself.
  let _ttCarried = null;
  const _TT_KEYID = /^\{"kty":"EC","crv":"P-256","x":"[A-Za-z0-9_-]{43}","y":"[A-Za-z0-9_-]{43}"\}$/;
  const _TT_GH_LOGIN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
  // Exactly {keyId, owner} (plus `type`) in the shapes verifyBox writes: a P-256 keyId string and a
  // lowercase GitHub login. Anything else is no anchor.
  function ttAnchorShape(d) {
    if (!d || typeof d !== 'object' || Object.keys(d).length !== 3) return null;
    if (typeof d.keyId !== 'string' || typeof d.owner !== 'string') return null;
    if (!_TT_KEYID.test(d.keyId) || !_TT_GH_LOGIN.test(d.owner)) return null;
    return { keyId: d.keyId, owner: d.owner };
  }
  // The whole decision, pure. 'accept': pin with no prompt. 'key-changed': the box presents a key other than
  // the one this browser verified for the handle, so the prompt says the key changed. '': today's prompt.
  // Only reached with no pin on this origin and no expected owner (verifyBox), and accept needs a gist fetch
  // made in THIS verification (gistLive), never the memo or the unreachable-GitHub fallback.
  function carriedTrust(anchor, keyId, gistLive, gistOwner) {
    if (!anchor || !anchor.keyId || !anchor.owner) return '';
    if (keyId !== anchor.keyId) return 'key-changed';
    if (gistLive === true && String(gistOwner || '').toLowerCase() === anchor.owner) return 'accept';
    return '';
  }
  // The pairing fingerprint (#ttk=) and the Settings verify flag (#ttv=1), for this load only.
  // Never written here. verifyBox and ttkBeforeConnect are the readers.
  let _ttTtk = '';
  let _ttVerify = false;
  // END carried-trust
  try {
    if (ttOnBoxOrigin()) {
      const fields = fragmentFields(location.hash);
      // Never over an anchor this page already holds, either.
      if (fields.tto) {
        const a = window.__TT_OWNER ? '' : shareAnchor(location.hash, localStorage.getItem(ttOwnerKey()), localStorage.getItem(ttBoxKey()));
        if (a) { window.__TT_OWNER = a; _ttShareAnchor = a; }
      }
      if (fields.ttk) _ttTtk = fields.ttk;
      if (fields.ttv) _ttVerify = true;
      // The bar loses the fragment either way. A later reload is a normal connect, not another pre-pin.
      if (fields.tto || fields.ttk || fields.ttv) {
        try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      }
    }
  } catch (e) {}

  // The unauthenticated GitHub gist fetch is 60/hr PER SOURCE IP. Re-fetching on every
  // reconnect burns a shared office NAT's budget and turns "verify owner" into a spinner. So memoize
  // the LIVE result for one exact (handle, keyId, gistId) triple for an hour: a retry storm then costs
  // one GitHub call instead of one per attempt.
  //
  // This is a bounded memo, NOT a permanent skip, and the bound is the whole point. Republishing the
  // gist with a fresh key is the documented remediation for a stolen box key — it is the only
  // revocation channel this client has. A cache that never expired would make that remediation a
  // no-op: the holder of the stolen key could keep signing attestations over their own DTLS
  // fingerprint and keep being accepted. The 1h TTL is the deliberate, documented cost of the memo:
  // after the owner republishes, a client already holding a pin keeps connecting for at most an
  // hour before the next live fetch fails it closed with gist-key-mismatch.
  // A cache entry is only ever *usable* on a box whose key we have already pinned and whose pin still
  // matches (hadPin && !pinMismatch) — see verifyBox. It must never be what decides a first connect
  // (there is no pin to corroborate it) or a changed key (the pin says the answer is stale).
  const GIST_OWNER_TTL_MS = 60 * 60 * 1000;
  function gistOwnerCacheKey(h) { return 'tt_gist_owner:' + (_ttValidHandle(h) || ttHandle() || '?'); }
  function readGistOwnerCache(handle, keyId, gistId) {
    try {
      // (keyId, gistId) together are the cache key. Both must be present and both must match: an
      // entry written without a gist id would otherwise satisfy a lookup for ANY future gist id.
      if (!keyId || !gistId) return null;
      const raw = sessionStorage.getItem(gistOwnerCacheKey(handle));
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (!o || o.keyId !== keyId) return null;
      if (!o.gistId || o.gistId !== String(gistId)) return null;
      if (!o.owner || typeof o.at !== 'number') return null;
      // Clock guard: an entry stamped in the future is not a memo of something that happened. Without
      // this, a backwards clock change (or a poisoned sessionStorage `at`) makes the entry immortal
      // and the TTL — the thing that bounds revocation delay — stops existing.
      if (o.at > Date.now()) return null;
      if (Date.now() - o.at > GIST_OWNER_TTL_MS) return null;
      return o;
    } catch (e) { return null; }
  }
  function gistIdKey(h) { return 'tt_gistid:' + (_ttValidHandle(h) || ttHandle() || '?'); }
  function writeGistOwnerCache(handle, keyId, gistId, owner) {
    const o = String(owner || '').trim();
    if (!handle || !keyId || !gistId || !o) return;
    try {
      sessionStorage.setItem(gistOwnerCacheKey(handle), JSON.stringify({
        keyId: keyId, gistId: String(gistId), owner: o, at: Date.now(),
      }));
    } catch (e) {}
    // The durable gist id is not written here. This runs before the pin and the owner are accepted,
    // and a refused key must not replace the id the pinned key is still checked against.
  }
  // Drop the hour-long memo when the identity picture changes under it: a changed key, an owner that
  // does not match, or any Trust prompt. The durable gist id is not part of that memo. A failed check
  // has to leave it, or the next attestation that simply omits the gist would skip a republished one.
  function clearGistOwnerCache(handle) {
    try { sessionStorage.removeItem(gistOwnerCacheKey(handle)); } catch (e) {}
    clearOwnerStamps(handle);
  }
  // The gist id to fetch when this attestation names none. The durable copy wins. The session memo
  // supplies the id only when nothing durable is stored (it still counts past its hour: the hour only
  // skips the fetch). A row for another key is not this key's gist. Reading it is not a memo hit.
  function rememberedGistId(handle, keyId) {
    if (!handle || !keyId) return '';
    const pick = (raw) => {
      try {
        const o = JSON.parse(raw || 'null');
        if (!o || o.keyId !== keyId) return '';
        const id = String(o.gistId || '');
        return /^[0-9a-f]+$/i.test(id) ? id : '';
      } catch (e) { return ''; }
    };
    // The durable id wins when it differs from this tab's memo. A stale memo must not be the id that
    // a 404 then erases, taking the current id with it.
    let id = '';
    try { id = pick(localStorage.getItem(gistIdKey(handle))); } catch (e) {}
    if (id) return id;
    try { return pick(sessionStorage.getItem(gistOwnerCacheKey(handle))); } catch (e) { return ''; }
  }
  // The owner anchor is evidence that a gist once confirmed this handle. A 404 on the remembered gist
  // means that confirmation is gone; keeping the anchor would keep demanding a gist the box withdrew.
  function dropOwnerAnchor(handle) {
    try { localStorage.removeItem(ttOwnerKey(handle)); } catch (e) {}
    try { window.__TT_OWNER = ''; } catch (e) {}
  }
  // Bound on the unreachable-GitHub fallback (below). Without it a remembered owner is accepted for
  // as long as api.github.com stays blocked, so a revoked box key would never stop being accepted.
  // `tt_ownerok:<handle>` records the last LIVE gist confirmation ({keyId, at}); the fallback fires only
  // while that is under OWNER_STALE_MAX_MS old. A device with no such record (it predates the record)
  // gets OWNER_GRACE_MS from the first time the fallback is reached (`tt_ownergrace:<handle>`, written
  // once, never refreshed), then fails closed until one live fetch succeeds.
  const OWNER_STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
  const OWNER_GRACE_MS = 24 * 60 * 60 * 1000;
  const OWNER_CLOCK_SKEW_MS = 5 * 60 * 1000;
  function ownerOkKey(h) { return 'tt_ownerok:' + (_ttValidHandle(h) || ttHandle() || '?'); }
  function ownerGraceKey(h) { return 'tt_ownergrace:' + (_ttValidHandle(h) || ttHandle() || '?'); }
  // True when `raw` is a well-formed stamp for this key, not from the future, younger than maxMs.
  function ownerStampFresh(raw, keyId, maxMs) {
    try {
      const o = JSON.parse(raw);
      if (!o || o.keyId !== keyId || typeof o.at !== 'number' || !isFinite(o.at)) return false;
      const age = Date.now() - o.at;
      return age >= -OWNER_CLOCK_SKEW_MS && age < maxMs;
    } catch (e) { return false; }
  }
  function writeOwnerLiveOk(handle, keyId) {
    if (!handle || !keyId) return;
    try {
      localStorage.setItem(ownerOkKey(handle), JSON.stringify({ keyId: keyId, at: Date.now() }));
      localStorage.removeItem(ownerGraceKey(handle));
    } catch (e) {}
  }
  // Ends the fallback until one live fetch succeeds. The grace record is marked spent, not removed: a
  // MISSING record is what starts a fresh 24h, so removing it would let anyone who can provoke one
  // mismatch (a single GitHub reply, while the pin and owner anchor stay) re-arm the fallback forever.
  function clearOwnerStamps(handle) {
    try { localStorage.setItem(ownerGraceKey(handle), JSON.stringify({ keyId: '', at: 0 })); } catch (e) {}
    try { localStorage.removeItem(ownerOkKey(handle)); } catch (e) {}
  }
  // May the remembered owner stand in for a failed fetch right now? Fails closed on any storage error.
  function staleOwnerAllowed(handle, keyId) {
    try {
      const ok = localStorage.getItem(ownerOkKey(handle));
      if (ok !== null) return ownerStampFresh(ok, keyId, OWNER_STALE_MAX_MS);
      const g = localStorage.getItem(ownerGraceKey(handle));
      if (g === null) {
        localStorage.setItem(ownerGraceKey(handle), JSON.stringify({ keyId: keyId, at: Date.now() }));
        return true;
      }
      return ownerStampFresh(g, keyId, OWNER_GRACE_MS);
    } catch (e) { return false; }
  }
  // A fetch failure that says nothing about the published key: quota, timeout, transport, GitHub 5xx.
  // Deliberately NOT 'not-found' (a deleted gist is a revocation signal) and NOT a bare 'http-403'
  // (a blocked/DMCA'd gist, or an IP/UA block) — those must still fail closed.
  function gistSoftFail(why) {
    const w = String(why || '');
    return w === 'rate-limited' || w === 'secondary-limit' || w === 'timeout' || w === 'unreachable' || /^http-5\d\d$/.test(w);
  }
  // The owner anchor as PERSISTED for this handle -- no window.__TT_OWNER fallback, so it can be
  // compared against ownerLogin and mean something.
  function storedOwner(handle) {
    try { return String(localStorage.getItem(ttOwnerKey(handle)) || '').trim(); } catch (e) { return ''; }
  }

  function hexSha(buf) {
    return crypto.subtle.digest('SHA-256', buf).then((d) => [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''));
  }
  async function selfSha() {
    const scripts = document.getElementsByTagName('script');
    let src = '';
    for (let i = 0; i < scripts.length; i++) {
      if (String(scripts[i].src || '').indexOf('bootstrap.js') >= 0) { src = scripts[i].src; break; }
    }
    if (!src) return '';
    const buf = await fetch(src, { cache: 'no-store' }).then((r) => r.arrayBuffer());
    return hexSha(buf);
  }

  // ---- the trusted boot cache (sw.js) -------------------------------------------------------------
  //
  // On this origin the service worker answers a navigation with the entry page the browser already
  // trusted (index.html plus the bootstrap.js it SRI-pins), from BOOT_CACHE. When THAT copy is what is
  // running, it may adopt new served bytes, but only after the box answers, over the ctrl channel bound to
  // the box key pinned by Trust, that exactly those hashes are in its signed pin set.
  // SAFETY: When the SERVED bytes are what is running (no worker, no cache, first contact), they never ask
  // the box and never adopt anything on its word: a changed pin gets the manual card. Code that has not
  // been trusted yet cannot be the thing that decides it is trusted.
  const BOOT_CACHE = 'tt-boot-v1';
  const BOOT_PATHS = ['/', '/assets/bootstrap.js', '/assets/sw.js'];
  const BOOT_WAIT_MS = 8000;
  const BOOT_RELOAD_GAP_MS = 60 * 1000;
  const BOOT_ACTIVATE_MS = 5000;
  const bootKey = (k) => location.origin + '/__tt_boot__/' + k;
  // Did the worker hand THIS document the cached entry page and its bootstrap.js? No answer reads as no,
  // and no only ever leads to the manual card.
  // { soon, late }: the one answer, waited for 500 ms (a connect must not be held up) or BOOT_WAIT_MS (the offline
  // open, where nothing else is coming: a slow phone's late yes must not hide the saved chat).
  function bootFromCache() {
    let answer;
    const said = new Promise((res) => { answer = res; });
    // The worker just answered this navigation, so it is awake; an older worker never answers at all.
    const within = (ms) => new Promise((res) => { const t = setTimeout(() => res(false), ms); said.then((v) => { clearTimeout(t); res(v); }); });
    try {
      const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
      if (!sw || typeof MessageChannel !== 'function') answer(false);
      else {
        const ch = new MessageChannel();
        ch.port1.onmessage = (e) => answer(!!(e.data && e.data.type === 'tt-boot-a' && e.data.cached === true));
        sw.postMessage({ type: 'tt-boot-q' }, [ch.port2]);
      }
    } catch (e) { answer(false); }
    return { soon: within(500), late: within(BOOT_WAIT_MS) };
  }
  // What this origin serves right now, read as DATA and never executed: body, hash and headers of each
  // pinned path. null on any failure, and bounded.
  async function bootServed() {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = setTimeout(() => { try { ctl && ctl.abort(); } catch (e) {} }, BOOT_WAIT_MS);
    try {
      const got = await Promise.all(BOOT_PATHS.map(async (p) => {
        const r = await fetch(p + '?ttpin=' + Date.now(), { cache: 'no-store', redirect: 'error', credentials: 'same-origin', signal: ctl ? ctl.signal : undefined });
        if (!r.ok) throw new Error('http ' + r.status);
        const body = await r.arrayBuffer();
        return { body: body, sha: await hexSha(body), headers: r.headers };
      }));
      const out = {};
      BOOT_PATHS.forEach((p, i) => { out[p] = got[i]; });
      return out;
    } catch (e) { return null; } finally { clearTimeout(t); }
  }
  async function bootMeta() {
    try { const r = await (await caches.open(BOOT_CACHE)).match(bootKey('meta.json')); return r ? await r.json() : null; } catch (e) { return null; }
  }
  // The entry page's own SRI for its bootstrap must name exactly this bootstrap body. Each path is pinned on
  // its own, so two individually signed bytes can still be a pair the browser refuses to run; caching such a
  // pair would leave a page with no script and no way out.
  async function bootPairOk(indexBody, bootBody) {
    try {
      const html = new TextDecoder().decode(indexBody);
      const m = /<script src="(\/assets\/bootstrap\.js\?v=[0-9a-f]+)" integrity="(sha256-[A-Za-z0-9+/]+=*)"/.exec(html);
      if (!m) return '';
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bootBody));
      let bin = ''; for (let i = 0; i < d.length; i++) bin += String.fromCharCode(d[i]);
      return ('sha256-' + btoa(bin)) === m[2] ? m[1] : '';
    } catch (e) { return ''; }
  }
  // SAFETY: The cached copy's headers come from nothing the origin sent: headers are not pinned, so one
  // response could otherwise plant a CSP that blocks the page's own config script (a copy that can never ask
  // the box again), drop frame-ancestors, or add a report endpoint. The policy is the one the PINNED page
  // carries in <meta name="tt-boot-csp"> (web/build.mjs; web/boot-csp.test.mjs holds it equal to the box
  // origin's served policy minus the report directives), checked to allow 'self' and every inline script the
  // page has, to carry exactly one object-src 'none', plus frame-ancestors for this origin's own locator.
  // Anything else: no cached copy.
  async function bootCsp(indexBody) {
    try {
      const html = new TextDecoder().decode(indexBody);
      const labels = String(location.hostname || '').toLowerCase().split('.');
      const base = labels.slice(1).join('.');
      if (!/^sec-[0-9a-f]{32}$/.test(labels[0] || '') || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(base)) return '';
      const m = /<meta name="tt-boot-csp" content="([^"<>]*)">/.exec(html);
      if (!m) return '';
      const policy = m[1].trim();
      // By directive NAME, never by substring: a host such as sandbox.<base> must not trip a check.
      const dirs = policy.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]);
      const names = dirs.map((d) => d[0].toLowerCase());
      if (['frame-ancestors', 'report-uri', 'report-to', 'sandbox'].some((n) => names.indexOf(n) >= 0)) return '';
      const sd = dirs.filter((d) => d[0].toLowerCase() === 'script-src');
      if (sd.length !== 1) return '';
      const src = sd[0].slice(1);
      if (src.indexOf("'self'") < 0 || src.indexOf("'none'") >= 0) return '';
//#if TT_BOOT_NEXT
//+      // The script-src directive is an allow-list. A policy that also names a host, a scheme other than
//+      // blob: (the tiny tier's box-verified card, ttyd and toolbar) or any keyword is not cached.
//+      if (src.some((t) => t !== "'self'" && t !== 'blob:' && !/^'sha256-[A-Za-z0-9+/]+=*'$/.test(t))) return '';
//#endif
      // Exactly object-src 'none'. An <object> or <embed> skips the worker, and a browser ignores
      // 'none' when any other source shares the directive, so a wider list does not block.
      const od = dirs.filter((d) => d[0].toLowerCase() === 'object-src');
      if (od.length !== 1 || od[0].length !== 2 || od[0][1] !== "'none'") return '';
//#if TT_BOOT_NEXT
//+      // Exactly base-uri 'none', so an injected <base> cannot re-point relative URLs.
//+      const bd = dirs.filter((d) => d[0].toLowerCase() === 'base-uri');
//+      if (bd.length !== 1 || bd[0].length !== 2 || bd[0][1] !== "'none'") return '';
//#endif
      let inline = 0;
      for (const sm of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
        const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sm[1])));
        let bin = ''; for (let i = 0; i < d.length; i++) bin += String.fromCharCode(d[i]);
        if (src.indexOf("'sha256-" + btoa(bin) + "'") < 0) return '';
        inline++;
      }
      if (!inline) return '';
      return policy + '; frame-ancestors https://sh.' + base;
    } catch (e) { return ''; }
  }
  function bootIndexHeaders(csp) {
    return new Headers({ 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' });
  }
  // Make `served` the trusted copy. true only when the cache now holds exactly these bytes. The meta entry
  // goes last: until it lands, the worker's hash check fails and it serves the network, never a mixed pair.
  async function bootSeed(served) {
    try {
      const src = await bootPairOk(served['/'].body, served['/assets/bootstrap.js'].body);
      const csp = src ? await bootCsp(served['/'].body) : '';
      if (!src || !csp) return false;
      const c = await caches.open(BOOT_CACHE);
      // Content-addressed bodies, meta last: until the meta flips, readers keep the previous copy intact.
      await c.put(bootKey('index.' + served['/'].sha + '.html'), new Response(served['/'].body, { headers: bootIndexHeaders(csp) }));
      await c.put(bootKey('bootstrap.' + served['/assets/bootstrap.js'].sha + '.js'), new Response(served['/assets/bootstrap.js'].body, { headers: { 'content-type': 'text/javascript; charset=utf-8' } }));
      const meta = { v: 1, bootSrc: src, at: Date.now() };
      for (const p of BOOT_PATHS) meta[p] = served[p].sha;
      await c.put(bootKey('meta.json'), new Response(JSON.stringify(meta), { headers: { 'content-type': 'application/json' } }));
      const back = await bootMeta();
      if (!back || !BOOT_PATHS.every((p) => back[p] === served[p].sha)) return false;
      // Nothing is deleted here: a page that got the previous copy may still be loading its script, and another
      // tab may be seeding. Older bodies are pruned on a later load that changes nothing (bootPrune).
      return bootCacheUsable();
    } catch (e) { return false; }
  }
  // Drop every body the current meta does not name, on a load where nothing changed: by then no page is still
  // loading an older copy's script. Re-read per key, so a meta another tab just flipped keeps its bodies.
  async function bootPrune() {
    try {
      const c = await caches.open(BOOT_CACHE);
      for (const req of await c.keys()) {
        const now = await bootMeta();
        if (!now) return;
        const live = [bootKey('meta.json'), bootKey('index.' + now['/'] + '.html'), bootKey('bootstrap.' + now['/assets/bootstrap.js'] + '.js')];
        if (live.indexOf(req.url) < 0) await c.delete(req);
      }
    } catch (e) {}
  }
  // Re-derive the cached copy's CSP from its own pinned body (same body, same meta: nothing new is trusted),
  // so a copy cached by an older release's rules converges on this release's.
  async function bootRefreshCsp(meta) {
    try {
      const c = await caches.open(BOOT_CACHE);
      const key = bootKey('index.' + meta['/'] + '.html');
      const cur = await c.match(key);
      if (!cur) return;
      const body = await cur.arrayBuffer();
      if ((await hexSha(body)) !== meta['/']) return;   // only ever the pinned body the meta names
      const csp = await bootCsp(body);
      if (csp && csp !== cur.headers.get('content-security-policy')) await c.put(key, new Response(body, { headers: bootIndexHeaders(csp) }));
    } catch (e) {}
  }
  // Whether a trusted copy exists that the worker would serve: the meta, both bodies hashing to it, and a
  // pair SRI accepts. The same test the worker makes before it answers a navigation from the cache.
  async function bootCacheUsable() {
    try {
      const meta = await bootMeta();
      if (!meta || meta.v !== 1 || typeof meta.bootSrc !== 'string' || !meta.bootSrc) return false;
      const c = await caches.open(BOOT_CACHE);
      const ir = await c.match(bootKey('index.' + meta['/'] + '.html')), jr = await c.match(bootKey('bootstrap.' + meta['/assets/bootstrap.js'] + '.js'));
      if (!ir || !jr) return false;
      const ib = await ir.arrayBuffer(), jb = await jr.arrayBuffer();
      return (await hexSha(ib)) === meta['/'] && (await hexSha(jb)) === meta['/assets/bootstrap.js'] && (await bootPairOk(ib, jb)) === meta.bootSrc;
    } catch (e) { return false; }
  }
  // Let a waiting worker take over. Called only once the served sw.js is the trusted one.
  // SAFETY: First re-check the script, so the worker let in is the one installed from what the origin serves
  // NOW (which the caller has just hashed and the box has vouched for, or which is unchanged), not one the
  // browser installed earlier from bytes nobody checked. Bounded: no answer means nothing is let in.
  // `expectSha` is the sw.js hash the box vouched for (or the one already trusted). After update(), what the
  // origin serves is hashed again and nothing is let in unless it is still exactly that.
  async function bootActivateSw(expectSha) {
    try {
      if (!/^[0-9a-f]{64}$/.test(String(expectSha || ''))) return;
      const reg = await navigator.serviceWorker.getRegistration('/');
      if (!reg) return;
      // ONE deadline for the whole check, the re-hash body included: a stalled origin costs at most this.
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      let late = false;
      const t = setTimeout(() => { late = true; try { ctl && ctl.abort(); } catch (e) {} }, BOOT_ACTIVATE_MS);
      let ok = false;
      try {
        const up = await Promise.race([reg.update().then(() => true, () => false), new Promise((res) => setTimeout(() => res(false), BOOT_ACTIVATE_MS))]);
        // Nothing to let in: skip the re-hash, which would only cost a fetch on every unchanged load.
        if (up && !late && (reg.installing || reg.waiting)) {
          const r = await Promise.race([
            fetch('/assets/sw.js?ttpin=' + Date.now(), { cache: 'no-store', redirect: 'error', credentials: 'same-origin', signal: ctl ? ctl.signal : undefined })
              .then(async (x) => (x.ok ? hexSha(await x.arrayBuffer()) : '')),
            new Promise((res) => setTimeout(() => res(''), BOOT_ACTIVATE_MS)),
          ]);
          ok = !late && r === expectSha;
        }
      } catch (e) { ok = false; } finally { clearTimeout(t); }
      if (!ok) return;
      const w = reg.installing || reg.waiting;
      if (w && w.scriptURL === location.origin + '/assets/sw.js') w.postMessage({ type: 'tt-sw-activate' });
    } catch (e) {}
  }
  // The box's verdict on exactly these (path, hash) pairs: 'yes' (all pinned), 'no' (one is not in its
  // signed set), 'rollback' (the older signed slot over a copy that holds the newest), 'unknown' (an older
  // box, pins off, a path it does not pin) or 'silent' (no answer reached us; ask again next load).
  async function bootAsk(sess, served, paths, meta) {
    try {
      const q = paths.map((p) => 'f=' + encodeURIComponent(p + ' ' + served[p].sha)).join('&');
      const r = await Promise.race([
        ctrlFetch(sess.ctrl, sess.pend, sess.seq, '/__termtether/pin-check?' + q),
        new Promise((res) => setTimeout(() => res(null), BOOT_WAIT_MS)),
      ]);
      // No answer at all (a timeout, a dropped channel) is not the box's answer: anything on the path can
      // cause it, so it must never lead to a card that adopts the served bytes. Only an authenticated
      // answer the box actually sent (an older box's 404, pins off, a path it does not pin) is 'unknown'.
      if (!r) return 'silent';
      if (r.status !== 200) return 'unknown';
      let j = null;
      try { j = JSON.parse(new TextDecoder().decode(r.body)); } catch (e) { return 'unknown'; }   // the box's answer, unreadable
      if (!j || j.enforced !== true || !Array.isArray(j.files)) return 'unknown';
      const states = paths.map((p) => {
        const f = j.files.find((x) => x && x.path === p && x.sha256 === served[p].sha);
        if (!f) return '';
        // SAFETY: The older of the box's two signed slots is not adopted over a copy that is already the
        // newest: that would let the origin roll the trusted copy back one release.
        if (f.state === 'pinned' && typeof f.newest === 'string' && f.newest !== f.sha256 && meta && meta[p] === f.newest) return 'rollback';
        return f.state;
      });
      if (states.indexOf('unpinned') >= 0) return 'no';
      if (states.indexOf('rollback') >= 0) return 'rollback';
      return states.every((s) => s === 'pinned') ? 'yes' : 'unknown';
    } catch (e) { return 'silent'; }
  }
  // One silent reload per handle per minute into the bytes just adopted, so a cache that will not take a
  // write can never become a reload loop.
  function bootReloadOk() {
    try {
      const k = ttBootPinKey() + ':reload';
      const now = Date.now();
      const last = Number(sessionStorage.getItem(k)) || 0;
      if (last && now >= last && now - last < BOOT_RELOAD_GAP_MS) return false;
      sessionStorage.setItem(k, String(now));
      return true;
    } catch (e) { return false; }
  }
  // The trusted copy's gate, run after the box handshake. true: load the app. false: a card owns the screen.
  // `servedP` was started before the box handshake, so the three fetches overlap it.
  async function bootGate(sess, servedP) {
    const served = await servedP;
    const meta = await bootMeta();
    // Cannot read what is served: keep running the trusted copy.
    if (!served || !meta) { try { ui.diag({ err: 'boot-unread' }); } catch (e) {} return true; }
    const changed = BOOT_PATHS.filter((p) => served[p].sha !== meta[p]);
    if (!changed.length) { await bootRefreshCsp(meta); bootPrune(); bootActivateSw(meta['/assets/sw.js']); return true; }
    const verdict = await bootAsk(sess, served, changed, meta);
    // The origin serves the older signed slot while this copy already holds the newest: keep running this
    // copy, with no card. Offering to trust it would teach a click-through and roll the copy back.
    // Kept running with no card: say why on the status line, so a copy that keeps declining is visible.
    if (verdict === 'rollback' || verdict === 'silent') { try { ui.diag({ err: 'boot-' + verdict }); } catch (e) {} return true; }
    if (verdict === 'yes' && await bootSeed(served)) {
      try { localStorage.setItem(ttBootPinKey(), served['/assets/bootstrap.js'].sha); } catch (e) {}
      await bootActivateSw(served['/assets/sw.js'].sha);
      // Only a new page or bootstrap needs a reload; a sw.js-only change is in force once the worker swaps.
      const pageChanged = changed.indexOf('/') >= 0 || changed.indexOf('/assets/bootstrap.js') >= 0;
      if (pageChanged && bootReloadOk()) { location.reload(); return false; }
      return true;
    }
    // The box said yes but the bytes could not become the cached copy (SRI would refuse the pair, its CSP
    // falls short, the cache would not take the write): keep running this copy, with no card to click.
    if (verdict === 'yes') { try { ui.diag({ err: 'boot-seed-failed' }); } catch (e) {} return true; }
    const rows = changed.map((p) => ({ path: p, had: meta[p], got: served[p].sha }));
    if (verdict === 'no') { showBootUnsigned(rows, () => loadApp(sess)); return false; }
    showBootChanged(served['/assets/bootstrap.js'].sha, meta['/assets/bootstrap.js'], served, rows, () => loadApp(sess));
    return false;
  }
  // The trusted copy failed the box identity check, so it never connects and never asks the box to replace it.
  // When the origin serves another page or bootstrap, that can be this copy being too old for the box. Show the
  // manual card with the served hashes instead of a dead end. true: the card owns the screen.
  // SAFETY: Nothing is adopted without the owner's Trust on that card. A copy that matches what is served, a key
  // GitHub refused (gist-key-mismatch, owner-mismatch), and a failure a newer box cannot cause (a bad signature,
  // fingerprint, DTLS or nonce: those point to tampering, not to an old copy) still stop at the failure card.
  async function bootStaleCard(servedP, m) {
    try {
      if (!/^identity: /.test(m) || /^identity: (gist-key-mismatch|owner-mismatch|bad-sig|dtls-mismatch|fp-mismatch|nonce-mismatch)$/.test(m)) return false;
      const served = await servedP, meta = await bootMeta();
      if (!served || !meta || ['/', '/assets/bootstrap.js'].every((p) => served[p].sha === meta[p])) return false;
      const rows = BOOT_PATHS.filter((p) => served[p].sha !== meta[p]).map((p) => ({ path: p, had: meta[p], got: served[p].sha }));
      showBootChanged(served['/assets/bootstrap.js'].sha, meta['/assets/bootstrap.js'], served, rows, () => { throw new Error('boot-seed-failed'); }, m.slice(10, 60));
      return true;
    } catch (e) { return false; }
  }
  // The running bytes are the served ones and the owner has trusted them (the pin matches, or it was set on
  // first use), and NO trusted copy exists: record them as one, so the next load runs from the cache. This is
  // first contact, the same trust the pin itself records.
  // SAFETY: It never replaces a usable trusted copy and never lets a waiting worker in: once a trusted copy
  // exists, only that copy (with the box's yes, or the owner's Trust on its own card) may change it.
  async function bootAdoptRunning(sha) {
    try {
      if (!('serviceWorker' in navigator) || typeof caches === 'undefined') return;
      if (await bootCacheUsable()) return;
      // A build whose bytes cannot become a cached copy (no tt-boot-csp policy, e.g. a self-host build without
      // an enforced CSP) tries once per tab session, not on every load.
      try { if (sessionStorage.getItem(ttBootPinKey() + ':noseed') === sha) return; } catch (e) {}
      const served = await bootServed();
      if (!served || served['/assets/bootstrap.js'].sha !== sha) return;
      if (!(await bootSeed(served))) { try { sessionStorage.setItem(ttBootPinKey() + ':noseed', sha); } catch (e) {} }
    } catch (e) {}
  }


  // Cache Storage of the box-served bundle. Keys are content-addressed; the box hash over
  // ctrl is the only authority for running toolbar/ttyd. Keep this block small — it is pinned.
  const BUNDLE_CACHE = 'tt-bundle-v1';
  const bundlePointerKey = () => 'tt_bundle:' + (ttHandle() || '?');
  // The bundle the box ATTESTED on this device's last load (the pointer above is also written for an older box that
  // sends no attestation). Only this one may run with no link (openOffline).
  const bundleOkKey = () => 'tt_bundle_ok:' + (ttHandle() || '?');
  const bundlePartUrl = (hash, part) => 'https://tt.bundle/v1/' + hash + '/' + part;
  async function bundleId(parts) {
    const th = await hexSha(parts.toolbar);
    const dh = await hexSha(parts.ttyd);
    const ch = await hexSha(parts.card);
    return hexSha(new TextEncoder().encode(th + dh + ch));
  }
  async function bundleRead(hash) {
    try {
      const c = await caches.open(BUNDLE_CACHE);
      const one = async (part) => {
        const r = await c.match(bundlePartUrl(hash, part));
        if (!r || !r.ok) return null;
        return new Uint8Array(await r.arrayBuffer());
      };
      const toolbar = await one('toolbar'), ttyd = await one('ttyd'), card = await one('card');
      if (!toolbar || !ttyd || !card) return null;
      return { toolbar, ttyd, card };
    } catch (e) { return null; }
  }
  async function bundleWrite(hash, parts) {
    try {
      const c = await caches.open(BUNDLE_CACHE);
      const put = (part, bytes) => c.put(bundlePartUrl(hash, part), new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }));
      await put('toolbar', parts.toolbar); await put('ttyd', parts.ttyd); await put('card', parts.card);
      localStorage.setItem(bundlePointerKey(), hash);
      // Drop every other hash's parts. A bundle is ~987KB, so without this the cache grows by one
      // per agent release and the quota pressure that eventually reclaims it evicts the current
      // entry too. Mirrors bundle-cache.mjs stalePartUrls(); a failed prune must not fail the write.
      for (const req of await c.keys()) {
        const m = /^https:\/\/tt\.bundle\/v1\/([a-f0-9]{64})\/[a-z]+$/.exec(req.url || '');
        if (!m || m[1] !== hash) await c.delete(req);
      }
    } catch (e) {}
  }
  // Bundle hit/miss for the wake telemetry, decided here because only the stub knows.
  // `parts` only when the cached bytes self-hash to the box's attestation (the content-address rule);
  // else `why` is an ENUM, never a hash: no-attest | first (no pointer) | changed (pointer names an older
  // bundle) | evicted (pointer matches, bytes gone or not hashing to it).
  async function bundleLookup(attested) {
    if (!/^[a-f0-9]{64}$/.test(attested)) return { parts: null, why: 'no-attest' };
    let ptr = '';
    try { ptr = localStorage.getItem(bundlePointerKey()) || ''; } catch (e) {}
    const cached = await bundleRead(attested);
    if (cached) { const got = await bundleId(cached); if (got === attested) return { parts: cached, why: '' }; }
    return { parts: null, why: !ptr ? 'first' : (ptr !== attested ? 'changed' : 'evicted') };
  }
  // Resolve with `p`, or resolve anyway after `ms`. It bounds work that is nice-to-have: a stall in
  // it must cost a repaint, never the connect.
  const PAINT_BUDGET_MS = 2000;
  // Settles when `p` does, when it rejects, or after `ms` — whichever is first. It NEVER rejects: the
  // caller is on the connect path, where an unhandled rejection is indistinguishable from a hang,
  // so "best effort" has to mean it cannot throw either.
  function paintRace(p, ms) {
    return Promise.race([Promise.resolve(p).catch(() => {}), new Promise((res) => setTimeout(res, ms))]);
  }
  // Paint the cached connecting card so a return visit shows something instantly. PURELY cosmetic —
  // nothing downstream reads anything it produces.
  //
  // It must never be able to delay or abort the connect, and it is uniquely dangerous because it is the
  // only thing on the connect path gated on a value a PREVIOUS successful run wrote (`tt_bundle:<handle>`,
  // written at the end of loadApp). So it cannot run on a first visit and runs on every visit after —
  // meaning a defect here is invisible in cold testing and breaks every returning user.
  //
  // This runs one line ABOVE main()'s try. An uncaught throw here would be an unhandled rejection that
  // abandons main() before openCtrl() ever issues /ice; an unbounded await would stall it forever. Both
  // produce the same silence — no error UI, no console line, nothing on the wire — and the visit never
  // connects.
  //
  // So: the whole body cannot throw, and every await is bounded. Failure degrades to "no cached card".
  async function paintCachedCard() {
   try {
    let hash = '';
    try { hash = localStorage.getItem(bundlePointerKey()) || ''; } catch (e) {}
    if (!/^[a-f0-9]{64}$/.test(hash)) return;
    const cached = await bundleRead(hash);
    if (!cached || !cached.card || !cached.card.length) return;
    const self = await bundleId(cached);
    if (self !== hash) return;   // half-evicted: slim card, not eval
    // onload/onerror covers the normal outcomes; the race covers the one that would stall — a blob
    // <script> that fires neither.
    await paintRace(new Promise((res) => {
      const url = URL.createObjectURL(new Blob([cached.card], { type: 'text/javascript' }));
      const s = document.createElement('script');
      s.src = url; s.onload = () => res(); s.onerror = () => res();
      document.head.appendChild(s);
    }), PAINT_BUDGET_MS);
    try {
      const c = window.__termtetherConn;
      if (c && c.mount) c.mount();
      if (c && c.begin) c.begin();
    } catch (e) {}
    try { if (document.getElementById('termtethercard')) ui.hide(); } catch (e) {}
   } catch (e) { /* cosmetic only — a return visit must still connect */ }
  }

  // ---- Whose chat this device keeps ---------------------------------------------------------------
  // A copy of handle-keys.js's block (this file is pinned and cannot load a module); bootstrap.test.mjs asserts the two
  // are identical. Here for a sign-in stored before, or without, any toolbar: another person's drops what the last
  // owner kept.
  const KEPT_OWNER = 'termtetherOwnerSeen', KEPT_PARTS = 'termtetherPartsSeen', KEPT_CACHE = 'tt-parts-v1', KEPT_PRE = 'tt-part-', KEPT_OK = 'tt_bundle_ok:', KEPT_OWED = 'termtetherDropOwed';
  // 's:<the token's sub>', or '' for a token that names nobody.
  function ttWhoOf(token) {
    try {
      const p = String(token).split('.')[1];
      const sub = JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p.length / 4) * 4, '='))).sub;
      return typeof sub === 'string' && sub ? 's:' + encodeURIComponent(sub) : '';
    } catch (e) { return ''; }
  }
  // Empties a part's database, its key too, in one transaction. It is never deleted: a delete waits for every tab that
  // has the database open, and an open made meanwhile waits behind it, for good in some Chromium builds. Emptying waits
  // for no tab. -> the name once it is empty, else ''.
  function ttEmptyDb(idb, name) {
    return new Promise((ok) => {
      const r = idb.open(name);
      r.onupgradeneeded = () => r.transaction.abort();   // gone since it was listed: make none
      r.onerror = () => ok('');
      r.onsuccess = () => {
        const d = r.result, end = (n) => { d.close(); ok(n); };
        try {
          const all = Array.from(d.objectStoreNames);
          if (!all.length) return end(name);
          const t = d.transaction(all, 'readwrite');
          t.oncomplete = () => end(name); t.onabort = () => end('');
          all.forEach((n) => t.objectStore(n).clear());
        } catch (e) { end(''); }
      };
    });
  }
  // Every part's database that goes(name). all: nothing stays, and KEPT_OWED says so until each one is empty.
  async function ttEmptyDbs(goes, all) {
    try { if (all) localStorage.setItem(KEPT_OWED, '1'); } catch (e) {}
    const idb = window.indexedDB, list = idb && typeof idb.databases === 'function' ? await idb.databases() : [];
    const done = await Promise.all((list || []).map((d) => String(d && d.name)).filter(goes).map((n) => ttEmptyDb(idb, n).catch(() => '')));
    try { if (all && done.every(Boolean)) localStorage.removeItem(KEPT_OWED); } catch (e) {}
    return done.filter(Boolean);
  }
  // Still owed from a page before this one (it closed, or the browser did not answer): done now.
  try { if (localStorage.getItem(KEPT_OWED)) ttEmptyDbs((n) => n.indexOf(KEPT_PRE) === 0, true).catch(() => {}); } catch (e) {}
  // Clears what the optional parts keep on this device: each one's database tt-part-<name> and its tt-part-<name>:…
  // entries in this tab. `keep` names the parts that stay. With no list (a sign-out, another person) nothing stays,
  // and the kept parts list, page files, owner mark and attested-bundle mark (bootstrap.js) go
  // too. Without indexedDB.databases() no database is emptied (a part's own scope check still applies). -> a promise of the database names emptied; it never rejects.
  function ttDropKept(keep) {
    const all = !Array.isArray(keep), stays = (n) => !all && keep.indexOf(n.slice(KEPT_PRE.length).split(':')[0]) >= 0;
    const goes = (n) => String(n).indexOf(KEPT_PRE) === 0 && !stays(String(n));
    const jobs = [];
    try { if (all) Object.keys(localStorage).filter((k) => k === KEPT_OWNER || k === KEPT_PARTS || k.indexOf(KEPT_OK) === 0).forEach((k) => localStorage.removeItem(k)); } catch (e) {}
    try { Object.keys(sessionStorage).filter(goes).forEach((k) => sessionStorage.removeItem(k)); } catch (e) {}
    try { if (all) jobs.push(caches.delete(KEPT_CACHE).catch(() => {})); } catch (e) {}
    const dbs = ttEmptyDbs(goes, all).catch(() => []);
    // A browser whose database call never answers holds up no sign-in.
    let t = null;
    return Promise.race([Promise.all([dbs].concat(jobs)).then((x) => x[0]), new Promise((ok) => { t = setTimeout(() => ok([]), 3000); })])
      .then((ns) => { clearTimeout(t); return ns; });
  }
  // A new sign-in is stored: what is kept stays only when the box last called this same person the owner (null). Else
  // it goes: the promise says when, for the page to wait on.
  function ttKeptFor(token) {
    let seen = null;
    try { seen = localStorage.getItem(KEPT_OWNER); } catch (e) {}
    const who = ttWhoOf(token);
    return who && seen === who ? null : ttDropKept();
  }

  // ---- The offline cold open ------------------------------------------------------------------------
  // With the device offline, or the connect itself failed on the network (main(): NET_FAIL and no-route only), a
  // page whose last UI was a part's (shell-full.js keeps its name in `termtetherUi`) and that holds a sign-in may
  // run the bundle this box attested on this device in the last BUNDLE_OK_MAX_MS: its bytes must still hash to that
  // attestation, and this document must be the trusted boot copy. Device storage then decides what runs, as it does
  // for the boot copy. It runs with window.__ttOffline = { hash }. The tunnel (ctrl-tunnel.js) adopts no peer and
  // sends nothing on a link until the box attests that hash again, and reloads on any other answer. A page whose
  // last UI was the terminal, or that has no attested bundle, gets the error card from main().
  // Record the bundle that runs as the one the box attested, only when it is (got: its content id).
  // The mark is "<hash> <ms> <who> <box> <label>": who is the signed-in person (ttWhoOf; 's:' on a box with no id
  // host), box the key pinned for this handle (its x), label this origin's own. One older than BUNDLE_OK_MAX_MS, dated
  // ahead of this clock, or naming any other person, box or origin opens nothing offline.
  const BUNDLE_OK_MAX_MS = 10 * 864e5;
  function bundleFor() {
    try {
      const who = idHost() ? ttWhoOf(accessToken()) : 's:', box = JSON.parse(localStorage.getItem(ttBoxKey()) || '{}').x;
      return who && typeof box === 'string' && box ? who + ' ' + box + ' ' + ttOriginLabel() : '';
    } catch (e) { return ''; }
  }
  function bundleOkNote(got, attested) {
    const whose = bundleFor();
    try { if (whose && /^[a-f0-9]{64}$/.test(got) && got === attested) localStorage.setItem(bundleOkKey(), got + ' ' + Date.now() + ' ' + whose); else localStorage.removeItem(bundleOkKey()); } catch (e) {}
  }
  function offlinePart() {
    try { const v = localStorage.getItem('termtetherUi') || ''; return v !== 'terminal' && /^[a-z][a-z0-9-]{0,39}$/.test(v); } catch (e) { return false; }
  }
  // The hash openOffline may run here, or ''. Nothing is run or fetched to say so.
  function offlineHash(trusted) {
    try {
      if (!trusted || !offlinePart()) return '';
      // A held sign-in, as a connect would need (the same test as window.__ttHoldsSignIn).
      const now = Date.now();
      if (idHost() && (accountRefused(now) || !accessToken())) return '';
      const [hash, at, ...whose] = String(localStorage.getItem(bundleOkKey()) || '').split(' ');
      if (whose.length !== 3 || whose.join(' ') !== bundleFor()) return '';
      if (!/^[a-f0-9]{64}$/.test(hash) || !(now - Number(at) <= BUNDLE_OK_MAX_MS) || Number(at) > now + 60000) return '';
      return hash;
    } catch (e) { return ''; }
  }
  async function openOffline(trusted) {
    try {
      const hash = offlineHash(trusted);
      if (!hash) return false;
      // Who the mark was just matched to. The toolbar runs before the page's own scripts (renderApp), handle-keys.js
      // among them, so it is told here.
      const who = bundleFor().split(' ')[0];
      const parts = await bundleRead(hash);
      if (!who || !parts || (await bundleId(parts)) !== hash) return false;
      // No peer of this load's connect is adopted offline: the tunnel builds its own and has the box attest first.
      try { const b = window.__ttBootRtc; window.__ttBootRtc = null; if (b && b.pc) b.pc.close(); } catch (e) {}
      Object.defineProperty(window, '__ttOffline', { value: Object.freeze({ hash, who }), writable: false, configurable: false, enumerable: false });
      renderApp(parts.toolbar, parts.ttyd);
      return true;
    } catch (e) { return false; }
  }

  // ---- Straight to the part ----------------------------------------------------------------
  // Online, a box last open on a part's UI (the agent chat) opens that UI at once from the attested bundle, exactly as
  // the offline cold open does, instead of the card: the tunnel links in the background, has the box attest the
  // bundle and its parts again before it uses the link (ctrl-tunnel.js _offAttest), and the bar shows the load. It
  // runs only where openOffline would (offlineHash: the trusted copy, a held sign-in, this person's and this box's
  // mark within BUNDLE_OK_MAX_MS), and only when the origin serves exactly the trusted copy within EARLY_SERVED_MS: a
  // copy to adopt, or no answer, takes the connect below, where bootGate decides. A box last open on the terminal
  // never gets here (offlinePart).
  const EARLY_SERVED_MS = 1500;
  // Can this device run that part for this person? What the toolbar's partsOffline asks: the box last called them owner,
  // and the kept parts list names the part with every one of its files kept. Otherwise there is no chat to open on.
  async function partKept() {
    try {
      const ui = localStorage.getItem('termtetherUi'), who = bundleFor().split(' ')[0];
      if (!who || localStorage.getItem(KEPT_OWNER) !== who) return false;
      const p = JSON.parse(localStorage.getItem(KEPT_PARTS) || '[]').find((x) => x && x.name === ui);
      if (!p || !p.pages.length) return false;
      const c = await caches.open(KEPT_CACHE);
      return (await Promise.all(p.pages.map((g) => c.match('https://tt.parts/v1/' + encodeURIComponent(String(g.sri)))))).every(Boolean);
    } catch (e) { return false; }
  }
  async function earlyOpen(trusted, servedP) {
    try {
      if (!servedP || !offlineHash(trusted)) return false;
      const [served, meta] = await Promise.all([paintRace(servedP, EARLY_SERVED_MS), bootMeta()]);
      if (!served || !meta || BOOT_PATHS.some((p) => !served[p] || served[p].sha !== meta[p])) return false;
      if (!(await partKept()) || !(await openOffline(trusted))) return false;
      // What bootGate does for a copy that matches what is served.
      try { Promise.resolve(bootRefreshCsp(meta)).catch(() => {}); bootPrune(); bootActivateSw(meta['/assets/sw.js']); } catch (e) {}
      return true;
    } catch (e) { return false; }
  }

  // ---- Keep trying ---------------------------------------------------------------
  // A copy of keep-trying.mjs (this file is pinned and cannot load a module); bootstrap.test.mjs asserts
  // the bodies are identical, and keep-trying.test.mjs drives the module. Read its header for the rules.
  const KT_KEY = 'tt_keeptry';
  // The wait after attempt n (1-based), in ms. `r` is a random number in [0, 1).
  function keepTryDelay(n, r) {
    const base = Math.min(30000, 2000 * Math.pow(2, Math.max(0, Math.min(10, n - 1))));
    return Math.round(base * (0.8 + 0.4 * r));
  }

  // The attempt count a Keep-trying reload carried into this load (0 for none), removed as it is read.
  function keepTryTake(store, key) {
    let v = '';
    try { v = String(store.getItem(key) || ''); store.removeItem(key); } catch (e) { return 0; }
    return /^[1-9][0-9]{0,5}$/.test(v) ? Number(v) : 0;
  }

  // o: { probe() -> Promise<'up'|'down'|'unknown'>, reload(attempt), paint(state), attempt (carried count),
  //      win (setTimeout/clearTimeout/addEventListener/removeEventListener), doc (visibilityState and events),
  //      now(), random() }
  // paint gets { phase: 'probe'|'wait'|'load'|'stopped', attempt, secs }.
  function keepTrying(o) {
    const w = o.win, d = o.doc;
    // `probing` is the gen of the probe in flight (-1: none). Stop bumps gen, so a click after Stop probes at once
    // instead of waiting on the stopped run's probe, whose answer is then dropped.
    let n = Math.max(0, Number(o.attempt) || 0), resumed = n > 0, on = false, probing = -1, gen = 0, timer = 0, tick = 0, due = 0;
    const busy = () => probing === gen;
    const clear = () => { if (timer) w.clearTimeout(timer); if (tick) w.clearTimeout(tick); timer = 0; tick = 0; };
    const show = () => {
      tick = 0;
      if (!on || busy()) return;
      const left = Math.max(0, due - o.now());
      o.paint({ phase: 'wait', attempt: n, secs: Math.ceil(left / 1000) });
      if (left > 0) tick = w.setTimeout(show, (left % 1000) || 1000);
    };
    const wait = () => {
      clear();
      const ms = keepTryDelay(Math.max(1, n), o.random());
      due = o.now() + ms;
      timer = w.setTimeout(attempt, ms);
      show();
    };
    async function attempt() {
      if (!on || busy()) return;
      clear();
      const g = gen;
      probing = g;
      n += 1;
      o.paint({ phase: 'probe', attempt: n, secs: 0 });
      let r = 'down';
      try { r = await o.probe(); } catch (e) { r = 'down'; }
      if (probing === g) probing = -1;
      if (!on || g !== gen) return;
      if (r === 'up' || r === 'unknown') {
        on = false;
        detach();
        o.paint({ phase: 'load', attempt: n, secs: 0 });
        o.reload(n);
        return;
      }
      wait();
    }
    const now = () => { if (on && !busy()) attempt(); };
    const onVis = () => { if (d.visibilityState === 'visible') now(); };
    function attach() { w.addEventListener('online', now); d.addEventListener('visibilitychange', onVis); }
    function detach() { w.removeEventListener('online', now); d.removeEventListener('visibilitychange', onVis); }
    return {
      start() {
        if (on) return;
        on = true;
        attach();
        // Only the run a reload carried in waits first; a click (also after Stop) tries at once.
        if (resumed) { resumed = false; wait(); } else attempt();
      },
      stop() {
        if (!on) return;
        on = false;
        gen += 1;
        clear();
        detach();
        o.paint({ phase: 'stopped', attempt: n, secs: 0 });
      },
      running: () => on,
    };
  }
  // The attempt count this load was reloaded with by Keep trying, taken (and removed) once, at load.
  let ktCarried = 0;
  try { ktCarried = keepTryTake(window.sessionStorage, KT_KEY); } catch (e) {}

  const ui = (function () {
    let el = document.getElementById('ttboot');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ttboot';
      const mount = () => { (document.body || document.documentElement).appendChild(el); };
      if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
    }
    // The Default (dark) theme's tokens, the same literals the connect card paints with
    // (card-theme.test.mjs), so the stub and the card that replaces it are one palette. bootstrap.test.mjs pins it.
    el.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#0e0e0e;color:#e3e3e3;font:15px/1.4 system-ui,sans-serif;padding:24px;text-align:center';
    el.textContent = '';
    const msg = document.createElement('div');
    msg.textContent = 'Connecting...';
    el.appendChild(msg);
    // Minimal transport line on the pinned stub — ICE/gathering/candidate types are knowable
    // here, before conn-card (which rides the ctrl channel) can load. A spinner alone leaves a failure
    // reported as "it just spins".
    const detail = document.createElement('div');
    detail.style.cssText = 'margin-top:10px;font-size:12px;color:#8e918f;max-width:380px;word-break:break-word;line-height:1.45';
    el.appendChild(detail);
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy status';
    copyBtn.style.cssText = 'display:none;margin-top:10px;padding:6px 14px;border:0;border-radius:999px;background:#282a2c;color:#ababab;font-size:12px;cursor:pointer';
    el.appendChild(copyBtn);
    // Every TERMINAL card (an error, sign-in, trust) carries a way out that is not a hard
    // reload. Progress lines (set) hide it; fail() and actions() show it. A plain reload re-runs the whole
    // stub: a fresh offer, a fresh token read, the bundle re-attested.
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.textContent = 'Reload';
    reloadBtn.style.cssText = 'display:none;margin-top:14px;padding:8px 18px;border:0;border-radius:999px;background:#282a2c;color:#e3e3e3;font-size:14px;cursor:pointer';
    reloadBtn.addEventListener('click', () => { try { location.reload(); } catch (e) {} });
    // Keep trying, beside Reload on a can't-reach card (a fail() given a probe). While it runs the
    // same button is Stop, and the line under the row counts down. set() and actions() end it.
    const keepBtn = document.createElement('button');
    keepBtn.type = 'button';
    keepBtn.textContent = 'Keep trying';
    keepBtn.style.cssText = reloadBtn.style.cssText + ';margin-left:8px';
    const keepLine = document.createElement('div');
    keepLine.style.cssText = 'display:none;margin-top:10px;font-size:13px;color:#ababab';
    const btnRow = document.createElement('div');
    btnRow.appendChild(reloadBtn);
    btnRow.appendChild(keepBtn);
    el.appendChild(btnRow);
    el.appendChild(keepLine);
    let keep = null, keepProbe = null;
    function keepPaint(st) {
      const on = st.phase !== 'stopped';
      keepBtn.textContent = on ? 'Stop' : 'Keep trying';
      keepLine.style.display = on ? 'block' : 'none';
      keepLine.textContent = st.phase === 'probe' ? 'Checking your box... · attempt ' + st.attempt
        : st.phase === 'wait' ? 'Trying again in ' + st.secs + ' s · attempt ' + st.attempt
          : st.phase === 'load' ? 'Your box answered. Loading...' : '';
    }
    function keepStart() {
      if (!keepProbe || (keep && keep.running())) return;
      keep = keepTrying({
        probe: keepProbe,
        // The one thing carried across the reload is the attempt count; nothing typed rides along.
        reload: (n) => { try { sessionStorage.setItem(KT_KEY, String(n)); } catch (e) {} try { location.reload(); } catch (e) {} },
        paint: keepPaint, attempt: ktCarried, win: window, doc: document,
        now: () => Date.now(), random: () => Math.random(),
      });
      ktCarried = 0;
      keep.start();
    }
    function keepOff() {
      if (keep) keep.stop();
      keep = null; keepProbe = null;
      keepBtn.style.display = 'none';
      keepLine.style.display = 'none';
    }
    keepBtn.addEventListener('click', () => { if (keep && keep.running()) keep.stop(); else keepStart(); });
    const stub = { phase: 'init', ice: '', gather: '', cands: [], signal: '?', retry: '', err: '' };
    function summary() {
      const types = [];
      for (let i = 0; i < stub.cands.length; i++) if (types.indexOf(stub.cands[i]) < 0) types.push(stub.cands[i]);
      return 'tt-stub phase=' + (stub.phase || '?')
        + ' ice=' + (stub.ice || '?')
        + ' gather=' + (stub.gather || '?')
        + ' cands=' + (types.length ? types.join(',') : 'none')
        + ' relay=' + (types.indexOf('relay') >= 0 ? 'yes' : 'no')
        + ' signal=' + (stub.signal || '?')
        + (stub.retry ? ' retry=' + stub.retry : '')
        + (stub.err ? ' err=' + stub.err : '');
    }
    function paintDetail() {
      const line = summary();
      detail.textContent = line;
      copyBtn.style.display = 'inline-block';
      try { window.__ttStubDiag = line; } catch (e) {}
    }
    copyBtn.addEventListener('click', () => {
      const line = summary();
      const done = () => { copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy status'; }, 1200); };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(line).then(done).catch(() => { try { window.prompt('Copy status', line); } catch (e) {} });
        } else { window.prompt('Copy status', line); }
      } catch (e) { try { window.prompt('Copy status', line); } catch (e2) {} }
    });
    function set(t) { msg.textContent = t; stub.phase = String(t || '').slice(0, 80); paintDetail(); reloadBtn.style.display = 'none'; keepOff(); }
    // `nodes`: an action under the message (the no-relay failure's Sign in), each on its own line. The status
    // line and Copy status stay: this is still a failure someone may need to report.
    // `probe`: this card is a can't-reach card, and Keep trying asks `probe` (keepTrying's contract) before it
    // reloads. A load that Keep trying reloaded into (ktCarried) carries on by itself.
    function fail(t, nodes, probe) {
      set(t);
      (nodes || []).forEach((n) => { const row = document.createElement('div'); row.style.marginTop = '14px'; row.appendChild(n); msg.appendChild(row); });
      reloadBtn.style.display = 'inline-block';
      if (typeof probe !== 'function') return;
      keepProbe = probe;
      keepBtn.style.display = 'inline-block';
      if (ktCarried) keepStart();
    }
    function diag(patch) { if (patch) Object.assign(stub, patch); paintDetail(); }
    function actions(nodes) {
      keepOff();
      msg.innerHTML = '';
      nodes.forEach((n) => msg.appendChild(n));
      detail.textContent = '';
      copyBtn.style.display = 'none';
      reloadBtn.style.display = 'inline-block';
    }
    function btn(label, fn) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label;
      b.style.cssText = 'margin-top:14px;padding:11px 22px;border:0;border-radius:999px;background:#a8c7fa;color:#062e6f;font-weight:700;cursor:pointer;font-size:15px';
      b.addEventListener('click', fn);
      return b;
    }
    function raise() { el.style.display = 'flex'; }
    function hide() { el.style.display = 'none'; }
    return { set, fail, diag, summary, actions, btn, raise, hide };
  })();

  function idHost() {
    return String(window.__TT_ID_HOST || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }
  function accessToken() {
    try { if (typeof window.__TT_AT === 'string' && window.__TT_AT) return window.__TT_AT; } catch (e) {}
    try {
      const t = localStorage.getItem(ttAtKey());
      if (!t) return '';
      const p = t.split('.'); if (p.length !== 3) return '';
      const pl = JSON.parse(atob(p[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p[1].length / 4) * 4, '=')));
      if (pl.exp && (Date.now() / 1000) > pl.exp - 60) { localStorage.removeItem(ttAtKey()); return ''; }
      return t;
    } catch (e) { return ''; }
  }
  function relayCap() {
    try {
      const c = localStorage.getItem(ttRelayKey());
      if (!c) return '';
      const exp = Number(String(c).split('.')[0]);
      if (!exp || (Date.now() / 1000) > exp - 30) { localStorage.removeItem(ttRelayKey()); return ''; }
      return c;
    } catch (e) { return ''; }
  }
  // Keep trying's probes. One small request each, and none of them sends anything typed.
  // aliveProbe: is the box's connector attached? signal /alive, behind the same relay cap and share gate as
  // /offer. 204 up, 503 (or 429, or no network) down. Anything else (no cap, a refused cap, a tier without the
  // route yet) is 'unknown', and Keep trying reloads, so the page itself shows what is wrong.
  async function aliveProbe() {
    const cap = relayCap();
    if (!cap) return 'unknown';
    let r;
    try { r = await fetch(sig('alive').url, { cache: 'no-store', credentials: 'include', headers: { 'x-tt-relay': cap } }); } catch (e) { return 'down'; }
    if (r.status === 204) return 'up';
    return (r.status === 503 || r.status === 429) ? 'down' : 'unknown';
  }
  // lookupProbe: does the origin lookup answer? A 429 or a 5xx is still down; any other answer reloads, and
  // the page then shows it (an unknown handle, say).
  async function lookupProbe(handle) {
    const base = ttBase();
    if (!base) return 'unknown';
    try {
      const r = await fetch('https://auth.' + base + '/__origin-hash?h=' + encodeURIComponent(handle), { cache: 'no-store' });
      return (r.status === 429 || r.status >= 500) ? 'down' : 'up';
    } catch (e) { return 'down'; }
  }
  // The relay cap expires (the echo Worker's RELAY_TTL_SEC; the cap carries its own exp), and the
  // identity token and the Access session can outlive it. Without a cap /ice answers 401, and a client
  // left on STUN-only is a spinner forever on any NAT that needs TURN.
  // The id host serves /relay-token to anyone holding a live Access session, so mint a new cap there
  // without a popup.
  //   * The ONLY place credentials go: https://<idHost>/relay-token, a bare host that the page baked in.
  //     A SIMPLE GET (no custom header, no body): a CORS preflight would be stopped by Cloudflare Access.
  //     redirect:'error' stops a lapsed Access session's 302 from carrying the request anywhere else (the
  //     fetch throws); the sign-in card is then the remedy.
  //   * The response's `exp` is a lifetime in seconds, not a timestamp: only the cap is kept (it encodes its
  //     own expiry, which relayCap() reads).
  //   * At most once per RELAY_REMINT_GAP_MS per handle per tab (sessionStorage, so a reload loop is bound
  //     too). A tab whose storage throws never re-mints: it signs in instead. `userAsked` (a click on Sign
  //     in) skips the gap, never the stamp.
  //   * Bounded by RELAY_REMINT_MS: a hung id host costs seconds, not the connect.
  // Returns the stored cap, or '' when nothing usable came back.
  const RELAY_REMINT_GAP_MS = 60 * 1000;
  const RELAY_REMINT_MS = 8000;
  const ttRelayRemintKey = () => ttRelayKey() + ':remint';
  async function remintRelayCap(userAsked) {
    const host = idHost();
    if (!/^[a-z0-9.-]+$/i.test(host)) return '';
    try {
      const now = Date.now();
      const last = Number(sessionStorage.getItem(ttRelayRemintKey())) || 0;
      if (!userAsked && last && now >= last && now - last < RELAY_REMINT_GAP_MS) return '';
      sessionStorage.setItem(ttRelayRemintKey(), String(now));
    } catch (e) { return ''; }
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = setTimeout(() => { try { ctl && ctl.abort(); } catch (e) {} }, RELAY_REMINT_MS);
    try {
      const r = await fetch('https://' + host + '/relay-token', { credentials: 'include', redirect: 'error', signal: ctl ? ctl.signal : undefined });
      if (!r.ok) return '';
      const j = await r.json();
      const cap = String((j && j.relayCap) || '');
      if (!/^[0-9]{1,12}\.[A-Za-z0-9_-]{16,128}$/.test(cap)) return '';
      localStorage.setItem(ttRelayKey(), cap);
      return relayCap();
    } catch (e) { return ''; } finally { clearTimeout(t); }
  }
  // The identity the BOX rejected, for DISPLAY ONLY — never an authz input. The box decides who may
  // open it (box-local authz); this only tells the person which account they are stuck as, because
  // "Sign in with GitHub" alone loops forever when Access keeps returning that same account.
  function atIdentity() {
    // DISPLAY ONLY. Unverified claims out of a token the box already refused — never a branch that grants.
    try {
      const t = localStorage.getItem(ttAtKey()); if (!t) return '';
      const p = t.split('.'); if (p.length !== 3) return '';
      const pl = JSON.parse(atob(p[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(p[1].length / 4) * 4, '=')));
      return String(pl.email || pl.sub || '').trim();
    } catch (e) { return ''; }
  }
  // Clearing our cached token is not enough to change accounts: the Access session cookie on the id host
  // re-mints the SAME identity, so the next sign-in returns the same rejected account. Access serves
  // /cdn-cgi/access/logout on any protected hostname and clears the whole team session.
  function signOutUrl() { const h = idHost(); return h ? 'https://' + h + '/cdn-cgi/access/logout' : ''; }
  // Which token did the sign-in popup just hand THIS tab? Only that one can prove a refusal is about the
  // account. The mark holds the token's tail (never the token: it already sits in localStorage) and when
  // it arrived, and goes stale after AT_FRESH_MS, so a token that connected fine and is refused hours
  // later (key rotation, a release) reads as the stale session it is.
  const AT_FRESH_MS = 5 * 60 * 1000;
  const ttAtFreshKey = () => ttAtKey() + ':fresh';
  function markAtFresh(tok) {
    try { sessionStorage.setItem(ttAtFreshKey(), JSON.stringify({ t: String(tok || '').slice(-32), at: Date.now() })); } catch (e) {}
  }
  // The box took this token, so it is not "just minted" any more. A refusal later in the
  // same 5 minutes (a revoke, a key rotation) is about a session that worked, not a verdict on the account.
  function clearAtFresh() {
    try { sessionStorage.removeItem(ttAtFreshKey()); } catch (e) {}
  }
  function atIsFresh() {
    try {
      const t = localStorage.getItem(ttAtKey());
      const m = JSON.parse(sessionStorage.getItem(ttAtFreshKey()) || 'null');
      if (!t || !m || typeof m.t !== 'string' || m.t !== t.slice(-32)) return false;
      const age = Date.now() - Number(m.at);
      return age >= 0 && age < AT_FRESH_MS;
    } catch (e) { return false; }
  }
  // A token we HELD was refused (the box's ctrl auth, or a 401 on /offer). A HELD session --
  // minted before a session-key rotation, a release, a relay-cap rotation, an inner Access JWT that expired
  // under a live wrapper -- is stale, not a verdict on the account. Drop it and ask for a fresh sign-in.
  // Only a token the popup JUST minted coming back refused means Access keeps handing us an account this
  // box will not take; that is when "Not authorized" + sign-out breaks the re-mint loop.
  // `refusal` is the box's {type:'auth', ok:false} frame. For a verified identity that is not
  // the owner it carries the owner's MASKED email and the remedy (refusalHint); the offer 401 has none.
  // A box that names `why` (ctrl-auth-why.mjs) decides it exactly, not by token age:
  //   token, revoked-before    the session is the problem: drop it, plain "Sign in".
  //   not-allowed, revoked-sub this account will be refused again: "Not authorized" + sign-out.
  //   suspended, superseded    no sign-in helps: say so, keep the token.
  // No `why` (an older box, the offer 401): the freshness rule above.
  function signInRejected(refusal) {
    const why = (refusal && typeof refusal.why === 'string') ? refusal.why : '';
    if (why === 'suspended' || why === 'superseded') {
      ui.raise();
      ui.fail(why === 'suspended'
        ? 'This box is suspended, or has not reached TermTether recently.'
        : 'A newer device is enrolled as ' + (ttHandle() || 'this box') + ', so this one no longer answers.');
      return;
    }
    const account = (why === 'not-allowed' || why === 'revoked-sub') ? true
      : ((why === 'token' || why === 'revoked-before') ? false : atIsFresh());
    const who = account ? atIdentity() : '';
    // A session the box refused for its age needs a RE-ISSUED Access token, not the same one wrapped again:
    // after "Sign out all devices" (revoked-before), from an older box that names no reason, or when a token
    // the popup just minted is refused as `token` (re-wrapping did not help). signInUrl() then asks for one.
    const reissue = !account && (why === 'revoked-before' || why === '' || (why === 'token' && atIsFresh()));
    try { localStorage.removeItem(ttAtKey()); } catch (e) {}
    try { sessionStorage.removeItem(ttAtFreshKey()); } catch (e) {}
    // Only an ACCOUNT refusal holds the silent sign-in back (a retry mints the same account). A stale
    // session does not: the silent frame or the card re-issues it.
    try {
      if (account) localStorage.setItem(ttRefusedKey(), 'account:' + Date.now());
      else if (reissue) localStorage.setItem(ttReissueKey(), String(Date.now()));
    } catch (e) {}
    showSignIn(who, who ? refusalHint(refusal, ttHandle()) : null);
  }
  // What to tell a signed-in account the box refused, from the box's refusal frame (owner-hint.mjs
  // on the box). DISPLAY ONLY, rendered as text. Anything outside the exact shape yields null: the plain
  // "cannot open this box" stands. Returns { owner, lead, cmd, tail } or null.
  function refusalHint(m, handle) {
    if (!m || typeof m.owner !== 'string' || typeof m.cli !== 'string') return null;
    if (!/^[a-z0-9._%+-]\*\*\*@[a-z0-9.-]{3,253}$/.test(m.owner) || !/^[a-z][a-z0-9-]{0,31}$/.test(m.cli)) return null;
    const h = /^[A-Za-z0-9_-]{1,64}$/.test(String(handle || '')) ? String(handle) : '<handle>';
    // A linked box re-reads the GitHub account's verified emails within about a minute of a miss
    // (gh-owner-sync's noteMiss), so an email the owner JUST added opens it on a reload; re-pinning is not needed.
    if (m.linked === true) return { owner: m.owner, lead: 'If you just added and verified the email you signed in with on GitHub, reload in a minute. Otherwise, if this is your box, run ', cmd: m.cli + ' login ' + h, tail: ' on it to re-pin it to the account you are signed in with.' };
    return { owner: m.owner, lead: 'If that is another email on your GitHub account, run ', cmd: m.cli + ' owner link', tail: ' on the box: every verified email on the account then opens it.' };
  }

  // fresh=1 makes the echo Worker drop the id host's Access app cookies, so Access re-issues the token from
  // the team session (GitHub when that has ended). Sent on every sign-in, it made every box sign-in depend on
  // the team session even while the id host still held a good 168h session. It is now sent only when this
  // box refused a held session that a re-issue fixes (signInRejected's re-issue mark, or the silent frame
  // reporting a revoked session). An echo Worker that re-issues on every fresh=1 and one that re-issues only
  // for a revoked token both answer that correctly, and neither can loop: the mark stays until a sign-in
  // is accepted, so each card after a revoke asks for a re-issue.
  function reissueWanted() {
    try {
      const at = Number(localStorage.getItem(ttReissueKey())) || 0;
      const now = Date.now();
      return !!at && now >= at && now - at < SILENT_AFTER_REFUSAL_MS;
    } catch (e) { return false; }
  }
  function signInUrl() {
    const host = idHost();
    if (host) {
      const h = ttHandle() || '';
      return 'https://' + host + '/bridge2?origin=' + encodeURIComponent(location.origin) + (h ? '&h=' + encodeURIComponent(h) : '') + (reissueWanted() ? '&fresh=1' : '');
    }
    const hn = location.hostname;
    const base = /^(sh|t)\./i.test(hn) ? hn.split('.').slice(1).join('.') : hn;
    return 'https://' + (base || hn) + '/__auth/start?ret=' + encodeURIComponent(location.href);
  }
  function sig(kind) {
    const host = String(window.__TT_SIGNAL_HOST || '').trim().replace(/^wss?:\/\//i, '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const handle = ttHandle();
    return { url: 'https://' + host + '/' + kind + '?handle=' + encodeURIComponent(handle) };
  }

  // The card's top-level sign-in: the WHOLE TAB goes to https://<id host>/signin-return?h=<handle>, the
  // round trip the kernel's automatic sign-in uses (kernelAutoSignIn). Access signs in there as a top-level
  // page, like the dashboard does, and the id host 302s back to https://sh.<base>/<handle>, where the silent
  // sign-in finds the new session. A link with target=_top on a click: a frame may navigate the top on a
  // user's click, and no message to the kernel is needed. '' (the popup instead) on a tier whose
  // /__origin-hash did not say `autoSignin: true` (the id host answers 404 there), in the Android app (its
  // native sign-in), and when a re-issue is wanted (only the popup's fresh=1 asks for one).
  // SAFETY: no loop. Nothing here runs without a click; back in the box with no session, the card shows again.
  // _ttTopAfterRevoked: the popup answered `revoked-session` (its one re-issue still came back before the
  // revoke cutoff), so the popup cannot help again; the round trip may, even with a re-issue wanted.
  let _ttTopAfterRevoked = false;
  function topSignInUrl() {
    if (!_ttAutoSigninTier || inAndroidApp() || (reissueWanted() && !_ttTopAfterRevoked)) return '';
    const host = idHost();
    const h = _ttValidHandle(ttHandle() || '');
    if (!h || !/^[a-z0-9.-]+$/i.test(host)) return '';
    return 'https://' + host + '/signin-return?h=' + encodeURIComponent(h);
  }
  // "Sign in with a different account" as ONE top-level trip, where the tier has /signin-return (the same
  // `autoSignin` gate as topSignInUrl, minus the re-issue: the Access logout ends the session, so the next one
  // is minted fresh anyway): https://id.<base>/cdn-cgi/access/logout?returnTo=<https://id.<base>/signin-return
  // ?h=<handle>>. Access clears the team session, then sends the tab to /signin-return, which Access guards, so
  // the sign-in (Access, then GitHub) runs there as a top-level page, and the id host 302s back to
  // https://sh.<base>/<handle>, where the silent sign-in finds the new session. No popup, and nobody is left on
  // Cloudflare's logged-out page. '' keeps the popup: a tier without the route (prod today), the Android app,
  // and a page whose id host is not id.<base>.
  // SAFETY (no open redirect): both hosts are `id.` + this tier's own base, the id host this page was built
  // with must be exactly that host, and the handle is the validated one. Nothing comes from the URL, a frame
  // or a message, and /signin-return itself only ever answers with https://sh.<base>/<valid handle>.
  function switchAccountTopUrl() {
    if (!_ttAutoSigninTier || inAndroidApp()) return '';
    const base = ttBase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(base)) return '';
    const host = 'id.' + base;
    if (idHost().toLowerCase() !== host) return '';
    const h = _ttValidHandle(ttHandle() || '');
    if (!h) return '';
    const back = 'https://' + host + '/signin-return?h=' + encodeURIComponent(h);
    return 'https://' + host + '/cdn-cgi/access/logout?returnTo=' + encodeURIComponent(back);
  }

  // A rotated origin label (a device revoke) leaves this document on the old sec-<label>. Recovery
  // never adopts that new label itself: it only asks the kernel to look the handle up again, or, when
  // this page is not framed, navigates to sh.<base>/<handle>, which does that lookup. The new origin
  // is never taken from a popup message or from a frame. sessionStorage `tt-rekey-loop` is the same
  // counter origin-rekey.js uses, so the two cannot reload past two tries in a minute. Unreadable or
  // unwritable storage fails closed (no leave).
  const TT_REKEY_LOOP_MAX = 2, TT_REKEY_LOOP_MS = 60 * 1000, TT_REKEY_LOOP_KEY = 'tt-rekey-loop';
  function rekeyLoopAllows(now) {
    const t = Number(now);
    if (!Number.isFinite(t)) return false;
    let raw, rec = null;
    try { raw = sessionStorage.getItem(TT_REKEY_LOOP_KEY); } catch (e) { return false; }
    try { rec = JSON.parse(raw); } catch (e) {}
    const live = !!rec && typeof rec.n === 'number' && rec.n > 0 && rec.at <= t && t - rec.at < TT_REKEY_LOOP_MS;
    if (live && rec.n >= TT_REKEY_LOOP_MAX) return false;
    const next = live ? { n: rec.n + 1, at: rec.at } : { n: 1, at: t };
    try { sessionStorage.setItem(TT_REKEY_LOOP_KEY, JSON.stringify(next)); return true; } catch (e) { return false; }
  }
  function leaveForKernel(handle) {
    const base = ttBase();
    const h = _ttValidHandle(handle);
    if (!base || !h) return false;
    let framed = false;
    try { framed = !!(window.parent && window.parent !== window); } catch (e) { return false; }
    if (framed) {
      try { window.parent.postMessage({ type: 'tt-signout' }, 'https://sh.' + base); return true; } catch (e) { return false; }
    }
    try { location.replace('https://sh.' + base + '/' + encodeURIComponent(h)); return true; } catch (e) { return false; }
  }
  // True only when THIS document is on a minted sec- label and a fresh lookup names a different one.
  // Any failure, or the same label, is false: the card stays.
  async function originLabelMoved(handle) {
    const cur = ttOriginLabel();
    if (!_TT_SEC_LABEL.test(cur)) return false;
    let hash = '';
    try { hash = await resolveOrigin(handle); } catch (e) { return false; }
    if (!_TT_ORIGIN_HASH.test(hash)) return false;
    return ('sec-' + hash) !== cur;
  }

  // The "Sign in with GitHub" link: the top-level round trip where the tier has it (topSignInUrl), else a
  // popup to the id host's /bridge2 when the tier has one, else a plain navigation. Shared by the sign-in
  // card and the no-relay failure, so both arm the same listener. `popup` keeps the popup (the Signed-out
  // card reuses the window that ran the Access logout).
  function signInLink(popup) {
    const top = popup ? '' : topSignInUrl();
    const url = top || signInUrl();
    const a = document.createElement('a'); a.href = url; a.textContent = 'Sign in with GitHub';
    a.style.cssText = 'display:inline-block;padding:11px 22px;border-radius:999px;background:#a8c7fa;color:#062e6f;font-weight:700;text-decoration:none';
    if (top) {
      a.target = '_top';
      // Back within AUTO_BACK_MS, the first silent sign-in skips its one-a-minute gap (autoSignInBack).
      a.addEventListener('click', () => { try { sessionStorage.setItem(ttAutoKey(), String(Date.now())); } catch (e) {} });
      return a;
    }
    let popupOrigin = '';
    try { const u = new URL(url); if (u.pathname === '/bridge2') popupOrigin = u.origin; } catch (e) {}
    if (popupOrigin) {
      a.addEventListener('click', (ev) => {
        ev.preventDefault();
        // Named per handle: two box frames sharing one name share one popup window, and then each one's
        // `e.source === w` check passes for a token the other box asked for.
        const w = window.open(url, 'tt_signin:' + (ttHandle() || ''), 'width=520,height=680');
        const onMsg = async (e) => {
          if (e.origin !== popupOrigin || e.source !== w) return;
          const d = e.data; if (!d || d.type !== 'termtether-access') return;
          window.removeEventListener('message', onMsg);
          // The id host's session is still from before "Sign out all devices", after the re-issue it
          // already tried. Close the popup (it would sit on "Sign-in error") and show the card again, whose
          // button is now the top-level round trip where the tier has one (a click, so the frame may
          // navigate the tab), else the popup asking for a re-issue.
          if (!d.token && d.error === 'revoked-session') {
            try { w && w.close(); } catch (e2) {}
            try { localStorage.setItem(ttReissueKey(), String(Date.now())); } catch (e2) {}
            _ttTopAfterRevoked = true;
            showSignIn('', null, 'This browser was signed out of every device. Sign in again.');
            return;
          }
          // /bridge2 refuses a stale origin with an empty token. Do not store anything from this
          // message, and do not leave unless our own lookup says the label moved. A refusal that is
          // not a rotation stays on this card.
          if (d.error === 'origin-not-bound') {
            try { w && w.close(); } catch (e2) {}
            let moved = false;
            try { moved = await originLabelMoved(ttHandle()); } catch (e2) { moved = false; }
            const h = ttHandle() || '';
            if (moved && rekeyLoopAllows(Date.now())) {
              showSignIn('', null, 'This box was re-keyed. Reloading to sign in again…');
              leaveForKernel(h);
              return;
            }
            showSignIn('', null, moved
              ? ('This address belongs to a different box — open ' + (h || 'it') + ' from sh.' + ttBase() + '/' + h)
              : 'Sign-in failed (origin-not-bound) — try again');
            return;
          }
          if (d.token) {
            // The popup posts relayCap '' plus relayCapError when its own /relay-token failed.
            const capOk = typeof d.relayCap === 'string' && d.relayCap && !d.relayCapError;
            try { localStorage.setItem(ttAtKey(), d.token); if (capOk) localStorage.setItem(ttRelayKey(), d.relayCap); } catch (e2) {}
            markAtFresh(d.token);
            const kept = ttKeptFor(d.token);
            try { w && w.close(); } catch (e2) {}
            // The popup came back without a usable cap: mint it here, or the reload comes straight back to
            // this card for want of one.
            if (!capOk) await remintRelayCap(true);
            if (kept) await kept;
            location.reload();
          }
        };
        window.addEventListener('message', onMsg);
      });
    }
    return a;
  }

  // Sign in with no popup when the id host still holds a live Access session: a hidden frame to /bridge2,
  // WITHOUT fresh=1, posts the same handle-bound token the popup does. The id host is same-site with this
  // origin, so its Access cookie rides along; with no session, Access cannot render in a frame and the
  // timeout hands over to the card and its popup.
  // SAFETY: The message is taken only from the exact id-host origin AND from this frame's own window,
  // the same two checks the popup listener makes.
  // SAFETY: Skipped on this device for a week after the box refused this ACCOUNT here (not-allowed,
  // revoked-sub, or a token the popup just minted), until a sign-in is accepted again: a silent retry would
  // mint the same account. A refused SESSION (stale, or older than "Sign out all devices") does not skip it:
  // a re-wrapped token fixes the stale kinds, and an echo Worker that checks the revoke cutoff answers a
  // revoked one with an error (`revoked-session`), which marks the next card's popup to ask for a re-issue.
  // One that does not check it hands back the same token, which the box refuses again, and that card asks
  // for the re-issue too. At most one try a minute, so it can never loop.
  // A token minted here is NOT marked as just minted by the popup: a refusal of it is about a session, not
  // a verdict on the account, so it leads to the card, never to "Not authorized".
  // SILENT_MS: the 4 s this always had, plus the 2.5 s an echo Worker may spend checking the held session
  // against the revoke cutoff before it answers. A frame Access refuses still ends at its load + grace.
  const SILENT_MS = 6500, SILENT_GRACE_MS = 2000, SILENT_GAP_MS = 60 * 1000, SILENT_AFTER_REFUSAL_MS = 7 * 24 * 60 * 60 * 1000;
  const ttSilentKey = () => ttAtKey() + ':silent';
  // 'account:<ms>' after an account refusal. An older plain '<ms>' (any refusal, before the split) is not
  // an account verdict and holds nothing back.
  const ttRefusedKey = () => ttAtKey() + ':refused';
  // '<ms>' after a refused session that a re-issue fixes (signInRejected, silentSignIn); read by reissueWanted.
  const ttReissueKey = () => ttAtKey() + ':reissue';
  function accountRefused(now) {
    try {
      const m = /^account:(\d+)$/.exec(String(localStorage.getItem(ttRefusedKey()) || ''));
      const at = m ? Number(m[1]) : 0;
      return !!at && now >= at && now - at < SILENT_AFTER_REFUSAL_MS;
    } catch (e) { return true; }
  }
  // The automatic sign-in mark (autoSignInAsk, below), per tab: '<ms>' while the kernel's top-level trip
  // is out, 'done:<ms>' once spent, 'live:<ms>' once the box then took a token (autoRearm), where <ms> is
  // when the trip began. A plain 'done' (the Signed-out card) never re-arms. Back within AUTO_BACK_MS, the
  // first silentSignIn skips its one-a-minute gap.
  const AUTO_BACK_MS = 10 * 60 * 1000;
  // A long-lived tab (a pinned tab, an installed web app) outlives the weekly Access expiry, so one trip per
  // tab would leave it on the card, a click away from signing in. The trip may run again,
  // at most once per AUTO_REARM_MS, and only after the box took a token since the last one: a trip that did
  // not end in a sign-in the box accepted never re-arms, so it cannot loop.
  const AUTO_REARM_MS = 6 * 60 * 60 * 1000;
  const ttAutoKey = () => ttAtKey() + ':auto';
  // Set for the rest of this tab after "Sign in with a different account", an account refusal or a revoke
  // re-issue: then the trip is never re-armed here (a sign-out must not sign back in on its own).
  const ttAutoOffKey = () => ttAtKey() + ':auto-off';
  let _ttAutoSigninTier = false;
  function autoSignInBack(now) {
    try {
      const v = sessionStorage.getItem(ttAutoKey());
      if (!v || !/^\d+$/.test(v)) return false;
      sessionStorage.setItem(ttAutoKey(), 'done:' + v);
      const at = Number(v);
      return now >= at && now - at < AUTO_BACK_MS;
    } catch (e) { return false; }
  }
  // May this tab ask for the trip now? No mark: yes, the first time. 'live:<ms>': yes, once
  // AUTO_REARM_MS has passed since that trip began, unless a revoke re-issue is pending. Anything else (a
  // trip still out, 'done', 'done:<ms>', the off mark): no. Throws on storage errors; the caller treats that as no.
  function autoAskOpen(now) {
    if (sessionStorage.getItem(ttAutoOffKey())) return false;
    const v = sessionStorage.getItem(ttAutoKey());
    if (!v) return true;
    const m = /^live:(\d+)$/.exec(v);
    const at = m ? Number(m[1]) : 0;
    return !!at && now >= at && now - at >= AUTO_REARM_MS && !reissueWanted();
  }
  // The box just took a token. A trip (or the card's top-level click) that came before it re-arms: its mark
  // becomes 'live:<when the trip began>'. Called BEFORE the refusal and re-issue marks are cleared, so a
  // sign-in that ends an account refusal or a revoke re-issue turns the trip off for this tab instead.
  function autoRearm(now) {
    try {
      if (reissueWanted() || accountRefused(now)) { sessionStorage.setItem(ttAutoOffKey(), '1'); return; }
      const m = /^(?:done:)?(\d+)$/.exec(String(sessionStorage.getItem(ttAutoKey()) || ''));
      if (m) sessionStorage.setItem(ttAutoKey(), 'live:' + m[1]);
    } catch (e) {}
  }
  function silentSignIn() {
    const host = idHost();
    if (!/^[a-z0-9.-]+$/i.test(host) || !document.body) return Promise.resolve(false);
    try {
      const now = Date.now();
      if (accountRefused(now)) return Promise.resolve(false);
      const last = Number(sessionStorage.getItem(ttSilentKey())) || 0;
      // Back from the kernel's one-shot top-level sign-in (autoSignInAsk, below): this is the attempt that
      // round trip exists for, so the gap does not block it. Once only: the mark is spent here.
      const back = autoSignInBack(now);
      if (!back && last && now >= last && now - last < SILENT_GAP_MS) return Promise.resolve(false);
      sessionStorage.setItem(ttSilentKey(), String(now));
    } catch (e) { return Promise.resolve(false); }
    const h = ttHandle() || '';
    const origin = 'https://' + host;
    const url = origin + '/bridge2?origin=' + encodeURIComponent(location.origin) + (h ? '&h=' + encodeURIComponent(h) : '');
    // One more try when the frame never even loaded before the deadline (a slow network or id
    // host), never when Access or the bridge answered: a refusal stays a refusal. Same frame, same checks.
    const attempt = () => new Promise((resolve) => {
      const f = document.createElement('iframe');
      f.setAttribute('aria-hidden', 'true');
      f.tabIndex = -1;
      f.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
      let done = false, got = false, loaded = false, t = null;
      const end = (ok) => {
        if (done) return;
        done = true; clearTimeout(t); window.removeEventListener('message', onMsg);
        try { f.remove(); } catch (e) {}
        resolve(ok === true ? 'ok' : (ok === 'timeout' ? 'timeout' : 'no'));
      };
      const onMsg = async (e) => {
        if (e.origin !== origin || e.source !== f.contentWindow) return;
        const d = e.data; if (!d || d.type !== 'termtether-access') return;
        if (typeof d.token !== 'string' || !d.token) {
          // The id host's session predates "Sign out all devices": only a re-issue helps, and only the popup asks.
          if (d.error === 'revoked-session') { try { localStorage.setItem(ttReissueKey(), String(Date.now())); } catch (e2) {} }
          end(false); return;
        }
        got = true; clearTimeout(t);   // a token arrived: no timer may end this as a failure now
        const capOk = typeof d.relayCap === 'string' && d.relayCap && !d.relayCapError;
        try { localStorage.setItem(ttAtKey(), d.token); if (capOk) localStorage.setItem(ttRelayKey(), d.relayCap); } catch (e2) { end(false); return; }
        const kept = ttKeptFor(d.token);
        if (!capOk) await remintRelayCap(true);
        if (kept) await kept;
        end(true);
      };
      const deadline = Date.now() + SILENT_MS;
      t = setTimeout(() => end(loaded ? false : 'timeout'), SILENT_MS);
      // A frame Access refused still fires load; the bridge page posts shortly after its own load. The grace
      // never runs past the absolute deadline, however often the frame navigates.
      f.addEventListener('load', () => {
        loaded = true;
        if (got) return;
        clearTimeout(t);
        t = setTimeout(() => end(false), Math.max(0, Math.min(SILENT_GRACE_MS, deadline - Date.now())));
      });
      window.addEventListener('message', onMsg);
      f.src = url;
      document.body.appendChild(f);
    });
    return attempt().then((r) => (r === 'timeout' ? attempt().then((r2) => r2 === 'ok') : r === 'ok'));
  }

  // Automatic sign-in with no click, on a tier whose /__origin-hash says `autoSignin: true` (a server-side
  // tier switch; prod does not send it, so there none of this runs). A browser already signed in to GitHub,
  // with the OAuth app authorized but no Access session on the id host, still lands on the card: Access and
  // GitHub auto-approve only in a TOP-LEVEL navigation, and a frame cannot navigate the top without a click.
  // So this frame asks the KERNEL, once per tab, and the kernel sends the whole tab to the id host, which comes
  // straight back to sh.<base>/<handle>; silentSignIn() then finds the Access session.
  // SAFETY: Never after the box refused this account on this device (the same week as silentSignIn),
  // never in the Android app (its WebView has its own native
  // sign-in), never after "Sign in with a different account" in that tab (its mark is spent; the switch lifts
  // the refusal, since the refused account was signed out), and never twice in one tab unless the box took a
  // token after the last trip and AUTO_REARM_MS has passed (autoAskOpen): the mark is set BEFORE asking, so
  // a missing GitHub session cannot loop. The kernel keeps its own once-per-tab mark too.
  // The message carries nothing: the kernel uses the handle it mounted this frame for.
  function autoSignInAsk() {
    if (!_ttAutoSigninTier || !idHost() || inAndroidApp()) return false;
    let up = null;
    try { up = window.parent; if (!up || up === window || window.name !== TT_FRAME_NAME) return false; } catch (e) { return false; }
    const base = ttBase();
    if (!base) return false;
    try {
      const now = Date.now();
      if (accountRefused(now)) return false;
      if (!autoAskOpen(now)) return false;
      sessionStorage.setItem(ttAutoKey(), String(now));
    } catch (e) { return false; }
    try { up.postMessage({ type: 'tt-autosignin' }, 'https://sh.' + base); } catch (e) { return false; }
    return true;
  }
  // The toolbar's tunnel (ctrl-tunnel.js) reconnects in place, with no page load, so without this a long-lived
  // tab whose token ran out there would go straight to the card, skipping the silent sign-in and the automatic
  // trip that openCtrl runs on a load. signInAgain is that same pair for the tunnel, each step with its own
  // guards (silentSignIn: the account refusal and the one-a-minute gap; autoSignInAsk: autoAskOpen and the
  // kernel's mark). While a re-issue is pending (a revoke, or "Sign out all devices") it does nothing, and the
  // tunnel shows the card. Resolves true only when a token landed. One run at a time: a second
  // caller gets the run in flight. `rearm` is autoRearm, for a token the tunnel's own peer got accepted.
  let _ttAgainP = null;
  function signInAgain() {
    if (_ttAgainP) return _ttAgainP;
    if (reissueWanted()) return Promise.resolve(false);
    _ttAgainP = silentSignIn().then((ok) => {
      if (ok && accessToken()) return true;
      autoSignInAsk();
      return false;
    }, () => false).then((r) => { _ttAgainP = null; return r; });
    return _ttAgainP;
  }
  try { window.__ttSignInAgain = Object.freeze({ run: signInAgain, rearm: () => autoRearm(Date.now()) }); } catch (e) {}

  function showSignIn(rejectedAs, hint, note) {
    ui.raise();
    const title = document.createElement('div');
    title.textContent = rejectedAs
      ? ('Not authorized for ' + (ttHandle() || 'this box'))
      : ('Sign in to reach ' + (ttHandle() || 'your terminal'));
    title.style.cssText = 'font-weight:700;margin-bottom:8px';
    const a = signInLink();
    if (!rejectedAs) {
      if (!note) { ui.actions([title, a]); return; }
      const why = document.createElement('div');
      why.style.cssText = 'color:#ababab;max-width:320px;margin:0 auto 10px;font-size:13px';
      why.textContent = String(note);
      ui.actions([title, why, a]);
      return;
    }
    // Signed in, and refused. "Sign in with GitHub" is the ONE action that cannot work here, so it must
    // not be the primary button: we already know who is signed in, and Access re-mints that same identity
    // straight back into this screen. That button IS the loop this whole state exists to break. Offer
    // only the step that changes the outcome; signing in again is the plain view's job, reached after
    // Access has actually been cleared.
    const why = document.createElement('div');
    why.style.cssText = 'color:#ababab;max-width:320px;margin:0 auto 10px;font-size:13px';
    why.textContent = 'Signed in as ' + rejectedAs + '. That account cannot open this box.';
    // Name whose box it is (masked) and the command that fixes "it is me, another address".
    if (hint) {
      const fix = document.createElement('div');
      fix.style.cssText = 'margin-top:8px';
      const cmd = document.createElement('code');
      cmd.textContent = hint.cmd;
      cmd.style.cssText = 'color:#e3e3e3;user-select:all;word-break:break-all';
      fix.append('This box belongs to ' + hint.owner + '. ' + hint.lead, cmd, hint.tail);
      why.appendChild(fix);
    }
    const out = signOutUrl();
    // Legacy tt_session tiers publish no id host, so there is no Access session to clear. There the apex
    // sign-in is the only door, and offering it beats offering nothing.
    if (!out) { ui.actions([title, why, a]); return; }
    const so = ui.btn('Sign in with a different account', () => { signOutForAnotherAccount(out, rejectedAs); });
    so.style.display = 'block'; so.style.margin = '14px auto 0';   // its own line, not wedged beside a button
    ui.actions([title, why, so]);
  }

  // This view runs in the box's sec- frame. The old button set this frame's own location (not the
  // tab) to Cloudflare's logout endpoint. At best that showed Cloudflare's own page, full-viewport, with no
  // sign-in and no way back. With a live session the logout continues off the id host, and the kernel's
  // frame-src refuses it: a blank white page. The logout now runs top-level in the sign-in popup's window,
  // and this frame shows the plain sign-in card. That card's link opens the SAME window name, so the
  // sign-in reuses the popup that just cleared the Access session.
  // Where the tier has /signin-return, the WHOLE TAB takes one trip instead (switchAccountTopUrl): logout,
  // sign-in, back to the box.
  // The refused account was just signed out, so the next identity is unknown: the week's hold on the silent
  // sign-in (accountRefused) is lifted here, or a reload after switching would still show this card. A
  // returning wrong account is refused, and held, again exactly as before.
  // SAFETY: It only ever drops credentials. The frame itself never navigates to the logout URL.
  function signOutForAnotherAccount(out, who) {
    try { localStorage.removeItem(ttAtKey()); localStorage.removeItem(ttRelayKey()); } catch (e) {}
    try { localStorage.removeItem(ttRefusedKey()); } catch (e) {}
    try { sessionStorage.setItem(ttAutoOffKey(), '1'); } catch (e) {}   // a sign-out: never re-arm the trip in this tab
    const top = switchAccountTopUrl();
    if (top) {
      // A timestamp, not 'done': back within AUTO_BACK_MS the first silent sign-in skips its gap
      // (autoSignInBack), and any mark still spends this tab's one automatic ask, so no loop.
      try { sessionStorage.setItem(ttAutoKey(), String(Date.now())); } catch (e) {}
      try { window.top.location.href = top; return; } catch (e) {}
    }
    try { sessionStorage.setItem(ttAutoKey(), 'done'); } catch (e) {}   // no automatic sign-in back into it
    let w = null;
    try { w = window.open(out, 'tt_signin:' + (ttHandle() || ''), 'width=520,height=680'); } catch (e) {}
    // No popup (blocked, or a WebView without one): sign out in the whole tab, never inside this frame.
    if (!w) { try { window.top.location.href = out; return; } catch (e) {} }
    showSignedOut(who);
  }
  function showSignedOut(who) {
    ui.raise();
    const title = document.createElement('div');
    title.textContent = 'Signed out';
    title.style.cssText = 'font-weight:700;margin-bottom:8px';
    const note = document.createElement('div');
    note.style.cssText = 'color:#ababab;max-width:320px;margin:0 auto 10px;font-size:13px';
    note.textContent = 'Sign in with the account that can open ' + (ttHandle() || 'this box') + '.'
      + (who ? ' You were signed in as ' + who + '.' : '');
    const again = signInLink(true);
    again.textContent = 'Sign in again';
    const gh = githubSwitchRow();
    ui.actions(gh ? [title, note, gh, again] : [title, note, again]);
  }
  // The Access logout ends only the Access session. GitHub keeps its own, and the OAuth app is already
  // authorized, so "Sign in again" would silently return the SAME GitHub account. This row links
  // github.com/logout in a NEW top-level tab (target=_blank): never this frame, never the sign-in window.
  // The Android app needs none of it: its native sign-out drops github.com's cookies too, and
  // a second "sign out of GitHub" there would be a double prompt. null in the app.
  function githubSwitchRow() {
    if (inAndroidApp()) return null;
    const row = document.createElement('div');
    row.style.cssText = 'color:#ababab;max-width:320px;margin:0 auto 12px;font-size:13px';
    row.appendChild(document.createTextNode('Use a different GitHub account? '));
    const a = document.createElement('a');
    a.href = 'https://github.com/logout'; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = 'Sign out of GitHub first';
    a.style.cssText = 'color:#a8c7fa';
    row.appendChild(a);
    row.appendChild(document.createTextNode(' (opens a new tab), then sign in again.'));
    return row;
  }
  // Device facts: the app's launch message (window.__TT_APP) or the version it left in this
  // origin's storage. A browser never gets either. Display only, not authority.
  function inAndroidApp() {
    try { if (window.__TT_APP && /^\d+$/.test(String(window.__TT_APP.ttapp || ''))) return true; } catch (e) {}
    try { return /^\d+$/.test(String(localStorage.getItem('termtetherAppVer') || '')); } catch (e) { return false; }
  }

  // The six BIP39 words, embedded here because the bootstrap must not load the
  // box-served fp-words.js (the channel being checked must not deliver the checker). The packed list is
  // byte-identical to container/mobilebar/fp-words.js; bootstrap-ttk.claim.test.mjs asserts that.
  const _TT_WORD_PACK =
    '0abandon2ility2le2out3ve2sent3orb3tract3urd2use1ccess3ident3ount3use2hieve2id2oustic2quire2ross2t3ion3or' +
    '3ress3ual1dapt2d3ict3ress2just2mit2ult2vance3ice1erobic1ffair3ord2raid1gain2e3nt2ree1head1im2r3port2sle1' +
    'larm2bum2cohol2ert2ien2l3ey3ow2most2one2pha2ready2so2ter2ways1mateur3zing2ong3unt2used1nalyst2chor3ient2' +
    'ger3le3ry2imal2kle2nounce3ual2other2swer2tenna3ique2xiety2y1part2ology2pear3le3rove2ril1rch3tic2ea3na2gu' +
    'e2m3ed3or3y2ound2range3est3ive3ow2t3efact3ist3work1sk2pect2sault3et3ist3ume2thma1thlete2om2tack3end3itud' +
    'e3ract1uction2dit2gust2nt2thor3o3umn1verage2ocado3id1wake3re3y2esome2ful2kward1xis0baby2chelor3on2dge2g2' +
    'lance3cony3l2mboo2nana3ner2r3ely3gain3rel2se3ic3ket2ttle1each3n3uty2cause3ome2ef2fore2gin2have3ind2lieve' +
    '3ow3t2nch3efit2st2tray3ter3ween2yond1icycle2d2ke2nd2ology2rd3th2tter1lack3de3me3nket3st2eak3ss2ind2ood3s' +
    'som3use2ue3r3sh1oard3t2dy2il2mb2ne3us2ok3st2rder3ing3row2ss2ttom2unce2x2y1racket3in3nd3ss3ve2ead3eze2ick' +
    '3dge3ef3ght3ng3sk2occoli3ken3nze3om3ther3wn2ush1ubble2ddy3get2ffalo2ild2lb3k3let2ndle3ker2rden3ger3st2s3' +
    'iness3y2tter2yer2zz0cabbage3in3le2ctus2ge2ke2ll3m2mera3p2n3al3cel3dy3non3oe3vas3yon2pable3ital3tain2r3bo' +
    'n3d3go3pet3ry3t2se3h3ino3tle3ual2t3alog3ch3egory3tle2ught3se3tion2ve1eiling2lery2ment2nsus3tury2real3tai' +
    'n1hair3lk3mpion3nge3os3pter3rge3se3t2eap3ck3ese3f3rry3st2icken3ef3ld3mney2oice3ose2ronic2uckle3nk3rn1iga' +
    'r2nnamon2rcle2tizen3y2vil1laim3p3rify3w3y2ean3rk3ver2ick3ent3ff3mb3nic3p2ock3g3se3th3ud3wn2ub3mp3ster3tc' +
    'h1oach3st2conut2de2ffee2il3n2llect3or3umn2mbine3e3fort3ic3mon3pany2ncert3duct3firm3gress3nect3sider3trol' +
    '3vince2ok3l2pper3y2ral3e3n3rect2st2tton2uch3ntry3ple3rse3sin2ver2yote1rack3dle3ft3m3ne3sh3ter3wl3zy2eam3' +
    'dit3ek3w2icket3me3sp3tic2op3ss3uch3wd2ucial3el3ise3mble3nch3sh2y3stal1ube2lture2p3board2rious3rent3tain3' +
    've2shion3tom2te1ycle0dad2mage3p2nce3ger2ring2sh2ughter2wn2y1eal2bate3ris2cade3ember3ide3line3orate3rease' +
    '2er2fense3ine3y2gree2lay3iver2mand3ise2nial3tist3y2part3end3osit3th3uty2rive2scribe3ert3ign3k3pair3troy2' +
    'tail3ect2velop3ice3ote1iagram3l3mond3ry2ce2esel3t2ffer2gital3nity2lemma2nner3osaur2rect3t2sagree3cover3e' +
    'ase3h3miss3order3play3tance2vert3ide3orce2zzy1octor3ument2g2ll3phin2main2nate3key3or2or2se2uble2ve1raft3' +
    'gon3ma3stic3w2eam3ss2ift3ll3nk3p3ve2op2um2y1uck2mb2ne2ring2st2tch3y1warf1ynamic0eager3le2rly3n3th2sily3t' +
    '3y1cho2ology3nomy1dge2it2ucate1ffort1gg1ight2ther1lbow2der2ectric3gant3ment3phant3vator2ite2se1mbark3ody' +
    '3race2erge2otion2ploy3ower3ty1nable3ct2d3less3orse2emy3rgy2force2gage3ine2hance2joy2list2ough2rich3oll2s' +
    'ure2ter3ire3ry2velope1pisode1qual3ip1ra3se2ode3sion2ror2upt1scape2say3ence2tate1ternal2hics1vidence3l2ok' +
    'e3lve1xact3mple2cess3hange3ite3lude3use2ecute3rcise2haust3ibit2ile3st3t2otic2pand3ect3ire3lain3ose3ress2' +
    'tend3ra1ye3brow0fabric2ce3ulty2de2int3th2ll3se2me3ily3ous2n3cy3tasy2rm2shion2t3al3her3igue2ult2vorite1ea' +
    'ture2bruary2deral2e3d3l2male2nce2stival2tch2ver2w1iber2ction2eld2gure2le3m3ter2nal3d3e3ger3ish2re3m3st2s' +
    'cal3h2t3ness2x1lag3me3sh3t3vor2ee2ight3p2oat3ck3or3wer2uid3sh2y1oam2cus2g2il2ld3low2od3t2rce3est3get3k3t' +
    'une3um3ward2ssil3ter2und2x1ragile3me2equent3sh2iend3nge2og3nt3st3wn3zen2uit1uel2n3ny2rnace3y2ture0gadget' +
    '2in2laxy3lery2me2p2rage3bage3den3lic3ment2s3p2te3her2uge2ze1eneral3ius3re3tle3uine2sture1host1iant2ft2gg' +
    'le2nger2raffe3l2ve1lad3nce3re3ss2ide3mpse2obe3om3ry3ve3w2ue1oat2ddess2ld2od3se2rilla2spel3sip2vern2wn1ra' +
    'b3ce3in3nt3pe3ss3vity2eat3en2id3ef3t2ocery3up3w2unt1uard2ess2ide3lt3tar2n1ym0habit2ir2lf2mmer3ster2nd2pp' +
    'y2rbor3d3sh3vest2t2ve2wk2zard1ead3lth3rt3vy2dgehog2ight2llo3met3p2n2ro1idden2gh2ll2nt2p2re2story1obby2ck' +
    'ey2ld3e3iday3low2me2ney2od2pe2rn3ror3se2spital3t2tel2ur2ver1ub2ge2man3ble3or2ndred3gry3t2rdle3ry3t2sband' +
    '1ybrid0ice2on1dea3ntify2le1gnore1ll3egal3ness1mage2itate2mense3une2pact3ose3rove3ulse1nch3lude3ome3rease' +
    '2dex3icate3oor3ustry2fant3lict3orm2hale3erit2itial2ject3ury2mate2ner3ocent2put2quiry2sane3ect3ide3pire3t' +
    'all2tact3erest3o2vest3ite3olve1ron1sland2olate2sue1tem1vory0jacket2guar2r2zz1ealous3ns2lly2wel1ob2in2ke2' +
    'urney2y1udge2ice2mp2ngle3ior3k2st0kangaroo1een3p2tchup2y1ick2d3ney2nd3gdom2ss2t3chen3e3ten2wi1nee2ife2oc' +
    'k3w0lab3el3or2dder3y2ke2mp2nguage2ptop2rge2ter3in2ugh3ndry2va2w3n3suit2yer2zy1eader3f3rn3ve2cture2ft2g3a' +
    'l3end2isure2mon2nd3gth3s2opard2sson2tter2vel1iar2berty3rary2cense2fe3t2ght2ke2mb3it2nk2on2quid2st2ttle2v' +
    'e2zard1oad3n2bster2cal3k2gic2nely3g2op2ttery2ud3nge2ve2yal1ucky2ggage2mber2nar3ch2xury1yrics0machine2d2g' +
    'ic3net2id3l3n2jor2ke2mmal2n3age3date3go3sion3ual2ple2rble3ch3gin3ine3ket3riage2sk3s3ter2tch3erial3h3rix3' +
    'ter2ximum2ze1eadow3n3sure3t2chanic2dal3ia2lody3t2mber3ory2ntion3u2rcy3ge3it3ry2sh3sage2tal3hod1iddle3nig' +
    'ht2lk3lion2mic2nd3imum3or3ute2racle3ror2sery3s3take2x3ed3ture1obile2del3ify2m3ent2nitor3key3ster3th2on2r' +
    'al3e3ning2squito2ther3ion3or2untain3se2ve3ie1uch2ffin2le3tiply2scle3eum3hroom3ic3t2tual1yself3tery2th0na' +
    'ive2me2pkin2rrow2sty2tion3ure1ear2ck2ed2gative3lect2ither2phew2rve2st2t3work2utral2ver2ws2xt1ice2ght1obl' +
    'e2ise2minee2odle2rmal3th2se2table3e3hing3ice2vel2w1uclear2mber2rse2t0oak1bey2ject2lige2scure3erve2tain2v' +
    'ious1ccur2ean2tober1dor1ff3er3ice2ten1il1kay1ld2ive2ympic1mit1nce2e2ion2line3y1pen3ra2inion2pose2tion1ra' +
    'nge2bit2chard2der3inary2gan2ient3ginal2phan1strich1ther1utdoor3er3put3side1val2en3r1wn3er1xygen1yster1zo' +
    'ne0pact2ddle2ge2ir2lace3m2nda3el3ic3ther2per2rade3ent3k3rot3ty2ss2tch3h3ient3rol3tern2use2ve2yment1eace3' +
    'nut3r3sant2lican2n3alty3cil2ople2pper2rfect3mit3son2t1hone3to2rase2ysical1iano2cnic3ture2ece2g3eon2ll3ot' +
    '2nk2oneer2pe2stol2tch2zza1lace3net3stic3te3y2ease3dge2uck3g3nge1oem3t2int2lar3e3ice2nd3y2ol2pular2rtion2' +
    'sition3sible3t2tato3tery2verty2wder3er1ractice3ise2edict3fer3pare3sent3tty3vent2ice3de3mary3nt3ority3son' +
    '3vate3ze2oblem3cess3duce3fit3gram3ject3mote3of3perty3sper3tect3ud3vide1ublic2dding2ll3p3se2mpkin2nch2pil' +
    '3py2rchase3ity3pose3se2sh2t2zzle1yramid0quality3ntum3rter2estion2ick3t3z2ote0rabbit2ccoon3e3k2dar3io2il3' +
    'n3se2lly2mp2nch3dom3ge2pid2re2te3her2ven2w2zor1eady3l3son2bel3uild2call3eive3ipe3ord3ycle2duce2flect3orm' +
    '3use2gion3ret3ular2ject2lax3ease3ief3y2main3ember3ind3ove2nder3ew3t2open2pair3eat3lace3ort2quire2scue3em' +
    'ble3ist3ource3ponse3ult2tire3reat3urn2union2veal3iew2ward1hythm1ib3bon2ce3h2de3ge2fle2ght3id2ng2ot2pple2' +
    'sk2tual2val3er1oad3st2bot3ust2cket2mance2of3kie3m2se2tate2ugh3nd3te2yal1ubber2de2g2le2n3way2ral0sad3dle3' +
    'ness2fe2il2lad3mon3on3t3ute2me3ple2nd2tisfy3oshi2uce3sage2ve2y1cale3n3re3tter2ene2heme3ool2ience3ssors2o' +
    'rpion3ut2rap3een3ipt3ub1ea3rch3son3t2cond3ret3tion3urity2ed3k2gment2lect3l2minar2nior3se3tence2ries3vice' +
    '2ssion2ttle3up2ven1hadow3ft3llow3re2ed3ll3riff2ield3ft3ne3p3ver2ock3e3ot3p3rt3ulder3ve2rimp3ug2uffle2y1i' +
    'bling2ck2de2ege2ght3n2lent3k3ly3ver2milar3ple2nce3g2ren2ster2tuate2x2ze1kate2etch2i3ll3n3rt2ull1lab3m2ee' +
    'p3nder2ice3de3ght3m2ogan3t3w2ush1mall3rt2ile2oke3oth1nack3ke3p2iff2ow1oap2ccer3ial3k2da2ft2lar3dier3id3u' +
    'tion3ve2meone2ng2on2rry3t2ul3nd3p3rce3th1pace3re3tial3wn2eak3cial3ed3ll3nd2here2ice3der3ke3n3rit2lit2oil' +
    '3nsor3on3rt3t2ray3ead3ing2y1quare3eeze3irrel1table3dium3ff3ge3irs3mp3nd3rt3te3y2eak3el3m3p3reo2ick3ll3ng' +
    '2ock3mach3ne3ol3ry3ve2rategy3eet3ike3ong3uggle2udent3ff3mble2yle1ubject3mit3way2ccess3h2dden2ffer2gar3ge' +
    'st2it2mmer2n3ny3set2per3ply3reme2re3face3ge3prise3round3vey2spect3tain1wallow3mp3p3rm2ear3et2ift3m3ng3tc' +
    'h2ord1ymbol3ptom2rup2stem0table2ckle2g2il2lent3k2nk2pe2rget2sk3te2ttoo2xi1each3m2ll2n3ant3nis3t2rm2st2xt' +
    '1hank3t2eme3n3ory3re3y2ing3s2ought2ree3ive3ow2umb3nder1icket2de2ger2lt2mber3e2ny2p2red2ssue2tle1oast2bac' +
    'co2day3dler2e2gether2ilet2ken2mato3orrow2ne3gue3ight2ol3th2p3ic3ple2rch3nado3toise2ss2tal2urist2ward3er3' +
    'n2y1rack3de3ffic3gic3in3nsfer3p3sh3vel3y2eat3e3nd2ial3be3ck3gger3m3p2ophy3uble2uck3e3ly3mpet3st3th2y1ube' +
    '2ition2mble2na3nel2rkey3n3tle1welve3nty2ice3n3st2o1ype3ical0ugly1mbrella1nable3ware2cle3over2der3o2fair3' +
    'old2happy2iform3que3t3verse2known2lock2til2usual2veil1pdate2grade2hold2on2per2set1rban2ge1sage2e3d3ful3l' +
    'ess2ual1tility0vacant3uum2gue2lid3ley3ve2n3ish2por2rious2st2ult1ehicle2lvet2ndor3ture3ue2rb3ify3sion3y2s' +
    'sel2teran1iable2brant2cious3tory2deo2ew2llage2ntage2olin2rtual3us2sa3it3ual2tal2vid1ocal2ice3d2lcano3ume' +
    '2te2yage0wage3on2it2lk3l3nut2nt2rfare3m3rior2sh3p3te2ter2ve2y1ealth3pon3r3sel3ther2b2dding2ekend2ird2lco' +
    'me2st2t1hale3t2eat3el3n3re2ip3sper1ide3th2fe2ld3l2n3dow3e3g3k3ner3ter2re2sdom3e3h2tness1olf2man2nder2od3' +
    'l2rd3k3ld3ry3th1rap2eck3stle2ist3te2ong0yard1ear2llow1ou3ng3th0zebra2ro1one2o';
  let _ttWordList = null;
  function ttWordList() {
    if (_ttWordList) return _ttWordList;
    const out = [], re = /(\d)([a-z]*)/g;
    let prev = '', m;
    while ((m = re.exec(_TT_WORD_PACK))) { prev = prev.slice(0, +m[1]) + m[2]; out.push(prev); }
    _ttWordList = out;
    return _ttWordList;
  }
  const _TT_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function fpBytes(fp) {
    const m = /^(?:SHA256:)?([A-Za-z0-9_-]{43})$/.exec(String(fp == null ? '' : fp));
    if (!m) return null;
    const s = m[1], out = [];
    let acc = 0, bits = 0;
    for (let i = 0; i < s.length; i++) {
      acc = (acc << 6) | _TT_B64.indexOf(s[i]); bits += 6;
      if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); acc &= (1 << bits) - 1; }
    }
    if (out.length !== 32 || acc !== 0) return null;
    return out;
  }
  function fpWords(fp) {
    const b = fpBytes(fp);
    if (!b) return [];
    const list = ttWordList(), words = [];
    for (let w = 0; w < 6; w++) {
      let v = 0;
      for (let k = 0; k < 11; k++) { const bit = w * 11 + k; v = (v << 1) | ((b[bit >> 3] >> (7 - (bit & 7))) & 1); }
      words.push(list[v]);
    }
    return words;
  }
  function wordsLine(fp) {
    const words = fpWords(fp);
    if (words.length !== 6) return null;
    const el = document.createElement('div');
    el.style.cssText = 'font:600 17px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:#e3e3e3;text-align:center;max-width:320px;margin:8px auto;word-spacing:4px';
    el.textContent = words.join(' ');
    el.title = 'Fingerprint words — compare with termtether identity on the box';
    return el;
  }

  function showTrust(info) {
    ui.raise();
    const handle = (info && info.handle) || ttHandle() || '';
    const gistOwner = String((info && info.gistOwner) || '').trim();
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px';
    title.textContent = handle ? ('Trust this box * ' + handle) : 'Trust this box';
    const msg = document.createElement('div');
    msg.style.cssText = 'color:#ababab;max-width:300px;margin:0 auto 8px';
    const keyChanged = info && info.reason === 'key-changed';
    // "matches the key published on GitHub" is a claim about a fetch that happened. Say it ONLY when
    // gistChecked is true (a live gist fetch confirmed this key in this verification). A remembered or
    // memoized owner is an earlier-confirmed name, not corroboration of the key in front of you.
    const gistChecked = !!(info && info.gistChecked);
    const stale = gistOwner && !gistChecked;
    if (keyChanged && gistOwner && gistChecked) msg.textContent = "This box's key changed. The new fingerprint matches the key published on GitHub as " + gistOwner + '.';
    else if (keyChanged && stale) msg.textContent = "This box's key changed, and GitHub was not reached to check the published key. " + gistOwner + ' is the owner previously confirmed for this box — compare the fingerprint yourself.';
    else if (keyChanged) msg.textContent = "This box's key changed. GitHub did not confirm the published key — compare the fingerprint yourself.";
    else if (gistOwner && gistChecked) msg.textContent = 'This fingerprint matches the key published on GitHub as ' + gistOwner + '. Confirm that is the owner before continuing.';
    else if (stale) msg.textContent = 'GitHub was not reached to compare this fingerprint to the published key. ' + gistOwner + ' is the owner previously confirmed for this box — compare the fingerprint on the box before trusting.';
    else msg.textContent = 'Compare the fingerprint with the box (termtether identity) before trusting.';
    const fp = document.createElement('div');
    fp.style.cssText = 'font-size:11px;color:#8e918f;word-break:break-all;max-width:280px;margin:0 auto';
    fp.textContent = String((info && info.fp) || '(no fingerprint)');
    const wordEl = wordsLine(info && info.fp);
    let note = null;
    if (info && info.noGistNote) {
      note = document.createElement('div');
      note.style.cssText = 'color:#ababab;max-width:300px;margin:0 auto 8px';
      note.textContent = String(info.noGistNote);
    }
    // Only offer to trust a NAME when GitHub actually vouched for it just now; otherwise the thing the
    // user is being asked to trust is the fingerprint, and the button has to say so.
    // Hack audit B11: says why the page stays here when the browser will not keep the decision (below).
    const notSaved = document.createElement('div');
    notSaved.style.cssText = 'color:#f1857c;max-width:300px;margin:8px auto 0';
    let clicked = false;
    const b = ui.btn(gistChecked && gistOwner ? ('Trust ' + gistOwner) : 'Trust this fingerprint', async () => {
      if (clicked) return;   // one reload per decision, however many taps land on the button
      clicked = true;
      // The reload skips this prompt only if the browser kept the key pin. A write it refuses (storage full,
      // blocked or partitioned) reloaded into this same prompt, forever, with no word why: read the pin back,
      // and stay here saying so. conn-card.js's trustBox does the same; this pinned file cannot share code.
      const pinKey = info && info.keyId && handle ? ttBoxKey(handle) : '';
      if (pinKey) {
        let kept = false;
        try { localStorage.setItem(pinKey, info.keyId); kept = localStorage.getItem(pinKey) === info.keyId; } catch (e) { kept = false; }
        if (!kept) {
          notSaved.textContent = 'This browser did not save your choice: storage for this site is full or blocked. Allow it, then tap again.';
          clicked = false;
          return;
        }
      }
      if (gistChecked && gistOwner) rememberOwner(gistOwner, handle);
      // Best effort: a boot pin that is not kept is seeded again on the next load.
      try { const sha = await selfSha(); if (sha) localStorage.setItem(ttBootPinKey(), sha); } catch (e) {}
      // The reload is a whole second connect. Fired straight away it lands inside the same 10 s edge
      // window as this load's burst and draws the 429, so hold it until that window is behind
      // us. See trustReloadWait for why this is a spaced reload and not a continuation of this peer.
      let wait = 0;
      try { wait = trustReloadWait(_ttOfferAt, performance.now()); } catch (e) {}
      if (wait > 0) { try { ui.set('Waiting...'); } catch (e) {} await new Promise((res) => setTimeout(res, wait)); }
      location.reload();
    });
    const parts = [title, msg];
    if (note) parts.push(note);
    if (wordEl) parts.push(wordEl);
    parts.push(fp, b, notSaved);
    ui.actions(parts);
  }

  // Two very different conditions arrive here. "GitHub is down" is rare and opaque; "your network has
  // spent GitHub's 60/hr unauthenticated budget" is common on a shared office egress, clears at a time
  // GitHub tells us, and is nobody-on-this-machine's fault. Reporting the second as the first turns
  // a quota the office spent into "it just spins at the office".
  function showGistDown(info) {
    ui.raise();
    const why = String((info && info.reason) || '');
    const limited = why.indexOf('rate-limited') >= 0;
    // GitHub's secondary limit is a different condition with a different remedy: it clears in seconds,
    // it says so in retry-after, and it has nothing to do with the 60/hr budget. Do not print a
    // primary-budget reset time for it.
    const slowDown = why.indexOf('secondary-limit') >= 0;
    const resetAt = Number(info && info.resetAt) || 0;
    const retryAfter = Number(info && info.retryAfter) || 0;
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px';
    title.textContent = limited ? 'GitHub rate limit reached' : (slowDown ? 'GitHub asked us to slow down' : 'Cannot verify box identity');
    const msg = document.createElement('div');
    msg.style.cssText = 'color:#ababab;max-width:320px;margin:0 auto';
    if (slowDown) {
      msg.textContent = 'GitHub is temporarily throttling requests from this network (a secondary rate limit).'
        + (retryAfter ? ' It asked us to wait ' + retryAfter + ' seconds.' : '')
        + ' Nothing is wrong with your sign-in or this box.';
    } else if (limited) {
      // Name the shared-network cause: the giveaway is that it works at home and not at the office, and
      // without saying so the user reasonably concludes their own sign-in is broken.
      const when = resetAt ? new Date(resetAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      msg.textContent = 'Verifying this box\'s owner needs one GitHub API call, and GitHub allows only '
        + ((info && info.limit) || '60') + ' per hour PER NETWORK — shared offices and VPNs often have none left.'
        + (when ? ' The limit resets at ' + when + '.' : '')
        + ' Nothing is wrong with your sign-in or this box.';
    } else {
      msg.textContent = 'cannot verify box identity: GitHub unreachable. Nothing was accepted in its place.';
    }
    const b = ui.btn(limited && resetAt ? 'Try again anyway' : 'Try again', () => location.reload());
    ui.actions([title, msg, b]);
  }

  // `had` (the pin being replaced) and `got` (what this origin is serving now) are both rendered: a
  // prompt that says "the bytes changed, trust them?" without naming them cannot be answered, only
  // dismissed, which trains the owner to click through the one gate that catches a poisoned CDN.
  // Shown as sha256 prefixes so they can be compared against the agent's own set —
  // `bootstrap-pin.json` in the release, or the hashes the deploy's gen-pin rotation printed.
  // `served`/`rows` come only from the trusted copy (bootGate): Trust then also replaces the cached copy,
  // and each changed path is listed. The served bytes calling this pass neither.
  // `why` (bootStaleCard only): the identity failure that kept the trusted copy from reaching the box.
  function showBootChanged(got, had, served, rows, keep, why) {
    ui.raise();
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px';
    title.textContent = 'Bootstrap changed';
    const msg = document.createElement('div');
    msg.style.cssText = 'color:#ababab;max-width:320px;margin:0 auto 8px';
    msg.textContent = 'The entry page on this origin is not the one you pinned after Trust. That is expected after a legitimate publish; it is also what a poisoned CDN would look like. Re-trust only if you meant to take an update.';
    if (why) msg.textContent = 'The copy this browser trusted could not verify your box (' + why + '), so it could not ask the box about these bytes. Compare the hashes below with the release\'s bootstrap-pin.json first. ' + msg.textContent;
    // Same styling as showTrust's fingerprint — this is the same kind of "compare before you trust" value.
    const fp = document.createElement('div');
    fp.style.cssText = 'font-size:11px;color:#8e918f;word-break:break-all;max-width:280px;margin:0 auto;text-align:left;line-height:1.6';
    const short = (h) => { h = String(h || ''); return h ? h.slice(0, 16) : '(none)'; };
    fp.textContent = 'pinned  ' + short(had) + '\nserving ' + short(got);
    fp.style.whiteSpace = 'pre';
    if (Array.isArray(rows) && rows.length) fp.textContent = rows.map((r) => r.path + '\n  pinned  ' + short(r.had) + '\n  serving ' + short(r.got)).join('\n');
    const b = ui.btn('Trust this bootstrap', async () => {
      try { if (got) localStorage.setItem(ttBootPinKey(), got); } catch (e) {}
      // The trusted copy is showing this card: what the owner just accepted becomes the cached copy. If it
      // cannot (the pair, its policy, the cache), the trusted copy carries on instead of showing this again.
      if (served) {
        if (await bootSeed(served)) await bootActivateSw(served['/assets/sw.js'].sha);
        else if (typeof keep === 'function') {
          ui.set('Loading app from your box...');
          Promise.resolve().then(keep).catch((e) => { ui.raise(); ui.fail('Could not reach your box (' + String((e && e.message) || e).slice(0, 80) + ')'); });
          return;
        }
      }
      location.reload();
    });
    ui.actions([title, msg, fp, b]);
  }
  // The trusted copy asked the box, and the box said the bytes this origin serves are NOT in its signed
  // pin set. That is what a poisoned CDN looks like, so this card offers no way to trust them. The page
  // the browser already trusted keeps working.
  function showBootUnsigned(rows, keep) {
    ui.raise();
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px;color:#f1857c';
    title.textContent = 'Warning: this page was not signed';
    const msg = document.createElement('div');
    msg.style.cssText = 'color:#ababab;max-width:340px;margin:0 auto 8px';
    msg.textContent = 'This origin is serving entry-page bytes your box did not sign. Your box was asked and said no, so they were not loaded. You can keep using the copy this browser already trusted. Run `termtether doctor` on the box.';
    const fp = document.createElement('div');
    fp.style.cssText = 'font-size:11px;color:#8e918f;word-break:break-all;max-width:300px;margin:0 auto;text-align:left;line-height:1.6;white-space:pre';
    fp.textContent = (rows || []).map((r) => r.path + '\n  trusted ' + String(r.had || '(none)').slice(0, 16) + '\n  serving ' + String(r.got || '').slice(0, 16)).join('\n');
    const b = ui.btn('Keep using the trusted copy', () => {
      ui.set('Loading app from your box...');
      Promise.resolve().then(keep).catch((e) => { ui.raise(); ui.fail('Could not reach your box (' + String((e && e.message) || e).slice(0, 80) + ')'); });
    });
    ui.actions([title, msg, fp, b]);
  }

  // The box publishes one public gist (publish.mjs): empty description, file name data.json,
  // body {"k":<jwk>,"fp":"SHA256:..."}. A browser that already pinned the key, and stored the
  // owner, but never stored a gist id, finds that gist by listing the owner's public gists.
  // Two pages and six file reads is the bound: a longer list cannot hang the connect. The login
  // and gist id are checked before they enter the URL, redirects are not followed, and a body
  // over the cap is not parsed.
  async function discoverAttestGist(login, pub) {
    const owner = String(login || '').trim();
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return { kind: 'prompt', why: 'bad-login' };
    const PAGES = 2, PER = 100, MAX_READ = 6, BUDGET = 2500, LIST_MAX = 4000000, GIST_MAX = 524288, FILE_MAX = 16384;
    const deadline = Date.now() + BUDGET;
    const remain = () => Math.max(0, deadline - Date.now());
    const bounded = async (ms, run) => {
      const slice = Math.min(ms, remain());
      if (slice <= 0) return { ok: false, reason: 'timeout' };
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => { try { ctrl && ctrl.abort(); } catch (e) {} resolve({ ok: false, reason: 'timeout' }); }, slice);
      });
      const work = (async () => {
        try { return await run(ctrl ? ctrl.signal : undefined); }
        catch (e) { return { ok: false, reason: (e && e.name === 'AbortError') ? 'timeout' : 'unreachable' }; }
      })();
      try { return await Promise.race([work, timeout]); }
      finally { clearTimeout(timer); }
    };
    // content-length can lie. Stop reading once the cap is passed so a huge body cannot pin the
    // main thread inside JSON.parse, and never treat that body as an empty list.
    const cap = async (r, max) => {
      const n = Number(r.headers.get('content-length')) || 0;
      if (n > max) { try { if (r.body && r.body.cancel) r.body.cancel(); } catch (e) {} return null; }
      const rd = r.body && r.body.getReader && r.body.getReader();
      if (!rd) { const t = await r.text(); return t.length > max ? null : t; }
      const ps = []; let u = 0;
      for (;;) {
        const s = await rd.read();
        if (s.done) break;
        u += s.value.byteLength;
        if (u > max) { try { rd.cancel(); } catch (e) {} return null; }
        ps.push(s.value);
      }
      const b = new Uint8Array(u); let o = 0;
      for (let i = 0; i < ps.length; i++) { b.set(ps[i], o); o += ps[i].byteLength; }
      return new TextDecoder().decode(b);
    };
    const classify = (status, headers) => {
      if (status === 403 || status === 429) {
        const retry = Number(headers.get('retry-after')) || 0;
        if (retry > 0) return { ok: false, reason: 'secondary-limit' };
        if (headers.get('x-ratelimit-remaining') === '0') return { ok: false, reason: 'rate-limited' };
      }
      if (status === 404) return { ok: false, reason: 'not-found' };
      // Only a 404 means the account is gone. Any other non-2xx keeps the anchor.
      if (status < 200 || status >= 300) return { ok: false, reason: 'http-' + status };
      return null;
    };
    const sameKey = (k) => !!(k && pub && k.kty === pub.kty && k.crv === pub.crv && k.x === pub.x && k.y === pub.y);
    const otherKey = (k) => !!(k && typeof k.kty === 'string' && typeof k.crv === 'string' && typeof k.x === 'string' && typeof k.y === 'string' && !sameKey(k));
    let sawOther = false, reads = 0;
    for (let page = 1; page <= PAGES; page++) {
      const listed = await bounded(1500, async (signal) => {
        const r = await fetch(ttGhApi() + '/users/' + encodeURIComponent(owner) + '/gists?per_page=' + PER + '&page=' + page, {
          cache: 'no-store', redirect: 'error', headers: { Accept: 'application/vnd.github+json' }, signal: signal,
        });
        const bad = classify(r.status, r.headers);
        if (bad) return bad;
        const text = await cap(r, LIST_MAX);
        if (text == null) return { ok: false, reason: 'truncated' };
        let body; try { body = JSON.parse(text); } catch (e) { return { ok: false, reason: 'unreachable' }; }
        if (!Array.isArray(body)) return { ok: false, reason: 'unreachable' };
        return { ok: true, gists: body };
      });
      if (!listed.ok) {
        if (listed.reason === 'not-found' && page === 1) return { kind: 'none' };
        // Another key was already published. A later page failure must not stale-accept over it.
        if (sawOther) return { kind: 'prompt', why: listed.reason || 'unreachable' };
        if (listed.reason === 'not-found') break;
        return { kind: gistSoftFail(listed.reason) ? 'soft' : 'prompt', why: listed.reason || 'unreachable' };
      }
      const rows = listed.gists;
      for (let i = 0; i < rows.length; i++) {
        const g = rows[i];
        if (!g || g.public === false || g.description) continue;
        const id = String(g.id || '');
        if (!/^[0-9a-f]{1,64}$/i.test(id) || !(g.files && g.files['data.json'])) continue;
        if (reads >= MAX_READ) return { kind: 'prompt', why: 'truncated' };
        reads++;
        const got = await bounded(Math.min(1200, remain() || 1), async (signal) => {
          const r = await fetch(ttGhApi() + '/gists/' + encodeURIComponent(id), {
            cache: 'no-store', redirect: 'error', headers: { Accept: 'application/vnd.github+json' }, signal: signal,
          });
          const bad = classify(r.status, r.headers);
          if (bad) return bad;
          const text = await cap(r, GIST_MAX);
          if (text == null) return { ok: false, reason: 'truncated' };
          let gist; try { gist = JSON.parse(text); } catch (e) { return { ok: false, reason: 'unreachable' }; }
          return { ok: true, gist: gist };
        });
        if (!got.ok) {
          if (got.reason === 'not-found') continue;
          if (sawOther) return { kind: 'prompt', why: got.reason || 'unreachable' };
          return { kind: gistSoftFail(got.reason) ? 'soft' : 'prompt', why: got.reason || 'unreachable' };
        }
        const who = got.gist && got.gist.owner && String(got.gist.owner.login || '');
        if (!who || who.toLowerCase() !== owner.toLowerCase()) continue;
        let parsed = null;
        try {
          const f = got.gist.files && got.gist.files['data.json'];
          const raw = f && f.content;
          if (typeof raw !== 'string' || raw.length > FILE_MAX) { parsed = null; }
          else parsed = JSON.parse(raw);
        } catch (e) { parsed = null; }
        if (!parsed || typeof parsed.fp !== 'string' || parsed.fp.indexOf('SHA256:') !== 0) continue;
        if (sameKey(parsed.k)) return { kind: 'this', gistId: id };
        if (otherKey(parsed.k)) sawOther = true;
      }
      if (rows.length < PER) return sawOther ? { kind: 'other' } : { kind: 'none' };
    }
    return { kind: 'prompt', why: 'truncated' };
  }

  // The box reaps an unauthenticated UI peer at PEER_AUTH_MS (12s), and that
  // timer starts when the offer arrives — before this fetch returns. Spending the whole budget
  // on a hung api.github.com applies the answer after the peer is already gone, so the card
  // loops on "connecting". The full budget is only the no-cache ceiling: then we fail closed.
  // A verified cache (pinned key + an owner a previous live gist confirmed) uses the short
  // budget and then the existing soft-fail fallback, so auth still finishes inside the hold.
  // Fetch the box-key gist from GitHub with a hard timeout. A hang here would freeze the
  // connecting card (looks like the app is looping). Distinguish outage/rate-limit from a bad id.
  //
  // Availability of the *live* confirm, same third party, no new trust anchor:
  //   1. longer timeout on the first API try (10s);
  //   2. one retry with a short backoff on soft failures only (5s);
  //   3. gist.githubusercontent.com raw as a second GitHub-operated surface when the API stays
  //      soft-failed AND we already know the expected owner (URL path proves ownership; a raw
  //      body alone cannot). Hard failures (not-found / bare http-403) still fail closed with
  //      no retry and no raw — those are revocation / block signals, not flakes.
  // No silent-TOFU: first connect with no owner still cannot mint an owner from a raw body.
  async function fetchGist(id, opts) {
    const ownerHint = (opts && opts.owner) ? String(opts.owner).trim() : '';
    const GIST_BUDGET_MS = 12000;
    // Overall budget across every leg (API try + backoff + retry + raw). Per-leg timeouts are
    // ceilings inside this budget — without it a full outage adds them (~25s) before the user
    // hears anything. 12s keeps the first 10s try intact and leaves ~2s for a
    // short retry or a raw probe; past the deadline we surface the last soft failure.
    // A positive budgetMs shorter than that (the verified-cache path) replaces it. Anything else
    // keeps the full ceiling — a caller cannot stretch the wait.
    const asked = Number(opts && opts.budgetMs);
    const overallMs = (asked > 0 && asked < GIST_BUDGET_MS) ? asked : GIST_BUDGET_MS;
    const deadline = Date.now() + overallMs;
    const remain = () => Math.max(0, deadline - Date.now());
    const soft = (why) => {
      const w = String(why || '');
      return w === 'rate-limited' || w === 'secondary-limit' || w === 'timeout' || w === 'unreachable' || /^http-5\d\d$/.test(w);
    };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    // The abort covers headers AND the body. Clearing the timer when fetch() resolves (headers
    // arrived) would leave r.json()/r.text() unbounded, so a stalled gist body would never return
    // and the auth hold would reap the peer. The race returns `timeout` even if abort does not reject.
    const bounded = async (ms, run) => {
      const slice = Math.min(ms, remain());
      if (slice <= 0) return { ok: false, reason: 'timeout' };
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => { try { ctrl && ctrl.abort(); } catch (e) {} resolve({ ok: false, reason: 'timeout' }); }, slice);
      });
      const work = (async () => {
        try { return await run(ctrl ? ctrl.signal : undefined); }
        catch (e) { return { ok: false, reason: (e && e.name === 'AbortError') ? 'timeout' : 'unreachable' }; }
      })();
      try { return await Promise.race([work, timeout]); }
      finally { clearTimeout(timer); }
    };
    const once = (ms) => bounded(ms, async (signal) => {
      const r = await fetch(ttGhApi() + '/gists/' + encodeURIComponent(id), {
        cache: 'no-store',
        headers: { Accept: 'application/vnd.github+json' },
        signal: signal,
      });
      // Being throttled is not the same as GitHub being down. Only
      // `x-ratelimit-remaining: 0` proves the primary budget is spent — x-ratelimit-limit rides on
      // essentially every api.github.com response, so accepting it as the predicate would classify
      // EVERY 403 (blocked gists, DMCA takedowns, IP/UA blocks) as a rate limit and print a
      // reset time for a budget nobody had touched. The *secondary* limit is a separate condition
      // (retry-after, clears in seconds), so it gets its own reason.
      if (r.status === 403 || r.status === 429) {
        const retry = Number(r.headers.get('retry-after')) || 0;
        if (retry > 0) return { ok: false, reason: 'secondary-limit', retryAfter: retry };
        if (r.headers.get('x-ratelimit-remaining') === '0') {
          const reset = Number(r.headers.get('x-ratelimit-reset')) || 0;
          return { ok: false, reason: 'rate-limited', resetAt: reset, limit: r.headers.get('x-ratelimit-limit') || '' };
        }
      }
      if (r.status === 403 || r.status === 429 || r.status === 503 || r.status >= 500) return { ok: false, reason: 'http-' + r.status };
      if (!r.ok) return { ok: false, reason: 'not-found' };
      return { ok: true, gist: await r.json() };
    });
    // First try: longer timeout. Soft fail only → one backoff retry at the original 5s budget,
    // both clipped by the overall deadline above.
    let got = await once(10000);
    if (got.ok || !soft(got.reason)) return got;
    if (remain() < 200) return got;
    await sleep(Math.min(400, remain()));
    if (opts && typeof opts.onRetry === 'function') { try { opts.onRetry('api'); } catch (e) {} }
    got = await once(5000);
    if (got.ok || !soft(got.reason)) return got;
    // Raw surface: only with an owner hint, and only after soft API failure. The owner is part of
    // the URL, so a 200 means GitHub served this gist under that account — same third party,
    // second path. Without an owner we cannot invent one from a raw body (would be silent-TOFU).
    if (remain() < 200) return got;
    if (ownerHint && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(ownerHint)) {
      if (opts && typeof opts.onRetry === 'function') { try { opts.onRetry('raw'); } catch (e) {} }
      const rawUrls = [
        ttGhRaw() + '/' + encodeURIComponent(ownerHint) + '/' + encodeURIComponent(id) + '/raw/data.json',
        ttGhRaw() + '/' + encodeURIComponent(ownerHint) + '/' + encodeURIComponent(id) + '/raw/',
      ];
      for (let i = 0; i < rawUrls.length; i++) {
        const leg = await bounded(5000, async (signal) => {
          const r = await fetch(rawUrls[i], { cache: 'no-store', signal: signal });
          if (r.status === 404) return { ok: false, reason: 'not-found' };
          if (!r.ok) return { ok: false, reason: 'http-' + r.status };
          const text = await r.text();
          // Synthesize the API shape peekGist already reads. Owner comes from the URL we asked
          // GitHub to serve — not from the body — so a MITM cannot plant a key under the wrong login.
          return { ok: true, gist: { owner: { login: ownerHint }, files: { 'data.json': { content: text } } }, via: 'raw' };
        });
        if (leg.ok) return leg;
        // 404, a stall, or a transport flake: try the other raw URL. Any other answer stands.
        if (leg.reason !== 'not-found' && leg.reason !== 'timeout' && leg.reason !== 'unreachable') break;
      }
    }
    return got;
  }
  async function peekGist(att, ownerLogin, opts) {
    if (!att || !att.gist || !/^[0-9a-f]+$/i.test(String(att.gist))) return { reached: false, matched: false, owner: '', why: 'no-id' };
    const got = await fetchGist(att.gist, { owner: ownerLogin || '', budgetMs: opts && opts.budgetMs });
    if (!got.ok) return { reached: false, matched: false, owner: '', why: got.reason, resetAt: got.resetAt || 0, limit: got.limit || '', retryAfter: got.retryAfter || 0 };
    const g = got.gist;
    const f = g && g.files && (g.files['data.json'] || Object.values(g.files)[0]);
    // Published shape is {k: {kty,crv,x,y}, fp: "SHA256:..."} (publish.mjs). The key is
    // under `.k`, not `.pub`.
    let pub; try { pub = f && JSON.parse(f.content).k; } catch { pub = null; }
    const matched = !!(g && g.owner && pub && att.pub
      && pub.kty === att.pub.kty && pub.crv === att.pub.crv && pub.x === att.pub.x && pub.y === att.pub.y);
    let owner = '';
    if (matched) {
      const login = String(g.owner.login || '');
      if (/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) owner = login;
    }
    return { reached: true, matched: matched && !!owner, owner: owner, why: '' };
  }

  async function verifyBox(att, answerSdp, ownerLogin, nonce) {
    try {
      if (!att || att.alg !== 'ES256' || !att.pub || !att.dtls || !att.sig) return { ok: false, reason: 'malformed' };
      const b64url = (s) => { const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '=')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
      const fps = []; const fpRe = /^a=fingerprint:(\S+)\s+([0-9A-Fa-f:]+)/gim; let fm;
      while ((fm = fpRe.exec(String(answerSdp || '')))) fps.push(fm[1].toLowerCase() + ' ' + fm[2].toUpperCase());
      if (!fps.length) return { ok: false, reason: 'no-dtls' };
      if (fps.some((f) => f !== String(att.dtls))) return { ok: false, reason: 'dtls-mismatch' };
      // SAFETY: the nonce binding is mandatory. The relay is untrusted and must not be able
      // to switch it off by dropping `nonce` from the offer, so always verify over dtls\n<the nonce WE sent>.
      const want = String(nonce || '');
      if (!want || att.nonce == null || att.nonce === '') return { ok: false, reason: 'nonce-missing' };
      if (String(att.nonce) !== want) return { ok: false, reason: 'nonce-mismatch' };
      const signed = String(att.dtls) + '\n' + want;
      const key = await crypto.subtle.importKey('jwk', att.pub, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
      const sigOk = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64url(att.sig), new TextEncoder().encode(signed));
      if (!sigOk) return { ok: false, reason: 'bad-sig' };
      // Show a fp DERIVED from the verified key (identity.mjs format), never att.fp.
      const fp = 'SHA256:' + btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', await crypto.subtle.exportKey('spki', key))))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      if (att.fp != null && att.fp !== '' && String(att.fp) !== fp) return { ok: false, reason: 'fp-mismatch' };
      const handle = ttHandle();
      const keyId = JSON.stringify({ kty: att.pub.kty, crv: att.pub.crv, x: att.pub.x, y: att.pub.y });
      let gistId = (att.gist && /^[0-9a-f]+$/i.test(String(att.gist))) ? String(att.gist) : '';
      const attGist = gistId;
      let hadPin = false, pinMismatch = false;
      try {
        const prev = localStorage.getItem(ttBoxKey(handle));
        if (prev) { if (prev !== keyId) pinMismatch = true; else hadPin = true; }
      } catch (e) {}
      // The attestation named no gist. A gist this browser already saw for this exact key is still
      // fetched: a withdrawn gist 404s, a republished gist still names the key. A different key does
      // not borrow that id, and does not get to erase it by leaving the gist out.
      if (!gistId && hadPin && !pinMismatch) {
        const rid = rememberedGistId(handle, keyId);
        if (rid) gistId = rid;
      }
      // The owner's published gists decide, never what this browser remembers. An owner anchor with no usable
      // gist id (none stored, or the stored one 404s) lists that owner's public gists. null: no anchor to ask
      // for. {id}: this key is published there. {res}: the answer.
      const discoverFor = async (gone) => {
        const anchor = storedOwner(handle);
        const pageOwner = String(ownerLogin || '').trim();
        if (!anchor || (pageOwner && anchor.toLowerCase() !== pageOwner.toLowerCase())) return null;
        const found = await discoverAttestGist(anchor, att.pub);
        // A second attestation can store an id, drop the anchor, or change the pin while this
        // list is in flight. Do not apply a stale decision over that.
        let pinNow = '';
        try { pinNow = localStorage.getItem(ttBoxKey(handle)) || ''; } catch (e) { pinNow = keyId; }
        const anchorNow = storedOwner(handle);
        if (pinNow !== keyId || anchorNow.toLowerCase() !== anchor.toLowerCase()) {
          return { res: { ok: false, reason: 'needs-trust', fp: fp, keyId: keyId, handle: handle, gistOwner: anchorNow || anchor, gistChecked: false, gistFromCache: false, gistWhy: 'raced', gistId: '' } };
        }
        const ridNow = rememberedGistId(handle, keyId);
        if (ridNow && ridNow !== gone) return { id: ridNow };
        if (found && found.kind === 'this' && /^[0-9a-f]{1,64}$/i.test(String(found.gistId || ''))) return { id: String(found.gistId) };
        if (found && found.kind === 'none') {
          clearGistOwnerCache(handle);
          try { localStorage.removeItem(gistIdKey(handle)); } catch (e) {}
          dropOwnerAnchor(handle);
          return { res: { ok: true, pinned: false, gistChecked: false, fromCache: false, keyId: keyId, owner: '' } };
        }
        if (found && found.kind === 'other') { clearGistOwnerCache(handle); return { res: { ok: false, reason: 'gist-key-mismatch' } }; }
        const why = (found && found.why) || 'unreachable';
        if (found && found.kind === 'soft' && gistSoftFail(why) && pageOwner
            && anchor.toLowerCase() === pageOwner.toLowerCase() && staleOwnerAllowed(handle, keyId)) {
          return { res: { ok: true, pinned: false, gistChecked: false, fromCache: true, keyId: keyId, owner: anchor } };
        }
        return { res: { ok: false, reason: 'needs-trust', fp: fp, keyId: keyId, handle: handle, gistOwner: anchor, gistChecked: false, gistFromCache: false, gistWhy: why, gistId: '' } };
      };
      if (!gistId && hadPin && !pinMismatch) {
        const d = await discoverFor('');
        if (d && d.res) return d.res;
        if (d) gistId = d.id;
      }
      // Stop spending a GitHub call on every attempt WITHOUT letting the gist check become
      // something that happens once and then never again. Exactly two bounded relaxations, and both
      // require a key pin that already matches this exact key:
      //   (a) memo — a LIVE result for this (handle, keyId, gistId) from within the last hour is reused;
      //   (b) fallback — if the live fetch actually fails for a reason that says nothing about the key
      //       (quota / timeout / transport / GitHub 5xx) we proceed on the owner remembered for this
      //       pinned key instead of failing closed. This is the office-NAT case: the pin has already
      //       established this keyId, so an unreachable GitHub adds no information.
      // Neither can stand in for the fetch on a box with no pin, on a changed key, or on a 404/403
      // gist. That is what keeps "republish the gist with a new key" a working revocation: within an
      // hour the memo expires, the live fetch runs, and the stale key fails closed on gist-key-mismatch.
      // The remembered owner is a fallback ON A FAILED FETCH, never a replacement FOR the fetch.
      let peek = null;
      let gistLive = false;   // true ONLY if a live fetch confirmed the key in THIS verification
      const look = async () => {
        const cachedOwner = (hadPin && !pinMismatch) ? readGistOwnerCache(handle, keyId, gistId) : null;
        if (cachedOwner && cachedOwner.owner
            && (!ownerLogin || cachedOwner.owner.toLowerCase() === String(ownerLogin).toLowerCase())) {
          peek = { reached: true, matched: true, owner: cachedOwner.owner, why: 'cached', fromCache: true };
        } else {
          // A pin plus an owner a previous live gist confirmed is a verified cache. Ask
          // GitHub, but only for long enough that a hang still falls through to that cache inside the
          // box's auth hold. No cache keeps the full budget and fails closed below. The fetch is not skipped.
          const GIST_CACHED_BUDGET_MS = 2500;
          const rememberedNow = storedOwner(handle);
          const verifiedCache = !!(ownerLogin && hadPin && !pinMismatch && rememberedNow
            && rememberedNow.toLowerCase() === String(ownerLogin).toLowerCase());
          const peekAtt = (gistId && String(att.gist || '') !== gistId) ? Object.assign({}, att, { gist: gistId }) : att;
          peek = await peekGist(peekAtt, ownerLogin, verifiedCache ? { budgetMs: GIST_CACHED_BUDGET_MS } : null);
          gistLive = !!(peek.reached && peek.matched && peek.owner);
          if (gistLive) writeGistOwnerCache(handle, keyId, gistId, peek.owner);
          if (gistLive) writeOwnerLiveOk(handle, keyId);
          if (!peek.reached && ownerLogin && hadPin && !pinMismatch && gistSoftFail(peek.why)) {
            // Compare the PERSISTED anchor: the page global window.__TT_OWNER IS ownerLogin, which
            // IS ownerLogin, so the comparison would be true by construction and corroborate nothing.
            // tt_owner:<handle> is written only after a live gist confirmation, so it is real evidence.
            if (rememberedNow && rememberedNow.toLowerCase() === String(ownerLogin).toLowerCase()
                && staleOwnerAllowed(handle, keyId)) {
              peek = { reached: true, matched: true, owner: rememberedNow, why: 'stale:' + (peek.why || 'unreachable'), fromCache: true, stale: true };
            }
          }
        }
      };
      await look();
      // A remembered id (not attested) that 404s is not the owner's word on its own: the owner may have
      // deleted it and published this key, or another key, in a new gist. Ask the owner's list, as above.
      let gone = '';
      if (ownerLogin && !attGist && !peek.reached && peek.why === 'not-found' && hadPin && !pinMismatch) {
        const d = await discoverFor(gistId);
        if (d && d.res) return d.res;
        if (d) { gone = gistId; gistId = d.id; await look(); }
      }
      // gistChecked means "GitHub confirmed this key, just now". A memo hit and the unreachable-GitHub
      // fallback are neither, so they leave it false and carry gistFromCache/gistWhy instead — the UI
      // must not tell anyone GitHub corroborated something GitHub was never asked.
      const trustInfo = { fp: fp, keyId: keyId, handle: handle, gistOwner: peek.owner, gistChecked: gistLive, gistFromCache: !!peek.fromCache, gistWhy: peek.why || '', gistId: gistId };
      // #ttk= is compared to the fingerprint derived above, never to att.fp. A pin this
      // origin already holds wins: a different presented key is still key-changed, and a matching pin
      // is unchanged. With no pin, a mismatch refuses with no Trust button. A match may pin, but not
      // past an owner anchor's gist check (that branch runs first) and not past a kernel anchor that
      // says the key changed.
      const ttk = String(_ttTtk || '');
      const ttkMiss = !!ttk && fp !== 'SHA256:' + ttk;
      const ttkHit = !!ttk && !ttkMiss;
      // Record the gist id only once this key is the one we are accepting. A key-changed prompt and
      // an owner mismatch return before this, so they leave the pinned key's id in place. A soft
      // failure did not confirm the id, so it does not get recorded either.
      const keepId = () => {
        if (peek.stale || !gistId || !gistLive && !peek.fromCache) return;
        try { localStorage.setItem(gistIdKey(handle), JSON.stringify({ keyId, gistId })); } catch (e) {}
      };
      if (ownerLogin) {
        if (!gistId) {
          // Nothing was named, nothing is remembered, and no stored owner anchor was recovered
          // above. A matching pin is enough. A different key is still the key-changed prompt, and
          // that prompt must not wipe a gist id for the pinned key. No pin is the ordinary Trust
          // prompt. The extra line is for a share link, which sets the page owner and does not
          // store an anchor.
          if (pinMismatch) {
            const changed = Object.assign({ ok: false, reason: 'key-changed' }, trustInfo);
            changed.gistChecked = false;
            return changed;
          }
          if (hadPin) return { ok: true, pinned: false, gistChecked: false, fromCache: false, keyId: keyId, owner: '' };
          const out = Object.assign({ ok: false, reason: 'needs-trust' }, trustInfo);
          out.gistChecked = false;
          if (!storedOwner(handle)) out.noGistNote = 'This box no longer offers GitHub verification';
          return out;
        }
        // The id was remembered, not attested, it 404s, and no owner anchor is stored (one is listed
        // above): drop the id and keep the pin. A stored anchor that names another owner than the page
        // is not "no anchor", so it fails closed too, as does an attested or a listed gist that 404s.
        if (!attGist && !gone && !peek.reached && peek.why === 'not-found' && hadPin && !pinMismatch && !storedOwner(handle)) {
          clearGistOwnerCache(handle);
          try { localStorage.removeItem(gistIdKey(handle)); } catch (e) {}
          dropOwnerAnchor(handle);
          return { ok: true, pinned: false, gistChecked: false, fromCache: false, keyId: keyId, owner: '' };
        }
        if (!peek.reached) return { ok: false, reason: 'gist-unreachable:' + (peek.why || 'unreachable'), handle: handle, fp: fp, resetAt: peek.resetAt || 0, limit: peek.limit || '', retryAfter: peek.retryAfter || 0 };
        if (!peek.matched || peek.owner.toLowerCase() !== ownerLogin.toLowerCase()) {
          clearGistOwnerCache(handle);
          return { ok: false, reason: peek.matched ? 'owner-mismatch' : 'gist-key-mismatch' };
        }
        if (pinMismatch) { clearGistOwnerCache(handle); return Object.assign({ ok: false, reason: 'key-changed' }, trustInfo, { gistOwner: peek.owner }); }
        if (!hadPin && ttkMiss) { clearGistOwnerCache(handle); return { ok: false, reason: 'ttk-refused', fp: fp, handle: handle, keyId: keyId }; }
        // A combined #tto=&ttk= link sets an owner, so this branch runs first. The gist check above
        // does not get to skip a kernel anchor for a different key: that is still the key-changed prompt,
        // and the link must not pin over it.
        if (!hadPin && ttkHit) {
          const carry = carriedTrust(_ttCarried, keyId, gistLive, peek.owner);
          if (carry === 'key-changed') {
            clearGistOwnerCache(handle);
            return Object.assign({ ok: false, reason: 'key-changed' }, trustInfo, { gistOwner: peek.owner });
          }
        }
        if (!hadPin) { try { localStorage.setItem(ttBoxKey(handle), keyId); } catch (e) {} }
        rememberOwner(peek.owner, handle);
        keepId();
        // ttkPinned only when this connect actually pinned from the link. A later deep-equal of the
        // ordinary owner result must not grow a field.
        const out = { ok: true, pinned: !hadPin, gistChecked: gistLive, fromCache: !!peek.fromCache, keyId: keyId, owner: peek.owner };
        if (!hadPin && ttkHit) out.ttkPinned = true;
        return out;
      }
      if (hadPin) {
        // Backfill the client's owner anchor ONLY from a live confirmation. Promoting a memoized or
        // remembered name into tt_owner:<handle> would let a value that started in sessionStorage
        // become the anchor every later connect is checked against.
        if (gistLive && peek.owner) rememberOwner(peek.owner, handle);
        keepId();
        return { ok: true, pinned: false, gistChecked: gistLive, fromCache: !!peek.fromCache, keyId: keyId, owner: peek.owner };
      }
      // No pin here and no expected owner. A fresh origin after a rotation lands here even for a
      // box this browser verified minutes ago. The kernel's anchor can stand in for the Trust click only for
      // the same key, confirmed live under the same owner. A changed pin on THIS origin wins over any anchor.
      const carry = pinMismatch ? '' : carriedTrust(_ttCarried, keyId, gistLive, peek.owner);
      if (!pinMismatch && ttkMiss) {
        clearGistOwnerCache(handle);
        return { ok: false, reason: 'ttk-refused', fp: fp, handle: handle, keyId: keyId };
      }
      if (!pinMismatch && ttkHit && carry !== 'key-changed') {
        try { localStorage.setItem(ttBoxKey(handle), keyId); } catch (e) {}
        if (gistLive && peek.owner) rememberOwner(peek.owner, handle);
        keepId();
        return { ok: true, pinned: true, ttkPinned: true, carried: carry === 'accept', gistChecked: gistLive, fromCache: false, keyId: keyId, owner: peek.owner };
      }
      if (carry === 'accept') {
        try { localStorage.setItem(ttBoxKey(handle), keyId); } catch (e) {}
        rememberOwner(peek.owner, handle);
        keepId();
        return { ok: true, pinned: true, carried: true, gistChecked: true, fromCache: false, keyId: keyId, owner: peek.owner };
      }
      clearGistOwnerCache(handle);
      return Object.assign({ ok: false, reason: (pinMismatch || carry === 'key-changed') ? 'key-changed' : 'needs-trust' }, trustInfo);
    } catch (e) { return { ok: false, reason: 'error:' + ((e && e.message) || e) }; }
  }

  const _unb64 = (b) => { const s = atob(b); const u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); return u8; };

  function ctrlFetch(dc, pend, seqRef, path) {
    const id = 'r' + (++seqRef.n) + Date.now().toString(36);
    return new Promise((resolve, reject) => {
      // Timeout fires on state, not map membership.
      const rec = {
        chunks: [], status: 0, done: false,
        fail(err) { if (rec.done) return; rec.done = true; clearTimeout(to); pend.delete(id); reject(err); },
        settle(r) {
          if (rec.done) return; rec.done = true;
          clearTimeout(to); pend.delete(id);
          let u8;
          if (r.chunks) { let n = 0; for (const c of r.chunks) n += c.length; u8 = new Uint8Array(n); let o = 0; for (const c of r.chunks) { u8.set(c, o); o += c.length; } }
          else u8 = r.body ? _unb64(r.body) : new Uint8Array();
          resolve({ status: r.status || 502, body: u8 });
        },
      };
      const to = setTimeout(() => { const q = pend.get(id); if (q) q.fail(new Error('control tunnel timeout')); }, 120000);
      pend.set(id, rec);
      try { dc.send(JSON.stringify({ id, method: 'GET', path: path, headers: {}, body: null })); }
      catch (e) { rec.fail(e); }
    });
  }

  // >>> tab-cid core: bootstrap.js holds a byte-identical copy; tab-cid.test.mjs checks it.
  // The pure part, with its inputs injected so a test can run it without a browser. env: ss() / ls() the
  // two storages (either may throw), now(), rand(), setInterval / clearInterval, on(type, fn).
  function ttTabCid(env) {
    const STALE_MS = 8000, RENEW_MS = 3000, SWEEP_MS = 3600000;
    const CID_KEY = 'termtetherCid', PREV_KEY = 'termtetherCidPrev', LIVE = 'tt_cid_live:';
    const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
    const mint = (p) => (p + env.rand().toString(36).slice(2) + env.now().toString(36)).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
    const inst = mint('i');
    let cid = '', prev = '', kept = false, timer = null;
    const subs = [];
    const lease = (c) => { try { const o = JSON.parse(env.ls().getItem(LIVE + c) || 'null'); return (o && typeof o.inst === 'string') ? o : null; } catch (e) { return null; } };
    const liveElsewhere = (c) => { const o = lease(c); return !!o && o.inst !== inst && Math.abs(env.now() - Number(o.at)) < STALE_MS; };
    const take = () => env.ls().setItem(LIVE + cid, JSON.stringify({ inst: inst, at: env.now() }));
    const drop = (c) => { try { const o = lease(c); if (o && o.inst === inst) env.ls().removeItem(LIVE + c); } catch (e) {} };
    // A tab that crashed never removed its lease. Clear the long-dead ones so the keys do not pile up.
    const sweep = () => {
      try {
        const ls = env.ls(), dead = [];
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i);
          if (!k || k.indexOf(LIVE) !== 0) continue;
          const o = lease(k.slice(LIVE.length));
          if (!o || !(env.now() - Number(o.at) <= SWEEP_MS)) dead.push(k);
        }
        dead.forEach((k) => ls.removeItem(k));
      } catch (e) {}
    };
    // Pick this document's cid. Synchronous: nothing has labelled a terminal yet.
    function claim() {
      try {
        const ss = env.ss();
        let c = ss.getItem(CID_KEY) || '';
        prev = ss.getItem(PREV_KEY) || '';
        if (!ID_RE.test(c) || liveElsewhere(c)) { c = mint('c'); prev = ''; }
        cid = c; take(); ss.setItem(CID_KEY, c); kept = true;
      } catch (e) { cid = mint('c'); prev = ''; kept = false; }
      if (!ID_RE.test(prev)) prev = '';
    }
    function remint(why) {
      const old = cid;
      if (kept) drop(old);
      cid = mint('c'); prev = '';
      if (kept) { try { take(); env.ss().setItem(CID_KEY, cid); } catch (e) { kept = false; } }
      for (const f of subs) { try { f(cid, old, why); } catch (e) {} }
    }
    // Only while the page is live (the timer runs from start/pageshow to pagehide). On unload the spec fires
    // visibilitychange AFTER pagehide; renewing there would re-take the lease the reload must find free.
    function renew() { if (kept && timer) { try { take(); } catch (e) {} } }
    // pagehide: hand the cid on. The lease goes, so this tab's next document (a reload) keeps the cid,
    // and `prev` tells the box that document is this one's successor, not another window.
    function onHide() {
      if (timer) { env.clearInterval(timer); timer = null; }
      if (!kept) return;
      drop(cid);
      try { env.ss().setItem(PREV_KEY, inst); } catch (e) {}
    }
    // pageshow from the back/forward cache: this document is live again. Re-take the lease, unless another
    // window took the cid while this one was cached.
    function onShow(e) {
      if (!e || !e.persisted || timer || !kept) return;
      timer = env.setInterval(renew, RENEW_MS);
      if (liveElsewhere(cid)) remint('restored'); else renew();
    }
    return {
      v: 1,
      inst: inst,
      cid: () => cid,
      // What follows `&cid=<cid>` on the term label. An older box ignores both fields.
      instArgs: () => '&inst=' + inst + (prev ? '&prev=' + prev : ''),
      // The box refused a terminal on `c` because another live window holds it. Mint a new cid, unless
      // this document already moved off `c` (a second refusal that crossed the first in flight).
      conflict: (c) => { if (!c || String(c) !== cid) return false; remint('conflict'); return true; },
      onChange: (f) => { if (typeof f === 'function') subs.push(f); },
      start: () => {
        claim(); sweep();
        if (kept) timer = env.setInterval(renew, RENEW_MS);
        try { env.on('pagehide', onHide); env.on('pageshow', onShow); env.on('visibilitychange', renew); } catch (e) {}
      },
    };
  }
  // The browser side: one per document. Whoever runs first (the bootstrap, or this bundle on a page the
  // bootstrap did not load) installs it; a second call returns the first.
  function ttTabCidInstall() {
    if (window.__ttTabCid) return window.__ttTabCid;
    const tc = ttTabCid({
      ss: () => window.sessionStorage, ls: () => window.localStorage,
      now: () => Date.now(), rand: () => Math.random(),
      setInterval: (f, ms) => window.setInterval(f, ms), clearInterval: (t) => window.clearInterval(t),
      on: (t, f) => (t === 'visibilitychange' ? document : window).addEventListener(t, f),
    });
    tc.start();
    window.__ttTabCid = tc;
    return tc;
  }
  // <<< tab-cid core

  // The /offer request. The identity-free relay cap rides it as it rides /ice, so the signal
  // Worker can gate UI offers on it; the identity token still never does. No cap => no header,
  // never an empty one (the Worker logs missing and invalid apart, and that log decides enforcement).
  function offerInit(body, oidc) {
    const opts = { method: 'POST', headers: { 'content-type': 'application/json' }, cache: 'no-store', body: body, credentials: 'include' };
    const cap = oidc ? relayCap() : '';
    if (cap) opts.headers['x-tt-relay'] = cap;
    return opts;
  }
  // Does this /offer reply send the user to sign in? Only a 401, and it says which kind:
  // 'cap' when the signal Worker refused a missing or expired relay cap (`relay cap required`: the identity
  // was never checked, so the card is the neutral "Sign in", never "Not authorized"), 'auth' for any other
  // 401. `cap` also drops the stored cap, so a stale one is not re-sent after the popup mints a fresh pair.
  // A 429 (offer rate limit) is never a sign-in. edgeFetch has already waited one out; a second 429 ends the
  // attempt in openCtrl as `no answer http 429` (main() has no retry ladder of its own).
  async function offerSignIn(resp) {
    if (resp.status !== 401) return false;
    const why = await resp.text().catch(() => '');
    if (String(why).trim() === 'relay cap required') { try { localStorage.removeItem(ttRelayKey()); } catch (e) {} return 'cap'; }
    return 'auth';
  }

  // /offer and /ice, with ONE wait-and-retry on the edge rate limit, the same rule resolveOrigin
  // follows for /__origin-hash. The routes share the 10 req / 10 s / IP counter, so a second connect seconds
  // after the first draws a CF 429. That 429 carries no CORS headers, so a browser sees a REJECTED fetch rather
  // than a status; both get the one wait (Retry-After when it is a sane number of seconds, else ~10 s, the
  // mitigation window) with "Waiting..." on the stub, then `phase` again and the same request again. A second
  // rejection is rethrown; a second 429 is returned for the caller to report. Nothing else is retried: a 401 is
  // a sign-in (or, on /ice, a cap re-mint) and a 5xx says nothing about the rate limit. A re-sent /offer is the
  // same offer and nonce: an offer the edge refused never reached a box, and one lost in transit is reaped by
  // the box.
  const EDGE_429_WAIT_MS = 10000;
  async function edgeFetch(url, opts, phase, retried) {
    let r = null, wait = 0;
    try {
      r = await fetch(url, opts);
    } catch (e) {
      if (retried) throw e;
      wait = EDGE_429_WAIT_MS;
    }
    if (r && r.status === 429 && !retried) {
      const after = Number(r.headers && r.headers.get ? r.headers.get('retry-after') : '');
      wait = (after >= 1 && after <= 30) ? after * 1000 : EDGE_429_WAIT_MS;
    }
    if (!wait) return r;
    ui.set('Waiting...');
    await new Promise((res) => setTimeout(res, wait));
    ui.set(phase);
    return edgeFetch(url, opts, phase, true);
  }

  // When this document's /offer last came back (performance.now()), or -1 before one has.
  let _ttOfferAt = -1;
  // How long the Trust button holds its reload: until TRUST_RELOAD_GAP_MS after this load's last
  // /offer, so the reload's requests do not share a 10 s edge window with this load's. Never more than the gap,
  // and 0 when no offer was timed. (A user who reads the fingerprint for 10 s waits for nothing.)
  //
  // Why spaced, not continued on this peer: the answer is verified, but the box closes a gated peer that has not
  // authenticated within 12 s of its offer (rtc.mjs peerAuthTimer) and reaps abandoned handshakes on that clock.
  // Trust is a person comparing a fingerprint, which routinely outlasts that, so continuing in place would
  // mostly fail and fall back to this reload anyway. Stretching the box's hold to cover a human is a
  // box-side change that weakens the reaping; spacing the reload fixes the burst without either.
  const TRUST_RELOAD_GAP_MS = 10500;
  function trustReloadWait(offerAt, now) {
    if (!(offerAt >= 0) || !(now >= 0)) return 0;
    return Math.max(0, Math.min(TRUST_RELOAD_GAP_MS, offerAt + TRUST_RELOAD_GAP_MS - now));
  }

  // the /ice reply may only supply ICE servers; every RTCConfiguration key is the client's own.
  // A copy of sanitizeIce() in quality-switch.mjs (this file is pinned and cannot load a module); the test
  // quality-switch.test.mjs asserts the two bodies are identical.
  function sanitizeIce(json) {
    const list = json && Array.isArray(json.iceServers) ? json.iceServers : [];
    const iceServers = [];
    for (const s of list) {
      if (iceServers.length >= 8) break;
      if (!s || typeof s !== 'object') continue;
      const urls = [].concat(s.urls == null ? [] : s.urls)
        .filter((u) => typeof u === 'string' && /^(stun|turn|turns):/i.test(u)).slice(0, 8);
      if (!urls.length) continue;
      const n = { urls };
      if (typeof s.username === 'string') n.username = s.username;
      if (typeof s.credential === 'string') n.credential = s.credential;
      iceServers.push(n);
    }
    return iceServers.length ? { iceServers } : null;
  }

  // The /ice step. Under OIDC /ice sees ONLY the identity-free relay cap (the identity token goes over the
  // box-verified ctrl channel -- docs/P2P-RELAY.md, docs/PROTOCOL.md). A missing cap, or a 401 for the one
  // we hold, is re-minted ONCE without a popup (remintRelayCap) and /ice is asked again ONCE; when that
  // cannot produce a cap /ice takes, the answer is the sign-in card (it mints a fresh pair), never a silent
  // STUN-only attempt that spins on any network that needs TURN. A transport error or a 5xx is not about
  // the cap: that still degrades to STUN (null), and the stub's status line says so -- after edgeFetch's one
  // wait-and-retry for a rejected fetch or a 429, the shape the edge rate limit takes.
  // Legacy (no id host): a 401 means not signed in.
  // The OIDC relay failures throw Error('sign-in') with `.relay` set and do NOT show the card: /ice runs
  // beside the silent sign-in, which may still land a token and a cap, so openCtrl decides (relayRetry).
  // `again` is that one retry: its re-mint skips the one-a-minute gap.
  async function iceConfig(url, oidc, again) {
    const ask = async (cap) => {
      const o = { cache: 'no-store', credentials: 'include' };   // always cross-origin: only ever the signal Worker
      if (oidc && cap) o.headers = { 'x-tt-relay': cap };
      try { return await edgeFetch(url, o, 'Signaling...'); } catch (e) { return null; }
    };
    const relaySignIn = (why) => { ui.diag({ signal: why }); const e = new Error('sign-in'); e.relay = why; throw e; };
    let r;
    if (!oidc) {
      r = await ask('');
      if (r && r.status === 401) { showSignIn(); throw new Error('sign-in'); }
      if (!r) throw new Error('ice unreachable');
    } else {
      let cap = relayCap(), reminted = false;
      if (!cap) { reminted = true; cap = await remintRelayCap(!!again); }
      if (!cap) relaySignIn('no-relay-cap');
      r = await ask(cap);
      if (r && r.status === 401) {
        try { localStorage.removeItem(ttRelayKey()); } catch (e) {}
        if (reminted) relaySignIn('relay-cap-refused');
        cap = await remintRelayCap(!!again);
        if (!cap) relaySignIn('relay-cap-refused');
        r = await ask(cap);
        if (r && r.status === 401) { try { localStorage.removeItem(ttRelayKey()); } catch (e) {} relaySignIn('relay-cap-refused'); }
      }
    }
    if (r && r.ok) {
      const cfg = sanitizeIce(await r.json().catch(() => null));
      if (cfg) { ui.diag({ signal: 'ok' }); return cfg; }
    }
    ui.diag({ signal: r ? 'http-' + r.status : 'error' });
    return null;
  }

  // SAFETY: the nonce the box signs over with its DTLS fingerprint. A CSPRNG or nothing: a
  // `Date.now() + Math.random()` fallback would be guessable, and a guessable nonce is a replayable attestation.
  function sessionNonce() {
    const c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    if (c && typeof c.getRandomValues === 'function') return [...c.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    throw new Error('no-crypto');
  }

  // `ready` settles when the box answers the ctrl auth. Nothing else bounds it, so a peer whose ICE never
  // completes (no TURN on a network that needs it) would be a spinner forever. Bound it: reject on ICE `failed`,
  // or after `ms` with no answer. Settles once; leaves nothing armed behind it.
  const CONNECT_WAIT_MS = 25000;
  function boundedReady(ready, pc, ms) {
    return new Promise((resolve, reject) => {
      let done = false;
      let t = 0;
      const onIce = () => { if (pc.iceConnectionState === 'failed') end(new Error('ice-failed')); };
      function end(err, v) {
        if (done) return;
        done = true;
        clearTimeout(t);
        try { pc.removeEventListener('iceconnectionstatechange', onIce); } catch (e) {}
        if (err) reject(err); else resolve(v);
      }
      t = setTimeout(() => end(new Error('connect-timeout')), ms);
      try { pc.addEventListener('iceconnectionstatechange', onIce); } catch (e) {}
      onIce();
      ready.then((v) => end(null, v), (e) => end(e || new Error('ctrl-auth')));
    });
  }
  // The peer never came up. Say what the stub knows, and offer Sign in only when signing in can help.
  // `signalOk`: /ice answered with this tab's relay credentials, so the sign-in and the relay cap were both
  // fine and a new sign-in would mint the same thing again. Then the network is what failed, and the card
  // says so. Without them (the STUN-only fallback) Sign in is the step that mints a fresh relay cap.
  function noRouteText(signalOk, hadRelay, why) {
    if (!signalOk) return { text: hadRelay ? 'Could not connect to your box (' + why + '). Sign in again.' : 'Could not connect: no relay (TURN). Sign in again.', signIn: true };
    if (!hadRelay) return { text: 'Could not connect to your box: this network did not let the relay (TURN) through. You are signed in; try another network, then Reload.', signIn: false };
    return { text: 'Could not connect to your box (' + why + '): this network is blocking the connection, the relay included. You are signed in; try another network, then Reload.', signIn: false };
  }
  // `nodes` are the card's extra lines under the message. A network-specific next step (a browser's
  // local-network permission, say) belongs there, after the Sign in link when there is one.
  function showNoRelay(signalOk, hadRelay, why, nodes) {
    const t = noRouteText(signalOk, hadRelay, why);
    ui.raise();
    ui.diag({ err: why });
    ui.fail(t.text, (t.signIn ? [signInLink()] : []).concat(nodes || []));
    return t.signIn;
  }

  // The relay-only second chance. Some networks let the default-policy peer reach ICE `connected` only
  // late: a browser denied the local network (Android's Nearby devices permission) still pairs every host
  // candidate, its sends to them are dropped without an error, and the relay pairs, which have the lowest
  // priority, are checked last. DTLS and the ctrl auth then finish after the box's 12 s hold on an
  // unauthenticated peer, the box closes it, and the default peer never connects on that network at all.
  // A relay-only peer has only relay pairs, so it is checked at once.
  //
  // So: when the first peer gathered a relay candidate and has not authenticated RELAY_RACE_MS after its
  // answer (or its ICE went `failed` or `disconnected` before that), build ONE relay-only peer next to it
  // and keep whichever authenticates first; the other is closed. A healthy network authenticates well
  // inside RELAY_RACE_MS, so nothing about it changes: one offer, the direct path first. Racing rather than
  // replacing keeps a first peer that is only slow: it can still win. The relay-only peer gets the box's
  // hold plus a margin, since after that the box has closed it. Anything that is not a network failure
  // (a refusal, a sign-in, Trust) passes through untouched, as it did.
  const RELAY_RACE_MS = 4000;
  const RELAY_WAIT_MS = 15000;
  const NET_FAIL = { 'ice-failed': 1, 'connect-timeout': 1 };
  const UI_STOP = { 'sign-in': 1, trust: 1, gist: 1 };
  const errMsg = (e) => String((e && e.message) || e);
  async function relayRace(a, dialRelay, wait, raceMs) {
    const settle = (p, ms) => { const w = wait(p.ready, p.pc, ms).then(() => p); w.catch(() => {}); return w; };
    const close = (p) => { if (p) { p.lost = true; try { p.pc.close(); } catch (e) {} } };
    const aWon = settle(a, CONNECT_WAIT_MS);
    // raceMs 0 is TURN-first: the last connect on this box was TURN, so the relay
    // leg starts now. dialRelay is still dialPeer, which runs verifyBox. A nonzero wait with no
    // relay candidate skips the race, unless gatherShort: the 300 ms cut ended the gather before
    // TURN allocated, which is not "this network has no relay". A full 1500 ms with no relay still skips.
    if (raceMs !== 0 && a.candTypes.indexOf('relay') < 0 && !a.gatherShort) return aWon;
    let kick = null, t = 0;
    const late = new Promise((r) => { kick = r; t = setTimeout(r, raceMs); });
    const onIce = () => { const s = a.pc.iceConnectionState; if (s === 'failed' || s === 'disconnected') kick(); };
    try { a.pc.addEventListener('iceconnectionstatechange', onIce); } catch (e) {}
    let first = null;
    try {
      first = await Promise.race([aWon, late.then(() => null)]);
    } catch (e) {
      if (!NET_FAIL[errMsg(e)]) throw e;
    } finally {
      clearTimeout(t);
      try { a.pc.removeEventListener('iceconnectionstatechange', onIce); } catch (e) {}
    }
    if (first) return first;
    let b;
    try {
      b = await dialRelay();
    } catch (e) {
      if (UI_STOP[errMsg(e)]) { close(a); throw e; }
      return aWon;   // no second peer: the first is all there is, and its own bound still ends it
    }
    const bWon = settle(b, RELAY_WAIT_MS);
    try {
      const w = await Promise.any([aWon, bWon]);
      close(w === a ? b : a);
      return w;
    } catch (agg) {
      close(a); close(b);
      const errs = (agg && agg.errors) || [];
      throw errs.find((e) => !NET_FAIL[errMsg(e)]) || errs[1] || errs[0] || agg;
    }
  }

  // One peer: data channels, offer, the box's answer verified and applied. Returns the peer with its ctrl
  // `ready` still pending. `relay` builds it relay-only (relayRace's second peer). `quiet` keeps a peer off
  // the status line's ICE field: the second peer starts quiet, and the first goes quiet once it starts.
  // `lost` is set on the peer the race closed.
  async function dialPeer(cfg, cx, relay) {
    const pc = new RTCPeerConnection(relay ? { iceServers: cfg.iceServers, iceTransportPolicy: 'relay' } : { iceServers: cfg.iceServers });
    const peer = { pc, relay: !!relay, quiet: !!relay, lost: false, authOk: !cx.oidc, authAt: null, candTypes: [] };
    if (relay) cx.relayPc = pc;   // a relay dial that throws is closed by openCtrl, its TURN allocation with it
    try {
      pc.oniceconnectionstatechange = () => { try { if (!peer.quiet) ui.diag({ ice: pc.iceConnectionState }); } catch (e) {} };
      if (!relay) pc.onicegatheringstatechange = () => { try { ui.diag({ gather: pc.iceGatheringState }); } catch (e) {} };
    } catch (e) {}
    const term = pc.createDataChannel(cx.termLabel); term.binaryType = 'arraybuffer';
    const pending = [];
    term.onmessage = (e) => { pending.push(e.data); };
    const ctrl = pc.createDataChannel('ctrl'); ctrl.binaryType = 'arraybuffer';
    const pend = new Map();
    let seq = { n: 0 };
    let ctrlReady, ctrlRefused;
    const ready = new Promise((r, j) => { ctrlReady = r; ctrlRefused = j; });
    ready.catch(() => {});   // mark handled: the refusal can land before anything awaits it
    ctrl.onopen = () => {
      if (cx.oidc) { try { peer.authAt = performance.now(); } catch (e) {} try { ctrl.send(JSON.stringify({ type: 'auth', token: cx.token })); } catch (e) {} }   // ctrl-auth -> settle ms
      else ctrlReady();
    };
    ctrl.onmessage = (e) => {
      if (peer.lost) return;   // the race's other peer won: nothing from this one reaches the tab
      let m; try { m = JSON.parse(typeof e.data === 'string' ? e.data : new TextDecoder().decode(e.data)); } catch (er) { return; }
      if (m && m.type === 'auth') {
        if (m.ok) { peer.authOk = true; clearAtFresh(); autoRearm(Date.now()); try { localStorage.removeItem(ttRefusedKey()); localStorage.removeItem(ttReissueKey()); } catch (er) {} ctrlReady(); }
        // The box REFUSED a token that is still inside its lifetime. signInRejected() raises
        // the sign-in UI, but nothing else settles `ready` -- so the wait on it would never return and
        // openCtrl would hang, holding the attempt open with no route out. Reject it so the
        // 'sign-in' sentinel reaches main()'s catch and the attempt ends cleanly.
        else { signInRejected(m); ctrlRefused(new Error('sign-in')); }
        return;
      }
      // Another live window holds this cid, so the box refused our terminal. Take a fresh cid;
      // the bundle's reconnect labels its terminal with it.
      if (m && m.type === 'cid-conflict') { try { if (cx.tc) cx.tc.conflict(String(m.cid || '')); } catch (er) {} return; }
      if (!m || !m.id) return;
      const p = pend.get(m.id); if (!p) return;
      if (m.chunked) { p.status = m.status || 502; return; }   // no headers: settle returns {status, body}
      if (m.c != null) { try { p.chunks.push(_unb64(m.c)); } catch (er) {} return; }
      if (m.fin) { p.settle({ status: p.status, chunks: p.chunks }); return; }
      p.settle({ status: m.status, body: m.body });
    };
    const cands = [];
    const candTypes = peer.candTypes;
    // Gather starts at 1500 ms. Once a host or srflx candidate is in, the wait
    // drops to 300 ms (once). complete still ends it immediately. Relay-only stays at 1500.
    let gatherCut = null;
    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      cands.push({ candidate: e.candidate.candidate, mid: e.candidate.sdpMid });
      try {
        const m = /\btyp\s+(\w+)/i.exec(String(e.candidate.candidate || ''));
        if (m && candTypes.indexOf(m[1]) < 0) {
          candTypes.push(m[1]);
          if (!relay) ui.diag({ cands: candTypes.slice() });
        }
      } catch (er) {}
      if (gatherCut) gatherCut();
    };
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((res) => {
      if (pc.iceGatheringState === 'complete') return res();
      let ms = 1500;
      let t = setTimeout(res, ms);
      gatherCut = () => {
        if (ms === 300) return;
        if (candTypes.indexOf('host') < 0 && candTypes.indexOf('srflx') < 0) return;
        ms = 300;
        clearTimeout(t);
        // No relay yet: remember the short cut so relayRace still dials the relay leg.
        t = setTimeout(() => { if (candTypes.indexOf('relay') < 0) peer.gatherShort = true; res(); }, 300);
      };
      gatherCut();
      pc.addEventListener('icegatheringstatechange', () => {
        if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); }
      });
    });
    const nonce = sessionNonce();
    const offerT = sig('offer');
    const offerOpts = offerInit(JSON.stringify({ sdp: pc.localDescription.sdp, candidates: cands, nonce: nonce }), cx.oidc);
    ui.set(relay ? 'Connecting via relay...' : 'Negotiating...');
    if (!relay) ui.diag({ gather: pc.iceGatheringState || 'complete', cands: candTypes.slice() });
    const offerResp = await edgeFetch(offerT.url, offerOpts, relay ? 'Connecting via relay...' : 'Negotiating...');
    try { _ttOfferAt = performance.now(); } catch (e) {}
    const refusedBy = await offerSignIn(offerResp);
    if (refusedBy === 'cap') { showSignIn(); throw new Error('sign-in'); }
    if (refusedBy) { signInRejected(); throw new Error('sign-in'); }
    const ans = await offerResp.json().catch(() => null);
    // The box names a pin refusal with a fixed code. Display only: infra relays it and could forge it, and all
    // it can do is change which failure text is shown.
    if (ans && !ans.sdp && ans.error === 'pin-refused') throw new Error('pin-refused');
    if (!ans || !ans.sdp) throw new Error('no answer http ' + offerResp.status);
    const owner = String(window.__TT_OWNER || '').trim();
    const v = ans.identity
      ? await verifyBox(ans.identity, ans.sdp, owner, nonce)
      : { ok: false, reason: 'no-attestation' };
    if (v && v.reason === 'needs-trust') { showTrust(v); throw new Error('trust'); }
    if (v && v.reason === 'key-changed') { showTrust(Object.assign({ reason: 'key-changed' }, v)); throw new Error('trust'); }
    if (v && v.reason === 'ttk-refused') { showTtkRefused(v); throw new Error('trust'); }
    if (v && String(v.reason || '').indexOf('gist-unreachable') === 0) { showGistDown(v); throw new Error('gist'); }
    if (!v.ok) throw new Error('identity: ' + v.reason);
    // This connect trusted the box ON a share link's word. Hand the app a one-time, non-blocking notice
    // (toolbar.js reads and removes it): "this is <login>'s box". Only for a box pinned by this very connect.
    if (_ttShareAnchor && v.pinned && _ttShareAnchor === owner) {
      try { sessionStorage.setItem('tt_share_notice:' + (ttHandle() || '?'), _ttShareAnchor); } catch (e) {}
      _ttShareAnchor = '';
    }
    // Pinned on the kernel's anchor instead of a click. The same notice names the owner, so a
    // forged anchor still puts the name on screen.
    if (v.carried && v.pinned) {
      try { sessionStorage.setItem('tt_share_notice:' + (ttHandle() || '?'), String(v.owner || '').toLowerCase()); } catch (e) {}
    }
    // The pairing link matched the key this verification derived, and that is what got pinned.
    if (v.ttkPinned) {
      try { sessionStorage.setItem('tt_pin_notice:' + (ttHandle() || '?'), '1'); } catch (e) {}
    }
    // Only a key GitHub confirmed in THIS verification is reported, and only for the handle this frame is.
    if (v.gistChecked === true && v.keyId && v.owner) ttTellKernelTrusted(v.keyId, v.owner);
    await pc.setRemoteDescription({ type: 'answer', sdp: ans.sdp });
    for (const c of ans.candidates || []) { try { await pc.addIceCandidate({ candidate: c.candidate, sdpMid: c.mid }); } catch (e) {} }
    return Object.assign(peer, { term, ctrl, pending, pend, seq, ready });
  }

  // The card's history is [[ms, 'direct'|'turn'], …] under tt_connhist:<handle>.
  // The last sample is this box's last winning path. 'turn' starts the relay leg at once.
  // It does not force relay-only, and dialPeer still runs verifyBox on both legs.
  function lastConnTurn() {
    try {
      const raw = localStorage.getItem('tt_connhist:' + (ttHandle() || '?'));
      const hist = JSON.parse(raw);
      if (!Array.isArray(hist) || !hist.length) return false;
      const last = hist[hist.length - 1];
      return Array.isArray(last) && last[1] === 'turn';
    } catch (e) { return false; }
  }

  // A token is held, and only the relay cap failed: /ice ran beside the silent sign-in, which may have
  // stored a new cap after /ice gave up, or the id host's /relay-token failed once. Ask /ice ONCE more (its
  // re-mint skips the gap); only when that fails too is the sign-in card the answer. Never more than once.
  async function relayRetry(cfg, retry) {
    if (!(cfg instanceof Error) || !cfg.relay) return cfg;
    const again = await retry();
    if (again instanceof Error && again.relay) showSignIn();
    return again;
  }

  async function openCtrl() {
    const oidc = !!idHost();
    // /ice uses the relay cap, not the identity token, so it overlaps the token read and a
    // silent sign-in. The catch keeps a rejection from becoming unhandled when sign-in throws
    // first. A missing token still fails closed before the config is used.
    const iceP = iceConfig(sig('ice').url, oidc).catch((e) => e);
    let token = accessToken();
    if (oidc && !token && await silentSignIn()) token = accessToken();
    if (oidc && !token) { autoSignInAsk(); showSignIn(); const iceErr = await iceP; if (iceErr instanceof Error) throw iceErr; throw new Error('sign-in'); }
    ui.set('Signaling...');
    ui.diag({ signal: 'fetching', ice: '', gather: '', cands: [], err: '', retry: '' });
    let cfg = await relayRetry(await iceP, () => iceConfig(sig('ice').url, oidc, true).catch((e) => e));
    if (cfg instanceof Error) throw cfg;
    const signalOk = !!cfg;
    if (!cfg) {
      // The test tier (ttGhTest, test-tier.mjs) has no egress: its STUN is the stack's own coturn.
      cfg = { iceServers: [{ urls: ttGhTest() ? ['stun:turn.termtether.test:3478'] : ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] };
      ui.diag({ signal: 'stun-fallback' });
    }
    // One handshake: term + ctrl. Toolbar/ttyd attach to these instead of opening a second offer
    // (a second offer from the loading card would feel like connecting twice).
    // The cid is this WINDOW's (tab-cid core, above), not merely this tab's sessionStorage,
    // which Duplicate tab copies. The box-served bundle reuses the same window.__ttTabCid.
    let tc = null;
    try { tc = ttTabCidInstall(); } catch (e) {}
    const cid = tc ? tc.cid() : '';
    let termLabel = 'term';
    if (cid && /^[A-Za-z0-9._-]{1,64}$/.test(cid)) termLabel += '&cid=' + cid + tc.instArgs();
    try {
      const p = new URLSearchParams(location.search);
      const sess = p.get('ws') || p.getAll('arg').find((x) => String(x).indexOf('cid:') !== 0) || (sessionStorage.getItem('termtetherTabWs') || '');
      if (sess && /^[A-Za-z0-9._-]{1,60}$/.test(sess)) termLabel += '&ws=' + sess;
    } catch (e) {}
    const cx = { oidc, token, tc, termLabel };
    const first = await dialPeer(cfg, cx, false);
    let won;
    try {
      won = await relayRace(first, async () => {
        first.quiet = true;
        ui.diag({ retry: 'relay', ice: '' });
        try {
          const b = await dialPeer(cfg, cx, true);
          b.quiet = false;
          return b;
        } catch (e) {
          try { if (cx.relayPc) cx.relayPc.close(); } catch (er) {}   // nothing else holds it: close it here
          throw e;
        }
      }, boundedReady, lastConnTurn() ? 0 : RELAY_RACE_MS);
    } catch (e) {
      const m = errMsg(e);
      if (!NET_FAIL[m]) throw e;
      try { first.pc.close(); } catch (er) {}
      const signIn = showNoRelay(signalOk, first.candTypes.indexOf('relay') >= 0, m);
      throw new Error(signIn ? 'no-relay' : 'no-route', { cause: e });
    }
    const { pc, term, ctrl, pending, pend, seq } = won;
    if (!won.authOk) throw new Error('ctrl-auth');
    try { if (won.authAt != null) window.__ttCtrlAuthAt = won.authAt; } catch (e) {}
    // The relay-only peer won: the default policy does not connect on this network. The box-served client
    // builds every later peer of this page relay-only too, so a rebuild does not walk back into the
    // failing path. A reload starts over with the default policy, the direct path first.
    if (won.relay) { try { window.__ttIceRetry = 1; } catch (e) {} }
    if (term.readyState !== 'open') {
      await new Promise((r) => {
        const t = setTimeout(r, 5000);
        term.addEventListener('open', () => { clearTimeout(t); r(); });
      });
    }
    window.__ttBootRtc = { pc, term, ctrl, pending };
    return { pc, ctrl, pend, seq };
  }

  function rewriteAppHtml(html, toolbarUrl) {
    return html
      .replace(/\/__termtether\/fonts\//g, '/assets/fonts/')
      .replace(/\/__termtether\/(icon-192\.png|icon-512\.png|apple-touch-icon\.png|notif-badge\.png|manifest\.webmanifest)/g, '/assets/$1')
      .replace(/src="\/__termtether\/toolbar\.js[^"]*"/g, 'src="' + toolbarUrl + '"');
  }
  // Parent CSP allows 'self' + blob: + one bootstrap hash. ttyd's inline script is none of those, so a
  // nested frame inherits the parent policy and paints a blank terminal. Turn inline <script> into blob:
  // URLs before we install the nodes in THIS document.
  function blobifyInlineScripts(html) {
    return html.replace(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi, (full, attrs, body) => {
      attrs = attrs || '';
      if (/\ssrc\s*=/i.test(attrs)) return full;
      if (!String(body || '').trim()) return full;
      const url = URL.createObjectURL(new Blob([body], { type: 'text/javascript' }));
      return '<script' + attrs + ' src="' + url + '"></' + 'script>';
    });
  }

  async function loadApp(sess) {
    ui.set('Loading app from your box...');
    const get = (p) => ctrlFetch(sess.ctrl, sess.pend, sess.seq, p);
    let attested = '';
    try {
      const att = await get('/__termtether/bundle-hash');
      if (att.status === 200) {
        attested = String(JSON.parse(new TextDecoder().decode(att.body)).hash || '').toLowerCase();
      }
    } catch (e) {}
    let tb, page;
    let fromCache = false;
    const look = await bundleLookup(attested);
    // A hit's card part is not kept: paintCachedCard has already run it.
    if (look.parts) { tb = look.parts.toolbar; page = look.parts.ttyd; fromCache = true; }
    if (fromCache) bundleOkNote(attested, attested);
    try { window.__ttBundle = { hit: fromCache, why: look.why }; } catch (e) {}   // read by the tunnel's churn report
    if (!fromCache) {
      const tbR = await get('/__termtether/toolbar.js');
      if (tbR.status !== 200 || !tbR.body.length) throw new Error('toolbar http ' + tbR.status);
      const pageR = await get('/__termtether/ttyd-client');
      if (pageR.status !== 200 || !pageR.body.length) throw new Error('ttyd-client http ' + pageR.status);
      const cardR = await get('/__termtether/conn-card.js');
      tb = tbR.body; page = pageR.body;
      const card = (cardR.status === 200 && cardR.body.length) ? cardR.body : new Uint8Array();
      const got = await bundleId({ toolbar: tb, ttyd: page, card: card });
      if (got && (!attested || got === attested)) await bundleWrite(got, { toolbar: tb, ttyd: page, card: card });
      bundleOkNote(got, attested);
    }
    renderApp(tb, page);
  }
  // Run the toolbar and the ttyd client: loadApp's, and the offline cold open's (openOffline).
  function renderApp(tb, page) {
    // Cached card may already be in document.body from paintCachedCard — pull it out before ttyd
    // render(App, document.body) or we black-screen.
    try { if (window.__termtetherConn && window.__termtetherConn.unmount) window.__termtetherConn.unmount(); } catch (e) {}
    // Toolbar must patch WebSocket BEFORE ttyd constructs /ws, but must NOT boot the bar until
    // ttyd has rendered into document.body (same order as the fat page: head script, ttyd, DOMContentLoaded).
    window.__TT_DELAY_BOOT = true;
    const tbUrl = URL.createObjectURL(new Blob([tb], { type: 'text/javascript' }));
    let html = rewriteAppHtml(new TextDecoder().decode(page), tbUrl);
    html = blobifyInlineScripts(html);
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    // Drop the toolbar's own tag — we run it as tbScript below. Matched by BLOB url because
    // rewriteAppHtml already replaced the src (a filter on the original 'toolbar.js' src would match
    // nothing and run the toolbar twice).
    const scripts = [...parsed.querySelectorAll('script')].filter((n) => n.getAttribute('src') !== tbUrl);
    scripts.forEach((s) => s.remove());
    for (const n of [...parsed.head.children]) {
      if (n.tagName === 'SCRIPT') continue;
      document.head.appendChild(document.adoptNode(n));
    }
    try { document.documentElement.style.height = '100%'; document.body.style.height = '100%'; document.body.style.margin = '0'; document.body.style.overflow = 'hidden'; } catch (e) {}
    const host = document.body || document.documentElement;
    while (host.firstChild) host.removeChild(host.firstChild);
    while (parsed.body && parsed.body.firstChild) host.appendChild(document.adoptNode(parsed.body.firstChild));
    const finish = () => {
      window.__TT_DELAY_BOOT = false;
      try { if (typeof window.__ttBoot === 'function') window.__ttBoot(); } catch (e) {}
      try { window.term && window.term.fit && window.term.fit(); } catch (e) {}
    };
    const run = (i) => {
      if (i >= scripts.length) { finish(); return; }
      const old = scripts[i];
      const s = document.createElement('script');
      if (old.src) { s.src = old.src; s.onload = () => run(i + 1); s.onerror = () => run(i + 1); }
      else { s.textContent = old.textContent || ''; }
      document.head.appendChild(s);
      if (!old.src) run(i + 1);
    };
    const tbScript = document.createElement('script');
    tbScript.src = tbUrl;
    tbScript.onload = () => run(0);
    tbScript.onerror = () => { ui.raise(); ui.fail('Toolbar failed to load'); };
    document.head.appendChild(tbScript);
  }

  // Resolve handle -> per-box origin label. Unauthenticated by design: the kernel has
  // to ask before anything is signed in, because the identity token lives in the FRAME's storage and
  // you cannot mint one without first knowing which origin to mint it for. The label is not a secret
  // and not a capability — knowing it only tells you which origin to talk to; the box still runs its
  // own authz.
  //
  // Every failure here is fail-closed and typed. There is deliberately NO fallback to the shared
  // origin: falling back would silently restore the shared origin this design exists to avoid.
  //
  // The route shares the edge rate limit (10 req / 10 s / IP) with /offer and /ice, so
  // opening a few boxes at once can draw a CF 429. Wait it out ONCE (Retry-After when it is a sane number of
  // seconds, else ~10 s, the mitigation window) and ask again; a second 429 is the typed failure.
  // The edge's 429 carries no CORS headers (measured on dev), so in a browser it is a REJECTED
  // fetch, not a status: a rejection gets the same one ~10 s wait-and-retry, and a second one is rethrown.
  const RESOLVE_429_WAIT_MS = 10000;
  async function resolveOrigin(handle, retried) {
    const base = ttBase();
    if (!base) throw new Error('no-base');
    let r;
    try {
      r = await fetch('https://auth.' + base + '/__origin-hash?h=' + encodeURIComponent(handle), { cache: 'no-store' });
    } catch (e) {
      if (retried) { e.noAnswer = true; throw e; }   // main(): the one failure that is not somebody's answer
      await new Promise((res) => setTimeout(res, RESOLVE_429_WAIT_MS));
      return resolveOrigin(handle, true);
    }
    if (r.status === 429 && !retried) {
      const after = Number(r.headers && r.headers.get ? r.headers.get('retry-after') : '');
      await new Promise((res) => setTimeout(res, (after >= 1 && after <= 30) ? after * 1000 : RESOLVE_429_WAIT_MS));
      return resolveOrigin(handle, true);
    }
    if (r.status === 404) throw new Error('unknown-handle');
    if (!r.ok) throw new Error('resolve-' + r.status);
    const j = await r.json();
    const hash = String((j && j.originHash) || '').toLowerCase();
    // `originHash: null` is a tier whose registry migration has not been applied. It is an operator
    // error, not a user error, and it must not degrade into the shared origin.
    if (!_TT_ORIGIN_HASH.test(hash)) throw new Error('no-origin');
    // The tier's automatic sign-in switch (exactly `true`; anything else is off). Display-level trust only:
    // infra already serves this page, and all it can do is send the tab to the tier's own id host.
    _ttAutoSigninTier = j.autoSignin === true;
    return hash;
  }


  // The kernel's side of the frame bridge. A box frame may send the kernel only these
  // messages, and the kernel NEVER answers any of them (a return channel into the kernel is a read channel
  // for a hostile box):
  //   {type:'tt-state', state}  any mounted frame, about ITSELF: live | connecting | needs-signin | needs-trust | down
  //   {type:'tt-alerts', needsYou, working[, total]}
  //                             any mounted frame, about ITSELF (decision 3). Counts only.
  //                             Keyed by the frame the kernel mounted, never by a handle in the message.
  //                             Painted on the kernel's strip, outside every iframe. Never posted onward.
  //   {type:'tt-trusted', keyId, owner} any mounted frame, about ITSELF: the key GitHub just confirmed
  //                             filed under the handle the kernel mounted that frame for
  //   {type:'tt-forget'}         ANY mounted frame: clear that handle's kernel anchor and tear its frame
  //                             down. The box in front is mounted again with no
  //                             anchor, so the new document runs the pin and key checks. A box in the back
  //                             stays down until the user opens it.
  //   {type:'tt-switch', handle} the FRONT frame only: raise (or lazily mount) another box
  //   {type:'tt-premount', handle} the FRONT frame only: mount another box and do not raise it.
  //                             No peer starts until that frame is raised (main waits on ttUntilFront).
  //                             Only a box that already has a tab in the strip is mounted.
  //   {type:'tt-boxes', ...}, {type:'tt-shared', ...} the FRONT frame only: a NUDGE, nothing in it is read.
  //                             The "All boxes" menu's list is the kernel's own fetch from the
  //                             id host (kernelListRefresh), never a frame's rows: a box relays its OWNER's
  //                             list, and a shared box runs code its owner controls. The frame still posts
  //                             these after each fetch of its own and on each raise, so the kernel asks
  //                             again (throttled) once a sign-in has given the id host a session.
  //   {type:'tt-title', name}    any mounted frame, about ITSELF: the name of the window or chat it shows,
  //                             '' for none. Cleaned again here, kept per frame, and only the front frame's
  //                             goes in the tab title, with that frame's handle.
  //   {type:'tt-signout'}        ANY mounted frame: tear every frame down (the kernel reloads)
  //   {type:'tt-autosignin'}     the FRONT frame only: one top-level trip to the id host, once per tab,
  //                             on a tier that switched it on (kernelAutoSignIn)
  // Each message must come from a mounted frame's contentWindow AND from exactly the origin that frame
  // was minted for — box A cannot speak for box B, and a box in the back cannot pull itself (or anyone)
  // to the front. Handles are only syntax-checked here; resolution is /__origin-hash.
  // Sign-out is accepted from a frame in the back too: it only ever REDUCES access, and the
  // box that asked may have been lowered while its revoke-all request was in flight. After the reload the
  // kernel mounts only the box in the address bar, which follows the front one — nothing is raised.
  //
  // The only things the kernel sends a frame are one-way: the raise/lower signal ({type:'tt-fg'|'tt-bg',
  // at}) — a word and the kernel's clock — and, to the front frame only, the on-screen keyboard's height
  // ({type:'tt-kb', inset}), and on each load that handle's OWN anchor ({type:'tt-anchor', keyId, owner},
  // what an earlier frame for the same handle reported). Nothing that came from another box.
  function isSecBoxOrigin(origin, base) {
    if (!origin || !base) return false;
    let u;
    try { u = new URL(origin); } catch (e) { return false; }
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '443') return false;
    const host = u.hostname.toLowerCase();
    const suffix = '.' + String(base).toLowerCase();
    if (!host.endsWith(suffix) || host.length <= suffix.length) return false;
    return _TT_SEC_LABEL.test(host.slice(0, -suffix.length));
  }
  // `connecting` is a frame that is mounted but has no live link yet (a connect, a reconnect, a
  // stall). It paints grey. An older frame never sends it, and an older kernel drops it.
  const _TT_FRAME_STATES = { live: 1, connecting: 1, 'needs-signin': 1, 'needs-trust': 1, down: 1 };
  const _ttOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  // The kernel's per-handle anchor, in the KERNEL's own localStorage (sh.<base>). Public data
  // only: the box key and the GitHub login that published it. Never a token, a pin, or anything a frame
  // reads back on request. Re-validated on read, so a bad entry is no anchor.
  const ttAnchorKey = (h) => 'tt_anchor:' + h;
  function kernelAnchorRead(h) {
    try {
      const j = JSON.parse(localStorage.getItem(ttAnchorKey(h)) || 'null');
      return j ? ttAnchorShape({ type: 'tt-anchor', keyId: j.keyId, owner: j.owner }) : null;
    } catch (e) { return null; }
  }
  function kernelAnchorWrite(h, a) {
    try { localStorage.setItem(ttAnchorKey(h), JSON.stringify({ keyId: a.keyId, owner: a.owner })); } catch (e) {}
  }
  // The kernel's half of automatic sign-in (autoSignInAsk is the frame's). Sends the WHOLE TAB to
  // https://<id host>/signin-return?h=<the handle the kernel mounted that frame for>; Access/GitHub approve
  // an already-authorized browser there, and the id host 302s back to https://sh.<base>/<handle>, a target it
  // computes itself (never one from this URL). No token rides either URL.
  // SAFETY: Only on a tier whose /__origin-hash said `autoSignin: true`, only for the front frame, never in
  // the Android app (launch param or WebView), and at most once per tab until it re-arms (below): the mark
  // is in the kernel's own sessionStorage and is set BEFORE navigating, so a browser with no GitHub session
  // lands on GitHub's login once and then, back here, on the ordinary card.
  // The mark is '<ms>' once a trip began, 'live:<ms>' once a frame then reported live (a box
  // took a token), and 'off' after any frame asked to sign the tab out. Only 'live:<ms>' re-arms, and only
  // TT_AUTO_REARM_MS after that trip began, so a long-lived tab is not stuck on the card after the weekly
  // Access expiry. A frame that lies about 'live' gains at most the trip it could already ask for, once per
  // TT_AUTO_REARM_MS; the trip carries no token and grants nothing.
  const TT_AUTO_TAB_KEY = 'tt_autosignin';
  const TT_AUTO_REARM_MS = 6 * 60 * 60 * 1000;
  function kernelAutoMark(what) {
    try {
      const v = sessionStorage.getItem(TT_AUTO_TAB_KEY);
      if (what === 'off') sessionStorage.setItem(TT_AUTO_TAB_KEY, 'off');
      else if (what === 'live' && v && /^\d+$/.test(v)) sessionStorage.setItem(TT_AUTO_TAB_KEY, 'live:' + v);
    } catch (e) {}
  }
  function kernelAutoSignIn(handle) {
    if (!_ttAutoSigninTier || _ttLaunch.ttapp) return false;
    try { if (/; wv\)/.test(navigator.userAgent || '')) return false; } catch (e) { return false; }
    const host = idHost();
    const h = _ttValidHandle(handle);
    if (!h || !/^[a-z0-9.-]+$/i.test(host)) return false;
    try {
      const v = sessionStorage.getItem(TT_AUTO_TAB_KEY);
      if (v) {
        const m = /^live:(\d+)$/.exec(v);
        const at = m ? Number(m[1]) : 0, now = Date.now();
        if (!at || now < at || now - at < TT_AUTO_REARM_MS) return false;
      }
      sessionStorage.setItem(TT_AUTO_TAB_KEY, String(Date.now()));
    } catch (e) { return false; }
    location.assign('https://' + host + '/signin-return?h=' + encodeURIComponent(h));
    return true;
  }
  function armKernelBridge(mgr, openBox) {
    // Kernel-only. A sec-<label> document must never grow this handler.
    if (ttOnBoxOrigin()) return;
    // See the tt-state branch. The gap matches origin-rekey.js so a signed-out box does not add a
    // lookup on every state report (the route shares the edge's limit with /offer and /ice).
    const REKEY_GAP_MS = 30 * 1000, REKEY_MAX = 2, REKEY_WINDOW_MS = 60 * 1000;
    const rekeyAt = Object.create(null), rekeyN = Object.create(null), rekeyFlight = Object.create(null);
    function considerRekey(handle) {
      if (!handle || rekeyFlight[handle]) return;
      const now = Date.now();
      const prev = rekeyAt[handle] || 0;
      if (prev && now >= prev && now - prev < REKEY_GAP_MS) return;
      const rec = mgr.frames.get(handle);
      if (!rec || !_TT_ORIGIN_HASH.test(rec.hash)) return;
      rekeyAt[handle] = now;
      rekeyFlight[handle] = Promise.resolve().then(() => resolveOrigin(handle)).then((hash) => {
        if (!_TT_ORIGIN_HASH.test(hash) || hash === rec.hash) return;
        const cur = mgr.frames.get(handle);
        if (!cur || cur !== rec || cur.hash !== rec.hash) return;
        if (cur.state !== 'needs-signin' && cur.state !== 'down') return;
        const book = rekeyN[handle];
        // Inclusive minute. Lookups are 30s apart, so the third lands on the 60s mark; a strict
        // less-than would let that remount through and the cap of two would never trip.
        const live = !!book && book.n > 0 && book.at <= now && now - book.at <= REKEY_WINDOW_MS;
        if (live && book.n >= REKEY_MAX) return;
        rekeyN[handle] = live ? { n: book.n + 1, at: book.at } : { n: 1, at: now };
        const wasFront = mgr.front() === handle;
        const used = rec.used;
        mgr.drop(handle);
        const next = mgr.mount(handle, hash, '');
        if (next) next.used = used;
        if (wasFront) mgr.raise(handle, Date.now());
      }, () => {}).then(() => { rekeyFlight[handle] = null; }, () => { rekeyFlight[handle] = null; });
    }
    // Same bound the frame (multibox-frame.js) and the box (alert-feed.mjs) already use.
    const alertMax = 99999;
    const alertCount = (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= alertMax;
    // Exact {type, needsYou, working} or {type, needsYou, working, total}. Any other key, including a
    // handle, drops the whole message. The numbers are taken as-is; nothing else on the object is read.
    const readAlerts = (d) => {
      if (!d || typeof d !== 'object' || Array.isArray(d) || d.type !== 'tt-alerts') return null;
      const hasTotal = _ttOwn(d, 'total');
      const keys = Object.keys(d);
      if (keys.length !== (hasTotal ? 4 : 3) || !_ttOwn(d, 'type') || !_ttOwn(d, 'needsYou') || !_ttOwn(d, 'working')) return null;
      if (!alertCount(d.needsYou) || !alertCount(d.working)) return null;
      if (hasTotal && !alertCount(d.total)) return null;
      const out = { needsYou: d.needsYou, working: d.working };
      if (hasTotal) out.total = d.total;
      return out;
    };
    // The id host's list (kernelListRefresh). `boxes`: 0..64 entries of exactly {h, on}: h a valid handle
    // as sent, on a boolean, no repeats. Anything else drops the whole answer.
    const readBoxes = (arr) => {
      if (!Array.isArray(arr) || arr.length > 64) return null;
      const out = [], seen = Object.create(null);
      for (const b of arr) {
        if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
        const k = Object.keys(b);
        if (k.length !== 2 || !_ttOwn(b, 'h') || !_ttOwn(b, 'on') || typeof b.on !== 'boolean' || typeof b.h !== 'string') return null;
        const h = _ttValidHandle(b.h);
        if (!h || h !== b.h || seen[h]) return null;
        seen[h] = 1;
        out.push({ h: h, on: b.on });
      }
      return out;
    };
    // `shared`: 0..64 entries of exactly {h, by} or {h, by, role}: h a valid handle as sent, by a GitHub login,
    // role 'read-only' or 'co-owner' (the box's share role, a label only; a standard share has none), no repeats.
    const readShared = (arr) => {
      if (!Array.isArray(arr) || arr.length > 64) return null;
      const out = [], seen = Object.create(null);
      for (const b of arr) {
        if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
        const k = Object.keys(b);
        const role = _ttOwn(b, 'role') ? b.role : '';
        if (k.length !== (role === '' ? 2 : 3) || !_ttOwn(b, 'h') || !_ttOwn(b, 'by') || typeof b.h !== 'string' || typeof b.by !== 'string') return null;
        if (role !== '' && role !== 'read-only' && role !== 'co-owner') return null;
        if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(b.by)) return null;   // GitHub's login rules
        const h = _ttValidHandle(b.h);
        if (!h || h !== b.h || seen[h]) return null;
        seen[h] = 1;
        out.push(role ? { h: h, by: b.by, role: role } : { h: h, by: b.by });
      }
      return out;
    };
    // The menu's list, fetched by the kernel ITSELF from https://<id host>/kernel-boxes with the
    // id host's Access session (credentials), never taken from a frame. The id host answers exactly
    // https://sh.<base> (CORS) with {boxes:[{h, on}], shared:[{h, by}]}: this account's own boxes with
    // infra's liveness and the boxes shared with it, from the control Worker, so no box (own or shared) is in
    // the path. Display only, as before: a pick still resolves through /__origin-hash and the box's sign-in.
    // No session yet: Access redirects, `redirect: 'error'` refuses it, and the menu keeps what it had.
    // Asked when the bridge arms, and again (throttled) on a nudge: a frame's tt-boxes / tt-shared, or a
    // frame reporting `live` (it just signed in, so the id host has a session now), or the menu opening. One in
    // flight; after a good answer at most once a minute, after a failure at most once every 10 s.
    // With no good list yet, a nudge is never dropped. One that lands while a request is out, or inside the
    // 10 s after a failure, asks once more when that ends, so a box that signs in or connects a few seconds
    // after a failed first ask (no session yet, a slow start) still fills the menu.
    const LIST_GAP_MS = 60 * 1000, LIST_RETRY_MS = 10 * 1000, LIST_MS = 8000;
    let listAt = 0, listOk = false, listFlight = false, listAgain = false, listLater = null;
    function kernelListRefresh() {
      try { listFetch(); } catch (e) { listFlight = false; }
    }
    function listFetch() {
      const host = idHost();
      if (typeof fetch !== 'function' || !/^[a-z0-9.-]+$/i.test(host)) return;
      if (listFlight) { listAgain = true; return; }
      const now = Date.now();
      const gap = listOk ? LIST_GAP_MS : LIST_RETRY_MS;
      if (listAt && now >= listAt && now - listAt < gap) {
        if (!listOk && !listLater) listLater = setTimeout(() => { listLater = null; kernelListRefresh(); }, listAt + gap - now);
        return;
      }
      listAt = now;
      listFlight = true;
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const t = setTimeout(() => { try { ctl && ctl.abort(); } catch (e) {} }, LIST_MS);
      Promise.resolve()
        .then(() => fetch('https://' + host + '/kernel-boxes', { credentials: 'include', redirect: 'error', cache: 'no-store', signal: ctl ? ctl.signal : undefined }))
        .then((r) => (r && r.status === 200 ? r.json() : null))
        .then((j) => {
          listOk = false;
          if (!j || typeof j !== 'object' || Array.isArray(j)) return;
          const k = Object.keys(j);
          if (k.length !== 2 || !_ttOwn(j, 'boxes') || !_ttOwn(j, 'shared')) return;
          const own = readBoxes(j.boxes), shared = readShared(j.shared);
          if (!own || !shared) return;
          listOk = true;
          mgr.setBoxes(own);
          mgr.setShared(shared);
        })
        .catch(() => { listOk = false; })
        .then(() => {
          clearTimeout(t);
          listFlight = false;
          if (listAgain) { listAgain = false; if (!listOk) kernelListRefresh(); }
        });
    }
    kernelListRefresh();
    mgr.onMenu = kernelListRefresh;
    window.addEventListener('message', function onFrameMsg(e) {
      try {
        if (!isSecBoxOrigin(e.origin, ttBase())) return;
        const hit = mgr.byWindow(e.source);
        if (!hit || e.origin !== hit.rec.origin) return;
        const d = e.data;
        if (!d || typeof d !== 'object') return;
        const keys = Object.keys(d);
        if (d.type === 'tt-state') {
          if (keys.length !== 2 || !_ttOwn(d, 'state') || !_ttOwn(_TT_FRAME_STATES, d.state)) return;
          mgr.setState(hit.handle, d.state);
          if (d.state === 'live') kernelListRefresh();
          if (d.state === 'live') { try { kernelAutoMark('live'); } catch (e) {} }
//#if TT_BOOT_NEXT
//+          if (d.state === 'live' && hit.handle === mgr.front()) rememberLocatorHandle(hit.handle);
//#endif
          // An app older than origin-rekey.js only reports needs-signin or down after a revoke rotates
          // the label. Look the handle up again, throttled, and remount ONLY when that lookup names a
          // different label from the one this frame was minted at. The new origin is resolveOrigin's
          // return, never anything in the message. The same label, a lookup failure, or a state that
          // moved on (live, needs-trust) leaves the frame where it is. Two remounts per handle per
          // minute, then stop, so a flapping answer cannot spin.
          if (d.state === 'needs-signin' || d.state === 'down') considerRekey(hit.handle);
          return;
        }
        // Decision 3. The handle is hit.handle — the frame this contentWindow belongs to. A handle
        // inside the message cannot redirect the counts, and this branch never postMessages.
        if (d.type === 'tt-alerts') {
          const a = readAlerts(d);
          if (a) mgr.setAlerts(hit.handle, a);
          return;
        }
        // Any mounted frame, about ITSELF. A frame in the back keeps its name for its next raise.
        if (d.type === 'tt-title') {
          if (keys.length !== 2 || !_ttOwn(d, 'name') || typeof d.name !== 'string' || d.name.length > 1024) return;
          mgr.setTitle(hit.handle, d.name);
          return;
        }
        // Any mounted frame, about ITSELF: filed under the handle the kernel mounted it for.
        // A frame cannot name another handle, and nothing is sent back.
        if (d.type === 'tt-trusted') {
          const a = ttAnchorShape(d);
          if (a) kernelAnchorWrite(hit.handle, a);
          return;
        }
        if (d.type === 'tt-signout') {
          if (keys.length !== 1) return;
          // A sign-out (or a re-key, which uses the same message) never re-arms the trip in this tab.
          try { kernelAutoMark('off'); } catch (e) {}
//#if TT_BOOT_NEXT
//+          // Only the frame in front signs the tab out. A frame in the back loses just its own
//+          // frame; its tab stays, and opening it again resolves and mounts it fresh.
//+          if (hit.handle !== mgr.front()) { mgr.drop(hit.handle); return; }
//#endif
          mgr.teardown();
          location.reload();
          return;
        }
        // Forget this box. The frame names no handle: the kernel clears the
        // anchor it filed for the frame that asked, and tears that frame down. A live document would
        // still be the old session, so raising it again would skip the pin and key-changed checks a
        // fresh connect runs. The box in front is mounted again, with no anchor, so the page the user
        // is looking at runs those checks. A box in the back stays down until they open it. Accepted
        // from a frame in the back — it only removes trust. Without the anchor clear, the next fresh
        // origin would re-pin from tt_anchor:<handle>.
        if (d.type === 'tt-forget') {
          if (keys.length !== 1) return;
          const handle = hit.handle;
          const hash = hit.rec.hash;
          const wasFront = handle === mgr.front();
          try { localStorage.removeItem(ttAnchorKey(handle)); } catch (e) {}
          mgr.drop(handle);
          if (wasFront && hash) {
            mgr.mount(handle, hash, '');
            mgr.raise(handle, Date.now());
          }
          return;
        }
        // Everything below changes what the user sees, so only the frame in front may ask for it.
        if (hit.handle !== mgr.front()) return;
        if (d.type === 'tt-autosignin') {
          if (keys.length !== 1) return;
          kernelAutoSignIn(hit.handle);
          return;
        }
        // A nudge only. The rows in it are never read (kernelListRefresh says why).
        if (d.type === 'tt-boxes' || d.type === 'tt-shared') {
          kernelListRefresh();
          return;
        }
        if (d.type !== 'tt-switch' && d.type !== 'tt-premount') return;
        if (keys.length !== 2 || !_ttOwn(d, 'handle')) return;
        const h = _ttValidHandle(d.handle);
        if (!h) return;
        // Premount does not raise. A back frame already returned above, so it cannot pull
        // itself forward. No peer: the new document stays in the back until a real switch.
        if (d.type === 'tt-premount') {
          if (h !== mgr.front() && typeof mgr.onWarm === 'function') mgr.onWarm(h);
          return;
        }
//#if TT_BOOT_NEXT
//+        // Mounting a box this tab has no frame for needs a click or key press. Activation in the
//+        // frame in front also activates this document. A browser without the API is not refused.
//+        const ua = navigator.userActivation;
//+        if (!mgr.has(h) && ua && !ua.isActive) return;
//#endif
        openBox(h, Date.now());
      } catch (err) {}
    });
  }

  // The frames the kernel keeps. LAZY — a box gets a frame only
  // once the user has opened it in this tab — and at most TT_MAX_FRAMES of them, least-recently-raised
  // evicted first (never the one in front). Evicting removes the frame, whose document takes its peer
  // with it.
  //
  // Frames in the back are COVERED, not display:none: the front one is stacked above the others with an
  // opaque background. One box fills the viewport. A background box offsets every frame below the strip.
  // display:none (and zero-size/off-screen) frames are exactly what engines throttle hardest, and the
  // point is a peer that stays up. A frame in the back is inert and aria-hidden, so it takes no focus,
  // no pointer and no assistive-tech reading.
  // The Android app opens sh.<base>/<handle>?ttapp=<vc>&ttlna=<0|1|na>. focus-existing
  // can deliver that URL only as a LaunchParams target, and the toolbar document is the sec- frame
  // (often /<handle>?arg=cid:…). These two names are device facts for Settings and the LAN hint.
  // They are not authority and they do not decide who may open a terminal. Every other parent query
  // key stays out of this channel; the frame src is still the caller's own tail.
  const _ttLaunch = { ttapp: '', ttlna: '' };
  let _ttLaunchMgr = null;
  function ttLaunchTake(search) {
    let p;
    try { p = new URLSearchParams(String(search || '')); } catch (e) { return; }
    const app = p.get('ttapp');
    const lna = p.get('ttlna');
    if (app && /^\d+$/.test(app)) _ttLaunch.ttapp = app;
    if (lna && /^(0|1|na)$/.test(lna)) _ttLaunch.ttlna = lna;
    try { if (_ttLaunchMgr) _ttLaunchMgr.pushLaunch(); } catch (e) {}
  }
  function armLaunchCapture() {
    if (ttOnBoxOrigin()) return;
    ttLaunchTake(location.search);
    try {
      const q = window.launchQueue;
      if (!q || typeof q.setConsumer !== 'function') return;
      q.setConsumer((lp) => {
        try {
          if (!lp || !lp.targetURL) return;
          ttLaunchTake(new URL(lp.targetURL).search);
        } catch (e) {}
      });
    } catch (e) {}
  }
  const TT_MAX_FRAMES = 6;
  // The browsing-context name the kernel gives each box frame. The frame reads it as window.name, and it
  // survives the frame reloading itself, so a box document knows at its FIRST line that it is a kernel
  // frame and must stay in the background until the kernel says otherwise. Not a secret and
  // not an authority: it only makes a frame MORE conservative.
  const TT_FRAME_NAME = 'tt-kernel-box';
  function ttFrameStyle(f, front, top) {
    // top is the kernel strip's height. 0 keeps the frame as the whole viewport (one box, no strip).
    // A positive top offsets the frame below the strip and the display safe area. The kernel page is
    // viewport-fit=cover, so a row at y=0 sits under the status bar. The strip stays outside the iframe.
    // An iframe is a replaced element: top+bottom with height:auto does NOT stretch it, it keeps its 150px
    // intrinsic height. So the offset frame gets an explicit height, the same 100% (the layout
    // viewport) the one-box frame uses, less the strip. Like that frame it is not resized by the keyboard.
    const y = top > 0 ? top : 0;
    f.style.cssText = (y
      ? 'position:fixed;top:calc(' + y + 'px + env(safe-area-inset-top, 0px));left:0;right:0;width:100%;height:calc(100% - ' + y + 'px - env(safe-area-inset-top, 0px));border:0;margin:0;padding:0;display:block;background:Canvas;'
      : 'position:fixed;inset:0;width:100%;height:100%;border:0;margin:0;padding:0;display:block;background:Canvas;')
      + 'z-index:' + (front ? 2 : 1) + ';pointer-events:' + (front ? 'auto' : 'none');
    if (front) { f.removeAttribute('inert'); f.removeAttribute('aria-hidden'); f.removeAttribute('tabindex'); }
    else { f.setAttribute('inert', ''); f.setAttribute('aria-hidden', 'true'); f.setAttribute('tabindex', '-1'); }
  }
  function kernelFrames(o) {
    const frames = new Map();   // handle -> { el, origin, used, state, alerts }
    let front = '';
    let tick = 0;
    // The strip is TABS, the boxes the user opened in this browser tab. A tab is not a frame:
    // the 6-frame cap evicts frames, and an evicted box keeps its tab (grey, hollow dot) and remounts on a
    // click. A tab keeps its place: a switch never reorders, only a drag or Alt+arrow does. Membership is
    // this tab's (sessionStorage, so a reload keeps it); the order is this browser's (localStorage), so a
    // box opened in another tab lands where it was dragged to. Both are handles only, re-validated on read,
    // and every storage touch is in try/catch: no storage means tabs in memory and a first-opened order.
    // The strip shows from the first load, even with one tab. It sits outside every iframe.
    const stripPx = 28;
    let strip = null;
    let scroller = null;
    let menu = null;
    let allBtn = null;
    let tabs = [];
    let boxes = null;   // the account's own boxes, [{h, on}], from the kernel's id-host fetch; null until one arrives
    let shared = [];    // boxes shared with this account, [{h, by}], from the same fetch; no liveness for these
    const TABS_KEY = 'tt_strip_tabs', ORDER_KEY = 'tt_strip_order', TABS_MAX = 32, ORDER_MAX = 64;
    const store = (kind) => { try { return o[kind] !== undefined ? o[kind] : (kind === 'local' ? window.localStorage : window.sessionStorage); } catch (e) { return null; } };
    function readList(kind, key, max) {
      try {
        const s = store(kind);
        const j = JSON.parse((s && s.getItem(key)) || '[]');
        const out = [];
        if (Array.isArray(j)) j.forEach((x) => { const h = typeof x === 'string' ? _ttValidHandle(x) : ''; if (h && h === x && out.indexOf(h) < 0 && out.length < max) out.push(h); });
        return out;
      } catch (e) { return []; }
    }
    function writeList(kind, key, list) { try { const s = store(kind); if (s) s.setItem(key, JSON.stringify(list)); } catch (e) {} }
    tabs = readList('session', TABS_KEY, TABS_MAX);
    const saveTabs = () => writeList('session', TABS_KEY, tabs);
    // The browser's order, rewritten so this tab's handles sit in the slots they already held, in this
    // tab's order; a handle new to the list goes at the end. Other handles keep their places.
    function saveOrder() {
      const prev = readList('local', ORDER_KEY, ORDER_MAX);
      const mine = tabs.filter((h) => prev.indexOf(h) >= 0);
      let i = 0;
      const next = prev.map((h) => (tabs.indexOf(h) >= 0 ? mine[i++] : h));
      tabs.forEach((h) => { if (next.indexOf(h) < 0) next.push(h); });
      writeList('local', ORDER_KEY, next.slice(-ORDER_MAX));
    }
    // A new tab goes after the last tab the browser's order puts before it, else at the end.
    function addTab(h) {
      if (!h || tabs.indexOf(h) >= 0) return false;
      const order = readList('local', ORDER_KEY, ORDER_MAX);
      const at = order.indexOf(h);
      let pos = tabs.length;
      if (at >= 0) {
        pos = 0;
        tabs.forEach((t, i) => { const ti = order.indexOf(t); if (ti >= 0 && ti < at) pos = i + 1; });
        if (pos === 0 && !tabs.some((t) => order.indexOf(t) > at)) pos = tabs.length;
      }
      tabs.splice(pos, 0, h);
      if (tabs.length > TABS_MAX) tabs.splice(tabs.findIndex((t) => t !== h && t !== front), 1);
      saveTabs();
      saveOrder();
      return true;
    }
    function moveTab(h, to) {
      const i = tabs.indexOf(h);
      if (i < 0) return false;
      const j = Math.max(0, Math.min(tabs.length - 1, to));
      if (i === j) return false;
      tabs.splice(i, 1);
      tabs.splice(j, 0, h);
      saveTabs();
      saveOrder();
      return true;
    }
    // The strip height paintStrip gives the frames: a row whenever there is a tab, so one box shows it too.
    // raise() styles with it as well, so a raised frame never takes the full-viewport geometry in between.
    const stripTop = () => (tabs.length ? stripPx : 0);
    const alertCount = (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 99999;
    function closeMenu() {
      if (!menu) return;
      try { if (menu.parentNode) menu.parentNode.removeChild(menu); } catch (e) {}
      menu = null;
      try { if (allBtn) allBtn.setAttribute('aria-expanded', 'false'); } catch (e) {}
    }
    function removeStrip() {
      closeMenu();
      if (!strip) return;
      try { if (strip.parentNode) strip.parentNode.removeChild(strip); } catch (e) {}
      strip = null;
      scroller = null;
    }
    // The tab's word, colour, and whether the dot is hollow. Each colour is one meaning, and the word is
    // always there too (the tab's label and tooltip, the dot's own label), so nothing rests on colour alone.
    // Hollow means this tab has no link to the box at all.
    //   what this tab can tell about the box                 colour            dot     word
    //   frame here, reported live (switches at once)         green  (--ttok)   filled  connected
    //   frame here, was live, the link dropped and retries   purple (--ttretry) filled reconnecting
    //   frame here, was live, now down                       purple (--ttretry) hollow connection lost
    //   frame here, waiting on the user                      amber  (--ttwarn) filled  needs sign-in / needs you
    //   the account list says online, not connected here     blue (--ttaccent) hollow  online
    //                                  ... and connecting    blue (--ttaccent) filled  connecting
    //                                  ... and not connected blue (--ttaccent) hollow  not connected
    //   the list says offline, or names no such box (a       grey   (--ttdim)  as for  offline / status
    //     shared box: infra gives a guest no liveness for it)                  blue    unknown, connecting,
    //                                                                                  not connected
    // A dropped link is purple (--ttretry), so it does not read as a quiet notice.
    // No red: none of these is a fault. Only the Default theme's own colours. A box with unread notifications shows a bell in place of the dot,
    // in the same colour. Colours are the theme's tokens, with the Default theme's values where the page
    // defines none (the kernel).
    const C_OK = 'var(--ttok,#7fd76b)', C_DIM = 'var(--ttdim,#8e918f)', C_ON = 'var(--ttaccent,#a8c7fa)',
      C_LOST = 'var(--ttretry,#c58af9)', C_ASK = 'var(--ttwarn,#e0b24d)';
    // true / false from the account list, null when it names no such box (or has not arrived).
    function listedOn(h) {
      const b = (boxes || []).find((x) => x.h === h);
      return b ? b.on : null;
    }
    const sharedBy = (h) => { const x = shared.find((s) => s.h === h); return x ? x.by : ''; };
    const sharedRole = (h) => { const x = shared.find((s) => s.h === h); return x && x.role ? x.role : ''; };
    function pillFace(h) {
      const rec = frames.get(h);
      const state = rec ? rec.state : '';
      if (state === 'live') return ['connected', C_OK, 0];
      if (state === 'needs-signin') return ['needs sign-in', C_ASK, 0];
      if (state === 'needs-trust') return ['needs you', C_ASK, 0];
      if (rec && rec.was) return state === 'down' ? ['connection lost', C_LOST, 1] : ['reconnecting', C_LOST, 0];
      const up = listedOn(h);
      const c = up === true ? C_ON : C_DIM;
      if (rec) return state === 'down' ? ['not connected', c, 1] : ['connecting', c, 0];
      return [up === true ? 'online' : up === false ? 'offline' : 'status unknown', c, 1];
    }
    // Unread notifications: the box's pending count (its badge), or for a guest, who gets none, the
    // windows waiting on the user. The bell shows while that count is above what it was when the box was
    // last in front (or, for a box never in front, its first count), so opening the box clears it.
    const unread = (rec) => { const a = rec && rec.alerts; return a ? (a.total !== undefined ? a.total : a.needsYou) : 0; };
    function bellOn(h) {
      const rec = frames.get(h);
      return !!rec && h !== front && rec.seen !== undefined && unread(rec) > rec.seen;
    }
    const SVG_NS = 'http://www.w3.org/2000/svg';
    function pillDot(face, bell) {
      let dot;
      if (bell && o.doc.createElementNS) {
        dot = o.doc.createElementNS(SVG_NS, 'svg');
        dot.setAttribute('viewBox', '0 0 16 16');
        dot.setAttribute('width', '11');
        dot.setAttribute('height', '11');
        dot.setAttribute('data-tt-bell', '');
        dot.style.cssText = 'flex:0 0 auto;display:block;overflow:visible';
        const p = o.doc.createElementNS(SVG_NS, 'path');
        p.setAttribute('d', 'M8 1.5a1 1 0 0 0-1 1v.6a4.5 4.5 0 0 0-3.5 4.4v3L2 12.5v.5h12v-.5l-1.5-2v-3A4.5 4.5 0 0 0 9 3.1v-.6a1 1 0 0 0-1-1zM6.4 14a1.6 1.6 0 0 0 3.2 0z');
        p.style.cssText = 'stroke-width:1.2;stroke:' + face[1] + ';fill:' + (face[2] ? 'none' : face[1]);
        dot.appendChild(p);
      } else {
        dot = o.doc.createElement('span');
        dot.style.cssText = 'width:8px;height:8px;border-radius:99px;flex:0 0 auto;box-sizing:border-box;background:'
          + (face[2] ? 'transparent' : face[1]) + ';border:1px solid ' + face[1];
      }
      dot.setAttribute('data-tt-dot', face[0]);
      dot.setAttribute('role', 'img');
      dot.setAttribute('aria-label', face[0] + (bell ? ', unread notifications' : ''));
      return dot;
    }
    const boxUrl = (h) => 'https://sh.' + o.base + '/' + encodeURIComponent(h);
    // The same canonical top-level URL and window features the box's own openBoxNewTab / openBoxNewWindow
    // use (tb-box-switcher.js): noopener, so the new tab copies none of this tab's sessionStorage.
    function openOut(h, win) {
      try { (o.open || ((u, n, f) => window.open(u, n, f)))(boxUrl(h), '_blank', win ? 'noopener,width=1200,height=800' : 'noopener'); } catch (e) {}
    }
    // A tab click: raise a mounted frame; a tab with no frame (evicted, or restored after a reload) is
    // resolved and mounted by the kernel's openBox, the same path a switch from inside a box takes.
    function activate(h) {
      if (!h) return;
      if (frames.has(h)) { raise(h, Date.now()); return; }
      if (typeof api.onOpen === 'function') { try { api.onOpen(h, Date.now()); } catch (e) {} }
    }
    // Close a tab. A tab in the back takes its frame with it at once. The tab in front hands the front to
    // its right-hand neighbour (else the left), and its frame goes on that raise (sweep, in raise()).
    // The last tab has no ×: there would be nothing to show.
    function closeTab(h) {
      const i = tabs.indexOf(h);
      if (i < 0 || tabs.length < 2) return false;
      tabs.splice(i, 1);
      saveTabs();
      if (h === front) activate(tabs[Math.min(i, tabs.length - 1)]);
      else drop(h);
      paintStrip();
      return true;
    }
    // --- drag to reorder ------------------------------------------------------------------------------
    // Pointer events. A mouse drags after a few pixels; touch waits for a long press, so a swipe still
    // scrolls the strip sideways. While dragging, a touchmove is cancelled (no scroll) and so is the
    // long-press context menu. The order is saved on the drop.
    let drag = null, dragEnd = 0;
    const tabEls = () => (scroller ? Array.prototype.filter.call(scroller.children, (c) => !!c.getAttribute('data-tt-box')) : []);
    function startDrag() {
      if (!drag || drag.on) return;
      drag.on = true;
      try { drag.el.style.opacity = '.6'; } catch (e) {}
      try { drag.el.setPointerCapture(drag.id); } catch (e) {}
    }
    function endDrag() {
      if (!drag) return;
      const d = drag;
      drag = null;
      try { clearTimeout(d.t); } catch (e) {}
      if (!d.on) return;
      dragEnd = Date.now();
      saveTabs();
      saveOrder();
      paintStrip();
    }
    function onDragMove(e) {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (!drag.on) {
        if (drag.touch) { if (Math.abs(dx) > 8 || Math.abs(e.clientY - drag.y) > 8) { try { clearTimeout(drag.t); } catch (er) {} drag = null; } return; }
        if (Math.abs(dx) < 6) return;
        startDrag();
      }
      // The dragged tab's slot is the number of other tabs whose middle is left of the pointer.
      let to = 0;
      tabEls().forEach((el) => {
        if (el === drag.el) return;
        const r = el.getBoundingClientRect();
        if (r.left + r.width / 2 < e.clientX) to++;
      });
      if (to !== tabs.indexOf(drag.h)) {
        const h = drag.h;
        tabs.splice(tabs.indexOf(h), 1);
        tabs.splice(to, 0, h);
        const els = tabEls();
        tabs.forEach((t) => { const el = els.find((x) => x.getAttribute('data-tt-box') === t); if (el) scroller.appendChild(el); });
      }
    }
    function armDrag(el, h) {
      el.setAttribute('draggable', 'false');
      el.addEventListener('pointerdown', (e) => {
        if (!e || e.button !== 0 || drag || tabs.length < 2) return;
        try { if (e.target && e.target.getAttribute && e.target.getAttribute('data-tt-drop')) return; } catch (er) {}
        drag = { h: h, el: el, id: e.pointerId, x: e.clientX, y: e.clientY, on: false, touch: e.pointerType === 'touch', t: 0 };
        if (drag.touch) drag.t = setTimeout(startDrag, 400);
      });
      el.addEventListener('contextmenu', (e) => { if (drag && drag.on && e && e.preventDefault) e.preventDefault(); });
      // Alt+Left / Alt+Right move the focused tab, for the keyboard.
      el.addEventListener('keydown', (e) => {
        if (!e || !e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
        if (e.preventDefault) e.preventDefault();
        if (moveTab(h, tabs.indexOf(h) + (e.key === 'ArrowLeft' ? -1 : 1))) {
          paintStrip();
          focusTab(h);
        }
      });
    }
    let armed = false;
    let scrolledTo = null;   // the front tab paintStrip last scrolled into view
    function armStrip() {
      try { scroller.addEventListener('touchmove', (e) => { if (drag && drag.on && e.cancelable) e.preventDefault(); }, { passive: false }); } catch (e) {}
      if (armed) return;   // the document's listeners once, however often the strip is rebuilt
      armed = true;
      const on = (t, f, opt) => { try { o.doc.addEventListener(t, f, opt); } catch (e) {} };
      on('pointermove', onDragMove);
      on('pointerup', endDrag);
      on('pointercancel', endDrag);
      // The menu closes on a press outside it, on Escape, and when focus goes into a box frame (a press
      // inside an iframe never reaches this document, but it does blur this window).
      on('pointerdown', (e) => { try { if (menu && !menu.contains(e.target) && !(e.target && e.target.getAttribute && e.target.getAttribute('data-tt-all') !== null)) closeMenu(); } catch (er) {} });
      on('keydown', (e) => { if (e && e.key === 'Escape') closeMenu(); });
      try { window.addEventListener('blur', closeMenu); } catch (e) {}
    }
    // --- the "▾ All boxes" menu ----------------------------------------------------------------------
    // Every box on the account, as the kernel last fetched it, online first, then the
    // boxes shared with this account under their owner's login, then any tab or remembered box
    // neither list names. Before any report, the tabs and the browser's order stand in. Each row carries
    // the same dot as a tab. A pick adds the box as a tab and opens it; the two side buttons open it in a
    // new browser tab or window instead. Nothing is loaded by opening the menu. Text only (textContent).
    function menuRows() {
      const seen = {}, up = [], down = [], mine = [], rest = [];
      (boxes || []).forEach((b) => { if (!seen[b.h]) { seen[b.h] = 1; (b.on ? up : down).push(b.h); } });
      shared.forEach((b) => { if (!seen[b.h]) { seen[b.h] = 1; mine.push(b.h); } });
      const local = tabs.concat(readList('local', ORDER_KEY, ORDER_MAX));
      local.forEach((h) => { if (!seen[h]) { seen[h] = 1; rest.push(h); } });
      const by = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
      const tail = [['Shared with you', mine.sort(by)]];
      return boxes ? [['Online', up.sort(by)], ['Offline', down.sort(by)]].concat(tail, [['Other', rest.sort(by)]])
        : [['Boxes', rest.sort(by)]].concat(tail);
    }
    function menuBtn(text, label, fn) {
      const b = o.doc.createElement('button');
      b.type = 'button';
      b.textContent = text;
      if (label) b.setAttribute('aria-label', label);
      b.style.cssText = 'appearance:none;background:transparent;border:0;color:inherit;font:inherit;cursor:pointer;padding:4px 6px;text-align:left';
      b.addEventListener('click', (e) => { if (e && e.stopPropagation) e.stopPropagation(); closeMenu(); fn(); });
      return b;
    }
    // Opening the menu also asks for the account's list (the kernel throttles it), and a list that arrives
    // while the menu is open repaints it in place, so "The full list loads once a box connects" holds.
    function openMenu() {
      if (menu) { closeMenu(); return; }
      if (typeof api.onMenu === 'function') { try { api.onMenu(); } catch (e) {} }
      if (!menu) drawMenu();
    }
    function repaintMenu() {
      if (!menu) return;
      try { if (menu.parentNode) menu.parentNode.removeChild(menu); } catch (e) {}
      drawMenu();
    }
    function drawMenu() {
      menu = o.doc.createElement('div');
      menu.setAttribute('id', 'tt-kernel-boxes');
      menu.setAttribute('role', 'menu');
      menu.style.cssText = 'position:fixed;top:calc(' + stripPx + 'px + env(safe-area-inset-top, 0px));right:calc(4px + env(safe-area-inset-right, 0px));z-index:4;min-width:220px;max-width:calc(100% - 16px);max-height:60vh;overflow:auto;box-sizing:border-box;padding:4px 0;background:var(--ttraise,#282a2c);color:var(--tttext,#e3e3e3);border:1px solid ' + C_DIM + ';font:12px/1.3 system-ui,sans-serif';
      let n = 0;
      menuRows().forEach(([title, list]) => {
        if (!list.length) return;
        const hd = o.doc.createElement('div');
        hd.textContent = title;
        hd.style.cssText = 'padding:6px 10px 2px;color:' + C_DIM;
        menu.appendChild(hd);
        list.forEach((h) => {
          n++;
          const row = o.doc.createElement('div');
          row.setAttribute('data-tt-row', h);
          row.style.cssText = 'display:flex;align-items:center;gap:2px;padding:0 4px';
          const face = pillFace(h), owner = sharedBy(h), role = owner ? sharedRole(h) : '', who = owner + (role ? ' · ' + role : '');
          const pick = menuBtn(h, 'Open ' + h + (owner ? ', shared by ' + owner + (role ? ', ' + role : '') : '') + ', ' + face[0] + (tabs.indexOf(h) >= 0 ? ', already a tab' : ' as a tab'), () => { if (addTab(h)) paintStrip(); activate(h); });
          pick.setAttribute('role', 'menuitem');
          pick.setAttribute('data-tt-pick', h);
          pick.setAttribute('title', face[0]);
          pick.style.flex = '1 1 auto';
          pick.style.display = 'flex';
          pick.style.alignItems = 'center';
          pick.style.gap = '6px';
          pick.textContent = '';
          pick.appendChild(pillDot(face, bellOn(h)));
          const name = o.doc.createElement('span');
          name.textContent = h;
          pick.appendChild(name);
          if (owner) {
            const by = o.doc.createElement('span');
            by.setAttribute('data-tt-owner', owner);
            by.textContent = who;
            by.style.color = C_DIM;
            pick.appendChild(by);
          }
          row.appendChild(pick);
          const tab = menuBtn('New tab', 'Open ' + h + ' in a new tab', () => openOut(h, false));
          tab.setAttribute('data-tt-newtab', h);
          tab.style.color = C_DIM;
          row.appendChild(tab);
          const win = menuBtn('New window', 'Open ' + h + ' in a new window', () => openOut(h, true));
          win.setAttribute('data-tt-newwin', h);
          win.style.color = C_DIM;
          row.appendChild(win);
          menu.appendChild(row);
        });
      });
      if (!boxes) {
        const note = o.doc.createElement('div');
        note.textContent = n ? 'The full list loads once a box connects.' : 'No boxes yet.';
        note.style.cssText = 'padding:6px 10px;color:' + C_DIM;
        menu.appendChild(note);
      }
      try { o.host.appendChild(menu); } catch (e) {}
      try { if (allBtn) allBtn.setAttribute('aria-expanded', 'true'); } catch (e) {}
    }
    function setBoxes(list) {
      boxes = Array.isArray(list) ? list.map((b) => ({ h: b.h, on: !!b.on })) : null;
      paintFaces();
      repaintMenu();
    }
    function setShared(list) {
      shared = Array.isArray(list) ? list.map((b) => (b.role ? { h: b.h, by: String(b.by), role: String(b.role) } : { h: b.h, by: String(b.by) })) : [];
      paintFaces();
      repaintMenu();
    }
    const TAB_CSS = 'flex:0 0 auto;box-sizing:border-box;height:100%;display:inline-flex;align-items:center;gap:6px;padding:0 8px 0 10px;max-width:220px;overflow:hidden;white-space:nowrap;border-radius:0;font:inherit;text-decoration:none;cursor:pointer;-webkit-touch-callout:none;user-select:none;-webkit-user-select:none;';
    // What a tab shows that a state, a list or a count can change: its dot (or bell) and its words.
    function tabFace(h) {
      const face = pillFace(h), bell = bellOn(h), owner = sharedBy(h);
      const label = h + (owner ? ', shared by ' + owner : '') + ', ' + face[0] + (bell ? ', unread notifications' : '') + (h === front ? ', current box' : '');
      return { face: face, bell: bell, label: label, key: face.join('|') + '|' + (bell ? 1 : 0) + '|' + label };
    }
    function tabEl(h) {
      const tf = tabFace(h);
      const face = tf.face;
      const bell = tf.bell;
      const cur = h === front;
      // The tab is a box holding two controls side by side: the link and the × button (a control inside
      // a link is invalid, and a span is not reachable by keyboard). The tab in front: a square highlight
      // whose sides run down into the strip's bottom line.
      const t = o.doc.createElement('div');
      t.setAttribute('data-tt-box', h);
      t.style.cssText = TAB_CSS + (cur
        ? 'background:var(--ttraise,#282a2c);color:var(--tttext,#e3e3e3);border:1px solid ' + C_OK + ';border-bottom:0'
        : 'background:transparent;color:var(--tttext,#e3e3e3);border:1px solid transparent;border-bottom:0;opacity:.8');
      // A link, so a middle-click or Ctrl/Cmd-click opens the box in a new browser tab natively, at the same
      // canonical URL openBoxNewTab uses. A plain click is taken here and raises. It is in the tab order.
      const a = o.doc.createElement('a');
      a.setAttribute('href', boxUrl(h));
      a.setAttribute('rel', 'noopener');
      a.setAttribute('data-tt-link', h);
      a.setAttribute('draggable', 'false');   // no native link drag; the strip has its own
      if (cur) a.setAttribute('aria-current', 'page');
      a.style.cssText = 'display:inline-flex;align-items:center;gap:6px;min-width:0;height:100%;color:inherit;font:inherit;text-decoration:none;cursor:pointer';
      a.appendChild(pillDot(face, bell));
      const name = o.doc.createElement('span');
      name.textContent = h;
      name.style.cssText = 'overflow:hidden;text-overflow:ellipsis';
      a.appendChild(name);
      a.setAttribute('aria-label', tf.label);
      a.setAttribute('title', tf.label);
      t.appendChild(a);
      t.ttFace = tf.key;
      // The small ×, a real button. No × on the last tab. Delete or Backspace on the focused tab does the same.
      if (tabs.length > 1) {
        const x = o.doc.createElement('button');
        x.type = 'button';
        x.setAttribute('data-tt-drop', h);
        x.setAttribute('aria-label', 'Close ' + h);
        x.setAttribute('title', 'Close ' + h);
        x.textContent = '×';
        x.style.cssText = 'flex:0 0 auto;appearance:none;background:transparent;border:0;margin:0;cursor:pointer;color:' + C_DIM + ';font:inherit;padding:0 2px';
        x.addEventListener('click', (ev) => {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          if (ev && ev.preventDefault) ev.preventDefault();
          closeTabFocus(h);
        });
        t.appendChild(x);
      }
      a.addEventListener('click', (ev) => {
        const e = ev || {};
        if (Date.now() - dragEnd < 350) { if (e.preventDefault) e.preventDefault(); return; }
        if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;   // the browser's own new tab
        if (e.preventDefault) e.preventDefault();
        try { activate(h); } catch (er) {}
      });
      a.addEventListener('keydown', (ev) => {
        if (!ev || (ev.key !== 'Delete' && ev.key !== 'Backspace') || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
        if (tabs.length < 2) return;
        if (ev.preventDefault) ev.preventDefault();
        closeTabFocus(h);
      });
      armDrag(t, h);
      return t;
    }
    // Keyboard focus goes to a tab's link: after a move, the moved tab; after a close, the tab that took
    // its place (else the one before it), so the next Delete or arrow acts on a tab, not on nothing.
    function focusTab(h) {
      const el = tabEls().find((x) => x.getAttribute('data-tt-box') === h);
      const a = el ? Array.prototype.find.call(el.children || [], (c) => c.getAttribute && c.getAttribute('data-tt-link') !== null) : null;
      try { if (a) a.focus(); } catch (e) {}
    }
    function closeTabFocus(h) {
      const i = tabs.indexOf(h);
      if (!closeTab(h)) return false;
      focusTab(tabs[Math.min(i, tabs.length - 1)]);
      return true;
    }
    function paintStrip() {
      const top = stripTop();
      frames.forEach((r, h) => { try { ttFrameStyle(r.el, h === front, top); } catch (e) {} });
      if (!tabs.length) { removeStrip(); return; }
      if (drag && drag.on) return;   // endDrag repaints
      if (!strip) {
        strip = o.doc.createElement('div');
        strip.setAttribute('id', 'tt-kernel-strip');
        strip.setAttribute('role', 'toolbar');
        strip.setAttribute('aria-label', 'Boxes');
        // One row, stripPx tall below the safe area, its bottom line the green rule the front tab joins.
        // The tabs scroll sideways (nowrap: a wrap would grow over the frames); the menu button stays put.
        strip.style.cssText = 'position:fixed;top:0;left:0;right:0;height:calc(' + stripPx + 'px + env(safe-area-inset-top, 0px));z-index:3;display:flex;flex-wrap:nowrap;align-items:stretch;gap:0;padding:env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) 0 env(safe-area-inset-left, 0px);margin:0;overflow:hidden;box-sizing:border-box;background:var(--ttbar,#0e0e0e);color:var(--tttext,#e3e3e3);font:12px/1 system-ui,sans-serif;border-bottom:1px solid ' + C_OK;
        scroller = o.doc.createElement('div');
        scroller.setAttribute('data-tt-tabs', '');
        scroller.style.cssText = 'flex:1 1 auto;min-width:0;display:flex;flex-wrap:nowrap;align-items:stretch;gap:0;overflow-x:auto;overflow-y:hidden;scrollbar-width:none';
        strip.appendChild(scroller);
        const all = o.doc.createElement('button');
        all.type = 'button';
        all.setAttribute('data-tt-all', '');
        all.setAttribute('aria-haspopup', 'menu');
        all.setAttribute('aria-expanded', 'false');
        all.textContent = '▾ All boxes';
        all.style.cssText = 'flex:0 0 auto;appearance:none;background:transparent;border:0;color:' + C_DIM + ';font:inherit;padding:0 10px;cursor:pointer;white-space:nowrap';
        all.addEventListener('click', (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); openMenu(); });
        strip.appendChild(all);
        try { o.host.appendChild(strip); } catch (e) {}
        allBtn = all;
        armStrip();
      }
      // A rebuild keeps what the user holds: the control that had focus gets it back, and the strip keeps
      // its sideways scroll unless the front tab changed (then that tab is scrolled into view).
      let keep = null;
      try {
        const act = o.doc.activeElement;
        if (act && act !== scroller && scroller.contains(act)) {
          const attr = act.getAttribute('data-tt-link') !== null ? 'data-tt-link' : act.getAttribute('data-tt-drop') !== null ? 'data-tt-drop' : '';
          if (attr) keep = [attr, act.getAttribute(attr)];
        }
      } catch (e) {}
      const scrolled = scroller.scrollLeft;
      while (scroller.firstChild) scroller.removeChild(scroller.firstChild);
      let cur = null;
      tabs.forEach((h) => { const el = tabEl(h); if (h === front) cur = el; scroller.appendChild(el); });
      if (keep) {
        const el = tabEls().find((x) => x.getAttribute('data-tt-box') === keep[1]);
        const c = el ? Array.prototype.find.call(el.children || [], (x) => x.getAttribute && x.getAttribute(keep[0]) === keep[1]) : null;
        try { if (c) c.focus(); } catch (e) {}
      }
      if (front !== scrolledTo) {
        scrolledTo = front;
        try { if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
      } else {
        try { scroller.scrollLeft = scrolled; } catch (e) {}
      }
    }
    // A state, list or count change: update each tab whose face changed, in place (its dot or bell and its
    // words), and touch nothing else. No rebuild, so the focused link or ×, the strip's scroll and a press in
    // progress all survive; a change nobody can see touches nothing at all.
    function paintFaces() {
      if (!scroller) return;
      tabEls().forEach((t) => {
        const h = t.getAttribute('data-tt-box');
        const tf = tabFace(h);
        if (t.ttFace === tf.key) return;
        const a = Array.prototype.find.call(t.children || [], (x) => x.getAttribute && x.getAttribute('data-tt-link') !== null);
        if (!a) return;
        const old = Array.prototype.find.call(a.children || [], (x) => x.getAttribute && x.getAttribute('data-tt-dot') !== null);
        const dot = pillDot(tf.face, tf.bell);
        try { if (old) a.replaceChild(dot, old); else a.insertBefore(dot, a.firstChild); } catch (e) {}
        a.setAttribute('aria-label', tf.label);
        a.setAttribute('title', tf.label);
        t.ttFace = tf.key;
      });
    }
    const signal = (rec, fg, at) => {
      try { rec.el.contentWindow.postMessage({ type: fg ? 'tt-fg' : 'tt-bg', at: at }, rec.origin); } catch (e) {}
    };
    // The keyboard shrinks only THIS page's visualViewport; a frame's own never changes, so
    // every keyboard-avoid placement inside it would measure 0. The kernel relays the inset to the front frame
    // when it changes, and on a raise or a load when that frame has not been told the current value.
    let kb = 0;
    const tellKb = (rec) => {
      if (rec.kb === kb) return;
      rec.kb = kb;
      try { rec.el.contentWindow.postMessage({ type: 'tt-kb', inset: kb }, rec.origin); } catch (e) {}
    };
    // Same two names, same validators, to this frame's own origin. Nothing is posted when both are
    // empty, so a locator with no launch query keeps its existing message list.
    const tellLaunch = (rec) => {
      let L = null;
      try { L = o.launch ? o.launch() : null; } catch (e) { return; }
      const ttapp = L && typeof L.ttapp === 'string' ? L.ttapp : '';
      const ttlna = L && typeof L.ttlna === 'string' ? L.ttlna : '';
      if (!ttapp && !ttlna) return;
      try { rec.el.contentWindow.postMessage({ type: 'tt-launch', ttapp: ttapp, ttlna: ttlna }, rec.origin); } catch (e) {}
    };
    function setKb(inset) {
      kb = inset;
      const rec = front ? frames.get(front) : null;
      if (rec) tellKb(rec);
    }
    function mount(handle, hash, tail) {
      const f = o.doc.createElement('iframe');
      // NO `sandbox` attribute, in either direction. Without `allow-same-origin` it is an
      // opaque origin (no storage, forcing the peer into the parent); with it, it is the shared
      // origin again. An empty `sandbox=""` is how this design gets destroyed by accident. Isolation
      // comes from the ORIGIN.
      //
      // A cross-origin frame inherits no permissions, so clipboard has to be delegated explicitly —
      // the paste-exactly-once handling lives inside the frame. The microphone too: the box
      // frame's 🎙 key calls getUserMedia, which a frame without it cannot even ask for. Delegating only
      // lets the frame ASK; the browser (or the app, for the box frame only) still prompts the user.
      f.setAttribute('allow', 'clipboard-read; clipboard-write; microphone');
      f.setAttribute('referrerpolicy', 'no-referrer');
      const origin = 'https://sec-' + hash + '.' + o.base;
      const rec = { el: f, origin: origin, hash: hash, used: 0, state: '', kb: 0 };
      f.setAttribute('name', TT_FRAME_NAME);
      ttFrameStyle(f, false);
      // tt-fg/tt-bg are otherwise sent only on a transition, and a raise's signal to a frame
      // that has not loaded yet is dropped. So every load — the first one, and every reload the box does
      // on its own (a 4403 close, contention, the conn card) — gets told where it stands, and a document
      // that reloaded in the back stays there instead of reconnecting and streaming `term` while covered.
      // A (re)loaded document starts with no inset, so the front one is re-told the keyboard's.
      try {
        f.addEventListener('load', () => {
          if (frames.get(handle) !== rec) return;
          // This handle's own anchor, before the raise word, so the frame holds it before it may
          // connect. Only ever the anchor filed under THIS handle, to THIS frame's origin.
          let an = null;
          try { an = o.anchor ? o.anchor(handle) : null; } catch (e) {}
          if (an) { try { rec.el.contentWindow.postMessage({ type: 'tt-anchor', keyId: an.keyId, owner: an.owner }, rec.origin); } catch (e) {} }
          signal(rec, front === handle, Date.now());
          rec.kb = 0;
          if (front === handle) { tellKb(rec); tellLaunch(rec); }
        });
      } catch (e) {}
      f.src = origin + '/' + handle + (tail || '');
      frames.set(handle, rec);
      addTab(handle);
      o.host.appendChild(f);
      paintStrip();
      return rec;
    }
    function drop(handle) {
      const rec = frames.get(handle);
      if (!rec) return;
      frames.delete(handle);
      if (front === handle) { front = ''; paintTitle(); }
      try { if (rec.el.parentNode) rec.el.parentNode.removeChild(rec.el); } catch (e) {}
      paintStrip();
    }
    // Unload a frame. Its tab stays (a grey, hollow dot) unless closeTab took it away.
    function evict() {
      while (frames.size > o.max) {
        let lru = '', lruUsed = Infinity;
        frames.forEach((r, h) => { if (h !== front && r.used < lruUsed) { lru = h; lruUsed = r.used; } });
        if (!lru) return;
        drop(lru);
      }
    }
    // Mount without raising. used is bumped so a full strip evicts an older
    // background frame, not this one. The front frame is never the one evict drops.
    // Only a box that already has a tab is warmed, so a menu listing every box loads none of them and
    // evicts nothing the user opened in favour of a box they only saw listed.
    function warm(handle, hash) {
      if (!handle || handle === front || frames.has(handle) || tabs.indexOf(handle) < 0) return false;
      const rec = mount(handle, hash, '');
      rec.used = ++tick;
      evict();
      return frames.has(handle);
    }
    // Raise instead of navigate: the current front goes to the back (and is told so), the raised one comes up
    // with the kernel's clock for the kernel's switch-latency measurement, and the URL follows without a load.
    function raise(handle, at) {
      const rec = frames.get(handle);
      if (!rec) return false;
      rec.used = ++tick;
      if (front === handle) return true;
      const prev = front ? frames.get(front) : null;
      front = handle;
      rec.seen = unread(rec);   // opening the box clears its bell
      ttFrameStyle(rec.el, true, stripTop());
      if (prev) { ttFrameStyle(prev.el, false, stripTop()); signal(prev, false, at); }
      signal(rec, true, at);
      tellKb(rec);
      tellLaunch(rec);
      try { rec.el.focus(); } catch (e) {}
      paintTitle();
      try { o.onRaise(handle); } catch (e) {}
      // A tab closed while it was in front lost its tab at once; its frame goes now that another is up.
      Array.from(frames.keys()).forEach((h) => { if (h !== front && tabs.indexOf(h) < 0) drop(h); });
      evict();
      paintStrip();
      return true;
    }
    function byWindow(win) {
      if (!win) return null;
      for (const [h, r] of frames) { if (r.el.contentWindow === win) return { handle: h, rec: r }; }
      return null;
    }
    // Connection word on the frame element, and on the strip's dot.
    function setState(handle, state) {
      const rec = frames.get(handle);
      if (!rec) return;
      rec.state = state;
      if (state === 'live') rec.was = true;   // a later drop paints as reconnecting, not as never connected
      try { rec.el.setAttribute('data-tt-state', state); } catch (e) {}
      paintFaces();
      if (handle === front) paintTitle();
    }
    // Counts for the handle the kernel already mounted. A bad shape is ignored. The strip shows no
    // numbers, only the bell (bellOn) while a box in the back has unread ones. Nothing is posted into a frame.
    function setAlerts(handle, counts) {
      const rec = frames.get(handle);
      if (!rec || !counts) return;
      if (!alertCount(counts.needsYou) || !alertCount(counts.working)) return;
      if (counts.total !== undefined && !alertCount(counts.total)) return;
      const next = { needsYou: counts.needsYou, working: counts.working };
      if (counts.total !== undefined) next.total = counts.total;
      rec.alerts = next;
      // In front the user is looking at it: nothing is unread. A box that has never been in front takes
      // its first count as the floor, and in the back a count that fell is the new floor, so only a rise
      // since then rings.
      const n = unread(rec);
      if (handle === front || rec.seen === undefined || n < rec.seen) rec.seen = n;
      paintFaces();
    }
    // The browser tab's title: "<window or chat name> · <box>" for the box in front, else "TermTether". Plain
    // text on one line, at most 80 code points of name. A frame that waits on the user (sign-in, trust) shows
    // no name. Only the front frame's own name is ever used, so no other box's name reaches the title.
    function titleText(v) {
      const s = String(typeof v === 'string' ? v : '').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, '')
        .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
      const cps = Array.from(s);
      return cps.length > 80 ? cps.slice(0, 79).join('') + '…' : s;
    }
    function paintTitle() {
      const rec = front ? frames.get(front) : null;
      const name = rec && rec.state !== 'needs-signin' && rec.state !== 'needs-trust' ? (rec.title || '') : '';
      const t = name ? name + ' · ' + front : 'TermTether';
      try { if (o.doc.title !== t) o.doc.title = t; } catch (e) {}
    }
    function setTitle(handle, name) {
      const rec = frames.get(handle);
      if (!rec) return;
      rec.title = titleText(name);
      if (handle === front) paintTitle();
    }
    // Sign-out: every frame goes and so does the strip. The tabs stay in this tab's storage, so the
    // reload that follows shows them again.
    function teardown() { tabs = []; for (const h of Array.from(frames.keys())) drop(h); front = ''; removeStrip(); paintTitle(); }
    function pushLaunch() {
      const rec = front ? frames.get(front) : null;
      if (rec) tellLaunch(rec);
    }
    const api = { frames: frames, mount: mount, raise: raise, drop: drop, teardown: teardown, byWindow: byWindow,
      setState: setState, setAlerts: setAlerts, setTitle: setTitle, title: () => o.doc.title, strip: () => strip, setKb: setKb, pushLaunch: pushLaunch,
      warm: warm, front: () => front, has: (h) => frames.has(h),
      tabs: () => tabs.slice(), isTab: (h) => tabs.indexOf(h) >= 0, closeTab: closeTab, moveTab: (h, to) => { const ok = moveTab(h, to); if (ok) paintStrip(); return ok; },
      setBoxes: setBoxes, setShared: setShared, shared: () => shared.map((b) => (b.role ? { h: b.h, by: b.by, role: b.role } : { h: b.h, by: b.by })), face: (h) => pillFace(h).slice(), bell: bellOn, boxes: () => (boxes ? boxes.map((b) => ({ h: b.h, on: b.on })) : null), menu: () => menu, openMenu: openMenu, activate: activate };
    paintTitle();
    return api;
  }
  // Watch THIS page's visualViewport — the only one the on-screen keyboard shrinks — and hand
  // the keyboard's height to the frames. Same formula and the same rAF batching the box's own bar uses.
  // The frame is not resized: that would refit the PTY on every keyboard event (toolbar.js reserve()).
  function armKbRelay(mgr) {
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const inset = Math.round(window.innerHeight - vv.height - vv.offsetTop);
      mgr.setKb(Number.isFinite(inset) && inset > 0 ? inset : 0);
    };
    const soon = () => { if (!raf) raf = requestAnimationFrame(measure); };
    vv.addEventListener('resize', soon); vv.addEventListener('scroll', soon);
    window.addEventListener('resize', soon);
    measure();
  }

  // THE KERNEL. Everything it is allowed to do is: resolve, embed, raise, paint the decision-3 strip,
  // and get out of the way. It reads no box storage, executes no box bytes, and never sees a token.
  //
  // The strip is the one piece of chrome (tabs for the boxes opened in this tab, shown from the first
  // load). It sits outside every iframe (the frames are offset below it, under the safe area)
  // and shows handles, a state dot each, and the "All boxes" menu, nothing else. The tabs scroll sideways.
  // A hostile CDN parent can already overlay and clickjack the framed terminal (the parent cannot attest
  // itself); the strip is a short row of handles, text only, not a surface to hide a terminal behind.
  async function kernel() {
    const handle = ttHandle();
    if (!handle) { ui.raise(); ui.fail('No handle in this URL'); return; }
    let hash;
    try {
      hash = await resolveOrigin(handle);
    } catch (e) {
      const m = String((e && e.message) || e);
      ui.raise();
      if (m === 'unknown-handle') ui.fail('No box is registered as "' + handle + '"');
      else if (m === 'no-origin') ui.fail('This tier has no origin for "' + handle + '" yet — the registry migration has not been applied');
      else ui.fail('Could not look up your box (' + m + ')', null, () => lookupProbe(handle));
      try { ui.diag({ err: m.slice(0, 80) }); } catch (er) {}
      return;
    }
    const host = document.body || document.documentElement;
    while (host.firstChild) host.removeChild(host.firstChild);
    const mgr = kernelFrames({
      doc: document, host: host, base: ttBase(), max: TT_MAX_FRAMES,
      launch: () => _ttLaunch,
      anchor: kernelAnchorRead,
      onRaise: (h) => {
//#if TT_BOOT_NEXT
//+        // A raised box is remembered only if its frame already said live; otherwise tt-state does it.
//+        const fr = mgr.frames.get(h);
//+        if (fr && fr.state === 'live') rememberLocatorHandle(h);
//#else
        rememberLocatorHandle(h);
//#endif
        // The address bar follows the raise with no load and no history entry. Only when it differs, so
        // the first mount keeps whatever query/fragment it was opened with.
        if (_ttValidHandle(location.pathname.split('/')[1] || '') !== h) { try { history.replaceState(null, '', '/' + h); } catch (e) {} }
      },
    });
    _ttLaunchMgr = mgr;
    mgr.mount(handle, hash, location.search + location.hash);
    // Hand #tto= / #ttk= / #ttv= to the frame (they are in the src above), then drop them from this bar.
    if (/[#&](?:tto|ttk|ttv)=/.test(location.hash || '')) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} }
    mgr.raise(handle, Date.now());
    // A switch to a box with no frame yet resolves and mounts it; one that already has a frame is just
    // raised (that saves a full connect). The newest request wins a resolve race. A box that
    // cannot be resolved falls back to plain top-level navigation, which paints the typed error.
    let seq = 0;
    async function openBox(h, at) {
      if (mgr.has(h)) { seq++; mgr.raise(h, at); return; }
      const my = ++seq;
      let hh;
      try { hh = await resolveOrigin(h); } catch (e) { if (my === seq) location.assign('/' + h); return; }
      if (my !== seq) return;
      if (!mgr.has(h)) mgr.mount(h, hh, '');
      mgr.raise(h, at);
    }
    // Resolves and mounts, never raises, and a failed resolve does not navigate. Only a box that has a
    // tab, so a menu listing the account's boxes does not load them all.
    async function premountBox(h) {
      if (!h || h === mgr.front() || mgr.has(h) || (typeof mgr.isTab === 'function' && !mgr.isTab(h))) return;
      let hh;
      try { hh = await resolveOrigin(h); } catch (e) { return; }
      if (h === mgr.front() || mgr.has(h)) return;
      if (typeof mgr.warm === 'function') mgr.warm(h, hh);
    }
    mgr.onWarm = premountBox;
    // A strip tab with no frame (evicted, or restored after a reload) and a pick from "All boxes" open here.
    mgr.onOpen = openBox;
    armKernelBridge(mgr, openBox);
    armKbRelay(mgr);
    try { ui.hide(); } catch (e) {}
  }

  // The frame's side: the kernel's one-way raise/lower signal. Accepted only from the window
  // that embeds us AND from exactly https://sh.<base>, in exactly the shape {type:'tt-fg'|'tt-bg', at}
  // (or {type:'tt-kb', inset}, or {type:'tt-launch', ttapp, ttlna}, or the anchor message
  // {type:'tt-anchor', keyId, owner}).
  // Republished as window.__TT_FG plus a window `tt-fg` event for the box-served multibox-frame.js, which
  // owns what happens next (closing/re-opening the terminal). It never replies.
  //
  // The same listener takes the kernel's keyboard inset, {type:'tt-kb', inset}: a finite
  // number, clamped to [0, innerHeight], republished as window.__TT_KB_INSET plus a window `tt-kb` event
  // for toolbar.js's kbInset(). It only moves UI, and the parent can already cover or resize this frame,
  // so a lying kernel gains nothing it did not have.
  //
  // Armed SYNCHRONOUSLY when this file runs (not from main(), after an await), so no signal
  // can arrive before the listener. And a document the kernel framed (window.name, set on the frame
  // element) starts in the BACK: __TT_FG = false until the kernel's first word, which it sends on every
  // frame load. main() holds the connect until then. Returns true when it did that.
  function armFgBridge() {
    if (!ttOnBoxOrigin()) return false;
    let up = null;
    try { up = window.parent; } catch (e) { return false; }
    if (!up || up === window) return false;
    const kernelOrigin = 'https://sh.' + ttBase();
    let held = false;
    try { held = window.name === TT_FRAME_NAME; } catch (e) {}
    if (held) window.__TT_FG = false;
    window.addEventListener('message', function onFgSignal(e) {
      try {
        if (e.source !== up || e.origin !== kernelOrigin) return;
        const d = e.data;
        if (!d || typeof d !== 'object') return;
        // Exact {type, ttapp, ttlna}, both strings. Re-validated here; a bad value is
        // absent and does not clear a previous good one. Writes only the two device-fact keys.
        if (d.type === 'tt-launch') {
          if (Object.keys(d).length !== 3 || typeof d.ttapp !== 'string' || typeof d.ttlna !== 'string') return;
          const app = /^\d+$/.test(d.ttapp) ? d.ttapp : '';
          const lna = /^(0|1|na)$/.test(d.ttlna) ? d.ttlna : '';
          if (!app && !lna) return;
          const prev = (window.__TT_APP && typeof window.__TT_APP === 'object') ? window.__TT_APP : {};
          const ttapp = app || (typeof prev.ttapp === 'string' && /^\d+$/.test(prev.ttapp) ? prev.ttapp : '');
          const ttlna = lna || (typeof prev.ttlna === 'string' && /^(0|1|na)$/.test(prev.ttlna) ? prev.ttlna : '');
          window.__TT_APP = { ttapp: ttapp, ttlna: ttlna };
          try {
            if (app) window.localStorage.setItem('termtetherAppVer', app);
            if (lna) {
              window.sessionStorage.setItem('termtether.ttlna', lna);
              if (lna === '1') window.localStorage.removeItem('termtether.lanHintDismissedAt');
            }
          } catch (e2) {}
          return;
        }
        // The kernel's anchor for this handle, {type, keyId, owner}, sent on each load before
        // the raise word. Held in memory only; verifyBox's carriedTrust is the sole reader.
        if (d.type === 'tt-anchor') {
          const a = ttAnchorShape(d);
          if (a) _ttCarried = a;
          return;
        }
        if (d.type === 'tt-kb') {
          if (Object.keys(d).length !== 2 || typeof d.inset !== 'number' || !Number.isFinite(d.inset)) return;
          const inset = Math.max(0, Math.min(d.inset, Number(window.innerHeight) || 0));
          if (inset === window.__TT_KB_INSET) return;
          window.__TT_KB_INSET = inset;
          window.dispatchEvent(new CustomEvent('tt-kb', { detail: { inset: inset } }));
          return;
        }
        if (d.type !== 'tt-fg' && d.type !== 'tt-bg') return;
        if (Object.keys(d).length !== 2 || typeof d.at !== 'number' || !Number.isFinite(d.at)) return;
        const fg = d.type === 'tt-fg';
        window.__TT_FG = fg;
        window.dispatchEvent(new CustomEvent('tt-fg', { detail: { fg: fg, at: d.at } }));
      } catch (err) {}
    });
    return held;
  }
  // Resolves once this frame is in front — at once for a page that is not a kernel frame (or is already
  // in front). Deliberately unbounded: a box in the back must not connect at all, and the
  // kernel re-sends the word on every load, so a frame that is raised is told.
  function ttUntilFront() {
    if (window.__TT_FG !== false) return Promise.resolve();
    return new Promise((res) => {
      const on = () => { if (window.__TT_FG === false) return; window.removeEventListener('tt-fg', on); res(); };
      window.addEventListener('tt-fg', on);
    });
  }
  // Tell the kernel this frame's state — a fixed word, nothing else — so a frame in the back that needs
  // the user stays quiet there instead of popping UI. No-op when not framed.
  function ttTellKernel(state) {
    try {
      if (!window.parent || window.parent === window) return;
      const base = ttBase();
      if (base) window.parent.postMessage({ type: 'tt-state', state: state }, 'https://sh.' + base);
    } catch (e) {}
  }
  // Tell the kernel which key this frame just saw GitHub confirm, under which owner. Public data
  // (both are in the gist). The kernel files it under the handle IT mounted this frame for, never one named
  // here, and replies nothing. No-op when not framed.
  function ttTellKernelTrusted(keyId, owner) {
    try {
      if (!window.parent || window.parent === window) return;
      const base = ttBase();
      const a = ttAnchorShape({ type: 'tt-trusted', keyId: String(keyId || ''), owner: String(owner || '').toLowerCase() });
      if (base && a) window.parent.postMessage({ type: 'tt-trusted', keyId: a.keyId, owner: a.owner }, 'https://sh.' + base);
    } catch (e) {}
  }

  // Fingerprint of a stored pin (`ttbox:<handle>` is the public JWK), same encoding verifyBox uses.
  async function fpOfStoredKey(keyId) {
    let pub;
    try { pub = JSON.parse(String(keyId || '')); } catch (e) { return ''; }
    if (!pub || pub.kty !== 'EC' || pub.crv !== 'P-256' || typeof pub.x !== 'string' || typeof pub.y !== 'string') return '';
    try {
      const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y }, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
      const der = new Uint8Array(await crypto.subtle.exportKey('spki', key));
      const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', der));
      let s = '';
      for (let i = 0; i < dig.length; i++) s += String.fromCharCode(dig[i]);
      return 'SHA256:' + btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } catch (e) { return ''; }
  }
  function showTtkMatch(handle, fp) {
    ui.raise();
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px;color:#7fd76b;font-size:22px';
    title.textContent = 'Matches ' + (handle || 'this box');
    const nodes = [title];
    const w = wordsLine(fp);
    if (w) nodes.push(w);
    ui.actions(nodes);
  }
  function showTtkMismatch(handle) {
    ui.raise();
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px;color:#f1857c;font-size:22px';
    title.textContent = 'This app trusted a different key for ' + (handle || 'this box');
    const msg = document.createElement('div');
    msg.style.cssText = 'color:#ababab;max-width:340px;margin:0 auto;font-size:14px';
    msg.textContent = 'Nothing was changed, and this page will not connect. Open Settings and choose Forget this box if this browser should stop trusting the key it has.';
    ui.actions([title, msg]);
  }
  function showTtkRefused(info) {
    ui.raise();
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px;color:#f1857c;font-size:20px';
    title.textContent = 'This key is not the one your box printed';
    const msg = document.createElement('div');
    msg.style.cssText = 'color:#ababab;max-width:340px;margin:0 auto;font-size:14px';
    msg.textContent = 'The link named a different fingerprint from the key that answered. Nothing was pinned.';
    const nodes = [title, msg];
    const w = wordsLine(info && info.fp);
    if (w) nodes.push(w);
    ui.actions(nodes);
  }
  function showVerifyWords(handle, fp) {
    ui.raise();
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:8px;font-size:20px';
    title.textContent = handle ? ('Verify ' + handle) : 'Verify this box';
    const note = document.createElement('div');
    note.style.cssText = 'color:#ababab;max-width:340px;margin:0 auto 8px;font-size:13px';
    note.textContent = 'These are the words of the key this app has pinned. Compare them with termtether identity on the box, then continue.';
    const nodes = [title, note];
    const w = wordsLine(fp);
    if (w) nodes.push(w);
    const fpEl = document.createElement('div');
    fpEl.style.cssText = 'font-size:11px;color:#8e918f;word-break:break-all;max-width:280px;margin:0 auto';
    fpEl.textContent = fp || '(no fingerprint)';
    nodes.push(fpEl);
    return new Promise((res) => {
      nodes.push(ui.btn('Continue', () => res()));
      ui.actions(nodes);
    });
  }
  // Before the offer. A #ttk= link with a pin compares the link to the PINNED key and either shows
  // the match screen or stops. #ttv=1 shows that pin's words and waits. Neither path writes the pin.
  async function ttkBeforeConnect(handle) {
    let pin = '';
    try { pin = localStorage.getItem(ttBoxKey(handle)) || ''; } catch (e) {}
    if (_ttTtk && pin) {
      const fp = await fpOfStoredKey(pin);
      if (fp && fp === 'SHA256:' + _ttTtk) {
        showTtkMatch(handle, fp);
        await new Promise((r) => setTimeout(r, 2000));
        return 'go';
      }
      showTtkMismatch(handle);
      return 'stop';
    }
    if (_ttVerify && pin) {
      const fp = await fpOfStoredKey(pin);
      if (!fp) { showTtkMismatch(handle); return 'stop'; }
      await showVerifyWords(handle, fp);
      return 'go';
    }
    if (_ttVerify && !pin) {
      ui.raise();
      const title = document.createElement('div');
      title.style.cssText = 'font-weight:700;margin-bottom:8px';
      title.textContent = 'No key is pinned for ' + (handle || 'this box') + ' yet';
      const msg = document.createElement('div');
      msg.style.cssText = 'color:#ababab;max-width:340px;margin:0 auto;font-size:14px';
      msg.textContent = 'The next screen is the usual Trust check. termtether identity --pair can pin the key before that.';
      await new Promise((res) => { ui.actions([title, msg, ui.btn('Continue', () => res())]); });
      return 'go';
    }
    return 'go';
  }

  async function main() {
    // Two modes, one file. See the per-box origin block at the top.
    if (!ttOnBoxOrigin()) return kernel();

    // On the box origin, confirm this origin is genuinely THIS handle's before touching any storage.
    //
    // Without this check a handle switcher inside the frame could navigate box A's origin to
    // `/<handleB>`, which would run box B's session — and write box B's tokens — inside box A's
    // storage. That is the shared-origin problem reconstructed one level down. The check makes that fail closed
    // instead: a frame may only ever serve the handle its own label was minted for.
    // Asked before anything awaits: the worker's record of what it served this document is memory only.
    const boot = bootFromCache();
    const _handle = ttHandle();
    if (!_handle) { ui.raise(); ui.fail('No handle in this URL'); return; }
    // With no network the lookup below cannot answer. What stands in for it is this handle's attested bundle mark
    // (offlineHash): only a load that passed the lookup on this origin writes it, for this person and this box's key.
    // `away` (why) then opens that bundle or the card, never a connect from here. The bundle's tunnel links as on any
    // reconnect, to the key pinned here.
    let away = '';
    const noNet = async (why) => { if (offlineHash(await boot.late)) away = why; return !!away; };
    const cantConfirm = (m) => {
      ui.raise();
      ui.fail('Could not confirm this box\'s origin (' + m + ')', null, () => lookupProbe(_handle));
      try { ui.diag({ err: m.slice(0, 80) }); } catch (er) {}
    };
    try {
      if (!(navigator.onLine === false && await noNet('offline'))) {
        const mine = await resolveOrigin(_handle);
        if ('sec-' + mine !== ttOriginLabel()) throw new Error('origin-mismatch');
      }
    } catch (e) {
      const m = String((e && e.message) || e);
      if (m === 'origin-mismatch') {
        ui.raise();
        // Verified above: this document's label is not the handle's. No storage write, and no
        // navigation to the looked-up label. The kernel (or a top-level open of sh.<base>/<handle>)
        // resolves it again. The loop guard stops a reload that would land back on this same page.
        const auto = rekeyLoopAllows(Date.now());
        ui.fail(auto
          ? 'This box was re-keyed, so this page is leaving to sign in again.'
          : 'This address belongs to a different box — open ' + _handle + ' from sh.' + ttBase() + '/' + _handle);
        if (auto) leaveForKernel(_handle);
        try { ui.diag({ err: 'origin-mismatch' }); } catch (er) {}
        return;
      }
      // Only a lookup nothing answered (a rejected fetch) counts as no network. Any answer, or part of one, does not.
      if (!(e && e.noAnswer === true && await noNet(m))) { cantConfirm(m); return; }
    }
    // Confirmed this origin is for _handle — only now remember it (write ordering).
    try { if (!away) localStorage.setItem('tt_handle', _handle); } catch (e) {}
    // For the box-served multibox-frame.js, which reports this frame's state to the kernel's strip: does
    // this browser still hold a sign-in to this box? A parked frame that went live hours ago re-dials on
    // the raise, so a green pill must not outlive the token. A yes/no only; never the token.
    try {
      Object.defineProperty(window, '__ttHoldsSignIn', {
        value: () => !idHost() || (!accountRefused(Date.now()) && !!accessToken()), configurable: false, writable: false,
      });
    } catch (e) {}
    // Claim this window's cid and its liveness lease now, so a window duplicated while this
    // one is still at the card or the Trust prompt already sees it live.
    try { ttTabCidInstall(); } catch (e) {}

    // Bounded at the call site as well as inside: this await is the last statement before the try that
    // guards the connect, so anything unbounded here stalls main() with no error path at all.
    // A box last open on a part's UI may open it at once (earlyOpen): no cached card flashes first. It comes on a no.
    const early = !!(navigator.onLine !== false && !away && offlineHash(await boot.soon));
    if (!early) await paintRace(paintCachedCard(), PAINT_BUDGET_MS);
    // A kernel frame in the back does not connect — no peer, no `term`, nothing
    // streaming while covered. It keeps its painted card and waits for the raise (the bridge was armed
    // synchronously at load, below).
    await ttUntilFront();
    if (await ttkBeforeConnect(_handle) === 'stop') { ttTellKernel('needs-trust'); return; }
    ui.set('Connecting...');
    try { if (document.getElementById('termtethercard')) ui.hide(); } catch (e) {}
    if (!window.__TT_SIGNAL_HOST) { ui.raise(); ui.fail('Missing signal host (stub did not boot)'); return; }
    let trusted = false, servedP = null, connected = false;
    try {
      // Don't block the offer on hashing this file - a hung fetch would leave the client on Connecting
      // forever.
      //
      // FAIL-OPEN: selfSha() re-fetches the script URL and hashes the RESPONSE, so this pin attests
      // what the CDN served a moment ago, not what the browser executed. Two further defects live in
      // these seven lines: the gate is never reached when openCtrl() throws, and the inner catch
      // swallows a failed re-fetch and loads anyway. Both are codified in bootstrap.test.mjs as
      // intended behaviour.
      //
      // Closing it is a three-way trade (delete it / SRI chained to the signed agent / keep TOFU and
      // fail closed) with a connect-latency and residual-risk cost; this code does not pick one. What the
      // per-box origin DOES limit is the blast radius: `tt_bootpin:` lives at a per-box origin, so a pin
      // poisoned by one box cannot affect another.
      //
      // That gap is what the trusted boot cache closes: when the worker served THIS document from the cache,
      // bootGate() decides with the box and the lines below never run.
      trusted = await boot.soon;
      // The device says it is offline: no connect to wait out first.
      if ((away || navigator.onLine === false) && await openOffline(await boot.late)) { try { ui.hide(); } catch (er) {} ttTellKernel('down'); return; }
      if (away) { ttTellKernel('down'); cantConfirm(away); return; }
      const pin = localStorage.getItem(ttBootPinKey()) || '';
      servedP = trusted ? bootServed() : null;
      if (await earlyOpen(trusted, servedP)) { try { ui.hide(); } catch (er) {} return; }
      if (early) await paintRace(paintCachedCard(), PAINT_BUDGET_MS);
      const sess = await openCtrl();
      connected = true;   // past here a failure is not "the box cannot be reached": nothing opens offline
      if (trusted) {
        if (!(await bootGate(sess, servedP))) return;
      } else {
        try {
          const sha = await selfSha();
          if (pin && sha && pin !== sha) { showBootChanged(sha, pin); return; }
          if (sha && !pin) localStorage.setItem(ttBootPinKey(), sha);
          if (sha) bootAdoptRunning(sha);   // not awaited: it must never delay the app
        } catch (e) {}
      }
      await loadApp(sess);
    } catch (e) {
      const m = String((e && e.message) || e);
      if (m === 'sign-in' || m === 'no-relay' || m === 'trust' || m === 'gist') { ttTellKernel(m === 'trust' ? 'needs-trust' : (m === 'gist' ? 'down' : 'needs-signin')); return; }
      if (m === 'no-route') { if (!connected && await openOffline(await boot.late)) ui.hide(); ttTellKernel('down'); return; }   // the card is up, and it is not a sign-in
      if (trusted && await bootStaleCard(servedP, m)) { ttTellKernel('needs-trust'); return; }
      // Only a connect that failed on the network (NET_FAIL, an allow-list) may open a part's UI offline: never a
      // failure of the box's identity, an answer the box or infra gave, or anything after the connect.
      if (!connected && NET_FAIL[m] && await openOffline(await boot.late)) { try { ui.hide(); } catch (er) {} ttTellKernel('down'); return; }
      ttTellKernel('down');
      ui.raise();
      try { ui.diag({ err: m.slice(0, 80) }); } catch (er) {}
      // SAFETY: No button here drops the trusted copy. This card is reachable by anything that can fail an
      // offer (infra included), so a way out of the trusted copy from here would be a way past the box. The
      // one exception is bootStaleCard above: the manual card, with the hashes, and only the owner's Trust.
      if (m === 'pin-refused') {
        ui.fail('Your box refused this connection: the page infra is serving is not in its signed pin set. Run `termtether doctor` on the box.');
        return;
      }
      ui.fail('Could not reach your box (' + m + ')', null, aliveProbe);
    }
  }
  armFgBridge();   // synchronously, before main() and before any await
  armLaunchCapture();   // locator only: snapshot ?ttapp/?ttlna before main() awaits
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
  else main();
})();
