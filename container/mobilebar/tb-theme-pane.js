(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.themePane) return;
  let _tb, TH, allVoices, bootDrop, cidP, closeSheet, closeTap, cmd, fillGlyphLabel, hookSheetKeyboard, key, onTap,
    pickVoice, quiet, refocus, setMyWs, sheetKeep, toast, voiceScore, winAct, winsErrPanel, winsLoad;
  P.themePane = (api) => {
    _tb = api;
    ({
      TH, allVoices, bootDrop, cidP, closeSheet, closeTap, cmd, fillGlyphLabel, hookSheetKeyboard, key, onTap,
      pickVoice, quiet, refocus, setMyWs, sheetKeep, toast, voiceScore, winAct, winsErrPanel, winsLoad,
    } = api);
    try { window.__ttSettingsBox = settingsBox; } catch (e) { quiet(e); }
    return {
      applyTheme, onThemeChange, paneLayoutItems, showPane, showPaneJoin, showPanePull, showPaneSwap, showThemes,
      showVoices, voiceLabel, get curTheme() { return curTheme; },
    };
  };

  let curTheme = 'default';
  const _themeSubs = new Set();
  function onThemeChange(fn) { _themeSubs.add(fn); return () => { _themeSubs.delete(fn); }; }
  function applyTheme(name, save) {
    curTheme = TH().resolve(name);
    let st = document.getElementById('termtether-theme'); if (!st) { st = document.createElement('style'); st.id = 'termtether-theme'; document.head.appendChild(st); }
    st.textContent = TH().css(curTheme);
    try { document.documentElement.classList.toggle('tt-pill', TH().pill(curTheme)); } catch (e) { quiet(e); }
    let n = 0;
    const applyTerm = () => {
      const t = window.term; if (!t || !t.options) return false;
      try {
        t.options.theme = TH().term(curTheme);
        try { t.clearTextureAtlas && t.clearTextureAtlas(); } catch (e) { quiet(e); }
        try { t.refresh && t.refresh(0, (t.rows || 1) - 1); } catch (e) { quiet(e); }
        try { t.fit && t.fit(); } catch (e) { quiet(e); }
      } catch (e) { quiet(e); }
      return true;
    };
    if (!applyTerm()) { const iv = setInterval(() => { if (applyTerm() || ++n > 60) clearInterval(iv); }, 100); }
    if (save) { try { bootDrop('/__termtether/prefs'); fetch('/__termtether/prefs?theme=' + encodeURIComponent(curTheme), { method: 'POST', cache: 'no-store' }).catch(quiet); } catch (e) { quiet(e); } try { localStorage.setItem('termtetherTheme', curTheme); } catch (e) { quiet(e); } }
    _themeSubs.forEach((fn) => { try { fn(curTheme); } catch (e) { quiet(e); } });
  }

  function settingsFrame() {
    return (typeof window !== 'undefined' && window.__ttSettingsFrame) || null;
  }
  function settingsBox(spec) {
    spec = spec || {};
    const F = settingsFrame();
    if (F && typeof F.open === 'function') return F.open(spec);
    const doc = document;
    const page = doc.createElement('div');
    page.className = 'ttsetpage';
    try { if (spec.keep && page.dataset) page.dataset.ttkeep = spec.keep; } catch (e) { quiet(e); }
    try { if (spec.title && page.dataset) page.dataset.ttpage = spec.title; } catch (e1) { quiet(e1); }
    const back = doc.createElement('button');
    back.type = 'button';
    back.className = 'ttsetback';
    try { back.setAttribute('aria-label', 'Back'); } catch (e2) { quiet(e2); }
    back.textContent = '‹ ' + (spec.category || 'Settings') + (spec.title ? ' / ' + spec.title : '');
    const body = doc.createElement('div');
    body.className = 'ttsetpb';
    page.appendChild(back);
    page.appendChild(body);
    back.addEventListener('click', () => {
      if (typeof spec.onBack === 'function') spec.onBack();
      else if (page.remove) page.remove();
    });
    if (doc.body && doc.body.appendChild) doc.body.appendChild(page);
    body._page = page;
    return body;
  }
  function frameBack() {
    const F = settingsFrame();
    if (F && F.back) F.back();
  }
  function showThemes() {
    const box = settingsBox({ title: 'Theme', category: 'Appearance' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Theme'; box.appendChild(hd);
    const names = TH().NAMES;
    Object.keys(names).forEach((k) => {
      const b = document.createElement('button'); b.className = 'c7it c7win' + (k === curTheme ? ' c7on' : '');
      b.textContent = names[k] + (k === curTheme ? '  • current' : '');
      onTap(b, () => { applyTheme(k, true); frameBack(); toast('Theme: ' + names[k]); });
      box.appendChild(b);
    });
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
  }

  function voiceLabel() { const v = pickVoice(); return _tb._voicePref ? (v ? (v.name || _tb._voicePref) : _tb._voicePref) : 'Auto'; }
  function previewVoice() { const s = window.__ttSpeak; if (s && s.speak) s.speak('This is the termtether reading voice.'); }
  function showVoices() {
    const back = sheetKeep('voices');
    const box = settingsBox({ title: 'Read-aloud voice', category: 'Typing & voice', keep: 'voices' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Read-aloud voice — tap to preview'; box.appendChild(hd);
    const mkRow = (label, uri, isCur) => {
      const b = document.createElement('button'); b.className = 'c7it c7win' + (isCur ? ' c7on' : ''); b.dataset.ttfk = 'voice:' + uri;
      b.textContent = label + (isCur ? '  • current' : '');
      onTap(b, () => { _tb._voicePref = uri; try { localStorage.setItem('termtetherVoice', uri); } catch (e) { quiet(e); } previewVoice(); showVoices(); });
      box.appendChild(b);
    };
    mkRow('Auto — best natural voice', '', !_tb._voicePref);
    const list = allVoices().slice().sort((a, b) => voiceScore(b) - voiceScore(a));
    if (!list.length) { const e = document.createElement('div'); e.style.cssText = 'padding:10px 4px;opacity:.8'; e.textContent = 'No system voices found on this device.'; box.appendChild(e); }
    list.forEach((v) => { const uri = v.voiceURI || v.name; mkRow((v.name || uri) + ' · ' + (v.lang || ''), uri, !!_tb._voicePref && (uri === _tb._voicePref || v.name === _tb._voicePref)); });
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
    back(box);
  }

  function paneSheetBox(title) {
    closeSheet();
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center'; ov.dataset.pane = '1';
    const box = document.createElement('div'); box.className = 'c7box';
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = title; box.appendChild(hd);
    const body = document.createElement('div'); box.appendChild(body);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Close'; onTap(cl, () => { closeSheet(); refocus(); });
    box.appendChild(cl); ov.appendChild(box);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
    document.body.appendChild(ov);
    return { ov, box, body, hd };
  }
  function firePaneOp(op, tgt, extra) {
    const p = winAct(op, tgt, extra, true);
    closeSheet(); refocus();
    p.then((r) => {
      if (r && r.ok === false) toast('Could not move pane');
      else if (r && r.target) { const s = String(r.target).split(':')[0]; if (s) setMyWs(s); }
    }, quiet);
    return p;
  }
  function pickJoinDir(title, then) {
    const { body } = paneSheetBox(title);
    const act = (label, fn) => { const b = document.createElement('button'); b.className = 'c7it c7win'; b.textContent = label; onTap(b, fn); body.appendChild(b); };
    act('▤ Horizontal', () => then('v'));
    act('▥ Vertical', () => then('h'));
    const back = document.createElement('button'); back.className = 'c7it'; back.textContent = '← Back'; onTap(back, () => showPane());
    body.appendChild(back);
  }
  function showPaneJoin() {
    const { ov, body } = paneSheetBox('Move pane into…');
    const loading = document.createElement('div'); loading.style.cssText = 'padding:10px 4px;opacity:.8'; loading.textContent = 'Loading windows…'; body.appendChild(loading);
    Promise.all([
      winsLoad(),
      fetch('/__termtether/panes' + (cidP() ? '?' + cidP().slice(1) : ''), { cache: 'no-store' }).then((r) => r.json()).catch(() => ({})),
    ]).then(([wd, pd]) => {
      if (!document.body.contains(ov)) return;
      body.textContent = '';
      if (!wd.ok) {
        winsErrPanel(body, wd, () => showPaneJoin());
        const back0 = document.createElement('button'); back0.className = 'c7it'; back0.textContent = '← Back'; onTap(back0, () => showPane());
        body.appendChild(back0);
        return;
      }
      const panes = (pd && pd.panes) || [];
      const mine = panes.find((p) => p.mine) || panes.find((p) => p.id === (pd && pd.mine));
      const myWin = mine ? (mine.session + ':' + mine.index) : '';
      const last = !!(mine && mine.panes === 1);
      const winLabel = mine ? ((mine.window || mine.session) + ' ' + mine.index) : 'this window';
      if (last) {
        const warn = document.createElement('div'); warn.style.cssText = 'padding:8px 4px;color:var(--ttwarn);font-size:13px';
        warn.textContent = 'Last pane — this will close window ' + winLabel;
        body.appendChild(warn);
      }
      const dests = wd.windows.filter((w) => (w.session + ':' + w.index) !== myWin);
      if (!dests.length) {
        const e = document.createElement('div'); e.style.cssText = 'padding:10px 4px;opacity:.8'; e.textContent = 'No other window to join into.'; body.appendChild(e);
      }
      dests.forEach((w) => {
        const tgt = w.session + ':' + w.index;
        const b = document.createElement('button'); b.className = 'c7it c7win' + (w.active ? ' c7on' : '');
        fillGlyphLabel(b, w.cmd, ' ' + w.session + ' ' + w.index + ' ' + (w.name || '(unnamed)') + (w.panes > 1 ? '  · ' + w.panes + 'p' : ''));
        const go = () => pickJoinDir('Split in ' + w.index + ' ' + (w.name || ''), (dir) => {
          firePaneOp('join', tgt, '&dir=' + encodeURIComponent(dir));
        });
        if (last) closeTap(b, 'Confirm — closes window ' + winLabel, 'Last pane: this will close window ' + winLabel, go);
        else onTap(b, go);
        body.appendChild(b);
      });
      const back = document.createElement('button'); back.className = 'c7it'; back.textContent = '← Back'; onTap(back, () => showPane());
      body.appendChild(back);
    }).catch(() => toast('Window list unavailable'));
  }
  function showPanePull() {
    const { ov, body } = paneSheetBox('Pull pane from…');
    const loading = document.createElement('div'); loading.style.cssText = 'padding:10px 4px;opacity:.8'; loading.textContent = 'Loading panes…'; body.appendChild(loading);
    fetch('/__termtether/panes' + (cidP() ? '?' + cidP().slice(1) : ''), { cache: 'no-store' }).then((r) => r.json()).catch(() => ({})).then((d) => {
      if (!document.body.contains(ov)) return;
      body.textContent = '';
      const panes = (d && d.panes) || [];
      const mine = panes.find((p) => p.mine);
      const myWin = mine ? (mine.session + ':' + mine.index) : '';
      const others = panes.filter((p) => !p.mine && (p.session + ':' + p.index) !== myWin);
      if (!others.length) {
        const e = document.createElement('div'); e.style.cssText = 'padding:10px 4px;opacity:.8'; e.textContent = 'No pane in another window to pull.'; body.appendChild(e);
      }
      others.forEach((p) => {
        const last = p.panes === 1;
        const winLabel = (p.window || p.session) + ' ' + p.index;
        const b = document.createElement('button'); b.className = 'c7it c7win' + (p.active ? ' c7on' : '');
        fillGlyphLabel(b, p.cmd, ' ' + p.session + ':' + p.index + '.' + p.pane + ' ' + (p.window || '') + (p.preview ? '  · ' + p.preview : '') + (last ? '  · last pane' : ''));
        const go = () => pickJoinDir('Pull into this window', (dir) => {
          firePaneOp('pull', p.id, '&dir=' + encodeURIComponent(dir));
        });
        if (last) closeTap(b, 'Confirm — closes window ' + winLabel, 'Last pane: this will close window ' + winLabel, go);
        else onTap(b, go);
        body.appendChild(b);
      });
      const back = document.createElement('button'); back.className = 'c7it'; back.textContent = '← Back'; onTap(back, () => showPane());
      body.appendChild(back);
    });
  }
  function showPaneSwap() {
    const { ov, body } = paneSheetBox('Swap with…');
    const loading = document.createElement('div'); loading.style.cssText = 'padding:10px 4px;opacity:.8'; loading.textContent = 'Loading panes…'; body.appendChild(loading);
    fetch('/__termtether/panes' + (cidP() ? '?' + cidP().slice(1) : ''), { cache: 'no-store' }).then((r) => r.json()).catch(() => ({})).then((d) => {
      if (!document.body.contains(ov)) return;
      body.textContent = '';
      const others = ((d && d.panes) || []).filter((p) => !p.mine);
      if (!others.length) {
        const e = document.createElement('div'); e.style.cssText = 'padding:10px 4px;opacity:.8'; e.textContent = 'No other pane to swap with.'; body.appendChild(e);
      }
      others.forEach((p) => {
        const b = document.createElement('button'); b.className = 'c7it c7win' + (p.active ? ' c7on' : '');
        fillGlyphLabel(b, p.cmd, ' ' + p.session + ':' + p.index + '.' + p.pane + ' ' + (p.window || ''));
        onTap(b, () => firePaneOp('swap', p.id, ''));
        body.appendChild(b);
      });
      const back = document.createElement('button'); back.className = 'c7it'; back.textContent = '← Back'; onTap(back, () => showPane());
      body.appendChild(back);
    });
  }
  const PANE_LAYOUT_ITEMS = [['Even horizontal', 'even-horizontal'], ['Even vertical', 'even-vertical'],
    ['Main horizontal', 'main-horizontal'], ['Main vertical', 'main-vertical'], ['Tiled', 'tiled'], ['Next layout', 'next']];
  function paneLayout(l) {
    winAct('layout', '', '&l=' + encodeURIComponent(l)).then((r) => {
      if (!r || !r.ok) toast(r && r.panes === 1 ? 'Only one pane in this window' : 'Could not change the layout');
    }, quiet);
    refocus();
  }
  function storedPanes() {
    try { const Mo = window.__ttShellModel; const w = Mo.currentWin(Mo.buildTree(_tb._store.data(), { myWs: _tb._myWs })); return (w && w.panes) || 0; } catch (e) { return 0; }
  }
  function multiPane() { return winAct('panecount').then((r) => !!(r && r.ok && r.panes > 1), () => false); }
  function paneLayoutItems(x, y) {
    const opts = { disabled: !(storedPanes() > 1), when: multiPane() };
    const sub = () => { if (_tb._openMenu) _tb._openMenu(x, y, PANE_LAYOUT_ITEMS.map(([label, l]) => [label, () => paneLayout(l)])); };
    return [
      ['Layout ›', sub, null, opts],
      ['Rotate panes forward', () => paneLayout('rotate'), null, opts],
      ['Rotate panes back', () => paneLayout('rotate-back'), null, opts],
    ];
  }
  function showPaneLayouts() {
    const { body } = paneSheetBox('Layout');
    PANE_LAYOUT_ITEMS.forEach(([label, l]) => {
      const b = document.createElement('button'); b.className = 'c7it c7win'; b.textContent = label;
      onTap(b, () => { closeSheet(); paneLayout(l); }); body.appendChild(b);
    });
    const back = document.createElement('button'); back.className = 'c7it'; back.textContent = '← Back'; onTap(back, () => showPane());
    body.appendChild(back);
  }
  function showPane() {
    closeSheet();
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center'; ov.dataset.pane = '1';
    const box = document.createElement('div'); box.className = 'c7box';
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Pane'; box.appendChild(hd);
    const act = (label, fn) => { const b = document.createElement('button'); b.className = 'c7it c7win'; b.textContent = label; onTap(b, () => { closeSheet(); fn(); refocus(); }); box.appendChild(b); return b; };
    act('⇄ Switch pane', () => cmd('o'));
    act('⛶ Maximize pane', () => cmd('z'));
    act('▤ Split horizontal', () => cmd('"'));
    act('▥ Split vertical', () => cmd('%'));
    const kill = document.createElement('button'); kill.className = 'c7it c7win'; kill.textContent = '✕ Close pane';
    kill.style.color = 'var(--ttred)';
    closeTap(kill, '✕ Close pane — Confirm? Yes', 'Tap “Confirm? Yes” to close the pane', () => { cmd('x'); setTimeout(() => key('y\r'), 200); closeSheet(); refocus(); });
    box.appendChild(kill);
    const ar = document.createElement('div'); ar.className = 'c7hd'; ar.textContent = 'Arrange'; box.appendChild(ar);
    const gated = [];
    const arrange = (label, fn) => {
      const b = document.createElement('button'); b.className = 'c7it c7win'; b.textContent = label; b.disabled = !(storedPanes() > 1);
      onTap(b, () => { if (!b.disabled) fn(); }); box.appendChild(b); gated.push(b);
    };
    arrange('▦ Layout…', () => showPaneLayouts());
    arrange('↻ Rotate panes forward', () => { closeSheet(); paneLayout('rotate'); });
    arrange('↺ Rotate panes back', () => { closeSheet(); paneLayout('rotate-back'); });
    multiPane().then((yes) => { if (document.body.contains(ov)) gated.forEach((b) => { b.disabled = !yes; }); });
    const mv = document.createElement('div'); mv.className = 'c7hd'; mv.textContent = 'Move across windows'; box.appendChild(mv);
    const br = document.createElement('button'); br.className = 'c7it c7win'; br.textContent = '⧉ Break out to new window';
    onTap(br, () => {
      const p = winAct('break', '', '', true);
      closeSheet(); refocus();
      p.then((r) => {
        if (r && r.ok === false) toast('Could not break pane (only pane in this window?)');
        else if (r && r.target) { const s = String(r.target).split(':')[0]; if (s) setMyWs(s); }
      }, quiet);
    });
    box.appendChild(br);
    const into = document.createElement('button'); into.className = 'c7it c7win'; into.textContent = '↗ Move pane into…';
    onTap(into, () => showPaneJoin()); box.appendChild(into);
    const pull = document.createElement('button'); pull.className = 'c7it c7win'; pull.textContent = '↙ Pull pane from…';
    onTap(pull, () => showPanePull()); box.appendChild(pull);
    const swp = document.createElement('button'); swp.className = 'c7it c7win'; swp.textContent = '⇄ Swap with…';
    onTap(swp, () => showPaneSwap()); box.appendChild(swp);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Close'; onTap(cl, () => { closeSheet(); refocus(); });
    box.appendChild(cl); ov.appendChild(box);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
    document.body.appendChild(ov);
  }
})();
