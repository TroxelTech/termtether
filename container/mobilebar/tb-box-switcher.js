(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.boxSwitcher) return;
  let _tb, _ttValidHandle, closeSheet, deskOn, hookSheetKeyboard, onTap, quiet;
  P.boxSwitcher = (api) => {
    _tb = api;
    ({
      _ttValidHandle, closeSheet, deskOn, hookSheetKeyboard, onTap, quiet,
    } = api);
    armBoxFeed();
    return { showWindows };
  };

  let _infraHandles = null;
  let _sharedHandles = [];
  function fetchInfraHandles() {
    return fetch('/__termtether/handles', { cache: 'no-store' }).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then((d) => {
      _infraHandles = (d && Array.isArray(d.handles) ? d.handles : []).filter((h) => _ttValidHandle(h && h.handle));
      _sharedHandles = (d && Array.isArray(d.shared) ? d.shared : [])
        .filter((h) => _ttValidHandle(h && h.handle) && typeof h.owner === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(h.owner));
      _boxesAt = Date.now();
      postBoxes();
      return _infraHandles;
    }).catch(() => _infraHandles || []);
  }
  let _boxesAt = 0;
  const framed = () => !!window.parent && window.parent !== window;
  function postBoxes() {
    const base = String(window.__TT_SIGNAL_HOST || '').toLowerCase().replace(/^signal\./, '');
    if (!_infraHandles || !base || !framed() || window.__TT_FG === false) return;
    const boxes = _infraHandles.slice(0, 64).map((x) => ({ h: _ttValidHandle(x.handle), on: !!x.online }));
    try { window.parent.postMessage({ type: 'tt-boxes', boxes: boxes }, 'https://sh.' + base); } catch (e) { quiet(e); }
    const seen = {};
    const shared = [];
    (_sharedHandles || []).forEach((x) => {
      const h = _ttValidHandle(x.handle);
      if (h && h === x.handle && !seen[h] && shared.length < 64) { seen[h] = 1; shared.push({ h: h, by: String(x.owner) }); }
    });
    try { window.parent.postMessage({ type: 'tt-shared', boxes: shared }, 'https://sh.' + base); } catch (e) { quiet(e); }
  }
  function armBoxFeed() {
    if (!framed()) return;
    const refresh = () => { if (window.__TT_FG !== false) { if (Date.now() - _boxesAt > 60000) fetchInfraHandles(); else postBoxes(); } };
    window.addEventListener('tt-fg', (e) => { if (e.detail && e.detail.fg) refresh(); });
    let up = false;
    const sub = () => {
      const c = window.__termtetherConn;
      if (!c || !c.subscribe) return false;
      c.subscribe((st) => { const now = !!(st && st.connected); if (now && !up) refresh(); up = now; });
      return true;
    };
    if (!sub()) setTimeout(sub, 0);
  }
  function showWindows() {
    if (deskOn()) { closeSheet(); _tb._shell.show('sessions', { refresh: true }); return; }
    if (_tb._phone) { _tb._phone.sheet('sessions', { refresh: true }); return; }
    plainWindowList();
  }
  function plainWindowList() {
    closeSheet();
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center';
    const box = document.createElement('div'); box.className = 'c7box';
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Windows'; box.appendChild(hd);
    ov.appendChild(box); document.body.appendChild(ov);
    onTap(ov, (e) => { if (e && e.target === ov) closeSheet(); });
    _tb.winsLoad().then((d) => {
      const ws = (d && d.ok && d.windows) || [];
      if (!ws.length) { hd.textContent = 'Window list unavailable'; return; }
      ws.forEach((w) => {
        const b = document.createElement('button'); b.className = 'c7it c7win';
        b.textContent = w.session + ' ' + w.index + ' ' + (w.name || '(unnamed)');
        onTap(b, () => { closeSheet(); _tb.switchWindowNow(w.session + ':' + w.index); });
        box.appendChild(b);
      });
    }).catch((e) => { quiet(e); hd.textContent = 'Window list unavailable'; });
  }
})();
