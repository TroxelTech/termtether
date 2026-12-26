(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.compose) return;
  let _tb, SpeechRec, aiFix, clearFix, dictate, kbInset, ownerOnlyEl, quiet, refocus, sendSubmit, stopRec,
    summonKeyboard, toast;
  P.compose = (api) => {
    _tb = api;
    ({
      SpeechRec, aiFix, clearFix, dictate, kbInset, ownerOnlyEl, quiet, refocus, sendSubmit, stopRec, summonKeyboard,
      toast,
    } = api);
    setTimeout(() => { const S = window.__ttInputSheet; if (S && typeof S.target === 'function') paneTarget(S.target); }, 0);
    return { dockCompose, hintRestorableDraft, pruneStaleDrafts, saveDraft, showCompose, showTalk };
  };

  const DRAFT_TAB_KEY = 'termtetherTabDraft';
  function draftKey() { return 'termtetherDraft:' + (_tb._myWs || 'main'); }
  function loadDraft() {
    try { const t = sessionStorage.getItem(DRAFT_TAB_KEY); if (t) return t; } catch (e) { quiet(e); }
    try { return localStorage.getItem(draftKey()) || ''; } catch (e) { return ''; }
  }
  function saveDraft(v) {
    try { if (v) sessionStorage.setItem(DRAFT_TAB_KEY, v); else sessionStorage.removeItem(DRAFT_TAB_KEY); } catch (e) { quiet(e); }
    try { localStorage.setItem(draftKey(), v || ''); } catch (e) { quiet(e); }
  }
  function hintRestorableDraft() {
    let d = '';
    try { d = loadDraft(); } catch (e) { return; }
    if (d) toast('Draft saved — tap ⌨ Type to finish it', 2600);
  }
  const LAST_SENT_KEY = 'termtetherTabLastSent';
  const LAST_SENT_TTL_MS = 5 * 60 * 1000;
  function lastSentRecord(text, ws, now) { return JSON.stringify({ t: text, ws: ws || 'main', at: now }); }
  function restorableLastSent(raw, ws, now) {
    if (typeof raw !== 'string' || !raw) return '';
    let r = null;
    try { r = JSON.parse(raw); } catch (e) { return ''; }
    if (!r || typeof r.t !== 'string' || !r.t || typeof r.at !== 'number' || !isFinite(r.at)) return '';
    if (r.ws !== (ws || 'main')) return '';
    const age = now - r.at;
    return age >= 0 && age <= LAST_SENT_TTL_MS ? r.t : '';
  }
  function saveLastSent(v) {
    if (!v) return;
    try { sessionStorage.setItem(LAST_SENT_KEY, lastSentRecord(v, _tb._myWs, Date.now())); } catch (e) { quiet(e); }
  }
  function loadLastSent() {
    let raw = null;
    try { raw = sessionStorage.getItem(LAST_SENT_KEY); } catch (e) { return ''; }
    return restorableLastSent(raw, _tb._myWs, Date.now());
  }
  function clearLastSent() { try { sessionStorage.removeItem(LAST_SENT_KEY); } catch (e) { quiet(e); } }
  const DRAFT_PREFIX = 'termtetherDraft:';
  function staleDraftKeys(keys, sessions, myWs) {
    if (!Array.isArray(sessions) || !sessions.length) return [];
    if (!Array.isArray(keys)) return [];
    const live = sessions.filter((s) => typeof s === 'string' && s);
    if (!live.length) return [];
    const mine = myWs || 'main';
    return keys.filter((k) => {
      if (typeof k !== 'string' || k.indexOf(DRAFT_PREFIX) !== 0) return false;
      const ws = k.slice(DRAFT_PREFIX.length);
      if (!ws || ws === mine) return false;
      return live.indexOf(ws) < 0;
    });
  }
  function pruneStaleDrafts(sessions) {
    if (!Array.isArray(sessions) || !sessions.length) return 0;
    let keys = [];
    try { for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i)); } catch (e) { return 0; }
    let dead = [];
    try { dead = staleDraftKeys(keys, sessions, _tb._myWs); } catch (e) { return 0; }
    let n = 0;
    dead.forEach((k) => { try { localStorage.removeItem(k); n++; } catch (e) { quiet(e); } });
    return n;
  }
  function closeCompose() {
    stopRec();
    const el = document.getElementById('termtethercompose');
    if (el) {
      const vv = window.visualViewport;
      if (vv && el._place) { vv.removeEventListener('resize', el._place); vv.removeEventListener('scroll', el._place); }
      if (el._place) window.removeEventListener('tt-kb', el._place);
      if (el._unplace) el._unplace();
      el.remove();
    }
    try { document.documentElement.classList.remove('tt-compose'); } catch (e) { quiet(e); }
    composeEv();
    const tbar = document.getElementById('termtetherbar'); if (tbar) tbar.style.display = '';
    setTimeout(() => { try { if (_tb._reserveBar) _tb._reserveBar('sheet'); } catch (e) { quiet(e); } }, 0);
  }
  function onBtnTap(el, fn) {
    let done = false;
    el.addEventListener('touchstart', (e) => { e.preventDefault(); }, { passive: false });
    el.addEventListener('touchend', (e) => { e.preventDefault(); if (done) return; done = true; setTimeout(() => { done = false; }, 350); fn(); });
    el.addEventListener('click', (e) => { e.preventDefault(); if (done) return; fn(); });
  }
  function dismissCompose(ta) {
    saveDraft(ta.value); closeCompose(); refocus();
  }
  function clearCompose(ta, fixBtn) {
    ta.value = ''; saveDraft('');
    if (fixBtn) clearFix(fixBtn, ta);
    try { ta.focus(); } catch (e) { quiet(e); }
  }
  function wireCompose(ta, ui) {
    const mk = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'c7cbtn ' + (cls || ''); b.style.minHeight = '44px'; b.textContent = label; onBtnTap(b, fn); return b; };
    ta.value = loadDraft();
    ta.addEventListener('input', () => saveDraft(ta.value));
    const send = () => {
      const v = ta.value.replace(/\s+$/, '');
      if (!v) { saveDraft(''); closeCompose(); refocus(); return; }
      closeCompose(); refocus();
      sendSubmit(v, (ok) => {
        if (ok) { saveLastSent(v); saveDraft(''); return; }
        toast('Not connected — your text is saved');
      });
    };
    const lastSent = loadLastSent();
    if (lastSent) {
      const restoreBtn = mk('Prev', 'c7cprev', () => {
        if (ta.value.trim()) { toast('Clear the box first to restore your last send'); return; }
        ta.value = lastSent; saveDraft(ta.value); clearLastSent(); restoreBtn.remove();
        try { ta.focus(); const n = ta.value.length; ta.setSelectionRange(n, n); } catch (e) { quiet(e); }
        try { ta.dispatchEvent(new Event('input')); } catch (e) { quiet(e); }
      });
      ui.bar.appendChild(restoreBtn);
    }
    let fixBtn;
    fixBtn = ownerOnlyEl(mk('Fix spelling', '', () => aiFix(ta, fixBtn)), 'aiFix'); ui.bar.appendChild(fixBtn);
    ui.bar.appendChild(mk('Esc', '', () => { saveDraft(ta.value); closeCompose(); refocus(); }));
    ui.bar.appendChild(mk('Send →', 'c7csend', send));
    return { fixBtn: fixBtn };
  }
  function saveMode(m) {
    try { localStorage.setItem('termtetherComposeMode', m); } catch (e) { quiet(e); }
    composeEv();
  }
  function composeEv() { try { window.dispatchEvent(new Event('tt-compose-mode')); } catch (e) { quiet(e); } }
  let _tgt = null;
  function paneTarget(done) {
    const V = window.__ttVoiceCall, load = V && V.w;
    if (typeof load !== 'function') return;
    if (!_tgt) _tgt = load().then((d) => { _tgt = null; return d; }, (e) => { _tgt = null; throw e; });
    _tgt.then((d) => {
      let ws = '';
      try { ws = sessionStorage.getItem('termtetherTabWs') || ''; } catch (e) { quiet(e); }
      ws = ws || (d && d.current) || '';
      const w = ((d && d.windows) || []).find((x) => x && x.session === ws && x.active === true);
      if (w) done(w.run === 'agent' ? 'agent' : 'none');
    }).catch(quiet);
  }
  function composeHost(o) {
    return {
      target: paneTarget,
      restored: !!(o && o.restored), onMode: saveMode,
      keep: document.documentElement.classList.contains('tt-desk'), toast: toast, cid: () => _tb._cid, saveDraft: saveDraft,
      canDictate: () => !!SpeechRec, dictate: dictate, stopRec: stopRec, isRec: () => _tb._recing,
      dismiss: dismissCompose, clear: clearCompose, wire: wireCompose,
      toTerminal: (ta) => { saveDraft(ta.value); closeCompose(); summonKeyboard(); },
    };
  }
  function rowHeights(bar) {
    if (!bar || !bar.querySelectorAll) return [];
    const rows = bar.querySelectorAll('.c7row');
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      let h = 0;
      try { h = rows[i].offsetHeight || 0; } catch (e) { quiet(e); }
      out.push(h);
    }
    return out;
  }
  function composeCapPx(heights) {
    if (!heights || !heights.length) return 0;
    let h = 0;
    for (let i = 0; i < heights.length; i++) {
      const n = +heights[i];
      if (n > 0) h += n;
    }
    return Math.round(h);
  }
  const REFIT_SETTLE_MS = 90;
  let _dock = null;
  function dockCompose(o) {
    const S = window.__ttInputSheet;
    if (!S || typeof S.docked !== 'function') return null;
    const sheet = S.docked();
    let fix = null, send = null, after = null;
    const go = () => { if (sheet.tray) sheet.tray(false); if (_tb._recing) { after = o.same(); stopRec(); } else o.send(); };
    const hear = (u, f, b, s) => dictate(u, (t) => { f(t); const ok = after; after = null; if (ok && ok()) o.send(); }, b, s);
    let ta = null;
    const wrap = sheet.mount('type', {
      into: o.into, toast: toast, saveDraft: o.save, same: o.same, voice: o.voice, send: go,
      canDictate: () => !!SpeechRec, dictate: hear, stopRec: stopRec, isRec: () => _tb._recing,
      clear: (el) => { el.value = ''; o.save(); clearFix(fix, el); try { el.focus(); } catch (e) { quiet(e); } },
      wire: (el, ui) => {
        ta = el;
        fix = ownerOnlyEl(ui.mk('Fix spelling', 'c7cfix', () => aiFix(el, fix, o.save, o.same())), 'aiFix');
        send = ui.mk('Send →', 'c7csend', go);
        ui.bar.appendChild(fix); ui.bar.appendChild(send);
      },
    });
    if (sheet.tile) sheet.tile('Files', 'c7cfiles', 'folder', () => _tb.browseFiles(''), true);
    const layer = wrap.closest('.ttui');
    const gone = layer && new MutationObserver(() => { if (layer.hidden) sheet.stop(); keys(); });
    if (gone) gone.observe(layer, { attributes: true, attributeFilter: ['hidden'] });
    const root = document.documentElement, vv = window.visualViewport, KB_MIN = 80;
    let kbUp = false, tall = 0, tallW = 0, armed = false;
    const keys = () => {
      const H = window.innerHeight, W = window.innerWidth, a = document.activeElement, mine = wrap.contains(a);
      tall = W !== tallW || !mine || !armed ? H : Math.max(tall, H); tallW = W;
      const up = Math.max(kbInset(), vv ? H - vv.height * (vv.scale || 1) : 0, tall - H || 0) > KB_MIN;
      if (kbUp && !up) { armed = false; if (a === ta && !ta.value) ta.blur(); }
      kbUp = up;
      const on = up && wrap.isConnected && !!layer && !layer.hidden && mine;
      if (root.classList.contains('tt-dockkb') === on) return;
      root.classList.toggle('tt-dockkb', on);
      window.dispatchEvent(new Event('tt-kb'));
    };
    const soon = () => setTimeout(keys, 0), arm = () => { armed = true; soon(); };
    const listen = (f) => { wrap[f]('focusin', arm); wrap[f]('pointerdown', arm); wrap[f]('focusout', soon); window[f]('tt-kb', keys); if (vv) vv[f]('resize', keys); };
    listen('addEventListener');
    const me = _dock = {
      ta, send, stop: sheet.stop,
      tile: (...a) => (sheet.tile ? sheet.tile(...a) : null), tray: (open) => (sheet.tray ? sheet.tray(open) : false),
      swap: () => { clearFix(fix, ta); sheet.swap(); },
      open: (mode) => {
        const l = wrap.closest('.ttui');
        if (!wrap.isConnected || !l || l.hidden) return false;
        const up = o.up();
        if (up !== true) { if (up !== '') toast(up || 'Pick a chat first'); }
        else if (mode === 'talk' && !SpeechRec) { sheet.setMode('type'); toast('Use the mic on your keyboard'); }
        else sheet.setMode(mode);
        return true;
      },
      drop: () => { sheet.stop(); if (gone) gone.disconnect(); listen('removeEventListener'); root.classList.remove('tt-dockkb'); if (_dock === me) _dock = null; },
    };
    return me;
  }
  function openInput(mode, o) {
    if (_dock && _dock.open(mode)) return;
    const sheet = window.__ttInputSheet;
    const existing = document.getElementById('termtethercompose');
    if (existing) { if (sheet && sheet.setMode) sheet.setMode(mode); return; }
    if (!sheet || typeof sheet.mount !== 'function') {
      if (mode === 'talk') toast('Voice is not available in this window');
      return;
    }
    const wrap = sheet.mount(mode, composeHost(o));
    composeEv();
    const root = document.documentElement;
    const desk = !!(root && root.classList && root.classList.contains('tt-desk'));
    if (!desk) {
      try { root.classList.add('tt-compose'); } catch (e) { quiet(e); }
      const bar0 = document.getElementById('termtetherbar');
      const cap = composeCapPx(rowHeights(bar0));
      if (cap > 0) {
        wrap.style.maxHeight = cap + 'px';
        try { wrap.style.setProperty('--tt-compose-cap', cap + 'px'); } catch (e) { quiet(e); }
      }
      try {
        const ta0 = wrap.querySelector && wrap.querySelector('textarea');
        if (ta0) ta0.dispatchEvent(new Event('input'));
      } catch (e) { quiet(e); }
    }
    const vv = window.visualViewport;
    let _pl = 0, _fitB = null, _fitT = 0;
    const fitKey = () => wrap.style.bottom + '/' + (vv ? vv.height : window.innerHeight);
    const settle = () => {
      _fitT = 0;
      if (fitKey() === _fitB) return;
      _fitB = fitKey();
      try { if (sheet.refit) sheet.refit(); } catch (e) { quiet(e); }
    };
    const doPlace = () => {
      _pl = 0;
      const bar = document.getElementById('termtetherbar');
      let extra = 0;
      const onDesk = !!(root && root.classList && root.classList.contains('tt-desk'));
      try {
        if (onDesk && bar && bar.style.display !== 'none' && bar.getBoundingClientRect) {
          const r = bar.getBoundingClientRect();
          if (r.height > 0 && r.bottom > 0) extra = Math.round(r.height);
        }
      } catch (e) { quiet(e); }
      wrap.style.bottom = (kbInset() + extra) + 'px';
      if (fitKey() !== _fitB) {
        if (_fitT) clearTimeout(_fitT);
        _fitT = setTimeout(settle, REFIT_SETTLE_MS);
      }
    };
    const place = () => { if (!_pl) _pl = requestAnimationFrame(doPlace); };
    wrap._place = place;
    wrap._unplace = () => { if (_fitT) clearTimeout(_fitT); _fitT = 0; };
    if (vv) { vv.addEventListener('resize', place); vv.addEventListener('scroll', place); }
    window.addEventListener('tt-kb', place);
    place();
    [150, 350, 600].forEach((t) => setTimeout(place, t));
  }
  function showCompose() { openInput('type'); }
  function showTalk(o) { openInput('talk', o); }
})();
