import { generateKeyPairSync, createPrivateKey, createPublicKey, sign as edSign, verify as cryptoVerify, createHash, KeyObject } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { browserGistId } from './github-identity.mjs';

const IDENTITY_FILE = process.env.TT_IDENTITY_FILE
  || join(process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether'), 'box-identity.json');

export function boxIdentityPath() { return IDENTITY_FILE; }

function enrollFingerprint(pubKey) {
  const der = pubKey.export({ type: 'spki', format: 'der' });
  return 'SHA256:' + createHash('sha256').update(der).digest('base64url');
}

function isPublicJwk(jwk) {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return false;
  const keys = Object.keys(jwk);
  if (keys.length !== 4) return false;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return false;
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || !jwk.x || !jwk.y) return false;
  return keys.every((k) => k === 'kty' || k === 'crv' || k === 'x' || k === 'y');
}

export function publicKeyFingerprint(pubJwk) {
  if (!isPublicJwk(pubJwk)) return null;
  try { return enrollFingerprint(createPublicKey({ key: pubJwk, format: 'jwk' })); }
  catch { return null; }
}

export function boxOwnFingerprint(configDir) {
  const override = process.env.TT_IDENTITY_FILE;
  const file = typeof override === 'string' && override
    ? override
    : (configDir ? join(configDir, 'box-identity.json') : boxIdentityPath());
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    return publicKeyFingerprint(raw && raw.pub);
  } catch {
    return null;
  }
}

let _id = null;

export function boxIdentity() {
  if (_id) return _id;
  try {
    let privKey, pubKey;
    try {
      const raw = JSON.parse(readFileSync(IDENTITY_FILE, 'utf8'));
      privKey = createPrivateKey({ key: raw.priv, format: 'jwk' });
      pubKey = createPublicKey(privKey);
    } catch (e) {
      if (existsSync(IDENTITY_FILE)) {
        console.error('[termtether/identity] identity file present but unreadable — refusing to rotate:', e.message);
        throw e;
      }
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      privKey = privateKey; pubKey = publicKey;
      const out = { v: 1, priv: privKey.export({ format: 'jwk' }), pub: pubKey.export({ format: 'jwk' }), fp: enrollFingerprint(pubKey) };
      mkdirSync(dirname(IDENTITY_FILE), { recursive: true, mode: 0o700 });
      writeFileSync(IDENTITY_FILE, JSON.stringify(out, null, 2), { mode: 0o600 });
      try { chmodSync(IDENTITY_FILE, 0o600); } catch (e) { console.warn('[termtether/identity] could not enforce 0600 on identity file:', e.message); }
      console.log('[termtether/identity] generated box identity key ->', IDENTITY_FILE);
    }
    const pubJwk = pubKey.export({ format: 'jwk' });
    const fp = enrollFingerprint(pubKey);
    let gist = null;
    try { const raw = JSON.parse(readFileSync(IDENTITY_FILE, 'utf8')); if (raw && raw.gist && raw.gist.id) gist = { id: String(raw.gist.id) }; } catch {}
    _id = { priv: privKey, pub: pubKey, pubJwk, fp, gist };
    console.log(`[termtether/identity] box identity ${fp}  (${gist ? 'published to GitHub in gist ' + gist.id + ' for the browser to verify' : 'not published to GitHub yet'})`);
    return _id;
  } catch (e) {
    console.error('[termtether/identity] unavailable (box authentication disabled):', e.message);
    return null;
  }
}

export function dtlsFingerprint(sdp) {
  const m = /^a=fingerprint:(\S+)\s+([0-9A-Fa-f:]+)/im.exec(String(sdp || ''));
  return m ? `${m[1].toLowerCase()} ${m[2].toUpperCase()}` : null;
}

export const NONCE_RE = /^[A-Za-z0-9-]{16,64}$/;
export function validNonce(nonce) {
  return typeof nonce === 'string' && NONCE_RE.test(nonce) ? nonce : null;
}

