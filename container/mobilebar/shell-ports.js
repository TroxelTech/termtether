(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const V = window.__ttShellViews = window.__ttShellViews || {};
  if (V.ports) return;
  const D = () => window.__ttShellDom;

  function mount(host, ctx) {
    const { h, iconBtn } = D();
    const api = ctx.api;
    host.setTitle('HTTP Forwarding');
    const body = h('div', { class: 'ttscroll ttports', attrs: { tabindex: '-1' } });
    host.body.appendChild(body);
    const ready = (F) => F && typeof F.panel === 'function';
    const F0 = window.__ttFwdSheet;
    if (!ready(F0) && typeof api.loadFwd !== 'function') {
      body.appendChild(h('div', { class: 'ttnote', text: 'HTTP forwarding is not in this version of the page.' }));
      return { unmount() {}, focus() {} };
    }
    let p = null, gone = false, note = null;
    const draw = (F) => { p = F.panel(body, { onTap: api.onTap, toast: api.toast }); };
    let retry = null;
    const say = (text, wait) => { note.className = 'ttnote' + (wait ? ' ttreconn' : ''); note.textContent = text; };
    const failed = (f) => say(f.wait ? f.text : 'Could not load HTTP forwarding. Check the connection, then tap ↻.', f.wait);
    const load = () => {
      if (!note) { note = h('div', { attrs: { role: 'status' } }); body.appendChild(note); }
      say('Loading HTTP forwarding…');
      api.loadFwd().then((F) => {
        if (gone || p) return;
        if (!ready(F)) throw new Error('no panel');
        retry.stop(); note.remove(); note = null; draw(F);
      }).catch((e) => { if (!gone && note) failed(retry.failed(e)); });
    };
    if (ready(F0)) draw(F0);
    else { retry = window.__ttShellRetry.make({ attempt: load, onConn: api.onConn, onLink: failed }); load(); }
    host.acts.appendChild(iconBtn('plus', 'Add a forward', () => { if (p) p.add(); }));
    const info = iconBtn('info', 'About HTTP forwarding', () => { if (p) p.info(info); });
    host.acts.appendChild(info);
    const reload = () => { if (p) p.reload(); else retry.retryNow(); };
    host.acts.appendChild(iconBtn('refresh', 'Refresh', reload));
    return { unmount() { gone = true; if (retry) retry.stop(); }, focus() { try { body.focus(); } catch (e) {} }, reload };
  }

  V.ports = { title: 'HTTP Forwarding', icon: 'ports', mount };
})();
