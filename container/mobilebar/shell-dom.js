(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttShellDom) return;
  function h(tag, props) {
    const el = document.createElement(tag);
    props = props || {};
    if (props.class) el.className = props.class;
    if (props.text != null) el.textContent = String(props.text);
    if (props.title) el.title = props.title;
    if (props.type) el.type = props.type;
    if (props.attrs) Object.keys(props.attrs).forEach((k) => el.setAttribute(k, String(props.attrs[k])));
    if (props.data) Object.keys(props.data).forEach((k) => { el.dataset[k] = String(props.data[k]); });
    if (props.on) Object.keys(props.on).forEach((k) => el.addEventListener(k, props.on[k]));
    for (let i = 2; i < arguments.length; i++) {
      const c = arguments[i];
      if (c == null || c === false) continue;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return el;
  }
  const icon = (name) => (window.__ttShellIcons ? window.__ttShellIcons.icon(name) : document.createElement('span'));
  function iconBtn(name, title, fn, cls) {
    return h('button', {
      class: 'ttib' + (cls ? ' ' + cls : ''), type: 'button', title, attrs: { 'aria-label': title },
      on: { click: (e) => { e.preventDefault(); e.stopPropagation(); fn(e); } },
    }, icon(name));
  }
  function confirmBtn(name, title, armedTitle, fn, toast, need) {
    let armed = 0;
    const b = iconBtn(name, title, () => {
      if (need && !need()) { armed = 0; b.classList.remove('ttarmed'); b.title = title; fn(); return; }
      if (armed && Date.now() - armed < 3000) { armed = 0; b.classList.remove('ttarmed'); b.title = title; fn(); return; }
      armed = Date.now(); b.classList.add('ttarmed'); b.title = armedTitle;
      if (toast) toast(armedTitle);
      setTimeout(() => { if (armed && Date.now() - armed >= 3000) { armed = 0; b.classList.remove('ttarmed'); b.title = title; } }, 3100);
    });
    return b;
  }
  function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); }
  function keep(scroller) {
    const top = scroller ? scroller.scrollTop || 0 : 0;
    const ae = document.activeElement;
    const fk = (scroller && ae && ae !== scroller && scroller.contains(ae) && ae.dataset && ae.dataset.ttfk) || '';
    return function restore(into) {
      const el = into || scroller;
      if (!el) return;
      el.scrollTop = top;
      if (!fk) return;
      const t = Array.prototype.find.call(el.querySelectorAll('[data-ttfk]'), (x) => x.dataset && x.dataset.ttfk === fk);
      if (t && t.focus) { try { t.focus({ preventScroll: true }); } catch (e) { t.focus(); } }
    };
  }
  window.__ttShellDom = { h, icon, iconBtn, confirmBtn, clear, keep };
})();