export function signAnswer(answerSdp, nonce = null) {
  const id = boxIdentity();
  if (!id) return null;
  const dtls = dtlsFingerprint(answerSdp);
  if (!dtls) return null;
  // SAFETY: no valid nonce, no signature. A signature over the bare fingerprint would make the box an
  const n = validNonce(nonce);
  if (!n) return null;
  const payload = `${dtls}\n${n}`;
  const sig = edSign('sha256', Buffer.from(payload, 'utf8'), { key: id.priv, dsaEncoding: 'ieee-p1363' });
  const att = { alg: 'ES256', pub: id.pubJwk, fp: id.fp, dtls, nonce: n, sig: sig.toString('base64url') };
  const gist = browserGistId({ configDir: dirname(IDENTITY_FILE), boxGist: id.gist && id.gist.id });
  if (gist) att.gist = gist;
  return att;
}

const COLLAB_PREFIX = 'tt-collab-v1';
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const DTLS_RE = /^[a-z0-9][a-z0-9.+-]{0,31} [0-9A-F]{2}(?::[0-9A-F]{2})+$/;
const COLLAB_ROLES = new Set(['open', 'join']);

function safeToken(s, max) {
  if (typeof s !== 'string' || s.length < 1 || s.length > max) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x21 || c > 0x7e) return false;
  }
  return true;
}

function collabPayload(fields, prefix = COLLAB_PREFIX) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null;
  const { rid, role, handle, peer_handle: peer, dtls_self: self, dtls_peer: other, n_o: nO, n_j: nJ } = fields;
  if (!safeToken(rid, 128) || !safeToken(nO, 128) || !safeToken(nJ, 128)) return null;
  if (typeof role !== 'string' || !COLLAB_ROLES.has(role)) return null;
  if (typeof handle !== 'string' || typeof peer !== 'string') return null;
  if (!HANDLE_RE.test(handle) || !HANDLE_RE.test(peer) || peer === handle) return null;
  if (typeof self !== 'string' || typeof other !== 'string') return null;
  if (self.length > 256 || other.length > 256 || !DTLS_RE.test(self) || !DTLS_RE.test(other)) return null;
  return [prefix, rid, role, handle, peer, self, other, nO, nJ].join('\n');
}

function signPayload(payload) {
  const id = boxIdentity();
  if (!id || !payload) return null;
  const sig = edSign('sha256', Buffer.from(payload, 'utf8'), { key: id.priv, dsaEncoding: 'ieee-p1363' });
  return { alg: 'ES256', pub: id.pubJwk, fp: id.fp, sig: sig.toString('base64url') };
}

