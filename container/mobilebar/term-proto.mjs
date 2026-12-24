
const enc = new TextEncoder();
const dec = new TextDecoder();

export const CLIENT = Object.freeze({ INPUT: '0', RESIZE: '1', PAUSE: '2', RESUME: '3' });
export const SERVER = Object.freeze({ OUTPUT: '0', TITLE: '1', PREFS: '2' });

export const FLOW_DEFAULTS = Object.freeze({ limit: 100000, highWater: 10, lowWater: 4 });

function dim(n, what) {
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new RangeError(`term-proto: ${what} must be an integer 1..65535, got ${n}`);
  return n;
}

function framed(cmd, body) {
  const out = new Uint8Array(1 + body.length);
  out[0] = cmd.charCodeAt(0);
  out.set(body, 1);
  return out;
}

export function encodeInit({ columns, rows, token = '' }) {
  return enc.encode(JSON.stringify({ AuthToken: String(token), columns: dim(columns, 'columns'), rows: dim(rows, 'rows') }));
}

export function encodeInput(data) {
  if (data instanceof Uint8Array) return framed(CLIENT.INPUT, data);
  if (typeof data !== 'string') throw new TypeError('term-proto: input must be a string or Uint8Array');
  return framed(CLIENT.INPUT, enc.encode(data));
}

export function encodeResize(columns, rows) {
  return framed(CLIENT.RESIZE, enc.encode(JSON.stringify({ columns: dim(columns, 'columns'), rows: dim(rows, 'rows') })));
}

export const encodePause = () => enc.encode(CLIENT.PAUSE);
export const encodeResume = () => enc.encode(CLIENT.RESUME);

function bytesOf(frame) {
  if (frame instanceof Uint8Array) return frame;
  if (frame instanceof ArrayBuffer) return new Uint8Array(frame);
  if (ArrayBuffer.isView(frame)) return new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
  if (typeof frame === 'string') return enc.encode(frame);
  return null;
}

export function decodeServer(frame) {
  const b = bytesOf(frame);
  if (!b || b.length === 0) return { type: 'unknown', cmd: '' };
  const cmd = String.fromCharCode(b[0]);
  const body = b.subarray(1);
  if (cmd === SERVER.OUTPUT) return { type: 'output', data: body };
  if (cmd === SERVER.TITLE) return { type: 'title', title: dec.decode(body) };
  if (cmd === SERVER.PREFS) {
    let prefs = null;
    try { const v = JSON.parse(dec.decode(body)); if (v && typeof v === 'object' && !Array.isArray(v)) prefs = v; } catch { prefs = null; }
    return { type: 'prefs', prefs };
  }
  return { type: 'unknown', cmd };
}

export function createFlowControl({ send, limit = FLOW_DEFAULTS.limit, highWater = FLOW_DEFAULTS.highWater, lowWater = FLOW_DEFAULTS.lowWater } = {}) {
  if (typeof send !== 'function') throw new TypeError('term-proto: flow control needs send');
  if (!(lowWater < highWater)) throw new RangeError('term-proto: lowWater must be below highWater');
  let written = 0, pending = 0, paused = false, epoch = 0;
  const done = (mine) => {
    let once = false;
    return () => {
      if (once || mine !== epoch) return;
      once = true;
      pending = Math.max(pending - 1, 0);
      if (paused && pending < lowWater) { paused = false; send(encodeResume()); }
    };
  };
  return {
    write(bytes, termWrite) {
      written += bytes.length;
      if (written <= limit) { termWrite(bytes); return; }
      written = 0;
      pending++;
      termWrite(bytes, done(epoch));
      if (!paused && pending > highWater) { paused = true; send(encodePause()); }
    },
    reset() { epoch++; written = 0; pending = 0; paused = false; },
    get state() { return { written, pending, paused }; },
  };
}
