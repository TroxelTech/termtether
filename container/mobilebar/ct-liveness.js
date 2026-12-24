(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  let P = window.__ttCtParts;
  const wd = Object.getOwnPropertyDescriptor(window, '__ttCtParts');
  const proto = P && Object.getPrototypeOf(P);
  const plain = !!P && (proto === null || Object.getPrototypeOf(proto) === null);
  const locked = !!(wd && wd.writable === false && wd.configurable === false && plain);
  if (!locked) {
    if (wd && wd.writable === false && wd.configurable === false) throw new Error('ct parts refused');
    P = {};
    Object.defineProperty(window, '__ttCtParts', { value: P, writable: false, configurable: false, enumerable: false });
  }
  const next = (_ct) => {
    const { _ctrl, _failQFlush, _perfNow, conn } = _ct;
    {
      const HEARTBEAT_MS = 5000;
      const nextDelay = function nextDelay(n, rand) {
        const base = Math.round(Number(n));
        if (!Number.isFinite(base)) return 0;
        const bare = base > 0 ? base : 0;
        if (typeof rand !== 'number' || !Number.isFinite(rand) || rand < 0 || rand >= 1) return bare;
        const jittered = Math.round(bare + (rand - 0.5) * 500);
        const lo = bare > 250 ? bare - 250 : 0;
        const hi = bare + 250;
        if (jittered < lo) return lo;
        if (jittered > hi) return hi;
        return jittered;
      };
      const beatStep = function beatStep(state, o) {
        const hidden = !!(o && o.hidden);
        const up = !!(o && o.up);
        if (hidden || !up) { state.misses = 0; state.pending = false; return 'idle'; }
        const alive = !!(state.heard || (o && o.buffered));
        if (!state.heardPong) { state.heard = false; return 'ping'; }
        if (alive) { state.heard = false; state.misses = 0; state.pending = false; return 'idle'; }
        if (!state.pending) { state.pending = true; return 'ping'; }
        state.misses = (state.misses | 0) + 1;
        if (state.misses >= 2) return 'dead';
        return 'ping';
      };
      const bufferAlive = function bufferAlive(prev, bufBefore) {
        return prev != null && bufBefore != null && bufBefore !== prev;
      };
      const applyBeat = function applyBeat(state, env) {
        const buf = env ? env.buf : null;
        if (env && env.rx != null) { if (state.rx != null && env.rx !== state.rx) state.heard = true; state.rx = env.rx; }
        const buffered = bufferAlive(state.buf, buf);
        const action = beatStep(state, { hidden: !!(env && env.hidden), up: !!(env && env.up), buffered });
        if (action === 'ping') {
          let after = buf;
          try { if (env && env.queue) after = env.queue(); } catch (e) {}
          if (after != null) state.buf = after;
          if (env && typeof env.now === 'number' && Number.isFinite(env.now)) state.pingAt = env.now;
        } else if (buf != null) state.buf = buf;
        return action;
      };
      function noteBeatPong(state, now) {
        const at = state && typeof state.pingAt === 'number' ? state.pingAt : null;
        if (state) state.pingAt = undefined;
        if (typeof at === 'number' && typeof now === 'number' && now >= at && now - at <= 60000) {
          state.beatMs = now - at;
          return now - at;
        }
        return null;
      }
      const WAKE_PING_MS = 1500;
      const wakeProbe = function wakeProbe(state, event) {
        if (!state || typeof state !== 'object') return 'idle';
        if (event === 'hidden') {
          if (state.phase === 'wait') { state.held = true; return 'idle'; }
          state.phase = 'idle';
          state.held = false;
          return 'idle';
        }
        if (event === 'visible') {
          if (state.phase === 'wait') { state.held = false; return 'hold'; }
          if (state.phase === 'live' || state.phase === 'dead') return 'hold';
          state.phase = 'wait';
          state.held = false;
          return 'ping';
        }
        if (event === 'pong') {
          if (state.phase !== 'wait') return 'idle';
          state.phase = 'live';
          state.held = false;
          return 'live';
        }
        if (event === 'timeout') {
          if (state.phase !== 'wait') return 'idle';
          if (state.held) { state.phase = 'idle'; state.held = false; return 'idle'; }
          state.phase = 'dead';
          return 'dead';
        }
        return 'idle';
      };
      class _CtLiveness {
        _armLiveness(pc, dc) {
          if (this._disarmLiveness) { try { this._disarmLiveness(); } catch (e) {} }
          let beatProbe = null;
          if (typeof applyBeat === 'function') {
            try { clearInterval(this._beatTimer); } catch (e) {}
            this._beat = { misses: 0, heardPong: false, heard: false, pending: false };
            try { _ctrl.beat = this._beat; } catch (e) {}
            beatProbe = () => {
              const beat = this._beat, dcCtrl = _ctrl.dc;
              if (!beat || beat.heardPong || beat.probedOn === dcCtrl || !dcCtrl || dcCtrl.readyState !== 'open') return;
              try { dcCtrl.send(JSON.stringify({ type: 'ping' })); beat.probedOn = dcCtrl; beat.pingAt = _perfNow(); } catch (e) {}
            };
            try { _ctrl.beatProbe = beatProbe; } catch (e) {}
            beatProbe();
            let brkAt = _perfNow();
            try { const Q = window.__ttLinkQ; if (Q && Q.brk) Q.brk.attach(brkAt); } catch (e) {}
            this._beatTimer = setInterval(() => {
              try {
                const beat = this._beat;
                if (!beat) return;
                const hidden = typeof document !== 'undefined' && !!document.hidden && window.__ttLinkMode !== true;
                let up = false;
                try { const s = pc.iceConnectionState; up = s === 'connected' || s === 'completed'; } catch (e) {}
                try {
                  const Q = window.__ttLinkQ;
                  const now = _perfNow();
                  const lagMs = now - brkAt - HEARTBEAT_MS;
                  brkAt = now;
                  const dcCtrl = _ctrl.dc;
                  if (Q && Q.brk) Q.brk.tick({ lagMs, hidden, up: up && !!dcCtrl && dcCtrl.readyState === 'open', pingAge: typeof beat.pingAt === 'number' ? now - beat.pingAt : 0 }, now);
                } catch (e) {}
                let buf = null;
                try {
                  const dcCtrl = _ctrl.dc;
                  buf = dcCtrl && typeof dcCtrl.bufferedAmount === 'number' ? dcCtrl.bufferedAmount : null;
                } catch (e) {}
                const action = applyBeat(beat, {
                  hidden, up, buf, rx: this._rx | 0,
                  now: _perfNow(),
                  queue: () => {
                    const dcCtrl = _ctrl.dc;
                    if (dcCtrl && dcCtrl.readyState === 'open') dcCtrl.send(JSON.stringify({ type: 'ping' }));
                    return dcCtrl && typeof dcCtrl.bufferedAmount === 'number' ? dcCtrl.bufferedAmount : buf;
                  },
                });
                if (action === 'dead') {
                  try { clearInterval(this._beatTimer); } catch (e) {}
                  this._beatTimer = null;
                  this._rtcDead('heartbeat');
                }
              } catch (e) {}
            }, HEARTBEAT_MS);
          }
          const KEEPALIVE_MS = 10 * 60 * 1000;
          const FORE_GRACE_MS = 4000;
          const iceLive = () => dc.readyState === 'open';
          const pageHidden = () => typeof document !== 'undefined' && !!document.hidden && window.__ttLinkMode !== true;
          const appHoldMs = () => {
            try { const h = window.__ttAppHold, v = h && typeof h.ms === 'function' ? h.ms() : 0; return Number.isInteger(v) && v > 0 ? Math.min(v, 30 * 60 * 1000) : 0; } catch (e) { return 0; }
          };
          this._iceRestarts = 0;
          this._armIceGrace = () => {
            clearTimeout(this._iceGrace);
            if (!pageHidden() && !iceLive()) { this._rtcDead('dc-closed'); return; }
            const grace = pageHidden() ? Math.max(KEEPALIVE_MS, appHoldMs()) : FORE_GRACE_MS;
            if (!pageHidden() && (globalThis.__ttContention && globalThis.__ttContention.lost('ice-stall'))) { this._rtcDead('contended'); return; }
            if (!pageHidden()) { try { if (this._wakeHold) this._wakeHold.show(); } catch (e) {} conn('stall', pc.iceConnectionState === 'failed' ? 'ice failed' : 'ice disconnected'); }
            if (!pageHidden()) { try { this._qsLiveStall(); } catch (e) {} }
            if (!pageHidden()) this._raceChallenger(pc);
            this._iceGrace = setTimeout(() => {
              const s = pc.iceConnectionState;
              if (s !== 'disconnected' && s !== 'failed') return;
              if (pageHidden()) {
                this._rtcDead(s === 'failed' ? 'ice-failed' : 'ice-disconnected');
                return;
              }
              if (iceLive() && this._iceRestarts < 1) {
                this._iceRestarts++;
                try { console.log('[termtether/rtc] ICE ' + s + ' after resume — restartIce'); } catch (e) {}
                try { pc.restartIce(); } catch (e) {}
                this._armIceGrace();
                return;
              }
              this._rtcDead(s === 'failed' ? 'ice-failed' : 'ice-disconnected');
            }, grace);
          };
          this._wake = { phase: 'idle', held: false };
          this._wakeTimer = null;
          const WAKE_HOLD_SHOW_MS = 300;
          const holdEnd = (clear) => {
            const h = this._wakeHold;
            if (!h) return;
            this._wakeHold = null;
            try { clearTimeout(h.timer); } catch (e) {}
            if (clear && h.shown && !this._wakeDoubt) { conn('unstall'); if (this._keyGate) this._keyGate.shown = 0; }
          };
          const holdStart = () => {
            holdEnd(false);
            const h = { shown: false, dropped: 0, timer: null };
            const show = () => { if (this._wakeHold === h && !h.shown) { h.shown = true; conn('stall', 'checking the link · typing is not sent'); } };
            h.show = show;
            h.drop = () => { h.dropped++; show(); };
            h.timer = setTimeout(show, WAKE_HOLD_SHOW_MS);
            this._wakeHold = h;
          };
          const noteWake = (event) => {
            try {
              if (typeof wakeProbe !== 'function' || !this._wake) return 'idle';
              if (event === 'pong' && this._wakeDoubt) this._wakeDoubt.heard();
              const v = wakeProbe(this._wake, event);
              if (v === 'live') {
                try { clearTimeout(this._wakeTimer); } catch (e) {}
                this._wakeTimer = null;
                holdEnd(true);
                try { window.__ttRetry.confirmed(); } catch (e) {}
              }
              return v;
            } catch (e) { return 'idle'; }
          };
          try { if (typeof _ctrl !== 'undefined' && _ctrl) _ctrl.wakeNote = noteWake; } catch (e) {}
          const wakeBusy = () => {
            if (this.readyState === 2 || this.readyState === 3) return true;
            try { if (globalThis.__ttContention && globalThis.__ttContention.isHeld()) return true; } catch (e) {}
            try {
              const mbx = globalThis.__ttMultibox;
              if (mbx && typeof mbx.isBg === 'function' && mbx.isBg()) return true;
            } catch (e) {}
            return false;
          };
          const wakeDead = () => {
            if (wakeBusy()) { holdEnd(true); return; }
            let ice = '';
            try { ice = pc.iceConnectionState; } catch (e) { holdEnd(false); return; }
            if (ice === 'disconnected' || ice === 'failed' || ice === 'closed') return;
            wakeDoubt();
            holdEnd(false);
          };
          const WAKE_DOUBT_MS = 8000;
          const wakeDoubt = () => {
            if (this._wakeDoubt) return;
            const rx0 = this._rx | 0;
            let poll = null, deadline = null;
            const stop = () => { try { clearTimeout(poll); clearTimeout(deadline); } catch (e) {} poll = null; deadline = null; };
            const end = () => {
              stop();
              if (this._wakeDoubt === d) this._wakeDoubt = null;
            };
            const raceOpts = { heard: () => (this._rx | 0) !== rx0 || d.kept };
            const d = {
              kept: false,
              paused: false,
              heard: () => {
                if (this._wakeDoubt !== d) return;
                d.kept = true;
                end();
                try { console.log('[termtether/rtc] wake: the link answered late — kept'); } catch (e) {}
                if (this._challenger) this._challenger.abandoned = true;
                conn('unstall');
                if (this._keyGate) this._keyGate.shown = 0;
                try { window.__ttRetry.confirmed(); } catch (e) {}
              },
              pause: () => {
                if (this._wakeDoubt !== d || d.paused) return;
                d.paused = true;
                stop();
                if (this._challenger) this._challenger.abandoned = true;
              },
              resume: () => {
                if (this._wakeDoubt !== d || !d.paused) return;
                d.paused = false;
                if (this._pc !== pc || this.readyState !== 1) { end(); return; }
                if ((this._rx | 0) !== rx0) { d.heard(); return; }
                if (this._challenger) this._challenger.abandoned = false;
                else this._raceChallenger(pc, raceOpts);
                if (!this._challenger) { end(); this._rtcDead('wake'); return; }
                arm();
              },
            };
            this._wakeDoubt = d;
            const tick = () => {
              poll = null;
              if (this._wakeDoubt !== d) return;
              if (this._pc !== pc || this.readyState !== 1) { end(); return; }
              if ((this._rx | 0) !== rx0) { d.heard(); return; }
              if (!this._challenger) { end(); this._rtcDead('wake'); return; }
              poll = setTimeout(tick, 200);
            };
            const expire = () => {
              deadline = null;
              if (this._wakeDoubt !== d) return;
              end();
              if (this._challenger) this._challenger.abandoned = true;
              this._rtcDead('wake');
            };
            const arm = () => { poll = setTimeout(tick, 200); deadline = setTimeout(expire, WAKE_DOUBT_MS); };
            try { console.log('[termtether/rtc] wake: no reply — keeping the link and racing a replacement'); } catch (e) {}
            conn('stall', 'no reply');
            this._raceChallenger(pc, raceOpts);
            if (!this._challenger) { end(); this._rtcDead('wake'); return; }
            d.end = end;
            arm();
          };
          const armWakeTimer = () => {
            try { clearTimeout(this._wakeTimer); } catch (e) {}
            const wakeMs = typeof WAKE_PING_MS === 'number' ? WAKE_PING_MS : 1500;
            this._wakeTimer = setTimeout(() => {
              this._wakeTimer = null;
              if (pageHidden()) { noteWake('hidden'); noteWake('timeout'); return; }
              if ((this._rx | 0) !== (this._wakeRx | 0)) { noteWake('pong'); return; }
              if (wakeBusy()) { this._wake.phase = 'idle'; this._wake.held = false; holdEnd(true); return; }
              if (!this._wakePongOk) { noteWake('pong'); return; }
              if (noteWake('timeout') === 'dead') wakeDead();
              else holdEnd(true);
            }, wakeMs);
          };
          const armWake = () => {
            if (typeof wakeProbe !== 'function' || pageHidden() || wakeBusy() || !iceLive()) return;
            let ice = '';
            try { ice = pc.iceConnectionState; } catch (e) { return; }
            if (ice !== 'connected' && ice !== 'completed') return;
            let dcCtrl = null;
            try { dcCtrl = (typeof _ctrl !== 'undefined' && _ctrl) ? _ctrl.dc : null; } catch (e) { return; }
            if (!dcCtrl || dcCtrl.readyState !== 'open' || typeof dcCtrl.send !== 'function') return;
            const verdict = noteWake('visible');
            if (verdict === 'hold') {
              if (this._wake && this._wake.phase === 'wait' && !this._wakeTimer) { armWakeTimer(); if (this._wakePongOk) holdStart(); }
              return;
            }
            if (verdict !== 'ping') return;
            try { this._wakePongOk = !!(this._beat && this._beat.heardPong); } catch (e) { this._wakePongOk = false; }
            try { this._wakeRx = this._rx | 0; } catch (e) { this._wakeRx = 0; }
            try { dcCtrl.send(JSON.stringify({ type: 'ping' })); }
            catch (e) { this._wake.phase = 'idle'; this._wake.held = false; return; }
            if (this._wakePongOk) holdStart();
            armWakeTimer();
          };
          this._onVis = () => {
            const down = pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed';
            if (pageHidden()) {
              try { noteWake('hidden'); } catch (e) {}
              try { clearTimeout(this._wakeTimer); this._wakeTimer = null; } catch (e) {}
              try { holdEnd(true); } catch (e) {}
              try { if (this._wakeDoubt && this._wakeDoubt.pause) this._wakeDoubt.pause(); } catch (e) {}
              if (down) this._armIceGrace();
              else clearTimeout(this._iceGrace);
              return;
            }
            if (down) this._armIceGrace();
            try { if (this._wakeDoubt && this._wakeDoubt.resume) this._wakeDoubt.resume(); } catch (e) {}
            try { armWake(); } catch (e) {}
          };
          try { document.addEventListener('visibilitychange', this._onVis); } catch (e) {}
          try { document.addEventListener('freeze', this._onVis); } catch (e) {}
          try { document.addEventListener('resume', this._onVis); } catch (e) {}
          pc.oniceconnectionstatechange = () => {
            const s = pc.iceConnectionState;
            if (s === 'connected' || s === 'completed') { clearTimeout(this._iceGrace); this._iceRestarts = 0; if (this._challenger) conn('step', 'resume', 'recovered'); noteWake('pong'); holdEnd(false); if (this._keyGate) this._keyGate.shown = 0; conn('unstall'); _failQFlush(); }
            else if (s === 'disconnected' || s === 'failed') this._armIceGrace();
          };
          const onVis = this._onVis;
          const disarm = () => {
            if (this._disarmLiveness === disarm) this._disarmLiveness = null;
            try { clearTimeout(this._iceGrace); } catch (e) {}
            try { clearInterval(this._beatTimer); this._beatTimer = null; } catch (e) {}
            try { clearTimeout(this._wakeTimer); this._wakeTimer = null; } catch (e) {}
            try { if (this._wakeDoubt && this._wakeDoubt.end) this._wakeDoubt.end(); } catch (e) {}
            try { holdEnd(false); } catch (e) {}
            try { if (typeof _ctrl !== 'undefined' && _ctrl && _ctrl.wakeNote === noteWake) _ctrl.wakeNote = null; } catch (e) {}
            try { if (beatProbe && _ctrl.beatProbe === beatProbe) _ctrl.beatProbe = null; } catch (e) {}
            try { document.removeEventListener('visibilitychange', onVis); } catch (e) {}
            try { document.removeEventListener('freeze', onVis); } catch (e) {}
            try { document.removeEventListener('resume', onVis); } catch (e) {}
            try { pc.oniceconnectionstatechange = null; } catch (e) {}
          };
          this._disarmLiveness = disarm;
          return disarm;
        }
      }
      return { HEARTBEAT_MS, _CtLiveness, nextDelay, noteBeatPong };
    }
  };
  const slot = Object.getOwnPropertyDescriptor(P, 'liveness');
  const same = slot && slot.writable === false && slot.configurable === false && typeof slot.value === 'function' && Function.prototype.toString.call(slot.value) === Function.prototype.toString.call(next);
  if (same) return;
  if (slot && slot.configurable === false) throw new Error('ct parts refused');
  Object.defineProperty(P, 'liveness', { value: next, writable: false, configurable: false, enumerable: true });
})();
