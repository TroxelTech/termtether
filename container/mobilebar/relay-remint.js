(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__ttRelayRemint) return;

  const MIN_GAP_MS = 60 * 1000;
  const SIGNIN_GRACE_MS = 60 * 60 * 1000;
  const FETCH_MS = 6000;
  const MAX_AHEAD_S = 8 * 24 * 3600;
  const SKEW_S = 30;
  const CAP_RE = /^(\d{9,11})\.([A-Za-z0-9_-]{16,128})$/;
  const HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

  function validCap(c, nowMs) {
    const m = CAP_RE.exec(typeof c === 'string' ? c : '');
    if (!m) return '';
    const exp = Number(m[1]), now = nowMs / 1000;
    if (!(exp > now + SKEW_S) || exp > now + MAX_AHEAD_S) return '';
    return c;
  }
  function capFromBody(body, nowMs) {
    if (!body || typeof body !== 'object' || body.ok !== true) return '';
    return validCap(body.relayCap, nowMs);
  }
  function mintUrl(idHost) {
    const h = String(idHost || '');
    return HOST_RE.test(h) ? 'https://' + h.toLowerCase() + '/relay-token' : '';
  }
  function plan(rec, nowMs) {
    const at = rec && Number(rec.at);
    if (!at || nowMs < at || nowMs - at >= MIN_GAP_MS) return 'remint';
    return rec.ok ? 'stun' : onFail(rec, nowMs);
  }
  function onFail(rec, nowMs) {
    const s = rec && Number(rec.signinAt);
    return (s && nowMs >= s && nowMs - s < SIGNIN_GRACE_MS) ? 'stun' : 'signin';
  }

  const _mem = {};
  const _key = () => {
    let h = '';
    try { const k = window.__ttKeys; h = (k && typeof k.handle === 'function' && k.handle()) || ''; } catch (e) {}
    return 'tt_relay_mint:' + (h || '?');
  };
  function load() {
    const k = _key();
    try { const v = JSON.parse(window.sessionStorage.getItem(k) || 'null'); if (v && typeof v === 'object') return v; } catch (e) {}
    return _mem[k] || {};
  }
  function save(rec) {
    const k = _key();
    _mem[k] = rec;
    try { window.sessionStorage.setItem(k, JSON.stringify(rec)); } catch (e) {}
  }

  function note(state, text) {
    const pe = popupErr(load().popupErr);
    if (pe) text += ' (popup: ' + pe + ')';
    try { window.__ttDiag = Object.assign(window.__ttDiag || {}, { relayCapText: text, relayCapState: state }); } catch (e) {}
  }

  const offline = () => { try { return window.navigator && window.navigator.onLine === false; } catch (e) { return false; } };

  async function fetchCap(idHost, deps) {
    const url = mintUrl(idHost);
    if (!url) return '';
    const f = (deps && deps.fetch) || window.fetch;
    const now = (deps && deps.now) || Date.now;
    try {
      const opts = { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' };
      try { if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) opts.signal = AbortSignal.timeout(FETCH_MS); } catch (e) {}
      const r = await f(url, opts);
      if (!r || !r.ok) return '';
      return capFromBody(await r.json(), now());
    } catch (e) { return ''; }
  }

  const popupErr = (v) => (typeof v === 'string' && /^relay-token-[a-z0-9-]{1,32}$/.test(v) ? v : '');
  async function remint(o) {
    if (o.why === 'signin') save(Object.assign({}, load(), { popupErr: popupErr(o.popupError) }));
    const now = (o.deps && o.deps.now) || Date.now;
    const rec = load();
    const step = o.why === 'signin' ? 'remint' : plan(rec, now());
    if (step === 'stun') {
      if (rec.ok) note('rejected', 'refused after re-mint → STUN only');
      else note('unavailable', 'unavailable after sign-in → STUN only');
      return { cap: '', next: 'stun' };
    }
    if (step === 'signin') { note('refresh-failed', 'refresh failed → sign-in'); return { cap: '', next: 'signin' }; }
    if (offline()) { note('offline', 'offline → retrying'); return { cap: '', next: 'retry' }; }
    const cap = await fetchCap(o.idHost, o.deps);
    const after = Object.assign({}, rec, { at: now(), ok: !!cap });
    if (o.why === 'signin') after.signinAt = now();
    else if (cap) delete after.popupErr;
    save(after);
    if (cap) {
      try { (o.storage || window.localStorage).setItem(o.storeKey, cap); } catch (e) {}
      note('reminted', 're-minted');
      return { cap, next: 'use' };
    }
    const next = onFail(after, now());
    if (next === 'signin') note('refresh-failed', 'refresh failed → sign-in');
    else note('unavailable', 'unavailable after sign-in → STUN only');
    return { cap: '', next };
  }

  window.__ttRelayRemint = { remint, note };
  window.__ttRelayRemintCore = { popupErr, validCap, capFromBody, mintUrl, plan, onFail, fetchCap, MIN_GAP_MS, SIGNIN_GRACE_MS, MAX_AHEAD_S };
})();
