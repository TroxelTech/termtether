
import { canonicalJson, parseCanonical } from './chain-core.mjs';
import { CHAT_FRAME_MAX, CHAT_MSG_VERSIONS, CHAT_VERSION, convOk, ulidOk } from './chat-msg.mjs';
import {
  CHAT_DOMAIN_BYE, CHAT_DOMAIN_DELIVERED, CHAT_DOMAIN_PRESENCE, CHAT_DOMAIN_READ, openSignedLine,
  signChatBody, verifyChatBody,
} from './chat-sign.mjs';

export const CHAT_LABEL = 'chat';
export const PRESENCE_STATES = Object.freeze(['active', 'away', 'offline']);
export const FRAME_DOMAINS = Object.freeze({
  'rcpt-delivered': CHAT_DOMAIN_DELIVERED,
  'rcpt-read': CHAT_DOMAIN_READ,
  presence: CHAT_DOMAIN_PRESENCE,
  bye: CHAT_DOMAIN_BYE,
});
const SIGNED_TYPES = new Set(['msg', ...Object.keys(FRAME_DOMAINS)]);
const CHAIN_KEYS = ['lines', 'part', 'parts', 't', 'v'];

const refuse = (reason) => ({ ok: false, reason });
const ms = (n) => Number.isSafeInteger(n) && n >= 0;

function plain(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function keysAre(obj, want) {
  const keys = Object.keys(obj).sort();
  return keys.length === want.length && keys.every((k, i) => k === want[i]);
}

function hlcOk(h) {
  return plain(h) && keysAre(h, ['c', 't']) && ms(h.t) && ms(h.c);
}

export function bodyShape(t, body) {
  if (!plain(body) || body.v !== CHAT_VERSION || !convOk(body.conv)) return null;
  if (t === 'rcpt-delivered') {
    return keysAre(body, ['conv', 'delivered_at', 'id', 'v']) && ulidOk(body.id) && ms(body.delivered_at) ? body : null;
  }
  if (t === 'rcpt-read') {
    return keysAre(body, ['conv', 'read_at', 'up_to_hlc', 'v']) && hlcOk(body.up_to_hlc) && ms(body.read_at) ? body : null;
  }
  if (t === 'presence') {
    return keysAre(body, ['at', 'conv', 'state', 'v']) && PRESENCE_STATES.includes(body.state) && ms(body.at) ? body : null;
  }
  if (t === 'bye') return keysAre(body, ['conv', 'v']) ? body : null;
  return null;
}

export function msgFrame(line) {
  const opened = openSignedLine(line);
  if (!opened.ok) return null;
  return frameText('msg', opened.message, opened.sig);
}

export function bodyFrame(t, body, privJwk) {
  const shaped = bodyShape(t, body);
  if (!shaped) return null;
  const canonical = canonicalJson(shaped);
  const sig = canonical == null ? null : signChatBody(privJwk, FRAME_DOMAINS[t], canonical);
  return sig ? frameText(t, shaped, sig) : null;
}

function frameText(t, p, sig) {
  const text = canonicalJson({ p, sig, t });
  if (text == null || Buffer.byteLength(text, 'utf8') > CHAT_FRAME_MAX) return null;
  return text;
}

export function parseChatFrame(raw) {
  if (typeof raw !== 'string') return refuse('binary');
  if (Buffer.byteLength(raw, 'utf8') > CHAT_FRAME_MAX) return refuse('too-large');
  let obj;
  try { obj = JSON.parse(raw); } catch { return refuse('json'); }
  if (!plain(obj)) return refuse('shape');
  if (obj.t === 'hello') return { ok: true, kind: 'hello', frame: obj };
  if (obj.t === 'chain') {
    if (!keysAre(obj, CHAIN_KEYS) || obj.v !== 1) return refuse('shape');
    return { ok: true, kind: 'chain', frame: obj };
  }
  if (!SIGNED_TYPES.has(obj.t)) return refuse('unknown-type');
  const parsed = parseCanonical(raw);
  if (!plain(parsed) || canonicalJson(parsed) !== raw) return refuse('canonical');
  if (!keysAre(parsed, ['p', 'sig', 't']) || typeof parsed.sig !== 'string') return refuse('shape');
  if (parsed.t === 'msg') {
    const line = canonicalJson({ p: parsed.p, sig: parsed.sig });
    const opened = line == null ? null : openSignedLine(line);
    if (!opened || !opened.ok) return refuse('shape');
    return { ok: true, kind: 'signed', t: 'msg', body: opened.message, sig: parsed.sig, line };
  }
  const body = bodyShape(parsed.t, parsed.p);
  if (!body) return refuse('shape');
  return { ok: true, kind: 'signed', t: parsed.t, body, sig: parsed.sig };
}

export function verifyBodyFrame(parsed, pubJwk) {
  if (!parsed || parsed.kind !== 'signed' || !FRAME_DOMAINS[parsed.t]) return false;
  const canonical = canonicalJson(parsed.body);
  return canonical != null && verifyChatBody(pubJwk, parsed.sig, FRAME_DOMAINS[parsed.t], canonical);
}

export function chatCapsFrame() {
  return canonicalJson({ chat: [...CHAT_MSG_VERSIONS], t: 'caps', v: 1 });
}

export function parseChatCaps(raw) {
  if (typeof raw !== 'string' || raw.length > 256) return null;
  let obj;
  try { obj = JSON.parse(raw); } catch { return null; }
  if (!plain(obj) || !keysAre(obj, ['chat', 't', 'v']) || obj.t !== 'caps' || obj.v !== 1) return null;
  if (!Array.isArray(obj.chat) || obj.chat.length > 8) return null;
  if (!obj.chat.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 99)) return null;
  return [...new Set(obj.chat)].filter((n) => CHAT_MSG_VERSIONS.includes(n)).sort((a, b) => a - b);
}
