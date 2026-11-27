(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.quickstartSheet) return;
  let _tb, closeSheet, deskOn, disablePush, enablePush, getJson, hookSheetKeyboard, isOwnerUi, onTap, ownerOnlyToast, postBody,
    postJson, pushBlockedHere, pushEnabled, quiet, refocus, toast;
  P.quickstartSheet = (api) => {
    _tb = api;
    ({
      closeSheet, deskOn, disablePush, enablePush, getJson, hookSheetKeyboard, isOwnerUi, onTap, ownerOnlyToast, postBody,
      postJson, pushBlockedHere, pushEnabled, quiet, refocus, toast,
    } = api);
    const V = window.__ttShellViews = window.__ttShellViews || {};
    if (!V.quickstart) V.quickstart = { title: 'Quick start', mount, rows: quickstartRows };
    return { showQuickstart };
  };

  const ROUTE = '/__termtether/quickstart';
  const localHere = () => /^tt-[a-z2-7]{16}\.localhost$/i.test(String(location.hostname || ''));

  function notifsShown() { return false; }

  function quickstartRows(s) {
    const rows = [{
      id: 'updates', title: 'Updates',
      what: 'New TermTether versions install themselves.',
      show: 'A release ships → this TermTether installs it → this tab reconnects in a few seconds. tmux and your sessions keep running.',
      sw: { on: s.updates === true, busy: s.updates == null, note: s.updates == null ? 'Could not read this setting' : '' },
    }];
    if (notifsShown()) rows.push({
      id: 'notifs', title: 'Notifications',
      what: 'This device buzzes when an agent needs you, even with the tab closed.',
      show: '🔔 claude · api:2 — Needs you: allow the edit to server.ts?',
      sw: s.push === 'blocked' ? { on: false, busy: true, note: 'Alerts show while a tab is open. Push is not available in this browser.' }
        : { on: s.push === 'on', note: 'On this device only.' },
    });
    if (!s.local) rows.push({
      id: 'collab', title: 'Collaboration',
      what: 'Less secure when on. Work with people you trust. The people you trust get some influence over your agents.',
      show: 'Another TermTether asks to open a channel here, and you accept it once.',
      link: 'Add a trusted person',
      sw: { on: s.collab === true, busy: s.collab == null, note: s.collab == null ? 'Could not read this setting' : 'Switching opens a short setup window in your terminal.' },
    });
    return rows;
  }

  const CSS = '.ttqs{padding:4px 12px 12px;color:var(--tttext);font:13px/1.45 system-ui}'
    + '.ttqs p{margin:0 0 8px;color:var(--ttdim)}'
    + '.ttqsr{border-top:1px solid var(--ttline2);padding:10px 0}'
    + '.ttqsh{display:flex;align-items:center;gap:8px;font-weight:600}.ttqsh span{flex:1}'
    + '.ttqsx{margin:6px 0 4px;padding:6px 8px;border-radius:8px;background:var(--ttraise);font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;word-break:break-word}'
    + '.ttqsn{color:var(--ttdim);font-size:12px}'
    + '.ttqsh button.c7tog{width:auto;flex:0 0 auto;min-height:32px;margin:0;padding:4px 8px;gap:8px}'
    + '.ttqsh button.c7tog .c7togchip{color:var(--ttsoft);background:transparent;border:1px solid var(--ttline)}'
    + '.ttqsw{min-width:52px;min-height:32px;border:1px solid var(--ttline2);border-radius:16px;background:var(--ttraise);color:var(--tttext);font:600 12px system-ui}'
    + '.ttqsw[aria-checked=true]{background:var(--ttpri);color:var(--ttonpri);border-color:transparent}.ttqsw:disabled{opacity:.5}'
    + '.ttqsl{display:inline-block;margin:6px 0 2px;padding:0;border:0;background:none;color:var(--ttaccent);font:600 13px/1.4 system-ui;text-decoration:underline;text-underline-offset:2px;cursor:pointer;text-align:left}'
    + '.ttqsf{display:flex;gap:8px;padding-top:10px}.ttqsf button{flex:1;min-height:40px;border-radius:10px;border:1px solid var(--ttline2);background:none;color:var(--tttext);font:600 14px system-ui}'
    + '.ttqsf button.ttqsd{background:var(--ttpri);color:var(--ttonpri);border-color:transparent}';
  function css() {
    if (document.getElementById('ttqscss')) return;
    const st = document.createElement('style'); st.id = 'ttqscss'; st.textContent = CSS;
    (document.head || document.body).appendChild(st);
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  let _from = '';
  function mount(host, ctx) {
    css();
    host.setTitle('Quick start');
    const root = el('div', 'ttqs ttscroll'); host.body.appendChild(root);
    let qs = null, said = false, gone = false;
    const st = { cli: '', local: localHere(), updates: null, push: 'off', collab: null };
    function record(how) {
      if (said || !qs || !(qs.show || qs.dot)) return Promise.resolve();
      said = true;
      return postBody(ROUTE, { action: how }).then((d) => { qs = d; _tb._qs = d; }, (e) => { said = false; quiet(e); });
    }
    function leave(how) {
      record(how);
      const back = _from; _from = '';
      if (ctx && ctx.mode === 'sheet') { closeSheet(); if (back) _tb.showSettings(); else refocus(); return; }
      if (deskOn() && _tb._shell) { _tb._shell.show(back ? 'settings' : 'sessions', { refresh: true }); return; }
      closeSheet(); refocus();
    }
    function paint() {
      if (gone) return;
      root.textContent = '';
      root.appendChild(el('p', '', 'A short tour of what this TermTether can do. Turn things on or off here, or later in Settings → Getting started.'));
      st.push = pushEnabled() ? 'on' : (pushBlockedHere() || !('Notification' in window) ? 'blocked' : 'off');
      st.cli = (qs && qs.cli) || st.cli;
      for (const r of quickstartRows(st)) {
        const row = el('div', 'ttqsr'); row.dataset.row = r.id;
        const hd = el('div', 'ttqsh'); hd.appendChild(el('span', '', r.title));
        if (r.sw) hd.appendChild(rowSwitch(r));
        row.appendChild(hd);
        const why = el('div', '', r.what);
        if (r.id === 'collab') why.id = 'ttqs-collab-why';
        row.appendChild(why);
        row.appendChild(el('div', 'ttqsx', r.show));
        if (r.link) {
          const a = el('button', 'ttqsl', r.link); a.type = 'button';
          onTap(a, () => { if (typeof _tb.showPeople === 'function') _tb.showPeople(); });
          row.appendChild(a);
        }
        if (r.sw && r.sw.note) row.appendChild(el('div', 'ttqsn', r.sw.note));
        if (r.id === 'collab') {
          const swEl = hd.querySelector('[role="switch"]');
          if (swEl) swEl.setAttribute('aria-describedby', 'ttqs-collab-why');
        }
        root.appendChild(row);
      }
      const ft = el('div', 'ttqsf');
      const skip = el('button', '', 'Skip for now'); skip.type = 'button'; onTap(skip, () => leave('skipped'));
      const done = el('button', 'ttqsd', 'Done'); done.type = 'button'; onTap(done, () => leave('done'));
      ft.appendChild(skip); ft.appendChild(done); root.appendChild(ft);
    }
    function rowSwitch(r) {
      const Tog = window.__ttToggle;
      if (Tog && typeof Tog.create === 'function') {
        const b = Tog.create({
          label: r.sw.on ? 'On' : 'Off',
          ariaLabel: r.title,
          checked: !!r.sw.on,
          disabled: !!r.sw.busy,
          pending: !!r.sw.busy,
          secure: r.id === 'collab' ? 'off' : undefined,
          onToggle(next) { flip(r.id, next, b); },
        });
        return b;
      }
      const b = el('button', 'ttqsw', r.sw.on ? 'On' : 'Off');
      b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(!!r.sw.on));
      b.setAttribute('aria-label', r.title); b.disabled = !!r.sw.busy;
      onTap(b, () => flip(r.id, !r.sw.on, b));
      return b;
    }
    function flip(id, next, b) {
      if (b && typeof b.set === 'function') b.set({ pending: true });
      else if (b) b.disabled = true;
      if (id === 'updates') {
        postJson('/__termtether/autoupdate').then((d) => { st.updates = !!(d && d.on); paint(); },
          () => { toast('Could not change updates'); paint(); });
      } else if (id === 'notifs') {
        const p = next ? enablePush(true) : disablePush();
        Promise.resolve(p).then(paint, paint);
        setTimeout(paint, 3000);
      } else if (id === 'collab') {
        _tb.setupWindow(next ? 'collab' : 'collab-off', () => showQuickstart());
      }
    }
    function load() {
      getJson(ROUTE).then((d) => { qs = d; _tb._qs = d; paint(); }, quiet);
      getJson('/__termtether/autoupdate').then((d) => { st.updates = !!(d && d.on); paint(); }, () => { st.updates = null; paint(); });
      if (!st.local) getJson('/__termtether/collab/setup').then((d) => { st.collab = !!(d && d.collab); paint(); }, () => { st.collab = null; paint(); });
    }
    paint(); load();
    return {
      reload: load,
      repaint: paint,
      unmount() { gone = true; record('skipped'); },
    };
  }

  function showQuickstart(auto) {
    if (!isOwnerUi()) { if (!auto) ownerOnlyToast(); return; }
    if (auto && document.getElementById('termtethersheet')) return;
    _from = auto ? '' : 'settings';
    if (deskOn() && _tb._shell) { closeSheet(); _tb._shell.show('quickstart', { refresh: true, focus: !auto }); return; }
    if (_tb._phone) { _tb._phone.sheet('quickstart', { refresh: true }); return; }
    closeSheet();
    const ov = el('div', 'c7center'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov);
    const box = el('div', 'c7box'); ov.appendChild(box);
    const hd = el('div', 'c7hd'); box.appendChild(hd);
    const body = el('div'); box.appendChild(body);
    const m = mount({ body, setTitle: (t) => { hd.textContent = t; } }, { mode: 'sheet' });
    ov._teardown = () => m.unmount();
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
    document.body.appendChild(ov);
  }
})();
