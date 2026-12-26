(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const V = window.__ttShellViews = window.__ttShellViews || {};
  if (V.snippets) return;
  const D = () => window.__ttShellDom;

  function mount(host, ctx) {
    const { h, iconBtn, confirmBtn, clear, icon } = D();
    const api = ctx.api;
    let snips = [], filter = '', alive = true, waiting = '';
    host.setTitle('Snippets');

    const run = (sn) => { ctx.done(); api.runSnippet(sn.text); };
    const fail = (e) => api.toast(e && e.refused && e.message ? e.message : 'Failed');
    const post = (body) => api.snippetsPost(body).then(() => load()).catch(fail);
    const back = () => { if (ctx.back) ctx.back(); else api.closeSheet(); };
    const saved = (body) => api.snippetsPost(body).then(() => { back(); load(); }).catch(fail);
    const edit = (sn, i) => api.editSnippet('Edit snippet', sn.label || sn.text, sn.text, (label, text) => saved({ op: 'edit', i, label, text }));
    const add = () => api.editSnippet('Add snippet', '', '', (label, text) => saved({ op: 'add', label, text }));
    host.acts.appendChild(iconBtn('plus', 'Add snippet', add));

    const flt = h('input', {
      class: 'ttfltin', type: 'text', attrs: { placeholder: 'Filter snippets', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Filter snippets' },
      on: { input: () => { filter = flt.value.trim().toLowerCase(); paint(); } },
    });
    const list = h('div', {
      class: 'ttscroll', attrs: { tabindex: '-1' },
      on: {
        keydown: (e) => {
          if (e.target === flt || !/^[1-9]$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
          const sn = snips[parseInt(e.key, 10) - 1];
          if (sn) { e.preventDefault(); e.stopPropagation(); run(sn); }
        },
      },
    });
    host.body.appendChild(h('label', { class: 'ttflt' }, icon('search'), flt));
    host.body.appendChild(list);

    function menu(e, sn, i) {
      ctx.menu(e.clientX, e.clientY, [
        ['Send', () => run(sn)],
        ['Paste without Enter', () => { ctx.done(); api.pasteText(sn.text); }],
        null,
        ['Edit…', () => edit(sn, i)],
        ['Move up', i > 0 ? () => post({ op: 'move', i, j: i - 1 }) : () => {}],
        ['Move down', i < snips.length - 1 ? () => post({ op: 'move', i, j: i + 1 }) : () => {}],
        ['Delete', () => post({ op: 'del', i }), 'Delete — confirm?'],
      ]);
    }
    function paint() {
      clear(list);
      const shown = snips.map((sn, i) => [sn, i]).filter(([sn]) => !filter
        || String(sn.label || '').toLowerCase().indexOf(filter) >= 0 || String(sn.text || '').toLowerCase().indexOf(filter) >= 0);
      if (waiting) list.appendChild(R.note(waiting));
      else if (!snips.length) list.appendChild(h('div', { class: 'ttnote', text: 'No snippets yet — ＋ adds one' }));
      shown.forEach(([sn, i]) => {
        list.appendChild(h('div', {
          class: 'ttrow ttsnip', attrs: { tabindex: '0' }, title: 'Click to send · ' + sn.text,
          on: {
            click: () => run(sn),
            keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); run(sn); } },
            contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); menu(e, sn, i); },
          },
        },
        h('span', { class: 'ttkey', text: i < 9 ? String(i + 1) : '' }),
        h('span', { class: 'ttname', text: sn.label || sn.text }),
        h('span', { class: 'ttcmd ttmeta', text: sn.text }),
        h('span', { class: 'ttacts' },
          iconBtn('pencil', 'Edit', () => edit(sn, i)),
          iconBtn('more', 'More snippet actions', (e) => { const b = e.currentTarget.getBoundingClientRect(); menu({ clientX: Math.max(4, b.right - 190), clientY: b.bottom + 2 }, sn, i); }),
          confirmBtn('x', 'Delete', 'Click again to delete', () => post({ op: 'del', i }), api.toast))));
      });
    }
    let seq = 0;
    const R = window.__ttShellRetry;
    const retry = R.make({ attempt: () => load(), onConn: api.onConn, onLink: failed });
    function failed(f) {
      waiting = f.text;
      if (f.wait) { if (!R.retext(list, f.text)) paint(); return; }
      clear(list);
      list.appendChild(h('div', { class: 'ttnote ttwarn', text: 'Snippets unavailable: ' + f.cause + ' — retrying in ' + f.secs + 's' }));
      list.appendChild(h('button', { class: 'ttlink', type: 'button', text: '↻ Retry', on: { click: () => retry.retryNow() } }));
    }
    function load() {
      const my = ++seq;
      return api.snippetsGet().then((d) => {
        if (!alive || my !== seq) return;
        retry.ok();
        snips = (d && d.snippets) || []; waiting = '';
        api.setSnipList(snips);
        paint();
      }).catch((e) => {
        if (!alive || my !== seq) return;
        failed(retry.failed(e));
      });
    }
    list.appendChild(h('div', { class: 'ttnote', text: 'Loading…' }));
    load();
    return {
      unmount() { alive = false; retry.stop(); },
      focus() { try { list.focus(); } catch (e) {} },
      reload: load,
    };
  }

  V.snippets = { title: 'Snippets', icon: 'snippets', mount };
})();
