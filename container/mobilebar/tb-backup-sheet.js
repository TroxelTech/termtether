(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.backupSheet) return;
  let onTap, quiet, toast;
  P.backupSheet = (_tb) => {
    ({ onTap, quiet, toast } = _tb);
    return { showBackup };
  };

  const URL_ = '/__termtether/backup';
  const MAX_BYTES = 1024 * 1024;
  const SECTIONS = [['settings', 'Settings'], ['snippets', 'Snippets'], ['forwards', 'HTTP forwards']];
  const TAG = { new: 'new', conflict: 'differs', skip: 'skipped' };
  const CSS = [
    '#termtethersheet .ttbak-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:4px 0 6px}',
    '#termtethersheet button.c7it.ttbak-all{display:inline-block;width:auto;margin:0;padding:8px 10px}',
    '#termtethersheet button.c7it.ttbak-take{display:inline-block;width:auto;margin:0 8px 0 0;padding:6px 10px}',
    '#termtethersheet .ttbak-count{color:var(--ttmute);font-size:12px}',
    '#termtethersheet .ttbak-pair{display:flex;gap:8px;align-items:flex-start}',
    '#termtethersheet .ttbak-pair>div{flex:1;min-width:0}',
    '@media (max-width:700px){#termtethersheet .ttbak-pair{flex-direction:column}}',
    '#termtethersheet .ttbak-choice{display:flex;gap:6px;margin-top:6px}',
    '#termtethersheet .ttbak-choice button.c7it{width:auto;flex:1;text-align:center;margin:0}',
    '#termtethersheet .ttbak-skip{opacity:.55}',
    '#termtethersheet .c7box:has(.ttbak-scroll){display:flex;flex-direction:column;overflow:hidden;min-height:0}',
    '#termtethersheet .ttbak-scroll{flex:1 1 auto;min-height:0;overflow:auto}',
    '#termtethersheet .ttbak-foot{flex:0 0 auto;background:var(--ttside);padding-top:8px;border-top:1px solid var(--ttline2)}',
    '#termtethersheet button.ttbak-on{border-color:var(--ttcurline);background:var(--ttcur);color:var(--ttcurtext);}',
    '#termtethersheet button.c7it:disabled{opacity:.45}',
  ].join('');

  function attr(e, name, value) {
    e[name] = value;
    if (typeof e.setAttribute === 'function') e.setAttribute(name, value);
  }
  function ensureCss() {
    const parent = document.head || document.body;
    if (!parent) return;
    const kids = parent.children || [];
    for (let i = 0; i < kids.length; i++) if (kids[i] && kids[i].id === 'ttbak-css') return;
    const s = el('style'); s.id = 'ttbak-css'; s.textContent = CSS + CSS.replaceAll('#termtethersheet .c7box:has(.ttbak-scroll)', '.ttsetpb:has(.ttbak-scroll)').replaceAll('#termtethersheet ', '.ttsetpb '); parent.appendChild(s);
  }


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
  function frameBackToList() {
    const F = settingsFrame();
    if (F && F.backToList) F.backToList();
  }
  function el(tag, css, text) {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }
  function sheet(title, onBack) {
    const box = settingsBox({ title: title, category: 'TermTether', wide: true, onBack: onBack });
    const hd = el('div', '', title); hd.className = 'c7hd'; box.appendChild(hd);
    return box;
  }
  function btn(box, text, fn, cls) {
    const b = el('button', '', text); b.className = cls || 'c7it'; onTap(b, fn); box.appendChild(b); return b;
  }
  const note = (text) => el('div', 'color:var(--ttmute);font-size:13px;line-height:1.4;margin:4px 2px 10px', text);
  const pre = (text) => el('pre', 'margin:4px 0 0;padding:6px 8px;white-space:pre-wrap;word-break:break-word;max-height:9em;overflow:auto;'
    + 'font:12px/1.4 ui-monospace,monospace;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:6px', text);
  const post = (body) => fetch(URL_, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json().catch(() => ({ ok: false })));

  function showBackup() {
    const box = sheet('Export and import');
    box.appendChild(note('Save this TermTether\'s settings, snippets and HTTP forwards to a file, to restore them here or copy them to '
      + 'another TermTether. The file holds no tokens, keys, share links or trusted certificates. Snippets are saved exactly as '
      + 'written: if one holds a password, so does the file.'));
    btn(box, '⬇ Export to a file', doExport);
    const input = el('input'); input.type = 'file'; input.accept = '.json,application/json'; input.style.display = 'none';
    input.addEventListener('change', () => { const f = input.files && input.files[0]; input.value = ''; if (f) readFile(f); });
    box.appendChild(input);
    btn(box, '⬆ Import from a file…', () => input.click());
    btn(box, 'Back', () => frameBack(), 'c7close');
  }

  function doExport() {
    fetch(URL_, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.text(); }).then((t) => {
      const a = el('a');
      a.href = URL.createObjectURL(new Blob([t], { type: 'application/json' }));
      a.download = 'termtether-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click();
      setTimeout(() => { try { URL.revokeObjectURL(a.href); a.remove(); } catch (e) { quiet(e); } }, 1000);
      toast('Exported');
    }).catch(() => toast('Could not export'));
  }

  function readFile(f) {
    if (f.size > MAX_BYTES) { toast('That file is too large for an export (over 1 MB)'); return; }
    f.text().then((t) => {
      let bundle;
      try { bundle = JSON.parse(t); } catch (e) { toast('Not a TermTether export file'); return; }
      post({ op: 'preview', bundle }).then((d) => {
        if (d && d.ok && d.plan) preview(bundle, d);
        else toast((d && d.error) || 'Could not read the file', 5000);
      }).catch(() => toast('Could not reach this TermTether'));
    }).catch(() => toast('Could not read the file'));
  }

  const canTake = (it) => !!(it && it.id && (it.status === 'new' || it.status === 'conflict'));
  function fwdLine(it, cur) {
    const scheme = cur ? (cur.scheme || 'http') : (it.scheme || 'http');
    const path = cur ? (cur.path || '/') : (it.path || '/');
    const name = cur ? (cur.name || '') : (it.name || '');
    return scheme + '://' + (it.target || '') + path + (name ? ' — ' + name : '');
  }
  function valueCol(title, text, warn) {
    const c = el('div');
    c.appendChild(el('div', 'font-size:11.5px;color:' + (warn ? 'var(--ttwarn)' : 'var(--ttmute)') + ';margin-top:4px', title));
    c.appendChild(el('div', 'font-size:13px;color:var(--tttext);word-break:break-word', text));
    return c;
  }
  function sideBySide(it, kind) {
    const row = el('div'); row.className = 'ttbak-pair';
    if (kind === 'snippets') {
      const left = el('div');
      left.appendChild(el('div', 'font-size:11.5px;color:var(--ttmute);margin-top:4px', 'This TermTether has:'));
      left.appendChild(pre(String(it.current == null ? '' : it.current)));
      const right = el('div');
      right.appendChild(el('div', 'font-size:11.5px;color:var(--ttwarn);margin-top:3px', 'From the file — runs in your terminal when tapped:'));
      right.appendChild(pre(String(it.text == null ? '' : it.text)));
      row.appendChild(left); row.appendChild(right);
      return row;
    }
    const boxText = kind === 'forwards' ? fwdLine(it, it.current || {}) : String(it.current == null ? '' : it.current);
    const fileText = kind === 'forwards' ? fwdLine(it) : String(it.show == null ? '' : it.show);
    row.appendChild(valueCol('This TermTether', boxText, false));
    row.appendChild(valueCol('From file', fileText, false));
    return row;
  }
  function markOn(b, on) {
    b.classList.toggle('ttbak-on', on);
    attr(b, 'aria-pressed', on ? 'true' : 'false');
  }

  function itemRow(it, kind, take, setTake, paints) {
    const w = el('div', 'margin:0 0 10px;padding:0 2px');
    if (it.status === 'skip') w.className = 'ttbak-skip';
    const tag = el('span', 'font-size:11px;padding:1px 6px;margin-right:6px;border-radius:8px;border:1px solid '
      + (it.status === 'skip' ? 'var(--ttline2);color:var(--ttmute)' : it.status === 'conflict' ? 'var(--ttwarn);color:var(--ttwarn)' : 'var(--ttok);color:var(--ttok)'),
    TAG[it.status] || it.status);
    const head = el('div', 'font-size:13px;color:var(--tttext)');
    let toggle = null;
    if (it.status === 'new') {
      toggle = el('button', '', ''); toggle.className = 'c7it ttbak-take'; toggle.dataset.role = 'take'; toggle.dataset.id = it.id;
      attr(toggle, 'role', 'switch');
      const paint = () => {
        const on = !!take.get(it.id);
        toggle.textContent = (on ? '☑ ' : '☐ ') + 'Take';
        toggle.classList.toggle('ttbak-on', on);
        attr(toggle, 'aria-checked', on ? 'true' : 'false');
      };
      onTap(toggle, () => setTake(it.id, !take.get(it.id)));
      paints.push(paint);
      head.appendChild(toggle);
    }
    head.appendChild(tag);
    let what = it.label || '';
    if (kind === 'forwards') what = fwdLine(it);
    else if (kind !== 'snippets' && it.status !== 'conflict' && it.show) what = (it.label || '') + ': ' + it.show;
    head.appendChild(document.createTextNode(what));
    w.appendChild(head);
    if (it.status === 'skip') { w.appendChild(el('div', 'font-size:12px;color:var(--ttmute)', it.why || '')); return w; }
    if (it.status === 'conflict') {
      w.appendChild(sideBySide(it, kind));
      const choice = el('div'); choice.className = 'ttbak-choice';
      const boxB = el('button', '', 'This TermTether'); boxB.className = 'c7it'; boxB.dataset.choice = 'box'; boxB.dataset.id = it.id;
      const fileB = el('button', '', 'From file'); fileB.className = 'c7it'; fileB.dataset.choice = 'file'; fileB.dataset.id = it.id;
      const paint = () => { const on = !!take.get(it.id); markOn(boxB, !on); markOn(fileB, on); };
      onTap(boxB, () => setTake(it.id, false));
      onTap(fileB, () => setTake(it.id, true));
      choice.appendChild(boxB); choice.appendChild(fileB); w.appendChild(choice);
      paints.push(paint);
    } else if (kind === 'snippets') {
      w.appendChild(el('div', 'font-size:11.5px;color:var(--ttwarn);margin-top:3px', 'From the file — runs in your terminal when tapped:'));
      w.appendChild(pre(it.text));
    }
    if (it.warn) w.appendChild(el('div', 'font-size:12px;color:var(--ttwarn)', '⚠ ' + it.warn));
    return w;
  }

  function preview(bundle, d) {
    const box = sheet('Import from a file', () => showBackup());
    ensureCss();
    const warn = el('div', 'margin:2px 0 12px;padding:8px 10px;border:1px solid var(--ttwarn);border-radius:8px;font-size:13px;line-height:1.4;color:var(--tttext)');
    warn.textContent = 'Everything below comes from the file' + (d.exported ? ' (exported ' + String(d.exported).slice(0, 16).replace('T', ' ') + ' UTC)' : '')
      + '. Read each new or changed snippet before you import, especially if someone else made the file: a snippet types its text '
      + 'into your terminal. Forwards are only added to your list; none is opened or shared. Pick the items to take. '
      + 'Anything you leave out stays as it is on this TermTether.';
    const scroll = el('div'); scroll.className = 'ttbak-scroll';
    box.appendChild(scroll);
    scroll.appendChild(warn);
    const plan = (d && d.plan) || {};
    const take = new Map();
    const paints = [];
    const findItem = (id) => {
      for (const [key] of SECTIONS) {
        const it = (plan[key] || []).find((x) => x && x.id === id);
        if (it) return it;
      }
      return null;
    };
    const chosen = () => {
      const items = [];
      for (const [key] of SECTIONS) for (const it of plan[key] || []) if (it && take.get(it.id)) items.push({ id: it.id, take: 'file' });
      return items;
    };
    const setTake = (id, on) => { take.set(id, !!on); paints.forEach((p) => p()); paintFoot(); };
    let any = false;
    for (const [key, name] of SECTIONS) {
      const items = plan[key] || [];
      if (!items.length) continue;
      any = true;
      const live = items.filter(canTake);
      for (const it of live) take.set(it.id, it.status === 'new');
      const head = el('div'); head.className = 'ttbak-head';
      const all = el('button', '', name); all.className = 'c7it ttbak-all'; all.dataset.section = key; all.dataset.role = 'all';
      attr(all, 'role', 'checkbox');
      const paintAll = () => {
        const on = live.filter((it) => take.get(it.id)).length;
        const state = !live.length || on === 0 ? 'false' : on === live.length ? 'true' : 'mixed';
        all.textContent = (state === 'true' ? '☑ ' : state === 'false' ? '☐ ' : '▣ ') + name;
        all.disabled = live.length === 0;
        attr(all, 'aria-checked', state);
        all.classList.toggle('ttbak-on', state === 'true');
      };
      onTap(all, () => {
        if (!live.length) return;
        const next = live.some((it) => !take.get(it.id));
        for (const it of live) take.set(it.id, next);
        paints.forEach((p) => p());
        paintFoot();
      });
      head.appendChild(all);
      const n = (s) => items.filter((it) => it.status === s).length;
      const bits = [];
      if (n('new')) bits.push(n('new') + ' new');
      if (n('conflict')) bits.push(n('conflict') + ' differ');
      if (n('same')) bits.push(n('same') + ' same');
      if (n('skip')) bits.push(n('skip') + ' skipped');
      const count = el('span', '', bits.join(' · ')); count.className = 'ttbak-count'; head.appendChild(count);
      scroll.appendChild(head);
      const list = el('div', 'margin:0 0 12px');
      items.forEach((it) => { if (it.status !== 'same') list.appendChild(itemRow(it, key, take, setTake, paints)); });
      if (n('same')) list.appendChild(el('div', 'font-size:12px;color:var(--ttmute);margin:0 2px 8px', n('same') + ' unchanged'));
      scroll.appendChild(list);
      paints.push(paintAll);
    }
    if (!any) scroll.appendChild(note('The file has nothing to import.'));
    paints.forEach((p) => p());
    const foot = el('div'); foot.className = 'ttbak-foot'; box.appendChild(foot);
    let busy = false;
    let go;
    function paintFoot() {
      if (!go) return;
      const n = chosen().length;
      go.textContent = 'Import ' + n + ' change' + (n === 1 ? '' : 's');
      go.disabled = n === 0;
      attr(go, 'aria-disabled', n === 0 ? 'true' : 'false');
    }
    function stale(error) {
      return /unknown or stale|preview the file again/.test(String(error || ''));
    }
    go = el('button', '', 'Import'); go.className = 'c7it';
    onTap(go, () => {
      if (busy) return;
      const items = chosen();
      if (!items.length) { toast('Nothing selected to import'); return; }
      busy = true; go.textContent = 'Importing…'; go.disabled = true;
      post({ op: 'apply', bundle, items }).then((r) => {
        busy = false;
        if (r && r.ok && r.done) {
          finished(r.done, items.some((row) => { const it = findItem(row.id); return it && (it.kind === 'setting' || it.kind === 'pref'); }));
          return;
        }
        paintFoot();
        toast((r && r.error) || 'Could not import', 5000);
        if (r && stale(r.error)) {
          post({ op: 'preview', bundle }).then((next) => {
            if (next && next.ok && next.plan) preview(bundle, next);
          }).catch(() => toast('Could not reach this TermTether'));
        }
      }).catch(() => { busy = false; paintFoot(); toast('Could not reach this TermTether'); });
    });
    foot.appendChild(go);
    const cancel = el('button', '', 'Cancel'); cancel.className = 'c7close'; onTap(cancel, () => showBackup()); foot.appendChild(cancel);
    paintFoot();
  }

  function finished(done, settings) {
    const box = sheet('Import finished');
    const line = [done.added + ' added', done.replaced + ' replaced', done.kept + ' kept as they were', done.same + ' already here', done.skipped + ' skipped']
      .filter((s) => s[0] !== '0').join(' · ');
    box.appendChild(note(line || 'Nothing changed.'));
    (done.failed || []).forEach((f) => box.appendChild(el('div', 'font-size:12.5px;color:var(--ttred);margin:0 2px 6px', '✕ ' + (f.what || f.kind) + ': ' + f.why)));
    if (settings && (done.added || done.replaced)) {
      box.appendChild(note('Reload to see a changed theme, shortcuts or bar layout on this device.'));
      btn(box, '⟳ Reload', () => { try { location.reload(); } catch (e) { quiet(e); } });
    }
    btn(box, 'Done', () => frameBackToList(), 'c7close');
  }
})();
