(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const S = window.__ttShell = window.__ttShell || {};
  if (S.mountPhone) return;
  const D = () => window.__ttShellDom, VIEWS = () => window.__ttShellViews || {};
  const MARKER = { sessions: 'wins', files: 'file', snippets: 'snip', settings: 'settings', ports: 'fwd', chat: 'chat' };
  const chatOn = () => !!(window.__ttChat && window.__ttChat.state().on);
  const SEGS = [['snippets', 'Snippets'], ['ports', 'HTTP Forwarding']], SEGKEY = 'termtetherToolsSeg';
  let partSegs = [], ownerNow = () => false;
  const TAKEN = ['tools', 'pane', 'type'];
  const segs = () => (chatOn() ? SEGS.concat([['chat', 'Chat']]) : SEGS).concat(ownerNow() ? partSegs.filter((x) => VIEWS()[x[0]]) : []);
  const lastSeg = () => {
    let v = '';
    try { v = localStorage.getItem(SEGKEY) || ''; } catch (e) {}
    return v !== 'snippets' && segs().some((x) => x[0] === v) ? v : 'snippets';
  };

  const PHONE_CSS = `
#termtetherbar .c7row.c7tabs{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:0;padding:0;overflow:visible;margin-top:2px}
#termtetherbar .c7tabs button.tttab{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;height:54px;min-width:0;
padding:0;margin:0;background:none;border:0;color:var(--tttab);font:500 10.5px/1 system-ui,sans-serif;position:relative;touch-action:manipulation;
-webkit-tap-highlight-color:transparent;cursor:pointer}
#termtetherbar .c7tabs button.tttab svg{width:21px;height:21px;stroke:currentColor;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
#termtetherbar .c7tabs button.tttab.tton{color:var(--tttabon)}
#termtetherbar .c7tabs button.tttab.tton::before{content:"";position:absolute;top:0;left:25%;right:25%;height:2px;background:var(--ttmark);border-radius:0 0 2px 2px}
#termtetherbar .c7tabs button.tttab:active{color:var(--tttabon)}` +
  `
#termtetherbar .c7tabs button.tttab .c7ndot{position:absolute;top:9px;right:auto;left:calc(50% + 7px);width:8px;height:8px;min-width:0;padding:0;
border-radius:50%;background:var(--ttbadge);box-shadow:0 0 0 2px var(--ttbar);pointer-events:none}
#termtetherbar.c7locked .c7tabs button.tttab{opacity:.45}
#termtethersheet.c7tabsheet{bottom:auto;align-items:flex-end}
#termtethersheet.c7tabsheet .c7box.ttsheet{max-width:none;max-height:none;height:min(72vh,600px);max-height:100%;display:flex;flex-direction:column;
padding:0 0 4px;border-radius:12px 12px 0 0;background:var(--ttside);box-shadow:0 -12px 32px rgba(0,0,0,.55);overflow:hidden;box-sizing:border-box}
#termtethersheet.c7tabsheet .ttgrab{width:36px;height:4px;border-radius:2px;background:var(--ttline2);margin:8px auto 0;flex:none}
#termtethersheet.c7tabsheet .ttsheeth{height:40px;display:flex;align-items:center;gap:2px;padding:0 6px 0 14px;font:600 11px system-ui,sans-serif;
letter-spacing:.08em;text-transform:uppercase;color:var(--ttmute);flex:none}
#termtethersheet.c7tabsheet .ttsheeth .ttt{flex:1}
#termtethersheet.c7tabsheet .ttsheeth .ttsideacts{display:flex;gap:2px}
#termtethersheet.c7tabsheet .ttsheetb{display:flex;flex-direction:column;flex:1;min-height:0}
#termtethersheet.c7tabsheet .ttib{width:36px;height:36px}
#termtethersheet.c7tabsheet .ttib svg{width:18px;height:18px}
#termtethersheet.c7tabsheet .ttrow{height:40px;font-size:14px}
#termtethersheet.c7tabsheet .ttsess{height:40px}
#termtethersheet.c7tabsheet .ttacts{display:flex}
#termtethersheet.c7tabsheet .ttrow .ttmeta{display:none}
#termtethersheet.c7tabsheet .ttrow.ttwin .ttstate{display:inline;max-width:40%}` +
  `
#termtethersheet.c7tabsheet .ttrow.ttwin.tthasmsg{height:auto;min-height:40px;padding-top:4px;padding-bottom:4px}
#termtethersheet.c7tabsheet .ttnmcol{display:flex;flex-direction:column;flex:1;min-width:0;gap:1px}
#termtethersheet.c7tabsheet .ttnmcol .ttname{flex:none}
#termtethersheet.c7tabsheet .ttwmsg{font-size:12px;line-height:1.3;color:var(--ttmute);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#termtethersheet.c7tabsheet .ttflt{height:36px}
#termtethersheet.c7tabsheet .ttfltin{font-size:16px}
#termtethersheet.c7tabsheet .ttset{min-height:44px;font-size:14px}
#termtethersheet.c7tabsheet .ttfsb{height:36px;padding:0 14px}
#termtethersheet.c7tabsheet .c7cseg{flex:none;margin:0 12px 6px}
#termtethersheet.c7tabsheet .c7cseg button{height:32px;min-height:0;font-size:13px}` +
  `
html.tt-pill #termtetherbar .c7tabs button.tttab.tton::before{content:none}
html.tt-pill #termtetherbar .c7tabs button.tttab.tton svg{background:var(--ttsel);border-radius:14px;padding:3px 14px;box-sizing:content-box}
html.tt-pill #termtetherbar button.c7b{border-color:transparent}
html.tt-pill #termtetherbar.c7locked .c7row button.c7b{border-color:var(--ttline2)}
html.tt-pill #termtethersheet button.c7it{border-color:transparent}
`;

  function mountPhone(api, store) {
    const { h, icon, iconBtn, clear } = D();
    if (!document.getElementById('ttphonecss')) {
      const st = document.createElement('style'); st.id = 'ttphonecss'; st.textContent = PHONE_CSS; document.head.appendChild(st);
    }
    let tabs = [];
    let lastRow = null, lastItems = [];
    const F = () => window.__ttShell.full;
    let mounted = null, mountedView = '';

    function openView() {
      const compose = document.getElementById('termtethercompose');
      if (compose) return compose.getAttribute('data-mode') === 'talk' ? '' : 'type';
      const sh = document.getElementById('termtethersheet');
      if (!sh || !sh.dataset) return '';
      if (sh.dataset.view) return sh.dataset.view;
      if (sh.dataset.pane) return 'pane';
      for (const v of Object.keys(MARKER)) if (sh.dataset[MARKER[v]]) return MARKER[v] === 'snip' || MARKER[v] === 'fwd' || MARKER[v] === 'chat' ? 'tools' : v;
      return '';
    }
    function paintTabs() {
      const v = openView();
      const up = F() ? F().on() : '';
      tabs.forEach((t) => {
        if (!t.full) { t.el.classList.toggle('tton', !!t.view && t.view === v); return; }
        const at = up === t.full, name = at ? 'Terminal' : t.v.title;
        if (t.el.title === name) return;
        clear(t.el); t.el.appendChild(icon(at ? 'terminal' : t.v.icon)); t.el.appendChild(document.createTextNode(name));
        t.el.title = name; t.el.setAttribute('aria-label', name);
      });
    }
    try { new MutationObserver(paintTabs).observe(document.body, { childList: true }); } catch (e) {}

    function renderTabs(row, items) {
      lastRow = row; lastItems = items;
      clear(row);
      row.classList.add('c7tabs');
      row.setAttribute('role', 'tablist');
      const full = ownerNow() && F() ? F().offered().filter((v) => VIEWS()[v.name]) : [];
      const sw = full.map((v) => {
        const el = h('button', { class: 'tttab', type: 'button', attrs: { role: 'tab' }, data: { full: v.name } });
        api.onTap(el, () => { api.closeSheet(); F().toggle(v.name); });
        return { el, full: v.name, v };
      });
      tabs = items.map(([id, fn, ic, label, view]) => {
        const el = h('button', { class: 'tttab', type: 'button', title: label, attrs: { 'aria-label': label, role: 'tab' } }, icon(ic || 'more'), label);
        if (view === 'sessions') { el.id = 'termtether-listbtn'; }
        api.onTap(el, () => {
          const open = openView();
          if (view && open === view) { api.closeSheet(); api.refocus(); return; }
          if (view === 'type' && open === 'type') return;
          fn(el);
        });
        return { el, view, id };
      });
      const at = tabs.findIndex((t) => t.view === 'type') + 1;
      tabs.splice(at || tabs.length, 0, ...sw);
      tabs.forEach((t) => row.appendChild(t.el));
      paintTabs();
      paintChatDot();
    }

    function placer(ov) {
      const vv = window.visualViewport;
      let raf = 0;
      const place = () => {
        raf = 0;
        const row = document.querySelector('#termtetherbar .c7tabs');
        const top = row && row.getBoundingClientRect ? row.getBoundingClientRect().top : 0;
        const ih = window.innerHeight || 0;
        const edge = (top > 0 && top <= ih) ? top : ih;
        ov.style.top = '0px';
        ov.style.height = Math.max(0, Math.round(edge)) + 'px';
      };
      const soon = () => { if (!raf) raf = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(place); };
      ov._place = soon;
      if (vv) { vv.addEventListener('resize', soon); vv.addEventListener('scroll', soon); }
      window.addEventListener('tt-kb', soon);
      place();
      [150, 350].forEach((t) => setTimeout(place, t));
    }

    let pick = null;
    function sheet(view, opts) {
      opts = opts || {};
      const tools = view === 'tools';
      const want = tools ? (segs().some((x) => x[0] === opts.seg) ? opts.seg : lastSeg()) : view;
      const V = VIEWS()[want];
      if (!V) return;
      const cur = document.getElementById('termtethersheet');
      if (cur && cur.dataset && cur.dataset.view === view && mounted && mountedView === view) {
        if (tools && pick && want !== pick.on) { pick(want); return; }
        if (opts.path != null && mounted.open) mounted.open(opts.path);
        else if (opts.refresh) { if (mounted.reload) mounted.reload(); else if (mounted.repaint) mounted.repaint(); }
        return;
      }
      api.closeSheet();
      const title = h('span', { class: 'ttt' });
      const acts = h('span', { class: 'ttsideacts' });
      const body = h('div', { class: 'ttsheetb' });
      const box = h('div', { class: 'c7box ttui ttsheet', attrs: { role: 'dialog' } },
        h('div', { class: 'ttgrab' }),
        h('div', { class: 'ttsheeth' }, title, acts, iconBtn('x', 'Close', () => { api.closeSheet(); api.refocus(); })),
        body);
      const ov = h('div', { class: 'c7tabsheet', attrs: { id: 'termtethersheet' }, data: { view } });
      if (!tools) ov.dataset[MARKER[view]] = '1';
      ov.appendChild(box);
      ov.addEventListener('mousedown', (e) => { if (e.target === ov) api.closeSheet(); });
      const ctx = {
        api, mode: 'sheet', data: store.data, reload: store.reload, onData: store.onData, menu: api.menu,
        watchNames: () => store.watchNames(() => true),
        done: () => { api.closeSheet(); api.refocus(); },
        back: () => sheet(view, { refresh: true, seg: on }),
      };
      if (opts.path != null) ctx.path = opts.path;
      const wantsData = view === 'sessions';
      const host = { body, acts, setTitle: (t) => { title.textContent = t; } };
      const drop = (m) => { try { if (m && m.unmount) m.unmount(); } catch (e) {} };
      let mine = null, on = '';
      if (tools) {
        const btns = segs().map(([v, label]) => h('button', { type: 'button', text: label, data: { seg: v }, attrs: { 'aria-pressed': 'false' } }));
        const sw = h('div', { class: 'c7cseg', attrs: { role: 'group', 'aria-label': 'Tools' } }, ...btns);
        box.insertBefore(sw, body);
        const p = (v) => {
          drop(mine); clear(body); clear(acts);
          ['snippets', 'ports', 'chat'].forEach((x) => { delete ov.dataset[MARKER[x]]; });
          if (MARKER[v]) ov.dataset[MARKER[v]] = '1';
          btns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.seg === v)));
          p.on = on = v;
          try { localStorage.setItem(SEGKEY, v); } catch (e) {}
          mounted = mine = VIEWS()[v].mount(host, ctx);
          mountedView = view;
        };
        pick = p;
        p.keys = segs().map((x) => x[0]).join();
        btns.forEach((b) => api.onTap(b, () => { if (b.dataset.seg !== on) p(b.dataset.seg); }));
        p(want);
      } else {
        mounted = mine = V.mount(host, ctx);
        mountedView = view;
      }
      const myPick = tools ? pick : null;
      ov._teardown = () => {
        drop(mine);
        if (mounted === mine) { mounted = null; mountedView = ''; }
        if (myPick && pick === myPick) pick = null;
        if (wantsData) store.want(false);
      };
      document.body.appendChild(ov);
      placer(ov);
      if (wantsData) { store.want(true); store.reload(); }
    }

    function badge(count) {
      const t = tabs.find((x) => x.view === 'sessions');
      if (!t) return false;
      const el = t.el, n = Math.max(0, Number(count) || 0);
      const base = el.dataset.label || (el.dataset.label = el.getAttribute('aria-label') || 'Nav');
      let dot = el.querySelector('.c7ndot');
      if (!n) {
        if (dot) dot.remove();
        el.setAttribute('aria-label', base); el.title = base;
        return true;
      }
      if (!dot) { dot = h('span', { class: 'c7ndot', attrs: { 'aria-hidden': 'true' } }); el.appendChild(dot); }
      const label = base + ', ' + n + (n === 1 ? ' notification' : ' notifications');
      el.setAttribute('aria-label', label); el.title = label;
      return true;
    }

    let chatN = 0;
    function paintChatDot() {
      const t = tabs.find((x) => x.view === 'tools');
      if (!t) return;
      const el = t.el;
      const base = el.dataset.label || (el.dataset.label = el.getAttribute('aria-label') || 'Tools');
      let dot = el.querySelector('.c7ndot');
      if (!chatN) { if (dot) dot.remove(); el.setAttribute('aria-label', base); el.title = base; return; }
      if (!dot) { dot = h('span', { class: 'c7ndot', attrs: { 'aria-hidden': 'true' } }); el.appendChild(dot); }
      const label = base + ', ' + chatN + ' unread ' + (chatN === 1 ? 'message' : 'messages');
      el.setAttribute('aria-label', label); el.title = label;
    }
    ownerNow = () => !!(api.isOwner && api.isOwner());
    if (typeof api.onPartViews === 'function') api.onPartViews((list) => {
      partSegs = list.filter((v) => !v.full && !MARKER[v.name] && TAKEN.indexOf(v.name) < 0).map((v) => [v.name, v.title]);
      const fulls = (ownerNow() && F() ? F().offered().filter((v) => VIEWS()[v.name]) : []).map((v) => v.name).join();
      if (lastRow && fulls !== tabs.filter((t) => t.full).map((t) => t.full).join()) renderTabs(lastRow, lastItems);
      if (pick && pick.keys !== segs().map((x) => x[0]).join()) { const on = pick.on; api.closeSheet(); sheet('tools', { seg: on }); }
    });
    if (F()) F().subscribe(paintTabs);
    const C = window.__ttChat;
    if (C) {
      C.attach(api, 'phone', { open: () => sheet('tools', { seg: 'chat', refresh: true }), settings: () => sheet('settings') });
      C.subscribe((s) => { chatN = s.on ? s.unread : 0; paintChatDot(); });
    }

    return {
      renderTabs,
      badge,
      sheet,
      paintTabs,
      isOpen: (view) => openView() === view,
    };
  }

  S.mountPhone = mountPhone;
})();
