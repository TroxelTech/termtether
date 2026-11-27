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
      const _dcDrain = async () => { let g = 0; while (_ctrl.dc && _ctrl.dc.readyState === 'open' && _ctrl.dc.bufferedAmount > _CT_BUF_HIGH && g++ < 5000) await new Promise((r) => setTimeout(r, 15)); };
      async function _ctrlFetch(path, init) {
        const id = 'r' + (++_ctrl.seq) + Date.now().toString(36);
        const method = String(init.method || 'GET').toUpperCase();
        let buf = null;
        if (init.body != null && method !== 'GET' && method !== 'HEAD') {
          if (typeof init.body === 'string') buf = new TextEncoder().encode(init.body);
          else if (init.body instanceof Uint8Array) buf = init.body;
          else if (init.body instanceof ArrayBuffer) buf = new Uint8Array(init.body);
          else if (init.body instanceof Blob) buf = new Uint8Array(await init.body.arrayBuffer());
          else buf = new TextEncoder().encode(String(init.body));
        }
        const headers = {};
        if (init.headers) new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
        try { headers['x-tt-transport'] = String(window.__ttTransport || ''); } catch (e) {}
        return new Promise((resolve, reject) => {
          const _t0 = Date.now();
          let _expired = false;
          _tun.reqs++;
          let to = null;
          const _arm = () => { clearTimeout(to); to = setTimeout(() => { _expired = true; const p = _ctrl.pend.get(id); if (p) p.fail(new Error('control tunnel timeout')); }, _CT_IDLE_MS); };
          _arm();
          const rec = {
            chunks: [], status: 0, headers: null,
            done: false,
            touch() { if (!this.done) _arm(); },
            fail(err) {
              if (this.done) return; this.done = true;
              clearTimeout(to); _ctrl.pend.delete(id);
              try { _tunFold(_tun, _expired ? 'timeout' : 'aborted', Date.now() - _t0); } catch (e) {}
              reject(err instanceof Error ? err : new Error(String(err)));
            },
            settle(r) {
              if (this.done) return; this.done = true;
              clearTimeout(to); _ctrl.pend.delete(id);
              try { _tunFold(_tun, 'ok', Date.now() - _t0); } catch (e) {}
              if (typeof _deadNote === 'function') _deadNote('tun');
              let u8;
              if (r.chunks) { let n = 0; for (const c of r.chunks) n += c.length; u8 = new Uint8Array(n); let o = 0; for (const c of r.chunks) { u8.set(c, o); o += c.length; } }
              else u8 = r.body ? _unb64(r.body) : new Uint8Array();
              const h = new Headers();
              try { for (const k in (r.headers || {})) { if (k.toLowerCase() === 'content-length') continue; h.set(k, r.headers[k]); } } catch (e) {}
              const st = r.status || 502;
              const nullBody = st === 101 || st === 103 || st === 204 || st === 205 || st === 304;
              try { resolve(new Response(nullBody ? null : u8, { status: st, headers: h })); }
              catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
            },
          };
          _ctrl.pend.set(id, rec);
          (async () => {
            try {
              if (buf && buf.length > _CT_CHUNK) {
                _ctrl.dc.send(JSON.stringify({ id, method, path, headers, chunked: true }));
                for (let off = 0; off < buf.length; off += _CT_CHUNK) { await _dcDrain(); _ctrl.dc.send(JSON.stringify({ id, c: _b64(buf.subarray(off, off + _CT_CHUNK)) })); rec.touch(); }
                _ctrl.dc.send(JSON.stringify({ id, fin: true }));
              } else {
                _ctrl.dc.send(JSON.stringify({ id, method, path, headers, body: buf ? _b64(buf) : null }));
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
