
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';

export const CHAIN_ENTRY_DOMAIN = 'tt-chain-v1 entry';
export const CHAIN_JOIN_DOMAIN = 'tt-chain-v1 join';

export const CHAIN_LIMITS = Object.freeze({
  maxActive: 10,
  maxEntries: 4096,
  maxBytes: 1024 * 1024,
  maxLineBytes: 4096,
});

const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
const PUB_RE = /^[A-Za-z0-9_-]{43}$/;
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const fail = (rule) => ({ ok: false, rule });

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isPublicCoord(v) {
  if (typeof v !== 'string' || !PUB_RE.test(v)) return false;
  const raw = Buffer.from(v, 'base64url');
  return raw.length === 32 && raw.toString('base64url') === v;
}

function isPublicJwk(jwk) {
  if (!isObj(jwk)) return false;
  const keys = Object.keys(jwk);
  if (keys.length !== 4) return false;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return false;
  if (!isPublicCoord(jwk.x) || !isPublicCoord(jwk.y)) return false;
  return keys.every((k) => k === 'kty' || k === 'crv' || k === 'x' || k === 'y');
}

export function publicKeyFingerprint(pubJwk) {
  if (!isPublicJwk(pubJwk)) return null;
  try {
    const der = createPublicKey({ key: pubJwk, format: 'jwk' }).export({ type: 'spki', format: 'der' });
    return 'SHA256:' + createHash('sha256').update(der).digest('base64url');
  } catch {
    return null;
  }
}

export function canonicalJson(value) {
  try {
    return serialize(value);
  } catch {
    return null;
  }
}

function validUnicode(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(++i);
      if (!(n >= 0xdc00 && n <= 0xdfff)) throw new Error('surrogate');
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw new Error('surrogate');
    }
  }
}

function serialize(value) {
  if (value === null || value === undefined) throw new Error('null');
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'string') {
    validUnicode(value);
    return JSON.stringify(value);
  }
  if (t === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('num');
    return JSON.stringify(value);
  }
  if (t !== 'object') throw new Error('type');
  if (Array.isArray(value)) {
    const parts = [];
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) throw new Error('hole');
      parts.push(serialize(value[i]));
    }
    return '[' + parts.join(',') + ']';
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error('proto');
  if (Object.getOwnPropertySymbols(value).length) throw new Error('symbol');
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts = [];
  for (const k of keys) {
    validUnicode(k);
    const child = value[k];
    if (child === undefined) throw new Error('undef');
    parts.push(JSON.stringify(k) + ':' + serialize(child));
  }
  return '{' + parts.join(',') + '}';
}

export function parseCanonical(text) {
  if (typeof text !== 'string' || text.length < 1) return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const again = canonicalJson(value);
  if (again == null || again !== text) return null;
  return value;
}

export function entryHash(payloadCanonical) {
  if (typeof payloadCanonical !== 'string') return null;
  return createHash('sha256').update(Buffer.from(payloadCanonical, 'utf8')).digest('base64url');
}

