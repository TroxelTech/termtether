(function () {
  'use strict';
  const root = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
  if (!root || root.__ttSettingsFrame) return;

  let host = null;
  let ensureFn = null;
  let widenFn = null;
  let basePx = 0;
  let dlg = null;
  let returnEl = null;
  let onKey = null;
  let onPop = null;

  function runTeardown(page) {
    if (page && typeof page._teardown === 'function') {
      const t = page._teardown;
      page._teardown = null;
      try { t(); } catch (e) {}
    }
  }

  function widen(px) {
    if (typeof widenFn === 'function') widenFn(px > 0 ? px : 0);
  }
  function base() { return basePx; }
  function setBase(px) {
    basePx = px > 0 ? px : 0;
    widen(basePx);
  }

  function bind(h) { host = h || null; }
  function unbind(h) {
    if (!h || host === h) host = null;
    closeDlg(false);
    returnEl = null;
  }
  function setEnsure(fn) { ensureFn = fn; }
  function setWiden(fn) { widenFn = fn; }

  function directSoloPages() {
    const body = document && document.body;
    if (!body || !body.children) return [];
    const out = [];
    const kids = body.children;
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      if (c && c.classList && c.classList.contains('ttsetpage')) out.push(c);
    }
    return out;
  }
  function dropSoloPages() {
    const pages = directSoloPages();
    for (let i = 0; i < pages.length; i++) {
      runTeardown(pages[i]);
      if (pages[i].remove) pages[i].remove();
    }
  }

  function ensureCss() {
    const doc = document;
    if (!doc || doc.getElementById('ttsetdlgcss')) return;
    const st = doc.createElement('style');
    st.id = 'ttsetdlgcss';
    st.textContent = [
      '.ttsetdlg.ttsetpage{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;',
      'background:color-mix(in srgb, var(--tttext) 32%, transparent)}',
      '.ttsetdlg .ttsetbox{width:min(560px,100%);max-height:85vh;display:flex;flex-direction:column;box-sizing:border-box;overflow:hidden;font:500 14px/1.3 system-ui,sans-serif;',
      'background:var(--ttside);color:var(--tttext);border:1px solid var(--ttline2);border-radius:14px;',
      'box-shadow:0 12px 40px color-mix(in srgb, var(--ttbg) 55%, transparent)}',
      '.ttsetdlg .ttsetdh{flex:none;display:flex;align-items:center;gap:8px;padding:12px 12px 10px;border-bottom:1px solid var(--ttline)}',
      '.ttsetdlg .ttsetdt{flex:1;min-width:0;margin:0;font:700 16px/1.3 system-ui,sans-serif;color:var(--tttext)}',
      '.ttsetdlg .ttsetdx{flex:none;width:44px;height:44px;border:0;border-radius:8px;background:transparent;color:var(--tttext);font:400 22px/1 system-ui,sans-serif;cursor:pointer}',
      '.ttsetdlg .ttsetpb{flex:1 1 auto;min-height:0;overflow:auto;padding:8px 12px 16px;word-break:normal;overflow-wrap:break-word}',
      '.ttsetdlg .ttsetpb button,.ttsetdlg .ttsetpb input,.ttsetdlg .ttsetpb select,.ttsetdlg .ttsetpb textarea{font-family:inherit}',
      '.ttsetdlg .ttsetpb .c7hd{color:var(--tthd);font-size:12px;padding:4px 4px 8px}',
      '.ttsetdlg .ttsetpb button.c7it{display:block;width:100%;box-sizing:border-box;text-align:left;background:var(--ttkey);color:var(--ttaccent);border:1px solid var(--ttline2);border-radius:10px;padding:12px;margin:6px 0;font:inherit;cursor:pointer}',
      '.ttsetdlg .ttsetpb button.c7close{display:block;width:100%;box-sizing:border-box;background:var(--ttkey);color:var(--tttext);border:0;border-radius:10px;padding:12px;margin-top:8px;font:600 14px system-ui,sans-serif;cursor:pointer}',
      '.ttsetdlg .ttsetpb button.c7win.c7on{border-color:var(--ttcurline);background:var(--ttcur);color:var(--ttcurtext)}',
      '.ttsetdlg .ttsetbox.ttui .ttsetpb button.c7it{word-break:normal;overflow-wrap:break-word}',
      '.ttsetdlg .ttsetdup{display:none!important}',
      '@keyframes ttsetdlg-in{from{opacity:0}to{opacity:1}}',
      '@keyframes ttsetbox-in{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:none}}',
      '.ttsetdlg{animation:ttsetdlg-in .12s ease-out}',
      '.ttsetdlg .ttsetbox{animation:ttsetbox-in .12s ease-out}',
      '@media (prefers-reduced-motion:reduce){.ttsetdlg,.ttsetdlg .ttsetbox{animation:none}}',
    ].join('');
    (doc.head || doc.body).appendChild(st);
  }

  function foreignModal() {
    const doc = document;
    if (!doc || typeof doc.getElementById !== 'function') return false;
    if (doc.getElementById('ttinfotip')) return true;
    if (typeof doc.querySelector === 'function' && doc.querySelector('.ttfwdmodal')) return true;
    const sheet = doc.getElementById('termtethersheet');
    return !!(sheet && sheet.classList && sheet.classList.contains('c7center'));
  }

  function phoneSettingsSheet() {
    const doc = document;
    const sheet = doc && typeof doc.getElementById === 'function' ? doc.getElementById('termtethersheet') : null;
    return !!(sheet && sheet.dataset && sheet.dataset.settings);
  }

  function focusables(box) {
    if (!box || typeof box.querySelectorAll !== 'function') return [];
    const nodes = box.querySelectorAll('a[href], button, input, select, textarea');
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (!el || el.disabled) continue;
      if (el.classList && el.classList.contains('ttsetdup')) continue;
      if (el.getAttribute && el.getAttribute('tabindex') === '-1') continue;
      if (el.getClientRects && !el.getClientRects().length) continue;
      out.push(el);
    }
    return out;
  }

  function rememberOpener() {
    const doc = document;
    const cur = doc && doc.activeElement;
    if (!cur || cur === doc.body || cur === doc.documentElement) return;
    if (dlg && typeof dlg.contains === 'function' && dlg.contains(cur)) return;
    returnEl = cur;
  }

  function restoreFocus() {
    const back = returnEl;
    returnEl = null;
    if (back && typeof back.focus === 'function' && back.isConnected !== false) {
      try { back.focus(); } catch (e) {}
    }
  }

  function disarm() {
    const doc = document;
    if (onKey && doc && doc.removeEventListener) doc.removeEventListener('keydown', onKey, false);
    if (onPop && root.removeEventListener) root.removeEventListener('popstate', onPop, true);
    onKey = null;
    onPop = null;
  }

  function restoreSheetEntry() {
    let h = null;
    try { h = root.history || null; } catch (e) { return; }
    if (!h || typeof h.pushState !== 'function') return;
    let st = null;
    try { st = h.state; } catch (e) { return; }
    if (st && st.tt === 'sheet') return;
    const d = st && typeof st.d === 'number' && st.d > 0 && st.d < 64 ? Math.floor(st.d) : 0;
    let can = true;
    try {
      const ua = root.navigator && root.navigator.userActivation;
      if (ua) can = !!ua.isActive;
    } catch (e) {}
    try {
      if (d && !can && typeof h.replaceState === 'function') h.replaceState({ tt: 'sheet', d: d }, '');
      else h.pushState({ tt: 'sheet', d: d + 1 }, '');
    } catch (e) {}
  }

  function onDialogKey(e) {
    if (!dlg || !e || foreignModal()) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      if (e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      dismiss();
      return;
    }
    if (e.key !== 'Tab') return;
    const box = dlg.querySelector && dlg.querySelector('[role="dialog"]');
    const list = focusables(box);
    if (!list.length) {
      e.preventDefault();
      if (box && box.focus) { try { box.focus(); } catch (err) {} }
      return;
    }
    const doc = document;
    const cur = doc.activeElement;
    let i = -1;
    for (let n = 0; n < list.length; n++) if (list[n] === cur) i = n;
    const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i < 0 || i >= list.length - 1 ? 0 : i + 1);
    e.preventDefault();
    e.stopPropagation();
    try { list[next].focus(); } catch (err) {}
  }

  function onDialogPop(e) {
    if (!dlg || !phoneSettingsSheet()) return;
    if (e && typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    dismiss();
    restoreSheetEntry();
  }

  function arm() {
    const doc = document;
    if (!onKey && doc && doc.addEventListener) {
      onKey = onDialogKey;
      doc.addEventListener('keydown', onKey, false);
    }
    if (!onPop && root.addEventListener) {
      onPop = onDialogPop;
      root.addEventListener('popstate', onPop, true);
    }
  }

  function closeDlg(restore) {
    if (!dlg) { if (restore) restoreFocus(); return; }
    const page = dlg;
    dlg = null;
    disarm();
    if (page._dupObs) {
      try { page._dupObs.disconnect(); } catch (e) {}
      page._dupObs = null;
    }
    runTeardown(page);
    if (page.remove) page.remove();
    else if (page.parentNode) page.parentNode.removeChild(page);
    if (restore) restoreFocus();
  }

  function dismiss() { closeDlg(true); }

  function normText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }
  function markDup(el, on) {
    if (!el || !el.classList) return;
    if (on) el.classList.add('ttsetdup');
    else el.classList.remove('ttsetdup');
  }
  function sweepDupHeads(root, title, nested) {
    if (!root || typeof root.querySelectorAll !== 'function' || !title) return;
    const heads = root.querySelectorAll('.c7hd');
    for (let i = 0; i < heads.length; i++) {
      const hd = heads[i];
      if (normText(hd.textContent) === title) { markDup(hd, true); continue; }
      markDup(hd, false);
      const kids = hd.children;
      if (!kids || kids.length < 2) continue;
      for (let k = 0; k < kids.length; k++) markDup(kids[k], normText(kids[k].textContent) === title);
    }
    if (nested) return;
    const backs = root.querySelectorAll('button.c7close');
    for (let i = 0; i < backs.length; i++) markDup(backs[i], normText(backs[i].textContent) === 'Back');
  }
  function watchDupHeads(root, title, nested) {
    sweepDupHeads(root, title, nested);
    if (typeof MutationObserver !== 'function') return null;
    let obs = null;
    try {
      obs = new MutationObserver(() => sweepDupHeads(root, title, nested));
      obs.observe(root, { childList: true, subtree: true, characterData: true });
    } catch (e) { return null; }
    return obs;
  }

  function dialog(spec) {
    const doc = document;
    ensureCss();
    rememberOpener();
    const nested = !!dlg;
    closeDlg(false);
    const ov = doc.createElement('div');
    ov.className = 'ttsetdlg ttsetpage';
    if (spec.keep) ov.dataset.ttkeep = spec.keep;
    if (spec.title) ov.dataset.ttpage = spec.title;
    ov._spec = spec;
    const box = doc.createElement('div');
    box.className = 'ttsetbox ttui';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'ttsetdlgtitle');
    const hd = doc.createElement('div');
    hd.className = 'ttsetdh';
    const title = doc.createElement('h2');
    title.className = 'ttsetdt';
    title.id = 'ttsetdlgtitle';
    title.textContent = spec.title || 'Settings';
    const x = doc.createElement('button');
    x.type = 'button';
    x.className = 'ttsetdx';
    x.setAttribute('aria-label', 'Close');
    x.textContent = '\u00d7';
    x.addEventListener('click', (e) => {
      if (e && e.preventDefault) e.preventDefault();
      dismiss();
    });
    hd.appendChild(title);
    hd.appendChild(x);
    const body = doc.createElement('div');
    body.className = 'ttsetpb';
    box.appendChild(hd);
    box.appendChild(body);
    ov.appendChild(box);
    ov.addEventListener('click', (e) => { if (e && e.target === ov) dismiss(); });
    dlg = ov;
    body._page = ov;
    if (doc.body && doc.body.appendChild) doc.body.appendChild(ov);
    ov._dupObs = watchDupHeads(body, title.textContent, nested);
    arm();
    try { x.focus(); } catch (e) {}
    return body;
  }

  function open(spec) {
    spec = spec || {};
    if (!host && !spec.standalone && typeof ensureFn === 'function') {
      try { ensureFn(); } catch (e) {}
    }
    return dialog(spec);
  }

  function back() {
    if (dlg) {
      const spec = dlg._spec;
      const resume = spec && typeof spec.onBack === 'function';
      closeDlg(!resume);
      if (resume) { try { spec.onBack(); } catch (e) {} }
      return;
    }
    if (host && typeof host.back === 'function') { host.back(); return; }
    dropSoloPages();
    widen(basePx);
  }

  function backToList() {
    if (dlg) { closeDlg(true); return; }
    if (host && typeof host.backToList === 'function') { host.backToList(); return; }
    back();
  }

  function pageOpen() {
    if (dlg && dlg.isConnected !== false) return true;
    if (host && typeof host.pageOpen === 'function') return !!host.pageOpen();
    const page = document.querySelector && document.querySelector('.ttsetdlg');
    return !!(page && page.isConnected !== false);
  }

  const api = {
    bind: bind, unbind: unbind, open: open, back: back, backToList: backToList, pageOpen: pageOpen,
    setEnsure: setEnsure, setWiden: setWiden, setBase: setBase, base: base, widen: widen,
  };
  if (typeof root.__ttSettingsWiden === 'function') setWiden(root.__ttSettingsWiden);
  root.__ttSettingsFrame = api;
})();
