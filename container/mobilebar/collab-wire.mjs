
export const FRAME_MAX_BYTES = 48 * 1024;
export const MSG_TEXT_MAX_BYTES = 32 * 1024;
export const REJECTS_TO_CLOSE = 3;
export const RATE_MSGS_PER_S = 10;
export const RATE_BYTES_PER_MIN = 1024 * 1024;
export const HELD_REASONS = Object.freeze([
  'confirming', 'key-changed', 'owner-changed',
  'chain-rollback', 'chain-fork', 'chain-reset', 'github-unreachable',
]);
export const CHAIN_TOTAL_MAX = 1024 * 1024;
export const CHAIN_LINE_MAX = 4096;
export const CHAIN_PARTS_MAX = 64;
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
  chain: { req: ['lines', 'part', 'parts'], opt: [] },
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
  if (obj.t === 'hello') {
    if (obj.v !== 2) return refuse('version');
    return { ok: true, frame: obj };
  }
  if (obj.v !== 1) return refuse('version');
  const shape = SHAPES[obj.t];
  if (!shape) return { ok: true, frame: obj };
  if (!shapeOk(obj, shape)) return refuse('malformed');
  switch (obj.t) {
    case 'held':
      if (!HELD_REASONS.includes(obj.reason)) return refuse('malformed');
      break;
    case 'chain':
      if (!chainPartOk(obj)) return refuse('malformed');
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

function chainLineOk(line) {
  if (typeof line !== 'string' || line.length < 1 || /[\r\n]/.test(line)) return false;
  if (!wellFormed(line)) return false;
  return utf8Bytes(line) <= CHAIN_LINE_MAX;
}

function chainPartOk(obj) {
  if (!isSeq(obj.part, 1) || !isSeq(obj.parts, 1)) return false;
  if (obj.parts > CHAIN_PARTS_MAX || obj.part > obj.parts) return false;
  if (!Array.isArray(obj.lines) || obj.lines.length > 4096) return false;
  return obj.lines.every(chainLineOk);
}

export function chainFrames(lines) {
  if (!Array.isArray(lines) || lines.length > 4096) return null;
  let total = 0;
  for (const line of lines) {
    if (!chainLineOk(line)) return null;
    total += utf8Bytes(line);
    if (total > CHAIN_TOTAL_MAX) return null;
  }
  let parts = 1;
  for (let pass = 0; pass < 4; pass++) {
    const groups = [];
    let cur = [];
    for (const line of lines) {
      const next = cur.concat([line]);
      if (cur.length && utf8Bytes(JSON.stringify({ t: 'chain', v: 1, lines: next, part: groups.length + 1, parts })) > FRAME_MAX_BYTES) {
        groups.push(cur);
        cur = [line];
      } else {
        cur = next;
      }
    }
    if (cur.length || groups.length === 0) groups.push(cur);
    if (groups.length > CHAIN_PARTS_MAX) return null;
    if (groups.some((g) => utf8Bytes(JSON.stringify({ t: 'chain', v: 1, lines: g, part: 1, parts: groups.length })) > FRAME_MAX_BYTES)) return null;
    if (groups.length === parts) {
      return groups.map((g, i) => ({ t: 'chain', v: 1, lines: g, part: i + 1, parts: groups.length }));
    }
    parts = groups.length;
  }
  return null;
}

export function takeChainPart(acc, frame) {
  const state = acc || { parts: null, got: new Map() };
  if (!chainPartOk(frame)) return { ok: false, reason: 'chain-part' };
  if (state.parts == null) state.parts = frame.parts;
  if (frame.parts !== state.parts || state.got.has(frame.part)) return { ok: false, reason: 'chain-part' };
  state.got.set(frame.part, frame.lines);
  if (state.got.size < state.parts) return { ok: true, done: false, acc: state };
  const lines = [];
  let total = 0;
  for (let i = 1; i <= state.parts; i++) {
    for (const line of state.got.get(i)) {
      total += utf8Bytes(line);
      if (total > CHAIN_TOTAL_MAX || lines.length >= 4096) return { ok: false, reason: 'chain-size' };
      lines.push(line);
    }
  }
  return { ok: true, done: true, lines, acc: state };
}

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
