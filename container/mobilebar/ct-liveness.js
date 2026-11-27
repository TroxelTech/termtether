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
        if (!state.heardPong) {
          if (alive) { state.heard = false; return 'idle'; }
          return 'ping';
        }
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
          if (typeof applyBeat === 'function') {
            try { clearInterval(this._beatTimer); } catch (e) {}
            this._beat = { misses: 0, heardPong: false, heard: false, pending: false };
            try { _ctrl.beat = this._beat; } catch (e) {}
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
          this._iceRestarts = 0;
          this._armIceGrace = () => {
            clearTimeout(this._iceGrace);
            if (!pageHidden() && !iceLive()) { this._rtcDead('dc-closed'); return; }
            const grace = pageHidden() ? KEEPALIVE_MS : FORE_GRACE_MS;
            if (!pageHidden() && (globalThis.__ttContention && globalThis.__ttContention.lost('ice-stall'))) { this._rtcDead('contended'); return; }
            if (!pageHidden()) conn('stall', pc.iceConnectionState === 'failed' ? 'ice failed' : 'ice disconnected');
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
          const noteWake = (event) => {
            try {
              if (typeof wakeProbe !== 'function' || !this._wake) return 'idle';
              const v = wakeProbe(this._wake, event);
              if (v === 'live') { try { clearTimeout(this._wakeTimer); } catch (e) {} this._wakeTimer = null; }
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
            if (wakeBusy()) return;
            let ice = '';
            try { ice = pc.iceConnectionState; } catch (e) { return; }
            if (ice === 'disconnected' || ice === 'failed' || ice === 'closed') return;
            this._rtcDead('wake');
          };
          const armWakeTimer = () => {
            try { clearTimeout(this._wakeTimer); } catch (e) {}
            const wakeMs = typeof WAKE_PING_MS === 'number' ? WAKE_PING_MS : 1500;
            this._wakeTimer = setTimeout(() => {
              this._wakeTimer = null;
              if (pageHidden()) { noteWake('hidden'); noteWake('timeout'); return; }
              if ((this._rx | 0) !== (this._wakeRx | 0)) { noteWake('pong'); return; }
              if (wakeBusy()) { this._wake.phase = 'idle'; this._wake.held = false; return; }
              if (!this._wakePongOk) { noteWake('pong'); return; }
              if (noteWake('timeout') === 'dead') wakeDead();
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
              if (this._wake && this._wake.phase === 'wait' && !this._wakeTimer) armWakeTimer();
              return;
            }
            if (verdict !== 'ping') return;
            try { this._wakePongOk = !!(this._beat && this._beat.heardPong); } catch (e) { this._wakePongOk = false; }
            try { this._wakeRx = this._rx | 0; } catch (e) { this._wakeRx = 0; }
            try { dcCtrl.send(JSON.stringify({ type: 'ping' })); }
            catch (e) { this._wake.phase = 'idle'; this._wake.held = false; return; }
            armWakeTimer();
          };
          this._onVis = () => {
            const down = pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed';
            if (pageHidden()) {
              try { noteWake('hidden'); } catch (e) {}
              try { clearTimeout(this._wakeTimer); this._wakeTimer = null; } catch (e) {}
              if (down) this._armIceGrace();
              else clearTimeout(this._iceGrace);
              return;
            }
            if (down) this._armIceGrace();
            try { armWake(); } catch (e) {}
          };
          try { document.addEventListener('visibilitychange', this._onVis); } catch (e) {}
          try { document.addEventListener('freeze', this._onVis); } catch (e) {}
          try { document.addEventListener('resume', this._onVis); } catch (e) {}
          pc.oniceconnectionstatechange = () => {
            const s = pc.iceConnectionState;
            if (s === 'connected' || s === 'completed') { clearTimeout(this._iceGrace); this._iceRestarts = 0; if (this._challenger) conn('step', 'resume', 'recovered'); noteWake('pong'); conn('unstall'); _failQFlush(); }
            else if (s === 'disconnected' || s === 'failed') this._armIceGrace();
          };
          const onVis = this._onVis;
          const disarm = () => {
            if (this._disarmLiveness === disarm) this._disarmLiveness = null;
            try { clearTimeout(this._iceGrace); } catch (e) {}
            try { clearInterval(this._beatTimer); this._beatTimer = null; } catch (e) {}
            try { clearTimeout(this._wakeTimer); this._wakeTimer = null; } catch (e) {}
            try { if (typeof _ctrl !== 'undefined' && _ctrl && _ctrl.wakeNote === noteWake) _ctrl.wakeNote = null; } catch (e) {}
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
