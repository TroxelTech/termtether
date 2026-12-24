
import { withoutBoxArg } from './box-arg.mjs';

const HANDSHAKE = 0x7b;
const PAUSE = 0x32;
const RESUME = 0x33;

export function frameHead(msg) {
  if (typeof msg === 'string') return msg.length ? { b: msg.charCodeAt(0), n: msg.length } : null;
  if (msg instanceof ArrayBuffer) return msg.byteLength ? { b: new Uint8Array(msg)[0], n: msg.byteLength } : null;
  if (ArrayBuffer.isView(msg)) return msg.byteLength ? { b: new Uint8Array(msg.buffer, msg.byteOffset, 1)[0], n: msg.byteLength } : null;
  return null;
}

export function createReadOnlyInputFilter() {
  let handshook = false;
  return function forwardReadOnly(msg) {
    const h = frameHead(msg);
    if (!h) return false;
    if (h.b === HANDSHAKE) {
      if (handshook) return false;
      handshook = true;
      return true;
    }
    if ((h.b === PAUSE || h.b === RESUME) && h.n === 1) return true;
    return false;
  };
}

export const READ_ONLY_ATTACH_ARG = 'role:ro';
export const OWNER_ATTACH_ARG = 'role:own';

export function withRoleArg(url, readOnly, owner = false) {
  const { base, parts } = withoutBoxArg(url, 'role');
  if (readOnly) parts.push('arg=' + READ_ONLY_ATTACH_ARG);
  else if (owner) parts.push('arg=' + OWNER_ATTACH_ARG);
  return parts.length ? `${base}?${parts.join('&')}` : base;
}

export const RO_WS_MAX_FORWARD = 4096;
export const RO_WS_VIOLATION = 'ws-protocol';

export function createReadOnlyWsFilter({ maxForward = RO_WS_MAX_FORWARD } = {}) {
  const forwardPayload = createReadOnlyInputFilter();
  let dead = false;
  let hdr = [];
  let need = 2;
  let left = 0;
  let mode = null;
  let kind = null;
  let mask = null;
  let body = [];
  let inFragment = false;

  const headerLen = () => {
    const l7 = hdr[1] & 0x7f;
    return 2 + (l7 === 126 ? 2 : l7 === 127 ? 8 : 0) + ((hdr[1] & 0x80) ? 4 : 0);
  };

  function startFrame() {
    const b0 = hdr[0], b1 = hdr[1];
    const fin = (b0 & 0x80) !== 0;
    const rsv = b0 & 0x70;
    const op = b0 & 0x0f;
    if (rsv !== 0 || (b1 & 0x80) === 0) return false;
    let len = b1 & 0x7f, i = 2;
    if (len === 126) {
      len = (hdr[2] << 8) | hdr[3]; i = 4;
      if (len < 126) return false;
    } else if (len === 127) {
      if (hdr[2] & 0x80) return false;
      len = 0;
      for (let k = 2; k < 10; k++) len = len * 256 + hdr[k];
      if (!Number.isSafeInteger(len) || len < 65536) return false;
      i = 10;
    }
    mask = hdr.slice(i, i + 4);
    left = len;
    body = [];
    if (op >= 0x8) {
      if (op > 0xa || !fin || len > 125) return false;
      mode = 'keep'; kind = 'control';
      return true;
    }
    if (op === 0x0) {
      if (!inFragment) return false;
      if (fin) inFragment = false;
      mode = 'drop';
      return true;
    }
    if (op !== 0x1 && op !== 0x2) return false;
    if (inFragment) return false;
    if (!fin) { inFragment = true; mode = 'drop'; return true; }
    mode = (len > 0 && len <= maxForward) ? 'keep' : 'drop';
    kind = 'data';
    return true;
  }

  function endFrame(out) {
    if (mode === 'keep') {
      const payload = Buffer.concat(body);
      let keep = kind === 'control';
      if (!keep) {
        const plain = Buffer.allocUnsafe(payload.length);
        for (let j = 0; j < payload.length; j++) plain[j] = payload[j] ^ mask[j & 3];
        keep = forwardPayload(plain) === true;
      }
      if (keep) out.push(Buffer.concat([Buffer.from(hdr), payload]));
    }
    hdr = []; need = 2; mode = null; kind = null; body = []; left = 0;
  }

  function push(chunk) {
    if (dead) return null;
    try {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || []);
      const out = [];
      let p = 0;
      while (p < buf.length) {
        if (mode === null) {
          hdr.push(buf[p++]);
          if (hdr.length === 2) need = headerLen();
          if (hdr.length < need) continue;
          if (!startFrame()) { dead = true; return null; }
          if (left === 0) endFrame(out);
          continue;
        }
        const n = Math.min(left, buf.length - p);
        if (mode === 'keep') body.push(buf.subarray(p, p + n));
        p += n; left -= n;
        if (left === 0) endFrame(out);
      }
      return out;
    } catch {
      dead = true;
      return null;
    }
  }

  return { push, dead: () => dead };
}
