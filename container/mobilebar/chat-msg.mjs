
import { createHash, randomBytes } from 'node:crypto';
import { canonicalJson } from './chain-core.mjs';

export const CHAT_VERSION = 1;
export const CHAT_MSG_V2 = 2;
export const CHAT_MSG_VERSIONS = Object.freeze([1, 2]);
export const CHAT_TEXT_MAX = 16 * 1024;
export const CHAT_FRAME_MAX = 48 * 1024;
export const CHAT_KIND = 'text';

const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ULID_RE = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/;
const CONV_RE = /^[A-Za-z0-9_-]{43}$/;
const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;

function plain(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function githubIdOk(n) {
  return Number.isSafeInteger(n) && n >= 1;
}

export function chainIdOk(s) {
  return typeof s === 'string' && CONV_RE.test(s);
}

export function authorOk(v, author) {
  if (v === CHAT_VERSION) return githubIdOk(author);
  if (v === CHAT_MSG_V2) return chainIdOk(author);
  return false;
}

export function ulidOk(s) {
  return typeof s === 'string' && ULID_RE.test(s);
}

export function convOk(s) {
  return typeof s === 'string' && CONV_RE.test(s);
}

export function boxFpOk(s) {
  return typeof s === 'string' && FP_RE.test(s);
}

export function dmConv(a, b) {
  if (!githubIdOk(a) || !githubIdOk(b) || a === b) return null;
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  const text = canonicalJson([lo, hi]);
  if (text == null) return null;
  return createHash('sha256').update(text).digest('base64url');
}

export function dmConvChains(a, b) {
  if (!chainIdOk(a) || !chainIdOk(b) || a === b) return null;
  const lo = a < b ? a : b;
  const hi = a < b ? b : a;
  const text = canonicalJson([lo, hi]);
  if (text == null) return null;
  return createHash('sha256').update(text).digest('base64url');
}

export function convFor(v, pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  if (v === CHAT_VERSION) return dmConv(pair[0], pair[1]);
  if (v === CHAT_MSG_V2) return dmConvChains(pair[0], pair[1]);
  return null;
}

function hlcOk(h) {
  if (!plain(h)) return false;
  const keys = Object.keys(h);
  if (keys.length !== 2 || !Object.hasOwn(h, 't') || !Object.hasOwn(h, 'c')) return false;
  return Number.isSafeInteger(h.t) && h.t >= 0 && Number.isSafeInteger(h.c) && h.c >= 0;
}

export function messageShape(message) {
  if (!plain(message)) return null;
  const allowed = new Set(['author', 'box', 'conv', 'hlc', 'id', 'kind', 'reply_to', 'sent_at', 'text', 'v']);
  const keys = Object.keys(message);
  if (!keys.every((k) => allowed.has(k))) return null;
  for (const k of ['author', 'box', 'conv', 'hlc', 'id', 'kind', 'sent_at', 'text', 'v']) {
    if (!Object.hasOwn(message, k)) return null;
  }
  if (!CHAT_MSG_VERSIONS.includes(message.v)) return null;
  if (!authorOk(message.v, message.author)) return null;
  if (!boxFpOk(message.box)) return null;
  if (!convOk(message.conv)) return null;
  if (!ulidOk(message.id)) return null;
  if (!hlcOk(message.hlc)) return null;
  if (!Number.isSafeInteger(message.sent_at) || message.sent_at < 0) return null;
  if (message.kind !== CHAT_KIND) return null;
  if (typeof message.text !== 'string') return null;
  if (Buffer.byteLength(message.text, 'utf8') > CHAT_TEXT_MAX) return null;
  if (Object.hasOwn(message, 'reply_to')) {
    if (!ulidOk(message.reply_to) || message.reply_to === message.id) return null;
  }
  const clean = {
    author: message.author,
    box: message.box,
    conv: message.conv,
    hlc: { c: message.hlc.c, t: message.hlc.t },
    id: message.id,
    kind: CHAT_KIND,
    sent_at: message.sent_at,
    text: message.text,
    v: message.v,
  };
  if (Object.hasOwn(message, 'reply_to')) clean.reply_to = message.reply_to;
  const canonical = canonicalJson(clean);
  if (canonical == null) return null;
  return { message: JSON.parse(canonical), canonical };
}

function encodeCrockford(n, chars) {
  const out = Array(chars);
  let x = n;
  for (let i = chars - 1; i >= 0; i--) {
    out[i] = ULID_ALPHABET[Number(x % 32n)];
    x /= 32n;
  }
  return x === 0n ? out.join('') : null;
}

export function ulid(timeMs, random) {
  if (!Number.isSafeInteger(timeMs) || timeMs < 0 || timeMs > 0xffffffffffff) return null;
  const buf = random == null ? randomBytes(10) : random;
  if (!Buffer.isBuffer(buf) || buf.length !== 10) return null;
  const time = encodeCrockford(BigInt(timeMs), 10);
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  const tail = encodeCrockford(n, 16);
  if (!time || !tail) return null;
  const id = time + tail;
  return ulidOk(id) ? id : null;
}
