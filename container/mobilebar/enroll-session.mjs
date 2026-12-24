import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFileAtomic } from './http-util.mjs';
import { join } from 'node:path';
import { TICKET } from './install-rules.mjs';

export const REDEEM_PREFIX = 'tt-enroll-redeem-v1';
export const SESSION_START_PREFIX = 'tt-enroll-start-session-v1';
export const TICKET_RE = new RegExp(`^${TICKET.prefix}[${TICKET.chars}]{${TICKET.length}}$`);
export const SESSION_ID_RE = /^[0-9a-f]{64}$/;
export const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const KEY_NAME = 'key.pem';
const SESSION_NAME = 'session.json';

export function sessionDir(home, product) {
  return join(home, '.local', 'state', product, 'enroll-session');
}

const TICKET_ANY_LENGTH = new RegExp(`${TICKET.prefix}[${TICKET.chars}]+`, 'g');
export function redactTicket(text) {
  return String(text == null ? '' : text).replace(TICKET_ANY_LENGTH, `${TICKET.prefix}…`);
}

export function ticketHash(ticket) {
  return createHash('sha256').update(String(ticket), 'utf8').digest('hex');
}

export function redeemPayload(ticket, sigAt) {
  return `${REDEEM_PREFIX}\n${ticketHash(ticket)}\n${sigAt}`;
}

export function sessionStartPayload(sessionId, sigAt) {
  return `${SESSION_START_PREFIX}\n${sessionId}\n${sigAt}`;
}

