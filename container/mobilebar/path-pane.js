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

      function drop() {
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
        try { window.removeEventListener('focus', onWinFocus); } catch (e) {}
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
        body.append(el);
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
      focusIn();
      cur = handle;
      return handle;
    }
    return { open, current: () => cur };
  }

  window.__ttPathPane = { create, FRAME_SANDBOX, PANE_CLASS };
})();