function sigS(raw) {
  let s = 0n;
  for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(raw[i]);
  return s;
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

function samePub(a, b) {
  const ca = canonicalJson(a);
  return ca != null && ca === canonicalJson(b);
}

export function joinCanonical(req) {
  if (!isObj(req)) return null;
  const keys = Object.keys(req);
  if (keys.length !== 4 || !keys.every((k) => k === 'chain' || k === 'fp' || k === 'pub' || k === 'ctime')) return null;
  if (typeof req.chain !== 'string' || !HASH_RE.test(req.chain)) return null;
  if (typeof req.fp !== 'string' || !FP_RE.test(req.fp)) return null;
  if (!Number.isSafeInteger(req.ctime) || req.ctime < 0) return null;
  if (publicKeyFingerprint(req.pub) !== req.fp) return null;
  return canonicalJson({ chain: req.chain, ctime: req.ctime, fp: req.fp, pub: req.pub });
}

export function verifyJoin(req, sig) {
  const canonical = joinCanonical(req);
  if (canonical == null) return false;
  return verifyEs256(req.pub, sig, CHAIN_JOIN_DOMAIN + '\n' + canonical);
}

export function lineOf(payload, sig, pubJwk) {
  const canonical = canonicalJson(payload);
  if (canonical == null || canonical.charCodeAt(0) !== 0x7b) return null;
  if (!isObj(payload) || publicKeyFingerprint(pubJwk) !== payload.signer) return null;
  if (!verifyEs256(pubJwk, sig, CHAIN_ENTRY_DOMAIN + '\n' + canonical)) return null;
  return canonicalJson({ p: JSON.parse(canonical), sig });
}

export function buildJoin(req, sig) {
  const canonical = joinCanonical(req);
  if (canonical == null) return null;
  const parsed = JSON.parse(canonical);
  if (!verifyJoin(parsed, sig)) return null;
  return { req: parsed, sig };
}

function payloadRule(p) {
  if (!isObj(p)) return 'types';
  const keys = Object.keys(p);
  const need = ['v', 'chain', 'seq', 'prev', 'type', 'signer', 'ctime', 'body'];
  if (keys.length !== need.length || !need.every((k) => Object.hasOwn(p, k))) return 'types';
  if (!Number.isSafeInteger(p.v)) return 'types';
  if (p.v !== 1) return 'version';
  if (typeof p.chain !== 'string' || typeof p.prev !== 'string' || typeof p.type !== 'string') return 'types';
  if (!Number.isSafeInteger(p.seq) || p.seq < 1) return 'seq';
  if (typeof p.signer !== 'string' || !FP_RE.test(p.signer)) return 'signer';
  if (!Number.isSafeInteger(p.ctime) || p.ctime < 0) return 'types';
  if (!isObj(p.body)) return 'types';
  return null;
}

function keyRule(key) {
  if (!isObj(key)) return 'types';
  const keys = Object.keys(key);
  if (keys.length !== 2 || !Object.hasOwn(key, 'pub') || !Object.hasOwn(key, 'fp')) return 'types';
  if (typeof key.fp !== 'string') return 'types';
  if (!isPublicJwk(key.pub)) return 'pub';
  if (publicKeyFingerprint(key.pub) !== key.fp) return 'fp';
  return null;
}

function eldestBody(body) {
  const keys = Object.keys(body);
  if (keys.length !== 2 || !Object.hasOwn(body, 'github_id') || !Object.hasOwn(body, 'key')) return 'types';
  if (!Number.isSafeInteger(body.github_id) || body.github_id < 1) return 'types';
  return keyRule(body.key);
}

function hashAt(lines, seq) {
  const parsed = parseCanonical(lines[seq - 1]);
  if (!parsed) return null;
  const payload = canonicalJson(parsed.p);
  if (payload == null) return null;
  return entryHash(payload);
}

function chainExtends(longer, shorter) {
  if (longer.chain !== shorter.chain || longer.seq < shorter.seq) return false;
  return hashAt(longer.lines, shorter.seq) === shorter.head;
}

export function verifyChain(lines) {
  const cap = CHAIN_LIMITS;
  if (!Array.isArray(lines)) return fail('line-shape');
  if (lines.length > cap.maxEntries) return fail('length');
  if (lines.length === 0) return fail('dead');

  let total = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (typeof line !== 'string') return fail('line-shape');
    const n = Buffer.byteLength(line, 'utf8');
    if (n > cap.maxLineBytes) return fail('line-size');
    total += n;
    if (total > cap.maxBytes) return fail('size');
  }

  const seen = new Set();
  const active = new Map();
  let chain = null;
  let prevHash = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const parsed = parseCanonical(line);
    if (!parsed) return fail('canonical');
    const keys = Object.keys(parsed);
    if (keys.length !== 2 || !Object.hasOwn(parsed, 'p') || !Object.hasOwn(parsed, 'sig')) return fail('line-shape');
    if (typeof parsed.sig !== 'string' || !SIG_RE.test(parsed.sig)) return fail('sig');

    const payload = canonicalJson(parsed.p);
    if (payload == null) return fail('canonical');
    const shape = payloadRule(parsed.p);
    if (shape) return fail(shape);
    const p = parsed.p;
    const hash = entryHash(payload);

    if (p.seq !== i + 1) return fail('seq');
    if (p.prev !== prevHash) return fail('prev');

    if (i === 0) {
      if (p.type !== 'eldest') return fail('type');
      if (p.chain !== '') return fail('chain');
      const body = eldestBody(p.body);
      if (body) return fail(body);
      if (p.signer !== p.body.key.fp) return fail('signer');
      if (!verifyEs256(p.body.key.pub, parsed.sig, CHAIN_ENTRY_DOMAIN + '\n' + payload)) return fail('sig');
      chain = hash;
      seen.add(p.body.key.fp);
      if (active.size >= cap.maxActive) return fail('active-cap');
      active.set(p.body.key.fp, p.body.key.pub);
    } else {
      if (p.chain !== chain) return fail('chain');
      if (p.type !== 'box.add' && p.type !== 'box.revoke') return fail('type');
      const signerPub = active.get(p.signer);
      if (!signerPub) return fail('signer');
      if (!verifyEs256(signerPub, parsed.sig, CHAIN_ENTRY_DOMAIN + '\n' + payload)) return fail('sig');
      const applied = applyEntry(p, active, seen, chain);
      if (applied) return fail(applied);
    }

    if (active.size < 1) return fail('dead');
    prevHash = hash;
  }

  return {
    ok: true,
    active: [...active.keys()].sort(),
    keys: [...active.entries()].map(([fp, pub]) => ({ fp, pub })).sort((a, b) => (a.fp < b.fp ? -1 : a.fp > b.fp ? 1 : 0)),
    chain,
    head: prevHash,
    seq: lines.length,
  };
}

