(function () {
  'use strict';
  const g = (typeof window !== 'undefined') ? window : globalThis;
  const KEY = 'termtetherVoiceMenu';
  const PAUSE = { def: 1300, min: 600, max: 4000, step: 100 };
  const NO_AGENT = '';
  const CODEX_NOTE = "Codex runs its own two-way voice, so read-back and pause-to-send don't apply here.";
  const DICT_LINE = '● Dictating into your draft · tap ■ to stop';
  const COMPOSER_LINES = 4;
  const UNDO_MS = 5000;
  let trays = 0;
  function composerBox(scrollH, linePx, lines) {
    const line = linePx > 0 ? linePx : 22;
    const n = lines > 0 ? lines : COMPOSER_LINES;
    const max = Math.round(line * n);
    const raw = scrollH > 0 ? Math.round(scrollH) : Math.round(line);
    const height = Math.min(Math.max(raw, Math.round(line)), max);
    return { height: height, scroll: raw > max };
  }

  function clampPause(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return PAUSE.def;
    return Math.min(PAUSE.max, Math.max(PAUSE.min, Math.round(n / PAUSE.step) * PAUSE.step));
  }
  function capsFor(kind) { return kind && kind !== 'none' ? 'sentences' : 'off'; }
  function parseSettings(text) {
    let j = null;
    try { j = JSON.parse(String(text || '')); } catch (e) { j = null; }
    if (!j || typeof j !== 'object') j = {};
    return { hold: j.hold === true, say: j.say === true, auto: j.auto === true, pauseMs: clampPause(j.pauseMs == null ? PAUSE.def : j.pauseMs) };
  }
  const fmtPause = (ms) => (clampPause(ms) / 1000).toFixed(1) + ' s';

  function talkFace(v) {
    v = v || {};
    const opts = v.opts || {};
    const hold = opts.hold === true;
    const auto = opts.auto === true;
    const agentLine = v.st === 'live' ? (v.agent === 'codex' ? 'Live call with Codex' : 'Talking to Claude in this pane') : '';
    if (v.noAgent) return { word: '', sub: '', tone: '', agentLine: '', noAgent: true };
    if (!v.st || v.st === 'idle') {
      if (hold) return { word: 'Hold to talk', sub: 'Hold the button; release to send', tone: '', agentLine: '' };
      return { word: 'Tap to talk', sub: 'tap to start', tone: '', agentLine: '' };
    }
    if (v.st !== 'live') {
      const ending = v.st === 'stopping';
      return { word: ending ? 'Ending…' : 'Connecting…', sub: ending ? 'Wait — the call is ending' : 'Wait — the call is connecting', tone: 'wait', agentLine: '' };
    }
    if (v.agent === 'chat') return { word: v.heard ? 'Hearing you' : 'Listening', sub: auto ? 'Sends when you pause · tap to stop' : 'tap to stop', tone: 'rec', agentLine: '' };
    if (v.agent === 'codex') {
      if (hold) {
        if (v.pressed) return { word: 'Talking', sub: 'Release to mute', tone: 'rec', agentLine: agentLine };
        return { word: 'Hold to talk', sub: 'Hold the button to talk; release to mute', tone: '', agentLine: agentLine };
      }
      if (v.muted) return { word: 'Muted', sub: 'tap to unmute', tone: '', agentLine: agentLine };
      return { word: 'Listening', sub: 'Just talk; Codex answers out loud · tap to mute', tone: 'rec', agentLine: agentLine };
    }
    const pauseSub = (auto && !hold) ? 'Sends when you pause · tap to send now' : 'tap to send';
    if (hold && (v.pressed || v.turn === 'on' || v.turn === 'arming')) {
      return { word: 'Talking', sub: 'Release to send', tone: 'rec', agentLine: agentLine };
    }
    switch (v.turn) {
      case 'tone': case 'arming':
        return { word: 'Connecting…', sub: 'Wait — getting ready to listen', tone: 'wait', agentLine: agentLine };
      case 'on':
        return { word: v.heard ? 'Hearing you' : 'Listening', sub: pauseSub, tone: 'rec', agentLine: agentLine };
      case 'sending':
        return { word: 'Sending', sub: 'Wait — this turn is sending', tone: 'wait', agentLine: agentLine };
      case 'waiting':
        return { word: 'Claude is replying', sub: 'Wait for Claude\'s reply', tone: 'wait', agentLine: agentLine };
      case 'speaking':
        return { word: 'Reading', sub: 'tap to stop', tone: 'say', agentLine: agentLine };
      default:
        if (hold) return { word: 'Hold to talk', sub: 'Hold the button; release to send', tone: '', agentLine: agentLine };
        return { word: 'Tap to talk', sub: 'tap to start', tone: '', agentLine: agentLine };
    }
  }

  function optionsFor(v) {
    v = v || {};
    const opts = v.opts || {};
    const hold = opts.hold === true;
    if (v.noAgent) return { agent: 'none', note: '', noAgent: true, rows: [] };
    if (v.agent === 'codex') {
      return { agent: 'codex', note: CODEX_NOTE, noAgent: false, rows: [{ id: 'hold', label: 'Hold to talk', sub: 'Off: open mic', on: hold }] };
    }
    const pause = { id: 'auto', label: 'Send when I pause', on: opts.auto === true, pauseMs: clampPause(opts.pauseMs == null ? PAUSE.def : opts.pauseMs) };
    if (v.agent === 'chat') return { agent: 'chat', note: '', noAgent: false, rows: [pause] };
    const rows = [{ id: 'say', label: 'Read replies aloud', sub: 'Uses your voice from Settings', on: opts.say === true }];
    if (!hold) rows.push(pause);
    rows.push({ id: 'hold', label: 'Hold to talk', sub: 'Off: tap to start and stop', on: hold });
    return { agent: 'claude', note: '', noAgent: false, rows: rows };
  }

  function mapNotice(text) {
    const t = String(text || '');
    if (!t) return { kind: '', line: '', noAgent: false };
    if (/no-agent/i.test(t) || /start claude or codex/i.test(t)) return { kind: 'no-agent', line: NO_AGENT, noAgent: true };
    if (/microphone blocked|mic blocked|mic permission/i.test(t)) return { kind: 'mic', line: t.replace(/^Voice:\s*/, ''), noAgent: false };
    if (/connection lost/i.test(t)) return { kind: 'link', line: 'Voice connection lost', noAgent: false };
    return { kind: 'status', line: t.replace(/^Voice:\s*/, ''), noAgent: false };
  }

  function createDictation(hostOf, env) {
    let o = null, on = false, heard = false, interim = '', t = 0, opts = {};
    const tell = () => { if (o) o.onChange({ st: on ? 'live' : 'idle', menu: true, agent: 'chat', turn: on ? 'on' : 'off', heard: heard, listening: on, interim: interim }); };
    const rest = () => { on = false; interim = ''; env.clearTimeout(t); tell(); };
    function start() {
      const h = hostOf();
      if (!h.canDictate()) { o.toast('This app can\'t turn speech into text. Use the mic on your keyboard'); return; }
      if (h.isRec()) return;
      const put = h.voice(), same = h.same();
      on = true; heard = false; tell();
      h.dictate((full, m) => {
        interim = on && m && m.interim || '';
        if (full) heard = true;
        put((m && m.finalized) || '');
        env.clearTimeout(t);
        if (on && opts.auto && heard && !interim) t = env.setTimeout(() => { if (on && opts.auto && same()) h.send(); }, opts.pauseMs);
        tell();
      }, (text) => { put(text); rest(); }, null, (m) => { rest(); o.toast(m); });
    }
    return {
      open(x) { o = x; opts = x.opts || {}; if (x.quiet) tell(); else start(); },
      tap() { if (on) hostOf().stopRec(); else start(); },
      setOpts(x) { opts = x; },
      exit() { if (!on) return; rest(); hostOf().stopRec(); },
    };
  }

  function createInputSheet(env) {
    let settings = parseSettings(env.load());
    let host = null, mode = 'type', wrap = null, ta = null, view = null;
    let lastNotice = '', noAgent = false, dictating = false, dictSeed = '', dictTo = null, opening = false;
    let typeBox = null, talkBox = null, barE = null, wordEl = null, subEl = null, agentEl = null;
    let talkBtn = null, optsEl = null, noteEl = null, statusType = null, statusTalk = null;
    let interimEl = null, micBtn = null, clearBtn = null, segType = null, segTalk = null, wired = null, hintEl = null;
    let moreBtn = null, trayOpen = false;
    let undoText = null, undoUntil = 0, undoSel = [0, 0];
    let target = '', composing = false, refocusing = false;
    const dock = env.dock === true;
    const own = dock ? createDictation(() => host, env) : null;
    const now = () => { try { return env.now ? env.now() : Date.now(); } catch (e) { return Date.now(); } };

    const doc = () => env.doc || g.document;
    function saveSettings() { try { env.save(JSON.stringify(settings)); } catch (e) {} }
    function call() { try { return own || env.call(); } catch (e) { return null; } }
    function iconEl(name) {
      try {
        const I = (env.icons && env.icons()) || g.__ttShellIcons;
        if (I && I.icon) return I.icon(name);
      } catch (e) {}
      const s = doc().createElement('span');
      s.setAttribute('aria-hidden', 'true');
      return s;
    }
    function clearNode(n) { if (!n) return; while (n.children && n.children.length) n.removeChild(n.children[0]); }
    function press(b, fn) {
      let done = false;
      b.addEventListener('touchstart', (e) => { if (e && e.preventDefault) e.preventDefault(); }, { passive: false });
      b.addEventListener('touchend', (e) => {
        if (e && e.preventDefault) e.preventDefault();
        if (done) return;
        done = true;
        fn();
        later(() => { done = false; });
      });
      b.addEventListener('click', (e) => { if (e && e.preventDefault) e.preventDefault(); if (done) return; fn(); });
    }
    function keep(el) {
      const no = (e) => { if (e && e.preventDefault) e.preventDefault(); };
      el.addEventListener('pointerdown', no);
      el.addEventListener('mousedown', no);
    }
    function tileEl(label, cls, icon, fn) {
      const b = doc().createElement('button');
      b.type = 'button';
      b.className = 'c7cbtn c7ctile' + (cls ? ' ' + cls : '');
      if (icon) b.appendChild(typeof icon === 'string' ? iconEl(icon) : icon);
      const l = doc().createElement('span');
      l.className = 'c7clab';
      l.textContent = label;
      b.appendChild(l);
      press(b, fn);
      return b;
    }
    function labelOf(b, t) {
      const l = b.children && [].slice.call(b.children).filter((c) => c.className === 'c7clab')[0];
      (l || b).textContent = t;
    }
    function outside(e) {
      const t = e && e.target;
      if (t && ((barE && barE.contains && barE.contains(t)) || (moreBtn && moreBtn.contains && moreBtn.contains(t)))) return;
      fold(false);
    }
    function fold(open) {
      open = !!open && dock && mode === 'type' && !!barE && !!moreBtn;
      if (!barE || !moreBtn || open === trayOpen) return;
      trayOpen = open;
      barE.hidden = !open;
      moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (wrap) wrap.classList.toggle('c7tray', open);
      const d = doc();
      try { d[open ? 'addEventListener' : 'removeEventListener']('pointerdown', outside, true); } catch (e) {}
    }
    function icoBtn(label, cls) {
      const b = doc().createElement('button');
      b.type = 'button';
      b.className = 'c7cico ' + (cls || '');
      b.setAttribute('aria-label', label);
      b.style.minWidth = '44px';
      b.style.minHeight = '44px';
      return b;
    }

    function setOpt(patch) {
      Object.assign(settings, patch);
      settings.pauseMs = clampPause(settings.pauseMs);
      saveSettings();
      const c = call();
      try { if (c && c.hush) c.hush(); } catch (e) {}
      try { if (c && c.setOpts) c.setOpts(Object.assign({}, settings)); } catch (e) {}
      paint();
    }

    function bindTalk(b) {
      let touched = false;
      const down = () => { const c = call(); if (c && settings.hold && c.press) c.press(); };
      const up = (tap) => {
        const c = call(); if (!c) return;
        if (settings.hold) { if (c.release) c.release(); }
        else if (tap && c.tap) c.tap();
      };
      b.addEventListener('touchstart', (e) => { if (e && e.preventDefault) e.preventDefault(); touched = true; down(); }, { passive: false });
      b.addEventListener('touchend', (e) => { if (e && e.preventDefault) e.preventDefault(); up(true); later(() => { touched = false; }); });
      b.addEventListener('touchcancel', () => { up(false); later(() => { touched = false; }); });
      b.addEventListener('contextmenu', (e) => { if (e && e.preventDefault) e.preventDefault(); });
      b.addEventListener('mousedown', (e) => { if (e && e.preventDefault) e.preventDefault(); if (!touched) down(); });
      b.addEventListener('mouseup', (e) => { if (e && e.preventDefault) e.preventDefault(); if (!touched) up(true); });
      b.addEventListener('mouseleave', () => { if (!touched && settings.hold) up(false); });
    }
    function later(fn, ms) { try { (env.setTimeout || g.setTimeout)(fn, ms || 400); } catch (e) { fn(); } }

    function fitComposer(el) {
      if (!el || !el.style) return;
      try {
        const root = g.document && g.document.documentElement;
        if (root && root.classList && root.classList.contains('tt-desk')) return;
      } catch (e) {}
      let line = 22, pad = 0;
      try {
        const docn = el.ownerDocument;
        const view = (docn && docn.defaultView) || g;
        if (view && view.getComputedStyle) {
          const cs = view.getComputedStyle(el);
          const parsed = cs && parseFloat(cs.lineHeight);
          if (parsed >= 8) line = parsed;
          pad = (parseFloat(cs && cs.paddingTop) || 0) + (parseFloat(cs && cs.paddingBottom) || 0);
        }
      } catch (e) {}
      let scrollH = Math.round(line), top0 = 0;
      try {
        top0 = el.scrollTop || 0;
        el.style.height = Math.round(line) + 'px';
        if (el.scrollHeight > 0) scrollH = el.scrollHeight;
      } catch (e) {}
      const box = composerBox(scrollH, line, COMPOSER_LINES);
      let height = box.height;
      if (pad > 0) {
        const maxBox = Math.round(line * COMPOSER_LINES + pad);
        const minBox = Math.round(line + pad);
        height = Math.min(maxBox, Math.max(minBox, Math.round(scrollH)));
      }
      try {
        el.style.height = height + 'px';
        const sheet = el.closest && el.closest('#termtethercompose');
        const r = sheet && sheet.getBoundingClientRect && sheet.getBoundingClientRect();
        if (r && r.top < 0) {
          height = Math.max(Math.round(line + pad), height + Math.floor(r.top));
          el.style.height = height + 'px';
        }
        el.style.overflowY = scrollH > height + 1 ? 'auto' : 'hidden';
        const len = el.value ? String(el.value).length : 0;
        el.scrollTop = (len > 0 && el.selectionEnd >= len) ? el.scrollHeight : top0;
      } catch (e) {}
    }
    function undoPending() {
      if (undoText !== null && (now() >= undoUntil || (ta && String(ta.value || '').length))) undoText = null;
      return undoText !== null;
    }
    function paintIdle() {
      if (!dock || !wrap) return;
      const a = doc().activeElement, idle = !ta.value && !dictating && !opening && !(view && view.listening) && !undoPending() && !(a && wrap.contains(a));
      if (idle && mode === 'talk') { mode = 'type'; paint(); return; }
      if (idle) fold(false);
      wrap.classList.toggle('c7idle', idle);
    }
    function paintField() {
      if (!clearBtn || !ta) return;
      paintIdle();
      const undo = undoPending();
      labelOf(clearBtn, undo ? 'Undo' : 'Clear');
      clearBtn.setAttribute('aria-label', undo ? 'Undo clear' : 'Clear the draft');
      clearBtn.classList.toggle('c7cundo', undo);
      const has = !!(ta.value && String(ta.value).length);
      if (dock) clearBtn.disabled = !(undo || has);
      else clearBtn.style.display = (undo || has) ? '' : 'none';
      if (wrap) wrap.classList.toggle('c7chas', undo || has);
      fitComposer(ta);
    }
    function pasteIn() {
      const say = (m) => { try { if (host && host.toast) host.toast(m || "Can't read the clipboard. Long-press the box to paste"); } catch (e) {} };
      let p = null;
      try {
        const nav = g.navigator;
        if (nav && nav.clipboard && nav.clipboard.readText) p = nav.clipboard.readText();
      } catch (e) { p = null; }
      if (!p || typeof p.then !== 'function') { say(); return; }
      const same = host && host.same ? host.same() : null;
      p.then((t) => {
        if (!ta || (same && !same())) return;
        t = String(t == null ? '' : t);
        if (!t) { say('The clipboard is empty'); return; }
        const v = String(ta.value || '');
        let a = v.length, b = v.length;
        try { if (ta.selectionStart != null) { a = ta.selectionStart; b = ta.selectionEnd; } } catch (e) {}
        ta.value = v.slice(0, a) + t + v.slice(b);
        undoText = null;
        try { ta.focus(); ta.setSelectionRange(a + t.length, a + t.length); } catch (e) {}
        try { if (host && host.saveDraft) host.saveDraft(ta.value); } catch (e) {}
        try { ta.dispatchEvent(new Event('input')); } catch (e) { paintField(); }
      }, () => say());
    }
    function clearOrUndo() {
      if (!ta) return;
      if (undoPending()) {
        const v = undoText;
        undoText = null;
        ta.value = v;
        try { if (host && host.saveDraft) host.saveDraft(v); } catch (e) {}
        try { ta.dispatchEvent(new Event('input')); } catch (e) {}
        try { ta.focus(); ta.setSelectionRange(undoSel[0], undoSel[1]); } catch (e) {}
        paintField();
        return;
      }
      const v = String(ta.value || '');
      if (!v) return;
      try { undoSel = [ta.selectionStart || 0, ta.selectionEnd || 0]; } catch (e) { undoSel = [v.length, v.length]; }
      try { if (host && host.clear) host.clear(ta, wired && wired.fixBtn); else ta.value = ''; } catch (e) {}
      if (interimEl) interimEl.textContent = '';
      undoText = v;
      undoUntil = now() + UNDO_MS;
      later(() => paintField(), UNDO_MS + 50);
      paintField();
    }
    function paintDict() {
      if (!wrap || !micBtn) return;
      wrap.classList.toggle('c7dict', !!dictating);
      micBtn.setAttribute('aria-label', dictating ? 'Stop dictation' : 'Dictate');
      micBtn.textContent = '';
      if (dictating) {
        micBtn.textContent = '■';
        if (statusType) statusType.textContent = DICT_LINE;
      } else {
        micBtn.appendChild(iconEl('mic'));
      }
    }
    function endDict(text) {
      if (ta && !dictTo) ta.value = (dictSeed + (text || '')).trim();
      try { if (dictTo) dictTo(text); else if (host && host.saveDraft && ta) host.saveDraft(ta.value); } catch (e) {}
      dictating = false; dictTo = null;
      if (interimEl) interimEl.textContent = '';
      if (statusType && statusType.textContent.indexOf('Dictating into your draft') >= 0) statusType.textContent = '';
      paintDict();
      paintField();
      try { if (ta && !dock) ta.focus(); } catch (e) {}
    }
    function toggleDict() {
      if (!host || !host.dictate) return;
      if ((host.isRec && host.isRec()) || dictating) { try { host.stopRec(); } catch (e) {} return; }
      dictSeed = ta && ta.value ? String(ta.value).replace(/\s*$/, '') + ' ' : '';
      dictTo = host.voice ? host.voice() : null;
      dictating = true;
      paintDict();
      host.dictate(
        (full, meta) => {
          const fin = (meta && meta.finalized) || '';
          const interim = (meta && meta.interim) || '';
          if (ta && !dictTo) ta.value = (dictSeed + fin).replace(/\s+$/, '');
          try { if (dictTo) dictTo(fin); else if (host.saveDraft && ta) host.saveDraft(ta.value); } catch (e) {}
          if (interimEl) interimEl.textContent = dictating ? interim : '';
          paintField();
        },
        (text) => endDict(text),
        null,
        (m) => { dictating = false; if (statusType) statusType.textContent = m || ''; paintDict(); }
      );
    }

    function onToast(m, ms) {
      const n = mapNotice(m);
      lastNotice = n.line;
      if (n.noAgent) noAgent = true;
      paint();
      try { if (host && host.toast) host.toast(m, ms); } catch (e) {}
    }
    function onView(v) {
      view = v || view;
      if (dock && interimEl) interimEl.textContent = v.interim || '';
      if (v && v.st === 'idle' && !v.menu) {
        if (!lastNotice) lastNotice = 'Voice session ended';
      }
      paint();
    }
    function beginTalk() {
      noAgent = false;
      lastNotice = '';
      view = null;
      const c = call();
      if (!c || typeof c.open !== 'function') {
        lastNotice = 'Voice is not available in this window';
        paint();
        try { if (host && host.toast) host.toast(lastNotice); } catch (e) {}
        return;
      }
      try { if (c.prime) c.prime(); } catch (e) {}
      const quiet = !!(host && host.restored);
      if (host) host.restored = false;
      c.open({
        quiet: quiet,
        cid: host && host.cid ? host.cid() : '',
        opts: Object.assign({}, settings),
        toast: onToast,
        onChange: onView,
      });
    }

    function faceNow() {
      const base = view || { st: 'idle', turn: 'off', agent: '' };
      return talkFace(Object.assign({}, base, dock ? { agent: 'chat' } : {}, { opts: settings, noAgent: noAgent }));
    }
    function paint() {
      if (!wrap) return;
      wrap.setAttribute('data-mode', mode);
      if (segType) segType.setAttribute('aria-pressed', mode === 'type' ? 'true' : 'false');
      if (segTalk) segTalk.setAttribute('aria-pressed', mode === 'talk' ? 'true' : 'false');
      if (segTalk) { const on = !!(view && view.listening); segTalk.setAttribute('data-voice', on ? 'listening' : ''); segTalk.setAttribute('aria-label', on ? 'Talk, listening' : 'Talk'); }
      if (typeBox) typeBox.style.display = mode === 'type' || dock ? '' : 'none';
      if (hintEl) hintEl.textContent = mode === 'talk' && host && host.keep ? '▾ minimize, Talk stays on' : '▾ type in terminal';
      if (talkBox) talkBox.style.display = mode === 'talk' ? '' : 'none';
      paintField();
      if (mode !== 'talk') return;
      const face = faceNow();
      const opt = optionsFor(Object.assign({}, view || {}, dock ? { agent: 'chat' } : {}, { opts: settings, noAgent: noAgent }));
      if (agentEl) agentEl.textContent = face.agentLine || '';
      if (talkBtn) {
        talkBtn.setAttribute('data-tone', face.tone || '');
        talkBtn.setAttribute('aria-label', (face.word ? face.word + '. ' : '') + (face.sub || 'Talk'));
        talkBtn.style.display = face.noAgent ? 'none' : '';
      }
      if (wordEl) wordEl.textContent = face.noAgent ? '' : (face.word || '');
      if (subEl) subEl.textContent = face.noAgent ? '' : (face.sub || '');
      if (statusTalk) statusTalk.textContent = face.noAgent ? '' : (lastNotice || '');
      if (noteEl) noteEl.textContent = opt.note || '';
      if (!optsEl) return;
      clearNode(optsEl);
      opt.rows.forEach((row) => {
        const b = doc().createElement('button');
        b.type = 'button';
        b.className = 'c7cbtn c7csw';
        b.setAttribute('aria-pressed', row.on ? 'true' : 'false');
        b.setAttribute('data-opt', row.id);
        b.style.minHeight = '44px';
        const lab = doc().createElement('span');
        lab.className = 'c7cswl';
        lab.textContent = row.label;
        b.appendChild(lab);
        if (row.sub) {
          const s = doc().createElement('span');
          s.className = 'c7csws';
          s.textContent = row.sub;
          b.appendChild(s);
        }
        press(b, () => setOpt(row.id === 'hold' ? { hold: !settings.hold } : row.id === 'say' ? { say: !settings.say } : { auto: !settings.auto }));
        optsEl.appendChild(b);
        if (row.id === 'auto') {
          const step = doc().createElement('div');
          step.className = 'c7cstep';
          const less = icoBtn('Shorter pause', 'c7cbtn');
          less.textContent = '−';
          const read = doc().createElement('span');
          read.className = 'c7cread';
          read.textContent = fmtPause(row.pauseMs);
          const more = icoBtn('Longer pause', 'c7cbtn');
          more.textContent = '+';
          press(less, () => setOpt({ pauseMs: clampPause(settings.pauseMs - PAUSE.step) }));
          press(more, () => setOpt({ pauseMs: clampPause(settings.pauseMs + PAUSE.step) }));
          step.appendChild(less); step.appendChild(read); step.appendChild(more);
          optsEl.appendChild(step);
        }
      });
    }

    function applyTarget(kind) {
      if (dock || !kind) return;
      target = String(kind);
      if (!ta) return;
      const want = capsFor(target);
      if (ta.getAttribute('autocapitalize') === want) return;
      ta.setAttribute('autocapitalize', want);
      const d = doc();
      if (!d || d.activeElement !== ta || ta.value || composing) return;
      refocusing = true;
      try { ta.blur(); ta.focus(); } catch (e) {}
      refocusing = false;
    }
    function askTarget() {
      if (dock || refocusing || !host || typeof host.target !== 'function') return;
      try { host.target(applyTarget); } catch (e) {}
    }
    function focusType() {
      try { if (!ta) return; ta.focus(); const n = String(ta.value || '').length; if (ta.setSelectionRange) ta.setSelectionRange(n, n); } catch (e) {}
    }
    function applyMode(next) {
      mode = next === 'talk' ? 'talk' : 'type';
      if (host && host.onMode) host.onMode(mode);
      if (mode === 'talk') {
        try { if (host && host.stopRec) host.stopRec(); } catch (e) {}
        dictating = false;
        view = null;
        noAgent = false;
        lastNotice = '';
        opening = true;
        fold(false);
        paintDict();
      }
      paint();
      if (mode === 'talk') { beginTalk(); opening = false; paintField(); }
      else { if (own) own.exit(); focusType(); }
    }
    function setMode(next) {
      if (!wrap) return;
      if (mode === 'talk' && next === 'talk') { if (own && !(view && view.listening)) own.tap(); return; }
      if (mode === 'type' && next !== 'talk') { focusType(); return; }
      applyMode(next);
    }
    function closeInput(direct) {
      if (mode === 'talk' && !(direct && host && host.keep)) {
        const c = call();
        try { if (c && c.exit) c.exit(); } catch (e) {}
      }
      try { if (host && host.stopRec) host.stopRec(); } catch (e) {}
      const fn = direct && host && host.toTerminal ? host.toTerminal : host && host.dismiss;
      if (fn) fn(ta);
    }
    function grabHandle(d) {
      const grab = d.createElement('div');
      grab.className = 'c7cgrab';
      const bar = d.createElement('span');
      bar.className = 'c7cgrabbar';
      const hint = d.createElement('span');
      hint.className = 'c7cgrabhint';
      hintEl = hint;
      grab.appendChild(bar);
      grab.appendChild(hint);
      press(grab, () => closeInput(true));
      return grab;
    }

    function mount(next, h) {
      if (wrap && wrap.parentNode) { host = h || host; setMode(next); return wrap; }
      host = h || {};
      mode = next === 'talk' ? 'talk' : 'type';
      if (host.onMode) host.onMode(mode);
      const d = doc();
      wrap = d.createElement('div');
      if (dock) wrap.className = 'ttcompose';
      else { wrap.id = 'termtethercompose'; wrap.setAttribute('id', 'termtethercompose'); }
      wrap.setAttribute('data-mode', mode);

      const top = d.createElement('div');
      top.className = 'c7ctop';
      const seg = d.createElement('div');
      seg.className = 'c7cseg';
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'Input mode');
      segType = d.createElement('button');
      segType.type = 'button';
      segType.appendChild(iconEl('keyboard'));
      const tl = d.createElement('span'); tl.textContent = 'Type'; segType.appendChild(tl);
      segType.style.minHeight = '44px'; segType.style.minWidth = '44px';
      segTalk = d.createElement('button');
      segTalk.type = 'button';
      segTalk.appendChild(iconEl('wave'));
      const kl = d.createElement('span'); kl.textContent = 'Talk'; segTalk.appendChild(kl);
      segTalk.style.minHeight = '44px'; segTalk.style.minWidth = '44px';
      press(segType, () => setMode('type'));
      press(segTalk, () => setMode('talk'));
      seg.appendChild(segType);
      if (dock) {
        moreBtn = icoBtn('More buttons', 'c7cmore');
        moreBtn.appendChild(iconEl('down'));
        moreBtn.setAttribute('aria-expanded', 'false');
        moreBtn.setAttribute('aria-controls', 'c7ctray' + (++trays));
        keep(moreBtn);
        press(moreBtn, () => fold(!trayOpen));
        seg.appendChild(moreBtn);
      }
      seg.appendChild(segTalk);
      const x = icoBtn('Close', '');
      x.appendChild(iconEl('x'));
      press(x, () => closeInput());
      top.appendChild(seg); if (!dock) top.appendChild(x);

      typeBox = d.createElement('div');
      typeBox.className = 'c7ctype';
      const field = d.createElement('div');
      field.className = 'c7cfield';
      ta = d.createElement('textarea');
      composing = false;
      ta.className = 'c7cta';
      ta.setAttribute('autocapitalize', dock ? 'sentences' : capsFor(target));
      ta.addEventListener('focus', askTarget);
      ta.addEventListener('compositionstart', () => { composing = true; });
      ta.addEventListener('compositionend', () => { composing = false; });
      ta.setAttribute('autocorrect', 'on');
      ta.spellcheck = true;
      ta.setAttribute('placeholder', 'Type here, then Send');
      ta.addEventListener('keydown', () => fold(false));
      ta.addEventListener('input', (e) => {
        if (e && e.isTrusted) fold(false);
        if (e && e.isTrusted && ta.value) undoText = null;
        paintField();
      });
      interimEl = d.createElement('div');
      interimEl.className = 'c7cinterim';
      interimEl.setAttribute('aria-hidden', 'true');
      micBtn = icoBtn('Dictate', 'c7cmic');
      if (!(host.canDictate && host.canDictate())) micBtn.style.display = 'none';
      press(micBtn, () => toggleDict());
      field.appendChild(ta); field.appendChild(interimEl);
      statusType = d.createElement('div');
      statusType.className = 'c7cstatus';
      statusType.setAttribute('role', 'status');
      barE = d.createElement('div');
      barE.className = 'c7cbar';
      let sendRow = null;
      field.appendChild(micBtn);
      if (dock) {
        const row = d.createElement('div');
        row.className = 'c7crow';
        sendRow = d.createElement('div');
        sendRow.className = 'c7cbar c7csendrow';
        barE.className = 'c7cbar c7ctray';
        barE.setAttribute('id', moreBtn.getAttribute('aria-controls'));
        barE.setAttribute('role', 'group');
        barE.setAttribute('aria-label', 'More buttons');
        barE.hidden = true;
        keep(barE);
        row.appendChild(field); row.appendChild(barE);
        typeBox.appendChild(row); typeBox.appendChild(statusType); typeBox.appendChild(sendRow);
      } else {
        typeBox.appendChild(field); typeBox.appendChild(statusType); typeBox.appendChild(barE);
      }

      talkBox = d.createElement('div');
      talkBox.className = 'c7ctalkbox';
      agentEl = d.createElement('div');
      agentEl.className = 'c7cagent';
      talkBtn = d.createElement('button');
      talkBtn.type = 'button';
      talkBtn.className = 'c7ctalk';
      talkBtn.style.width = '44px';
      talkBtn.style.height = '44px';
      talkBtn.appendChild(iconEl('mic'));
      bindTalk(talkBtn);
      wordEl = d.createElement('div');
      wordEl.className = 'c7cword';
      subEl = d.createElement('div');
      subEl.className = 'c7csub';
      optsEl = d.createElement('div');
      optsEl.className = 'c7copts';
      noteEl = d.createElement('p');
      noteEl.className = 'c7cnote';
      statusTalk = d.createElement('div');
      statusTalk.className = 'c7cstatus';
      statusTalk.setAttribute('role', 'status');
      talkBox.appendChild(agentEl); talkBox.appendChild(talkBtn); talkBox.appendChild(wordEl); talkBox.appendChild(subEl);
      talkBox.appendChild(noteEl); talkBox.appendChild(optsEl); talkBox.appendChild(statusTalk);

      if (!dock) wrap.appendChild(grabHandle(d));
      else {
        if (!(host.canDictate && host.canDictate())) segTalk.style.display = 'none';
        ['focusin', 'focusout'].forEach((e) => wrap.addEventListener(e, () => later(paintField, 1)));
      }
      wrap.appendChild(top);
      if (dock) wrap.appendChild(talkBox);
      wrap.appendChild(typeBox);
      if (!dock) wrap.appendChild(talkBox);
      const into = dock ? host.into : d.body;
      if (into) into.appendChild(wrap);
      function mk(label, cls, fn) {
        const b = d.createElement('button');
        b.type = 'button';
        b.className = 'c7cbtn' + (cls ? ' ' + cls : '');
        b.textContent = label;
        b.style.minHeight = '44px';
        press(b, fn);
        return b;
      }
      try { if (host.wire) wired = host.wire(ta, { bar: barE, mk: mk }) || null; } catch (e) {}
      clearBtn = dock ? tileEl('Clear', 'c7cclr', 'x', () => clearOrUndo()) : mk('Clear', 'c7cclr', () => clearOrUndo());
      barE.insertBefore(clearBtn, barE.firstChild);
      const pasteBtn = dock ? tileEl('Paste', 'c7cpaste', 'paste', () => pasteIn()) : mk('Paste', 'c7cpaste', () => pasteIn());
      barE.insertBefore(pasteBtn, barE.firstChild);
      if (sendRow) [].slice.call(barE.children || []).filter((b) => b.classList && b.classList.contains('c7csend')).forEach((b) => sendRow.appendChild(b));
      paintDict();
      paint();
      if (mode === 'talk') beginTalk();
      else if (!dock) focusType();
      return wrap;
    }

    return {
      mount: mount,
      setMode: setMode,
      tile: (label, cls, icon, fn, first) => {
        if (!dock || !barE) return null;
        const b = tileEl(label, cls, icon, fn);
        if (first) barE.insertBefore(b, barE.firstChild); else barE.appendChild(b);
        return b;
      },
      tray: (open) => { if (open !== undefined) fold(open); return trayOpen; },
      refit: () => { if (wrap && wrap.parentNode && ta) fitComposer(ta); },
      swap: () => { undoText = null; paintField(); },
      stop: () => {
        if (own) own.exit();
        if (!dictating || !host) return;
        dictating = false;
        if (interimEl) interimEl.textContent = '';
        if (statusType) statusType.textContent = '';
        paintDict(); paintField();
        host.stopRec();
      },
      target: (kind) => applyTarget(kind),
      isOpen: () => !!(wrap && wrap.parentNode),
      mode: () => mode,
      _view: () => faceNow(),
    };
  }

  function allVoices() { try { return (g.speechSynthesis && g.speechSynthesis.getVoices()) || []; } catch (e) { return []; } }
  try { if (g.speechSynthesis) { g.speechSynthesis.onvoiceschanged = function () {}; allVoices(); } } catch (e) {}
  function voiceScore(v) {
    const n = ((v.name || '') + ' ' + (v.voiceURI || '')).toLowerCase();
    const lang = ((g.navigator && g.navigator.language) || 'en-US').toLowerCase(), pre = lang.split('-')[0];
    let s = 0;
    if ((v.lang || '').toLowerCase() === lang) s += 8; else if ((v.lang || '').toLowerCase().indexOf(pre) === 0) s += 4; else s -= 4;
    if (/natural|neural|enhanced|premium|wavenet|journey|studio|network/.test(n)) s += 12;
    if (/google/.test(n)) s += 5;
    if (/samantha|aria|jenny|guy|libby|ava|evan|serena|zira/.test(n)) s += 4;
    if (/compact|espeak|robot|eloquence|pico|monotone/.test(n)) s -= 8;
    if (v.default) s += 1;
    return s;
  }
  function pickVoice() {
    const list = allVoices(); if (!list.length) return null;
    let pref = '';
    try { pref = (g.localStorage && g.localStorage.getItem('termtetherVoice')) || ''; } catch (e) {}
    if (pref) { const m = list.find((x) => x.voiceURI === pref || x.name === pref); if (m) return m; }
    return list.slice().sort((a, b) => voiceScore(b) - voiceScore(a))[0] || null;
  }
  let sayDone = null, sayN = 0;
  function finishSay() { const d = sayDone; sayDone = null; if (d) d(); }
  function stopSpeak() {
    sayDone = null;
    const b = g.ttSpeech;
    if (b && typeof b.postMessage === 'function') { try { b.postMessage(JSON.stringify({ op: 'stop' })); } catch (e) {} }
    try { if (g.speechSynthesis) g.speechSynthesis.cancel(); } catch (e) {}
  }
  function speak(text, onDone) {
    stopSpeak();
    sayDone = onDone || null;
    const v = pickVoice();
    const b = g.ttSpeech;
    if (b && typeof b.postMessage === 'function') {
      const id = 's' + (++sayN);
      try {
        b.onmessage = (ev) => {
          let m = null;
          try { m = JSON.parse(String(ev && ev.data)); } catch (e) {}
          if (m && m.id === id && (m.ev === 'done' || m.ev === 'error')) finishSay();
        };
        const msg = { op: 'speak', id: id, text: String(text || '') };
        if (v) {
          if (v.voiceURI) msg.voiceURI = v.voiceURI;
          if (v.name) msg.name = v.name;
          if (v.lang) msg.lang = v.lang;
        }
        b.postMessage(JSON.stringify(msg));
        return;
      } catch (e) {}
    }
    try {
      const synth = g.speechSynthesis;
      if (!synth || typeof g.SpeechSynthesisUtterance !== 'function') { finishSay(); return; }
      const u = new g.SpeechSynthesisUtterance(String(text || ''));
      if (v) { u.voice = v; if (v.lang) u.lang = v.lang; }
      u.rate = 0.98; u.pitch = 1.0;
      u.onend = () => { if (sayDone === onDone) finishSay(); };
      u.onerror = () => { if (sayDone === onDone) finishSay(); };
      synth.speak(u);
    } catch (e) { finishSay(); }
  }
  function primeSpeak() {
    try {
      if (g.ttSpeech && typeof g.ttSpeech.postMessage === 'function') return;
      if (g.speechSynthesis && g.SpeechSynthesisUtterance) {
        const u = new g.SpeechSynthesisUtterance(' ');
        u.volume = 0;
        g.speechSynthesis.speak(u);
      }
    } catch (e) {}
  }

  const store = (() => { try { return g.localStorage; } catch (e) { return null; } })();
  g.__ttSpeak = { speak: speak, stop: stopSpeak, prime: primeSpeak, pickVoice: pickVoice, allVoices: allVoices, voiceScore: voiceScore };
  const sheetEnv = {
    call: () => g.__ttVoiceCall,
    load: () => { try { return store ? store.getItem(KEY) : null; } catch (e) { return null; } },
    save: (t) => { try { if (store) store.setItem(KEY, t); } catch (e) {} },
    doc: g.document,
    icons: () => g.__ttShellIcons,
    setTimeout: (f, ms) => g.setTimeout(f, ms),
    clearTimeout: (t) => g.clearTimeout(t),
  };
  g.__ttInputSheet = createInputSheet(sheetEnv);
  g.__ttInputSheet.docked = () => createInputSheet(Object.assign({}, sheetEnv, {
    dock: true,
    load: () => JSON.stringify(Object.assign(parseSettings(sheetEnv.load()), { hold: false })),
    save: (t) => { const n = parseSettings(t); sheetEnv.save(JSON.stringify(Object.assign(parseSettings(sheetEnv.load()), { auto: n.auto, pauseMs: n.pauseMs }))); },
  }));
  g.__ttInputSheet._create = createInputSheet;
  g.__ttInputSheet._pure = { parseSettings: parseSettings, clampPause: clampPause, talkFace: talkFace, optionsFor: optionsFor, mapNotice: mapNotice, capsFor: capsFor, fmtPause: fmtPause, composerBox: composerBox, COMPOSER_LINES: COMPOSER_LINES, PAUSE: PAUSE, NO_AGENT: NO_AGENT, CODEX_NOTE: CODEX_NOTE };
})();
