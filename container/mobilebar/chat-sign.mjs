
import { createPrivateKey, createPublicKey, sign as edSign, verify as cryptoVerify } from 'node:crypto';
import { canonicalJson, parseCanonical } from './chain-core.mjs';
import { CHAT_FRAME_MAX, messageShape } from './chat-msg.mjs';

export const CHAT_MSG_DOMAIN = 'tt-chat-v1 msg';
export const CHAT_DOMAIN_DELIVERED = 'tt-chat-v1 rcpt-delivered';
export const CHAT_DOMAIN_READ = 'tt-chat-v1 rcpt-read';
export const CHAT_DOMAIN_BYE = 'tt-chat-v1 bye';
export const CHAT_DOMAIN_PRESENCE = 'tt-chat-v1 presence';
const BODY_DOMAINS = new Set([CHAT_DOMAIN_DELIVERED, CHAT_DOMAIN_READ, CHAT_DOMAIN_BYE, CHAT_DOMAIN_PRESENCE]);

const SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function plain(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function isPublicJwk(jwk) {
  if (!plain(jwk)) return false;
  const keys = Object.keys(jwk);
  if (keys.length !== 4) return false;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return false;
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') return false;
  return keys.every((k) => k === 'kty' || k === 'crv' || k === 'x' || k === 'y');
}

function sigS(raw) {
  let s = 0n;
  for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(raw[i]);
  return s;
}

function lowS(raw) {
  let s = sigS(raw);
  if (s <= (P256_N >> 1n)) return raw;
  s = P256_N - s;
  const out = Buffer.from(raw);
  for (let i = 63; i >= 32; i--) {
    out[i] = Number(s & 0xffn);
    s >>= 8n;
  }
  return out;
}

function signEs256(privJwk, message) {
  let key;
  try {
    key = createPrivateKey({ key: privJwk, format: 'jwk' });
  } catch {
    return null;
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
  const raw = edSign('sha256', Buffer.from(message, 'utf8'), { key, dsaEncoding: 'ieee-p1363' });
  return lowS(raw).toString('base64url');
}

function verifyEs256(pubJwk, sig, message) {
  if (!isPublicJwk(pubJwk)) return false;
  if (typeof sig !== 'string' || !SIG_RE.test(sig)) return false;
  const raw = Buffer.from(sig, 'base64url');
  if (raw.length !== 64 || raw.toString('base64url') !== sig) return false;
  const s = sigS(raw);
  if (s === 0n || s > (P256_N >> 1n)) return false;
  try {
    return cryptoVerify('sha256', Buffer.from(message, 'utf8'), {
      key: createPublicKey({ key: pubJwk, format: 'jwk' }),
      dsaEncoding: 'ieee-p1363',
    }, raw) === true;
  } catch {
    return false;
  }
}

function fail(rule) {
  return { ok: false, rule };
}

export function openSignedLine(line) {
  if (typeof line !== 'string') return fail('canonical');
  if (Buffer.byteLength(line, 'utf8') > CHAT_FRAME_MAX) return fail('frame');
  const parsed = parseCanonical(line);
  if (!plain(parsed)) return fail('canonical');
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || !Object.hasOwn(parsed, 'p') || !Object.hasOwn(parsed, 'sig')) return fail('canonical');
  if (typeof parsed.sig !== 'string') return fail('canonical');
  const shaped = messageShape(parsed.p);
  if (!shaped) return fail('shape');
  if (shaped.canonical !== canonicalJson(parsed.p)) return fail('canonical');
  return { ok: true, message: shaped.message, canonical: shaped.canonical, sig: parsed.sig };
}

export function signChatMessage(privJwk, message) {
  const shaped = messageShape(message);
  if (!shaped) return null;
  const sig = signEs256(privJwk, CHAT_MSG_DOMAIN + '\n' + shaped.canonical);
  if (!sig) return null;
  const line = canonicalJson({ p: shaped.message, sig });
  if (line == null || Buffer.byteLength(line, 'utf8') > CHAT_FRAME_MAX) return null;
  return line;
}

export function verifyChatSignature(pubJwk, line) {
  const opened = openSignedLine(line);
  if (!opened.ok) return opened;
  if (!verifyEs256(pubJwk, opened.sig, CHAT_MSG_DOMAIN + '\n' + opened.canonical)) return fail('sig');
  return { ok: true, message: opened.message };
}

function bodyText(domain, canonical) {
  if (!BODY_DOMAINS.has(domain) || typeof canonical !== 'string') return null;
  if (Buffer.byteLength(canonical, 'utf8') > CHAT_FRAME_MAX) return null;
  const parsed = parseCanonical(canonical);
  if (!plain(parsed) || canonicalJson(parsed) !== canonical) return null;
  return domain + '\n' + canonical;
}

export function signChatBody(privJwk, domain, canonical) {
  const text = bodyText(domain, canonical);
  return text == null ? null : signEs256(privJwk, text);
}

export function verifyChatBody(pubJwk, sig, domain, canonical) {
  const text = bodyText(domain, canonical);
  return text != null && verifyEs256(pubJwk, sig, text);
}
