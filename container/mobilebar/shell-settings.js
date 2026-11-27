(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const V = window.__ttShellViews = window.__ttShellViews || {};
  if (V.settings) return;
  function mount(host, ctx) {
    const real = window.__ttSettingsView;
    if (real && typeof real.mount === 'function') return real.mount(host, ctx);
    if (host && typeof host.setTitle === 'function') host.setTitle('Settings');
    let inner = null;
    let dead = false;
    let note = null;
    const api = ctx && ctx.api;
    const load = api && api.loadSettingsUi;
    const say = (text) => {
      const body = host && host.body;
      if (!body || typeof body.appendChild !== 'function') {
        if (api && api.toast) api.toast(text);
        return;
      }
      if (!note) {
        note = document.createElement('div');
        note.className = 'ttnote';
        body.appendChild(note);
      }
      note.textContent = text;
    };
    if (typeof load !== 'function') return { unmount() {}, focus() {}, repaint() {} };
    say('Loading Settings…');
    load().then(() => {
      if (dead) return;
      if (note && note.remove) note.remove();
      note = null;
      const next = window.__ttSettingsView;
      if (next && typeof next.mount === 'function') inner = next.mount(host, ctx);
      else say('Could not open Settings. Check the connection, then try again.');
    }).catch(() => { if (!dead) say('Could not open Settings. Check the connection, then try again.'); });
    return {
      unmount() { dead = true; if (inner && inner.unmount) inner.unmount(); },
      focus() { if (inner && inner.focus) inner.focus(); },
      repaint() { if (inner && inner.repaint) inner.repaint(); },
    };
  }
  function splitRow(text) {
    const real = window.__ttSettingsView;
    if (real && typeof real.splitRow === 'function') return real.splitRow(text);
    return { label: String(text == null ? '' : text), value: '' };
  }
  V.settings = { title: 'Settings', icon: 'settings', mount, splitRow };
})();