function verifyPayload(pubJwk, sig, payload) {
  if (!payload || !isPublicJwk(pubJwk)) return false;
  if (typeof sig !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return false;
  let raw;
  try { raw = Buffer.from(sig, 'base64url'); } catch { return false; }
  if (raw.length !== 64) return false;
  try {
    return cryptoVerify('sha256', Buffer.from(payload, 'utf8'), {
      key: createPublicKey({ key: pubJwk, format: 'jwk' }),
      dsaEncoding: 'ieee-p1363',
    }, raw) === true;
  } catch { return false; }
}

export function signCollab(fields) {
  return signPayload(collabPayload(fields));
}

export function verifyCollab(pubJwk, sig, fields) {
  return verifyPayload(pubJwk, sig, collabPayload(fields));
}

const COLLAB_V2_PREFIX = 'tt-collab-v2';
const CHAIN_ID_RE = /^[A-Za-z0-9_-]{43}$/;

function collabPayloadV2(fields) {
  const base = collabPayload(fields, COLLAB_V2_PREFIX);
  if (!base) return null;
  const chain = fields.chain;
  const head = fields.head;
  const seq = fields.seq;
  if (typeof chain !== 'string' || !CHAIN_ID_RE.test(chain)) return null;
  if (typeof head !== 'string' || !CHAIN_ID_RE.test(head)) return null;
  if (!Number.isSafeInteger(seq) || seq < 1) return null;
  return `${base}\n${chain}\n${seq}\n${head}`;
}

export function signCollabV2(fields) {
  return signPayload(collabPayloadV2(fields));
}

export function verifyCollabV2(pubJwk, sig, fields) {
  return verifyPayload(pubJwk, sig, collabPayloadV2(fields));
}

const SYNC_HELLO_PREFIX = 'tt-sync-v1 hello';
const SYNC_REC_PREFIX = 'tt-sync-v1 rec';
export const SYNC_REC_MAX = 64 * 1024;

export function signSyncHello(fields) {
  return signPayload(collabPayload(fields, SYNC_HELLO_PREFIX));
}

export function verifySyncHello(pubJwk, sig, fields) {
  return verifyPayload(pubJwk, sig, collabPayload(fields, SYNC_HELLO_PREFIX));
}

function syncRecPayload(text) {
  if (typeof text !== 'string' || text.length < 2 || text.length > SYNC_REC_MAX || /[\r\n]/.test(text)) return null;
  return SYNC_REC_PREFIX + '\n' + text;
}

export function signSyncRecord(text) {
  return signPayload(syncRecPayload(text));
}

export function verifySyncRecord(pubJwk, sig, text) {
  return verifyPayload(pubJwk, sig, syncRecPayload(text));
}

export const CHAIN_ENTRY_DOMAIN = 'tt-chain-v1 entry';
export const CHAIN_JOIN_DOMAIN = 'tt-chain-v1 join';
const CHAIN_TEXT_MAX = 4096;

function chainText(domain, canonical) {
  if (typeof canonical !== 'string' || canonical.length < 2 || canonical.length > CHAIN_TEXT_MAX) return null;
  if (canonical.charCodeAt(0) !== 0x7b) return null;
  for (let i = 0; i < canonical.length; i++) {
    if (canonical.charCodeAt(i) < 0x20) return null;
  }
  return domain + '\n' + canonical;
}

const CHAIN_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function lowS(raw) {
  let s = 0n;
  for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(raw[i]);
  if (s <= (CHAIN_N >> 1n)) return raw;
  s = CHAIN_N - s;
  const out = Buffer.from(raw);
  for (let i = 63; i >= 32; i--) {
    out[i] = Number(s & 0xffn);
    s >>= 8n;
  }
  return out;
}

function chainSigOk(sig) {
  if (typeof sig !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return false;
  const raw = Buffer.from(sig, 'base64url');
  if (raw.length !== 64 || raw.toString('base64url') !== sig) return false;
  let s = 0n;
  for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(raw[i]);
  return s !== 0n && s <= (CHAIN_N >> 1n);
}

export function signEs256Jwk(privJwk, message) {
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

function signChainText(text) {
  const id = boxIdentity();
  if (!id || !text) return null;
  const raw = edSign('sha256', Buffer.from(text, 'utf8'), { key: id.priv, dsaEncoding: 'ieee-p1363' });
  return { alg: 'ES256', pub: id.pubJwk, fp: id.fp, sig: lowS(raw).toString('base64url') };
}

export function signChainEntry(canonical) {
  return signChainText(chainText(CHAIN_ENTRY_DOMAIN, canonical));
}

export function verifyChainEntry(pubJwk, sig, canonical) {
  if (!chainSigOk(sig)) return false;
  return verifyPayload(pubJwk, sig, chainText(CHAIN_ENTRY_DOMAIN, canonical));
}

export function signChainJoin(canonical) {
  return signChainText(chainText(CHAIN_JOIN_DOMAIN, canonical));
}

export function verifyChainJoin(pubJwk, sig, canonical) {
  if (!chainSigOk(sig)) return false;
  return verifyPayload(pubJwk, sig, chainText(CHAIN_JOIN_DOMAIN, canonical));
}

export function collabGistVerify() {
  return import('./gist-verify.mjs');
}

export function recordGist(gistId) {
  const raw = JSON.parse(readFileSync(IDENTITY_FILE, 'utf8'));
  raw.gist = { id: String(gistId) };
  writeFileSync(IDENTITY_FILE, JSON.stringify(raw, null, 2), { mode: 0o600 });
  try { chmodSync(IDENTITY_FILE, 0o600); } catch (e) { console.warn('[termtether/identity] could not enforce 0600 on identity file:', e.message); }
  if (_id) _id.gist = { id: String(gistId) };
}

export function clearGist() {
  let raw;
  try { raw = JSON.parse(readFileSync(IDENTITY_FILE, 'utf8')); }
  catch (e) {
    if (e && e.code === 'ENOENT') { if (_id) _id.gist = null; return; }
    throw e;
  }
  delete raw.gist;
  writeFileSync(IDENTITY_FILE, JSON.stringify(raw, null, 2), { mode: 0o600 });
  try { chmodSync(IDENTITY_FILE, 0o600); } catch (e) { console.warn('[termtether/identity] could not enforce 0600 on identity file:', e.message); }
  if (_id) _id.gist = null;
}

void KeyObject;
