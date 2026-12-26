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
  const MENU_ICON = {
    'Copy': 'copy', 'Paste': 'paste', 'Cut': 'cut', 'Copy link': 'link', 'Open link': 'newwin', 'Copy path': 'copy',
    'Split right': 'splitv', 'Split down': 'splith', 'Maximize pane': 'max', 'Switch pane': 'nextpane',
    'Layout ›': 'layout', 'Rotate panes forward': 'rotf', 'Rotate panes back': 'rotb',
    'New window': 'plus', 'New window here': 'plus', 'Break out to new window': 'newwin',
    'Move pane into…': 'into', 'Pull pane from…': 'pull', 'Swap with…': 'swap',
    'Nav': 'sessions', 'Snippets': 'snippets', 'Files': 'files', 'Settings': 'settings',
    'Close pane': 'x', 'Close window': 'x', 'Delete': 'trash', 'Delete…': 'trash',
    'Open': 'chev', 'Rename…': 'pencil', 'Edit…': 'pencil', 'Pin to top': 'pin', 'Unpin': 'pin', 'Mark as read': 'check',
    'Move to workspace…': 'into', 'Open in new window': 'newwin', 'Open in new tab': 'newtab',
    'Rename workspace…': 'pencil', 'New workspace…': 'sessions',
    'Open shell here in new window': 'terminal', 'Open shell here in split right': 'splitv', 'Open shell here in split down': 'splith',
    'Open in split right': 'splitv', 'Open in split down': 'splith', 'Preview': 'eye',
    'Upload here…': 'upload', 'Download as zip': 'download', 'Download': 'download', 'New folder here…': 'folder',
    'Send': 'send', 'Paste without Enter': 'paste', 'Move up': 'up', 'Move down': 'down',
  };
  const MENU_DANGER = ['Close pane', 'Close window', 'Delete', 'Delete…'];
  function menuLook(label, opts) {
    const l = String(label || ''), o = opts || {};
    let ic = Object.prototype.hasOwnProperty.call(MENU_ICON, l) ? MENU_ICON[l] : '';
    if (!ic && /^Paste here/.test(l)) ic = 'paste';
    else if (!ic && /^Download /.test(l)) ic = 'download';
    else if (!ic && /^Open /.test(l)) ic = 'file';
    return { icon: o.icon != null ? o.icon : ic, danger: o.danger != null ? !!o.danger : MENU_DANGER.indexOf(l) >= 0 };
  }
  function menuRows(items) {
    const isDanger = (it) => !!it && menuLook(it[0], it[3]).danger;
    const all = (items || []).filter((it) => !isDanger(it)).concat([null], (items || []).filter(isDanger));
    const out = [];
    all.forEach((it) => { if (it || (out.length && out[out.length - 1])) out.push(it || null); });
    while (out.length && !out[out.length - 1]) out.pop();
    return out;
  }
  function menuBtn(label, opts, cls) {
    const lk = menuLook(label, opts);
    const b = h('button', { type: 'button', class: (cls || '') + (lk.danger ? (cls ? ' ' : '') + 'ttmdanger' : '') });
    if (!(opts && opts.dot)) b.appendChild(h('span', { class: 'ttmic' }, lk.icon ? icon(lk.icon) : null));
    b._ttLabel = b.appendChild(h('span', { class: 'ttmlb', text: label }));
    return b;
  }
  function sheetGroup(box, heading, cls) {
    if (heading) box.appendChild(h('div', { class: 'c7gh', text: heading }));
    return box.appendChild(h('div', { class: 'c7grp' + (cls ? ' ' + cls : ''), attrs: heading ? { role: 'group', 'aria-label': heading } : {} }));
  }
  window.__ttShellDom = { h, icon, iconBtn, confirmBtn, clear, keep, menuLook, menuRows, menuBtn, sheetGroup };
})();
