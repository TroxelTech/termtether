(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.snippets) return;
  let _tb, closeSheet, deskOn, hookSheetKeyboard, onTap, quiet, toast;
  P.snippets = (api) => {
    _tb = api;
    ({
      closeSheet, deskOn, hookSheetKeyboard, onTap, quiet, toast,
    } = api);
    return { aiFix, aiModelShort, clearFix, editSnippet, showAIModel, showSnippets };
  };

  function editSnippet(title, seedLabel, seedText, onSave) {
    closeSheet();
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center'; ov.dataset.snip = '1';
    const box = document.createElement('div'); box.className = 'c7box';
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = title; box.appendChild(hd);
    const mkField = (labelText, value, ml) => {
      const l = document.createElement('div'); l.style.cssText = 'color:var(--ttmute);font-size:12px;margin:6px 2px 3px'; l.textContent = labelText; box.appendChild(l);
      const el = document.createElement(ml ? 'textarea' : 'input');
      if (!ml) el.type = 'text';
      el.value = value || ''; el.spellcheck = false;
      el.setAttribute('autocapitalize', 'off'); el.setAttribute('autocorrect', 'off');
      el.style.cssText = 'width:100%;box-sizing:border-box;font-size:15px;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:8px;padding:10px' + (ml ? ';min-height:88px;resize:vertical;font-family:monospace' : '');
      box.appendChild(el); return el;
    };
    const li = mkField('Label', seedLabel, false);
    const ti = mkField('Command / text to send', seedText, true);
    const save = document.createElement('button'); save.className = 'c7it'; save.style.cssText = 'width:100%;margin:12px 0 0;font-size:16px;text-align:center;color:var(--ttok)';
    save.textContent = '✓ Save';
    onTap(save, () => { const text = ti.value; if (!text.trim()) { toast('Command is empty'); return; } onSave(li.value.trim() || text, text); });
    box.appendChild(save);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Cancel'; onTap(cl, () => { showSnippets(); });
    box.appendChild(cl); ov.appendChild(box);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) showSnippets(); });
    document.body.appendChild(ov);
    setTimeout(() => { try { li.focus(); } catch (e) { quiet(e); } }, 50);
  }

  function showSnippets() {
    if (deskOn()) { closeSheet(); _tb._shell.show('snippets', { refresh: true }); return; }
    if (_tb._phone) { _tb._phone.sheet('tools', { seg: 'snippets', refresh: true }); return; }
    toast('Snippets unavailable');
  }

  let lastFind = '';
  function _findInScrollback() {
    const q = prompt('Find in scrollback:', lastFind); if (q == null || q === '') return;
    lastFind = q;
    fetch('/__termtether/find?q=' + encodeURIComponent(q), { method: 'POST', cache: 'no-store' })
      .then((r) => r.json()).then((d) => toast(d && d.ok ? 'Found — scroll to view; tap to exit' : 'Search failed')).catch(() => toast('Search failed'));
  }

  let _aiModel = 'claude:haiku';
  try { let m = localStorage.getItem('termtetherAIModel') || ''; if (/^(haiku|sonnet|opus)$/.test(m)) m = 'claude:' + m; if (/^grok:/.test(m)) m = ''; if (m) _aiModel = m; } catch (e) {}
  let _aiBackends = null;
  function setAIModel(k) { if (k) { _aiModel = k; try { localStorage.setItem('termtetherAIModel', k); } catch (e) { quiet(e); } } }
  function aiModelShort(id) {
    id = id || _aiModel;
    if (_aiBackends) { for (const b of _aiBackends) { const m = (b.models || []).find((x) => x.id === id); if (m) return b.id === 'claude' ? m.label.split(' ')[0] : b.label; } }
    const p = (id || 'claude:haiku').split(':'), sub = p[1] || '';
    if (p[0] === 'claude') return ({ haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' })[sub] || 'Claude';
    if (p[0] === 'codex') return 'Codex'; if (p[0] === 'ollama') return sub || 'Local';
    return p[0] || 'Haiku';
  }
  function clearFix(btn, ta) {
    if (btn._reset) { try { ta.removeEventListener('input', btn._reset); } catch (e) { quiet(e); } btn._reset = null; }
    btn._undo = null; btn.classList.remove('c7busy'); btn.textContent = 'Fix spelling';
  }
  function aiFix(ta, btn) {
    if (btn._undo != null) { ta.value = btn._undo; _tb.saveDraft(ta.value); clearFix(btn, ta); try { ta.focus(); } catch (e) { quiet(e); } return; }
    const text = ta.value; if (!text.trim()) { toast('Nothing to fix'); return; }
    btn.textContent = '✨ …'; btn.classList.add('c7busy');
    fetch('/__termtether/rewrite?model=' + encodeURIComponent(_aiModel), { method: 'POST', cache: 'no-store', body: text })
      .then((r) => r.json()).then((d) => {
        btn.classList.remove('c7busy');
        if (d && d.text && d.text !== text.replace(/\s+$/, '')) {
          ta.value = d.text; _tb.saveDraft(ta.value);
          btn.textContent = '↶ Undo'; btn._undo = text;
          btn._reset = () => clearFix(btn, ta);
          ta.addEventListener('input', btn._reset);
          toast('Rewritten (' + aiModelShort(d.model) + ')');
        } else if (d && d.text) {
          clearFix(btn, ta); btn.textContent = '❓';
          setTimeout(() => { if (btn.textContent === '❓') btn.textContent = 'Fix spelling'; }, 6000);
          toast('Not sure what you meant — left it as-is');
        } else { clearFix(btn, ta); toast(d && d.error ? 'Fix failed: ' + String(d.error).slice(0, 160) : 'Fix failed', d && d.error ? 5000 : 0); }
        try { ta.focus(); } catch (e) { quiet(e); }
      }).catch(() => { clearFix(btn, ta); toast('Fix failed'); });
  }

  function settingsFrame() {
    return (typeof window !== 'undefined' && window.__ttSettingsFrame) || null;
  }
  function settingsBox(spec) {
    const F = settingsFrame();
    if (F && typeof F.open === 'function') return F.open(spec);
    return window.__ttSettingsBox(spec);
  }
  function frameBack() {
    const F = settingsFrame();
    if (F && F.back) F.back();
  }
  function showAIModel() {
    const box = settingsBox({ title: 'Fix-up model', category: 'Typing & voice' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Fix-up model — used by Fix spelling in the Type box'; box.appendChild(hd);
    const listWrap = document.createElement('div'); box.appendChild(listWrap);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
    const note = (t) => { const d = document.createElement('div'); d.style.cssText = 'opacity:.6;font-size:12px;padding:8px 4px'; d.textContent = t; return d; };
    const render = (backends) => {
      _aiBackends = backends || []; listWrap.textContent = '';
      if (!_aiBackends.length) { listWrap.appendChild(note('No AI models detected on this TermTether.')); return; }
      _aiBackends.forEach((b) => {
        const g = document.createElement('div'); g.style.cssText = 'opacity:.55;font-size:11px;letter-spacing:.6px;text-transform:uppercase;margin:10px 4px 3px'; g.textContent = b.label; listWrap.appendChild(g);
        (b.models || []).forEach((m) => {
          const btn = document.createElement('button'); btn.className = 'c7it c7win' + (m.id === _aiModel ? ' c7on' : '');
          btn.textContent = m.label + (m.id === _aiModel ? '  • current' : '');
          onTap(btn, () => { setAIModel(m.id); frameBack(); toast('Fix model: ' + aiModelShort()); });
          listWrap.appendChild(btn);
        });
      });
    };
    listWrap.appendChild(note('Detecting models…'));
    fetch('/__termtether/rewrite/models', { cache: 'no-store' }).then((r) => r.json())
      .then((d) => render(d && d.backends)).catch(() => { listWrap.textContent = ''; listWrap.appendChild(note('Could not reach this TermTether to list models.')); });
  }
})();
