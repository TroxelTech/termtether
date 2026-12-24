(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttFilesTree) return;
  const PAGE = 200, CRAWL = 300, DEPTH = 8, HITS = 50;
  const SKIP = new Set(['node_modules', '.git']);
  const SORTS = ['name', 'date', 'size'], SORT_LABEL = { name: 'Name', date: 'Date', size: 'Size' };
  const SORT_KEY = 'ttFilesSort';
  const views = new WeakMap();
  let sortBy = 'name';
  try { const v = window.localStorage.getItem(SORT_KEY); if (SORTS.indexOf(v) >= 0) sortBy = v; } catch (e) {}
  const NOWARN_KEY = 'ttFilesNoDeleteWarn';
  let clip = null, dragging = null;
  let busy = false, asking = false, modal = 0;
  function exclusive(work) {
    if (busy) return false;
    busy = true;
    Promise.resolve().then(work).then(() => { busy = false; }, () => { busy = false; });
    return true;
  }
  const noWarn = () => { try { return window.localStorage.getItem(NOWARN_KEY) === '1'; } catch (e) { return false; } };
  const setNoWarn = (on) => { try { if (on) window.localStorage.setItem(NOWARN_KEY, '1'); else window.localStorage.removeItem(NOWARN_KEY); } catch (e) {} };
  const nameErr = (v) => (!v ? 'A name is required' : v === '.' || v === '..' ? 'That name is not allowed'
    : v.indexOf('/') >= 0 ? 'A name cannot contain /' : v.indexOf('\0') >= 0 ? 'A name cannot contain NUL' : '');
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const capOf = () => (window.__ttTransport === 'turn' || window.__ttTransport === 'ws' ? 50 * 1024 * 1024 : Infinity);
  const each = (list, fn) => list.reduce((p, x) => p.then((acc) => fn(x).then((d) => acc.concat([[x, d || { ok: false, error: 'failed' }]]), () => acc.concat([[x, { ok: false, error: 'box unreachable' }]]))), Promise.resolve([]));

  function dialog(o) {
    const { h } = window.__ttShellDom;
    const back = document.activeElement, id = 'ttfdlg' + (++uid);
    return new Promise((resolve) => {
      let inp = null, ck = null, ov = null;
      const finish = (ok) => {
        if (!ov) return;
        const r = ok ? { value: inp ? inp.value.trim() : '', checked: !!(ck && ck.checked) } : null;
        if (ov.parentNode) ov.parentNode.removeChild(ov);
        ov = null; modal--;
        try { if (back && back.focus) back.focus(); } catch (e) {}
        resolve(r);
      };
      const okB = h('button', { class: 'ttfbtn' + (o.danger ? ' ttfdanger' : ''), type: 'button', text: o.ok, on: { click: () => { if (!inp || inp.value.trim()) finish(true); } } });
      const noB = h('button', { class: 'ttfbtn', type: 'button', text: o.cancel || 'Cancel', on: { click: () => finish(false) } });
      if (o.value != null) {
        inp = h('input', { type: 'text', attrs: { 'aria-label': o.label || o.title, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }, on: { keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); okB.click(); } } } });
        inp.value = o.value;
      }
      if (o.check) ck = h('input', { type: 'checkbox' });
      const linesEl = h('div', { class: 'ttfdd', attrs: Object.assign({ id: id + 'd' }, o.scroll ? { tabindex: '0', role: 'group', 'aria-labelledby': id + 't' } : {}) }, ...(o.lines || []).map((l) => h('div', { text: l })));
      const stops = [o.scroll ? linesEl : null, inp, ck, noB, okB].filter(Boolean);
      ov = h('div', {
        class: 'ttfov',
        on: {
          mousedown: (e) => { if (e.target === ov) finish(false); },
          keydown: (e) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); return; }
            if (e.key !== 'Tab') return;
            const i = stops.indexOf(document.activeElement), n = stops.length;
            const j = e.shiftKey ? (i <= 0 ? n - 1 : i - 1) : (i < 0 || i >= n - 1 ? 0 : i + 1);
            e.preventDefault();
            try { stops[j].focus(); } catch (err) {}
          },
        },
      }, h('div', { class: 'ttfdlg', attrs: { role: o.danger ? 'alertdialog' : 'dialog', 'aria-modal': 'true', 'aria-labelledby': id + 't', 'aria-describedby': id + 'd' } },
        h('div', { class: 'ttfdt', text: o.title, attrs: { id: id + 't' } }),
        linesEl,
        inp,
        ck ? h('label', { class: 'ttfdck' }, ck, h('span', { text: o.check })) : null,
        h('div', { class: 'ttfdb' }, noB, okB)));
      css();
      document.body.appendChild(ov); modal++;
      const first = inp || (o.danger ? noB : okB);
      try { first.focus(); } catch (e) {}
      if (inp) { try { inp.setSelectionRange(0, o.select == null ? inp.value.length : o.select); } catch (e) {} }
    });
  }

  const CSS = '.ttfbar{flex:none;display:flex;flex-direction:column;gap:4px;margin:0 10px 6px;min-width:0}'
    + '.ttfline{display:flex;align-items:center;gap:2px;min-width:0}'
    + '.ttcrumbs{flex:1;min-width:0;display:flex;align-items:center;overflow-x:auto;white-space:nowrap;scrollbar-width:none;font-size:12px;color:var(--ttdim)}'
    + '.ttcrumb,.ttfchip,.ttfsort{background:none;border:0;color:inherit;font:inherit;font-size:12px;padding:2px 4px;border-radius:4px;cursor:pointer;white-space:nowrap}'
    + '.ttcrumb:hover,.ttfchip:hover,.ttfsort:hover{background:var(--tthover);color:var(--tttext)}'
    + '.ttcrumb[aria-current]{color:var(--tttext);font-weight:600}.ttcsep{opacity:.5;padding:0 1px}'
    + '.ttfchip{flex:none;color:var(--ttmute);border:1px solid var(--ttline,transparent)}.ttfsort{flex:none;color:var(--ttmute)}'
    + 'button.ttflt.ttgoto{flex:1;min-width:0;margin:0;font:inherit;font-size:12px;cursor:pointer;text-align:left}'
    + '.ttgotx{flex:1;min-width:0;height:16px;line-height:16px;display:flex;flex-wrap:wrap;overflow:hidden;white-space:nowrap}'
    + '.ttgotx:before{content:"";height:16px}.ttgotl{flex:1 0 auto}.ttfkbd{opacity:.6;font-size:11px;padding-left:6px}.ttfcount{flex:1;font-size:12px;color:var(--tttext);padding:0 4px}'
    + '.ttfck{width:13px;height:13px;flex:none;border:1px solid var(--ttmute);border-radius:3px;display:grid;place-items:center}'
    + '.ttfck svg{width:11px;height:11px;visibility:hidden}.ttsel .ttfck svg{visibility:visible}'
    + '.ttfckb{flex:none;width:19px;margin:0 -3px;align-self:stretch;display:grid;place-items:center}@media (pointer:coarse){.ttfckb{width:32px;margin:0 -6px}}'
    + '.ttfwrap{flex-wrap:wrap}.ttfwrap .ttfcount{white-space:nowrap}'
    + '.ttfres .ttfrel{color:var(--ttdim);font-size:11px;overflow:hidden;text-overflow:ellipsis;max-width:55%;flex:0 1 auto}'
    + '.ttrow.ttdrop{outline:1px dashed var(--ttaccent,#6af);outline-offset:-1px}.ttfchip.ttfwarn{color:var(--ttred)}'
    + '.ttfov{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.45);display:grid;place-items:center;padding:16px}'
    + '.ttfdlg{background:var(--ttpop,var(--ttbg,#1e1f22));color:var(--tttext,#eee);border:1px solid var(--ttline2,#444);border-radius:8px;padding:14px;'
    + 'width:min(440px,100%);box-sizing:border-box;display:flex;flex-direction:column;gap:10px;font:13px/1.4 system-ui,sans-serif}'
    + '.ttfdt{font-weight:600;font-size:14px}.ttfdd{color:var(--ttdim,#aaa);overflow-wrap:anywhere;display:flex;flex-direction:column;gap:2px;max-height:40vh;overflow:auto}'
    + '.ttfdlg input[type=text]{background:var(--ttfield,#111);color:inherit;border:1px solid var(--ttline2,#444);border-radius:4px;padding:6px 8px;font:inherit}'
    + '.ttfdck{display:flex;gap:6px;align-items:center;color:var(--ttdim,#aaa)}.ttfdb{display:flex;justify-content:flex-end;gap:8px}'
    + '.ttfbtn{background:var(--ttraise,transparent);color:inherit;border:1px solid var(--ttline2,#444);border-radius:4px;padding:5px 12px;font:inherit;cursor:pointer;min-height:30px}'
    + '.ttfbtn.ttfdanger{background:var(--ttred,#c33);border-color:var(--ttred,#c33);color:#fff}'
    + '.ttfbtn:focus-visible,.ttfchip:focus-visible,.ttfdd:focus-visible,.ttfdlg input:focus-visible{outline:2px solid var(--ttaccent,#6af);outline-offset:1px}';
  function css() {
    if (!document.head || document.getElementById('ttfilescss')) return;
    const st = document.createElement('style'); st.id = 'ttfilescss'; st.textContent = CSS; document.head.appendChild(st);
  }

  function crumbs(path, home) {
    const out = [], hm = home ? home.replace(/\/$/, '') : '';
    let base = '', rest = path;
    if (hm && (path === hm || path.indexOf(hm + '/') === 0)) { out.push(['~', hm]); base = hm; rest = path.slice(hm.length); }
    else out.push(['/', '/']);
    rest.split('/').filter(Boolean).forEach((seg) => { base += '/' + seg; out.push([seg, base]); });
    return out;
  }
  function score(c, q) {
    const n = c.name.toLowerCase(), r = c.rel.toLowerCase();
    let i = n.indexOf(q);
    if (i >= 0) return (i === 0 ? 0 : 1000) + i * 10 + r.length;
    i = r.indexOf(q);
    if (i >= 0) return 3000 + i * 2 + r.length;
    let j = 0;
    for (let k = 0; k < r.length && j < q.length; k++) if (r.charAt(k) === q.charAt(j)) j++;
    return j === q.length ? 6000 + r.length : -1;
  }
  function when(ms) {
    if (!ms) return '';
    const d = new Date(ms), now = new Date();
    const two = (x) => (x < 10 ? '0' : '') + x;
    if (d.toDateString() === now.toDateString()) return two(d.getHours()) + ':' + two(d.getMinutes());
    return d.getFullYear() === now.getFullYear() ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : String(d.getFullYear());
  }
  const cmp = (a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    const ea = a.ent || {}, eb = b.ent || {};
    const d = sortBy === 'date' ? (eb.mtime || 0) - (ea.mtime || 0) : sortBy === 'size' && !a.dir ? (eb.size || 0) - (ea.size || 0) : 0;
    return d || a.i - b.i;
  };

  function mount(host, root, cfg) {
    const { h, icon, iconBtn } = window.__ttShellDom;
    const api = cfg.api;
    css();
    const vs = views.get(host) || { home: '', editing: false, selecting: false };
    views.set(host, vs);
    if (root.home) vs.home = root.home;
    const show = (e) => api.showHidden() || e.name.charAt(0) !== '.';
    const want = new Set(cfg.expand || []);
    let over = null;
    const dropAt = (e) => {
      const r = e.target && e.target.closest ? e.target.closest('[role="treeitem"]') : null;
      const n = r && r._ttn;
      return { r: n && n.dir ? r : null, dir: n ? folderOf(n) : root.path };
    };
    const hilite = (r) => { if (over === r) return; if (over) over.classList.remove('ttdrop'); over = r; if (r) r.classList.add('ttdrop'); };
    const dropOk = (dir) => dragging && dragging.length && dragging.every((x) => dir !== x.fp && dir.indexOf(x.fp + '/') !== 0);
    const osDrag = (e) => { const t = api.uploadTo && !dragging && e.dataTransfer && e.dataTransfer.types; return !!t && Array.prototype.indexOf.call(t, 'Files') >= 0; };
    const el = h('div', {
      class: 'ttftree', attrs: { role: 'tree', 'aria-label': 'Files in ' + root.path },
      on: {
        dragover: (e) => {
          const t = dropAt(e);
          if (osDrag(e)) { e.preventDefault(); e.stopPropagation(); try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {} hilite(t.r); return; }
          if (!dropOk(t.dir)) { hilite(null); return; }
          e.preventDefault();
          try { e.dataTransfer.dropEffect = e.ctrlKey || e.altKey ? 'copy' : 'move'; } catch (err) {}
          hilite(t.r);
        },
        dragleave: (e) => { if (e.target === over) hilite(null); },
        drop: (e) => {
          const t = dropAt(e), list = dragging;
          hilite(null);
          if (osDrag(e)) { e.preventDefault(); e.stopPropagation(); upload(e.dataTransfer, t.dir); return; }
          if (!dropOk(t.dir)) return;
          e.preventDefault();
          dragging = null;
          transfer(list, t.dir, !!(e.ctrlKey || e.altKey));
        },
      },
    });
    let gone = false, focusFp = vs.focus || '', wantFocus = !!vs.focus;
    vs.focus = '';
    const picked = new Set();
    const join = (dir, name) => dir.replace(/\/$/, '') + '/' + name;
    function kidsOf(parent, d) {
      return (d.entries || []).filter(show).map((ent, i) => ({ i,
        fp: join(d.path, ent.name), name: ent.name, dir: !!ent.dir, ent, parent, level: parent ? parent.level + 1 : 1,
        open: false, kids: null, err: '', loading: false, page: PAGE,
      })).sort(cmp);
    }
    const top = { fp: root.path, level: 0, open: true, kids: null, page: PAGE };
    top.kids = kidsOf(null, root);
    const sibsOf = (n) => ((n.parent || top).kids || []).map((k) => (k.dir ? null : cfg.previewOf(k.fp, k.ent))).filter(Boolean);
    const resort = (n) => { if (n.kids) { n.kids.sort(cmp); n.kids.forEach(resort); } };

    function load(n, quiet) {
      if (n.loading) return Promise.resolve();
      n.loading = true; n.err = '';
      return api.listDir(n.fp).then((d) => {
        if (gone) return;
        n.loading = false;
        if (!d || !d.ok) { n.err = (d && d.error) || 'failed'; if (quiet) return; n.open = false; api.toast('Cannot open: ' + n.err); }
        else { n.kids = kidsOf(n, d); n.kids.forEach((k) => { if (k.dir && want.has(k.fp)) { k.open = true; load(k); } }); }
        if (!quiet) paint();
      }, () => {
        if (gone) return;
        n.loading = false; n.err = 'failed';
        if (!quiet) { n.open = false; api.toast('Cannot open folder'); paint(); }
      });
    }
    function setOpen(n, on) {
      if (!n.dir || n.open === on) return;
      n.open = on;
      if (on && !n.kids) load(n);
      paint();
    }
    function openFile(n) { const pv = cfg.previewOf(n.fp, n.ent); if (pv) api.preview(pv, sibsOf(n)); else api.dlFile(n.fp, n.name); }
    function tick(n) { if (picked.has(n.fp)) picked.delete(n.fp); else picked.add(n.fp); paint(); bar(); }
    function activate(n) {
      focusFp = n.fp;
      if (n.dir) setOpen(n, !n.open);
      else if (vs.selecting) tick(n);
      else openFile(n);
    }
    const folderOf = (n) => (n.dir ? n.fp : (n.parent || top).fp);
    function openPaths() { const o = []; const w = (n) => (n.kids || []).forEach((k) => { if (k.dir && k.open) { o.push(k.fp); w(k); } }); w(top); return o; }
    function refresh(focus, also) { if (gone) return null; vs.focus = focus || ''; return cfg.go(root.path, openPaths().concat(also || [])); }
    function pickedNodes() { const o = []; const w = (n) => (n.kids || []).forEach((k) => { if (picked.has(k.fp)) o.push(k); else if (k.kids) w(k); }); w(top); return o; }
    const targets = (n) => (vs.selecting && picked.has(n.fp) ? pickedNodes() : [n]);
    const LIST_MAX = 20;
    function report(res, verb, relist, retry) {
      const bad = res.filter((r) => !r[1].ok), n = res.length;
      if (!bad.length || n === 1) {
        if (bad.length) api.toast('Could not ' + { Moved: 'move', Copied: 'copy', Deleted: 'delete', Uploaded: 'upload' }[verb] + ' ' + bad[0][0].name + ': ' + bad[0][1].error);
        else api.toast(verb + ' ' + (n === 1 ? res[0][0].name : plural(n, 'item')));
        relist();
        return;
      }
      const lines = bad.slice(0, LIST_MAX).map((r) => r[0].name + ': ' + r[1].error);
      if (bad.length > LIST_MAX) lines.push('… and ' + (bad.length - LIST_MAX) + ' more');
      const ask = () => dialog({ title: verb + ' ' + (n - bad.length) + ' of ' + n + ' items', lines, scroll: true, ok: 'Try again (' + bad.length + ')', cancel: 'Close', danger: verb === 'Deleted' }).then((r) => {
        const at = document.activeElement;
        if (vs.live && (!at || at === document.body || !document.body.contains(at))) vs.live.focus();
        if (r) retry(bad.map((x) => x[0]));
      });
      Promise.resolve(relist()).then(ask, ask);
    }
    function batch(verb, items, fn, after) {
      const m = vs.live;
      if (!exclusive(() => each(items, fn).then((res) => {
        const good = res.filter((r) => r[1].ok), a = after(res, good.length ? good[good.length - 1][1].path : '');
        report(res, verb, () => (m && vs.live === m ? m.refresh(a[0], a[1]) : null), (left) => batch(verb, left, fn, after));
      }))) api.toast('Still working on the last change');
    }
    function newFolder(dir) {
      dialog({ title: 'New folder', lines: ['In ' + dir], value: 'New folder', label: 'Folder name', ok: 'Create' }).then((r) => {
        if (!r) return;
        const bad = nameErr(r.value);
        if (bad) { api.toast(bad); return; }
        api.fsop({ op: 'mkdir', path: dir, name: r.value }).then((d) => { if (!d.ok) api.toast('Could not create ' + r.value + ': ' + d.error); else refresh(d.path, [dir]); });
      });
    }
    function rename(n) {
      const dot = n.dir ? -1 : n.name.lastIndexOf('.');
      dialog({ title: 'Rename', lines: [n.fp], value: n.name, select: dot > 0 ? dot : null, label: 'New name', ok: 'Rename' }).then((r) => {
        if (!r || r.value === n.name) return;
        const bad = nameErr(r.value);
        if (bad) { api.toast(bad); return; }
        api.fsop({ op: 'rename', path: n.fp, name: r.value }).then((d) => { if (!d.ok) api.toast('Could not rename ' + n.name + ': ' + d.error); else refresh(d.path); });
      });
    }
    function mustAsk() {
      if (noWarn()) return Promise.resolve(false);
      return api.boxSetting ? Promise.resolve(api.boxSetting('files.deleteWarn')).then((v) => v !== false, () => true) : Promise.resolve(true);
    }
    function del(list) {
      if (!list.length) return;
      const one = list.length === 1, MAX = 6;
      const lines = list.slice(0, MAX).map((n) => n.fp + (n.dir ? '/ and everything in it' : ''));
      const more = list.slice(MAX), dirs = more.filter((n) => n.dir).length;
      if (more.length) lines.push('… and ' + plural(more.length, 'more item') + (dirs ? ', including ' + plural(dirs, 'folder') + ' and everything in ' + (dirs === 1 ? 'it' : 'them') : ''));
      lines.push('This deletes ' + (one ? 'it' : 'them') + ' on the box, as rm does. It cannot be undone here.');
      if (asking || busy) return;
      asking = true;
      mustAsk().then((ask) => (ask ? dialog({ title: one ? 'Delete “' + list[0].name + '”?' : 'Delete ' + list.length + ' items?', lines, check: 'Don\u2019t ask again on this device', ok: 'Delete', danger: true }) : { checked: false }))
        .then((r) => {
          asking = false;
          if (!r) return;
          if (r.checked) setNoWarn(true);
          const parent = (list[0].parent || top).fp;
          batch('Deleted', list, (n) => api.fsop({ op: 'delete', path: n.fp }), (res) => {
            res.forEach((x) => { if (x[1].ok) picked.delete(x[0].fp); });
            return [parent === root.path ? '' : parent];
          });
        }, () => { asking = false; });
    }
    function setClip(cut, list) {
      if (!list.length) return;
      clip = { cut, items: list.map((n) => ({ fp: n.fp, name: n.name })) };
      api.toast((cut ? 'Cut ' : 'Copied ') + (list.length === 1 ? list[0].name : plural(list.length, 'item')) + ' — paste into a folder (Ctrl+V)');
      bar();
    }
    function transfer(items, dir, copy) {
      const todo = items.filter((it) => copy || it.fp.slice(0, it.fp.lastIndexOf('/')) !== dir);
      if (!todo.length) return;
      batch(copy ? 'Copied' : 'Moved', todo, (it) => api.fsop({ op: copy ? 'copy' : 'move', path: it.fp, to: dir }), (res, last) => {
        if (!copy && clip && clip.cut) { const left = clip.items.filter((it) => res.some((x) => x[0].fp === it.fp && !x[1].ok)); clip = left.length ? { cut: true, items: left } : null; }
        if (!copy) res.forEach((x) => { if (x[1].ok) picked.delete(x[0].fp); });
        return [last || res[0][0].fp, [dir]];
      });
    }
    function paste(dir) { if (clip) transfer(clip.items, dir, !clip.cut); }
    function upload(dt, dir) {
      const files = [], skipped = [];
      const its = dt.items || [];
      for (let i = 0; i < (dt.files || []).length; i++) {
        const f = dt.files[i], it = its[i];
        let ent = null; try { ent = it && it.webkitGetAsEntry ? it.webkitGetAsEntry() : null; } catch (e) {}
        if (ent && ent.isDirectory) skipped.push(f.name + ' (a folder)');
        else if (f.size > capOf()) skipped.push(f.name + ' (over the ' + Math.round(capOf() / 1e6) + ' MB relay limit)');
        else files.push(f);
      }
      if (skipped.length) api.toast('Not uploaded: ' + skipped.join(', '));
      if (!files.length) return;
      if (busy) { api.toast('Still working on the last change'); return; }
      api.toast('Uploading ' + (files.length === 1 ? files[0].name : plural(files.length, 'file')) + ' to ' + dir + '…');
      batch('Uploaded', files, (f) => api.uploadTo(f, dir), (res, last) => [last, [dir]]);
    }

    function ops(n) {
      const x = [];
      if (n.dir) {
        x.push(['New folder here…', () => newFolder(n.fp)]);
        if (clip) x.push(['Paste here (' + plural(clip.items.length, 'item') + ')', () => paste(n.fp)]);
      }
      x.push(['Cut', () => setClip(true, targets(n))], ['Copy', () => setClip(false, targets(n))], ['Rename…', () => rename(n)], ['Delete…', () => del(targets(n))]);
      return x;
    }
    function menuAt(n, row) {
      const b = row && row.getBoundingClientRect ? row.getBoundingClientRect() : null;
      cfg.menu(b ? { clientX: Math.max(4, b.right - 220), clientY: b.bottom + 2 } : { clientX: 0, clientY: 0 }, n.fp, n.name, n.dir, n.ent, sibsOf(n), ops(n));
    }
    const rows = () => Array.prototype.slice.call(el.querySelectorAll('[role="treeitem"]'));
    function go(row) {
      if (!row) return;
      rows().forEach((r) => r.setAttribute('tabindex', r === row ? '0' : '-1'));
      focusFp = row._ttfp || '';
      try { row.focus(); } catch (e) {}
    }
    function onKey(e, n, row) {
      if (e.target !== row) return;
      const all = rows(), i = all.indexOf(row);
      const k = e.key;
      let hit = true;
      if (k === 'ArrowDown') go(all[i + 1]);
      else if (k === 'ArrowUp') go(all[i - 1]);
      else if (k === 'Home') go(all[0]);
      else if (k === 'End') go(all[all.length - 1]);
      else if (k === 'ArrowRight') { if (n && n.dir) { if (!n.open) setOpen(n, true); else if (n.kids && n.kids.length) go(all[i + 1]); } }
      else if (k === 'ArrowLeft') {
        if (n && n.dir && n.open) setOpen(n, false);
        else { const p = n ? n.parent : row._ttparent; if (p) go(all.find((r) => r._ttfp === p.fp)); }
      } else if (k === ' ' && n && vs.selecting) { focusFp = n.fp; tick(n); }
      else if (k === 'Enter' || k === ' ') row.click();
      else if (n && (k === 'ContextMenu' || (k === 'F10' && e.shiftKey))) menuAt(n, row);
      else if (n && k === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey) rename(n);
      else if (n && k === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey) { if (!e.repeat) del(targets(n)); }
      else if (n && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && /^[xcv]$/i.test(k)) {
        const c = k.toLowerCase();
        if (c === 'v') { if (!e.repeat) paste(folderOf(n)); } else setClip(c === 'x', targets(n));
      }
      else if (k.length === 1 && /\S/.test(k) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const c = k.toLowerCase(), order = all.slice(i + 1).concat(all.slice(0, i + 1));
        go(order.find((r) => r._ttname && r._ttname.charAt(0).toLowerCase() === c));
      } else hit = false;
      if (hit) { e.preventDefault(); e.stopPropagation(); }
    }
    const pad = (x, level) => { x.style.paddingLeft = (level * 12 - 4) + 'px'; return x; };
    function row(n, pos, size) {
      const sel = vs.selecting, on = sel && picked.has(n.fp);
      const r = h('div', {
        class: 'ttrow ttfile' + (n.open ? ' ttopen' : '') + (on ? ' ttsel' : ''), title: n.fp,
        attrs: Object.assign({ role: 'treeitem', tabindex: '-1', draggable: 'true', 'aria-level': n.level, 'aria-setsize': size, 'aria-posinset': pos },
          n.dir ? { 'aria-expanded': n.open ? 'true' : 'false' } : {}, n.loading ? { 'aria-busy': 'true' } : {},
          sel ? { 'aria-selected': on ? 'true' : 'false' } : {}),
        on: {
          click: () => { go(r); activate(n); },
          keydown: (e) => onKey(e, n, r),
          contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); focusFp = n.fp; cfg.menu(e, n.fp, n.name, n.dir, n.ent, sibsOf(n), ops(n)); },
          dragstart: (e) => {
            dragging = targets(n).map((x) => ({ fp: x.fp, name: x.name, dir: x.dir }));
            try { e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData('text/plain', dragging.map((x) => x.fp).join('\n')); } catch (err) {}
          },
          dragend: () => { dragging = null; },
        },
      },
      h('span', { class: 'tttw' }, n.dir ? icon('chev') : null),
      sel ? h('span', { class: 'ttfckb', attrs: { 'aria-hidden': 'true' }, on: n.dir ? { click: (e) => { e.stopPropagation(); go(r); tick(n); } } : {} }, h('span', { class: 'ttfck' }, icon('check'))) : null,
      h('span', { class: 'ttico' + (n.dir ? ' ttdir' : '') }, icon(n.dir ? 'folder' : 'file')),
      h('span', { class: 'ttname', text: n.name }),
      n.dir ? null : h('span', { class: 'ttmeta', text: sortBy === 'date' && n.ent.mtime ? when(n.ent.mtime) : api.fmtBytes(n.ent.size) }),
      h('span', { class: 'ttacts' },
        sel ? null : n.dir ? (cfg.openIn ? iconBtn('newwin', 'Open a new window here', () => cfg.openIn(n.fp, 'window')) : null)
          : iconBtn('download', 'Download', () => api.dlFile(n.fp, n.name)),
        iconBtn('more', n.dir ? 'More folder actions' : 'More file actions', () => menuAt(n, r))));
      r._ttfp = n.fp; r._ttname = n.name; r._ttn = n;
      return pad(r, n.level);
    }
    function note(n, text) {
      const r = h('div', {
        class: 'ttrow ttnote', text,
        attrs: { role: 'treeitem', tabindex: '-1', 'aria-disabled': 'true', 'aria-level': n.level + 1 },
        on: { keydown: (e) => onKey(e, null, r) },
      });
      r._ttfp = ''; r._ttname = ''; r._ttparent = n === top ? null : n;
      return pad(r, n.level + 1);
    }
    function more(n, level) {
      const left = n.kids.length - n.page;
      const r = h('div', {
        class: 'ttrow ttmore', attrs: { role: 'treeitem', tabindex: '-1', 'aria-level': level },
        on: { click: () => { const k = n.kids[n.page]; n.page += PAGE; focusFp = k ? k.fp : ''; paint(); }, keydown: (e) => onKey(e, null, r) },
      }, h('span', { class: 'tttw' }), h('span', { class: 'ttname', text: 'Show ' + Math.min(PAGE, left) + ' more of ' + left }));
      r._ttfp = ''; r._ttname = ''; r._ttparent = n === top ? null : n;
      return pad(r, level);
    }
    function walk(n, out) {
      const kids = n.kids || [];
      if (n !== top && n.loading && !n.kids) { out.push(note(n, 'Loading…')); return; }
      if (!kids.length) { out.push(note(n, 'Empty folder')); return; }
      const shown = kids.slice(0, n.page);
      shown.forEach((k, i) => {
        out.push(row(k, i + 1, kids.length));
        if (k.dir && k.open) walk(k, out);
      });
      if (kids.length > shown.length) out.push(more(n, n.level + 1));
    }
    function paint() {
      if (gone || finder) return;
      const had = el.contains && document.activeElement && el.contains(document.activeElement);
      while (el.firstChild) el.removeChild(el.firstChild);
      if (vs.selecting) el.setAttribute('aria-multiselectable', 'true'); else el.removeAttribute('aria-multiselectable');
      const out = [];
      walk(top, out);
      out.forEach((x) => el.appendChild(x));
      const all = rows();
      const cur = all.find((r) => focusFp && r._ttfp === focusFp) || all[0];
      all.forEach((r) => r.setAttribute('tabindex', r === cur ? '0' : '-1'));
      const hit = wantFocus && cur && cur._ttfp === focusFp;
      if (hit) wantFocus = false;
      if (cur && (had || hit) && !modal) { try { cur.focus(); } catch (e) {} }
    }

    const view = host.parentNode;
    const pathRow = view && view.querySelector ? view.querySelector('.ttflt') : null;
    const showPath = () => { if (pathRow) pathRow.style.display = vs.editing ? '' : 'none'; };
    const barEl = h('div', { class: 'ttfbar' });
    const crumbLine = h('div', { class: 'ttfline' });
    const tools = h('div', { class: 'ttfline' });
    barEl.appendChild(crumbLine); barEl.appendChild(tools);
    function paintCrumbs() {
      const nav = h('nav', { class: 'ttcrumbs', attrs: { 'aria-label': 'Folder path' } });
      const cs = crumbs(root.path, vs.home);
      cs.forEach(([label, p], i) => {
        if (i && cs[i - 1][1] !== '/') nav.appendChild(h('span', { class: 'ttcsep', text: '›', attrs: { 'aria-hidden': 'true' } }));
        const last = i === cs.length - 1;
        nav.appendChild(h('button', {
          class: 'ttcrumb', type: 'button', text: label, title: p,
          attrs: Object.assign({ 'aria-label': label === '~' ? 'Home' : label }, last ? { 'aria-current': 'location' } : {}),
          on: { click: () => { if (!last) cfg.go(p); } },
        }));
      });
      crumbLine.appendChild(nav);
      try { nav.scrollLeft = 1e6; } catch (e) {}
      if (vs.home && cs[0][0] !== '~') crumbLine.appendChild(h('button', { class: 'ttfchip', type: 'button', text: '~', title: 'Home folder', attrs: { 'aria-label': 'Home folder' }, on: { click: () => cfg.go(vs.home) } }));
      if (!root.uploads || root.uploads !== root.path) crumbLine.appendChild(h('button', { class: 'ttfchip', type: 'button', text: 'Uploads', title: root.uploads || 'The upload folder', on: { click: () => cfg.go('') } }));
    }
    function downloadPicked() {
      const list = pickedNodes(), files = list.filter((n) => !n.dir), dirs = list.filter((n) => n.dir);
      if (files.length) api.toast('Downloading ' + plural(files.length, 'file') + '…');
      files.concat(dirs).reduce((p, n) => p.then(() => { if (!gone) return n.dir ? api.dlZip(n.fp) : api.dlFile(n.fp, n.name); }).catch(() => {}), Promise.resolve());
    }
    function setSelecting(on) { vs.selecting = on; picked.clear(); paint(); bar(); }
    function bar() {
      if (gone) return;
      const had = barEl.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : '';
      while (tools.firstChild) tools.removeChild(tools.firstChild);
      tools.classList.toggle('ttfwrap', vs.selecting && !finder);
      if (finder) { tools.appendChild(finder.box); return; }
      if (vs.selecting) {
        tools.appendChild(iconBtn('x', 'Done selecting', () => setSelecting(false)));
        const count = pickedNodes().length;
        tools.appendChild(h('span', { class: 'ttfcount', text: count ? count + ' selected' : 'Tick files or folders', attrs: { 'aria-live': 'polite' } }));
        if (count) {
          tools.appendChild(iconBtn('download', 'Download selected', downloadPicked));
          const chip = (text, label, fn) => tools.appendChild(h('button', { class: 'ttfchip', type: 'button', text, title: label, attrs: { 'aria-label': label }, on: { click: fn } }));
          chip('Cut', 'Cut selected', () => setClip(true, pickedNodes()));
          chip('Copy', 'Copy selected', () => setClip(false, pickedNodes()));
          chip('Delete', 'Delete selected', () => del(pickedNodes()));
        }
      } else {
        tools.appendChild(h('button', {
          class: 'ttflt ttgoto', type: 'button', title: 'Go to file (Ctrl+P)', attrs: { 'aria-label': 'Go to file', 'aria-keyshortcuts': 'Control+P' },
          on: { click: () => openFinder() },
        }, icon('search'), h('span', { class: 'ttgotx' }, h('span', { class: 'ttgotl', text: 'Go to file' }), h('span', { class: 'ttfkbd', text: 'Ctrl+P' }))));
        const next = SORTS[(SORTS.indexOf(sortBy) + 1) % SORTS.length];
        tools.appendChild(h('button', {
          class: 'ttfsort', type: 'button', text: SORT_LABEL[sortBy], title: 'Sorted by ' + SORT_LABEL[sortBy].toLowerCase() + ' — click to sort by ' + SORT_LABEL[next].toLowerCase(),
          attrs: { 'aria-label': 'Sort by ' + SORT_LABEL[next].toLowerCase() },
          on: { click: () => setSort(next) },
        }));
        tools.appendChild(iconBtn('check', 'Select files', () => setSelecting(true)));
        tools.appendChild(iconBtn('plus', 'New folder', () => newFolder(root.path)));
        if (clip) {
          const what = plural(clip.items.length, 'item');
          tools.appendChild(h('button', {
            class: 'ttfchip', type: 'button', text: 'Paste ' + clip.items.length, title: (clip.cut ? 'Move ' : 'Copy ') + what + ' into ' + root.path,
            attrs: { 'aria-label': 'Paste ' + what + ' here' }, on: { click: () => paste(root.path) },
          }));
          tools.appendChild(iconBtn('x', 'Clear the clipboard', () => { clip = null; bar(); }));
        }
        if (noWarn()) {
          tools.appendChild(h('button', {
            class: 'ttfchip ttfwarn', type: 'button', text: 'No delete warning', title: 'Delete does not ask on this device. Click to ask again.',
            attrs: { 'aria-label': 'Delete warnings are off on this device: turn them back on' },
            on: { click: () => { setNoWarn(false); api.toast('Delete asks first again on this device'); bar(); } },
          }));
        }
        if (cfg.openIn) tools.appendChild(iconBtn('newwin', 'Open a new window here', () => cfg.openIn(root.path, 'window')));
        tools.appendChild(iconBtn('pencil', vs.editing ? 'Hide the path box' : 'Edit the path', () => {
          vs.editing = !vs.editing; showPath(); bar();
          if (vs.editing && pathRow) { const i = pathRow.querySelector('input'); if (i) try { i.focus(); } catch (e) {} }
        }, vs.editing ? 'tton' : ''));
      }
      if (had) { const b = Array.prototype.slice.call(tools.querySelectorAll('button')).find((x) => x.getAttribute('aria-label') === had); if (b) try { b.focus(); } catch (e) {} }
    }
    function setSort(s) {
      sortBy = s;
      try { window.localStorage.setItem(SORT_KEY, s); } catch (e) {}
      resort(top); paint(); bar();
    }

    let finder = null;
    function candidates() {
      const out = [], base = root.path.replace(/\/$/, '') + '/';
      const w = (n) => (n.kids || []).forEach((k) => { out.push({ n: k, name: k.name, rel: k.fp.indexOf(base) === 0 ? k.fp.slice(base.length) : k.fp }); if (k.kids) w(k); });
      w(top);
      return out;
    }
    function crawl(f) {
      const q = [top];
      let busy = 0;
      const pump = () => {
        if (gone || finder !== f) return;
        while (busy < 2 && q.length) {
          const n = q.shift();
          if (n.kids) { (n.kids || []).forEach((k) => { if (k.dir && k.level < DEPTH && !SKIP.has(k.name)) q.push(k); }); continue; }
          if (n.err || f.listed >= CRAWL) continue;
          f.listed++; busy++;
          load(n, true).then(() => { busy--; if (n.kids) q.push(n); f.render(); pump(); });
        }
        if (!busy) { f.done = true; f.render(); }
      };
      pump();
    }
    function openFinder() {
      if (gone) return;
      if (finder) { try { finder.input.focus(); } catch (e) {} return; }
      const lb = h('div', { class: 'ttfres', attrs: { role: 'listbox', id: 'ttfres' + (++uid), 'aria-label': 'Matching files' } });
      const status = h('div', { class: 'ttnote', attrs: { 'aria-live': 'polite' } });
      const input = h('input', {
        type: 'text',
        attrs: { placeholder: 'Go to file — type a name', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': lb.id, 'aria-autocomplete': 'list', 'aria-label': 'Go to file' },
        on: {
          input: () => { f.act = 0; f.render(); },
          keydown: (e) => {
            const k = e.key;
            if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFinder(true); }
            else if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); f.act = Math.max(0, Math.min(f.hits.length - 1, f.act + (k === 'ArrowDown' ? 1 : -1))); f.render(); }
            else if (k === 'Enter') { e.preventDefault(); if (f.hits[f.act]) pick(f.hits[f.act].n); }
          },
        },
      });
      const f = {
        input, lb, act: 0, hits: [], listed: 0, done: false,
        box: h('label', { class: 'ttflt ttgoto' }, icon('search'), input, iconBtn('x', 'Close Go to file', () => closeFinder(true))),
        render() {
          if (finder !== f) return;
          const q = input.value.trim().toLowerCase();
          const all = candidates();
          f.hits = q ? all.map((c) => ({ c, s: score(c, q) })).filter((x) => x.s >= 0).sort((a, b) => a.s - b.s).slice(0, HITS).map((x) => x.c) : [];
          if (f.act >= f.hits.length) f.act = Math.max(0, f.hits.length - 1);
          while (lb.firstChild) lb.removeChild(lb.firstChild);
          f.hits.forEach((c, i) => {
            const o = h('div', {
              class: 'ttrow ttfile' + (i === f.act ? ' ttsel' : ''), title: c.n.fp,
              attrs: { role: 'option', id: lb.id + '-' + i, 'aria-selected': i === f.act ? 'true' : 'false' },
              on: { click: () => pick(c.n) },
            }, h('span', { class: 'tttw' }), h('span', { class: 'ttico' + (c.n.dir ? ' ttdir' : '') }, icon(c.n.dir ? 'folder' : 'file')),
            h('span', { class: 'ttname', text: c.name }), h('span', { class: 'ttfrel', text: c.rel.slice(0, Math.max(0, c.rel.length - c.name.length - 1)) }));
            lb.appendChild(o);
          });
          if (f.hits[f.act]) input.setAttribute('aria-activedescendant', lb.id + '-' + f.act); else input.removeAttribute('aria-activedescendant');
          status.textContent = (q && !f.hits.length ? 'No match. ' : '')
            + (f.done ? 'Searched ' + all.length + ' names' + (f.listed >= CRAWL ? ' (stopped at ' + CRAWL + ' folders)' : '') : 'Searching… ' + all.length + ' names so far');
        },
      };
      finder = f;
      el.style.display = 'none';
      host.insertBefore(status, el); host.insertBefore(lb, status);
      f.status = status;
      bar();
      try { input.focus(); } catch (e) {}
      f.render();
      crawl(f);
    }
    function closeFinder(refocus) {
      const f = finder;
      if (!f) return;
      finder = null;
      [f.lb, f.status].forEach((x) => { if (x.parentNode) x.parentNode.removeChild(x); });
      el.style.display = '';
      if (gone) return;
      paint(); bar();
      if (refocus) focusRow();
    }
    function focusRow() { const r = rows().find((x) => x.getAttribute('tabindex') === '0'); if (r) try { r.focus(); } catch (e) {} }
    function pick(n) {
      closeFinder(false);
      for (let p = n.parent; p; p = p.parent) p.open = true;
      for (let c = n; c; c = c.parent) { const sib = (c.parent || top); const i = (sib.kids || []).indexOf(c); if (i >= sib.page) sib.page = i + 1; }
      focusFp = n.fp;
      if (n.dir) setOpen(n, true);
      paint();
      focusRow();
      if (!n.dir) openFile(n);
    }
    const onViewKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); e.stopPropagation(); openFinder(); }
    };

    top.kids.forEach((k) => { if (k.dir && want.has(k.fp)) { k.open = true; load(k); } });
    paint();
    host.appendChild(el);
    if (view) {
      view.insertBefore(barEl, host);
      view.addEventListener('keydown', onViewKey);
    }
    paintCrumbs(); showPath(); bar();
    const me = vs.live = { refresh, focus: focusRow };
    return {
      el,
      openPaths,
      focus: focusRow,
      find: openFinder,
      destroy() {
        closeFinder(false);
        gone = true;
        if (vs.live === me) vs.live = null;
        if (el.parentNode) el.parentNode.removeChild(el);
        if (barEl.parentNode) barEl.parentNode.removeChild(barEl);
        if (view) view.removeEventListener('keydown', onViewKey);
        if (pathRow) pathRow.style.display = '';
      },
    };
  }
  let uid = 0;

  window.__ttFilesTree = { mount, PAGE, CRAWL, crumbs, score };
})();
