
export const FRAME_MAX_BYTES = 48 * 1024;
export const MSG_TEXT_MAX_BYTES = 32 * 1024;
export const REJECTS_TO_CLOSE = 3;
export const RATE_MSGS_PER_S = 10;
export const RATE_BYTES_PER_MIN = 1024 * 1024;
export const HELD_REASONS = Object.freeze(['confirming', 'key-changed', 'owner-changed']);
export const CHUNK_RAW_MAX = 32 * 1024;
export const FILE_NAME_MAX_BYTES = 255;

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const REASON_RE = /^[a-z0-9-]{1,32}$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MIME_RE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SEQ_MAX = Number.MAX_SAFE_INTEGER;

const SHAPES = {
  hello: null,
  held: { req: ['reason'], opt: [] },
  msg: { req: ['id', 'seq', 'ts', 'text'], opt: ['reply_to'] },
  ack: { req: ['seq'], opt: [] },
  ping: { req: [], opt: [] },
  pong: { req: [], opt: [] },
  bye: { req: ['reason'], opt: [] },
  file: { req: ['id', 'seq', 'name', 'size', 'sha256'], opt: ['mime', 'reply_to'] },
  chunk: { req: ['id', 'off', 'data'], opt: [] },
  file_end: { req: ['id'], opt: [] },
  file_bad: { req: ['id', 'reason'], opt: [] },
  resume: { req: ['id', 'off'], opt: [] },
};

export const FRAME_TYPES = Object.freeze(Object.keys(SHAPES));

const refuse = (reason) => ({ ok: false, reason });

export function utf8Bytes(s) {
  return Buffer.byteLength(String(s), 'utf8');
}

function wellFormed(s) {
  if (typeof s.isWellFormed === 'function') return s.isWellFormed();
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
}

