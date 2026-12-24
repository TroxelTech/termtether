(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const V = window.__ttShellViews = window.__ttShellViews || {};
  if (V.files) return;
  const D = () => window.__ttShellDom;

  function mount(host, ctx) {
    const { h, iconBtn, clear, icon } = D();
    const api = ctx.api;
    let cur = null;
    let seq = 0;
    let sibs = [];
    let T = null, tree = null, gone = false;
    const TREE_WAIT = 1500;
    let waiting = !!api.loadFilesTree, waitT = 0, swapDue = false, down = false;
    const settled = () => { clearTimeout(waitT); if (!waiting || gone) return; waiting = false; if (cur) paint(cur); };
    const menuUp = () => !!document.getElementById('termtethermenu');
    const TAP_GAP = 300;
    const onRelease = (e) => { down = false; setTimeout(trySwap, /^pointer/.test(e.type) ? TAP_GAP : 0); };
    const RELEASE = ['pointerup', 'pointercancel', 'keyup', 'click'];
    const unhook = () => RELEASE.forEach((t) => document.removeEventListener(t, onRelease, true));
    function trySwap() {
      if (!swapDue || gone) { unhook(); return; }
      if (down || menuUp()) return;
      swapDue = false; unhook();
      if (cur && !tree && T) paint(cur);
    }
    if (waiting) {
      waitT = setTimeout(settled, TREE_WAIT);
      api.loadFilesTree().then((m) => {
        if (m) {
          T = m;
          if (!waiting && !gone && cur && !tree) { swapDue = true; RELEASE.forEach((t) => document.addEventListener(t, onRelease, true)); trySwap(); }
        }
        settled();
      }, settled);
    }
    host.setTitle('Files');
    host.acts.appendChild(iconBtn('upload', 'Upload here', () => { if (cur) api.pickFiles(cur.path); }));
    host.acts.appendChild(iconBtn('download', 'Download this folder (zip)', () => { if (cur) api.dlZip(cur.path); }));
    host.acts.appendChild(iconBtn('refresh', 'Refresh', () => load(cur ? cur.path : '', tree && cur ? tree.openPaths() : null)));

    const pathIn = h('input', {
      class: 'ttfltin', type: 'text',
      attrs: { placeholder: 'Path — Enter to open', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', 'aria-label': 'Folder path' },
      on: { keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = pathIn.value.trim(); if (v) load(v); } } },
    });
    const list = h('div', { class: 'ttscroll' });
    const LIFT = ['pointerup', 'pointercancel'];
    const lift = () => { down = false; LIFT.forEach((t) => document.removeEventListener(t, lift, true)); };
    list.addEventListener('pointerdown', () => { down = true; LIFT.forEach((t) => document.addEventListener(t, lift, true)); }, true);
    host.body.appendChild(h('label', { class: 'ttflt' }, icon('folder'), pathIn));
    host.body.appendChild(list);

    function openIn(fp, where) { api.openPath(fp, where).then((r) => { if (r && r.ok) ctx.done(); }); }
    const previewOf = (fp, ent) => (ent && !ent.dir && api.previewOf ? api.previewOf(fp, ent) : null);
    function fileMenu(e, fp, name, dir, ent, ops) {
      const pv = dir ? null : previewOf(fp, ent);
      const items = dir
        ? [['Open', () => load(fp)], null,
          ['Open shell here in new window', () => openIn(fp, 'window')],
          ['Open shell here in split right', () => openIn(fp, 'right')],
          ['Open shell here in split down', () => openIn(fp, 'below')], null,
          ['Upload here…', () => api.pickFiles(fp)], ['Download as zip', () => api.dlZip(fp)], ['Copy path', () => api.copyText(fp)]]
        : [...(pv ? [['Preview', () => api.preview(pv, sibs)], null] : []),
          ['Open in new window', () => openIn(fp, 'window')],
          ['Open in split right', () => openIn(fp, 'right')],
          ['Open in split down', () => openIn(fp, 'below')], null,
          ['Download', () => api.dlFile(fp, name)], ['Copy path', () => api.copyText(fp)]];
      ctx.menu(e.clientX, e.clientY, ops ? items.concat([null], ops) : items);
    }
    const atBtn = (e) => {
      const b = e && e.currentTarget && e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : null;
      return b ? { clientX: Math.max(4, b.right - 220), clientY: b.bottom + 2 } : { clientX: (e && e.clientX) || 0, clientY: (e && e.clientY) || 0 };
    };
    function row(name, meta, dir, fp, onOpen, ent) {
      return h('div', {
        class: 'ttrow ttfile', attrs: { tabindex: '0' }, title: fp,
        on: {
          click: onOpen,
          keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); onOpen(); } },
          contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); if (fp) fileMenu(e, fp, name, dir, ent); },
        },
      },
      h('span', { class: 'ttico' + (dir ? ' ttdir' : '') }, icon(dir ? 'folder' : 'file')),
      h('span', { class: 'ttname', text: name }),
      meta ? h('span', { class: 'ttmeta', text: meta }) : null,
      fp ? h('span', { class: 'ttacts' },
        dir ? null : iconBtn('download', 'Download', () => api.dlFile(fp, name)),
        iconBtn('more', dir ? 'More folder actions' : 'More file actions', (e) => fileMenu(atBtn(e), fp, name, dir, ent))) : null);
    }
    function paint(d, expand) {
      clear(list);
      if (tree) { tree.destroy(); tree = null; }
      pathIn.value = d.path;
      if (d.parent) list.appendChild(row('..', '', true, '', () => load(d.parent)));
      if (T) { try { tree = T.mount(list, d, { api, expand, previewOf, go: load, openIn, menu: (at, fp, name, dir, e, s, o) => { sibs = s; fileMenu(at, fp, name, dir, e, o); } }); return; } catch (e) { T = null; return paint(d); } }
      const shown = (d.entries || []).filter((e) => api.showHidden() || e.name.charAt(0) !== '.');
      const fpOf = (e) => d.path.replace(/\/$/, '') + '/' + e.name;
      sibs = shown.map((e) => previewOf(fpOf(e), e)).filter(Boolean);
      if (!shown.length) list.appendChild(h('div', { class: 'ttnote', text: 'Empty folder' }));
      shown.forEach((e) => {
        const fp = fpOf(e);
        if (e.dir) list.appendChild(row(e.name, '', true, fp, () => load(fp)));
        else {
          const pv = previewOf(fp, e);
          list.appendChild(row(e.name, api.fmtBytes(e.size), false, fp, pv ? () => api.preview(pv, sibs) : () => api.dlFile(fp, e.name), e));
        }
      });
    }
    let retryPath = '';
    const R = window.__ttShellRetry;
    const retry = R.make({ attempt: () => load(retryPath), onConn: api.onConn, onLink: failed });
    function failed(f) {
      clear(list);
      if (f.wait) { list.appendChild(R.note(f.text)); return; }
      list.appendChild(h('div', { class: 'ttnote ttwarn', text: 'Could not list files: ' + f.cause + ' — retrying in ' + f.secs + 's' }));
      list.appendChild(h('button', { class: 'ttlink', type: 'button', text: '↻ Retry', on: { click: () => retry.retryNow() } }));
    }
    function load(path, expand) {
      const my = ++seq;
      if (!cur) { clear(list); list.appendChild(h('div', { class: 'ttnote', text: 'Loading…' })); }
      return api.listDir(path || '').then((d) => {
        if (my !== seq) return;
        retry.ok();
        if (path === '~' && !(d && d.ok)) return load('');
        if (!d || !d.ok) { api.toast('Cannot open: ' + ((d && d.error) || 'failed')); if (!cur) { clear(list); list.appendChild(h('div', { class: 'ttnote ttwarn', text: 'Cannot open this folder' })); } return; }
        cur = d; if (!waiting) paint(d, expand);
      }, (e) => {
        if (my !== seq) return;
        if (cur) { api.toast('Cannot open folder'); return; }
        retryPath = path || '';
        failed(retry.failed(e));
      });
    }
    load(ctx.path || '~');
    return {
      unmount() { seq++; gone = true; clearTimeout(waitT); swapDue = false; unhook(); lift(); retry.stop(); if (tree) tree.destroy(); },
      focus() { try { pathIn.focus(); } catch (e) {} },
      open(path) { load(path || ''); },
    };
  }

  V.files = { title: 'Files', icon: 'files', mount };
})();
