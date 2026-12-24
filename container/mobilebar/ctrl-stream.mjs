
import os from 'node:os';
import { logStr } from './log-safe.mjs';
import { describeFetchError } from './fetch-cause.mjs';

export const CTRL_MAX_UPLOADS = 16;
export const CTRL_MAX_REQUESTS = 256;
export const CTRL_PEER_BUF_MAX = 64 * 1024 * 1024;
export function ctrlBoxBufMax(mem) {
  const m = Number(mem) > 0 ? Number(mem) : 0;
  return Math.min(256 * 1024 * 1024, Math.max(CTRL_PEER_BUF_MAX, Math.floor(m / 8)));
}
export function boxMemory() {
  let m = os.totalmem();
  try { const c = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0; if (c > 0 && c < m) m = c; } catch {}
  return m;
}
export const CTRL_BOX_BUF_MAX = ctrlBoxBufMax(boxMemory());
export const CTRL_UPLOAD_IDLE_MS = 60 * 1000;

export function createUploadBody(onEmpty = () => {}) {
  let ctl = null, closed = false;
  const stream = new ReadableStream({
    start(c) { ctl = c; },
    pull() { onEmpty(); },
    cancel() { closed = true; },
  }, new ByteLengthQueuingStrategy({ highWaterMark: 0 }));
  return {
    stream,
    push(buf) {
      if (closed) return false;
      try { ctl.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)); return true; } catch { closed = true; return false; }
    },
    end() { if (closed) return; closed = true; try { ctl.close(); } catch {} },
    fail(err) { if (closed) return; closed = true; try { ctl.error(err || new Error('aborted')); } catch {} },
    queued() { const d = ctl ? ctl.desiredSize : 0; return d == null ? 0 : Math.max(0, -d); },
  };
}

export function createQueueLedger() {
  const fns = new Set();
  return {
    add(f) { fns.add(f); },
    remove(f) { fns.delete(f); },
    total() { let n = 0; for (const f of fns) { try { n += f(); } catch {} } return n; },
    size() { return fns.size; },
  };
}
export const ctrlBoxQueue = createQueueLedger();

export class CtrlStop extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}

const DECODED = new Set(['gzip', 'x-gzip', 'deflate', 'br']);
const HOP = new Set(['transfer-encoding', 'connection', 'keep-alive']);
export function relayHeaders(src) {
  const headers = {};
  src.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  for (const k of HOP) delete headers[k];
  const ce = headers['content-encoding'];
  if (ce !== undefined) {
    const codings = String(ce).split(',').map((c) => c.trim().toLowerCase()).filter((c) => c && c !== 'identity');
    if (!codings.length) delete headers['content-encoding'];
    else if (codings.every((c) => DECODED.has(c))) { delete headers['content-encoding']; delete headers['content-length']; }
  }
  return headers;
}

export async function pumpResponse(r, { id, send, drain, isOpen, bufAmt, chunk, high }) {
  const headers = relayHeaders(r.headers);
  if (!r.body) { send({ id, status: r.status, headers, body: '' }); return 'ok'; }
  const reader = r.body.getReader();
  let parts = [], have = 0, chunked = false;
  const emit = async (final) => {
    const buf = parts.length === 1 ? parts[0] : Buffer.concat(parts, have);
    let off = 0;
    while (buf.length - off >= chunk || (final && off < buf.length)) {
      await drain();
      if (!isOpen()) throw new CtrlStop('closed');
      if (bufAmt() > high) throw new CtrlStop('stalled');
      const n = Math.min(chunk, buf.length - off);
      send({ id, c: buf.subarray(off, off + n).toString('base64') });
      off += n;
    }
    parts = off < buf.length ? [buf.subarray(off)] : []; have = buf.length - off;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      if (!isOpen()) throw new CtrlStop('closed');
      parts.push(Buffer.from(value)); have += value.byteLength;
      if (!chunked && have > chunk) { chunked = true; send({ id, status: r.status, headers, chunked: true }); }
      if (chunked && have >= chunk) await emit(false);
    }
    if (!chunked) { send({ id, status: r.status, headers, body: Buffer.concat(parts, have).toString('base64') }); return 'ok'; }
    await emit(true);
    send({ id, fin: true });
    return 'ok';
  } catch (e) {
    reader.cancel().catch(() => {});
    if (e instanceof CtrlStop) { e.chunked = chunked; throw e; }
    const stop = new CtrlStop('upstream'); stop.chunked = chunked; stop.cause = e; throw stop;
  }
}

export function createCapLog(log = console.log, windowMs = 10000, now = Date.now) {
  const last = new Map();
  return (reason, detail) => {
    const t = now(), e = last.get(reason);
    if (e && t - e.at < windowMs) { e.n++; return; }
    const folded = e && e.n ? ` (+${e.n} more in the last ${Math.round((t - e.at) / 1000)}s)` : '';
    last.set(reason, { at: t, n: 0 });
    try { log(`[termtether/rtc] ctrl: ${reason}${detail ? ' — ' + detail : ''}${folded}`); } catch {}
  };
}

export function loopbackFailure(path, e) {
  const err = (e instanceof CtrlStop && e.reason === 'upstream' && e.cause) ? e.cause : e;
  return `502 for ${logStr(path, 96)}: ${describeFetchError(err)}`;
}
