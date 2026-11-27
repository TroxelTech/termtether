(function () {
  'use strict';
  const DEL = '\x7f';

  function imeDiff(sent, now) {
    const a = Array.from(sent), b = Array.from(now);
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    return { del: a.length - p, ins: b.slice(p).join('') };
  }
  function imeBytes(sent, now) {
    const d = imeDiff(sent, now);
    return DEL.repeat(d.del) + d.ins.replace(/\r?\n/g, '\r');
  }

  function inputPath(st) {
    if (!st || st.known !== true) return { path: 'plain', why: 'unknown' };
    if (st.relay) return { path: 'plain', why: 'relay' };
    if (st.secret) return { path: 'plain', why: 'secret' };
    if (st.alt || st.mode) return { path: 'plain', why: 'tui' };
    return { path: 'live', why: 'shell' };
  }

  const ATTRS = {
    live: { autocorrect: 'on', spellcheck: 'true', autocomplete: null },
    plain: { autocorrect: 'off', spellcheck: 'false', autocomplete: 'off' },
    xterm: { autocorrect: 'off', spellcheck: 'false', autocomplete: null },
  };

  const IDLE_MS = 1500, BURST_MS = [150, 600], STALE_MS = 5000;
  const SETTLE_MS = 800, TRIM_AT = 2000, TRIM_KEEP = 200;
  const SEND_RETRIES = 5;
  function paneWatch(o) {
    const T = o.setTimeout || setTimeout, C = o.clearTimeout || clearTimeout, now = o.now || Date.now;
    let timer = null, busy = false, burst = [], dead = false, st = null, at = 0, epoch = 0, stale = false;
    const arm = (ms) => { if (timer) C(timer); timer = T(tick, ms); };
    function tick() {
      timer = null;
      if (dead || busy || !o.active()) return;
      busy = true;
      const asked = epoch;
      Promise.resolve().then(() => o.fetchState()).then((r) => {
        if (r && r.status === 404) { dead = true; return null; }
        return r && r.ok ? r.json() : null;
      }).then((j) => {
        if (j && j.ok && asked !== epoch) return;
        if (j && j.ok) { stale = false; st = { known: j.known === true, alt: !!j.alt, mode: !!j.mode, secret: !!j.secret, relay: !!j.relay }; at = now(); o.onState(st); }
        else if (dead) { st = { known: false, unsupported: true }; o.onState(st); }
      }).catch(() => {}).then(() => {
        busy = false;
        if (!dead && o.active()) arm(burst.length ? burst.shift() : IDLE_MS);
      });
    }
    return {
      start() { if (!dead && !timer && !busy) arm(0); },
      kick() { if (dead) return; burst = BURST_MS.slice(1); if (!busy) arm(BURST_MS[0]); else burst.unshift(BURST_MS[0]); },
      stop() { if (timer) C(timer); timer = null; burst = []; },
      sawCr() { epoch++; stale = true; },
      fresh: () => !!st && !stale && now() - at <= STALE_MS,
      state: () => st,
      dead: () => dead,
    };
  }

  const MODIFIER = /^(Shift|Control|Alt|AltGraph|Meta|CapsLock|Fn|Hyper|Super|Symbol)$/;

  function createImeShim(o) {
    let sent = '', composing = false, ta = null, pendingReset = false, base = '', cur = inputPath(null), installed = false;
    let samePane = false;
    let dropFrom = -1, dropTo = -1;
    let discard = false;
    let held = false, settle = null, stuck = false, tries = 0;
    const W = o.win !== undefined ? o.win : (typeof window !== 'undefined' ? window : null);
    const T = o.setTimeout || setTimeout, C = o.clearTimeout || clearTimeout;
    const isTa = (t) => !!(t && t.classList && t.classList.contains('xterm-helper-textarea'));
    const send = (s) => { const ok = o.send(s); if (s.indexOf('\r') >= 0) crSent(); return ok; };
    const out = (s) => { if (s) send(s); };
    let crQueued = false;
    function crSent() {
      watch.sawCr();
      if (crQueued) return;
      crQueued = true;
      Promise.resolve().then(() => {
        crQueued = false;
        if (installed && !watch.fresh() && cur.path === 'live') setPath({ path: 'plain', why: 'enter' });
      });
    }
    const cps = (s) => Array.from(s).length;

    function quiet() { if (settle) C(settle); settle = null; }
    function drop() { quiet(); held = false; stuck = false; tries = 0; if (composing && ta) { sent = ta.value; discard = true; } reset(); }
    function reset() {
      if (stuck) return;
      quiet(); held = false;
      if (composing) { samePane = false; pendingReset = true; base = ta ? ta.value : ''; return; }
      pendingReset = false; samePane = false; discard = false; base = ''; sent = ''; dropFrom = dropTo = -1;
      if (ta) ta.value = '';
    }
    function flush(force) {
      if (!ta) return;
      if (discard) { sent = base = ta.value; if (!composing) reset(); return; }
      if (pendingReset && !ta.value.startsWith(base)) { pastBoundary(); return; }
      if (pendingReset && !samePane) skipOpenWord();
      if (cur.path === 'plain') { plainFlush(force); return; }
      const now = ta.value;
      out(imeBytes(sent, now));
      sent = now;
      if (composing) return;
      if (pendingReset) reset();
      else if (cps(sent) > TRIM_AT && /\s$/.test(sent)) { sent = Array.from(sent).slice(-TRIM_KEEP).join(''); ta.value = sent; }
    }
    function pastBoundary() {
      const now = ta.value;
      let bytes = '';
      if (samePane && base.startsWith(now)) bytes = DEL.repeat(cps(base) - cps(now));
      else if (samePane) {
        const head = base.replace(/\S+$/, ''), m = head !== base && now.startsWith(head) && /^\S+(\s[\s\S]*)$/.exec(now.slice(head.length));
        if (m) bytes = m[1].replace(/\r?\n/g, '\r');
      }
      out(bytes);
      if (base.startsWith(now) && Math.min(dropTo, cps(now)) > dropFrom) dropTo = Math.min(dropTo, cps(now));
      else dropFrom = dropTo = -1;
      sent = base = now;
      if (!composing) reset();
    }
    function skipOpenWord() {
      if (!/\S$/.test(base)) return;
      const d = /^\S*/.exec(ta.value.slice(base.length))[0];
      if (!d) return;
      out(imeBytes(sent, base));
      if (dropTo !== cps(base)) dropFrom = cps(base);
      sent = base += d; dropTo = cps(base);
    }
    const samePaneBytes = (seq) => typeof seq === 'string' && !/\x02|\x1b\[<|\x1b\[M/.test(seq);
    function typeHeld() {
      const bytes = imeBytes(sent, ta.value);
      if (bytes && send(bytes) === false) {
        stuck = true; held = true; quiet();
        if (tries < SEND_RETRIES) { tries++; settle = T(() => { settle = null; if (installed && !composing && ta && cur.path === 'plain' && held) typeHeld(); }, SETTLE_MS); }
        return;
      }
      stuck = false; tries = 0;
      sent = ta.value; reset();
    }
    function plainFlush(force) {
      if (force || (pendingReset && !composing)) { typeHeld(); return; }
      const now = ta.value;
      if (now === sent) return;
      if (now === '') { held = false; quiet(); sent = ''; return; }
      if (composing) { quiet(); return; }
      if (!held && sent === '' && cps(now) === 1) { typeHeld(); return; }
      held = true; tries = 0;
      quiet();
      settle = T(() => { settle = null; if (installed && !composing && ta && cur.path === 'plain') typeHeld(); }, SETTLE_MS);
    }
    function prep(t) {
      if (!isTa(t) || !t.setAttribute) return;
      const want = installed ? ATTRS[cur.path] : ATTRS.xterm;
      for (const k in want) {
        if (want[k] === null) { if (t.removeAttribute) t.removeAttribute(k); }
        else if (t.getAttribute(k) !== want[k]) t.setAttribute(k, want[k]);
      }
    }
    function setPath(next) {
      if (next.path === cur.path && next.why === cur.why) return;
      const was = cur.path;
      if (was !== next.path && was === 'live' && ta && !composing) {
        flush(); reset();
      }
      cur = next;
      if (was !== next.path) {
        if (was === 'plain') { quiet(); held = false; stuck = false; tries = 0; if (ta) flush(); }
        const t = ta || o.doc.querySelector('.xterm-helper-textarea');
        prep(t);
      }
    }
    const watch = paneWatch({
      fetchState: o.fetchState,
      setTimeout: o.setTimeout, clearTimeout: o.clearTimeout, now: o.now,
      active: () => {
        if (!installed) return false;
        const t = o.doc.activeElement;
        if (!isTa(t) || o.doc.hidden) return false;
        return t.getAttribute('inputmode') !== 'none';
      },
      onState: (st) => setPath(inputPath(st)),
    });

    function onComposition(e) {
      if (!isTa(e.target)) return;
      ta = e.target; e.stopPropagation();
      if (e.type === 'compositionstart') { composing = true; if (cur.path === 'plain') quiet(); }
      else if (e.type === 'compositionend') { composing = false; flush(); }
    }
    function onKeydown(e) {
      if (!isTa(e.target)) return;
      ta = e.target;
      if (e.defaultPrevented) { flush(true); reset(); return; }
      if (e.keyCode === 229 || e.key === 'Unidentified' || e.key === 'Process') { e.stopPropagation(); return; }
      if (MODIFIER.test(e.key || '')) return;
      if (e.ctrlKey || e.altKey || e.metaKey) { flush(true); reset(); return; }
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation(); flush(true);
        if (stuck) return;
        out('\r'); composing = false; reset(); watch.kick(); return;
      }
      if (e.key === 'Backspace') {
        e.preventDefault(); e.stopPropagation();
        const a = Array.from(ta.value), unsent = a.length > cps(sent), i = a.length - 1;
        a.pop(); ta.value = a.join('');
        if (discard) { sent = base = ta.value; return; }
        if (pendingReset && i >= dropFrom && i < dropTo) { sent = base = ta.value; dropTo = i; return; }
        if (pendingReset && !ta.value.startsWith(base)) base = ta.value;
        if (unsent) { flush(); return; }
        sent = ta.value; out(DEL); return;
      }
      if (e.key && e.key.length === 1) { flush(true); reset(); return; }
      flush(true); reset();
    }
    function onBeforeInput(e) {
      if (!isTa(e.target) || e.defaultPrevented) return;
      ta = e.target;
      const t = e.inputType;
      if (t === 'insertLineBreak' || t === 'insertParagraph') {
        e.preventDefault(); e.stopPropagation(); flush(true);
        if (stuck) return;
        out('\r'); reset(); watch.kick(); return;
      }
      if (t === 'deleteContentBackward' && !composing && ta.value === '' && sent === '') {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation(); out(DEL); return;
      }
      if (t === 'insertText' && !composing && e.data && /[\r\n]/.test(e.data) && e.cancelable) {
        e.preventDefault(); e.stopPropagation(); flush(true); reset(); o.paste(e.data);
        pastedCr(e.data);
      }
    }
    function onInput(e) {
      if (!isTa(e.target)) return;
      ta = e.target; e.stopPropagation();
      if (e.isComposing === false && e.inputType !== 'insertCompositionText') composing = false;
      flush();
    }
    function onPointerdown(e) {
      const t = e.target;
      if (!t || typeof t.closest !== 'function' || !t.closest('.xterm')) return;
      samePane = false;
      if (!ta || !(held || composing)) return;
      flush(true);
      if (stuck) drop(); else reset();
    }
    function onPaste(e) {
      if (!isTa(e.target)) return;
      flush(true); composing = false; reset();
      const cd = e.clipboardData;
      pastedCr(cd && typeof cd.getData === 'function' ? cd.getData('text') : null);
    }
    function pastedCr(text) { if (text == null || /[\r\n]/.test(text)) { crSent(); watch.kick(); } }
    function onFocus(e) {
      if (!isTa(e.target)) return;
      ta = e.target;
      if (!watch.dead() && !watch.fresh()) setPath(inputPath(null));
      prep(ta);
      watch.start();
    }
    function onVisible() { if (!o.doc.hidden) watch.start(); else { watch.stop(); if (ta) flush(true); } }
    function onLeave() { if (ta) flush(true); }
    const WH = [['pagehide', onLeave], ['beforeunload', onLeave]];

    const H = [['focusin', onFocus], ['compositionstart', onComposition], ['compositionupdate', onComposition],
      ['compositionend', onComposition], ['keydown', onKeydown], ['beforeinput', onBeforeInput], ['input', onInput],
      ['paste', onPaste], ['visibilitychange', onVisible], ['pointerdown', onPointerdown]];
    function install() {
      if (installed) return;
      installed = true;
      for (const [t, f] of H) o.doc.addEventListener(t, f, true);
      if (W && W.addEventListener) for (const [t, f] of WH) W.addEventListener(t, f, true);
      const t = o.doc.querySelector('.xterm-helper-textarea');
      if (t) { ta = t; prep(t); }
      watch.start();
    }
    function uninstall() {
      if (!installed) return;
      installed = false;
      for (const [t, f] of H) o.doc.removeEventListener(t, f, true);
      if (W && W.removeEventListener) for (const [t, f] of WH) W.removeEventListener(t, f, true);
      watch.stop();
      composing = false; if (ta) flush(true); drop();
      prep(ta || o.doc.querySelector('.xterm-helper-textarea'));
    }
    return {
      install, uninstall, reset, flush,
      external(seq) {
        if (!installed) return;
        const kept = !pendingReset || samePane;
        flush(true); reset();
        if (pendingReset) samePane = kept && samePaneBytes(seq);
        if (typeof seq === 'string' && seq.indexOf('\r') >= 0) crSent();
        watch.kick();
      },
      debug: () => ({ path: cur.path, why: cur.why, sent, value: ta && ta.value, composing, held, stuck, state: watch.state() }),
    };
  }

  const g = typeof window !== 'undefined' ? window : globalThis;
  g.__ttImeShim = { createImeShim, _pure: { imeDiff, imeBytes, inputPath, paneWatch, ATTRS, IDLE_MS, BURST_MS, STALE_MS, SETTLE_MS, TRIM_AT, SEND_RETRIES } };
})();
