(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttPathPane) return;

  const FRAME_SANDBOX = 'allow-popups';
  const PANE_CLASS = 'ttpv-ov';
  const SHEET_ID = 'termtethersheet';

  const mb = (n) => (n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

  const CSS = [
    `#${SHEET_ID}.${PANE_CLASS}{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv{display:flex;flex-direction:column;box-sizing:border-box;width:min(1100px,calc(100% - 48px));height:calc(100% - 48px);`
      + 'background:var(--ttside,#14161c);color:var(--tttext,#e6e6e6);border:1px solid var(--ttline2,#333a47);border-radius:12px;overflow:hidden;'
      + 'box-shadow:0 10px 40px rgba(0,0,0,.5);font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}',
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-hd{display:flex;align-items:center;gap:8px;flex:none;min-height:44px;padding:6px 8px 6px 14px;border-bottom:1px solid var(--ttline2,#262a33)}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-n{flex:0 1 auto;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-m{flex:1 1 0;min-width:0;color:#8a93a6;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-hd a,#${SHEET_ID}.${PANE_CLASS} .ttpv-hd button{flex:none;border:0;border-radius:6px;padding:7px 12px;`
      + 'font:600 13px system-ui,sans-serif;cursor:pointer;text-decoration:none;background:var(--ttkey,#2a2f3a);color:var(--tttext,#e6e6e6);touch-action:manipulation}',
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-hd a.ttpv-dl{background:#2f6fde;color:#fff}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-hd a[hidden]{display:none}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-b{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:auto;background:#0f1115}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-b img,#${SHEET_ID}.${PANE_CLASS} .ttpv-b video{max-width:100%;max-height:100%;object-fit:contain}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-hd,#${SHEET_ID}.${PANE_CLASS} .ttpv-b[data-z]{touch-action:pan-x pan-y}#${SHEET_ID}.${PANE_CLASS} .ttpv-b[data-z]{position:relative}`
      + `#${SHEET_ID}.${PANE_CLASS} .ttpv-b[data-z=in]{touch-action:none;overflow:hidden}`
      + `#${SHEET_ID}.${PANE_CLASS} .ttpv-b[data-z] img{transform-origin:0 0;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-b audio{width:min(560px,92%)}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-b iframe{border:0;width:100%;height:100%;background:#fff}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-wait{color:#8a93a6}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-hd button.ttpv-st{padding:4px 12px;font-size:20px;line-height:1}#${SHEET_ID}.${PANE_CLASS} .ttpv-hd button:disabled{opacity:.35;cursor:default}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-pos{flex:none;color:#8a93a6;font-size:12px;min-width:7ch;text-align:center}`,
    `#${SHEET_ID}.${PANE_CLASS} .ttpv-hs a.ttpv-dl[hidden]{display:block;visibility:hidden}`,
    `@media (max-width:640px),(max-height:500px){#${SHEET_ID}.${PANE_CLASS} .ttpv{width:100%;height:100%;border:0;border-radius:0;box-shadow:none;`
      + 'padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}'
      + `#${SHEET_ID}.${PANE_CLASS} .ttpv-m,#${SHEET_ID}.${PANE_CLASS} .ttpv-t{display:none}`
      + `#${SHEET_ID}.${PANE_CLASS} .ttpv-hs{flex-wrap:wrap}#${SHEET_ID}.${PANE_CLASS} .ttpv-hs .ttpv-n{flex:1 0 100%}}`,
  ].join('\n');

  function addCss() {
    if (document.getElementById('ttpv-css')) return;
    const s = document.createElement('style');
    s.id = 'ttpv-css';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function contentFor(kind, type, url, name) {
    const t = String(type || '');
    let el = null;
    if ((kind === 'text' || kind === 'markdown') && t === 'text/html') {
      el = document.createElement('iframe');
      el.setAttribute('sandbox', FRAME_SANDBOX);
      el.setAttribute('referrerpolicy', 'no-referrer');
      el.setAttribute('tabindex', '-1');
      el.title = name;
      el.src = url;
    } else if (kind === 'image' && /^image\//.test(t) && t !== 'image/svg+xml') {
      el = document.createElement('img');
      el.alt = name;
      el.src = url;
    } else if (kind === 'media' && /^(audio|video)\//.test(t)) {
      const video = /^video\//.test(t);
      el = document.createElement(video ? 'video' : 'audio');
      el.controls = true;
      el.preload = 'metadata';
      if (video) el.setAttribute('playsinline', '');
      el.title = name;
      el.src = url;
    }
    return el;
  }

  function create(opts) {
    const o = opts || {};
    let cur = null;

    function closeExisting() {
      if (typeof o.closeSheet === 'function') { try { o.closeSheet(); } catch (e) {} }
      const s = document.getElementById(SHEET_ID);
      if (!s) return;
      const t = s._teardown; s._teardown = null;
      if (typeof t === 'function') { try { t(); } catch (e) {} }
      try { s.remove(); } catch (e) {}
    }
    const refocus = () => { if (typeof o.refocus === 'function') { try { o.refocus(); } catch (e) {} } };

    function open(st, how) {
      let s0 = {}, name = '';
      const popOut = how && typeof how.popOut === 'function' ? how.popOut : null;
      const step = how && typeof how.step === 'function' ? how.step : null;
      closeExisting();
      addCss();
      const urls = [];
      let done = false;

      const ov = document.createElement('div');
      ov.id = SHEET_ID;
      ov.className = PANE_CLASS;
      ov.dataset.preview = '1';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      const box = document.createElement('div'); box.className = 'ttpv';
      const hd = document.createElement('div'); hd.className = 'ttpv-hd';
      const n = document.createElement('span'); n.className = 'ttpv-n';
      const m = document.createElement('span'); m.className = 'ttpv-m';
      const dl = document.createElement('a'); dl.className = 'ttpv-dl'; dl.textContent = 'Download';
      dl.setAttribute('rel', 'noopener');
      const btn = (cls, label, aria) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = label;
        if (aria) { b.setAttribute('aria-label', aria); b.title = aria; }
        return b;
      };
      const pop = popOut ? btn('ttpv-pop', '\u2197', 'Open in a new tab') : null;
      if (pop) { const t = document.createElement('span'); t.className = 'ttpv-t'; t.textContent = ' Open in new tab'; pop.append(t); }
      const x = btn('ttpv-x', '✕', 'Close preview');
      const prev = step ? btn('ttpv-st', '‹', 'Previous file') : null;
      const next = step ? btn('ttpv-st', '›', 'Next file') : null;
      const pos = document.createElement('span'); pos.className = 'ttpv-pos';
      hd.append(n, m);
      if (step) { hd.className += ' ttpv-hs'; hd.append(prev, pos, next); }
      hd.append(dl);
      if (pop) hd.append(pop);
      hd.append(x);
      const body = document.createElement('div'); body.className = 'ttpv-b';
      box.append(hd, body);
      ov.append(box);

      const z = { img: null, k: 1, tx: 0, ty: 0, g: null, tap: null, tt: 0, up: null };
      const zp = (x, y) => { const r = body.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
      const zmax = () => Math.max(4, (z.img.naturalWidth || 0) / (z.img.offsetWidth || 1));
      const zax = (t, size, off, view) => (size <= view ? (view - size) / 2 - off : Math.min(-off, Math.max(view - size - off, t)));
      function zset(k, tx, ty) {
        const i = z.img;
        z.k = Math.min(Math.max(k, 1), zmax());
        z.tx = zax(tx, i.offsetWidth * z.k, i.offsetLeft, body.clientWidth);
        z.ty = zax(ty, i.offsetHeight * z.k, i.offsetTop, body.clientHeight);
        i.style.transform = z.k > 1 ? 'translate(' + z.tx + 'px,' + z.ty + 'px) scale(' + z.k + ')' : '';
        body.setAttribute('data-z', z.k > 1 ? 'in' : 'fit');
      }
      function zat(k, p, g0) {
        const i = z.img, g = g0 || { k: z.k, tx: z.tx, ty: z.ty, m: p }, r = Math.min(Math.max(k, 1), zmax()) / g.k;
        zset(k, p.x - i.offsetLeft - (g.m.x - i.offsetLeft - g.tx) * r, p.y - i.offsetTop - (g.m.y - i.offsetTop - g.ty) * r);
      }
      const zflip = (p) => { if (z.k > 1.01) zset(1, 0, 0); else zat(2.5, p); };
      function zoff() {
        if (z.up) z.up();
        z.img = z.g = z.tap = null; z.k = 1; z.tx = z.ty = 0;
        body.removeAttribute('data-z');
      }
      const zfit = () => { z.g = z.tap = null; if (z.img) zset(1, 0, 0); };
      const own = (e) => { if (e.cancelable !== false) e.preventDefault(); e.stopPropagation(); };
      const mid = (ts) => zp((ts[0].clientX + ts[1].clientX) / 2, (ts[0].clientY + ts[1].clientY) / 2);
      const gap = (ts) => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY) || 1;
      function zgo(ts) {
        const g = z.g, two = ts.length > 1;
        z.g = { k: z.k, tx: z.tx, ty: z.ty, m: two ? mid(ts) : zp(ts[0].clientX, ts[0].clientY), d: two ? gap(ts) : 0,
          t: g ? g.t : Date.now(), multi: two || !!(g && g.multi), moved: !!(g && g.moved) };
      }
      const onTouch = (e) => {
        if (!z.img) { if (body.getAttribute('data-z') && (e.touches || []).length > 1) own(e); return; }
        const ts = e.touches || [], g = z.g;
        z.tt = Date.now();
        if (e.type === 'touchstart') {
          if (ts.length === 1) z.g = null;
          zgo(ts);
          if (ts.length > 1 || z.k > 1) own(e);
        } else if (e.type === 'touchmove') {
          if (!g) return;
          if (ts.length > 1) { g.moved = true; if (g.d) zat(g.k * gap(ts) / g.d, mid(ts), g); own(e); return; }
          const p = zp(ts[0].clientX, ts[0].clientY);
          if (Math.hypot(p.x - g.m.x, p.y - g.m.y) > 10) g.moved = true;
          if (z.k > 1) { zset(z.k, g.tx + p.x - g.m.x, g.ty + p.y - g.m.y); own(e); }
        } else if (g) {
          if (ts.length) { zgo(ts); own(e); return; }
          z.g = null;
          const owned = g.multi || g.k > 1 || z.k > 1, now = Date.now();
          if (e.type === 'touchend' && !g.multi && !g.moved && now - g.t < 350) {
            const q = z.tap;
            if (q && now - q.t < 350 && Math.hypot(g.m.x - q.m.x, g.m.y - q.m.y) < 30) { z.tap = null; zflip(g.m); own(e); return; }
            z.tap = { t: now, m: g.m };
          } else z.tap = null;
          if (owned) own(e);
        }
      };
      const onWheel = (e) => {
        if (!z.img) return;
        if (e.ctrlKey) { own(e); zat(z.k * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.01)), zp(e.clientX, e.clientY)); }
        else if (z.k > 1) { own(e); zset(z.k, z.tx - e.deltaX, z.ty - e.deltaY); }
      };
      const onDrag = (e) => {
        if (!z.img || z.k <= 1 || e.button) return;
        e.preventDefault();
        const g = { tx: z.tx, ty: z.ty, x: e.clientX, y: e.clientY };
        const mv = (m) => { if (!(m.buttons & 1)) return up(); if (z.img) zset(z.k, g.tx + m.clientX - g.x, g.ty + m.clientY - g.y); };
        const up = () => { window.removeEventListener('mousemove', mv, true); window.removeEventListener('mouseup', up, true); z.up = null; };
        if (z.up) z.up();
        z.up = up;
        window.addEventListener('mousemove', mv, true); window.addEventListener('mouseup', up, true);
      };
      const onDbl = (e) => { if (z.img && Date.now() - z.tt > 800) { e.preventDefault(); zflip(zp(e.clientX, e.clientY)); } };
      for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) body.addEventListener(t, onTouch, { passive: false });
      body.addEventListener('wheel', onWheel, { passive: false });
      body.addEventListener('mousedown', onDrag);
      body.addEventListener('dblclick', onDbl);
      for (const t of ['gesturestart', 'gesturechange']) ov.addEventListener(t, (e) => e.preventDefault());

      function drop() {
        zoff();
        try { const v = body.querySelector && body.querySelector('audio,video'); if (v && v.pause) v.pause(); } catch (e) {}
        try { while (body.firstChild) body.removeChild(body.firstChild); } catch (e) {}
        for (const u of urls.splice(0)) { try { URL.revokeObjectURL(u); } catch (e) {} }
      }
      function label(st1) {
        s0 = st1 || {}; name = String(s0.name || 'file');
        ov.setAttribute('aria-label', 'Preview of ' + name);
        n.textContent = name;
        m.textContent = (s0.size != null ? mb(Number(s0.size) || 0) + ' · ' : '') + String(s0.path || '');
        dl.setAttribute('download', name); dl.removeAttribute('href'); dl.hidden = true;
        note('Loading ' + name + '…');
      }
      function note(t) {
        if (done) return;
        drop();
        body.setAttribute('data-z', 'fit');
        const w = document.createElement('span'); w.className = 'ttpv-wait'; w.textContent = t;
        body.append(w);
      }
      label(st);
      function nav(p) {
        if (!step) return;
        const a = document.activeElement, known = !!(p && p.n > 0);
        prev.hidden = next.hidden = pos.hidden = !p;
        prev.disabled = known && p.i <= 0; next.disabled = known && p.i >= p.n - 1;
        pos.textContent = known ? (p.i + 1) + ' / ' + p.n : '';
        if (a && (a.disabled || a.hidden)) { const o = a === next ? prev : next; if (a.disabled && !o.disabled && !o.hidden) o.focus({ preventScroll: true }); else focusIn(); }
      }
      const go = (d) => { const b = d > 0 ? next : prev; if (b && !b.hidden && !b.disabled) step(d); };

      const focusables = () => [prev, next, dl, pop, x].filter((b) => b && !b.hidden && !b.disabled);
      const focusIn = () => { try { x.focus({ preventScroll: true }); } catch (e) {} };
      let eatEscUp = false;
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault(); e.stopImmediatePropagation();
          eatEscUp = true;
          close(); refocus();
          return;
        }
        const inside = !!(e.target && box.contains(e.target));
        if (step && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !(e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
          && !(e.target && /^(AUDIO|VIDEO)$/.test(e.target.tagName))) {
          e.preventDefault(); e.stopImmediatePropagation();
          go(e.key === 'ArrowRight' ? 1 : -1);
          return;
        }
        if (e.key === 'Tab') {
          const list = focusables();
          const at = list.indexOf(document.activeElement);
          const next = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at < 0 || at >= list.length - 1 ? 0 : at + 1);
          e.preventDefault(); e.stopImmediatePropagation();
          try { list[next].focus({ preventScroll: true }); } catch (er) {}
          return;
        }
        e.stopImmediatePropagation();
        if (!inside || (e.repeat && e.key === 'Enter')) e.preventDefault();
      };
      const onKeyUp = (e) => {
        if (!eatEscUp || e.key !== 'Escape') return;
        eatEscUp = false;
        e.preventDefault(); e.stopImmediatePropagation();
        escOff();
      };
      const onEscRep = (e) => { if (e.key === 'Escape' && e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); } };
      const escOff = () => { try { window.removeEventListener('keyup', onKeyUp, true); window.removeEventListener('keydown', onEscRep, true); } catch (e) {} };
      const onFocus = (e) => { if (!done && e.target && !ov.contains(e.target)) focusIn(); };
      const onWinFocus = () => { const a = document.activeElement; if (!done && (!a || a === document.body)) focusIn(); };
      const onDown = (e) => { if (e.target === ov) { e.preventDefault(); close(); refocus(); } };

      function cleanup() {
        if (done) return;
        done = true;
        ov._teardown = null;
        try { window.removeEventListener('keydown', onKey, true); } catch (e) {}
        try { document.removeEventListener('focusin', onFocus, true); } catch (e) {}
        try { window.removeEventListener('focus', onWinFocus); window.removeEventListener('resize', zfit); } catch (e) {}
        drop();
        if (cur === handle) cur = null;
        if (eatEscUp) { window.addEventListener('keydown', onEscRep, true); setTimeout(() => { eatEscUp = false; escOff(); }, 1000); }
        else escOff();
      }
      function close() {
        cleanup();
        try { ov.remove(); } catch (e) {}
      }
      function fill(v) {
        const f = v || {};
        if (f.contentUrl) urls.push(f.contentUrl);
        if (f.dlHref) urls.push(f.dlHref);
        if (done) { for (const u of urls.splice(0)) { try { URL.revokeObjectURL(u); } catch (e) {} } return false; }
        const shown = f.shown || s0;
        const el = contentFor(shown.kind, f.type, f.contentUrl, name);
        if (!el) { close(); refocus(); return false; }
        try { while (body.firstChild) body.removeChild(body.firstChild); } catch (e) {}
        zoff();
        body.append(el);
        if (el.tagName === 'IMG') { z.img = el; el.draggable = false; body.setAttribute('data-z', 'fit'); }
        if (f.dlHref) { dl.href = f.dlHref; dl.hidden = false; }
        return true;
      }
      function show(st1) { if (done) return; label(st1); if (!box.contains(document.activeElement)) focusIn(); }
      const handle = { fill, close, closed: () => done, show, nav, note, el: ov };

      x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); close(); refocus(); });
      if (step) {
        prev.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); go(-1); });
        next.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); go(1); });
      }
      if (pop) {
        pop.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); close(); popOut(s0); });
      }
      ov.addEventListener('mousedown', onDown);
      ov._teardown = cleanup;

      (document.body || document.documentElement).appendChild(ov);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('keyup', onKeyUp, true);
      document.addEventListener('focusin', onFocus, true);
      window.addEventListener('focus', onWinFocus);
      window.addEventListener('resize', zfit);
      focusIn();
      cur = handle;
      return handle;
    }
    return { open, current: () => cur };
  }

  window.__ttPathPane = { create, FRAME_SANDBOX, PANE_CLASS };
})();
