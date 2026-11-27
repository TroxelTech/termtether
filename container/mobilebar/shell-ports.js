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
    const load = () => {
      if (!note) { note = h('div', { class: 'ttnote', text: 'Loading HTTP forwarding…' }); body.appendChild(note); }
      note.textContent = 'Loading HTTP forwarding…';
      api.loadFwd().then((F) => {
        if (gone || p) return;
        if (!ready(F)) throw new Error('no panel');
        note.remove(); note = null; draw(F);
      }).catch(() => { if (!gone && note) note.textContent = 'Could not load HTTP forwarding. Check the connection, then tap ↻.'; });
    };
    if (ready(F0)) draw(F0); else load();
    host.acts.appendChild(iconBtn('plus', 'Add a forward', () => { if (p) p.add(); }));
    const info = iconBtn('info', 'About HTTP forwarding', () => { if (p) p.info(info); });
    host.acts.appendChild(info);
    const reload = () => { if (p) p.reload(); else load(); };
    host.acts.appendChild(iconBtn('refresh', 'Refresh', reload));
    return { unmount() { gone = true; }, focus() { try { body.focus(); } catch (e) {} }, reload };
  }

  V.ports = { title: 'HTTP Forwarding', icon: 'ports', mount };
})();