export function nextSigAt(last, nowSec = Math.floor(Date.now() / 1000)) {
  const now = Number.isSafeInteger(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  return Number.isSafeInteger(last) ? Math.max(now, last + 1) : now;
}

export function dashboardPointer(base) {
  const b = String(base || 'termtether.io').replace(/\/+$/, '').replace(/^https?:\/\//, '');
  const url = `https://${b}/dashboard`;
  return {
    url,
    message: `This setup command has expired or was already used. Get a new one from your dashboard: ${url}`,
  };
}

const TICKET_IN_TEXT = new RegExp(`(?<![${TICKET.chars}])${TICKET.prefix}[${TICKET.chars}]{${TICKET.length}}(?![${TICKET.chars}])`, 'g');
export function ticketFrom(input) {
  const s = typeof input === 'string' ? input.trim() : '';
  if (!s || TICKET_RE.test(s)) return s;
  const found = s.match(TICKET_IN_TEXT) || [];
  return found.length === 1 ? found[0] : s;
}

export function closedSessionMessage(base) {
  const p = dashboardPointer(base);
  return `The setup session an earlier run left on this machine has ended (a newer setup command was made, or it expired). It was removed. Run the newest setup command from your dashboard: ${p.url}`;
}

export function incompleteSetupMessage() {
  return "This setup command looks incomplete (the TT_ENROLL=… part was cut off). Copy it again from the tile; it still works for 60 minutes if you haven't run it.";
}

export function generateKeyPem() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return privateKey.export({ type: 'pkcs8', format: 'pem' });
}

export function publicJwkFromPem(pem) {
  const priv = createPrivateKey(pem);
  if (priv.asymmetricKeyType !== 'ec' || priv.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
  const { kty, crv, x, y } = createPublicKey(priv).export({ format: 'jwk' });
  if (kty !== 'EC' || crv !== 'P-256' || !x || !y) return null;
  return { kty, crv, x, y };
}

export function signRaw(pem, payload) {
  const sig = edSign('sha256', Buffer.from(String(payload), 'utf8'), { key: createPrivateKey(pem), dsaEncoding: 'ieee-p1363' });
  return sig.toString('base64url');
}

function assertPrivateDir(dir) {
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink()) {
      const err = new Error('enroll session directory is a symlink');
      err.code = 'ELOOP';
      throw err;
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') throw e;
  }
}

function ensureDir(dir) {
  assertPrivateDir(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertPrivateDir(dir);
  chmodSync(dir, 0o700);
}

function assertNotSymlink(p) {
  try {
    if (lstatSync(p).isSymbolicLink()) {
      const err = new Error('enroll session file is a symlink');
      err.code = 'ELOOP';
      throw err;
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') throw e;
  }
}

export function writeKey(dir, pem) {
  ensureDir(dir);
  const p = join(dir, KEY_NAME);
  assertNotSymlink(p);
  writeFileSync(p, pem, { mode: 0o600 });
  chmodSync(p, 0o600);
}

export function readKey(dir) {
  const p = join(dir, KEY_NAME);
  assertNotSymlink(p);
  return readFileSync(p);
}

function sessionObject(obj) {
  const out = {
    session_id: obj.session_id,
    handle: obj.handle,
    kind: obj.kind,
    owner_hint: obj.owner_hint == null ? null : obj.owner_hint,
    expires_at: obj.expires_at,
  };
  if (Number.isSafeInteger(obj.last_sig_at)) out.last_sig_at = obj.last_sig_at;
  return out;
}

export function writeSession(dir, obj) {
  ensureDir(dir);
  const p = join(dir, SESSION_NAME);
  assertNotSymlink(p);
  writeFileAtomic(p, `${JSON.stringify(sessionObject(obj))}\n`, { mode: 0o600 });
  chmodSync(p, 0o600);
  chmodSync(dir, 0o700);
}

export function readSession(dir) {
  const p = join(dir, SESSION_NAME);
  assertNotSymlink(p);
  let j;
  try { j = JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  if (typeof j.session_id !== 'string' || !SESSION_ID_RE.test(j.session_id)) return null;
  if (typeof j.handle !== 'string' || !HANDLE_RE.test(j.handle)) return null;
  if (j.kind !== 'first' && j.kind !== 'replace') return null;
  if (!Number.isSafeInteger(j.expires_at)) return null;
  if (j.owner_hint != null && typeof j.owner_hint !== 'string') return null;
  return {
    session_id: j.session_id,
    handle: j.handle,
    kind: j.kind,
    owner_hint: j.owner_hint == null ? null : j.owner_hint,
    expires_at: j.expires_at,
    last_sig_at: Number.isSafeInteger(j.last_sig_at) ? j.last_sig_at : null,
  };
}

export function sessionLive(session, nowSec) {
  return !!(session && Number.isSafeInteger(session.expires_at) && session.expires_at > nowSec);
}

export function deleteSession(dir) {
  rmSync(dir, { recursive: true, force: true });
}

function validAnswer(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  if (typeof body.session_id !== 'string' || !SESSION_ID_RE.test(body.session_id)) return false;
  if (typeof body.handle !== 'string' || !HANDLE_RE.test(body.handle)) return false;
  if (body.kind !== 'first' && body.kind !== 'replace') return false;
  if (!Number.isSafeInteger(body.expires_at)) return false;
  if (body.owner_hint != null && typeof body.owner_hint !== 'string') return false;
  return true;
}

function sessionFilePresent(dir) {
  try {
    const st = lstatSync(join(dir, SESSION_NAME));
    if (st.isSymbolicLink()) {
      const err = new Error('enroll session file is a symlink');
      err.code = 'ELOOP';
      throw err;
    }
    return st.isFile();
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return false;
    throw e;
  }
}

export async function redeemOrResume({ home, product, ticket, base, fetchImpl, nowMs = Date.now() } = {}) {
  const dir = sessionDir(home, product);
  const nowSec = Math.floor(nowMs / 1000);
  const pointer = dashboardPointer(base);
  let existing = null;
  let present = false;
  try {
    assertPrivateDir(dir);
    present = sessionFilePresent(dir);
    if (present) existing = readSession(dir);
  } catch (e) {
    if (e && e.code === 'ELOOP') return { ok: false, refused: true, message: e.message, url: pointer.url };
    throw e;
  }
  const fresh = ticketFrom(typeof ticket === 'string' ? ticket : '');
  if (!fresh && sessionLive(existing, nowSec)) return { ok: true, resumed: true, session: existing, dir };
  if (!fresh) {
    if (existing || present) return { ok: false, expired: true, message: pointer.message, url: pointer.url };
    return { ok: false, absent: true };
  }
  if (!TICKET_RE.test(fresh)) return { ok: false, refused: true, message: incompleteSetupMessage(), url: pointer.url };
  const host = String(base || 'termtether.io').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return { ok: false, refused: true, message: pointer.message, url: pointer.url };
  let pem = null;
  try {
    pem = readKey(dir);
    if (!publicJwkFromPem(pem)) pem = null;
  } catch (e) {
    if (e && e.code === 'ELOOP') return { ok: false, refused: true, message: e.message, url: pointer.url };
    pem = null;
  }
  if (!pem) {
    pem = generateKeyPem();
    writeKey(dir, pem);
  }
  const jwk = publicJwkFromPem(pem);
  const sigAt = nowSec;
  const sig = signRaw(pem, redeemPayload(fresh, sigAt));
  let res;
  try {
    const r = await fetchImpl(`https://auth.${host}/__enroll/redeem`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: fresh, session_jwk: jwk, sig, sig_at: sigAt }),
    });
    const text = await r.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    res = { http: r.status, body };
  } catch {
    return { ok: false, retry: true, message: 'the setup service did not answer; re-run the same command' };
  }
  if (res.http === 404) {
    deleteSession(dir);
    return { ok: false, legacy: true };
  }
  if (res.http === 403) {
    return { ok: false, refused: true, message: pointer.message, url: pointer.url };
  }
  if (res.http === 200 && validAnswer(res.body) && res.body.expires_at > nowSec) {
    const session = {
      session_id: res.body.session_id,
      handle: res.body.handle,
      kind: res.body.kind,
      owner_hint: res.body.owner_hint == null ? null : res.body.owner_hint,
      expires_at: res.body.expires_at,
      last_sig_at: null,
    };
    writeSession(dir, session);
    return { ok: true, resumed: false, session, dir };
  }
  return { ok: false, retry: true, message: 'the setup service did not answer; re-run the same command' };
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function lockHeld(lockPath) {
  let pid = 0;
  try { pid = Number(String(readFileSync(lockPath, 'utf8')).trim()); }
  catch { return false; }
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return !!(e && e.code === 'EPERM'); }
}

function withSessionLock(dir, fn) {
  ensureDir(dir);
  const lockPath = join(dir, '.lock');
  for (let i = 0; i < 40; i++) {
    try {
      writeFileSync(lockPath, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      if (!lockHeld(lockPath)) {
        try { rmSync(lockPath, { force: true }); } catch { /* empty */ }
      }
      sleepMs(25);
      continue;
    }
    try { return fn(); }
    finally { try { rmSync(lockPath, { force: true }); } catch { /* empty */ } }
  }
  const err = new Error('another setup step on this machine is signing; run it again');
  err.code = 'EBUSY';
  throw err;
}

function storedStamp(session) {
  return session && Number.isSafeInteger(session.last_sig_at) ? session.last_sig_at : null;
}

export function sessionStartSig(dir, session, pem, nowMs = Date.now()) {
  return withSessionLock(dir, () => {
    const disk = readSession(dir);
    const same = disk && disk.session_id === session.session_id ? disk : null;
    const lastDisk = storedStamp(same);
    const lastMem = storedStamp(session);
    const last = lastDisk == null ? lastMem : (lastMem == null ? lastDisk : Math.max(lastDisk, lastMem));
    const base = same || session;
    const sigAt = nextSigAt(last, Math.floor(nowMs / 1000));
    const sig = signRaw(pem, sessionStartPayload(base.session_id, sigAt));
    const next = { ...base, last_sig_at: sigAt };
    writeSession(dir, next);
    return { sig, sig_at: sigAt, session: next };
  });
}

export const TICKET_ARG_ERROR = 'enroll does not take the setup ticket as an argument, and this command did not use one. If a ticket was typed in the shell, revoke it, then run enroll again and pass the next ticket on stdin or at the prompt';
const TICKET_READ_ERROR = 'could not read the setup ticket';
const TICKET_HIDDEN_ERROR = 'this terminal cannot hide the setup ticket. Pass it on stdin instead';
const TICKET_INPUT_MAX = 256;
const TICKET_STREAM_MAX = 4096;

function ticketShaped(value) {
  return TICKET_RE.test(String(value == null ? '' : value));
}

function ticketInputError(message) {
  const err = new Error(message);
  err.code = 'TICKET_INPUT';
  return err;
}

function lineFrom(buf) {
  const line = buf.toString('utf8').replace(/\r$/, '').trim();
  if (line.length > TICKET_INPUT_MAX) throw ticketInputError(TICKET_READ_ERROR);
  return line;
}

function firstLineEnd(buf) {
  const n = buf.indexOf(0x0a);
  const r = buf.indexOf(0x0d);
  let i = -1;
  if (n < 0) i = r;
  else if (r < 0) i = n;
  else i = Math.min(n, r);
  if (i < 0) return -1;
  if (buf[i] === 0x0d && buf[i + 1] === 0x0a) return i + 2;
  return i + 1;
}

export function readSetupTicket(stdin, stderr = process.stderr) {
  if (!stdin || typeof stdin.on !== 'function') return Promise.reject(ticketInputError(TICKET_READ_ERROR));
  if (stdin.isTTY) return readHiddenTicket(stdin, stderr);
  return readPipedTicket(stdin);
}

function readPipedTicket(stdin) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const stop = () => {
      stdin.removeListener('data', onData);
      stdin.removeListener('end', onEnd);
      stdin.removeListener('error', onError);
    };
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      stop();
      if (typeof stdin.pause === 'function') stdin.pause();
      fn();
    };
    const onError = (e) => finish(() => reject(e && e.code === 'TICKET_INPUT' ? e : ticketInputError(TICKET_READ_ERROR)));
    const take = (buf) => {
      let line;
      try { line = lineFrom(buf); }
      catch (e) { finish(() => reject(e)); return; }
      finish(() => resolve(line));
    };
    const onEnd = () => take(Buffer.concat(chunks));
    const onData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      total += buf.length;
      if (total > TICKET_STREAM_MAX) {
        finish(() => reject(ticketInputError(TICKET_READ_ERROR)));
        return;
      }
      chunks.push(buf);
      const all = Buffer.concat(chunks);
      const cut = firstLineEnd(all);
      if (cut < 0) return;
      take(all.subarray(0, cut));
    };
    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onError);
    if (typeof stdin.resume === 'function') stdin.resume();
  });
}

