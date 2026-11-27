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
    const { HEARTBEAT_MS, _churnReport, _iceRelayOnly, _perfNow, _pubV4, _ttNet, _ttPlatform, conn } = _ct;
    {
      class _CtQSwitch {
        _qs() {
          try { return window.__ttQSwitch || null; } catch (e) { return null; }
        }
        _qsLiveStall() {
          try {
            if (this._challenger) return;
            const q = this._qs();
            if (!q) return;
            const action = q.noteStall(Date.now());
            if (action) { const p = this._qsRun(action); if (p && p.catch) p.catch(() => {}); }
          } catch (e) {}
        }
        _qsPaint() {
          try {
            const q = this._qs();
            conn('qswitch', q && q.notice ? q.notice() : '');
          } catch (e) {}
        }
        _qsBeacon() {
          try {
            const q = this._qs();
            const b = q && q.beacon ? q.beacon() : null;
            if (!b || (b.qswitch !== 'relay' && b.qswitch !== 'direct')) return;
            fetch('/__termtether/rtc/diag', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ phase: 'qswitch', dev: _ttPlatform(), net: _ttNet(), churn: _churnReport(), qswitch: b.qswitch, qreason: b.qreason }) });
          } catch (e) {}
        }
        _qsStopAlt() {
          try { clearInterval(this._qsAltTimer); } catch (e) {}
          this._qsAltTimer = null;
          this._qsAltBeat = null;
        }
        _qsDrop() {
          if (!this._qsBusy && !this._qsWon && !this._qsAltTimer && !this._qsPending) return false;
          this._qsStopAlt();
          const won = this._qsWon;
          this._qsWon = null;
          this._qsBusy = false;
          this._qsPending = null;
          this._qsRunSeq = (this._qsRunSeq | 0) + 1;
          this._qsIce = null;
          this._qsWait = 0;
          this._qsQuiet = false;
          if (won && won.pc) { try { this._abandonPeer(won.pc, null, won.ctrl, true); } catch (e) {} }
          return true;
        }
        _qsAbort() {
          if (!this._qsDrop()) return;
          try { const q = this._qs(); if (q && q.cancel) q.cancel(); } catch (e) {}
        }
        _qsSettled() {
          const action = this._qsPending;
          this._qsPending = null;
          if (!action) return;
          const p = this._qsRun(action);
          if (p && p.catch) p.catch(() => {});
        }
        _qsLive(kind) {
          if (_ct._qsSock !== this || this.readyState !== 1) return;
          if (this._qsBusy || this._qsWon || this._qsPending) return;
          const q = this._qs();
          if (!q || !q.liveIs) return;
          const before = q.notice ? q.notice() : '';
          const action = q.liveIs(kind, Date.now());
          if ((q.notice ? q.notice() : '') !== before) this._qsPaint();
          if (action && action.type === 'race-relay') {
            const p = this._qsRun(action);
            if (p && p.catch) p.catch(() => {});
          }
        }
        _qsDone(v) {
          this._qsStopAlt();
          const won = this._qsWon;
          this._qsWon = null;
          this._qsBusy = false;
          if (v && v.type === 'promote' && won && won.pc && this.readyState === 1) this._promoteChallenger(won);
          else if (won && won.pc) { try { this._abandonPeer(won.pc, null, won.ctrl, true); } catch (e) {} }
          this._qsPaint();
          this._qsBeacon();
        }
        async _qsSrflx(ip) {
          if (!ip || ip === this._qsIp) return;
          if (typeof _pubV4 !== 'function' || !_pubV4(ip)) return;
          const seq = (this._qsSeq = (this._qsSeq | 0) + 1);
          this._qsIp = ip;
          try {
            const q = this._qs();
            if (!q || typeof q.hash !== 'function') return;
            const type = (_ttNet() || {}).type || '';
            const key = await q.hash(ip, type);
            if (seq !== this._qsSeq || !key) return;
            const action = q.noteNet(key, type, Date.now());
            this._qsPaint();
            if (action) this._qsDrop();
            if (action && (action.type === 'race-relay' || action.type === 'race-direct' || action.type === 'race-tcp')) {
              if (!this._settled || this.readyState !== 1) { this._qsPending = action; return; }
              const p = this._qsRun(action);
              if (p && p.catch) p.catch(() => {});
            }
          } catch (e) {}
        }
        _qsRetype() {
          const ip = this._qsIp;
          if (!ip) return;
          this._qsIp = '';
          const p = this._qsSrflx(ip);
          if (p && p.catch) p.catch(() => {});
        }
        async _qsRun(action) {
          const q = this._qs();
          const bail = (how) => {
            this._qsIce = null;
            this._qsWait = 0;
            this._qsQuiet = false;
            this._qsBusy = false;
            try {
              if (!q) return;
              if (how === 'hold') q.hold(Date.now());
              else if (how === 'fail') q.raceFailed(Date.now());
              else if (q.cancel) q.cancel();
            } catch (e) {}
          };
          if (!action || !q) return;
          if (this._qsBusy || this._challenger || !this._settled || this.readyState !== 1) { bail('cancel'); return; }
          if (typeof document !== 'undefined' && document.hidden) { bail('cancel'); return; }
          try { if (globalThis.__ttContention && globalThis.__ttContention.isHeld()) { bail('cancel'); return; } } catch (e) {}
          if (action.type === 'race-relay' && typeof _iceRelayOnly === 'function' && _iceRelayOnly()) {
            bail('cancel');
            try { if (q.liveIs) q.liveIs('relay'); } catch (e) {}
            return;
          }
          const base = this._qsBase || (this._pc && this._pc.getConfiguration ? this._pc.getConfiguration() : null);
          if (!base || !(base.iceServers || []).length) { bail('hold'); this._qsPaint(); return; }
          let proto = action.proto || 'udp';
          let ice = null;
          if (action.type === 'race-direct') {
            ice = { iceServers: base.iceServers };
          } else if (action.type === 'race-tcp') {
            let plan = null;
            try { plan = q.plan(base); } catch (e) {}
            if (plan && plan.offered443) proto = 'tcp443';
            else if (plan && plan.tlsUrls && plan.tlsUrls.length) proto = 'tcptls';
            else {
              try { q.noTcp(); } catch (e) {}
              this._qsPaint();
              this._qsBeacon();
              return;
            }
            try { ice = q.iceFor(base, proto); } catch (e) { ice = null; }
          } else {
            try { ice = q.iceFor(base, proto); } catch (e) { ice = null; }
          }
          if (!ice) { bail('hold'); this._qsPaint(); return; }
          this._qsBusy = true;
          const run = (this._qsRunSeq = (this._qsRunSeq | 0) + 1);
          this._qsIce = ice;
          this._qsWait = 20000;
          this._qsQuiet = true;
          let won = null;
          try { won = await this._startChallenger(); }
          catch (e) {
            if (run !== this._qsRunSeq) return;
            this._qsBusy = false;
            try { q.raceFailed(Date.now()); } catch (e2) {}
            this._qsPaint();
            this._qsBeacon();
            return;
          }
          if (!won || !won.pc || this.readyState !== 1 || this._qsBusy !== true || run !== this._qsRunSeq) {
            if (won && won.pc) { try { this._abandonPeer(won.pc, null, won.ctrl, true); } catch (e) {} }
            if (this._qsBusy && run === this._qsRunSeq) {
              this._qsBusy = false;
              try { q.raceFailed(Date.now()); } catch (e) {}
              this._qsPaint();
              this._qsBeacon();
            }
            return;
          }
          this._qsWon = won;
          if (q.immediate && q.immediate(action)) {
            try { q.adopt(action.reason || 'remembered', proto); } catch (e) {}
            this._qsDone({ type: 'promote', qswitch: 'relay', reason: action.reason || 'remembered', proto: proto });
            return;
          }
          const sock = this;
          const measuredPeer = won.pc;
          const same = () => _ct._qsSock === sock && sock.readyState === 1 && !!(sock._qsWon && sock._qsWon.pc === measuredPeer);
          try { q.bind((v) => { if (same()) sock._qsDone(v); }); } catch (e) {}
          try {
            q.beginCompare(Date.now(), {
              proto: proto,
              alt: action.alt === 'direct' ? 'direct' : 'relay',
              measured: {
                same: same,
                stale: () => {
                  if (sock._qsWon && sock._qsWon.pc === measuredPeer) { try { sock._qsAbort(); } catch (e) {} }
                  else { try { sock._abandonPeer(measuredPeer, null, won.ctrl, true); } catch (e) {} }
                },
              },
            });
          } catch (e) {}
          const ctrl = won.ctrl;
          const self = this;
          this._qsAltTimer = setInterval(() => {
            try {
              if (!ctrl || ctrl.readyState !== 'open') return;
              self._qsAltBeat = { pingAt: (typeof _perfNow === 'function' ? _perfNow() : Date.now()) };
              ctrl.send(JSON.stringify({ type: 'ping' }));
            } catch (e) {}
          }, HEARTBEAT_MS);
          try {
            won.pc.oniceconnectionstatechange = () => {
              try {
                const s = won.pc.iceConnectionState;
                if ((s === 'disconnected' || s === 'failed') && q.noteAltStall) q.noteAltStall(Date.now());
              } catch (e) {}
            };
          } catch (e) {}
        }
      }
      return { _CtQSwitch };
    }
  };
  const slot = Object.getOwnPropertyDescriptor(P, 'qswitch');
  const same = slot && slot.writable === false && slot.configurable === false && typeof slot.value === 'function' && Function.prototype.toString.call(slot.value) === Function.prototype.toString.call(next);
  if (same) return;
  if (slot && slot.configurable === false) throw new Error('ct parts refused');
  Object.defineProperty(P, 'qswitch', { value: next, writable: false, configurable: false, enumerable: true });
})();
