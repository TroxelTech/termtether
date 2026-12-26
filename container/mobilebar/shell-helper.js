(function () {
  'use strict';
  const g = (typeof window !== 'undefined') ? window : globalThis;
  if (g.__ttShellHelper) return;

  const LINES_KEY = 'termtetherShellLines';
  const LINES_DEF = 40;
  const LINES_MAX = 200;
  const SHELLS = {
    bash: 1, zsh: 1, sh: 1, fish: 1, dash: 1, ksh: 1, ash: 1,
    pwsh: 1, powershell: 1, nu: 1, tcsh: 1, csh: 1,
  };
  const SECRET_NOTE = 'Lines that look like tokens or passwords are removed before they are sent.';
  const WARN = 'This command can change or delete things.';

  let owned = false;
  let inflight = null;
  let gen = 0;
  let armedCmd = '';
  let sending = false;

  function shellCmd(cmd) {
    let base = String(cmd || '').trim();
    if (!base) return false;
    const cut = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
    base = (cut >= 0 ? base.slice(cut + 1) : base).toLowerCase();
    if (base.length > 4 && base.slice(-4) === '.exe') base = base.slice(0, -4);
    return !!SHELLS[base];
  }

  function storeGet(key) {
    try { return g.localStorage ? g.localStorage.getItem(key) : null; } catch (e) { return null; }
  }
  function storeSet(key, val) {
    try { if (g.localStorage) g.localStorage.setItem(key, val); } catch (e) {}
  }
  function lines() {
    const raw = storeGet(LINES_KEY);
    let n = raw == null || raw === '' ? LINES_DEF : Number(raw);
    if (!Number.isFinite(n)) n = LINES_DEF;
    n = Math.round(n);
    if (n < 1) n = 1;
    if (n > LINES_MAX) n = LINES_MAX;
    return n;
  }
  function setLines(n) {
    let v = Math.round(Number(n));
    if (!Number.isFinite(v)) v = LINES_DEF;
    if (v < 1) v = 1;
    if (v > LINES_MAX) v = LINES_MAX;
    storeSet(LINES_KEY, String(v));
    return v;
  }

  function tabSession() {
    try { return (g.sessionStorage && g.sessionStorage.getItem('termtetherTabWs')) || ''; } catch (e) { return ''; }
  }
  function activeCmd(data) {
    const wins = data && Array.isArray(data.windows) ? data.windows : null;
    if (!wins) return '';
    const sess = tabSession() || (data.current || '');
    if (!sess) return '';
    for (let i = 0; i < wins.length; i++) {
      const w = wins[i];
      if (w && w.session === sess && w.active === true) return w.cmd || '';
    }
    return '';
  }
  function windows() {
    if (inflight) return inflight;
    const V = g.__ttVoiceCall;
    const load = V && V.w;
    if (typeof load !== 'function') return Promise.resolve(null);
    inflight = load().then((d) => {
      inflight = null;
      return (d && d.ok !== false) ? d : null;
    }, () => {
      inflight = null;
      return null;
    });
    return inflight;
  }

  function doc() { return g.document || null; }
  function compose() {
    const d = doc();
    if (!d || !d.getElementById) return null;
    return d.getElementById('termtethercompose');
  }
  function qs(root, sel) {
    if (!root || !root.querySelector) return null;
    return root.querySelector(sel);
  }
  function toast(port, m) {
    try { if (port && port.host && port.host.toast) port.host.toast(m); } catch (e) {}
  }
  const NOT_ONE = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/;
  function oneCommand(s) {
    if (typeof s !== 'string') return '';
    if (NOT_ONE.test(s)) return '';
    const t = s.trim();
    if (!t || t.length > 400) return '';
    return t;
  }
  function explainOf(s) {
    if (typeof s !== 'string') return '';
    return s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240);
  }
  function dangerOf(d) {
    const src = d && typeof d === 'object' ? d : {};
    const reasons = [];
    const list = Array.isArray(src.reasons) ? src.reasons : [];
    for (let i = 0; i < list.length && reasons.length < 8; i++) {
      if (typeof list[i] !== 'string') continue;
      const r = list[i].replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
      if (r) reasons.push(r);
    }
    return { flag: src.flag === true, reasons: reasons };
  }
  function failText(status, d) {
    if (status === 403) return 'Only the owner can use Shell helper.';
    const code = d && typeof d.error === 'string' ? d.error : '';
    if (code === 'empty-pane') return 'This pane has nothing to read yet.';
    if (code === 'bad-shape') return "The helper's answer was not one command.";
    if (code === 'no-request') return 'Say what you want done.';
    if (code === 'no-draft' || code === 'nothing-to-fix') return 'Nothing to fix.';
    if (code === 'no-local-fix') return 'With no agent, Fix works in bash and sh panes.';
    if (code === 'too-long') return 'That is too long.';
    if (code === 'bad-lines') return 'The line count is not valid.';
    return 'The helper could not answer. Try again.';
  }
  function post(body) {
    if (typeof g.fetch !== 'function') return Promise.resolve({ status: 0, data: null });
    return g.fetch('/__termtether/shell-talk', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ lines: lines() }, body)),
    }).then((r) => {
      const status = r && r.status ? r.status : 0;
      const read = r && r.json ? r.json() : Promise.resolve(null);
      return Promise.resolve(read).then((d) => ({ status: status, data: d && typeof d === 'object' ? d : null }), () => ({ status: status, data: null }));
    }, () => ({ status: 0, data: null }));
  }

  function btn(d, label, fn) {
    const b = d.createElement('button');
    b.type = 'button';
    b.className = 'c7cbtn';
    b.textContent = label;
    b.style.minHeight = '44px';
    let touch = false;
    const go = (fromClick, e) => {
      if (e && e.preventDefault) e.preventDefault();
      if (fromClick && touch) return;
      if (!fromClick) {
        touch = true;
        setTimeout(() => { touch = false; }, 350);
      }
      fn();
    };
    b.addEventListener('touchstart', (e) => { if (e && e.preventDefault) e.preventDefault(); });
    b.addEventListener('touchend', (e) => go(false, e));
    b.addEventListener('click', (e) => go(true, e));
    return b;
  }
  function el(d, tag, cls, text) {
    const n = d.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function hideVoice(box, hide) {
    const names = ['.c7ctalk', '.c7cword', '.c7csub', '.c7copts', '.c7cnote', '.c7cnonewrap', '.c7cstatus'];
    for (let i = 0; i < names.length; i++) {
      const n = qs(box, names[i]);
      if (n) n.style.display = hide ? 'none' : '';
    }
  }
  function panel(box) {
    const d = doc();
    let p = qs(box, '.c7cshell');
    if (!p && d) {
      p = el(d, 'div', 'c7cshell');
      box.appendChild(p);
    }
    return p;
  }
  function clear(n) {
    if (!n) return;
    while (n.children && n.children.length) n.removeChild(n.children[0]);
  }
  function setAgent(box, n) {
    const a = qs(box, '.c7cagent');
    if (a) a.textContent = 'Shell helper · reads the last ' + n + ' lines';
  }
  function note(d, parent) {
    parent.appendChild(el(d, 'p', 'c7cnote', SECRET_NOTE));
  }
  function warn(d, parent, danger) {
    if (!danger || !danger.flag) return;
    const extra = danger.reasons && danger.reasons.length ? ' ' + danger.reasons.join(', ') + '.' : '';
    parent.appendChild(el(d, 'p', 'c7cwarn', WARN + extra));
  }
  function status(d, parent, text) {
    const s = el(d, 'div', 'c7cstatus', text || '');
    s.setAttribute('role', 'status');
    parent.appendChild(s);
    return s;
  }

  function paintIdle(port) {
    const root = compose();
    const box = root && qs(root, '.c7ctalkbox');
    const d = doc();
    if (!box || !d) return;
    setOwned(true);
    const stale = qs(box, '.c7cnonewrap');
    if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
    sending = false;
    armedCmd = '';
    hideVoice(box, true);
    const n = lines();
    setAgent(box, n);
    const p = panel(box);
    clear(p);
    note(d, p);
    const step = el(d, 'div', 'c7cstep');
    const read = el(d, 'span', 'c7cread', String(n));
    const less = btn(d, '−', () => { setAgent(box, setLines(lines() - 1)); read.textContent = String(lines()); });
    less.setAttribute('aria-label', 'Fewer lines');
    const more = btn(d, '+', () => { setAgent(box, setLines(lines() + 1)); read.textContent = String(lines()); });
    more.setAttribute('aria-label', 'More lines');
    step.appendChild(less); step.appendChild(read); step.appendChild(more);
    p.appendChild(step);
    const field = d.createElement('input');
    field.type = 'text';
    field.className = 'c7cta';
    field.setAttribute('aria-label', 'Shell request');
    field.setAttribute('placeholder', 'What should this shell do?');
    p.appendChild(field);
    const row = el(d, 'div', 'c7cbar');
    row.appendChild(btn(d, 'Speak', () => speak(port, field)));
    row.appendChild(btn(d, 'Ask', () => ask(port, field.value)));
    row.appendChild(btn(d, 'What happened?', () => whatHappened(port)));
    p.appendChild(row);
    status(d, p, '');
  }

  function showStatus(text) {
    const root = compose();
    const p = root && qs(root, '.c7cshell');
    const s = p && qs(p, '.c7cstatus');
    if (s) s.textContent = text || '';
    else toast(null, text);
  }

  function paintCard(port, card) {
    const root = compose();
    const box = root && qs(root, '.c7ctalkbox');
    const d = doc();
    const p = box && panel(box);
    if (!p || !d) return;
    armedCmd = '';
    sending = false;
    clear(p);
    const pre = el(d, 'pre', 'c7ccmd', card.command);
    pre.style.fontFamily = 'ui-monospace, monospace';
    pre.style.whiteSpace = 'pre-wrap';
    p.appendChild(pre);
    if (card.explain) p.appendChild(el(d, 'p', 'c7cnote', card.explain));
    warn(d, p, card.danger);
    const row = el(d, 'div', 'c7cbar');
    row.appendChild(btn(d, 'Edit', () => edit(port, card.command)));
    row.appendChild(btn(d, 'Cancel', () => { gen++; paintIdle(port); }));
    let run = null;
    run = btn(d, 'Run →', () => onRun(port, card, run));
    run.className = 'c7cbtn c7csend';
    row.appendChild(run);
    p.appendChild(row);
    status(d, p, '');
  }

  function ask(port, text) {
    const request = String(text || '').trim();
    if (!request) { toast(port, 'Say what you want done.'); return; }
    const mine = ++gen;
    showStatus('Asking…');
    post({ mode: 'command', request: request }).then((res) => {
      if (mine !== gen) return;
      const d = res.data;
      if (!d || d.ok === false || res.status === 403) { showStatus(failText(res.status, d)); return; }
      const command = oneCommand(d.command);
      if (!command) { showStatus(failText(502, { error: 'bad-shape' })); return; }
      paintCard(port, { command: command, explain: explainOf(d.explain), danger: dangerOf(d.danger) });
    });
  }
  function speak(port, field) {
    const dictate = port && port.host && port.host.dictate;
    if (typeof dictate !== 'function') { toast(port, 'Voice not supported in this browser'); return; }
    dictate(
      (t) => { if (field) field.value = String(t || ''); },
      (t) => { const v = String(t || '').trim(); if (field) field.value = v; if (v) ask(port, v); },
      null,
      (m) => { if (m) toast(port, m); }
    );
  }
  function edit(port, command) {
    gen++;
    const root = compose();
    const ta = root && qs(root, 'textarea');
    if (ta) ta.value = command;
    try { if (port && port.host && port.host.saveDraft) port.host.saveDraft(command); } catch (e) {}
    try { if (port && port.setMode) port.setMode('type'); } catch (e) {}
  }
  function onRun(port, card, runBtn) {
    if (sending) return;
    if (card.danger && card.danger.flag && armedCmd !== card.command) {
      armedCmd = card.command;
      if (runBtn) runBtn.textContent = 'Tap again to run';
      return;
    }
    armedCmd = '';
    sending = true;
    const host = port && port.host;
    const done = (ok) => {
      sending = false;
      if (ok) paintIdle(port);
      else toast(port, 'Not connected — the command is still here');
    };
    try {
      if (!host || typeof host.send !== 'function') { sending = false; toast(port, 'Could not send'); return; }
      host.send(card.command, done);
    } catch (e) { sending = false; toast(port, 'Could not send'); }
  }
  function whatHappened(port) {
    const mine = ++gen;
    showStatus('Reading…');
    post({ mode: 'what-happened' }).then((res) => {
      if (mine !== gen) return;
      const d = res.data;
      if (!d || d.ok === false || res.status === 403) { showStatus(failText(res.status, d)); return; }
      const text = typeof d.text === 'string' ? d.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, 600) : '';
      if (!text) { showStatus(failText(res.status, { error: 'model' })); return; }
      const root = compose();
      const box = root && qs(root, '.c7ctalkbox');
      const d0 = doc();
      const p = box && panel(box);
      if (!p || !d0) { toast(port, text); return; }
      clear(p);
      p.appendChild(el(d0, 'p', 'c7cnote', text));
      const row = el(d0, 'div', 'c7cbar');
      row.appendChild(btn(d0, 'Back', () => paintIdle(port)));
      p.appendChild(row);
      try {
        const speakFn = g.__ttSpeak;
        if (speakFn && speakFn.speak) speakFn.speak(text);
      } catch (e) {}
    });
  }

  function syntaxBox(root) {
    const type = root && qs(root, '.c7ctype');
    const d = doc();
    if (!type || !d) return null;
    let box = qs(type, '.c7csyn');
    if (!box) { box = el(d, 'div', 'c7csyn'); type.appendChild(box); }
    return box;
  }
  function fixSyntax(port) {
    const root = compose();
    const ta = root && qs(root, 'textarea');
    const draft = ta ? String(ta.value || '').trim() : '';
    if (!draft) { toast(port, 'Nothing to fix.'); return; }
    const mine = ++gen;
    post({ mode: 'fix-syntax', draft: draft }).then((res) => {
      if (mine !== gen) return;
      const d = res.data;
      if (!d || d.ok === false || res.status === 403) { toast(port, failText(res.status, d)); return; }
      const command = oneCommand(d.command);
      if (!command) { toast(port, failText(502, { error: 'bad-shape' })); return; }
      const danger = dangerOf(d.danger);
      const box = syntaxBox(compose());
      const d0 = doc();
      if (!box || !d0) return;
      clear(box);
      const pre = el(d0, 'pre', 'c7ccmd', command);
      pre.style.fontFamily = 'ui-monospace, monospace';
      box.appendChild(pre);
      warn(d0, box, danger);
      const row = el(d0, 'div', 'c7cbar');
      row.appendChild(btn(d0, 'Use this', () => {
        if (ta) ta.value = command;
        try { if (port && port.host && port.host.saveDraft) port.host.saveDraft(command); } catch (e) {}
        if (box.parentNode) box.parentNode.removeChild(box);
      }));
      row.appendChild(btn(d0, 'Keep mine', () => { if (box.parentNode) box.parentNode.removeChild(box); }));
      box.appendChild(row);
    });
  }

  function setOwned(v) {
    owned = !!v;
    g.__ttSH = owned ? 1 : 0;
  }
  function release(box) {
    setOwned(false);
    if (!box) return;
    hideVoice(box, false);
    const p = qs(box, '.c7cshell');
    if (p && p.parentNode) p.parentNode.removeChild(p);
  }
  function take(port) {
    return windows().then((data) => {
      const on = !!(data && shellCmd(activeCmd(data)));
      const root = compose();
      const box = root && qs(root, '.c7ctalkbox');
      if (!on) { release(box); return false; }
      paintIdle(port);
      return true;
    });
  }
  function owns() { return owned; }

  function findFix(root) {
    if (!root || !root.querySelectorAll) return null;
    const all = root.querySelectorAll('button');
    for (let i = 0; i < all.length; i++) {
      const b = all[i];
      if (b && b.getAttribute && b.getAttribute('data-ttowner') === 'aiFix') return b;
    }
    return null;
  }
  function untrap(btn) {
    if (!btn || !btn._shFix) return;
    btn.removeEventListener('touchend', btn._shFix, true);
    btn.removeEventListener('click', btn._shFix, true);
    btn._shFix = null;
    if (btn.textContent === 'Fix syntax') btn.textContent = 'Fix spelling';
  }
  function arm(port) {
    return windows().then((data) => {
      const on = !!(data && shellCmd(activeCmd(data)));
      const btn = findFix(compose());
      if (!btn) return on;
      if (!on) { untrap(btn); return false; }
      if (btn.textContent === 'Fix spelling') btn.textContent = 'Fix syntax';
      if (btn._shFix) return true;
      let touch = false;
      const trap = (e) => {
        const fromClick = !!(e && e.type === 'click');
        if (e) {
          if (e.preventDefault) e.preventDefault();
          if (e.stopPropagation) e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        }
        if (fromClick && touch) return;
        if (!fromClick) {
          touch = true;
          setTimeout(() => { touch = false; }, 350);
        }
        fixSyntax(port);
      };
      btn._shFix = trap;
      btn.addEventListener('touchend', trap, true);
      btn.addEventListener('click', trap, true);
      return true;
    });
  }

  const NO_AGENT = 'Talk works with Claude or Codex in this pane';
  function paintNoAgent() {
    const root = compose();
    const box = root && qs(root, '.c7ctalkbox');
    const d = doc();
    if (!box || !d || qs(box, '.c7cnonewrap')) return;
    const wrap = el(d, 'div', 'c7cnonewrap');
    wrap.appendChild(el(d, 'p', 'c7cnone', NO_AGENT));
    wrap.appendChild(btn(d, 'Type', () => {
      const sheet = g.__ttInputSheet;
      try { if (sheet && sheet.setMode) sheet.setMode('type'); } catch (e) {}
    }));
    box.appendChild(wrap);
  }
  function browserDictate(onUpdate, onFinal, btn, onStatus) {
    const R = g.SpeechRecognition || g.webkitSpeechRecognition;
    if (typeof R !== 'function') { if (onStatus) onStatus('Voice not supported in this browser'); return; }
    let rec;
    try { rec = new R(); } catch (e) { if (onStatus) onStatus('Voice not supported in this browser'); return; }
    rec.lang = (g.navigator && g.navigator.language) || 'en-US';
    rec.interimResults = true;
    rec.onresult = (ev) => {
      let text = '';
      const res = ev && ev.results;
      if (!res) return;
      for (let i = 0; i < res.length; i++) text += (res[i] && res[i][0] && res[i][0].transcript) || '';
      if (onUpdate) onUpdate(text);
      const last = res[res.length - 1];
      if (last && last.isFinal && onFinal) onFinal(text);
    };
    rec.onerror = () => { if (onStatus) onStatus('Voice not supported in this browser'); };
    try { rec.start(); } catch (e) { if (onStatus) onStatus('Voice not supported in this browser'); }
  }
  function livePort() {
    const sheet = g.__ttInputSheet;
    const V = g.__ttVoiceCall;
    return {
      setMode: (m) => { try { if (sheet && sheet.setMode) sheet.setMode(m); } catch (e) {} },
      host: {
        send: (cmd, done) => {
          try {
            if (V && typeof V.s === 'function') V.s(cmd, done);
            else if (done) done(false);
          } catch (e) { if (done) done(false); }
        },
        toast: (m) => showStatus(m),
        saveDraft: (text) => {
          const ta = qs(compose(), 'textarea');
          if (!ta) return;
          ta.value = text;
          try { if (ta.dispatchEvent && g.Event) ta.dispatchEvent(new g.Event('input')); } catch (e) {}
        },
        dictate: browserDictate,
      },
    };
  }
  function go(args) {
    const opts = args && args[0];
    if (opts && typeof opts.toast === 'function' && !opts.toast._sh) {
      const prev = opts.toast;
      const wrapped = (m, ms) => {
        prev(m, ms);
        if (/no-agent|start claude or codex/i.test(String(m || ''))) paintNoAgent();
      };
      wrapped._sh = 1;
      opts.toast = wrapped;
    }
    const sheet = g.__ttInputSheet;
    return windows().then((data) => {
      const on = !!(data && shellCmd(activeCmd(data)));
      const root = compose();
      const box = root && qs(root, '.c7ctalkbox');
      const talking = !sheet || !sheet.mode || sheet.mode() === 'talk';
      if (on) {
        arm(livePort());
        if (talking) paintIdle(livePort());
        return;
      }
      release(box);
      if (!talking) return;
      const V = g.__ttVoiceCall;
      if (V && typeof V._o === 'function') V._o.apply(V, args);
    });
  }

  const api = { shellCmd: shellCmd, lines: lines, setLines: setLines, take: take, arm: arm, owns: owns, go: go };
  if (!g.__ttInputSheet) g.__ttInputSheet = {};
  g.__ttInputSheet.shell = api;
  g.__ttShellHelper = api;
  if (g.__ttVoiceCall) {
    g.__ttVoiceCall.go = go;
    g.__ttVoiceCall.arm = () => arm(livePort());
  }
})();
