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
    if (!V.quickstart) V.quickstart = { title: TITLE, mount, rows: quickstartRows, all: allRows, pick: pickHighlight, card };
    return { showQuickstart };
  };

  const ROUTE = '/__termtether/quickstart';
  const TITLE = 'Feature highlights';
  const localHere = () => /^tt-[a-z2-7]{16}\.localhost$/i.test(String(location.hostname || ''));

  const UNREAD = 'Could not read this setting';

  function notifsShown() { return false; }

  const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok', gemini: 'Gemini' };
  function agentAccessSwitch(a, cli) {
    if (!a || a.ok !== true) return { on: false, busy: true, note: UNREAD };
    const list = (x) => (Array.isArray(x) ? x.filter((c) => typeof c === 'string') : []);
    const name = (c) => (Object.prototype.hasOwnProperty.call(AGENT_NAMES, c) ? AGENT_NAMES[c] : c);
    const reg = list(a.registered), inst = list(a.installed), unk = list(a.unknown);
    const missing = inst.filter((c) => reg.indexOf(c) < 0 && unk.indexOf(c) < 0);
    const has = 'Registered with: ' + (reg.length ? reg.map(name).join(', ') : 'none yet') + '.'
      + (missing.length ? ' Not yet: ' + missing.map(name).join(', ') + '.' : '')
      + (unk.length ? ' Could not read the config of: ' + unk.map(name).join(', ') + ' (add it by hand).' : '');
    const c = typeof a.cli === 'string' && a.cli ? a.cli : (cli || 'termtether');
    if (a.state === 'off') {
      return { on: false, locked: true, note: 'Turned off on this box.' + (typeof a.enable === 'string' && a.enable ? ' Turn it on: ' + a.enable : '') };
    }
    if (!inst.length) return { on: false, locked: true, note: 'No Claude Code, Codex, Grok or Gemini found on this machine yet.' };
    if (!missing.length) {
      if (!reg.length) return { on: false, locked: true, note: has };
      if (a.state === 'running') return { on: true, locked: true, note: has + ' To remove it: ' + c + ' box-mcp unregister' };
      if (a.state === 'stopped') return { on: false, note: has + ' Installed, but not running. Switching restarts it in a short setup window. If it stops again: ' + c + ' doctor' };
    }
    return { on: false, note: has + ' Switching opens a short setup window in your terminal.' };
  }

  function quickstartRows(s) {
    const rows = [{
      id: 'updates', title: 'Updates',
      what: 'New TermTether versions install themselves.',
      show: 'A release ships → this TermTether installs it → this tab reconnects in a few seconds. tmux and your sessions keep running.',
      sw: { on: s.updates === true, busy: s.updates == null, note: s.updates == null ? UNREAD : '' },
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
      link: 'Add a trusted person', go: 'people',
      sw: { on: s.collab === true, busy: s.collab == null, note: s.collab == null ? UNREAD : 'Needs Social on. Takes effect at once.' },
    });
    if (!(s.agents && s.agents.ok === true && s.agents.state === 'unavailable')) rows.push({
      id: 'agents', title: 'Agent access',
      what: 'Lets Claude Code, Codex, Grok and Gemini on this box see your panes, dispatch work to each other, and notify you.',
      show: 'Ask Claude to start a Codex in a new window and hand it a task.',
      foot: 'An agent session that is already running has to restart before it sees the tools.',
      sw: agentAccessSwitch(s.agents, s.cli),
    });
    return rows;
  }

  const MORE = [
    { id: 'files', title: 'Files', link: 'Open Files', go: 'files',
      what: 'Browse, preview, upload and download files on this machine, next to your terminal.',
      show: 'An agent writes report.md → open it here, on your phone, without leaving the session.' },
    { id: 'snippets', title: 'Snippets', link: 'Open Snippets', go: 'snippets',
      what: 'Save the commands and prompts you type often, and run one with a tap.',
      show: 'Deploy → git pull && npm ci && npm run build' },
    { id: 'forwards', title: 'HTTP Forwarding', link: 'Open HTTP Forwarding', go: 'ports', online: true,
      what: 'Open web apps running on this machine from anywhere, privately.',
      show: 'npm run dev listens on port 3000 → add 3000 → open it on your phone.' },
    { id: 'share', title: 'Sharing', link: 'Open Sharing', go: 'share', online: true,
      what: 'Let someone else watch or use this terminal from their own browser. You choose which, and can remove them at any time.',
      show: 'Invite a teammate as read-only to watch an agent work.' },
  ];
  function allRows(s) { return quickstartRows(s).map((r) => Object.assign({ tour: true }, r)).concat(MORE.filter((r) => !(s.local && r.online))); }

  function pickHighlight(rows, hl, rand) {
    if (!hl || hl.on !== true) return null;
    const left = rows.filter((r) => hl.gone.indexOf(r.id) < 0 && !(r.sw && r.sw.busy));
    if (hl.today) return left.find((r) => r.id === hl.last) || null;
    const other = left.filter((r) => r.id !== hl.last);
    const from = other.length ? other : left;
    const weight = (r) => (r.tour || hl.seen.indexOf(r.id) >= 0 ? 1 : 6) * (r.sw && !r.sw.on ? 3 : 1);
    let at = rand() * from.reduce((n, r) => n + weight(r), 0);
    for (const r of from) { at -= weight(r); if (at < 0) return r; }
    return from[from.length - 1] || null;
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
    + '.ttqsf button.ttqsd{background:var(--ttpri);color:var(--ttonpri);border-color:transparent}'
    + '.ttqsc{margin:8px 0 12px;padding:10px 12px 12px;border:1px solid var(--ttline2);border-radius:12px}.ttqsc .ttqsr{border-top:0;padding:4px 0 0}'
    + '.ttqsk{color:var(--ttdim);font-size:12px}.ttqsc .ttqsf button{flex:0 1 auto;padding:0 12px;font-size:13px}';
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

  const newState = () => ({ cli: '', local: localHere(), updates: null, push: 'off', collab: null, agents: null });
  function readState(st, paint, miss) {
    const read = (path, key, of, refused = null) => getJson(path).then((d) => { st[key] = of(d); paint(); },
      (e) => { miss(e); st[key] = e && e.status === 403 ? refused : null; paint(); });
    return Promise.all([
      read('/__termtether/autoupdate', 'updates', (d) => !!(d && d.on)),
      read('/__termtether/box-mcp', 'agents', (d) => d || null),
      st.local ? null : read('/__termtether/collab/setup', 'collab', (d) => !!(d && d.collab), false),
    ]);
  }
  function go(to) {
    if (to === 'people') { if (typeof _tb.showPeople === 'function') _tb.showPeople(); return; }
    if (to === 'share') { _tb.showShare(); return; }
    if (deskOn() && _tb._shell) { _tb._shell.show(to, { refresh: true }); return; }
    if (_tb._phone) { if (to === 'files') _tb._phone.sheet(to); else _tb._phone.sheet('tools', { seg: to }); return; }
    if (to === 'files') _tb.browseFiles(); else if (to === 'snippets') _tb.showSnippets(); else _tb.showSettings();
  }
  function drawRow(r, flip, wait) {
    const row = el('div', 'ttqsr'); row.dataset.row = r.id;
    const hd = el('div', 'ttqsh'); hd.appendChild(el('span', '', r.title));
    if (r.sw) hd.appendChild(rowSwitch(r, flip));
    row.appendChild(hd);
    const why = el('div', '', r.what);
    if (r.id === 'collab') why.id = 'ttqs-collab-why';
    row.appendChild(why);
    row.appendChild(el('div', 'ttqsx', r.show));
    if (r.link) {
      const plain = r.go === 'ports' && !(deskOn() && _tb._shell) && !_tb._phone;
      const a = el('button', 'ttqsl', plain ? 'Settings → HTTP Forwarding' : r.link); a.type = 'button';
      onTap(a, () => go(r.go));
      row.appendChild(a);
    }
    if (r.sw && r.sw.note && !(wait && r.sw.note === UNREAD)) row.appendChild(el('div', 'ttqsn', r.sw.note));
    if (r.foot) row.appendChild(el('div', 'ttqsn', r.foot));
    if (r.id === 'collab') {
      const swEl = hd.querySelector('[role="switch"]');
      if (swEl) swEl.setAttribute('aria-describedby', 'ttqs-collab-why');
    }
    return row;
  }
  function rowSwitch(r, flip) {
    const Tog = window.__ttToggle;
    if (Tog && typeof Tog.create === 'function') {
      const b = Tog.create({
        label: r.sw.on ? 'On' : 'Off',
        ariaLabel: r.title,
        checked: !!r.sw.on,
        disabled: !!(r.sw.busy || r.sw.locked),
        pending: !!r.sw.busy,
        secure: r.id === 'collab' ? 'off' : undefined,
        onToggle(next) { flip(r.id, next, b); },
      });
      return b;
    }
    const b = el('button', 'ttqsw', r.sw.on ? 'On' : 'Off');
    b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(!!r.sw.on));
    b.setAttribute('aria-label', r.title); b.disabled = !!(r.sw.busy || r.sw.locked);
    onTap(b, () => flip(r.id, !r.sw.on, b));
    return b;
  }
  const flipper = (st, paint, back) => function flip(id, next, b) {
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
      postBody('/__termtether/settings', { key: 'collab.enabled', value: !!next })
        .then(() => getJson('/__termtether/collab/setup'))
        .then((d) => { st.collab = !!(d && d.collab); paint(); },
          (e) => { toast(e && e.status === 403 ? 'Turn on Social first' : 'Could not change collaboration'); paint(); });
    } else if (id === 'agents') {
      if (next) _tb.setupWindow('box-mcp', back);
      else paint();
    }
  };

  let _from = '';
  let _tour = false;
  function mount(host, ctx) {
    css();
    host.setTitle(TITLE);
    const root = el('div', 'ttqs ttscroll'); host.body.appendChild(root);
    const tour = _tour;
    let qs = null, said = false, gone = false;
    const st = newState();
    const R = window.__ttShellRetry;
    let missed = false;
    const link = R ? R.watch(null, (kind, was, text) => {
      if (gone || !missed) return;
      if (kind === 'up') { if (was) load(); } else if (!R.retext(root, text)) paint();
    }) : null;
    const miss = (e) => { if (R && R.isLinkErr(e)) missed = true; };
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
    const flip = flipper(st, paint, () => showQuickstart(0, tour));
    function flipDaily(id, next, b) {
      if (b && typeof b.set === 'function') b.set({ pending: true });
      postBody(ROUTE, { action: next ? 'resume' : 'stop' }).then((d) => { qs = d; _tb._qs = d; paint(); },
        () => { toast('Could not save that'); paint(); });
    }
    function paint() {
      if (gone) return;
      const key = (b) => ((b.closest('[data-row]') || { dataset: {} }).dataset.row || '') + '|' + (b.getAttribute('role') || b.textContent);
      const a = document.activeElement, had = a && a !== root && root.contains(a) ? key(a) : '';
      root.textContent = '';
      root.appendChild(el('p', '', tour
        ? 'A short tour of what this TermTether can do. Turn things on or off here, or later in Settings → Getting started.'
        : 'What this TermTether can do. Turn things on or off here, or open them.'));
      const wait = missed && link ? link.text : '';
      if (wait) root.appendChild(R.note(wait));
      st.push = pushEnabled() ? 'on' : (pushBlockedHere() || !('Notification' in window) ? 'blocked' : 'off');
      st.cli = (qs && qs.cli) || st.cli;
      for (const r of tour ? quickstartRows(st) : allRows(st)) root.appendChild(drawRow(r, flip, wait));
      const hl = !tour && qs && qs.highlights;
      if (hl) {
        const row = el('div', 'ttqsr'); row.dataset.row = 'daily';
        const hd = el('div', 'ttqsh'); hd.appendChild(el('span', '', 'One a day in Settings'));
        hd.appendChild(rowSwitch({ id: 'daily', title: 'One a day in Settings', sw: { on: hl.on } }, flipDaily));
        row.appendChild(hd);
        row.appendChild(el('div', '', 'Settings → Overview shows one of these each day.'));
        root.appendChild(row);
      }
      const ft = el('div', 'ttqsf');
      const skip = el('button', '', 'Skip for now'); skip.type = 'button'; onTap(skip, () => leave('skipped'));
      const done = el('button', 'ttqsd', 'Done'); done.type = 'button'; onTap(done, () => leave('done'));
      if (tour) ft.appendChild(skip);
      ft.appendChild(done); root.appendChild(ft);
      const back = had && Array.prototype.find.call(root.querySelectorAll('button'), (b) => key(b) === had);
      if (back) back.focus();
    }
    function load() {
      missed = false;
      getJson(ROUTE).then((d) => { qs = d; _tb._qs = d; paint(); }, (e) => { miss(e); quiet(e); paint(); });
      readState(st, paint, miss);
    }
    paint(); load();
    return {
      reload: load,
      repaint: paint,
      unmount() { gone = true; if (link) link.stop(); record('skipped'); },
    };
  }

  function card(host, d, rand) {
    if (!isOwnerUi() || !d || !d.highlights || !d.highlights.on) return Promise.resolve();
    css();
    const st = newState(); st.cli = d.cli || '';
    let id = '', over = '', lost = null;
    const R = window.__ttShellRetry;
    const flip = flipper(st, paint, () => _tb.showSettings());
    const say = (action, body, then) => postBody(ROUTE, Object.assign({ action: action }, body)).then((v) => { _tb._qs = v; then(); },
      () => toast('Could not save that'));
    function paint() {
      const r = id && allRows(st).find((x) => x.id === id);
      host.textContent = '';
      if (over) { host.appendChild(el('div', 'ttqs ttqsc', over)).setAttribute('role', 'status'); return; }
      if (!r) return;
      const box = el('div', 'ttqs ttqsc'); box.dataset.highlight = id;
      box.appendChild(el('div', 'ttqsk', 'Feature highlight'));
      box.appendChild(drawRow(r, flip));
      const ft = el('div', 'ttqsf');
      const btn = (text, fn) => { const b = el('button', '', text); b.type = 'button'; onTap(b, fn); ft.appendChild(b); };
      btn('Dismiss', () => say('dismiss', { id: id }, () => { id = ''; paint(); }));
      btn('Stop showing these', () => say('stop', {}, () => { over = 'Stopped. Feature highlights, under Getting started, keeps the full list and turns these back on.'; paint(); }));
      box.appendChild(ft); host.appendChild(box);
    }
    return readState(st, () => { if (id) paint(); }, (e) => { if (R && R.isLinkErr(e)) lost = e || new Error('link'); }).then(() => {
      if (lost) throw lost;
      const r = pickHighlight(allRows(st), d.highlights, rand || Math.random);
      if (!r) return;
      id = r.id; paint();
      if (!d.highlights.today) postBody(ROUTE, { action: 'seen', id: id }).then((v) => { _tb._qs = v; }, quiet);
    });
  }

  function showQuickstart(auto, tour) {
    if (!isOwnerUi()) { if (!auto) ownerOnlyToast(); return; }
    if (auto && document.getElementById('termtethersheet')) return;
    _from = auto || tour === true ? '' : 'settings';
    _tour = !!auto || tour === true;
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