function shapeOk(obj, shape) {
  const allowed = new Set(['t', 'v', ...shape.req, ...shape.opt]);
  for (const k of Object.keys(obj)) if (!allowed.has(k)) return false;
  return shape.req.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

const isSeq = (n, min) => Number.isSafeInteger(n) && n >= min && n <= SEQ_MAX;
const isId = (v) => typeof v === 'string' && ULID_RE.test(v);

export function decodeChunk(data) {
  if (typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0) return null;
  if (data.length > Math.ceil(CHUNK_RAW_MAX / 3) * 4 || !B64_RE.test(data)) return null;
  const buf = Buffer.from(data, 'base64');
  if (buf.length === 0 || buf.length > CHUNK_RAW_MAX || buf.toString('base64') !== data) return null;
  return buf;
}

export function parseFrame(raw) {
  if (typeof raw !== 'string') return refuse('binary');
  if (utf8Bytes(raw) > FRAME_MAX_BYTES) return refuse('oversized');
  let obj;
  try { obj = JSON.parse(raw); } catch { return refuse('malformed'); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return refuse('malformed');
  if (typeof obj.t !== 'string' || !Object.prototype.hasOwnProperty.call(SHAPES, obj.t)) return refuse('unknown-type');
  if (obj.v !== 1) return refuse('version');
  const shape = SHAPES[obj.t];
  if (!shape) return { ok: true, frame: obj };
  if (!shapeOk(obj, shape)) return refuse('malformed');
  switch (obj.t) {
    case 'held':
      if (!HELD_REASONS.includes(obj.reason)) return refuse('malformed');
      break;
    case 'bye':
      if (typeof obj.reason !== 'string' || !REASON_RE.test(obj.reason)) return refuse('malformed');
      break;
    case 'ack':
      if (!isSeq(obj.seq, 0)) return refuse('malformed');
      break;
    case 'msg':
      if (typeof obj.id !== 'string' || !ULID_RE.test(obj.id)) return refuse('malformed');
      if (!isSeq(obj.seq, 1)) return refuse('malformed');
      if (typeof obj.ts !== 'string' || !TS_RE.test(obj.ts)) return refuse('malformed');
      if (typeof obj.text !== 'string' || !wellFormed(obj.text)) return refuse('malformed');
      if (utf8Bytes(obj.text) > MSG_TEXT_MAX_BYTES) return refuse('oversized');
      if (obj.reply_to !== undefined && (typeof obj.reply_to !== 'string' || !ULID_RE.test(obj.reply_to))) return refuse('malformed');
      break;
    case 'file':
      if (!isId(obj.id) || !isSeq(obj.seq, 1) || !isSeq(obj.size, 0)) return refuse('malformed');
      if (typeof obj.name !== 'string' || obj.name.length === 0 || !wellFormed(obj.name)) return refuse('malformed');
      if (utf8Bytes(obj.name) > FILE_NAME_MAX_BYTES) return refuse('malformed');
      if (typeof obj.sha256 !== 'string' || !SHA256_RE.test(obj.sha256)) return refuse('malformed');
      if (obj.mime !== undefined && (typeof obj.mime !== 'string' || !MIME_RE.test(obj.mime))) return refuse('malformed');
      if (obj.reply_to !== undefined && !isId(obj.reply_to)) return refuse('malformed');
      break;
    case 'chunk':
      if (!isId(obj.id) || !isSeq(obj.off, 0) || !decodeChunk(obj.data)) return refuse('malformed');
      break;
    case 'file_end':
      if (!isId(obj.id)) return refuse('malformed');
      break;
    case 'file_bad':
      if (!isId(obj.id) || typeof obj.reason !== 'string' || !REASON_RE.test(obj.reason)) return refuse('malformed');
      break;
    case 'resume':
      if (!isId(obj.id) || !isSeq(obj.off, 0)) return refuse('malformed');
      break;
    default:
      break;
  }
  return { ok: true, frame: obj };
}

export function checkOutboundText(text) {
  if (typeof text !== 'string' || !wellFormed(text)) return 'malformed';
  if (text.length === 0) return 'empty';
  if (utf8Bytes(text) > MSG_TEXT_MAX_BYTES) return 'oversized';
  return null;
}

export function msgFrame({ id, seq, ts, text, replyTo }) {
  const f = { t: 'msg', v: 1, id, seq, ts, text };
  if (replyTo) f.reply_to = replyTo;
  return f;
}

export const heldFrame = (reason) => ({ t: 'held', v: 1, reason });
export const ackFrame = (seq) => ({ t: 'ack', v: 1, seq });
export const byeFrame = (reason) => ({ t: 'bye', v: 1, reason: REASON_RE.test(String(reason)) ? reason : 'closed' });
export const pingFrame = () => ({ t: 'ping', v: 1 });
export const pongFrame = () => ({ t: 'pong', v: 1 });

export function fileFrame({ id, seq, name, size, sha256, mime, replyTo }) {
  const f = { t: 'file', v: 1, id, seq, name, size, sha256 };
  if (mime) f.mime = mime;
  if (replyTo) f.reply_to = replyTo;
  return f;
}
export const chunkFrame = (id, off, bytes) => ({ t: 'chunk', v: 1, id, off, data: Buffer.from(bytes).toString('base64') });
export const fileEndFrame = (id) => ({ t: 'file_end', v: 1, id });
export const fileBadFrame = (id, reason) => ({ t: 'file_bad', v: 1, id, reason: REASON_RE.test(String(reason)) ? reason : 'bad' });
export const resumeFrame = (id, off) => ({ t: 'resume', v: 1, id, off });

export function createInboundMeter({ now = Date.now, perSecond = RATE_MSGS_PER_S, bytesPerMin = RATE_BYTES_PER_MIN } = {}) {
  const stamps = [];
  const sizes = [];
  return {
    admit(bytes) {
      const t = now();
      while (stamps.length && t - stamps[0] >= 1000) stamps.shift();
      while (sizes.length && t - sizes[0].t >= 60_000) sizes.shift();
      if (stamps.length >= perSecond) return 'rate-msgs';
      const used = sizes.reduce((a, s) => a + s.n, 0);
      if (used + bytes > bytesPerMin) return 'rate-bytes';
      stamps.push(t);
      sizes.push({ t, n: bytes });
      return null;
    },
  };
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function ulid(ms, rand) {
  let t = Math.max(0, Math.floor(ms));
  let time = '';
  for (let i = 0; i < 10; i++) { time = CROCKFORD[t % 32] + time; t = Math.floor(t / 32); }
  const r = rand(10);
  let bits = 0n;
  for (const b of r) bits = (bits << 8n) | BigInt(b);
  let tail = '';
  for (let i = 0; i < 16; i++) { tail = CROCKFORD[Number(bits & 31n)] + tail; bits >>= 5n; }
  return time + tail;
}
