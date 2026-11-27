import zlib from 'node:zlib';
import { Transform } from 'node:stream';

export const MAX_CODINGS = 4;

const ALIAS = { gzip: 'gzip', 'x-gzip': 'gzip', deflate: 'deflate', br: 'br' };

export function parseEncoding(v) {
  const raw = (Array.isArray(v) ? v.join(',') : String(v == null ? '' : v)).split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s !== 'identity');
  if (raw.length > MAX_CODINGS) return { unknown: `${raw.length} stacked encodings` };
  const codings = [];
  for (const c of raw) {
    if (!ALIAS[c]) return { unknown: /^[!#$%&'*+.^_`|~0-9a-z-]{1,32}$/.test(c) ? c : 'unrecognised' };
    codings.push(ALIAS[c]);
  }
  return { codings };
}

export const decodeErrorText = (e) => (e && e.code === 'ERR_FWD_DECODE_TOO_BIG'
  ? 'the app\'s response is larger than the box allows once decompressed'
  : `the app sent a ${(e && e.coding) || 'compressed'} response body the box could not decode`);
export const unknownEncodingText = (name) => `the app answered with a Content-Encoding the box cannot decode (${name})`;

const fwdErr = (code, coding, cause) => Object.assign(new Error(code), { code, coding, cause });

const zlibWrapped = (b) => b.length >= 2 && (b[0] & 0x0f) === 8 && ((b[0] << 8) | b[1]) % 31 === 0;
const makeZ = (coding, first) => (coding === 'gzip' ? zlib.createGunzip()
  : coding === 'br' ? zlib.createBrotliDecompress()
    : zlibWrapped(first) ? zlib.createInflate() : zlib.createInflateRaw());

function stage(coding, max) {
  let z = null, held = Buffer.alloc(0), total = 0;
  const fail = (t, e) => t.destroy(fwdErr('ERR_FWD_DECODE', coding, e));
  const start = (t, first) => {
    z = makeZ(coding, first);
    z.on('data', (d) => {
      total += d.length;
      if (total > max) { t.destroy(fwdErr('ERR_FWD_DECODE_TOO_BIG', coding)); return; }
      if (!t.push(d)) z.pause();
    });
    z.on('error', (e) => fail(t, e));
  };
  const write = (t, buf, cb) => { if (z.write(buf)) cb(); else z.once('drain', cb); };
  const t = new Transform({
    transform(chunk, _enc, cb) {
      if (z) return write(this, chunk, cb);
      held = Buffer.concat([held, chunk]);
      if (held.length < 2) return cb();
      start(this, held); const b = held; held = Buffer.alloc(0);
      return write(this, b, cb);
    },
    flush(cb) {
      if (!z && !held.length) return cb();
      if (!z) { start(this, held); z.write(held); held = Buffer.alloc(0); }
      if (z.readableEnded) return cb();
      z.once('end', () => cb());
      z.end();
    },
    destroy(err, cb) { try { if (z) z.destroy(); } catch { /* empty */ } cb(err); },
  });
  const read = t._read;
  t._read = function (n) { if (z && z.isPaused()) z.resume(); return read.call(this, n); };
  return t;
}

export function decodeBody(res, codings, { maxOut } = {}) {
  const max = Number.isFinite(maxOut) && maxOut >= 0 ? maxOut : Infinity;
  const stages = codings.slice().reverse().map((c) => stage(c, max));
  let total = 0, failed = false;
  const out = new Transform({
    transform(chunk, _enc, cb) {
      total += chunk.length;
      if (total > max) return cb(fwdErr('ERR_FWD_DECODE_TOO_BIG', codings.join(', ')));
      return cb(null, chunk);
    },
  });
  const failWith = (e) => {
    if (failed) return; failed = true;
    for (const s of stages) s.destroy();
    try { res.destroy(); } catch { /* empty */ }
    out.destroy(e);
  };
  for (const s of stages) s.on('error', failWith);
  out.on('error', (e) => failWith(e));
  out.on('close', () => { if (!out.readableEnded) failWith(); });
  res.on('error', failWith);
  res.on('close', () => { if (!res.complete) failWith(Object.assign(new Error('upstream reset'), { code: 'ECONNRESET' })); });
  let src = res;
  for (const s of [...stages, out]) { src.pipe(s); src = s; }
  return out;
}
