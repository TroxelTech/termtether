(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const CSS = '.c7inforow{display:flex;align-items:center;gap:8px}'
    + '#termtethersheet .c7inforow>button.c7it{flex:1 1 auto;min-width:0}'
    + 'button.c7info{flex:0 0 auto;display:inline-grid;place-items:center;width:32px;height:32px;padding:0;margin:0;'
    + 'border-radius:50%;border:1px solid var(--ttline2);background:var(--ttkey);color:var(--ttsoft,var(--tttext));'
    + 'font:italic 700 15px/1 Georgia,serif;cursor:pointer;touch-action:manipulation}'
    + 'button.c7info:active{background:var(--ttkeyact)}'
    + 'button.c7info:focus-visible,.ttinfomodal button:focus-visible{outline:2px solid var(--ttaccent);outline-offset:2px}'
    + '@media (pointer:coarse){button.c7info{width:44px;height:44px}}'
    + '.ttinfomodal{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:16px}'
    + '.ttinfobox{max-width:420px;width:100%;max-height:80%;overflow:auto;background:var(--ttside);color:var(--tttext);'
    + 'border:1px solid var(--ttline2);border-radius:14px;padding:12px 14px 14px;box-shadow:0 8px 32px rgba(0,0,0,.4);font:500 14px/1.3 system-ui,sans-serif}'
    + '.ttinfobox h2{margin:0 0 8px;font:600 15px/1.3 system-ui,sans-serif}'
    + '.ttinfobox p{margin:0;font-size:13.5px;line-height:1.5;white-space:pre-line;color:var(--ttsoft,inherit)}'
    + '.ttinfobox.ttinfowide{max-width:640px}'
    + '.ttinfobox pre{margin:10px 0 0;padding:8px 10px;border:1px solid var(--ttline2);border-radius:8px;background:var(--ttinput);color:var(--tttext);'
    + 'font:12px/1.45 ui-monospace,monospace;white-space:pre;overflow:auto;max-height:50vh}'
    + '.ttinfobox img{display:block;width:150px;height:150px;margin:10px auto 0;image-rendering:pixelated;border-radius:6px;background:#fff}'
    + '.ttinfobox button{display:block;width:100%;margin-top:12px;padding:12px;border:1px solid var(--ttline2);border-radius:10px;background:var(--ttkey);color:var(--tttext);font:600 14px system-ui;cursor:pointer}';
  function css() {
    if (document.getElementById('ttinfocss')) return;
    const s = document.createElement('style'); s.id = 'ttinfocss'; s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }
  function fill(p, text) {
    const pres = [];
    [].concat(text == null ? [] : text).forEach((t) => {
      if (t && typeof t === 'object' && t.pre != null) { const x = document.createElement('pre'); x.textContent = String(t.pre); pres.push(x); }
      else if (t && typeof t === 'object' && t.img != null) {
        if (/^data:image\//.test(t.img)) { const x = document.createElement('img'); x.src = t.img; x.alt = String(t.alt || ''); pres.push(x); }
      }
      else if (t && typeof t === 'object') { const b = document.createElement('b'); b.textContent = String(t.b == null ? '' : t.b); p.appendChild(b); }
      else p.appendChild(document.createTextNode(String(t)));
    });
    return pres;
  }

  let seq = 0, cur = null;
  function open(title, text, opener) {
    css();
    if (cur) cur.close();
    const prev = opener || document.activeElement;
    const ov = document.createElement('div'); ov.className = 'ttinfomodal'; ov.id = 'ttinfotip';
    const box = document.createElement('div'); box.className = 'ttinfobox';
    const id = 'ttinfoh' + (++seq);
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', id);
    const h = document.createElement('h2'); h.id = id; h.textContent = String(title || '');
    const p = document.createElement('p'); const pres = fill(p, text);
    const x = document.createElement('button'); x.type = 'button'; x.textContent = 'Close';
    box.appendChild(h); box.appendChild(p); pres.forEach((n) => box.appendChild(n)); box.appendChild(x); ov.appendChild(box);
    if (pres.length) box.className += ' ttinfowide';
    let on = true;
    function onKey(e) {
      if (!ov.parentNode) { document.removeEventListener('keydown', onKey, true); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') {
        const f = box.querySelectorAll('button');
        const i = Array.prototype.indexOf.call(f, document.activeElement);
        const n = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i < 0 || i >= f.length - 1 ? 0 : i + 1);
        e.preventDefault(); e.stopPropagation(); f[n].focus();
      }
    }
    function close() {
      if (!on) return; on = false;
      if (cur && cur.close === close) cur = null;
      document.removeEventListener('keydown', onKey, true);
      if (ov.parentNode) ov.parentNode.removeChild(ov);
      if (prev && typeof prev.focus === 'function') { try { prev.focus({ preventScroll: true }); } catch (e) {} }
    }
    x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); close(); });
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) { e.preventDefault(); close(); } });
    ov.addEventListener('click', (e) => { e.stopPropagation(); if (e.target === ov) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(ov);
    x.focus();
    cur = { close };
    return cur;
  }

  function button(title, text) {
    css();
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'c7info'; b.textContent = 'i';
    b.title = 'About ' + title; b.setAttribute('aria-label', 'About ' + title); b.setAttribute('aria-haspopup', 'dialog');
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); open(title, text, b); });
    return b;
  }
  function row(control, title, text) {
    const w = document.createElement('div'); w.className = 'c7inforow';
    w.appendChild(control); w.appendChild(button(title, text));
    return w;
  }

  function close() { if (cur) cur.close(); }

  window.__ttInfoTip = Object.freeze({ open, close, button, row });
})();
