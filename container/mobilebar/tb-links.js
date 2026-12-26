(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.links) return;
  let _tb, CHROME_SEL, closeSheet, dlUrl, endSelectMode, hookSheetKeyboard, isWebLinkHit, onTap, quiet,
    raiseKeyboardForGesture, refocus, send, toast, ttXferCap;
  P.links = (api) => {
    _tb = api;
    ({
      CHROME_SEL, closeSheet, dlUrl, endSelectMode, hookSheetKeyboard, isWebLinkHit, onTap, quiet,
      raiseKeyboardForGesture, refocus, send, toast, ttXferCap,
    } = api);
    const _paths = window.__ttPathOpen ? window.__ttPathOpen.init({
      cellAt: cellAt, toast: toast, dlUrl: dlUrl, cid: () => _tb._cid, xferCap: ttXferCap,
      refocus: refocus, closeSheet: closeSheet,
      loadPane: () => _tb.loadPathPane(), paneFailed: (e, retry) => _tb.lazyFailed('the preview', e, retry),
      showHidden: () => _tb._showHidden,
    }) : null;

    (function hookSwipeScroll() {
      if (!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)) return;
      function scrollSequence(count, cell) {
        const n = count | 0;
        if (!n || !/^\d{1,4};\d{1,4}$/.test(String(cell))) return '';
        const ev = '\x1b[<' + (n > 0 ? 64 : 65) + ';' + cell + 'M';
        return ev.repeat(n > 0 ? n : -n);
      }
      function pairRttMs(stats) {
        if (!stats || typeof stats.forEach !== 'function') return null;
        let sel = null, ms = null;
        stats.forEach((r) => { if (r && r.type === 'transport' && r.selectedCandidatePairId) sel = r.selectedCandidatePairId; });
        stats.forEach((r) => {
          if (!r || r.type !== 'candidate-pair') return;
          const on = sel ? r.id === sel : !!(r.selected || (r.nominated && r.state === 'succeeded'));
          if (!on) return;
          const t = r.currentRoundTripTime;
          if (typeof t === 'number' && t >= 0 && t < 60) ms = Math.round(t * 1000);
        });
        return ms;
      }
      let _scrollRtt = 0, _scrollSample = 0;
      const SCROLL_SLOW_MS = 200;
      function scrollRttMs() {
        try { const o = window.__ttScrollRtt; if (typeof o === 'number' && o >= 0 && o < 60000) return o; } catch (e) { quiet(e); }
        return _scrollRtt;
      }
      function sampleScrollRtt() {
        let pc = null;
        try { pc = window.__termtetherSock && window.__termtetherSock._pc; } catch (e) { quiet(e); }
        if (!pc || typeof pc.getStats !== 'function') return;
        let p = null;
        try { p = pc.getStats(); } catch (e) { return; }
        const gen = ++_scrollSample, sampled = pc;
        Promise.resolve(p).then((s) => {
          if (gen !== _scrollSample) return;
          let cur = null;
          try { cur = window.__termtetherSock && window.__termtetherSock._pc; } catch (e) { quiet(e); }
          if (cur !== sampled) return;
          const ms = pairRttMs(s);
          if (ms != null) _scrollRtt = ms;
        }, quiet);
      }
      function scrollNudge(dy) {
        let el = null;
        try { el = document.getElementById('terminal-container'); } catch (e) { quiet(e); }
        if (!el || !el.style) return;
        if (!dy || scrollRttMs() < SCROLL_SLOW_MS) { if (!dy) el.style.transform = ''; return; }
        let y = dy | 0;
        if (y > 24) y = 24; else if (y < -24) y = -24;
        el.style.transform = 'translateY(' + y + 'px)';
      }
      function createScrollCoalescer(opts) {
        const sendFn = opts.send, now = opts.now, rtt = opts.rtt;
        const raf = opts.raf, caf = opts.caf, later = opts.later, sooner = opts.sooner;
        let pending = 0, cell = '', handle = 0, via = '';
        let sentAt = -1e15;
        function clearArm() {
          if (!handle) return;
          try { (via === 'raf' ? caf : sooner)(handle); } catch (e) { quiet(e); }
          handle = 0; via = '';
        }
        function arm(delay) {
          if (handle) return;
          if (delay > 0) { via = 'to'; handle = later(flush, delay); return; }
          via = 'raf';
          const id = raf(flush);
          if (!handle) handle = id;
        }
        function flush() {
          handle = 0; via = '';
          const wait = sentAt + Math.max(0, Number(rtt()) || 0) - now();
          if (pending && wait > 0) { arm(wait); return; }
          if (!pending) return;
          const n = pending, c = cell;
          pending = 0; cell = '';
          const seq = scrollSequence(n, c);
          if (!seq || sendFn(seq) === false) return;
          sentAt = now();
        }
        function note(steps, at) {
          const d = steps | 0;
          if (!d) return pending;
          if (!pending) cell = String(at || '');
          pending += d;
          if (!pending) { cell = ''; clearArm(); return 0; }
          if (!handle) arm(0);
          return pending;
        }
        return { note: note, flush: flush };
      }
      const scrollQ = createScrollCoalescer({
        send: send, now: function () { return Date.now(); }, rtt: scrollRttMs,
        raf: function (fn) {
          try { if (typeof window.requestAnimationFrame === 'function') return window.requestAnimationFrame(fn); } catch (e) { quiet(e); }
          try { if (typeof window.setTimeout === 'function') return window.setTimeout(fn, 0); } catch (e) { quiet(e); }
          fn(); return 0;
        },
        caf: function (id) { try { if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(id); } catch (e) { quiet(e); } },
        later: function (fn, ms) { try { if (typeof window.setTimeout === 'function') return window.setTimeout(fn, ms); } catch (e) { quiet(e); } return 0; },
        sooner: function (id) { try { window.clearTimeout(id); } catch (e) { quiet(e); } },
      });
      const STEP = 20;
      const ACTIVATE = 8;
      const NATURAL = true;
      const nav = window.navigator || {}, ua = String(nav.userAgent || '');
      const IOS_HOLD = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints || 0) > 1);
      const HOLD_MS = 500;
      let holdT = null, held = false, t0 = 0, hx = 0, hy = 0, hTarget = null;
      const unhold = () => { if (holdT) { try { window.clearTimeout(holdT); } catch (e) { quiet(e); } holdT = null; } };
      const fireHold = () => {
        unhold(); held = true;
        try { hTarget.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: hx, clientY: hy })); } catch (e) { quiet(e); }
      };
      let id = null, active = false, swallow = false, wasFocused = false, x0 = 0, y0 = 0, sx = 0, sy = 0, accum = 0;
      let scrollCell = '1;1';
      let selecting = false, lastCell = '';
      const helperTA = () => document.querySelector('.xterm-helper-textarea');
      const inputFocused = () => { const ta = helperTA(); return !!ta && document.activeElement === ta; };
      const blurInput = () => { try { const ta = helperTA(); if (ta) ta.blur(); } catch (e) { quiet(e); } };
      const holdKeyboardForScroll = () => {
        try { const ta = helperTA(); if (ta && document.activeElement === ta) ta.setAttribute('inputmode', 'none'); } catch (e) { quiet(e); }
      };
      let geom = null, geomBusy = false, geomGen = 0, geomSub = null;
      const tmuxMouse = (t) => !!(t && t.modes && t.modes.mouseTrackingMode && t.modes.mouseTrackingMode !== 'none');
      const askGeom = () => {
        try { if (!geomSub && _tb._store && _tb._store.onData) geomSub = _tb._store.onData(() => askGeom()); } catch (e) { quiet(e); }
        if (geomBusy || !tmuxMouse(window.term) || document.documentElement.classList.contains('ttro')) return;
        const my = ++geomGen, ac = typeof AbortController === 'function' ? new AbortController() : null;
        const done = (d) => { if (my !== geomGen) return; geomGen++; clearTimeout(to); geom = d; geomBusy = false; };
        const to = setTimeout(() => { try { if (ac) ac.abort(); } catch (e) { quiet(e); } done(null); }, 2000);
        geomBusy = true;
        fetch('/__termtether/tapgeom?cid=' + encodeURIComponent(_tb._cid || ''), { cache: 'no-store', signal: ac ? ac.signal : undefined })
          .then((r) => (r.ok ? r.json() : null)).then(done, (e) => { quiet(e); done(null); });
      };
      const tmuxTap = (x, y) => {
        const t = window.term;
        if (!tmuxMouse(t) || !t.buffer || !t.buffer.active) return false;
        const c = cellAt(x, y).split(';'), b = t.buffer.active;
        const yes = tmuxTapAt(geom, +c[0], +c[1], t.rows, { x: b.cursorX, y: b.baseY + b.cursorY - b.viewportY });
        if (yes) { geomGen++; geomBusy = false; geom = null; setTimeout(askGeom, 350); }
        return yes;
      };
      document.addEventListener('touchstart', (e) => {
        unhold(); held = false;
        scrollNudge(0);
        if (e.touches.length !== 1 || inUI(e.target)) { id = null; active = false; selecting = false; return; }
        const t = e.touches[0]; id = t.identifier; active = false; x0 = t.clientX; y0 = t.clientY; sx = t.clientX; sy = t.clientY; accum = 0;
        if (IOS_HOLD && !_tb._selectMode && e.target && e.target.dispatchEvent) {
          hx = t.clientX; hy = t.clientY; hTarget = e.target; t0 = Date.now();
          holdT = window.setTimeout(fireHold, HOLD_MS);
        }
        wasFocused = inputFocused();
        if (_paths && !_tb._selectMode) { try { _paths.prefetch(t.clientX, t.clientY, true); } catch (e2) { quiet(e2); } }
        if (_linkAsk && !_tb._selectMode) {
          try { const h = linkHitAt(t.clientX, t.clientY); if (h && !h.url && !h.osc && !isWebLinkHit(h)) _linkAsk.prefetch(h); } catch (e2) { quiet(e2); }
        }
        if (!_tb._selectMode) askGeom();
        if (_tb._selectMode) { selecting = true; blurInput(); lastCell = cellAt(t.clientX, t.clientY); send('\x1b[<0;' + lastCell + 'M'); }
      }, { capture: true, passive: true });
      document.addEventListener('touchmove', (e) => {
        if (id === null) return;
        let t = null; for (let i = 0; i < e.touches.length; i++) if (e.touches[i].identifier === id) t = e.touches[i];
        if (!t || held) return;
        if (selecting) { e.preventDefault(); e.stopPropagation(); const cell = cellAt(t.clientX, t.clientY); if (cell !== lastCell) { send('\x1b[<32;' + cell + 'M'); lastCell = cell; } return; }
        const dx = t.clientX - x0, dy = t.clientY - y0;
        if (holdT && (Math.abs(t.clientX - hx) >= 10 || Math.abs(t.clientY - hy) >= 10)) unhold();
        if (!active) {
          if (Math.abs(dx) > ACTIVATE && Math.abs(dx) >= Math.abs(dy)) { unhold(); id = null; return; }
          if (dy > 0 && dy >= Math.abs(dx) && e.cancelable !== false) e.preventDefault();
          if (Math.abs(dy) > ACTIVATE) { unhold(); active = true; y0 = t.clientY; accum = 0; scrollCell = cellAt(sx, sy); sampleScrollRtt(); if (!wasFocused) blurInput(); else holdKeyboardForScroll(); }
        }
        if (active) {
          e.preventDefault(); e.stopPropagation();
          accum += (t.clientY - y0); y0 = t.clientY;
          const downIsOlder = NATURAL;
          let down = 0, up = 0;
          while (accum >= STEP) { down++; accum -= STEP; }
          while (accum <= -STEP) { up++; accum += STEP; }
          const older = downIsOlder ? down - up : up - down;
          if (older) scrollQ.note(older, scrollCell);
          scrollNudge(t.clientY - sy);
        }
      }, { capture: true, passive: false });
      function end(e) {
        if (holdT && e.type === 'touchcancel' && Date.now() - t0 >= 350) fireHold();
        unhold();
        if (held) {
          held = false;
          try { e.preventDefault(); e.stopPropagation(); } catch (e2) { quiet(e2); }
          id = null; active = false; return;
        }
        if (selecting) {
          try { e.preventDefault(); e.stopPropagation(); } catch (e2) { quiet(e2); }
          const ch = e.changedTouches && e.changedTouches[0];
          const cell = ch ? cellAt(ch.clientX, ch.clientY) : lastCell;
          const moved = ch && (Math.abs(ch.clientX - x0) > 8 || Math.abs(ch.clientY - y0) > 8);
          send('\x1b[<0;' + cell + 'm');
          selecting = false; swallow = true; endSelectMode();
          if (!moved) toast('Select cancelled');
          id = null; active = false; return;
        }
        if (active) { try { e.preventDefault(); e.stopPropagation(); } catch (e2) { quiet(e2); } swallow = true; scrollNudge(0); if (!wasFocused) blurInput(); }
        else if (id !== null) {
          try {
            const ch = e.changedTouches && e.changedTouches[0];
            if (ch && !inUI(e.target) && Math.abs(ch.clientX - x0) < 10 && Math.abs(ch.clientY - y0) < 10) {
              let ctxAt = 0;
              try { ctxAt = window.__ttCtxMenuAt || 0; } catch (e) { quiet(e); }
              if (ctxAt && Date.now() - ctxAt < 1200) {
                e.preventDefault(); e.stopPropagation(); swallow = true;
                dropKeyboard();
                id = null; active = false; return;
              }
              const ph = _paths ? _paths.hitAt(ch.clientX, ch.clientY) : null;
              const hit = ph ? null : linkHitAt(ch.clientX, ch.clientY);
              if (ph) {
                e.preventDefault(); e.stopPropagation(); swallow = true;
                _paths.open(ph);
              } else if (hit && !isWebLinkHit(hit) && (_linkAsk && _linkAsk.answer(hit))) {
                e.preventDefault(); e.stopPropagation(); swallow = true;
                openLinkHit({ text: hit.text, col: hit.col, url: _linkAsk.answer(hit) });
              } else if (hit && !isWebLinkHit(hit)) {
                if (!tmuxTap(ch.clientX, ch.clientY)) raiseKeyboardForGesture(ch.clientY);
                const claim = oneShot();
                if (!_linkAsk || _linkAsk.answer(hit) === undefined) askLinkAfterTap(hit, claim);
                if (_paths && _paths.openLate) _paths.openLate(ch.clientX, ch.clientY, () => (claim() ? (dropKeyboard(), true) : false));
              } else if (hit) {
                e.preventDefault(); e.stopPropagation(); swallow = true;
                openLinkHit(hit);
              } else {
                if (!tmuxTap(ch.clientX, ch.clientY)) raiseKeyboardForGesture(ch.clientY);
                if (_paths && _paths.openLate) _paths.openLate(ch.clientX, ch.clientY, () => { dropKeyboard(); return true; });
              }
            }
          } catch (e2) { quiet(e2); }
        }
        id = null; active = false;
      }
      document.addEventListener('touchend', end, { capture: true, passive: false });

      document.addEventListener('touchcancel', end, { capture: true, passive: true });
      document.addEventListener('click', (e) => { if (swallow) { swallow = false; e.preventDefault(); e.stopPropagation(); } }, true);
    })();
    return {
      _paths, cellAt, clipText, dropKeyboard, inUI, linkHitAt, navigateLink, openLinkHit, oscLinkTarget, oscRangeText,
      safeOpenUrl,
    };
  };

  const URL_RUN = /(?:https?:\/\/|www\.)(?:[^\s"'`<>()[\]\u007b\u007d\u2500-\u257f]|\([^\s"'`<>()[\]\u007b\u007d\u2500-\u257f]*\))+/g;
  const MD_LINK = /\[[^\]]*\]\(((?:https?:\/\/|www\.)(?:[^()\s\u2500-\u257f]|\([^()\s\u2500-\u257f]*\))+)\)/g;
  const BOX_EDGE = /[\u2500-\u257f]/;
  const MD_WRAPPED = /\[[^\]]*\]\(((?:https?:\/\/|www\.)(?:[^()\s]|\([^()\s]*\)?)*)$/;
  const ROW_SCHEME = /https?:\/\/|www\.|\]\(https?/i;
  function safeOpenUrl(raw, opts) {
    let s = String(raw || '').trim();
    if (!(opts && opts.exact)) s = s.replace(/[.,;:!?]+$/, '');
    if (!s || /[\u0000-\u001f\s]/.test(s)) return '';
    if (/^www\./i.test(s)) s = 'https://' + s;
    let u;
    try { u = new URL(s); } catch (e) { return ''; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!/^https?:\/\//i.test(u.href)) return '';
    return u.href;
  }
  function linkTargetOnLine(line, col, opts) {
    const s = String(line || '').replace(/\s+$/, '');
    const i = col > 0 ? col - 1 : 0;
    if (!s || i < 0 || i >= s.length || s[i] === ' ') return null;
    for (const m of s.matchAll(MD_LINK)) {
      const a = m.index, b = a + m[0].length;
      if (i >= a && i < b) {
        const url = safeOpenUrl(m[1]);
        return url ? { url: url } : null;
      }
    }
    for (const m of s.matchAll(URL_RUN)) {
      const a = m.index, b = a + m[0].length;
      if (i < a || i >= b) continue;
      if (b >= s.length || BOX_EDGE.test(s[b])) return { ask: true };
      const url = safeOpenUrl(m[0]);
      return url ? { url: url } : null;
    }
    const wrapped = MD_WRAPPED.exec(s);
    if (wrapped && i >= wrapped.index) return { ask: true };
    let a = i, b = i;
    while (a > 0 && s[a - 1] !== ' ') a--;
    while (b < s.length - 1 && s[b + 1] !== ' ') b++;
    const token = s.slice(a, b + 1);
    if (!(/[:/.]/.test(token) && token.length > 3)) return null;
    if (opts && opts.requireScheme && !ROW_SCHEME.test(s)) return null;
    if (/javascript:|data:|file:|vbscript:/i.test(token) && !/https?:\/\/|www\./i.test(token)) return null;
    return { ask: true };
  }
  const OSC_URL_MAX = 2048;
  const FILE_TLD = /^(?:md|mdx|js|mjs|cjs|ts|tsx|jsx|json|sh|py|rb|rs|go|txt|yml|yaml|toml|lock|log|css|html|c|h|cc|cpp|java|kt|swift|sql|xml|csv|ini|conf|env|patch|diff|png|jpg|svg|pdf)$/i;
  function oscLinkTarget(uri) {
    if (String(uri || '').length > OSC_URL_MAX) return null;
    const url = safeOpenUrl(uri, { exact: true });
    return url ? { url: url, osc: true } : null;
  }
  function linkHost(url) {
    let h = '';
    try { h = new URL(String(url || '')).hostname.toLowerCase(); } catch (e) { return ''; }
    return h.replace(/\.$/, '').replace(/^www\./, '');
  }
  function labelHost(label) {
    let s = String(label || '').trim().replace(/^[<(["'`]+/, '').replace(/[>)\]"'`.,;:!?]+$/, '');
    if (!s || /\s/.test(s) || s.length > OSC_URL_MAX) return '';
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      const m = /^(?:www\.)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(\p{L}{2,}|xn--[a-z0-9-]+)(?::\d+)?(?:[/?#]|$)/iu.exec(s);
      if (!m) return '';
      if (!/^www\./i.test(s) && FILE_TLD.test(m[1])) return '';
      s = 'https://' + s;
    }
    return linkHost(s);
  }
  function oscLinkPlan(uri, label) {
    const t = oscLinkTarget(uri);
    if (!t) return null;
    const host = linkHost(t.url);
    const claimed = labelHost(label);
    return { url: t.url, host: host, labelHost: claimed, confirm: !!claimed && claimed !== host };
  }
  function clipText(s, n) {
    const v = String(s || '');
    return v.length > n ? v.slice(0, Math.max(0, n - 1)) + '…' : v;
  }
  function oscToastText(plan) {
    return 'Opening ' + clipText(plan.host, 64);
  }
  function oscConfirmText(plan) {
    return 'This link says ' + clipText(plan.labelHost, 64) + ' but goes to ' + clipText(plan.host, 64) + ' — Open?';
  }
  function inLinkRange(range, x, y) {
    if (!range || !range.start || !range.end) return false;
    const s = range.start, e = range.end;
    if (y < s.y || y > e.y) return false;
    if (y === s.y && x < s.x) return false;
    if (y === e.y && x > e.x) return false;
    return true;
  }
  function oscLinkAt(col, row) {
    const t = window.term; if (!t || !t.buffer || !t.buffer.active) return null;
    const b = t.buffer.active, y = b.viewportY + row;
    if (_tb._oscHover && inLinkRange(_tb._oscHover.range, col, y)) return _tb._oscHover.uri ? { uri: String(_tb._oscHover.uri), range: _tb._oscHover.range } : null;
    try {
      const idAt = (x, yy) => {
        const ln = b.getLine(yy - 1), c = ln && ln.getCell(x - 1);
        if (!c || (c.hasExtendedAttrs && !c.hasExtendedAttrs())) return 0;
        return (c.extended && c.extended.urlId) || 0;
      };
      const id = idAt(col, y);
      const svc = id && t._core && t._core._oscLinkService;
      const d = svc && svc.getLinkData ? svc.getLinkData(id) : null;
      if (!d || typeof d.uri !== 'string' || !d.uri) return null;
      const W = t.cols || 80;
      let sx = col, sy = y, ex = col, ey = y;
      for (let g = 0; g < 8 * W; g++) {
        if (sx > 1 && idAt(sx - 1, sy) === id) sx--;
        else if (sx === 1 && sy > 1 && y - sy < 8 && idAt(W, sy - 1) === id) { sy--; sx = W; }
        else break;
      }
      for (let g = 0; g < 8 * W; g++) {
        if (ex < W && idAt(ex + 1, ey) === id) ex++;
        else if (ex === W && ey - y < 8 && idAt(1, ey + 1) === id) { ey++; ex = 1; }
        else break;
      }
      return { uri: d.uri, range: { start: { x: sx, y: sy }, end: { x: ex, y: ey } } };
    } catch (e) { return null; }
  }
  function oscRangeText(range) {
    const t = window.term, b = t && t.buffer && t.buffer.active;
    if (!b || !range || !range.start || !range.end) return '';
    let out = '';
    try {
      for (let y = range.start.y; y <= range.end.y && y - range.start.y < 8; y++) {
        const ln = b.getLine(y - 1); if (!ln) break;
        const a = y === range.start.y ? range.start.x - 1 : 0;
        const e = y === range.end.y ? range.end.x : t.cols;
        out += ln.translateToString(true, a, e);
      }
    } catch (e) { return ''; }
    return out.trim();
  }
  function cellAt(x, y) {
    const tc = document.getElementById('terminal-container'), t = window.term;
    try {
      const sc = tc && tc.querySelector ? tc.querySelector('.xterm-screen') : null;
      const r = (sc || tc || document.body).getBoundingClientRect();
      const cols = (t && t.cols) || 80, rows = (t && t.rows) || 24;
      const c = Math.min(cols, Math.max(1, Math.floor((x - r.left) / (r.width / cols)) + 1));
      const rw = Math.min(rows, Math.max(1, Math.floor((y - r.top) / (r.height / rows)) + 1));
      return c + ';' + rw;
    } catch (e) { return '1;1'; }
  }
  function inUI(el) { return !!(el && el.closest && el.closest(CHROME_SEL)); }
  function tmuxTapAt(g, col, row, rows, cur) {
    if (!g || !Array.isArray(g.p) || !g.p.length) return false;
    const n = g.n > 0 ? g.n : 0, top = g.s === 'top', x = col - 1, y = row - 1;
    if (n && (top ? y < n : y >= rows - n)) return true;
    const off = top ? n : 0;
    const inP = (p, cx, cy) => cx >= p[0] && cx < p[0] + p[2] && cy - off >= p[1] && cy - off < p[1] + p[3];
    const hit = g.p.find((p) => inP(p, x, y));
    if (!hit) return true;
    if (g.p.length < 2) return false;
    const act = (cur && g.p.find((p) => inP(p, cur.x, cur.y))) || g.p.find((p) => p[4]);
    return !!act && act !== hit;
  }
  function cellIndex(ln, col) {
    let c = Math.max(0, col - 1);
    try {
      const cell = c > 0 && ln.getCell ? ln.getCell(c) : null;
      if (cell && cell.getWidth && cell.getWidth() === 0) c--;
      return ln.translateToString(false, 0, c).length + 1;
    } catch (e) { return col; }
  }
  function linkHitAt(x, y, fine) {
    const t = window.term; if (!t || !t.buffer || !t.buffer.active) return null;
    const parts = cellAt(x, y).split(';'); const col = +parts[0], row = +parts[1];
    const ln = t.buffer.active.getLine(t.buffer.active.viewportY + (row - 1)); if (!ln) return null;
    const full = ln.translateToString(false);
    const at = cellIndex(ln, col);
    const osc = oscLinkAt(col, row);
    if (osc) {
      const o = oscLinkTarget(osc.uri);
      return o ? { text: full.replace(/\s+$/, ''), col: at, url: o.url, osc: true, label: oscRangeText(osc.range) } : null;
    }
    const target = linkTargetOnLine(full, at, fine ? { requireScheme: true } : null);
    if (!target) return null;
    const hit = { text: full.replace(/\s+$/, ''), col: at, x: col - 1, y: row - 1 };
    if (target.url) hit.url = target.url;
    return hit;
  }
  function navigateLink(win, u, msg) {
    if (!/^https?:\/\//i.test(u || '')) {
      try { win && win.close(); } catch (e) { quiet(e); }
      toast('No link there');
      return;
    }
    if (!win) {
      try { window.open(u, '_blank', 'noopener,noreferrer'); } catch (e) { quiet(e); }
      toast(msg || 'Opening link');
      return;
    }
    try { win.opener = null; } catch (e) { quiet(e); }
    try {
      const d = win.document, a = d.createElement('a');
      a.href = u; a.rel = 'noopener noreferrer';
      (d.body || d.documentElement).appendChild(a);
      a.click();
    } catch (e) {
      try { win.location.replace(u); } catch (e2) { quiet(e2); }
    }
    toast(msg || 'Opening link');
  }
  function createLinkAsk(post, clock, ttlMs) {
    const now = clock || (() => Date.now());
    const ttl = ttlMs || 5000;
    const cache = new Map(), inflight = new Map(), waiting = new Map();
    const norm = (d) => {
      const u = String(d || '');
      const v = /^www\./i.test(u) ? 'https://' + u : u;
      return /^https?:\/\//i.test(v) ? v : '';
    };
    function key(hit) {
      const s = String((hit && hit.text) || ''), i = Math.max(0, ((hit && hit.col) || 1) - 1);
      let a = Math.min(i, s.length);
      while (a > 0 && s[a - 1] !== ' ') a--;
      return a + '\n' + s;
    }
    function settle(k, val) {
      inflight.delete(k);
      cache.set(k, { val: val, at: now() });
      while (cache.size > 100) cache.delete(cache.keys().next().value);
      const w = waiting.get(k); waiting.delete(k);
      if (w && val && now() <= w.until) { try { w.cb(val); } catch (e) { quiet(e); } }
    }
    function cached(k) {
      const e = cache.get(k);
      if (!e) return undefined;
      if (now() - e.at > ttl) { cache.delete(k); return undefined; }
      return e.val;
    }
    function prefetch(hit) {
      if (!hit) return;
      const k = key(hit);
      if (inflight.has(k) || cached(k) !== undefined) return;
      let p;
      try { p = Promise.resolve(post(hit)); } catch (e) { return; }
      inflight.set(k, p);
      p.then((d) => settle(k, norm(d)), () => { inflight.delete(k); waiting.delete(k); });
    }
    function answer(hit) { return hit ? cached(key(hit)) : undefined; }
    function late(hit, cb, ms) {
      if (!hit) return;
      const k = key(hit), v = cached(k);
      if (v !== undefined) return;
      waiting.set(k, { cb: cb, until: now() + (ms || 4000) });
      prefetch(hit);
    }
    return { prefetch, answer, late, key };
  }
  function urlAtPath(hit) {
    return '/__termtether/urlat?c=' + hit.col + '&x=' + hit.x + '&y=' + hit.y + '&cid=' + encodeURIComponent(_tb._cid || '');
  }
  function urlJson(r) { if (r.status === 503) throw new Error('http 503'); return r.json(); }
  const _linkAsk = createLinkAsk((hit) => fetch(urlAtPath(hit), { method: 'POST', cache: 'no-store', body: hit.text })
    .then(urlJson).then((d) => (d && d.url) || ''));
  function dropKeyboard() {
    try {
      const ta = document.querySelector('.xterm-helper-textarea');
      if (!ta) return;
      try { ta.setAttribute('inputmode', 'none'); } catch (e) { quiet(e); }
      if (document.activeElement === ta) ta.blur();
    } catch (e) { quiet(e); }
  }
  function askLinkAfterTap(hit, claim) {
    _linkAsk.late(hit, (u) => { if (claim && !claim()) return; dropKeyboard(); navigateLink(null, u); });
  }
  function oneShot() { let used = false; return () => (used ? false : (used = true)); }
  function openResolvedUrl(hit, win) {
    fetch(urlAtPath(hit), { method: 'POST', cache: 'no-store', body: hit.text })
      .then(urlJson).then((d) => {
        const u = (d && d.url) ? (/^www\./i.test(d.url) ? 'https://' + d.url : d.url) : '';
        if (u) navigateLink(win, u);
        else { try { win && win.close(); } catch (e) { quiet(e); } toast('No link there'); }
      }).catch(() => { try { win && win.close(); } catch (e) { quiet(e); } });
  }
  function openLinkHit(hit) {
    if (hit.osc) { openOscLink(hit); return; }
    if (hit.url) { navigateLink(null, hit.url); return; }
    const win = window.open('', '_blank');
    try { if (win) win.opener = null; } catch (e) { quiet(e); }
    openResolvedUrl(hit, win);
  }
  function openOscLink(hit) {
    const plan = oscLinkPlan(hit.url, hit.label);
    if (!plan) { toast('Blocked link'); return; }
    if (plan.confirm) { showOscConfirm(plan); return; }
    navigateLink(null, plan.url, oscToastText(plan));
  }
  function showOscConfirm(plan) {
    closeSheet();
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov);
    const box = document.createElement('div'); box.className = 'c7box';
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = oscConfirmText(plan);
    box.appendChild(hd);
    const go = document.createElement('button'); go.className = 'c7it'; go.textContent = 'Open ' + clipText(plan.host, 64);
    onTap(go, () => { closeSheet(); navigateLink(null, plan.url, oscToastText(plan)); });
    box.appendChild(go);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Cancel';
    onTap(cl, () => { closeSheet(); refocus(); });
    box.appendChild(cl); ov.appendChild(box);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
    document.body.appendChild(ov);
  }
})();
