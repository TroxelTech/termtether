(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.shortcuts) return;
  let _tb, _order, bootDrop, bootJson, browseFiles, cidP, closeSheet, deskOn, disarmMods, getJson,
    key, modBytes, moveItem, noteSwitch, onTap, orderedEss, orderedTmux, quiet, rebuildRows, refocus, runSnippet,
    saveOrder, setMyWs, sheetKeep, showPane, showSnippets, showWindows, toast, updateGripBadge;
  P.shortcuts = (api) => {
    _tb = api;
    ({
      _order, bootDrop, bootJson, browseFiles, cidP, closeSheet, deskOn, disarmMods, getJson, key,
      modBytes, moveItem, noteSwitch, onTap, orderedEss, orderedTmux, quiet, rebuildRows, refocus, runSnippet,
      saveOrder, setMyWs, sheetKeep, showPane, showSnippets, showWindows, toast, updateGripBadge,
    } = api);
    try { const l = JSON.parse(localStorage.getItem('termtetherKeys') || '{}'); if (l && typeof l === 'object') adoptKeys(l); } catch (e) { quiet(e); }
    try { bootJson('/__termtether/prefs').then((d) => { if (d && d.keys && typeof d.keys === 'object') adoptKeys(d.keys); }).catch(quiet); } catch (e) { quiet(e); }
    (function hookShortcuts() {
      document.addEventListener('keydown', (e) => {
        if (_capturingKey) return;
        const mb = isFieldTarget(e.target) ? null : modBytes(e, _tb._ctrlArmed, _tb._altArmed);
        if (mb !== null) { e.preventDefault(); e.stopPropagation(); key(mb); disarmMods(); return; }
        for (const combo of combosFromEvent(e)) for (const a of KEY_ORDER) {
          if (_keys[a] === combo) { e.preventDefault(); e.stopPropagation(); ACTIONS[a](); return; }
        }
        const s = document.getElementById('termtethersheet');
        if (s && s.dataset && s.dataset.snip) {
          if (/^[1-9]$/.test(e.key) && !isFieldTarget(e.target)) { const sn = _tb._snipList[parseInt(e.key, 10) - 1]; if (sn) { e.preventDefault(); e.stopPropagation(); closeSheet(); runSnippet(sn.text); } }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSheet(); refocus(); }
        }
      }, true);
      for (const t of ['beforeinput', 'textInput']) {
        document.addEventListener(t, (e) => {
          if (_capturingKey) return;
          if (document.getElementById('termtethercompose')) return;
          if (isFieldTarget(e.target)) return;
          const mb = modBytes(e, _tb._ctrlArmed, _tb._altArmed);
          if (mb !== null) { e.preventDefault(); e.stopPropagation(); key(mb); disarmMods(); }
        }, true);
      }
    })();
    return { isFieldTarget, showShortcuts, get _capturingKey() { return _capturingKey; } };
  };

  const DEFAULT_KEYS = { bar: 'Ctrl+Shift+B', list: 'Ctrl+Shift+S', snippets: 'Ctrl+Shift+E', pane: 'Ctrl+Shift+P', file: 'Ctrl+Shift+F', last: 'Ctrl+Shift+L', side: 'Ctrl+Shift+|' };
  const LEGACY_DEFAULT_KEYS = { bar: 'Ctrl+Shift+B', list: 'Ctrl+Shift+A', snippets: 'Ctrl+Shift+S', pane: 'Ctrl+Shift+P', file: 'Ctrl+Shift+F' };
  const KEYMAP_VERSION = 2;
  const KEY_ORDER = ['bar', 'list', 'snippets', 'pane', 'file', 'last', 'side'];
  const KEY_LABEL = { bar: 'Toolbar (raise / lower)', list: 'Nav — windows & workspaces', snippets: 'Snippets', pane: 'Pane menu', file: 'File menu', last: 'Last window (across sessions)', side: 'Sidebar (show / hide, desktop)' };
  function toggleBar() { const bar = document.getElementById('termtetherbar'); if (!bar) return; bar.classList.toggle('collapsed'); try { const h = window.__ttBarHost; if (h && h.foldHeld) h.foldHeld(bar.classList.contains('collapsed')); } catch (e) { quiet(e); } if (_tb._reserveBar) _tb._reserveBar(); updateGripBadge(); try { window.__ttSaveBarPref && window.__ttSaveBarPref(); } catch (e) { quiet(e); } }
  function toggleSheet(marker, open) { const s = document.getElementById('termtethersheet'); if (s && s.dataset && s.dataset[marker]) { closeSheet(); refocus(); } else open(); }
  const JUMP_RECONCILE_MS = 1500;
  const JUMP_RECONCILE_TRIES = 3;
  function reconcileJumpWs(seed, lastws, now, settled) {
    if (settled) return '';
    if (!lastws || lastws === seed) return '';
    if (now !== seed) return '';
    return lastws;
  }
  function jumpLast() {
    const seed = _tb._myWs;
    let settled = false;
    const reconcile = (tries) => {
      if (settled) return;
      getJson('/__termtether/lastws' + cidP().replace('&', '?')).then((d) => {
        const s = reconcileJumpWs(seed, (d && d.ws) || '', _tb._myWs, settled);
        if (s) { setMyWs(s); noteSwitch(''); }
      }).catch(() => { if (tries > 1) setTimeout(() => reconcile(tries - 1), JUMP_RECONCILE_MS); });
    };
    setTimeout(() => reconcile(JUMP_RECONCILE_TRIES), JUMP_RECONCILE_MS);
    fetch('/__termtether/last' + (cidP() ? '?' + cidP().slice(1) : ''), { method: 'POST', cache: 'no-store' })
      .then((r) => {
        let ct = '';
        try { ct = (r.headers && r.headers.get && r.headers.get('content-type')) || ''; } catch (e) { quiet(e); }
        if (ct.indexOf('json') < 0) return { unsupported: true };
        return r.json().then((j) => (j && typeof j === 'object' ? j : { unsupported: true }), () => ({ unsupported: true }));
      })
      .then((d) => {
        if (!d) return;
        settled = true;
        if (d.unsupported) { toast("This box's agent doesn't support last-window yet"); return; }
        if (d.ok === false) { toast('Could not jump'); return; }
        if (d.noop) return;
        if (d.target) { const s = String(d.target).split(':')[0]; if (s) setMyWs(s); noteSwitch(d.target); }
      })
      .catch(quiet);
    noteSwitch('');
  }
  const deskView = (v, sheetFn) => () => (deskOn() ? _tb._shell.toggle(v) : sheetFn());
  const ACTIONS = {
    bar: () => (deskOn() ? _tb._shell.toggleSide() : toggleBar()),
    list: deskView('sessions', () => toggleSheet('wins', showWindows)),
    snippets: deskView('snippets', () => toggleSheet('snip', showSnippets)),
    pane: () => toggleSheet('pane', showPane),
    file: deskView('files', () => toggleSheet('file', () => browseFiles(''))),
    last: () => jumpLast(),
    side: () => (deskOn() ? _tb._shell.toggleSide() : toggleBar()),
  };
  function mergeKeys(stored) {
    const out = Object.assign({}, DEFAULT_KEYS, stored);
    for (const act of KEY_ORDER) {
      if (Object.prototype.hasOwnProperty.call(stored, act)) continue;
      if (KEY_ORDER.some((x) => x !== act && out[x] === out[act])) out[act] = '';
    }
    return out;
  }
  function keysFromStored(stored) {
    if (!stored || typeof stored !== 'object') return { keys: Object.assign({}, DEFAULT_KEYS), migrated: false };
    const raw = {};
    for (const k of KEY_ORDER) if (typeof stored[k] === 'string' && stored[k]) raw[k] = stored[k];
    if (!Object.keys(raw).length) return { keys: Object.assign({}, DEFAULT_KEYS), migrated: false };
    if ((Number(stored.kmv) || 0) >= KEYMAP_VERSION) return { keys: mergeKeys(raw), migrated: false };
    const legacyExact = Object.keys(LEGACY_DEFAULT_KEYS).every((k) => raw[k] === LEGACY_DEFAULT_KEYS[k])
      && Object.keys(raw).every((k) => k === 'last' || Object.prototype.hasOwnProperty.call(LEGACY_DEFAULT_KEYS, k));
    const seed = legacyExact ? (typeof raw.last === 'string' ? { last: raw.last } : {}) : raw;
    return { keys: mergeKeys(seed), migrated: true };
  }
  let _keys = Object.assign({}, DEFAULT_KEYS);
  function keysBlob() { const b = Object.assign({}, _keys); b.kmv = KEYMAP_VERSION; return b; }
  function writeKeysLocal() { try { localStorage.setItem('termtetherKeys', JSON.stringify(keysBlob())); } catch (e) { quiet(e); } }
  function adoptKeys(stored) {
    const r = keysFromStored(stored);
    _keys = r.keys;
    if (r.migrated) saveKeys(); else writeKeysLocal();
  }
  function saveKeys() {
    writeKeysLocal();
    try { bootDrop('/__termtether/prefs'); fetch('/__termtether/prefs?keys=' + encodeURIComponent(JSON.stringify(keysBlob())), { method: 'POST', cache: 'no-store' }).catch(quiet); } catch (e) { quiet(e); }
  }
  const US_LEGEND = { Backslash: ['\\', '|'] };
  function combosFromEvent(e) {
    const k = e.key;
    if (!k || k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta') return [];
    const mods = [];
    if (e.ctrlKey) mods.push('Ctrl'); if (e.altKey) mods.push('Alt'); if (e.shiftKey) mods.push('Shift'); if (e.metaKey) mods.push('Meta');
    const byKey = mods.concat(k.length === 1 ? k.toUpperCase() : k).join('+');
    const legend = !e.altKey && Object.prototype.hasOwnProperty.call(US_LEGEND, e.code) ? US_LEGEND[e.code][e.shiftKey ? 1 : 0] : null;
    const byCode = legend ? mods.concat(legend).join('+') : byKey;
    return byCode === byKey ? [byKey] : [byCode, byKey];
  }
  function comboFromEvent(e) { return combosFromEvent(e)[0] || ''; }
  const isTextTarget = (t) => !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable));
  const isFieldTarget = (t) => isTextTarget(t) && !(t.classList && t.classList.contains('xterm-helper-textarea'));
  let _capturingKey = false;


  function settingsFrame() {
    return (typeof window !== 'undefined' && window.__ttSettingsFrame) || null;
  }
  function settingsBox(spec) {
    const F = settingsFrame();
    if (F && typeof F.open === 'function') return F.open(spec);
    return window.__ttSettingsBox(spec);
  }
  function frameBack() {
    const F = settingsFrame();
    if (F && F.back) F.back();
  }
  function showShortcuts() {
    const back = sheetKeep('shortcuts');
    const box = settingsBox({ title: 'Menu bar & shortcuts', category: 'Typing & voice', keep: 'shortcuts' });
    const ov = box._page || box;
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Menu bar — reorder items (▲▼); keyboard shortcuts below'; box.appendChild(hd);
    const reorderSection = (title, kind) => {
      const sh = document.createElement('div'); sh.style.cssText = 'font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--ttmute);margin:8px 2px 2px'; sh.textContent = title; box.appendChild(sh);
      const items = (kind === 'tmux' ? orderedTmux() : orderedEss());
      items.forEach((it, i) => {
        const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:6px;align-items:center;margin:3px 0';
        const lab = document.createElement('div'); lab.style.cssText = 'flex:1 1 auto;min-width:0;font-size:14px;color:var(--tttext);white-space:nowrap;overflow:hidden;text-overflow:ellipsis'; lab.textContent = it[0]; row.appendChild(lab);
        const mk = (glyph, d, disabled) => { const b = document.createElement('button'); b.className = 'c7it'; b.style.cssText = 'flex:0 0 auto;width:46px;min-width:46px;margin:0;text-align:center;font-size:15px' + (disabled ? ';opacity:.3' : ''); b.textContent = glyph; b.dataset.ttfk = kind + ':' + it[0] + ':' + d; if (!disabled) onTap(b, () => { moveItem(kind, i, d); showShortcuts(); }); row.appendChild(b); };
        mk('▲', -1, i === 0); mk('▼', 1, i === items.length - 1);
        box.appendChild(row);
      });
    };
    reorderSection('Tab bar (phone)', 'tmux');
    reorderSection('Keys row (phone)', 'ess');
    const skh = document.createElement('div'); skh.style.cssText = 'font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--ttmute);margin:10px 2px 2px'; skh.textContent = 'Keyboard shortcuts (desktop) — tap Set, then a chord (Ctrl/Alt/⌘)'; box.appendChild(skh);
    KEY_ORDER.forEach((a) => {
      const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;align-items:center;margin:6px 0';
      const lab = document.createElement('div'); lab.style.cssText = 'flex:1 1 auto;min-width:0;font-size:15px;color:var(--tttext)';
      lab.textContent = KEY_LABEL[a]; row.appendChild(lab);
      const cur = document.createElement('div'); cur.style.cssText = 'flex:0 0 auto;font:600 13px ui-monospace,Menlo,monospace;color:var(--ttaccent);white-space:nowrap';
      cur.textContent = _keys[a] || '—'; row.appendChild(cur);
      const set = document.createElement('button'); set.className = 'c7it'; set.style.cssText = 'flex:0 0 auto;width:64px;min-width:64px;margin:0;text-align:center;font-size:13px'; set.textContent = 'Set'; set.dataset.ttfk = 'key:' + a;
      onTap(set, () => {
        if (typeof ov._teardown === 'function') { const t = ov._teardown; ov._teardown = null; t(); }
        cur.textContent = 'press…'; cur.style.color = 'var(--ttwarn)'; _capturingKey = true;
        const cap = (e) => {
          e.preventDefault(); e.stopPropagation();
          if (e.key === 'Escape') { finish(); return; }
          if (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta') return;
          const combo = comboFromEvent(e);
          if (!(e.ctrlKey || e.altKey || e.metaKey)) { toast('Use Ctrl, Alt or ⌘ in the combo'); finish(); return; }
          const clash = KEY_ORDER.find((x) => x !== a && _keys[x] === combo);
          if (clash) { toast('Already bound to ' + KEY_LABEL[clash]); finish(); return; }
          _keys[a] = combo; saveKeys(); finish();
        };
        function finish() { ov._teardown = null; _capturingKey = false; document.removeEventListener('keydown', cap, true); cur.textContent = _keys[a] || '—'; cur.style.color = 'var(--ttaccent)'; }
        ov._teardown = () => {
          _capturingKey = false; document.removeEventListener('keydown', cap, true);
          cur.textContent = _keys[a] || '—'; cur.style.color = 'var(--ttaccent)';
        };
        document.addEventListener('keydown', cap, true);
      });
      row.appendChild(set);
      box.appendChild(row);
    });
    const reset = document.createElement('button'); reset.className = 'c7it'; reset.style.cssText = 'margin-top:8px;text-align:center;color:var(--ttmute);font-size:14px'; reset.textContent = '↺ Reset layout & shortcuts'; reset.dataset.ttfk = 'reset';
    onTap(reset, () => { _keys = Object.assign({}, DEFAULT_KEYS); saveKeys(); _order.tmux = null; _order.ess = null; saveOrder(); rebuildRows(); showShortcuts(); });
    box.appendChild(reset);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
    back(box);
  }
})();
