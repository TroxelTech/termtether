(function () {
  'use strict';
  const ANSWER_MS = 20000;
  const STOP_MS = 4000;
  const GATHER_MS = 2500;
  const TONE_GAP_MS = 150;
  const WAIT_REPLY_MS = 16 * 60 * 1000;
  const sayMs = (text) => Math.min(5 * 60 * 1000, 4000 + 120 * String(text).length);

  function micError(e) {
    const n = (e && e.name) || '';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Microphone blocked: allow TermTether to use the microphone, then tap 🎙 again';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No microphone found on this device';
    if (n === 'NotReadableError') return 'The microphone is in use by another app';
    return 'Could not open the microphone';
  }

  function createVoiceCall(env) {
    let st = 'idle';
    let pc = null, stream = null, audio = null, btn = null, timer = null, gen = 0;
    let menu = false, agent = '', turn = 'off', heard = false, muted = false, pressed = false;
    let opts = { hold: false, say: false, auto: false, pauseMs: 1300 };
    let onChange = null, quiet = false;
    const listeners = new Set();
    let turnT = null;
    const link = () => { try { return env.link(); } catch (e) { return null; } };
    let toaster = null;
    const toast = (msg, ms) => { try { (toaster || env.toast)(msg, ms); } catch (e) {} };
    const paint = () => {
      if (!btn) return;
      try {
        const on = st !== 'idle';
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.style.background = st === 'live' ? '#b3261e' : (on ? '#6b5300' : '');
      } catch (e) {}
    };
    const set = (s) => { st = s; paint(); changed(); };
    function changed() {
      const v = viewState();
      if (onChange) { try { onChange(v); } catch (e) {} }
      listeners.forEach((fn) => { try { fn(v); } catch (e) {} });
    }
    function viewState() { return { st, agent, menu, turn, heard, muted, pressed, listening: micOpen(), opts: Object.assign({}, opts) }; }
    const autoOn = () => opts.auto && !opts.hold && agent !== 'codex';
    const sayOn = () => opts.say && agent !== 'codex';
    function gate() {
      const t = stream && stream.getAudioTracks && stream.getAudioTracks()[0];
      if (!t) return;
      let on = true;
      if (menu) {
        if (agent === 'codex') on = opts.hold ? pressed : !muted;
        else on = turn === 'arming' || turn === 'on' || turn === 'sending';
      }
      try { t.enabled = on; } catch (e) {}
    }
    function micOpen() {
      if (st !== 'live') return false;
      if (!menu) return true;
      return agent === 'codex' ? (opts.hold ? pressed : !muted) : turn === 'on' || (opts.hold && pressed);
    }
    function setTurn(t) { turn = t; env.clearTimeout(turnT); turnT = null; gate(); changed(); }
    function hush() { try { env.stopSpeaking(); } catch (e) {} try { env.stopTone(); } catch (e) {} }

    function cleanup() {
      gen++;
      env.clearTimeout(timer); timer = null;
      env.clearTimeout(turnT); turnT = null;
      if (pc) { try { pc.close(); } catch (e) {} pc = null; }
      if (stream) { for (const t of stream.getTracks()) { try { t.stop(); } catch (e) {} } stream = null; }
      if (audio) { try { audio.pause(); } catch (e) {} try { audio.srcObject = null; } catch (e) {} audio = null; }
      hush();
      turn = 'off'; heard = false; pressed = false; muted = false; agent = '';
      set('idle');
      if (menu) { menu = false; changed(); }
    }

    function gathered(p) {
      return new Promise((res) => {
        if (p.iceGatheringState === 'complete') { res(); return; }
        const t = env.setTimeout(res, GATHER_MS);
        p.onicegatheringstatechange = () => { if (p.iceGatheringState === 'complete') { env.clearTimeout(t); res(); } };
      });
    }

    async function start(o) {
      const l = link();
      if (!l || typeof l.send !== 'function') { toast('Voice needs the direct connection to the box'); return; }
      if (!env.mediaDevices || typeof env.mediaDevices.getUserMedia !== 'function') { toast('This browser cannot use the microphone here'); return; }
      if (!o.cid) { toast('Voice: this window has no terminal yet'); return; }
      const my = ++gen;
      set('starting');
      audio = env.makeAudio();
      try {
        stream = await env.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      } catch (e) { if (my === gen) { cleanup(); toast(micError(e), 6000); } return; }
      if (my !== gen) { for (const t of stream.getTracks()) { try { t.stop(); } catch (e) {} } return; }
      const cands = [];
      pc = new env.RTCPeerConnection({ iceServers: l.iceServers(), bundlePolicy: 'max-bundle' });
      const p = pc;
      gate();
      p.addTransceiver(stream.getAudioTracks()[0], { direction: 'sendrecv', streams: [stream] });
      p.ontrack = (e) => {
        try { audio.srcObject = (e.streams && e.streams[0]) || new env.MediaStream([e.track]); const r = audio.play(); if (r && r.catch) r.catch(() => {}); } catch (er) {}
      };
      p.onicecandidate = (e) => { if (e.candidate) cands.push({ candidate: e.candidate.candidate, mid: e.candidate.sdpMid || '' }); };
      p.onconnectionstatechange = () => {
        if (p !== pc) return;
        if (p.connectionState === 'failed' || p.connectionState === 'closed') { toast('Voice connection lost'); cleanup(); }
      };
      await p.setLocalDescription(await p.createOffer());
      await gathered(p);
      if (my !== gen || p !== pc) return;
      const offer = { type: 'voice', op: 'offer', sdp: p.localDescription.sdp, candidates: cands, cid: String(o.cid) };
      if (menu) Object.assign(offer, turnOpts(), { menu: true, rec: false });
      const sent = l.send(offer);
      if (!sent) { cleanup(); toast('Voice: no connection to the box right now'); return; }
      set('offering');
      timer = env.setTimeout(() => {
        if (my !== gen || (st !== 'offering' && st !== 'answered')) return;
        toast('Voice: the box did not connect the audio');
        stop();
      }, ANSWER_MS);
    }

    function stop() {
      if (st === 'idle') return;
      if (st === 'starting') { cleanup(); return; }
      if (st === 'stopping') return;
      const l = link();
      const sent = !!(l && l.send({ type: 'voice', op: 'stop' }));
      if (!sent) { cleanup(); return; }
      set('stopping');
      env.clearTimeout(timer);
      const my = gen;
      timer = env.setTimeout(() => { if (my === gen) cleanup(); }, STOP_MS);
    }

    function onFrame(m) {
      if (!m || m.type !== 'voice') return;
      if (m.op === 'answer') {
        if (!pc || st !== 'offering' || typeof m.sdp !== 'string') return;
        const p = pc;
        set('answered');
        p.setRemoteDescription({ type: 'answer', sdp: m.sdp })
          .then(() => Promise.all((Array.isArray(m.candidates) ? m.candidates : []).map((c) => p.addIceCandidate({ candidate: String(c.candidate || ''), sdpMid: String(c.mid || '') }).catch(() => {}))))
          .catch(() => { if (p === pc) { toast('Voice: the box\'s answer did not apply'); stop(); } });
        return;
      }
      if (m.op === 'live') {
        if (!pc) return;
        env.clearTimeout(timer); timer = null;
        agent = m.agent === 'codex' ? 'codex' : 'claude';
        set('live');
        if (menu) {
          if (quiet && agent === 'codex') muted = true;
          gate();
          if (m.hint) toast(String(m.hint).slice(0, 240), 8000);
          if (agent === 'claude' && !opts.hold && !quiet) listen();
          return;
        }
        toast(m.agent === 'codex' ? '🎙 Talking to Codex — tap 🎙 to end' : '🎙 Dictating to Claude — tap 🎙 to send', 4000);
        if (m.hint) toast(String(m.hint).slice(0, 240), 8000);
        return;
      }
      if (m.op === 'rec' && menu) { onRec(m); return; }
      if (m.op === 'heard' && menu) { if (turn === 'on' && !heard) { heard = true; changed(); } return; }
      if (m.op === 'reply' && menu) { onReply(m); return; }
      if (m.op === 'error') { toast('Voice: ' + String(m.hint || m.why || 'failed').slice(0, 240), 6000); cleanup(); return; }
      if (m.op === 'ended') { cleanup(); }
    }

    const turnOpts = () => ({ say: sayOn(), auto: autoOn(), pauseMs: opts.pauseMs });
    function sendRec(on) {
      const l = link();
      return !!(l && l.send(Object.assign({ type: 'voice', op: 'rec', on }, turnOpts())));
    }
    function listen() {
      if (st !== 'live' || agent !== 'claude') return;
      hush();
      heard = false;
      const my = gen;
      const go = () => {
        if (my !== gen || st !== 'live' || turn !== 'tone') return;
        setTurn('arming');
        if (!sendRec(true)) { setTurn('off'); toast('Voice: no connection to the box right now'); }
      };
      setTurn('tone');
      if (!autoOn()) { go(); return; }
      let once = false;
      const after = () => { if (once) return; once = true; env.setTimeout(go, TONE_GAP_MS); };
      try { env.tone(after); } catch (e) { after(); }
    }
    function send() {
      if (turn !== 'arming' && turn !== 'on') return;
      setTurn('sending');
      if (!sendRec(false)) { setTurn('off'); toast('Voice: no connection to the box right now'); }
    }
    function onRec(m) {
      if (agent !== 'claude') return;
      if (m.on === true) { if (turn === 'arming') setTurn('on'); return; }
      if (m.why === 'not-listening') { setTurn('off'); toast('Claude did not start listening: check /voice is on in tap mode', 6000); return; }
      if (m.why === 'idle') { setTurn('off'); toast('Stopped listening: nothing heard for a minute', 5000); return; }
      if (m.sent && sayOn()) {
        setTurn('waiting');
        const my = gen;
        turnT = env.setTimeout(() => { if (my === gen && turn === 'waiting') { setTurn('off'); toast('Voice: no reply to read', 4000); } }, WAIT_REPLY_MS);
        return;
      }
      if (turn === 'arming' || turn === 'on' || turn === 'sending') setTurn('off');
    }
    function onReply(m) {
      if (turn !== 'waiting') return;
      if (!m.ok) {
        setTurn('off');
        toast(m.why === 'not-sent' ? 'Voice: nothing was sent' : m.why === 'no-transcript' ? 'Voice: cannot read this Claude\'s replies' : 'Voice: no reply to read', 4000);
        return;
      }
      const next = () => { if (st === 'live' && turn === 'speaking') { if (autoOn()) listen(); else setTurn('off'); } };
      if (!sayOn() || !m.text) { setTurn('speaking'); next(); return; }
      setTurn('speaking');
      const my = gen;
      let once = false;
      const done = () => { if (once || my !== gen) return; once = true; next(); };
      const text = String(m.text).slice(0, 4000);
      try { env.speak(text, done); } catch (e) { done(); }
      if (!once) turnT = env.setTimeout(() => { if (!once) { hush(); done(); } }, sayMs(text));
    }

    return {
      open(o) {
        if (st !== 'idle') {
          menu = true;
          if (o && o.opts) opts = Object.assign(opts, o.opts);
          if (o && o.onChange) onChange = o.onChange;
          if (o && typeof o.toast === 'function') toaster = o.toast;
          changed();
          return;
        }
        menu = true; agent = ''; turn = 'off'; heard = false; muted = false; pressed = false;
        quiet = !!(o && o.quiet);
        if (o && o.opts) opts = Object.assign(opts, o.opts);
        onChange = (o && o.onChange) || null;
        if (o && typeof o.toast === 'function') toaster = o.toast;
        changed();
        start(o || {}).then(() => { if (st === 'idle' && menu) { menu = false; changed(); } })
          .catch(() => { cleanup(); toast('Voice could not start'); });
      },
      setOpts(o) {
        Object.assign(opts, o || {});
        if (!sayOn() && turn === 'speaking') { hush(); setTurn('off'); }
        if (!sayOn() && turn === 'waiting') setTurn('off');
        gate(); changed();
      },
      tap() {
        if (st !== 'live') return;
        if (agent === 'codex') { muted = !muted; gate(); changed(); return; }
        if (turn === 'speaking' || turn === 'tone') { hush(); setTurn('off'); if (autoOn()) listen(); return; }
        if (turn === 'arming' || turn === 'on') { send(); return; }
        if (turn === 'sending') return;
        listen();
      },
      press() {
        if (st !== 'live') return;
        pressed = true;
        if (agent === 'codex') { gate(); changed(); return; }
        hush();
        if (turn === 'arming' || turn === 'on' || turn === 'sending') { changed(); return; }
        heard = false;
        setTurn('arming');
        if (!sendRec(true)) { setTurn('off'); toast('Voice: no connection to the box right now'); }
      },
      release() {
        if (!pressed) return;
        pressed = false;
        if (agent === 'codex') { gate(); changed(); return; }
        send();
        changed();
      },
      hush() { if (turn === 'speaking' || turn === 'tone') { hush(); setTurn('off'); } },
      exit() { hush(); if (st === 'idle') { if (menu) { menu = false; changed(); } return; } stop(); },
      view: viewState,
      subscribe(fn) {
        if (typeof fn !== 'function') return () => {};
        listeners.add(fn);
        try { fn(viewState()); } catch (e) {}
        return () => { listeners.delete(fn); };
      },
      toggle(b, opts) {
        if (b) btn = b;
        if (opts && typeof opts.toast === 'function') toaster = opts.toast;
        if (st === 'idle') start(opts || {}).catch(() => { cleanup(); toast('Voice could not start'); });
        else stop();
      },
      onFrame, stop: () => stop(),
      state: () => st,
    };
  }

  const g = (typeof window !== 'undefined') ? window : globalThis;
  const nav = g.navigator || {};

  let actx = null, toneT = null, toneDone = null;
  function tone(done) {
    stopTone();
    toneDone = done;
    const fin = () => { const d = toneDone; toneDone = null; g.clearTimeout(toneT); toneT = null; if (d) d(); };
    try {
      const AC = g.AudioContext || g.webkitAudioContext;
      if (!AC) { fin(); return; }
      if (!actx) actx = new AC();
      if (actx.resume) actx.resume().catch(() => {});
      const t0 = actx.currentTime + 0.02;
      [[660, 0], [990, 0.16]].forEach(([f, at]) => {
        const o = actx.createOscillator(), gn = actx.createGain();
        o.frequency.value = f; o.type = 'sine';
        gn.gain.setValueAtTime(0.0001, t0 + at);
        gn.gain.exponentialRampToValueAtTime(0.25, t0 + at + 0.02);
        gn.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.12);
        o.connect(gn); gn.connect(actx.destination);
        o.start(t0 + at); o.stop(t0 + at + 0.14);
      });
      toneT = g.setTimeout(fin, 340);
    } catch (e) { fin(); }
  }
  function stopTone() { toneDone = null; if (toneT) { g.clearTimeout(toneT); toneT = null; } }

  let sayDone = null, sayN = 0;
  const finishSay = () => { const d = sayDone; sayDone = null; if (d) d(); };
  function nativeSpeech() { const b = g.ttSpeech; return b && typeof b.postMessage === 'function' ? b : null; }
  function sayText(text, done) {
    stopSpeaking();
    sayDone = done;
    const id = 'r' + (++sayN);
    const b = nativeSpeech();
    if (b) {
      try {
        b.onmessage = (ev) => { let m = null; try { m = JSON.parse(String(ev && ev.data)); } catch (e) {} if (m && m.id === id && (m.ev === 'done' || m.ev === 'error')) finishSay(); };
        b.postMessage(JSON.stringify({ op: 'speak', id, text }));
        return;
      } catch (e) {}
    }
    try {
      const synth = g.speechSynthesis;
      if (!synth || typeof g.SpeechSynthesisUtterance !== 'function') { finishSay(); return; }
      const u = new g.SpeechSynthesisUtterance(text);
      u.rate = 1.0;
      u.onend = () => { if (sayDone === done) finishSay(); };
      u.onerror = () => { if (sayDone === done) finishSay(); };
      synth.speak(u);
    } catch (e) { finishSay(); }
  }
  function stopSpeaking() {
    sayDone = null;
    const b = nativeSpeech();
    if (b) { try { b.postMessage(JSON.stringify({ op: 'stop' })); } catch (e) {} }
    try { if (g.speechSynthesis) g.speechSynthesis.cancel(); } catch (e) {}
  }
  function prime() {
    try { const AC = g.AudioContext || g.webkitAudioContext; if (AC && !actx) actx = new AC(); if (actx && actx.resume) actx.resume().catch(() => {}); } catch (e) {}
    try { if (!nativeSpeech() && g.speechSynthesis && g.SpeechSynthesisUtterance) { const u = new g.SpeechSynthesisUtterance(' '); u.volume = 0; g.speechSynthesis.speak(u); } } catch (e) {}
  }
  function speakNow(text, done) {
    const s = g.__ttSpeak;
    if (s && typeof s.speak === 'function') { s.speak(text, done); return; }
    sayText(text, done);
  }
  function stopNow() {
    const s = g.__ttSpeak;
    if (s && typeof s.stop === 'function') { s.stop(); return; }
    stopSpeaking();
  }
  g.__ttVoiceCall = createVoiceCall({
    link: () => g.__ttVoiceLink,
    mediaDevices: nav.mediaDevices,
    RTCPeerConnection: g.RTCPeerConnection,
    MediaStream: g.MediaStream,
    makeAudio: () => { const a = new g.Audio(); a.autoplay = true; return a; },
    toast: () => {},
    tone: (done) => tone(done),
    stopTone: () => stopTone(),
    speak: (text, done) => speakNow(text, done),
    stopSpeaking: () => stopNow(),
    setTimeout: (f, ms) => g.setTimeout(f, ms),
    clearTimeout: (t) => g.clearTimeout(t),
  });
  g.__ttVoiceCall._speak = speakNow;
  g.__ttVoiceCall._create = createVoiceCall;
  g.__ttVoiceCall.prime = prime;
})();
