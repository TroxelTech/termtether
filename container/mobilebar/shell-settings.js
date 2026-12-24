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
    let again = null;
    const api = ctx && ctx.api;
    const load = api && api.loadSettingsUi;
    const say = (text, retry, wait) => {
      const body = host && host.body;
      if (!body || typeof body.appendChild !== 'function') {
        if (api && api.toast) api.toast(text);
        return;
      }
      if (!note) {
        note = document.createElement('div');
        note.setAttribute('role', 'status');
        body.appendChild(note);
      }
      note.className = 'ttnote' + (wait ? ' ttreconn' : '');
      note.textContent = text;
      if (again) again.remove();
      again = null;
      if (retry) {
        again = document.createElement('button');
        again.type = 'button';
        again.className = 'c7it';
        again.textContent = '↻ Try again';
        again.addEventListener('click', reload);
        body.appendChild(again);
      }
    };
    if (typeof load !== 'function') return { unmount() {}, focus() {}, repaint() {} };
    let state, seq = 0, r = null;
    let help = null, lastErr = null;
    const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; n.textContent = text; help.appendChild(n); return n; };
    const failed = (f, e) => {
      if (e) lastErr = e; else e = lastErr;
      state = f.wait ? 'wait' : 'failed';
      if (help) help.remove();
      help = null;
      if (f.wait) { say(f.text, 0, 1); return; }
      const w = api.loadFail ? api.loadFail('Settings', e) : null;
      say('Could not open Settings. ' + (w ? w.text : 'Check the connection, then try again.'), 1);
      if (!w || !w.help || !host.body) return;
      help = document.createElement('div');
      el('p', 'ttnote', w.help);
      const b = el('button', 'c7it', 'Send feedback');
      b.setAttribute('data-tt-part', 'load-feedback');
      b.addEventListener('click', w.send);
      host.body.appendChild(help);
    };
    function attempt() {
      const my = ++seq;
      state = 'loading';
      say('Loading Settings…');
      if (help) help.remove();
      help = null;
      const fail = (e) => {
        if (dead || my !== seq) return;
        failed(r ? r.failed(e) : {}, e || {});
      };
      new Promise((ok) => ok(load())).then(() => {
        const next = window.__ttSettingsView;
        if (dead || my !== seq) return;
        if (!next || typeof next.mount !== 'function') return fail();
        state = 'ok';
        if (r) r.ok();
        if (note) note.remove();
        note = null;
        inner = next.mount(host, ctx);
      }, fail);
    }
    function reload() {
      if (dead || state === 'loading') return;
      if (state === 'failed' || state === 'wait') return r ? r.retryNow() : attempt();
      if (inner && inner.reload) inner.reload(); else if (inner && inner.repaint) inner.repaint();
    }
    const R = window.__ttShellRetry;
    if (R && R.make) r = R.make({ attempt, onConn: api.onConn, onLink: failed });
    attempt();
    return {
      unmount() { dead = true; if (r) r.stop(); if (inner && inner.unmount) inner.unmount(); },
      focus() { if (inner && inner.focus) inner.focus(); },
      repaint() { if (state === 'failed') reload(); else if (inner && inner.repaint) inner.repaint(); },
      reload,
      failed: () => state === 'failed',
    };
  }
  function splitRow(text) {
    const real = window.__ttSettingsView;
    if (real && typeof real.splitRow === 'function') return real.splitRow(text);
    return { label: String(text == null ? '' : text), value: '' };
  }
  V.settings = { title: 'Settings', icon: 'settings', mount, splitRow };
})();
