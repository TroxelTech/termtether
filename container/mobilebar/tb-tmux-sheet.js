(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.tmuxSheet) return;
  let isOwnerUi, onTap, ownerOnlyToast, ownerUiShows, quiet, toast, twoTap;
  P.tmuxSheet = (_tb) => {
    ({
      isOwnerUi, onTap, ownerOnlyToast, ownerUiShows, quiet, toast, twoTap,
    } = _tb);
    return { showTmux };
  };

  const ROUTE = '/__termtether/tmux-options';
  const MONO = 'font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace';
  const DIM = 'color:var(--ttdim);font-size:12px;line-height:1.4;padding:2px 2px';
  const FIELD = 'box-sizing:border-box;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:6px;padding:6px 8px;' + MONO;

  function call(method, body, query) {
    const init = { method, cache: 'no-store' };
    if (body) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(body); }
    return fetch(ROUTE + (query || ''), init)
      .then((r) => r.json().catch(() => ({})).then((d) => ({ ok: !!(r.ok && d && d.ok), status: r.status, d: d || {} })));
  }
  const confCall = (body) => fetch('/__termtether/tmux.conf', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json().catch(() => ({})).then((d) => ({ ok: !!(r.ok && d && d.ok), d: d || {} })));

  const text = (v) => (Array.isArray(v) ? v.join(', ') : (v === undefined || v === null ? '' : String(v)));

  function tmuxRowView(o, running) {
    const live = o.current !== undefined;
    const fromFile = !live && o.file && o.file.value !== undefined;
    const value = live ? text(o.current) : fromFile ? text(o.file.value) : text(o.default);
    const from = live ? (o.managed ? 'set here' : o.file && !o.file.managed ? 'your ~/.tmux.conf' : 'tmux')
      : fromFile ? (o.file.managed ? 'set here' : 'your ~/.tmux.conf') : 'default';
    let control = 'text';
    if (o.status === 'append-only') control = 'append';
    else if (o.type === 'bool') control = 'toggle';
    else if (o.type === 'enum') control = (o.values || []).length <= 4 ? 'choice' : 'select';
    else if (o.type === 'number') control = 'number';
    const locked = o.status === 'owned' ? 'TermTether\'s: ' + (o.owned || 'it depends on this value')
      : o.status === 'unsupported' ? 'Needs tmux ≥ ' + o.since
        : o.owner ? 'Set in your ~/.tmux.conf. Change it there, or turn on “TermTether settings override ~/.tmux.conf” above.' : '';
    const changed = value !== text(o.default);
    return {
      name: o.name, control, locked, value, from, changed, array: !!o.array,
      reset: !locked && control !== 'append' && (!!(o.managed && o.managed.length) || (changed && running)),
      meta: o.scope + ' · default ' + (text(o.default) || '(empty)') + (o.since && o.since !== '3.0' ? ' · tmux ≥ ' + o.since : ''),
      warn: [o.runs ? 'Can run a shell command as you.' : '', o.note || ''].filter(Boolean).join(' '),
    };
  }

  const matches = (o, q) => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = [o.name || o.id, o.description, o.group, ...(o.asks || []), o.note || '', o.title || '', ...(o.set || []).map((s) => s[0])].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  };


  function settingsFrame() {
    return (typeof window !== 'undefined' && window.__ttSettingsFrame) || null;
  }
  function settingsBox(spec) {
    spec = spec || {};
    const F = settingsFrame();
    if (F && typeof F.open === 'function') return F.open(spec);
    const doc = document;
    const page = doc.createElement('div');
    page.className = 'ttsetpage';
    try { if (spec.keep && page.dataset) page.dataset.ttkeep = spec.keep; } catch (e) { quiet(e); }
    try { if (spec.title && page.dataset) page.dataset.ttpage = spec.title; } catch (e1) { quiet(e1); }
    const back = doc.createElement('button');
    back.type = 'button';
    back.className = 'ttsetback';
    try { back.setAttribute('aria-label', 'Back'); } catch (e2) { quiet(e2); }
    back.textContent = '‹ ' + (spec.category || 'Settings') + (spec.title ? ' / ' + spec.title : '');
    const body = doc.createElement('div');
    body.className = 'ttsetpb';
    page.appendChild(back);
    page.appendChild(body);
    back.addEventListener('click', () => {
      if (typeof spec.onBack === 'function') spec.onBack();
      else if (page.remove) page.remove();
    });
    if (doc.body && doc.body.appendChild) doc.body.appendChild(page);
    body._page = page;
    return body;
  }
  function frameBack() {
    const F = settingsFrame();
    if (F && F.back) F.back();
  }
  function showTmux() {
    if (!ownerUiShows('boxSettings', isOwnerUi())) return ownerOnlyToast();
    const box = settingsBox({ title: 'Terminal options', category: 'TermTether', wide: true });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Terminal options'; box.appendChild(hd);
    const sw = document.createElement('button'); sw.className = 'c7it'; sw.dataset.ttfk = 'tmux:mode'; box.appendChild(sw);
    const body = document.createElement('div'); box.appendChild(body);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);

    const st = { mode: 'options', data: null, q: '', open: new Set(), draft: null };
    const say = (el, msg, warn) => { el.textContent = msg || ''; el.style.display = msg ? '' : 'none'; el.style.color = warn ? 'var(--ttwarn)' : 'var(--ttdim)'; };
    const div = (css, t) => { const e = document.createElement('div'); if (css) e.style.cssText = css; if (t !== undefined) e.textContent = t; return e; };
    const btn = (label, fn, css) => { const b = document.createElement('button'); b.className = 'c7it'; b.textContent = label; if (css) b.style.cssText = css; if (fn) onTap(b, fn); return b; };

    function mode(m) {
      st.mode = m;
      sw.textContent = m === 'options' ? '✎ Switch to config edit' : '☰ Switch to options';
      body.textContent = '';
      if (m === 'options') { st.data = null; options(); } else confEdit();
    }
    onTap(sw, () => mode(st.mode === 'options' ? 'conf' : 'options'));

    let list = null;
    function options() {
      const head = div(DIM, 'Reading tmux…'); body.appendChild(head);
      const search = document.createElement('input');
      search.type = 'search'; search.placeholder = 'Search options and recipes'; search.style.cssText = FIELD + ';width:100%;margin:6px 0 8px';
      search.setAttribute('autocapitalize', 'off'); search.setAttribute('autocorrect', 'off'); search.spellcheck = false;
      search.value = st.q;
      search.addEventListener('input', () => { st.q = search.value; paint(); });
      body.appendChild(search);
      list = document.createElement('div'); body.appendChild(list);
      call('GET', null, '?all=1').then((r) => {
        if (st.mode !== 'options') return;
        if (!r.ok) { head.textContent = (r.d && r.d.error) || 'Could not read tmux options from this TermTether.'; return; }
        st.data = r.d;
        const v = r.d.version || {};
        head.textContent = 'tmux ' + (v.server || v.binary || 'unknown') + (v.running ? '' : ' (no server running: changes apply when tmux next starts)')
          + ' · ' + (r.d.catalogue || 0) + ' options. Changes apply now and are kept in ~/.tmux.conf.';
        paint();
      }, () => { head.textContent = 'Could not reach this TermTether.'; });
    }

    function change(req, label) {
      return call('POST', req).then((r) => {
        if (!r.ok) { toast((r.d && r.d.error) || 'tmux refused it', 6000); return false; }
        toast(r.d.warn ? label + ' — ' + r.d.warn : label, r.d.warn ? 6000 : undefined);
        return call('GET', null, '?all=1').then((g) => { if (g.ok && st.mode === 'options') { st.data = g.d; paint(); } return true; });
      }, () => { toast('Could not reach this TermTether'); return false; });
    }

    function paint() {
      if (!list || !st.data) return;
      const D = window.__ttShellDom;
      const back = D && D.keep ? D.keep(box) : () => {};
      list.textContent = '';
      const d = st.data;
      const q = st.q.trim();
      const opts = (d.options || []).filter((o) => !q || matches(o, q));
      const recipes = (d.recipes || []).filter((r) => !q || matches(r, q));
      if (d.shared && d.shared.loaded) list.appendChild(overrideRow(d.shared));
      if (d.conflicts && d.conflicts.length) {
        list.appendChild(div(DIM + ';color:var(--ttwarn)', 'Your own lines after the options block override: ' + d.conflicts.join(', ') + '. Edit them in config edit.'));
      }
      const section = (id, label, n, fill) => {
        if (!n) return;
        const on = !!q || st.open.has(id);
        const h = btn((on ? '▾ ' : '▸ ') + label + ' (' + n + ')', () => { if (st.open.has(id)) st.open.delete(id); else st.open.add(id); paint(); });
        h.dataset.ttfk = 'tmuxgrp:' + id; h.dataset.ttgroup = id;
        list.appendChild(h);
        if (on) fill();
      };
      section('recipes', 'Recipes', recipes.length, () => recipes.forEach((r) => list.appendChild(recipeRow(r))));
      for (const g of d.groups || []) {
        const rows = opts.filter((o) => o.group === g.id);
        section(g.id, g.label, rows.length, () => rows.forEach((o) => list.appendChild(optRow(o))));
      }
      const other = (d.otherLines || []).filter((l) => !q || l.toLowerCase().includes(q.toLowerCase()));
      section('other', 'Other lines (edited directly)', other.length, () => {
        list.appendChild(div(DIM, 'Lines in ~/.tmux.conf that are not catalogue options. They are kept as written; change them in config edit.'));
        const pre = div(MONO + ';white-space:pre-wrap;word-break:break-all;padding:4px 6px;color:var(--tttext)', other.join('\n'));
        list.appendChild(pre);
      });
      if (!list.children.length) list.appendChild(div(DIM, q ? 'Nothing matches “' + q + '”.' : 'This TermTether listed no options.'));
      back();
    }

    function overrideRow(sh) {
      const wrap = div('margin:0 0 10px;padding:6px 4px;border-bottom:1px solid var(--ttline2)'); wrap.dataset.ttoverride = sh.override ? 'on' : 'off';
      const b = btn((sh.override ? '☑ ' : '☐ ') + 'TermTether settings override ~/.tmux.conf', () => {
        call('POST', { op: 'override', on: !sh.override }).then((r) => {
          if (!r.ok) { toast((r.d && r.d.error) || 'Could not change it', 6000); return; }
          toast(r.d.override ? 'TermTether settings now win over ~/.tmux.conf' : 'Your ~/.tmux.conf wins again');
          return call('GET', null, '?all=1').then((g) => { if (g.ok && st.mode === 'options') { st.data = g.d; paint(); } });
        }, () => toast('Could not reach this TermTether'));
      });
      b.dataset.ttfk = 'tmux:override';
      wrap.appendChild(b);
      const n = (sh.ownerSet || []).length;
      wrap.appendChild(div(DIM, sh.override
        ? 'On: TermTether\'s settings apply even where your ~/.tmux.conf sets the same option.'
        : 'Off: an option your ~/.tmux.conf sets is yours, and TermTether leaves it alone' + (n ? ' (' + n + ' of them, greyed out below).' : '.')));
      if ((sh.unresolved || []).length) {
        wrap.appendChild(div(DIM, 'Your ~/.tmux.conf uses ' + sh.unresolved.join(', ') + ': an option set that way is not seen here, so TermTether\'s value applies to it.'));
      }
      if (sh.stale) wrap.appendChild(div(DIM + ';color:var(--ttwarn)', '~/.tmux/termtether.conf predates your last edit of ~/.tmux.conf; it is brought up to date when TermTether restarts or you save in config edit.'));
      return wrap;
    }

    function optRow(o) {
      const v = tmuxRowView(o, !!(st.data.version && st.data.version.running));
      const wrap = div('margin:0 0 12px;padding:6px 4px;border-bottom:1px solid var(--ttline2)'); wrap.dataset.ttopt = o.name;
      wrap.appendChild(div(MONO + ';color:var(--tttext)', o.name));
      wrap.appendChild(div(DIM, o.description));
      wrap.appendChild(div(DIM, v.meta + ' · now ' + (v.value || '(empty)') + ' (' + v.from + ')'));
      if (v.locked) { wrap.appendChild(div(DIM + ';color:var(--ttwarn)', v.locked)); return wrap; }
      if (v.warn) wrap.appendChild(div(DIM + ';color:var(--ttwarn)', v.warn));
      const ctl = div('display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:4px'); wrap.appendChild(ctl);
      const set = (value, extra) => change(Object.assign({ op: 'set', name: o.name, value }, extra || {}), o.name + ' ' + (extra && extra.append ? '+= ' : '= ') + value);
      const fk = (el, k) => { el.dataset.ttfk = 'tmux:' + o.name + ':' + k; return el; };
      if (v.control === 'toggle') {
        const on = v.value === 'on';
        const Tog = window.__ttToggle;
        const b = (Tog && typeof Tog.create === 'function') ? Tog.create({
          label: '', ariaLabel: o.name, checked: on,
          onToggle(next) { set(next ? 'on' : 'off'); },
        }) : Object.assign(document.createElement('button'), { textContent: on ? 'on' : 'off' });
        fk(b, 'toggle');
        ctl.appendChild(b);
      } else if (v.control === 'choice') {
        for (const c of o.values) {
          const b = fk(btn((c === v.value ? '● ' : '○ ') + c, () => { if (c !== v.value) set(c); }, 'width:auto;flex:0 0 auto;margin:0'), 'choice:' + c);
          if (c === v.value) b.className = 'c7it c7on';
          ctl.appendChild(b);
        }
      } else if (v.control === 'select') {
        const sel = fk(document.createElement('select'), 'select'); sel.style.cssText = FIELD;
        for (const c of o.values) { const op = document.createElement('option'); op.value = c; op.textContent = c; if (c === v.value) op.selected = true; sel.appendChild(op); }
        sel.value = v.value;
        sel.addEventListener('change', () => set(sel.value));
        ctl.appendChild(sel);
      } else {
        const inp = fk(document.createElement('input'), 'value');
        inp.style.cssText = FIELD + ';flex:1 1 12em;min-width:8em';
        inp.setAttribute('autocapitalize', 'off'); inp.setAttribute('autocorrect', 'off'); inp.spellcheck = false;
        if (v.control === 'number') { inp.type = 'number'; inp.inputMode = 'numeric'; inp.min = String(o.min); inp.max = String(o.max); }
        else inp.type = 'text';
        inp.value = v.control === 'append' || v.array ? '' : v.value;
        if (v.control === 'append' || v.array) inp.placeholder = 'pattern:feature';
        const go = (append) => {
          const val = inp.value;
          if (v.control === 'number') {
            const n = Number(val);
            if (!/^-?\d+$/.test(String(val).trim()) || n < o.min || n > o.max) { toast(o.name + ' takes a whole number from ' + o.min + ' to ' + o.max, 5000); return; }
          }
          if (v.control !== 'text' && v.control !== 'number' && !String(val).trim()) return;
          set(val, append ? { append: true } : undefined);
        };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(v.control === 'append'); } });
        ctl.appendChild(inp);
        if (v.control === 'append') ctl.appendChild(fk(btn('＋ Add entry', () => go(true), 'width:auto;flex:0 0 auto;margin:0'), 'append'));
        else {
          ctl.appendChild(fk(btn('Set', () => go(false), 'width:auto;flex:0 0 auto;margin:0'), 'set'));
          if (v.array) ctl.appendChild(fk(btn('＋ Append', () => go(true), 'width:auto;flex:0 0 auto;margin:0'), 'append'));
        }
      }
      if (v.reset) {
        ctl.appendChild(fk(btn('↩ Reset to default', () => change({ op: 'unset', name: o.name }, o.name + ' reset to default'), 'width:auto;flex:0 0 auto;margin:0;font-size:13px;color:var(--ttmute)'), 'reset'));
      }
      return wrap;
    }

    function recipeRow(r) {
      const wrap = div('margin:0 0 12px;padding:6px 4px;border-bottom:1px solid var(--ttline2)'); wrap.dataset.ttrecipe = r.id;
      wrap.appendChild(div('color:var(--tttext);font-size:14px', r.title));
      if (r.set && r.set.length) wrap.appendChild(div(MONO + ';color:var(--ttdim)', r.set.map((s) => s[0] + (s[2] === 'append' ? ' += ' : ' ') + s[1]).join('\n')));
      if (r.note) wrap.appendChild(div(DIM, r.note));
      if (r.supported === false) { wrap.appendChild(div(DIM + ';color:var(--ttwarn)', 'Needs tmux ≥ ' + r.since)); return wrap; }
      const ctl = div('display:flex;flex-wrap:wrap;gap:6px;margin-top:4px'); wrap.appendChild(ctl);
      if (r.set && r.set.length) {
        const b = btn('✓ Apply', () => {
          const steps = r.set.slice();
          const next = () => {
            const s = steps.shift();
            if (!s) return;
            return change({ op: 'set', name: s[0], value: s[1], ...(s[2] === 'append' ? { append: true } : {}) }, r.title + ': ' + s[0]).then((ok) => (ok ? next() : null));
          };
          next();
        }, 'width:auto;flex:0 0 auto;margin:0');
        b.dataset.ttfk = 'tmuxrecipe:' + r.id;
        ctl.appendChild(b);
      }
      if (r.conf && r.conf.length) {
        wrap.appendChild(div(MONO + ';color:var(--ttdim);white-space:pre-wrap', r.conf.join('\n')));
        ctl.appendChild(btn('＋ Add these lines in config edit', () => {
          st.pendingLines = r.conf.slice();
          mode('conf');
        }, 'width:auto;flex:0 0 auto;margin:0'));
      }
      return wrap;
    }

    function confEdit() {
      body.appendChild(div(DIM + ';padding:4px 2px 8px', '~/.tmux.conf on this TermTether. Save checks the edit the way the options view does — TermTether\'s own options stay as they are, the autosave hook stays in status-right, the options block stays last, tmux must parse it — then writes it and reloads tmux. Lines it does not know are kept as written.'));
      const warn = div(DIM); say(warn, ''); body.appendChild(warn);
      const ta = document.createElement('textarea');
      ta.spellcheck = false; ta.setAttribute('autocapitalize', 'off'); ta.setAttribute('autocorrect', 'off');
      ta.style.cssText = 'width:100%;box-sizing:border-box;min-height:40vh;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:8px;padding:10px;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;resize:vertical';
      ta.value = 'loading…'; ta.readOnly = true;
      ta.addEventListener('input', () => { if (st.draft) { st.draft.text = ta.value; st.draft.dirty = true; } });
      body.appendChild(ta);
      const fill = () => {
        ta.readOnly = false;
        if (st.pendingLines) {
          st.draft.text = st.draft.text.replace(/\s*$/, '\n') + st.pendingLines.join('\n') + '\n';
          st.draft.dirty = true; st.pendingLines = null;
          say(warn, 'Added the recipe\'s lines at the end. Save to apply them.');
        }
        ta.value = st.draft.text;
        if (st.draft.hasNotify === false) say(warn, 'Notify hooks are missing — phone pings from tmux bells will not fire. Restore puts them back.', true);
      };
      const load = () => call('GET', null, '?conf=1').then((r) => {
        if (st.mode !== 'conf') return;
        if (!r.ok) { ta.value = ''; say(warn, (r.d && r.d.error) || 'Could not load ~/.tmux.conf.', true); return; }
        st.draft = { text: r.d.text || '', base: r.d.hash, dirty: false, hasNotify: r.d.hasNotify };
        fill();
      }, () => { ta.value = ''; say(warn, 'Could not reach this TermTether.', true); });
      if (st.draft && st.draft.dirty) fill(); else load();

      const save = btn('✓ Save and reload', () => {
        if (!st.draft || ta.readOnly) return;
        save.textContent = 'Saving…';
        call('POST', { op: 'conf', text: ta.value, base: st.draft.base }).then((r) => {
          save.textContent = '✓ Save and reload';
          if (r.ok) {
            st.draft = { text: r.d.text, base: r.d.hash, dirty: false, hasNotify: r.d.hasNotify };
            ta.value = r.d.text;
            say(warn, [r.d.warn, r.d.error].filter(Boolean).join(' '), !!r.d.error);
            toast(r.d.reloaded ? 'Saved and reloaded' : 'Saved — tmux was not reloaded');
            return;
          }
          const d = r.d || {};
          say(warn, (d.error || 'Save failed') + (d.line ? '\n→ ' + d.line : ''), true);
          if (d.code === 'stale') {
            const b = btn('↻ Load the current file (drops this edit)', () => { st.draft = null; b.remove(); say(warn, ''); load(); });
            warn.appendChild(b);
          }
          toast(d.code === 'parse' ? 'Not saved: tmux could not parse it' : 'Not saved', 5000);
        }, () => { save.textContent = '✓ Save and reload'; toast('Could not reach this TermTether'); });
      }, 'width:100%;margin:12px 0 0;text-align:center;color:var(--ttok)');
      save.dataset.ttfk = 'tmux:save';
      body.appendChild(save);
      body.appendChild(btn('↻ Reload tmux from file', () => confCall({ op: 'reload' }).then((o) => toast(o.ok ? 'tmux reloaded' : ((o.d && o.d.error) || 'Reload failed')), () => toast('Could not reach this TermTether'))));
      const rest = btn('↩ Restore TermTether defaults', null, 'color:var(--ttwarn)');
      twoTap(rest, '↩ Restore defaults — Confirm? Yes', 'Backs up ~/.tmux.conf.pre-termtether, writes stock, keeps notify hooks and your options block', () => {
        rest.textContent = 'Restoring…';
        confCall({ op: 'restore' }).then((o) => {
          rest.textContent = '↩ Restore TermTether defaults';
          if (!o.ok) { toast((o.d && o.d.error) || 'Restore failed'); return; }
          toast(o.d && o.d.reloaded === false ? 'Restored — reload failed, try Reload' : 'Restored TermTether defaults');
          st.draft = null; load();
        }, () => { rest.textContent = '↩ Restore TermTether defaults'; toast('Could not reach this TermTether'); });
      });
      body.appendChild(rest);
      if (st.draft && st.draft.dirty) say(warn, 'Your unsaved edit is still here.');
    }

    mode('options');
  }
}());
