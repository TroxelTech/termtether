(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const V = window.__ttShellViews = window.__ttShellViews || {};
  if (V.sessions) return;
  const D = () => window.__ttShellDom, M = () => window.__ttShellModel;
  const CLOSED_KEY = 'termtetherTreeClosed';

  function readClosed() {
    try { const o = JSON.parse(localStorage.getItem(CLOSED_KEY) || '{}'); return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; }
  }
  function writeClosed(o) { try { localStorage.setItem(CLOSED_KEY, JSON.stringify(o)); } catch (e) {} }
  const cleanWs = (v) => String(v || '').replace(/[^A-Za-z0-9._ -]/g, '-').trim();

  function mount(host, ctx) {
    const { h, iconBtn, confirmBtn, clear, icon } = D();
    const api = ctx.api;
    const confirmCloses = () => !!(api.confirmCloses && api.confirmCloses());
    let filter = '';
    const closed = readClosed();
    host.setTitle('Workspaces');
    const desk = ctx.mode !== 'sheet';

    const sortB = iconBtn('sort', '', (e) => {
      const r = sortB.getBoundingClientRect ? sortB.getBoundingClientRect() : { left: 0, bottom: 0 };
      const cur = M().sortMode(api.sortMode());
      ctx.menu(r.left, r.bottom + 2, M().SORTS.map((m) => [(m === cur ? '✓ ' : '') + 'Sort: ' + M().SORT_TEXT[m], () => setSort(m)]));
    });
    function setSort(m) { api.setSortMode(m); paintSort(); paint(); }
    const paintSort = () => {
      const m = M().sortMode(api.sortMode());
      sortB.classList.toggle('tton', m !== 'index');
      sortB.title = 'Sort: ' + M().SORT_TEXT[m];
      sortB.setAttribute('aria-label', sortB.title);
      sortB.dataset.sort = m;
    };
    paintSort();
    const plusB = desk ? iconBtn('plus', 'New workspace', () => newWs()) : iconBtn('plus', 'New window', () => newWindow(api.myWs()));
    if (desk) host.acts.appendChild(plusB);
    host.acts.appendChild(sortB);
    if (!desk) host.acts.appendChild(plusB);
    host.acts.appendChild(iconBtn('collapse', 'Collapse all', () => {
      const d = ctx.data();
      (d.sessions || []).forEach((s) => { closed[s] = M().ackIds(d.notifs, s); });
      writeClosed(closed); paint();
    }));


    const flt = h('input', {
      class: 'ttfltin', type: 'text', attrs: { placeholder: 'Filter windows', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Filter windows' },
      on: { input: () => { filter = flt.value; paint(); }, keydown: (e) => { if (e.key === 'Escape') { flt.value = ''; filter = ''; paint(); api.refocus(); } } },
    });
    const tree = h('div', { class: 'ttscroll', attrs: { role: 'tree' } });
    host.body.appendChild(h('label', { class: 'ttflt' }, icon('search'), flt));
    host.body.appendChild(tree);

    const back = () => { if (ctx.back) ctx.back(); else { api.closeSheet(); api.refocus(); } ctx.reload(); };

    function newWindow(ws) {
      api.winAct('new', '', ws ? '&s=' + encodeURIComponent(ws) : '', true).then((r) => {
        if (r && r.target) api.switchWin(r.target, ws || String(r.target).split(':')[0], () => ctx.done());
        else api.toast('Could not create window');
        ctx.reload();
      });
    }
    function renameWindow(w) {
      api.editSheet('Edit window ' + w.index, [
        { label: 'Name', value: w.name },
        { label: 'Number (move / renumber)', value: w.index, numeric: true },
      ], (v) => {
        const nm = v[0], idx = parseInt(v[1], 10);
        const renamed = (nm !== '' && nm !== w.name) ? api.winAct('rename', w.key, '&name=' + encodeURIComponent(nm)) : Promise.resolve({ ok: true });
        renamed.then(() => (Number.isInteger(idx) && idx !== w.index)
          ? api.winAct('move', w.key, '&n=' + idx).then((r) => { if (!r || !r.ok) api.toast('Number ' + idx + ' is taken'); })
          : null).then(back);
      }, back);
    }
    function closeWindow(w) { api.winAct('kill', w.key).then(() => ctx.reload()); }
    function renameWs(s) {
      api.editSheet('Rename workspace', [{ label: 'Workspace name', value: s }], (v) => {
        const clean = cleanWs(v[0]);
        if (!clean || clean === s) { back(); return; }
        api.winAct('renamews', '', '&from=' + encodeURIComponent(s) + '&name=' + encodeURIComponent(clean)).then((r) => {
          if (r && r.ok) { if (api.myWs() === s) api.setMyWs(clean); if (closed[s]) { delete closed[s]; writeClosed(closed); } api.toast('Workspace → ' + clean); }
          else api.toast('Rename failed (name taken?)');
          back();
        });
      }, back);
    }
    function newWs() {
      api.editSheet('New workspace', [{ label: 'Workspace name', value: '' }], (v) => {
        const nm = cleanWs(v[0]);
        if (!nm) { back(); return; }
        api.winAct('newsession', '', '&name=' + encodeURIComponent(nm)).then((r) => {
          if (r && r.ok && r.switched !== false) api.setMyWs(nm);
          else if (r && r.ok) api.toast('Workspace created — pick it in Nav');
          else api.toast('Could not create workspace');
          back();
        });
      }, back);
    }
    function pick(w) {
      api.switchWin(w.key, w.session, () => { ctx.done(); });
      setTimeout(() => ctx.reload(), 700);
    }
    function winMenu(e, w) {
      const items = [
        ['Open', () => pick(w)],
        ['Rename…', () => renameWindow(w)],
        ['Move to workspace…', () => api.moveWindow(w.key, w.index, w.name, w.session, ctx.data().sessions || [])],
        ['Open in new window', () => api.openWinNewWindow(w.session, w.index)],
      ];
      if (w.notif) items.push(['Mark as read', () => api.clearNotif(w.key).then(() => ctx.reload())]);
      items.push(['New window here', () => newWindow(w.session)]);
      items.push(['Close window', () => closeWindow(w), confirmCloses() ? 'Close window — confirm?' : undefined]);
      ctx.menu(e.clientX, e.clientY, items);
    }
    function sessMenu(e, s) {
      ctx.menu(e.clientX, e.clientY, [
        ['New window', () => newWindow(s.name)],
        ['Rename workspace…', () => renameWs(s.name)],
        ['Open in new tab', () => api.openWsTab(s.name)],
        ['New workspace…', () => newWs()],
      ]);
    }

    const atBtn = (e) => {
      const b = e && e.currentTarget && e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : null;
      return b ? { clientX: Math.max(4, b.right - 190), clientY: b.bottom + 2 } : { clientX: (e && e.clientX) || 0, clientY: (e && e.clientY) || 0 };
    };

    const SYM_ICON = { input: 'bell', working: 'hourglass', done: 'check' };
    const SYM_CLASS = { input: 'ttbell', working: 'ttbusy', exit: 'ttexit', done: 'ttdone' };
    function symEl(x, more) {
      if (!x) return null;
      const title = more && more.length ? [x.label].concat(more).join('\n') : x.label;
      const props = { class: 'ttsym ' + SYM_CLASS[x.sym], title, attrs: { role: 'img', 'aria-label': x.label } };
      if (x.sym === 'exit') return h('span', Object.assign(props, { text: String(x.code) }));
      return h('span', props, icon(SYM_ICON[x.sym]));
    }
    function sessRow(s) {
      const row = h('div', {
        class: 'ttrow ttsess' + (s.open ? ' ttopen' : '') + (s.cur ? ' ttcur' : ''), attrs: { tabindex: '0', role: 'treeitem', 'aria-expanded': s.open ? 'true' : 'false' },
        data: { session: s.name },
        on: {
          click: () => {
            if (filter) return;
            if (s.open) closed[s.name] = M().ackIds(ctx.data().notifs, s.name); else delete closed[s.name];
            writeClosed(closed); paint();
          },
          keydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); } },
          contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); sessMenu(e, s); },
        },
      },
      h('span', { class: 'tttw' }, icon('chev')),
      s.open ? null : symEl(s.roll, s.roll && s.roll.sym === 'input' ? s.alertMsgs : null),
      h('span', { class: 'ttname', text: s.name }),
      h('span', { class: 'ttmeta', text: String(s.count) }),
      h('span', { class: 'ttacts' },
        iconBtn('plus', 'New window in ' + s.name, () => newWindow(s.name)),
        iconBtn('pencil', 'Rename workspace', () => renameWs(s.name)),
        iconBtn('more', 'More workspace actions', (e) => sessMenu(atBtn(e), s))));
      return row;
    }
    const sheetMsg = (w) => (ctx.mode === 'sheet' && w.notif && w.msg) ? w.msg : '';
    function nameCell(w) {
      const nm = h('span', { class: 'ttname', text: w.name || '(unnamed)' });
      const m = sheetMsg(w);
      return m ? h('span', { class: 'ttnmcol' }, nm, h('span', { class: 'ttwmsg', text: m, attrs: { 'aria-hidden': 'true' } })) : nm;
    }
    const costOf = (w) => { const c = window.__ttAgentCost, t = c && c.text(w.key); return t ? ' · ' + t : ''; };
    const costTip = (w) => { const c = window.__ttAgentCost; return (c && c.tip && c.tip(w.key)) || ''; };
    const winTitle = (w) => w.session + ':' + w.index + ' ' + (w.name || '(unnamed)') + ' · ' + w.text + (w.msg ? '\n' + w.msg : '') + (w.preview ? '\n' + w.preview : '');
    let shown = new Map();
    function winRow(w) {
      const row = h('div', {
        class: 'ttrow ttwin' + (w.here ? ' ttsel' : '') + (sheetMsg(w) ? ' tthasmsg' : ''), attrs: { tabindex: '0', role: 'treeitem', 'aria-selected': w.here ? 'true' : 'false' },
        title: winTitle(w),
        data: { key: w.key },
        on: {
          click: () => pick(w),
          keydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(w); } },
          contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); winMenu(e, w); },
          auxclick: (e) => { if (e.button === 1) { e.preventDefault(); api.openWinNewWindow(w.session, w.index); } },
          mousedown: (e) => { if (e.button === 1) e.preventDefault(); },
        },
      },
      h('span', { class: 'ttidx', text: String(w.index) }),
      api.agentIconEl(w.cmd),
      symEl(w.sym),
      nameCell(w),
      h('span', { class: 'ttstate ttmeta', text: w.text + (w.age ? ' · ' + w.age : '') + (w.panes > 1 ? ' · ' + w.panes + 'p' : '') + costOf(w), title: costTip(w) }),
      h('span', { class: 'ttacts' },
        iconBtn('pencil', 'Rename', () => renameWindow(w)),
        iconBtn('more', 'More window actions', (e) => winMenu(atBtn(e), w)),
        confirmBtn('x', 'Close window', 'Click again to close window ' + w.index, () => closeWindow(w), api.toast, confirmCloses)));
      shown.set(w.key, { row, w });
      return row;
    }
    function relabel(keys) {
      if (String(filter).trim()) { paint(); return; }
      if (M().sortMode(api.sortMode()) === 'alpha') {
        const now = M().treeKeys(treeNow(ctx.data()));
        const drawn = Array.prototype.map.call(tree.children, (c) => (c.dataset && c.dataset.key) || (c.dataset && c.dataset.session ? c.dataset.session + '/' : '')).filter(Boolean);
        if (now.join('\n') !== drawn.join('\n')) { paint(); return; }
      }
      const byKey = {};
      (ctx.data().windows || []).forEach((x) => { byKey[x.session + ':' + x.index] = x; });
      keys.forEach((k) => {
        const e = shown.get(k), x = byKey[k];
        if (!e || !x) return;
        e.w.name = x.name || '';
        const nm = e.row.querySelector('.ttname');
        if (nm) nm.textContent = e.w.name || '(unnamed)';
        e.row.title = winTitle(e.w);
      });
    }
    function reselect() {
      const sel = M().selection(ctx.data(), api.myWs());
      const here = new Set(sel.here);
      shown.forEach((e, k) => {
        const on = here.has(k);
        e.w.here = on;
        e.row.classList.toggle('ttsel', on);
        e.row.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      Array.prototype.forEach.call(tree.children, (c) => {
        if (c.dataset && c.classList.contains('ttsess')) c.classList.toggle('ttcur', c.dataset.session === sel.cur);
      });
    }
    const sessRowOf = (name) => Array.prototype.find.call(tree.children, (c) => c.dataset && c.dataset.session === name && c.classList.contains('ttsess')) || null;
    let lastSessions = null;
    const treeNow = (d) => M().buildTree(d, { sort: api.sortMode(), filter, closed, myWs: api.myWs() });
    function paint() {
      const d = ctx.data();
      const top = tree.scrollTop;
      const ae = document.activeElement;
      let fKey = '', fSess = '';
      if (ae && ae.parentNode === tree) { fKey = (ae.dataset && ae.dataset.key) || ''; fSess = (ae.dataset && ae.dataset.session) || ''; }
      if (d.ok && d.sessions && d.sessions.length) {
        const rn = M().sessionRenames(lastSessions, d.sessions);
        Object.keys(rn).forEach((o) => {
          if (closed[o]) { closed[rn[o]] = closed[o]; delete closed[o]; writeClosed(closed); }
          if (fSess === o) fSess = rn[o];
          if (fKey.indexOf(o + ':') === 0) fKey = rn[o] + fKey.slice(o.length);
        });
        lastSessions = d.sessions.slice();
      }
      shown = new Map();
      clear(tree);
      if (d.loading && !d.windows) { tree.appendChild(h('div', { class: 'ttnote', text: 'Loading windows…' })); return; }
      if (!d.ok) {
        tree.appendChild(h('div', { class: 'ttnote ttwarn', text: api.winsErrText(d) }));
        tree.appendChild(h('button', { class: 'ttlink', type: 'button', text: '↻ Retry', on: { click: () => ctx.reload() } }));
        return;
      }
      const re = M().reopened(closed, d.notifs);
      if (re.length) { re.forEach((s) => { delete closed[s]; }); writeClosed(closed); }
      const t = treeNow(d);
      if (!t.some((s) => s.wins.length)) tree.appendChild(h('div', { class: 'ttnote', text: filter ? 'No windows match' : 'No windows' }));
      t.forEach((s) => {
        tree.appendChild(sessRow(s));
        if (s.open) s.wins.forEach((w) => tree.appendChild(winRow(w)));
      });
      if (!desk) tree.appendChild(h('button', { class: 'ttlink', type: 'button', text: '＋ New workspace', on: { click: () => newWs() } }));
      tree.scrollTop = top;
      if (fKey || fSess) {
        const again = fKey ? (shown.get(fKey) || {}).row : sessRowOf(fSess);
        if (again) { try { again.focus(); } catch (e) {} }
      }
    }
    const off = ctx.onData((d, info) => {
      if (!info || !(info.names || info.active)) { paint(); return; }
      if (info.names) relabel(info.names);
      if (info.active) reselect();
    });
    const offNames = ctx.watchNames ? ctx.watchNames() : null;
    window.addEventListener('tt-agent-cost', paint);
    paint();
    return {
      unmount() { off(); if (offNames) offNames(); window.removeEventListener('tt-agent-cost', paint); },
      focus() { try { flt.focus(); } catch (e) {} },
      repaint: paint,
      reload: () => ctx.reload(),
    };
  }

  V.sessions = { title: 'Workspaces', icon: 'sessions', mount };
})();