function readHiddenTicket(stdin, stderr) {
  return new Promise((resolve, reject) => {
    if (typeof stdin.setRawMode !== 'function') {
      reject(ticketInputError(TICKET_HIDDEN_ERROR));
      return;
    }
    let wasRaw = false;
    try {
      wasRaw = !!stdin.isRaw;
      stdin.setRawMode(true);
    } catch {
      reject(ticketInputError(TICKET_HIDDEN_ERROR));
      return;
    }
    if (stderr && typeof stderr.write === 'function') stderr.write('Setup ticket: ');
    let buf = '';
    let settled = false;
    const cleanup = () => {
      stdin.removeListener('data', onData);
      try { stdin.setRawMode(wasRaw); } catch { /* empty */ }
      if (typeof stdin.pause === 'function') stdin.pause();
    };
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (stderr && typeof stderr.write === 'function') stderr.write('\n');
      fn();
    };
    const onData = (chunk) => {
      const s = (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))).toString('utf8');
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '\n' || ch === '\r') {
          finish(() => resolve(buf.trim()));
          return;
        }
        if (ch === '\u0003') {
          const err = new Error('cancelled');
          err.code = 'ABORT';
          finish(() => reject(err));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          buf = buf.slice(0, -1);
          continue;
        }
        if (ch === '\u0004' && buf.length === 0) {
          finish(() => resolve(''));
          return;
        }
        if (ch < ' ') continue;
        if (buf.length >= TICKET_INPUT_MAX) {
          finish(() => reject(ticketInputError(TICKET_READ_ERROR)));
          return;
        }
        buf += ch;
      }
    };
    stdin.on('data', onData);
    if (typeof stdin.resume === 'function') stdin.resume();
  });
}

export function parseEnrollArgs(argv) {
  let session = false;
  let owner = '';
  let acceptNewOwner = false;
  let err = '';
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    const ownerValue = a.startsWith('--owner=') ? a.slice('--owner='.length) : '';
    if (ticketShaped(a) || ticketShaped(ownerValue)) {
      return { session: false, ticket: '', owner: '', acceptNewOwner: false, error: TICKET_ARG_ERROR, readTicket: false };
    }
    if (a === '--session') session = true;
    else if (a === '--accept-new-owner') acceptNewOwner = true;
    else if (a === '--owner') {
      const v = args[i + 1];
      if (v == null || String(v).startsWith('--')) err = '--owner needs an email';
      else if (ticketShaped(v)) {
        return { session: false, ticket: '', owner: '', acceptNewOwner: false, error: TICKET_ARG_ERROR, readTicket: false };
      } else { owner = String(args[++i]); if (!owner) err = '--owner needs an email'; }
    } else if (a.startsWith('--owner=')) owner = ownerValue;
    else if (a.startsWith('-')) err = 'unknown flag';
    else err = TICKET_ARG_ERROR;
  }
  return { session, ticket: '', owner, acceptNewOwner, error: err, readTicket: !err && !session };
}
