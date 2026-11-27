import { randomBytes, createHash, createHmac } from 'node:crypto';
import { readFileSync, mkdirSync, unlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic, safeEqual } from './http-util.mjs';

export const LOCAL_HOST = '127.0.0.1';
export const DEFAULT_LOCAL_PORT = 4040;
export const LOCAL_PORT_SPAN = 20;
export const CODE_TTL_MS = 2 * 60 * 1000;
export const MAX_CODES = 8;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_SESSIONS = 32;
const SESSION_RE = /^[0-9a-f]{64}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const CODE_RE = /^[0-9a-f]{64}$/;
const PROOF_LABEL = 'termtether-local-proof\0';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export const NAME_RE = /^tt-[a-z2-7]{8,32}\.localhost$/;
export const validName = (n) => typeof n === 'string' && NAME_RE.test(n);

export function newLocalName(bytes = randomBytes(16)) {
  let out = '';
  for (let i = 0; i < 16; i++) out += B32[bytes[i] & 31];
  return `tt-${out}.localhost`;
}

export function localPaths(configDir) {
  if (!configDir) throw new Error('local mode: no config dir');
  return {
    state: join(configDir, 'local.json'),
    token: join(configDir, 'local-token'),
    codes: join(configDir, 'local-codes.json'),
    sessions: join(configDir, 'local-sessions.json'),
  };
}

export const validPort = (n) => Number.isInteger(n) && n >= 1024 && n <= 65535;

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function write0600(file, text) {
  writeFileAtomic(file, text, { mode: 0o600 });
  chmodSync(file, 0o600);
}

function ensureDir(configDir) {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
}

export function readLocalState(configDir) {
  const j = readJson(localPaths(configDir).state);
  const port = j && validPort(j.port) ? j.port : null;
  const name = j && validName(j.name) ? j.name : null;
  return { enabled: !!(j && j.enabled === true && port && name), port, name };
}

export function writeLocalState(configDir, { enabled, port, name }) {
  if (enabled && !validPort(port)) throw new Error(`local mode: bad port ${port}`);
  if (enabled && !validName(name)) throw new Error(`local mode: bad name ${name}`);
  ensureDir(configDir);
  const doc = { enabled: !!enabled, port: validPort(port) ? port : null, name: validName(name) ? name : null };
  write0600(localPaths(configDir).state, JSON.stringify(doc, null, 2) + '\n');
}

export function readToken(configDir) {
  let t;
  try { t = readFileSync(localPaths(configDir).token, 'utf8').trim(); } catch { return null; }
  return TOKEN_RE.test(t) ? t : null;
}

export function rotateToken(configDir) {
  ensureDir(configDir);
  const t = randomBytes(32).toString('hex');
  write0600(localPaths(configDir).token, t + '\n');
  revokeSessions(configDir);
  revokeCodes(configDir);
  return t;
}

export function ensureToken(configDir) {
  return readToken(configDir) || rotateToken(configDir);
}

export function deleteSecrets(configDir) {
  const p = localPaths(configDir);
  for (const f of [p.token, p.codes, p.sessions]) { try { unlinkSync(f); } catch { /* empty */ } }
}

export const checkToken = (expected, offered) =>
  !!expected && typeof offered === 'string' && TOKEN_RE.test(offered) && safeEqual(offered, expected);

const hashCode = (code) => createHash('sha256').update(code).digest('hex');

function liveCodes(configDir, now) {
  const j = readJson(localPaths(configDir).codes);
  const list = j && Array.isArray(j.codes) ? j.codes : [];
  return list.filter((c) => c && typeof c.h === 'string' && Number.isFinite(c.exp) && c.exp > now);
}

export function mintCode(configDir, now = Date.now()) {
  ensureDir(configDir);
  const code = randomBytes(32).toString('hex');
  const codes = [...liveCodes(configDir, now), { h: hashCode(code), exp: now + CODE_TTL_MS }].slice(-MAX_CODES);
  write0600(localPaths(configDir).codes, JSON.stringify({ codes }) + '\n');
  return code;
}

export function redeemCode(configDir, code, now = Date.now()) {
  if (typeof code !== 'string' || !CODE_RE.test(code)) return false;
  const h = hashCode(code);
  const live = liveCodes(configDir, now);
  const hit = live.find((c) => safeEqual(c.h, h));
  if (!hit) return false;
  write0600(localPaths(configDir).codes, JSON.stringify({ codes: live.filter((c) => c !== hit) }) + '\n');
  return true;
}

const SESSION_LABEL = 'termtether-local-session\0';
export const SESSION_KEY_BYTES = 32;
export const newSessionKey = () => randomBytes(SESSION_KEY_BYTES);
const PROCESS_SESSION_KEY = newSessionKey();
const validKey = (key) => Buffer.isBuffer(key) && key.length === SESSION_KEY_BYTES;
const sessionTag = (token, key, id) => createHmac('sha256', token).update(SESSION_LABEL).update(key).update(id).digest('hex');

function liveSessions(configDir, now) {
  const j = readJson(localPaths(configDir).sessions);
  const list = j && Array.isArray(j.sessions) ? j.sessions : [];
  return list.filter((x) => x && typeof x.h === 'string' && Number.isFinite(x.exp) && x.exp > now);
}

export function mintSession(configDir, token, now = Date.now(), key = PROCESS_SESSION_KEY) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new Error('local mode: no token to bind the session to');
  if (!validKey(key)) throw new Error('local mode: no start key to bind the session to');
  ensureDir(configDir);
  const id = randomBytes(32).toString('hex');
  const sessions = [...liveSessions(configDir, now), { h: sessionTag(token, key, id), exp: now + SESSION_TTL_MS }].slice(-MAX_SESSIONS);
  write0600(localPaths(configDir).sessions, JSON.stringify({ sessions }) + '\n');
  return id;
}

export function checkSession(configDir, token, id, now = Date.now(), key = PROCESS_SESSION_KEY) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return false;
  if (typeof id !== 'string' || !SESSION_RE.test(id)) return false;
  if (!validKey(key)) return false;
  const h = sessionTag(token, key, id);
  return liveSessions(configDir, now).some((x) => safeEqual(x.h, h));
}

export function revokeSessions(configDir) {
  try { unlinkSync(localPaths(configDir).sessions); } catch { /* empty */ }
}

export function revokeCodes(configDir) {
  try { unlinkSync(localPaths(configDir).codes); } catch { /* empty */ }
}

export const LOCAL_OWNER_SUB = 'local:owner';

const TICKET_LABEL = 'termtether-local-ctrl\0';
export const TICKET_RE = /^[0-9a-f]{64}$/;
export function ctrlTicket(token, fingerprint, nonce) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new Error('local mode: no token to bind the ticket to');
  if (!fingerprint || !nonce) throw new Error('local mode: a ticket needs a fingerprint and a nonce');
  return createHmac('sha256', token).update(TICKET_LABEL + fingerprint + '\0' + nonce).digest('hex');
}

export const NONCE_RE = /^[0-9a-f]{32,128}$/;
export function proofFor(token, nonce) {
  return createHmac('sha256', token).update(PROOF_LABEL + nonce).digest('hex');
}

export function localUrl(name, port, code) {
  if (!validName(name)) throw new Error(`local mode: bad name ${name}`);
  if (!validPort(port)) throw new Error(`local mode: bad port ${port}`);
  if (!CODE_RE.test(code)) throw new Error('local mode: bad code');
  return `http://${name}:${port}/#${code}`;
}
