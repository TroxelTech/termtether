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
    const { _CT_SLOW_MS, _tun, ttHandle, conn } = _ct;
    {
      function _tunFold(t, outcome, ms) {
        if (!t) return t;
        const d = Number(ms) || 0;
        if (outcome === 'ok') { t.ok++; if (d >= _CT_SLOW_MS) t.slow++; }
        else if (outcome === 'timeout') t.timeout++;
        else t.aborted++;
        if (d > t.maxMs) t.maxMs = d;
        return t;
      }
      const DIAG_DEAD = ['no-first-byte', 'ice-disconnected', 'ice-failed', 'dc-closed', 'attempt-failed', 'contended', 'replay-failed', 'replay-no-byte'];
      const DEAD_STREAK_REASONS = DIAG_DEAD.slice(0, 4);
      const PAIR_TYPES = ['host', 'srflx', 'prflx', 'relay'], PAIR_PROTOS = ['udp', 'tcp', 'tls'];
      function _pairTag(lt, rt, proto) {
        const p = String(proto || '').toLowerCase();
        return (PAIR_TYPES.indexOf(lt) >= 0 && PAIR_TYPES.indexOf(rt) >= 0 && PAIR_PROTOS.indexOf(p) >= 0) ? lt + '/' + rt + '/' + p : undefined;
      }
      const NET_BLOCK_K = 3, NET_BLOCK_N_MS = 8000;
      function _deadFold(d, ev, n, now) {
        if (!d) return d;
        const t = Number(now) || 0;
        if (ev === 'win') { d.authed = true; d.byte = false; d.delivered = false; d.tunAt = Number(n) || 0; d.winAt = t; d.tunN = 0; d.direct = false; return d; }
        if (ev === 'direct') { d.direct = true; return d; }
        if (ev === 'reset') { d.streak = d.blk = d.run = 0; return d; }
        if (ev === 'end') {
          d.last = DIAG_DEAD.indexOf(n) >= 0 ? n : null;
          if (d.authed && !d.delivered && DEAD_STREAK_REASONS.indexOf(n) >= 0) {
            d.streak++; d.run = (d.run | 0) + 1;
            d.blk = (d.tunN <= 1 && !d.direct) ? (d.blk | 0) + 1 : 0;
            d.nat = d.sameNat;
          }
          d.authed = false;
          return d;
        }
        if ((ev === 'byte' || ev === 'tun') && d.authed && !d.delivered) {
          if (ev === 'byte') d.byte = true;
          if (ev === 'tun' && t - d.winAt <= NET_BLOCK_N_MS) d.tunN = (Number(n) || 0) - d.tunAt;
          if (d.byte && (Number(n) || 0) > d.tunAt) { d.delivered = true; d.streak = d.blk = d.run = 0; }
        }
        return d;
      }
      function _netBlocked(d) { return d && d.blk >= NET_BLOCK_K ? (d.nat === true ? 'same-nat' : 'path') : null; }
      function _pubV4(a) {
        const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(a || ''));
        if (!m) return false;
        const o = m.slice(1).map(Number);
        if (o.some((x) => x > 255)) return false;
        const [a1, a2] = o;
        return !(a1 === 0 || a1 === 10 || a1 === 127 || a1 >= 224 || (a1 === 169 && a2 === 254)
          || (a1 === 172 && a2 >= 16 && a2 <= 31) || (a1 === 192 && a2 === 168) || (a1 === 100 && a2 >= 64 && a2 <= 127));
      }
      function _candAddr(c) {
        if (typeof c === 'string') {
          const m = /candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ ([a-z]+)(?:.*?\braddr (\S+))?/i.exec(c);
          return m ? { type: m[2].toLowerCase(), addr: m[1], raddr: m[3] } : null;
        }
        if (!c || typeof c !== 'object') return null;
        if (typeof c.candidate === 'string') return _candAddr(c.candidate);
        return { type: String(c.candidateType || c.type || '').toLowerCase(), addr: c.addr || c.address, raddr: c.raddr || c.relatedAddress };
      }
      function _sameNat(localCands, answerCands) {
        const mine = new Set(), theirs = new Set();
        for (const c of [].concat(localCands || [])) {
          const i = _candAddr(c);
          if (!i) continue;
          if (i.type === 'srflx' && _pubV4(i.addr)) mine.add(i.addr);
          else if (i.type === 'relay' && _pubV4(i.raddr)) mine.add(i.raddr);
        }
        for (const c of [].concat(answerCands || [])) {
          const i = _candAddr(c);
          if (i && i.type === 'srflx' && _pubV4(i.addr)) theirs.add(i.addr);
        }
        if (!mine.size || !theirs.size) return undefined;
        for (const a of mine) if (theirs.has(a)) return true;
        return false;
      }
      const _deadKey = () => { try { return 'tt.dead.' + (ttHandle() || '-'); } catch (e) { return 'tt.dead.-'; } };
      const _dead = { streak: 0, last: null, authed: false, byte: false, delivered: false, tunAt: 0, pair: undefined, sameNat: undefined, blk: 0 };
      try {
        const v = JSON.parse(sessionStorage.getItem(_deadKey()) || 'null');
        if (v && Number.isInteger(v.s) && v.s >= 0) _dead.streak = Math.min(v.s, 1e6);
        if (v && DIAG_DEAD.indexOf(v.l) >= 0) _dead.last = v.l;
        if (v && Number.isInteger(v.b) && v.b >= 0) _dead.blk = Math.min(v.b, _dead.streak);
        if (v && v.n === 1) _dead.nat = true;
      } catch (e) {}
      function _deadNote(ev, arg) {
        try {
          if (ev === 'begin') { _dead.pair = undefined; _dead.sameNat = undefined; _dead.lan = false; return; }
          if (ev === 'lan') { _dead.lan = true; return; }
          if (ev === 'pair') { _dead.pair = arg; return; }
          if (ev === 'answer') {
            const a = [].concat((arg && arg.candidates) || []);
            String((arg && arg.sdp) || '').split(/\r?\n/).forEach((l) => { if (/^a=candidate:/.test(l)) a.push(l.slice(2)); });
            _dead.sameNat = _sameNat((window.__ttDiag || {}).localCands, a);
            return;
          }
          if (ev === 'stats') {
            if (_dead.sameNat !== undefined || !arg || typeof arg.forEach !== 'function') return;
            const l = [], r = [];
            arg.forEach((x) => { if (x.type === 'local-candidate') l.push(x); else if (x.type === 'remote-candidate') r.push(x); });
            _dead.sameNat = _sameNat(l, r);
            return;
          }
          if ((ev === 'byte' || ev === 'tun') && (_dead.delivered || !_dead.authed)) return;
          const was = _dead.streak + '|' + _dead.last + '|' + _dead.blk, blk = _dead.blk;
          _deadFold(_dead, ev, ev === 'end' ? arg : _tun.ok, Date.now());
          if (_dead.streak + '|' + _dead.last + '|' + _dead.blk !== was) sessionStorage.setItem(_deadKey(), JSON.stringify({ s: _dead.streak, l: _dead.last, b: _dead.blk, n: _dead.nat === true ? 1 : 0 }));
          const nb = _netBlocked(_dead);
          if (nb ? (_dead.blk > blk && !_dead.nb) : _dead.nb) {
            _dead.nb = nb;
            if (typeof conn === 'function') conn('networkBlocked', nb && { cls: nb, sameNat: _dead.nat, lan: _dead.lan, streak: _dead.streak, dead: _dead.last, pair: _dead.pair });
          }
        } catch (e) {}
      }
      function _lanFacts() { return { delivered: _dead.delivered, sameNat: _dead.sameNat }; }
      return { _dead, _deadNote, _lanFacts, _netBlocked, _pairTag, _pubV4, _tunFold, NET_BLOCK_K };
    }
  };
  const slot = Object.getOwnPropertyDescriptor(P, 'util');
  const same = slot && slot.writable === false && slot.configurable === false && typeof slot.value === 'function' && Function.prototype.toString.call(slot.value) === Function.prototype.toString.call(next);
  if (same) return;
  if (slot && slot.configurable === false) throw new Error('ct parts refused');
  Object.defineProperty(P, 'util', { value: next, writable: false, configurable: false, enumerable: true });
})();
