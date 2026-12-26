(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const S = window.__ttShell = window.__ttShell || {};
  if (S.mountDesktop) return;
  const D = () => window.__ttShellDom, M = () => window.__ttShellModel, VIEWS = () => window.__ttShellViews || {};
  const ST = () => window.__ttShellStack;
  const KEY_W = 'termtetherSideW', KEY_OPEN = 'termtetherSideOpen', KEY_VIEW = 'termtetherSideView';
  const KEY_STACK = 'termtetherSideStack';
  const KEY_COMPOSE = 'termtetherComposeMode';
  const composeMode = () => (lsGet(KEY_COMPOSE) === 'talk' ? 'talk' : 'type');
  const KEY_FIT_MS = 250;
  const BOOT_VIEWS = ['sessions', 'settings'];
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  const SHELL_CSS = `
.ttui{font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--tttext)}
#ttshell{display:none}
html.tt-desk #ttshell{display:block}
html.tt-desk:not(.tt-keys) #termtetherbar{display:none!important}
html.tt-desk #terminal-container{position:fixed!important;top:30px!important;left:var(--tt-left,44px)!important;right:0!important;
bottom:24px!important;width:auto!important;height:auto!important;margin:0!important;overflow:hidden}` +
  `
html.tt-desk.tt-keys #termtetherbar{left:var(--tt-left,44px)!important;right:0;transform:none!important;box-shadow:none;padding-top:0;padding-bottom:4px}
html.tt-desk.tt-keys #termtetherbar .c7gripnotif,html.tt-desk.tt-keys #termtetherbar .c7grip,html.tt-desk.tt-keys #termtetherbar .c7row:not(.c7ess){display:none!important}
html.tt-desk.tt-keys #termtetherbar .c7ess{display:flex!important}
html.tt-desk.tt-keys:not(.tt-connecting) #termtetherbar{display:block!important}
html.tt-desk.tt-keys #terminal-container{bottom:calc(24px + var(--tt-keys-h,56px))!important}
.ttui button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0;margin:0}
.ttui button:focus-visible,.ttui input:focus-visible,.ttui [tabindex]:focus-visible{outline:1px solid var(--ttaccent);outline-offset:-1px}
.ttui svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;flex:none}
#ttshell .ttact,#ttshell .ttside,#ttshell .tthead,#ttshell .ttstatus{position:fixed;z-index:2147483000;box-sizing:border-box}
#ttshell .ttact{left:0;top:0;bottom:24px;width:44px;background:var(--ttact);border-right:1px solid var(--ttline);display:flex;flex-direction:column;align-items:center;padding:4px 0;gap:2px}
#ttshell .ttbrand{font:700 11px ui-monospace,Menlo,monospace;color:var(--ttgreen);height:30px;display:grid;place-items:center}
#ttshell .ttspacer{flex:1}
#ttshell .ttab{position:relative;width:44px;height:40px;display:grid;place-items:center;color:var(--ttdim)}
#ttshell .ttab:hover{color:var(--ttsoft)}
#ttshell .ttab.tton{color:var(--tttext)}
#ttshell .ttab.tton::before{content:"";position:absolute;left:0;top:8px;bottom:8px;width:2px;background:var(--ttmark);border-radius:0 2px 2px 0}
#ttshell .ttbadge{position:absolute;right:6px;top:5px;min-width:15px;height:15px;padding:0 3px;box-sizing:border-box;border-radius:8px;background:var(--ttred);color:var(--ttonbadge);font:600 9.5px/15px system-ui,sans-serif;text-align:center}
#ttshell .ttside{left:44px;top:0;bottom:24px;width:var(--tt-sw,280px);background:var(--ttside);border-right:1px solid var(--ttline);display:flex;flex-direction:column;min-height:0}
#ttshell.ttclosed .ttside{display:none}
#ttshell .ttsideh{height:34px;display:flex;align-items:center;gap:2px;padding:0 6px 0 14px;font:600 11px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--ttmute);flex:none}
#ttshell .ttsideh .ttt{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ttshell .ttsideacts{display:flex;gap:2px}
#ttshell .ttsideb{display:flex;flex-direction:column;flex:1;min-height:0}
#ttshell .ttsidetop{flex:none;padding-top:8px}
#ttshell .ttsidetop:empty{display:none}
#ttshell .ttstack{display:flex;flex-direction:column;flex:1;min-height:0}
#ttshell .ttsec{display:flex;flex-direction:column;flex:1 1 0px;min-height:0;overflow:hidden}
#ttshell .ttstack>.ttsec:not(.ttcol){min-height:72px}
#ttshell .ttsec.ttcol>.ttsideb,#ttshell .ttsec.ttcol>.ttsecb,#ttshell .ttsec.ttcol .ttsech .ttsideacts,#ttshell .ttsec.ttcol .ttsideh .ttsideacts{display:none}
#ttshell .ttsecb{display:flex;flex-direction:column;flex:1;min-height:0}
#ttshell .ttsech{height:24px;display:flex;align-items:center;gap:2px;padding:0 6px 0 4px;font:600 11px system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--ttmute);border-top:1px solid var(--ttline);flex:none}
#ttshell .ttsectw{flex:1;min-width:0;height:24px;display:flex;align-items:center;gap:2px;text-align:left;letter-spacing:inherit;text-transform:inherit;font:inherit;color:inherit}
#ttshell .ttsectw:hover,#ttshell .ttmulti .ttt:hover{color:var(--tttext)}
#ttshell .ttsectw .ttt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ttshell .ttmulti .ttt{cursor:pointer}
#ttshell .tttoptw{width:16px;margin-left:-10px}
#ttshell .ttsash{flex:none;height:5px;margin:-2px 0 -3px;position:relative;z-index:4;cursor:row-resize;touch-action:none}
#ttshell .ttsash.ttinert{cursor:default;pointer-events:none}
#ttshell .ttsash:hover,#ttshell .ttsash.ttdrag,#ttshell .ttsash:focus-visible{outline:0;background:linear-gradient(180deg,transparent 2px,var(--ttaccent) 2px,var(--ttaccent) 4px,transparent 4px)}
.ttui .ttib{width:24px;height:24px;display:grid;place-items:center;border-radius:4px;color:var(--ttmute)}
.ttui .ttib svg{width:14px;height:14px}
.ttui .ttib:hover{background:var(--tthover);color:var(--tttext)}
.ttui .ttib.tton{color:var(--ttmark)}
.ttui .ttib.ttarmed{color:var(--ttred)}
#ttshell .ttresizer{position:absolute;right:-3px;top:0;bottom:0;width:6px;cursor:col-resize;z-index:5;touch-action:none}
#ttshell .ttresizer:hover,#ttshell .ttresizer.ttdrag,#ttshell .ttresizer:focus-visible{outline:0;background:linear-gradient(90deg,transparent 2px,var(--ttaccent) 2px,var(--ttaccent) 4px,transparent 4px)}
.ttui .ttflt{margin:0 10px 6px;display:flex;align-items:center;gap:6px;background:var(--ttfield);border:1px solid var(--ttline2);border-radius:4px;padding:0 8px;height:26px;color:var(--ttdim);flex:none}
.ttui .ttflt svg{width:14px;height:14px}
.ttui .ttfltin{flex:1;background:none;border:0;outline:0;color:var(--tttext);font:12.5px system-ui,sans-serif;min-width:0}
.ttui .ttscroll{overflow:auto;flex:1;min-height:0;padding-bottom:8px;overscroll-behavior:contain}
.ttui .ttrow{display:flex;align-items:center;gap:6px;height:24px;padding:0 6px 0 8px;cursor:pointer;white-space:nowrap;color:var(--ttsoft);position:relative;user-select:none}
.ttui .ttrow:hover{background:var(--tthover)}
.ttui .ttrow.ttsel{background:var(--ttsel);color:var(--tttext)}
.ttui .ttrow.ttsel::after{content:"";position:absolute;inset:0;border:1px solid var(--ttselline);border-radius:inherit;pointer-events:none}
.ttui .tttw{width:16px;display:grid;place-items:center;color:var(--ttdim);flex:none}
.ttui .tttw svg{width:12px;height:12px;transition:transform .12s}
.ttui .ttopen .tttw svg{transform:rotate(90deg)}
.ttui .ttname{overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0}
.ttui .ttmeta{color:var(--ttdim);font-size:11.5px;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis}
.ttui .ttacts{display:none;gap:1px}
.ttui .ttrow:hover .ttacts,.ttui .ttrow:focus-within .ttacts{display:flex}
.ttui .ttrow:hover .ttmeta,.ttui .ttrow:focus-within .ttmeta{display:none}
.ttui .ttrow:hover .tttw,.ttui .ttrow:hover .ttidx,.ttui .ttrow.ttsel .tttw,.ttui .ttrow.ttsel .ttmeta,.ttui .ttrow.ttsel .ttidx{color:var(--ttdimon)}
.ttui .ttsess{font-weight:600;color:var(--tttext);height:26px}
.ttui .ttsess.ttsys{font-weight:400;color:var(--ttsoft);opacity:.75}
.ttui .ttcount{font:600 10.5px system-ui,sans-serif;color:var(--ttred);display:flex;align-items:center;gap:2px}
.ttui .ttcount svg{width:11px;height:11px}
.ttui .ttwin{padding-left:20px}
.ttui .ttidx{font:11.5px ui-monospace,Menlo,monospace;color:var(--ttdim);min-width:14px;text-align:right;flex:none}
.ttui .c7ag{display:inline-block;width:13px;height:13px;flex:none}
.ttui .c7ag svg{display:block;width:100%;height:100%;stroke:none}
.ttui .c7ag.c7agt{width:auto;height:auto;font-size:11px}
.ttui .ttwin .ttname{color:var(--tttext);flex:1 1 auto}
.ttui .ttwin .ttstate{flex:0 999 auto}
.ttui .ttwin.ttsel .ttname{font-weight:600}
.ttui .ttsym{display:flex;align-items:center;flex:none;color:var(--ttdim)}
.ttui .ttsym svg{width:12px;height:12px}
.ttui .ttbell{color:var(--ttred)}
.ttui .ttdone{color:var(--ttgreen)}
.ttui .ttunk{color:var(--ttwarn)}
.ttui .ttexit{font:10.5px ui-monospace,Menlo,monospace;font-variant-numeric:tabular-nums}
.ttui .ttnote{padding:8px 14px;color:var(--ttdim);font-size:12px;white-space:normal}
.ttui .ttnote.ttwarn{color:var(--ttwarn)}
.ttui .ttnote.ttreconn{color:var(--ttretry)}
.ttui .ttlink{display:block;padding:6px 14px;color:var(--ttmark);font-size:12px;text-align:left}
.ttui .ttlink:hover{text-decoration:underline}
.ttui .ttico{color:var(--ttdim);display:grid;place-items:center}
.ttui .ttico svg{width:14px;height:14px}
.ttui .ttico.ttdir{color:var(--ttaccent)}
.ttui .ttkey{font:10.5px ui-monospace,Menlo,monospace;color:var(--ttdim);border:1px solid var(--ttline2);border-radius:3px;padding:0 4px;min-width:8px;text-align:center}
.ttui .ttkey:empty{visibility:hidden}
.ttui .ttcmd{font:11.5px ui-monospace,Menlo,monospace;max-width:45%}
.ttui .ttset{display:flex;align-items:center;gap:8px;min-height:30px;padding:0 12px;color:var(--ttsoft);width:100%;box-sizing:border-box;text-align:left}
.ttui button.ttset:hover{background:var(--tthover)}
.ttui .ttsetl{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ttui .ttsetv{color:var(--ttdim);font-size:12px;max-width:55%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ttui .ttsetgrp{padding:10px 12px 4px;font:600 10.5px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--ttdim)}
.ttui .ttfsb{padding:0 8px;height:24px;border-radius:4px}
.ttui .ttfsb:hover{background:var(--tthover);color:var(--tttext)}
.ttui .ttfsn{min-width:22px;text-align:center;color:var(--tttext);font-variant-numeric:tabular-nums}
.ttui .ttfsb:disabled{opacity:.4;cursor:default}
.ttui .ttcopyl{white-space:normal;padding:5px 0}
.ttui .ttcopyv{font:500 12px/1.4 ui-monospace,monospace;color:var(--tttext);user-select:text}
.ttui .ttports{padding:2px 10px 8px}
.ttui .ttfwd button.c7it{background:var(--ttraise);border:1px solid var(--ttline2);border-radius:4px;padding:4px 8px;color:var(--ttsoft);font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ttui .ttfwd button.c7it:hover{background:var(--tthover);color:var(--tttext)}
.ttui .ttfwd .ttfwdport{margin:0 0 8px!important}
.ttui .ttfwd input{padding:4px 6px!important;font-size:12.5px;border-color:var(--ttline2)!important;background:var(--ttfield)!important}
#ttshell .tthead{top:0;left:var(--tt-left,44px);right:0;height:30px;display:flex;align-items:center;gap:6px;padding:0 6px 0 12px;border-bottom:1px solid var(--ttline);background:var(--ttbg);font-size:12px;color:var(--ttmute);white-space:nowrap;overflow:hidden}
#ttshell .tthead b{color:var(--tttext);font-weight:500;overflow:hidden;text-overflow:ellipsis}
#ttshell .ttsep{color:var(--ttdim)}
#ttshell .ttcrst{min-width:0;overflow:hidden;text-overflow:ellipsis}
#ttshell .ttgrow{flex:1}
#ttshell .ttgrp{flex:0 0 auto;display:flex;gap:1px;padding-left:6px;border-left:1px solid var(--ttline)}
#ttshell .ttstatus{left:0;right:0;bottom:0;height:24px;background:var(--ttact);border-top:1px solid var(--ttline);display:flex;align-items:center;font-size:11.5px;color:var(--ttmute);padding:0 4px;gap:2px;white-space:nowrap;overflow:hidden}
#ttshell .ttsb{height:24px;display:flex;align-items:center;gap:5px;padding:0 8px;overflow:hidden;text-overflow:ellipsis}
.ttui button.ttsb:hover{background:var(--tthover);color:var(--tttext)}
#ttshell .ttsb.tton{color:var(--ttmark)}
#ttshell .ttfullsw{display:flex}
#ttshell .ttfullsw .ttsb{width:84px}
#ttshell .ttsb[data-voice=connecting]{color:var(--ttwarn)}
#ttshell .ttsb[data-voice=connected]{color:var(--ttgreen)}
#ttshell .ttsb[data-voice=listening]{color:var(--ttred)}
#ttshell .ttsb[data-voice=muted]{color:var(--ttwarn)}
#ttshell .ttsb[data-min]{background:var(--tthover)}
#ttshell .ttsb[data-min]::before{content:'';width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
#ttshell .ttsb svg{width:13px;height:13px}
#ttshell .ttcdot{width:7px;height:7px;border-radius:50%;background:var(--ttdim);flex:none}
#ttshell .ttcdot.tt-ok{background:var(--ttgreen)} #ttshell .ttcdot.tt-warn{background:var(--ttamber)} #ttshell .ttcdot.tt-retry{background:var(--ttretry)} #ttshell .ttcdot.tt-off{background:var(--ttred)}
#ttshell .ttsb.ttalerts.tthas{color:var(--ttred)}
@media (pointer:coarse){.ttui .ttrow{height:32px}.ttui .ttsess{height:34px}.ttui .ttacts{display:flex}.ttui .ttrow .ttmeta{display:none}}
html.tt-desk #termtethercompose{left:auto!important;right:12px!important;bottom:32px!important;width:min(460px,calc(100vw - 32px));
border:1px solid #333;border-radius:8px;box-sizing:border-box;background:var(--ttpop)}
html.tt-desk.tt-keys #termtethercompose{bottom:calc(32px + var(--tt-keys-h,56px))!important}
html.tt-desk #termtethercompose .c7cta{min-height:84px;font-size:13px;background:var(--ttpopfield)}
html.tt-desk #termtethercompose button.c7cbtn{min-height:44px;min-width:44px;font-size:12.5px;border-radius:6px}` +
  `
html.tt-pill.tt-desk,html.tt-pill.tt-desk body{background:var(--ttact)!important}
html.tt-pill #ttshell .ttact,html.tt-pill #ttshell .ttside{border-right-color:transparent}
html.tt-pill #ttshell .ttstatus,html.tt-pill #ttshell .ttsech{border-top-color:transparent}
html.tt-pill #ttshell .tthead{border-top-left-radius:16px}
html.tt-pill #ttshell .ttab{isolation:isolate}
html.tt-pill #ttshell .ttab.tton::before{left:6px;right:6px;top:4px;bottom:4px;width:auto;background:var(--ttsel);border-radius:16px;z-index:-1}
html.tt-pill .ttui .ttflt{border-color:transparent;border-radius:15px;height:30px;padding:0 12px}
html.tt-pill .ttui .ttrow{margin:0 8px;border-radius:13px}
html.tt-pill #termtethermenu{border-color:transparent}
html.tt-pill.tt-desk #termtethercompose{border-color:var(--ttline2)}
`;

  function mountDesktop(api, storeIn) {
    const { h, icon, iconBtn, clear } = D();
    const Mo = M();
    if (!document.getElementById('ttshellcss')) {
      const st = document.createElement('style'); st.id = 'ttshellcss'; st.textContent = SHELL_CSS; document.head.appendChild(st);
    }
    const Sk = ST();
    let active = false, open = lsGet(KEY_OPEN) !== '0';
    let view = BOOT_VIEWS.indexOf(lsGet(KEY_VIEW)) >= 0 ? lsGet(KEY_VIEW) : 'sessions';
    const stored = lsGet(KEY_STACK);
    let stack = Sk.parse(stored, { off: ['chat'] });
    let heldChat = Sk.isDocked(Sk.parse(stored), 'chat') ? Sk.parse(stored) : null;
    const saveStack = () => lsSet(KEY_STACK, Sk.serialize(heldChat ? Sk.keep(stack, heldChat, 'chat') : stack));
    let width = Mo.clampSide(lsGet(KEY_W));
    let lastLeft = null, mounted = null, mountedView = '', badgeN = 0, conn = null, version = '';

    const store = storeIn || window.__ttShell.createStore(api);
    const reload = () => store.reload();
    store.onData(() => paintHead());
    let tick = null;

    const root = h('div', { class: 'ttui', attrs: { id: 'ttshell' } });
    const abBadge = h('span', { class: 'ttbadge', attrs: { hidden: '' } });
    const abBtns = {};
    const ab = (name, label, tip) => {
      const b = h('button', { class: 'ttab', type: 'button', title: tip || label, attrs: { 'aria-label': label }, data: { view: name }, on: { click: () => iconClick(name) } }, icon(name));
      abBtns[name] = b; return b;
    };
    const spacer = h('div', { class: 'ttspacer' });
    const hideAb = h('button', { class: 'ttab', type: 'button', data: { side: 'hide' }, on: { click: () => setOpen(!open) } }, icon('hide'));
    let hideIcon = 'hide';
    const act = h('nav', { class: 'ttact', attrs: { 'aria-label': 'Views' } },
      h('div', { class: 'ttbrand', title: 'termtether', text: 'tt%' }),
      ab('sessions', 'Workspaces', 'Workspaces (tmux sessions)'), ab('files', 'Files'), ab('snippets', 'Snippets'), ab('ports', 'HTTP Forwarding'),
      ab('chat', 'Chat'), spacer, hideAb, ab('settings', 'Settings'));
    abBtns.sessions.appendChild(abBadge);
    const chatBadge = h('span', { class: 'ttbadge', attrs: { hidden: '' } });
    abBtns.chat.appendChild(chatBadge);
    abBtns.chat.style.display = 'none';

    const sideTitle = h('span', { class: 'ttt' });
    const sideActs = h('span', { class: 'ttsideacts' });
    const sideBody = h('div', { class: 'ttsideb' });
    const sideTop = h('div', { class: 'ttsidetop' });
    const resizer = h('div', { class: 'ttresizer', title: 'Drag or use the arrow keys to resize · double-click to reset',
      attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize sidebar', tabindex: '0' } });
    const topTw = h('button', { class: 'ttib tttoptw', type: 'button', title: 'Collapse Workspaces', attrs: { 'aria-label': 'Collapse Workspaces', 'aria-expanded': 'true' }, on: { click: () => collapse(Sk.TOP) } }, h('span', { class: 'tttw' }, icon('chev')));
    sideTitle.addEventListener('click', () => { if (view === Sk.TOP && stack.open.length) collapse(Sk.TOP); });
    const sideHead = h('div', { class: 'ttsideh' }, topTw, sideTitle, sideActs);
    const topSec = h('div', { class: 'ttsec', data: { sec: 'top' } }, sideHead, sideBody);
    const stackEl = h('div', { class: 'ttstack' }, topSec);
    const lower = {};
    Sk.LOWER.forEach((name) => {
      const V = VIEWS()[name];
      const label = V ? V.title : name;
      const title = h('span', { class: 'ttt', text: label });
      const tw = h('button', { class: 'ttsectw ttopen', type: 'button', title: 'Collapse or expand ' + label, attrs: { 'aria-expanded': 'true' }, on: { click: () => collapse(name) } },
        h('span', { class: 'tttw' }, icon('chev')), title);
      const acts = h('span', { class: 'ttsideacts' });
      const body = h('div', { class: 'ttsecb' });
      const sash = h('div', { class: 'ttsash', title: 'Drag or use the arrow keys to resize · double-click to reset',
        attrs: { role: 'separator', 'aria-orientation': 'horizontal', tabindex: '0', 'aria-valuemin': '0', 'aria-valuemax': '100' }, data: { sash: name } });
      const el = h('div', { class: 'ttsec ttlow', data: { sec: name } },
        h('div', { class: 'ttsech' }, tw, acts, iconBtn('x', 'Close ' + label, () => closeSection(name))), body);
      el.style.display = 'none'; sash.style.display = 'none';
      stackEl.appendChild(sash); stackEl.appendChild(el);
      lower[name] = { name, label, el, sash, tw, title, acts, body, m: null };
    });
    const side = h('aside', { class: 'ttside', attrs: { 'aria-label': 'Sidebar' } }, sideTop, stackEl, resizer);

    const crSess = h('span'), crWin = h('b'), crState = h('span', { class: 'ttsep ttcrst' });
    let closeArmed = 0;
    const closeBtn = iconBtn('x', 'Close pane', () => {
      if (!(api.confirmCloses && api.confirmCloses())) { closeArmed = 0; closeBtn.classList.remove('ttarmed'); api.paneKill(); return; }
      if (closeArmed && Date.now() - closeArmed < 3000) { closeArmed = 0; closeBtn.classList.remove('ttarmed'); api.paneKill(); return; }
      closeArmed = Date.now(); closeBtn.classList.add('ttarmed'); api.toast('Press again to close the pane');
      setTimeout(() => { if (Date.now() - closeArmed >= 3000) { closeArmed = 0; closeBtn.classList.remove('ttarmed'); } }, 3100);
    });
    const moreBtn = iconBtn('more', 'More pane actions: break out, move, swap, layout, rotate', () => {
      const r = moreBtn.getBoundingClientRect ? moreBtn.getBoundingClientRect() : { left: 0, bottom: 0 };
      const x = r.left - 150, y = r.bottom + 4;
      api.menu(x, y, [
        ['Switch pane', () => api.paneAct('next')],
        null,
      ].concat(api.layoutItems(x, y), [
        null,
        ['Break out to new window', () => api.paneBreak()],
        ['Move pane into…', () => api.paneJoin()],
        ['Pull pane from…', () => api.panePull()],
        ['Swap with…', () => api.paneSwap()],
      ]), { boxRows: true });
    });
    moreBtn.setAttribute('data-ttro', '');
    const head = h('div', { class: 'tthead' }, crSess, h('span', { class: 'ttsep', text: '›' }), crWin, crState, h('span', { class: 'ttgrow' }),
      h('div', { class: 'ttgrp' },
        iconBtn('splitv', 'Split right', () => api.paneAct('split-h')),
        iconBtn('splith', 'Split down', () => api.paneAct('split-v')),
        iconBtn('max', 'Maximize pane', () => api.paneAct('zoom')),
        moreBtn, closeBtn));

    const cdot = h('span', { class: 'ttcdot' });
    const sbBox = h('button', { class: 'ttsb', type: 'button', title: 'Workspaces', on: { click: () => show('sessions') } }, cdot, h('span', { class: 'ttbxl' }));
    const sbTr = h('span', { class: 'ttsb', title: 'Transport' });
    const sbVer = h('button', { class: 'ttsb', type: 'button', title: 'Updates', on: { click: () => api.showUpdates() } });
    const sbAlertN = h('span');
    const sbAlerts = h('button', { class: 'ttsb ttalerts', type: 'button', title: 'Jump to next alert', on: { click: () => nextAlert() } }, icon('bell'), sbAlertN);
    const sbIco = h('span', { class: 'ttsb' });
    const sbMicWord = h('span', { class: 'ttmicw', attrs: { role: 'status', 'aria-live': 'polite' } });
    const sbMic = h('button', { class: 'ttsb', type: 'button', attrs: { 'data-ttro': '' }, on: { click: () => (composeMode() === 'talk' ? api.showTalk({ restored: true }) : api.showCompose()) } }, sbIco, sbMicWord);
    const voiceWord = (v) => (!v || !v.st || v.st === 'idle' || v.st === 'stopping' ? 'idle' : v.st !== 'live' ? 'connecting' : v.listening === true ? 'listening' : v.muted ? 'muted' : 'connected');
    let lastVoice = null;
    function paintMic(v) {
      lastVoice = v || lastVoice;
      const word = voiceWord(lastVoice), mode = composeMode(), name = mode === 'talk' ? 'Talk' : 'Type';
      const min = word !== 'idle' && !document.getElementById('termtethercompose');
      const label = (min ? 'Talk minimized, voice ' + word + ', click to restore' : 'Type/Talk, ' + name + ' mode' + (word === 'idle' ? '' : ', voice ' + word));
      sbMicWord.textContent = word === 'idle' ? 'Type/Talk' : (min ? 'Talk · ' : '') + word[0].toUpperCase() + word.slice(1);
      if (min) sbMic.setAttribute('data-min', ''); else sbMic.removeAttribute('data-min');
      sbIco.textContent = ''; sbIco.appendChild(icon(mode === 'talk' ? 'mic' : 'type'));
      sbMic.setAttribute('data-voice', word); sbMic.setAttribute('data-mode', mode);
      sbMic.setAttribute('aria-label', label);
      sbMic.classList.toggle('tton', word !== 'idle');
      sbMic.title = label;
    }
    try { if (typeof api.onVoice === 'function') api.onVoice(paintMic); } catch (e) {}
    try { window.addEventListener('tt-compose-mode', () => paintMic()); } catch (e) {}
    paintMic();
    const sbKeys = h('button', { class: 'ttsb', type: 'button', title: 'Show terminal keys (Esc, Ctrl, Stop…)', attrs: { 'aria-pressed': 'false', 'data-ttro': '' },
      on: { click: () => { api.toggleKeys(); paintKeys(); } } }, icon('keys'), 'Keys');
    function paintKeys() {
      const on = !!api.keysOn();
      sbKeys.classList.toggle('tton', on);
      sbKeys.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const sbFull = h('span', { class: 'ttfullsw' });
    const sbFb = h('button', {
      class: 'ttsb', type: 'button', title: 'Send feedback', attrs: { 'aria-label': 'Send feedback', 'data-ttowner': 'feedback' },
      on: { click: () => api.showFeedback() },
    }, 'Feedback');
    const paintFb = () => { sbFb.style.display = (api.isOwner && api.isOwner()) ? '' : 'none'; };
    if (typeof api.onRole === 'function') api.onRole(paintFb);
    paintFb();
    const FP = () => window.__ttFpView;
    const sbFp = h('button', {
      class: 'ttsb', type: 'button', title: 'Box key fingerprint', attrs: { 'aria-label': 'Box key fingerprint' },
      on: { click: () => { if (FP()) FP().open(sbFp); }, mouseenter: () => paintFp() },
    }, icon('fingerprint'));
    function paintFp() {
      if (FP()) FP().key().then((k) => { sbFp.title = k ? 'Box key: ' + k.words.join(' ') + '\n' + k.fp : 'Box key fingerprint: no key pinned in this browser'; }, () => {});
    }
    paintFp();
    const status = h('footer', { class: 'ttstatus', attrs: { 'aria-label': 'Status bar' } }, sbBox, sbTr, sbVer, h('span', { class: 'ttgrow' }), sbAlerts, sbFull, sbKeys, sbMic,
      sbFb, sbFp,
      h('button', { class: 'ttsb', type: 'button', title: 'Settings', attrs: { 'aria-label': 'Settings' }, on: { click: () => show('settings') } }, icon('settings')));
    [act, side, head, status].forEach((el) => root.appendChild(el));
    document.body.appendChild(root);

    const vw = () => window.innerWidth || 0;
    function paintEdge(drawn) {
      const r = Mo.sideRange(vw());
      resizer.setAttribute('aria-valuenow', String(drawn));
      resizer.setAttribute('aria-valuemin', String(r[0]));
      resizer.setAttribute('aria-valuemax', String(r[1]));
    }
    let wideOverride = 0;
    function drawnWidth() {
      if (wideOverride > 0) {
        const cap = Math.max(Mo.SIDE_MIN, (vw() || 0) - Mo.ACT_W - Mo.MIN_TERM);
        return Math.max(Mo.SIDE_MIN, Math.min(wideOverride, cap));
      }
      return Mo.sideWidth(width, vw());
    }
    function layout(force) {
      root.classList.toggle('ttclosed', !open);
      const drawn = drawnWidth();
      try { document.documentElement.style.setProperty('--tt-sw', drawn + 'px'); } catch (e) {}
      paintEdge(drawn);
      const hideT = open ? 'Hide sidebar' : 'Show sidebar';
      hideAb.title = hideT; hideAb.setAttribute('aria-label', hideT);
      if (hideIcon !== (open ? 'hide' : 'show')) { hideIcon = open ? 'hide' : 'show'; clear(hideAb); hideAb.appendChild(icon(hideIcon)); }
      Object.keys(abBtns).forEach((k) => abBtns[k].classList.toggle('tton', open && (k === view ? (k !== Sk.TOP || Sk.isExpanded(stack, k)) : (view === Sk.TOP && Sk.isLower(k) && Sk.isDocked(stack, k)))));
      if (!active) return;
      const left = open ? Mo.ACT_W + drawn : Mo.ACT_W;
      if (left === lastLeft && !force) return;
      lastLeft = left;
      try { document.documentElement.style.setProperty('--tt-left', left + 'px'); } catch (e) {}
      api.fit(); setTimeout(() => api.fit(), 60);
    }

    function ctx(extra) {
      const c = {
        api, mode: 'desk', data: store.data, reload, onData: store.onData,
        watchNames: () => store.watchNames(() => active && open && mountedView === 'sessions'),
        done: () => api.refocus(), menu: api.menu,
        back: () => { api.closeSheet(); api.refocus(); },
      };
      if (extra && extra.path != null) c.path = extra.path;
      return c;
    }
    function mountView(name, opts) {
      const stale = !!(mounted && mounted.failed && mounted.failed());
      if (!(mounted && mountedView === name && !(opts && opts.remount) && !stale)) {
        if (mounted && mounted.unmount) { try { mounted.unmount(); } catch (e) {} }
        clear(sideTop); clear(sideActs); clear(sideBody); mounted = null; mountedView = '';
        const V = VIEWS()[name];
        if (V) {
          mounted = V.mount({ body: sideBody, acts: sideActs, top: sideTop, setTitle: (t) => { sideTitle.textContent = t; } }, ctx(opts));
          sideTitle.title = name === Sk.TOP ? 'tmux sessions' : '';
          mountedView = name;
        }
      }
      syncLower();
    }
    function mountLower(name, opts) {
      const L = lower[name], V = VIEWS()[name];
      if (L.m || !V) return;
      clear(L.acts); clear(L.body);
      L.m = V.mount({ body: L.body, acts: L.acts, setTitle: (t) => { L.title.textContent = t; } }, ctx(opts));
    }
    function unmountLower(name) {
      const L = lower[name];
      if (!L.m) return;
      if (L.m.unmount) { try { L.m.unmount(); } catch (e) {} }
      L.m = null; clear(L.acts); clear(L.body);
    }
    function syncLower() {
      Sk.LOWER.forEach((n) => {
        if (view === Sk.TOP && Sk.isDocked(stack, n)) mountLower(n);
        else unmountLower(n);
      });
      paintStack();
    }
    const secEl = (n) => (n === Sk.TOP ? topSec : lower[n].el);
    function paintStack() {
      const stacked = view === Sk.TOP;
      const multi = stacked && stack.open.length > 0;
      const topCol = stacked && !!stack.col[Sk.TOP];
      topSec.style.flex = stacked ? Sk.flexOf(stack, Sk.TOP) : '1 1 0px';
      topSec.classList.toggle('ttcol', topCol);
      sideHead.classList.toggle('ttmulti', multi);
      topTw.style.display = multi ? '' : 'none';
      topTw.classList.toggle('ttopen', !topCol);
      topTw.setAttribute('aria-expanded', String(!topCol));
      topTw.title = (topCol ? 'Expand' : 'Collapse') + ' Workspaces';
      topTw.setAttribute('aria-label', topTw.title);
      Sk.LOWER.forEach((n) => {
        const L = lower[n], on = stacked && Sk.isDocked(stack, n);
        L.el.style.display = on ? '' : 'none';
        L.sash.style.display = on ? '' : 'none';
        if (!on) return;
        const exp = Sk.isExpanded(stack, n);
        L.el.style.flex = Sk.flexOf(stack, n);
        L.el.classList.toggle('ttcol', !exp);
        L.tw.classList.toggle('ttopen', exp);
        L.tw.setAttribute('aria-expanded', String(exp));
        const p = Sk.sashPair(stack, n);
        L.sash.classList.toggle('ttinert', !p);
        L.sash.setAttribute('tabindex', p ? '0' : '-1');
        if (p) paintSash(L, p);
      });
    }
    const secLabel = (n) => (n === Sk.TOP ? 'Workspaces' : lower[n].label);
    function paintSash(L, p) {
      const key = p.join('/');
      if (L.pairKey !== key) { L.pairKey = key; L.range = [0, 100]; }
      const r = L.range, now = Math.max(r[0], Math.min(r[1], Sk.sashNow(stack.w[p[0]], stack.w[p[1]])));
      L.sash.setAttribute('aria-label', 'Resize ' + secLabel(p[0]) + ' and ' + secLabel(p[1]));
      L.sash.setAttribute('aria-valuemin', String(r[0]));
      L.sash.setAttribute('aria-valuemax', String(r[1]));
      L.sash.setAttribute('aria-valuenow', String(now));
    }
    function setStack(next) {
      stack = next; saveStack();
      syncLower();
      layout();
    }
    function collapse(name) {
      if (view !== Sk.TOP || !Sk.isDocked(stack, name)) return;
      if (name === Sk.TOP && !stack.open.length) return;
      setStack(Sk.toggleCollapsed(stack, name));
    }
    function closeSection(name) {
      setStack(Sk.close(stack, name));
      api.refocus();
    }
    function setOpen(on) {
      open = !!on; lsSet(KEY_OPEN, open ? '1' : '0');
      if (open) mountView(view);
      layout();
      if (!open) api.refocus();
    }
    function showLower(name, opts) {
      const L = lower[name];
      if (name === 'chat') heldChat = null;
      const had = !!L.m;
      const listUp = open && mountedView === Sk.TOP;
      view = Sk.TOP; lsSet(KEY_VIEW, view);
      open = true; lsSet(KEY_OPEN, '1');
      if (!Sk.isExpanded(stack, name)) stack = Sk.half(stack, name);
      saveStack();
      if (!had) mountLower(name, opts);
      else if (opts.path != null && L.m.open) L.m.open(opts.path);
      else if (opts.refresh) { if (L.m.reload) L.m.reload(); else if (L.m.repaint) L.m.repaint(); }
      mountView(Sk.TOP);
      layout();
      if (opts.focus && L.m && L.m.focus) L.m.focus();
      if (!listUp) reload();
    }
    function show(name, opts) {
      opts = opts || {};
      if (Sk.isLower(name)) { showLower(name, opts); return; }
      const was = open && mountedView === name;
      view = name; lsSet(KEY_VIEW, name);
      open = true; lsSet(KEY_OPEN, '1');
      mountView(name, opts);
      if (was && opts.refresh && mounted) { if (mounted.reload) mounted.reload(); else if (mounted.repaint) mounted.repaint(); }
      layout();
      if (opts.focus && mounted && mounted.focus) mounted.focus();
      if (name === 'sessions') reload();
    }
    function focusedIn(name) {
      const el = secEl(name), a = document.activeElement;
      return !!(el && a && a !== document.body && el.contains(a));
    }
    function toggle(name, how) {
      if (Sk.isLower(name)) {
        const onScreen = open && view === Sk.TOP && mountedView === Sk.TOP;
        if (!onScreen || Sk.phase(stack, name) === 'closed') { show(name, { focus: true }); return; }
        const L = lower[name];
        const inside = !(how && how.icon) && focusedIn(name);
        if (inside && Sk.phase(stack, name) === 'full') { if (L.m && L.m.focus) L.m.focus(); return; }
        setStack(Sk.cycle(stack, name));
        if (!Sk.isExpanded(stack, name)) api.refocus();
        else if (L.m && L.m.focus) L.m.focus();
        return;
      }
      if (name === Sk.TOP) {
        if (!(open && view === name && Sk.isExpanded(stack, name))) {
          stack = Sk.solo(stack); saveStack();
          show(name, { focus: true });
        } else if (stack.open.some((n) => Sk.isExpanded(stack, n))) {
          setStack(Sk.setCollapsed(stack, name, true));
          api.refocus();
        } else setOpen(false);
        return;
      }
      if (open && view === name) setOpen(false);
      else show(name, { focus: true });
    }
    const iconClick = (name) => toggle(name, { icon: true });

    Sk.LOWER.forEach((name) => {
      const L = lower[name];
      let sy = null, a = '', b = '', hA = 0, hB = 0, w0 = null;
      const hOf = (el) => { const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null; return (r && r.height) || 0; };
      const measure = (p) => {
        const hs = [hOf(secEl(p[0])), hOf(secEl(p[1]))];
        L.pairKey = p.join('/'); L.range = Sk.sashRange(hs[0], hs[1]);
        return hs;
      };
      L.sash.addEventListener('pointerdown', (e) => {
        if (e.button > 0) return;
        const p = Sk.sashPair(stack, name);
        if (!p) return;
        a = p[0]; b = p[1];
        [hA, hB] = measure(p);
        if (!(hA + hB > 0)) return;
        sy = e.clientY; w0 = [stack.w[a], stack.w[b]];
        L.sash.classList.add('ttdrag');
        try { L.sash.setPointerCapture(e.pointerId); } catch (x) {}
        e.preventDefault();
      });
      L.sash.addEventListener('pointermove', (e) => {
        if (sy == null) return;
        const wts = Sk.splitResize(w0[0], w0[1], hA, hB, e.clientY - sy);
        stack = Sk.setWeights(stack, a, wts[0], b, wts[1]);
        paintStack();
      });
      const end = () => {
        if (sy == null) return;
        sy = null; L.sash.classList.remove('ttdrag');
        saveStack();
      };
      L.sash.addEventListener('pointerup', end);
      L.sash.addEventListener('pointercancel', end);
      L.sash.addEventListener('dblclick', () => { const p = Sk.sashPair(stack, name); if (p) { stack = Sk.resetPair(stack, p[0], p[1]); saveStack(); paintStack(); } });
      L.sash.addEventListener('focus', () => { const p = Sk.sashPair(stack, name); if (p) { measure(p); paintSash(L, p); } });
      L.sash.addEventListener('keydown', (e) => {
        const dy = Mo.keyDelta(e, 'y');
        const p = dy == null || sy != null ? null : Sk.sashPair(stack, name);
        if (!p) return;
        const hs = measure(p);
        if (!(hs[0] + hs[1] > 0)) return;
        e.preventDefault(); e.stopPropagation();
        const wts = Sk.splitResize(stack.w[p[0]], stack.w[p[1]], hs[0], hs[1], dy);
        stack = Sk.setWeights(stack, p[0], wts[0], p[1], wts[1]);
        saveStack(); paintStack();
      });
    });

    (function hookResize() {
      let sx = null, sw = 0, keyFit = null;
      const live = (w) => {
        try { document.documentElement.style.setProperty('--tt-sw', w + 'px'); document.documentElement.style.setProperty('--tt-left', (Mo.ACT_W + w) + 'px'); } catch (x) {}
        resizer.setAttribute('aria-valuenow', String(w));
      };
      resizer.addEventListener('pointerdown', (e) => {
        if (e.button > 0) return;
        sx = e.clientX; sw = Mo.sideWidth(width, vw()); resizer.classList.add('ttdrag');
        try { resizer.setPointerCapture(e.pointerId); } catch (x) {}
        e.preventDefault();
      });
      resizer.addEventListener('pointermove', (e) => {
        if (sx == null) return;
        live(Mo.sideWidth(sw + e.clientX - sx, vw()));
      });
      const end = (e) => {
        if (sx == null) return;
        const o = Mo.dragOutcome(sw, e.clientX - sx);
        sx = null; resizer.classList.remove('ttdrag');
        width = o.width; lsSet(KEY_W, String(width));
        if (o.hide) setOpen(false); else layout(true);
      };
      resizer.addEventListener('pointerup', end);
      resizer.addEventListener('pointercancel', end);
      resizer.addEventListener('dblclick', () => { width = Mo.SIDE_DEFAULT; lsSet(KEY_W, String(width)); layout(true); });
      resizer.addEventListener('keydown', (e) => {
        const d = Mo.keyDelta(e, 'x');
        if (d == null || sx != null) return;
        e.preventDefault(); e.stopPropagation();
        width = Mo.keyWidth(Mo.sideWidth(width, vw()), d, vw()); lsSet(KEY_W, String(width));
        live(width);
        clearTimeout(keyFit);
        keyFit = setTimeout(() => { keyFit = null; layout(); }, KEY_FIT_MS);
      });
    })();

    function paintHead() {
      const data = store.data();
      const tree = Mo.buildTree(data, { sort: 'index', myWs: api.myWs() });
      const w = Mo.currentWin(tree);
      crSess.textContent = w ? w.session : (api.myWs() || '');
      crWin.textContent = w ? (w.index + ':' + (w.name || '(unnamed)')) : '';
      crState.textContent = w ? ('· ' + w.text + (w.msg ? ': ' + w.msg : '')) : '';
      crState.title = (w && w.msg) || '';
      const n = (data.notifs || []).length || badgeN;
      sbAlertN.textContent = String(n);
      sbAlerts.classList.toggle('tthas', n > 0);
    }
    function paintStatus() {
      sbBox.lastChild.textContent = api.boxes.current() || 'box';
      cdot.className = 'ttcdot tt-' + Mo.connDot(conn);
      sbTr.textContent = Mo.transportText(conn);
      sbVer.textContent = version;
      sbVer.style.display = version ? '' : 'none';
    }
    function nextAlert() {
      const data = store.data();
      const tree = Mo.buildTree(data, { myWs: api.myWs() });
      const cur = Mo.currentWin(tree);
      const n = Mo.nextAlert(data.notifs, cur ? cur.key : '');
      if (!n) { api.toast('No alerts'); return; }
      const s = String(n.win).split(':')[0];
      api.switchWin(n.win, s, () => { api.refocus(); });
      setTimeout(reload, 700);
    }
    const readVersion = () => api.serverVersion().then((v) => { version = (v && v.installed) || version; paintStatus(); }, () => {});
    api.onConn((s) => {
      const was = !!(conn && conn.connected);
      conn = s; paintStatus();
      if (s && s.connected && !was) { if (active) reload(); if (!version) readVersion(); }
    });
    readVersion();

    function setMode(on) {
      on = !!on;
      if (on === active) return;
      active = on;
      try { document.documentElement.classList.toggle('tt-desk', on); } catch (e) {}
      if (on) {
        lastLeft = null;
        if (open) mountView(view);
        layout(true);
        paintStatus(); paintKeys(); reload();
        if (!tick) { tick = true; store.want(true); }
      } else {
        if (tick) { tick = null; store.want(false); }
        lastLeft = null;
        try { document.documentElement.style.removeProperty('--tt-left'); } catch (e) {}
      }
    }
    window.addEventListener('resize', () => { if (active) layout(); });
    layout();
    paintKeys();
    const C = window.__ttChat;
    if (C) {
      C.attach(api, 'desk', { open: () => show('chat', { refresh: true }), settings: () => show('settings') });
      const paintChat = (s) => {
        const owner = !!(api.isOwner && api.isOwner()), on = s.on && owner;
        abBtns.chat.style.display = on ? '' : 'none';
        if (on && heldChat) { const was = heldChat; heldChat = null; setStack(Sk.keep(stack, was, 'chat')); }
        else if (!owner && Sk.isDocked(stack, 'chat')) { heldChat = stack; setStack(Sk.close(stack, 'chat')); }
        chatBadge.textContent = s.unread > 9 ? '9+' : String(s.unread);
        if (on && s.unread) chatBadge.removeAttribute('hidden'); else chatBadge.setAttribute('hidden', '');
        const label = 'Chat' + (s.unread ? ', ' + s.unread + ' unread' : '');
        abBtns.chat.title = label; abBtns.chat.setAttribute('aria-label', label);
      };
      C.subscribe(paintChat);
      if (typeof api.onRole === 'function') api.onRole(() => paintChat(C.state()));
    }

    const partBtns = [], F = () => window.__ttShell.full;
    const paintParts = () => {
      const own = !!(api.isOwner && api.isOwner()), up = F() ? F().on() : '';
      partBtns.forEach((b) => { b.style.display = own ? '' : 'none'; });
      clear(sbFull);
      if (own && F()) F().offered().filter((v) => VIEWS()[v.name]).forEach((v) => {
        const at = up === v.name, name = at ? 'Terminal' : v.title;
        sbFull.appendChild(h('button', { class: 'ttsb', type: 'button', title: 'Switch to ' + (at ? 'the terminal' : v.title), attrs: { 'aria-label': name }, data: { full: v.name }, on: { click: () => F().toggle(v.name) } }, icon(at ? 'terminal' : v.icon), name));
      });
    };
    if (F()) F().subscribe(paintParts);
    const dropPartBtn = (b) => {
      const name = b.dataset.part;
      partBtns.splice(partBtns.indexOf(b), 1); delete abBtns[name]; b.remove();
      if (mountedView === name) {
        if (mounted && mounted.unmount) { try { mounted.unmount(); } catch (e) {} }
        clear(sideTop); clear(sideActs); clear(sideBody); mounted = null; mountedView = '';
      }
      if (view !== name) return;
      view = Sk.TOP; lsSet(KEY_VIEW, view);
      if (open) show(Sk.TOP); else layout(true);
    };
    if (typeof api.onPartViews === 'function') api.onPartViews((list) => {
      partBtns.slice().forEach((b) => { if (!list.some((v) => v.name === b.dataset.part)) dropPartBtn(b); });
      list.forEach((v) => {
        if (abBtns[v.name] || !VIEWS()[v.name] || v.full) return;
        const b = h('button', { class: 'ttab', type: 'button', title: v.title, attrs: { 'aria-label': v.title }, data: { view: v.name, part: v.name }, on: { click: () => iconClick(v.name) } }, icon(v.icon));
        abBtns[v.name] = b; partBtns.push(b);
        act.insertBefore(b, spacer);
      });
      paintParts();
    });
    if (typeof api.onRole === 'function') api.onRole(paintParts);

    const widenFn = (px) => { wideOverride = px > 0 ? px : 0; if (active) layout(true); };
    window.__ttSettingsWiden = widenFn;
    const frame = window.__ttSettingsFrame;
    if (frame && frame.setWiden) frame.setWiden(widenFn);

    return {
      desk: () => active,
      setMode,
      relayout: () => { if (active) layout(true); },
      show,
      toggle,
      toggleSide: () => setOpen(!open),
      isOpen: (name) => active && open && (!name || (view === name && (name !== Sk.TOP || Sk.isExpanded(stack, name))) || (view === Sk.TOP && Sk.isLower(name) && Sk.isExpanded(stack, name))),
      reload,
      store,
      onEvent: () => store.soon(),
      badge(n) {
        badgeN = n || 0;
        abBadge.textContent = badgeN > 9 ? '9+' : String(badgeN);
        if (badgeN) abBadge.removeAttribute('hidden'); else abBadge.setAttribute('hidden', '');
        paintHead();
      },
      repaintView: () => {
        if (mounted && mounted.repaint) mounted.repaint();
        Sk.LOWER.forEach((n) => { const m = lower[n].m; if (m && m.repaint) m.repaint(); });
      },
      openFiles: (path) => show('files', { path: path || '' }),
    };
  }

  S.mountDesktop = mountDesktop;
})();
