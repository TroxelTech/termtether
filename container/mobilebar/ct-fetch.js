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
    const { _b64, _ctrl, _deadNote, _tun, _tunFold, _unb64 } = _ct;
    {
      const _CT_CHUNK = 32 * 1024;
      const _CT_BUF_HIGH = 8 * 1024 * 1024;
      const _CT_IDLE_MS = 120000;
      const _dcDrain = (dc, rec, to) => new Promise((resolve) => {
        const full = () => dc.bufferedAmount > _CT_BUF_HIGH || to > rec.room;
        if (rec.done || dc.readyState !== 'open') { resolve(false); return; }
        if (!full()) { resolve(true); return; }
        const end = (ok) => {
          dc.removeEventListener('bufferedamountlow', low); dc.removeEventListener('close', shut);
          rec.wake = rec.more = null; resolve(ok);
        };
        const low = rec.more = () => { if (!full()) end(true); };
        const shut = () => end(false);
        rec.wake = shut;
        dc.bufferedAmountLowThreshold = _CT_BUF_HIGH;
        dc.addEventListener('bufferedamountlow', low);
        dc.addEventListener('close', shut);
      });
      async function _ctrlFetch(path, init) {
        const id = 'r' + (++_ctrl.seq) + Date.now().toString(36);
        const method = String(init.method || 'GET').toUpperCase();
        const sig = init.signal, stopped = () => new DOMException('The request was cancelled', 'AbortError');
        const unread = () => new Error('could not read the file');
        let buf = null, blob = null;
        if (init.body != null && method !== 'GET' && method !== 'HEAD') {
          if (typeof init.body === 'string') buf = new TextEncoder().encode(init.body);
          else if (init.body instanceof Uint8Array) buf = init.body;
          else if (init.body instanceof ArrayBuffer) buf = new Uint8Array(init.body);
          else if (init.body instanceof Blob) {
            if (init.body.size > _CT_CHUNK) blob = init.body;
            else try { buf = new Uint8Array(await init.body.arrayBuffer()); } catch (e) { throw unread(); }
          }
          else buf = new TextEncoder().encode(String(init.body));
        }
        const headers = {};
        if (init.headers) new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
        try { headers['x-tt-transport'] = String(window.__ttTransport || ''); } catch (e) {}
        if (sig && sig.aborted) throw stopped();
        const total = blob ? blob.size : buf ? buf.length : 0;
        const told = {};
        const tell = (dir, n, of, end) => {
          if (typeof init.ttProgress !== 'function') return;
          const now = Date.now();
          if (!end && now - (told[dir] || 0) < 100) return;
          told[dir] = now;
          try { init.ttProgress(dir, n, of); } catch (e) {}
        };
        return new Promise((resolve, reject) => {
          const _t0 = Date.now();
          let _expired = false;
          _tun.reqs++;
          let to = null;
          const _arm = () => { clearTimeout(to); to = setTimeout(() => { _expired = true; const p = _ctrl.pend.get(id); if (p) p.fail(new Error('control tunnel timeout')); }, _CT_IDLE_MS); };
          _arm();
          const dc = _ctrl.dc;
          let sent = 0, up = 0, got = 0, seen = 0;
          const tellUp = () => { up = Math.max(up, Math.floor(sent - dc.bufferedAmount * 3 / 4)); tell('up', up, total); };
          const downOf = (h) => Number((h || {})['content-length']) || 0;
          const stop = (err) => {
            if (rec.done) return;
            rec.fail(err);
            try { if (dc.readyState === 'open') dc.send(JSON.stringify({ id, cancel: true })); } catch (e) {}
          };
          const onAbort = () => stop(stopped());
          const rec = {
            chunks: [], status: 0, headers: null,
            done: false,
            wake: null,
            touch() {
              if (this.done) return;
              _arm();
              if (seen === this.chunks.length) return;
              while (seen < this.chunks.length) got += this.chunks[seen++].length;
              tell('down', got, downOf(this.headers));
            },
            room: Infinity, more: null,
            grant(n) { this.room = n; this.touch(); if (this.more) this.more(); },
            over(n, h) {
              if (sig) sig.removeEventListener('abort', onAbort);
              if (n == null) return;
              if (total && sent === total) tell('up', total, total, true);
              tell('down', n, downOf(h), true);
            },
            fail(err) {
              if (this.done) return; this.done = true;
              clearTimeout(to); _ctrl.pend.delete(id);
              if (this.wake) this.wake();
              if (this.over) this.over();
              try { _tunFold(_tun, _expired ? 'timeout' : 'aborted', Date.now() - _t0); } catch (e) {}
              reject(err instanceof Error ? err : new Error(String(err)));
            },
            settle(r) {
              if (this.done) return; this.done = true;
              clearTimeout(to); _ctrl.pend.delete(id);
              if (this.wake) this.wake();
              try { _tunFold(_tun, 'ok', Date.now() - _t0); } catch (e) {}
              if (typeof _deadNote === 'function') _deadNote('tun');
              let u8;
              if (r.chunks) { let n = 0; for (const c of r.chunks) n += c.length; u8 = new Uint8Array(n); let o = 0; for (const c of r.chunks) { u8.set(c, o); o += c.length; } }
              else u8 = r.body ? _unb64(r.body) : new Uint8Array();
              if (this.over) this.over(u8.length, r.headers);
              const h = new Headers();
              try { for (const k in (r.headers || {})) { if (k.toLowerCase() === 'content-length') continue; h.set(k, r.headers[k]); } } catch (e) {}
              const st = r.status || 502;
              const nullBody = st === 101 || st === 103 || st === 204 || st === 205 || st === 304;
              try { resolve(new Response(nullBody ? null : u8, { status: st, headers: h })); }
              catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
            },
          };
          _ctrl.pend.set(id, rec);
          if (sig) sig.addEventListener('abort', onAbort);
          (async () => {
            try {
              if (total > _CT_CHUNK) {
                const WIN = 32 * _CT_CHUNK;
                dc.send(JSON.stringify({ id, method, path, headers, chunked: true, room: true }));
                let win = buf, base = 0;
                for (let off = 0; off < total; off += _CT_CHUNK) {
                  if (blob && off % WIN === 0) {
                    win = null; base = off;
                    const n = Math.min(WIN, total - off);
                    try { win = new Uint8Array(await blob.slice(off, off + n).arrayBuffer()); } catch (e) {}
                    if (!win || win.length !== n) { stop(unread()); return; }
                  }
                  const c = win.subarray(off - base, off - base + _CT_CHUNK);
                  if (!(await _dcDrain(dc, rec, off + c.length)) || rec.done) { rec.fail(new Error('control tunnel closed')); return; }
                  dc.send(JSON.stringify({ id, c: _b64(c) })); rec.touch();
                  sent += c.length; tellUp();
                }
                if (rec.done) return;
                dc.send(JSON.stringify({ id, fin: true }));
              } else {
                dc.send(JSON.stringify({ id, method, path, headers, body: buf ? _b64(buf) : null }));
                sent = total;
              }
              while (total && typeof init.ttProgress === 'function' && !rec.done && dc.bufferedAmount > 0) {
                tellUp();
                await new Promise((r) => setTimeout(r, 100));
              }
            } catch (e) { rec.fail(e); }
          })();
        });
      }
      return { _ctrlFetch };
    }
  };
  const slot = Object.getOwnPropertyDescriptor(P, 'fetch');
  const same = slot && slot.writable === false && slot.configurable === false && typeof slot.value === 'function' && Function.prototype.toString.call(slot.value) === Function.prototype.toString.call(next);
  if (same) return;
  if (slot && slot.configurable === false) throw new Error('ct parts refused');
  Object.defineProperty(P, 'fetch', { value: next, writable: false, configurable: false, enumerable: true });
})();