function applyEntry(p, active, seen, chain) {
  if (p.type === 'box.revoke') {
    const keys = Object.keys(p.body);
    if (keys.length !== 1 || !Object.hasOwn(p.body, 'fp')) return 'types';
    if (typeof p.body.fp !== 'string' || !FP_RE.test(p.body.fp)) return 'types';
    if (!active.has(p.body.fp)) return 'not-active';
    active.delete(p.body.fp);
    return null;
  }
  const keys = Object.keys(p.body);
  if (keys.length !== 2 || !Object.hasOwn(p.body, 'key') || !Object.hasOwn(p.body, 'join')) return 'types';
  const keyErr = keyRule(p.body.key);
  if (keyErr) return keyErr;
  const join = p.body.join;
  if (!isObj(join)) return 'types';
  const jk = Object.keys(join);
  if (jk.length !== 2 || !Object.hasOwn(join, 'req') || !Object.hasOwn(join, 'sig')) return 'types';
  if (typeof join.sig !== 'string') return 'join';
  const req = join.req;
  const canonical = joinCanonical(req);
  if (canonical == null || !verifyEs256(p.body.key.pub, join.sig, CHAIN_JOIN_DOMAIN + '\n' + canonical)) return 'join';
  if (req.chain !== chain || req.fp !== p.body.key.fp || !samePub(req.pub, p.body.key.pub)) return 'join';
  if (seen.has(p.body.key.fp)) return 'replay';
  if (active.size >= CHAIN_LIMITS.maxActive) return 'active-cap';
  seen.add(p.body.key.fp);
  active.set(p.body.key.fp, p.body.key.pub);
  return null;
}

export function chooseCopy(copies, pin = null, expectChain = null) {
  if (!Array.isArray(copies)) return fail('no-chain');
  if (typeof expectChain !== 'string' || !HASH_RE.test(expectChain)) return fail('no-chain');

  const pinOk = pin == null || (
    isObj(pin) && Number.isSafeInteger(pin.seq) && pin.seq >= 1 && typeof pin.hash === 'string'
    && (pin.chain == null || typeof pin.chain === 'string')
  );
  if (!pinOk) return fail('chain-rollback');
  if (pin != null && pin.chain != null && pin.chain !== expectChain) return fail('chain-reset');

  const valid = [];
  for (const lines of copies) {
    const result = verifyChain(lines);
    if (!result.ok) continue;
    if (result.chain !== expectChain) continue;
    valid.push({ lines, ...result });
  }
  if (!valid.length) return fail('no-chain');

  const extendsPin = (copy) => {
    if (pin == null) return true;
    if (pin.chain != null && copy.chain !== pin.chain) return false;
    if (copy.seq < pin.seq) return false;
    return hashAt(copy.lines, pin.seq) === pin.hash;
  };

  const qualified = valid.filter(extendsPin);
  if (pin != null && !qualified.length) {
    if (pin.chain != null && valid.every((copy) => copy.chain !== pin.chain)) return fail('chain-reset');
    const conflicts = valid.some((copy) => copy.seq >= pin.seq && hashAt(copy.lines, pin.seq) !== pin.hash);
    return fail(conflicts ? 'chain-fork' : 'chain-rollback');
  }

  for (let i = 0; i < qualified.length; i++) {
    for (let j = i + 1; j < qualified.length; j++) {
      const a = qualified[i];
      const b = qualified[j];
      if (!chainExtends(a, b) && !chainExtends(b, a)) return fail('chain-fork');
    }
  }
  qualified.sort((a, b) => a.seq - b.seq);
  const best = qualified[qualified.length - 1];
  return {
    ok: true,
    lines: best.lines,
    active: best.active,
    chain: best.chain,
    head: best.head,
    seq: best.seq,
  };
}
