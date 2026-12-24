
import {
  closeSync, constants as FS, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { writeFileAtomic } from './http-util.mjs';
import { untrustedReason } from './gh-owner-store.mjs';
import { OWNER_NOTICES } from './social-owner.mjs';
import { chooseCopy, verifyChain } from './chain-core.mjs';

export const SOCIAL_DIR_NAME = 'social';
export const CHAIN_FILE = 'chain.jsonl';
export const STATE_FILE = 'state.json';
export const NAMES_FILE = 'names.json';
export const PIN_BACKUP_SUFFIX = '.pre-social';

const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const HANDLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PRIOR_ACTIVE_MAX = 32;
const NAMES_MAX = 32;
const STATES = new Set(['off', 'pending', 'on']);
const HOLDS = new Set(['chain-rollback', 'chain-fork', 'chain-reset', 'empty', 'verify']);
const uidNow = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function emptyState() {
  return { v: 1, state: 'off', chain: null, upgraded: false, hold: null, notice: null, priorActive: null, join: null };
}

function joinOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.chain !== 'string' || !ID_RE.test(value.chain)) return null;
  if (typeof value.sig !== 'string' || !SIG_RE.test(value.sig)) return null;
  const tries = Number.isSafeInteger(value.tries) ? Math.min(Math.max(value.tries, 0), 3) : 0;
  return { chain: value.chain, sig: value.sig, tries, ok: value.ok === true };
}

function priorActiveOf(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  const seen = new Set();
  for (const fp of value) {
    if (typeof fp !== 'string' || !FP_RE.test(fp) || seen.has(fp)) continue;
    seen.add(fp);
    out.push(fp);
  }
  while (out.length > PRIOR_ACTIVE_MAX) out.shift();
  return out.length ? out : null;
}

export function socialDir(configDir) {
  return join(configDir, SOCIAL_DIR_NAME);
}

export function socialStateDir(env, home) {
  const base = (env && env.XDG_STATE_HOME) || join(home || homedir(), '.local', 'state');
  return join(base, 'termtether', 'social', 'peers');
}

export function socialOn(configDir) {
  if (!configDir) return false;
  try { return readState(socialDir(configDir)).state === 'on'; }
  catch { return false; }
}

function dirReason(st) {
  if (!st || st.isSymbolicLink()) return 'is a symlink';
  if (!st.isDirectory()) return 'is not a directory';
  const uid = uidNow();
  if (uid != null && st.uid !== uid) return `is owned by uid ${st.uid}, not ${uid}`;
  if (st.mode & 0o022) return `is group/world-writable (mode ${(st.mode & 0o777).toString(8)})`;
  return null;
}

function ensureDir(dir) {
  let st = null;
  try { st = lstatSync(dir); }
  catch (e) {
    if (!(e && e.code === 'ENOENT')) return false;
  }
  if (st && st.isSymbolicLink()) return false;
  if (st && !st.isDirectory()) return false;
  if (!st) {
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); }
    catch { return false; }
    try { st = lstatSync(dir); }
    catch { return false; }
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  let fd;
  try { fd = openSync(dir, FS.O_RDONLY | FS.O_DIRECTORY | (FS.O_NOFOLLOW || 0)); }
  catch { return false; }
  try { fchmodSync(fd, 0o700); }
  catch { return false; }
  finally { try { closeSync(fd); } catch { /* empty */ } }
  return true;
}

function readTrusted(file) {
  const dir = dirname(file);
  let dst;
  try { dst = lstatSync(dir); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { text: null, missing: true };
    return { text: null, refused: 'unreadable' };
  }
  const dirWhy = dirReason(dst);
  if (dirWhy) return { text: null, refused: dirWhy };
  let fd;
  try { fd = openSync(file, FS.O_RDONLY | (FS.O_NOFOLLOW || 0)); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { text: null, missing: true };
    if (e && e.code === 'ELOOP') return { text: null, refused: 'is a symlink' };
    return { text: null, refused: 'unreadable' };
  }
  try {
    const why = untrustedReason(fstatSync(fd), uidNow());
    if (why) return { text: null, refused: why };
    return { text: readFileSync(fd, 'utf8') };
  } catch {
    return { text: null, refused: 'unreadable' };
  } finally { try { closeSync(fd); } catch { /* empty */ } }
}

function writePrivate(file, text) {
  if (!ensureDir(dirname(file))) {
    const err = new Error('untrusted directory');
    err.code = 'untrusted';
    throw err;
  }
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile() || untrustedReason(st, uidNow())) {
      const err = new Error('untrusted file');
      err.code = 'untrusted';
      throw err;
    }
  } catch (e) {
    if (e && e.code === 'untrusted') throw e;
    if (!(e && e.code === 'ENOENT')) throw e;
  }
  writeFileAtomic(file, text, { mode: 0o600 });
}

export function parseState(text) {
  if (typeof text !== 'string' || !text) return emptyState();
  let raw;
  try { raw = JSON.parse(text); }
  catch { return emptyState(); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyState();
  if (raw.v !== 1) return emptyState();
  if (!STATES.has(raw.state)) return emptyState();
  const chain = raw.chain == null ? null : raw.chain;
  if (chain != null && (typeof chain !== 'string' || !ID_RE.test(chain))) return emptyState();
  const hold = HOLDS.has(raw.hold) ? raw.hold : null;
  const notice = OWNER_NOTICES.has(raw.notice) ? raw.notice : null;
  return {
    v: 1, state: raw.state, chain, upgraded: raw.upgraded === true, hold, notice,
    priorActive: priorActiveOf(raw.priorActive),
    join: joinOf(raw.join),
  };
}

export function readState(dir) {
  const got = readTrusted(join(dir, STATE_FILE));
  if (got.refused || got.text == null) return emptyState();
  return parseState(got.text);
}

export function writeState(dir, state) {
  const incoming = state && typeof state === 'object' && !Array.isArray(state) ? state : {};
  const merged = { ...emptyState(), ...incoming, v: 1 };
  if (!Object.prototype.hasOwnProperty.call(incoming, 'priorActive')) {
    merged.priorActive = readState(dir).priorActive;
  }
  const next = parseState(JSON.stringify(merged));
  writePrivate(join(dir, STATE_FILE), JSON.stringify(next) + '\n');
  return next;
}

function namesOf(entries) {
  const good = entries.filter(([fp, name]) => FP_RE.test(fp) && typeof name === 'string' && HANDLE_RE.test(name));
  return new Map(good.slice(-NAMES_MAX));
}

export function readNames(dir) {
  const got = readTrusted(join(dir, NAMES_FILE));
  if (got.refused || got.text == null) return new Map();
  try {
    const raw = JSON.parse(got.text);
    if (!raw || raw.v !== 1 || !raw.names || typeof raw.names !== 'object' || Array.isArray(raw.names)) return new Map();
    return namesOf(Object.entries(raw.names));
  } catch { return new Map(); }
}

export function writeNames(dir, names) {
  writePrivate(join(dir, NAMES_FILE), JSON.stringify({ v: 1, names: Object.fromEntries(namesOf([...names])) }) + '\n');
}

export function readChain(dir) {
  const got = readTrusted(join(dir, CHAIN_FILE));
  if (got.refused) {
    const err = new Error('chain file ' + got.refused);
    err.code = 'untrusted';
    throw err;
  }
  if (got.text == null || got.text === '') return [];
  return got.text.split('\n').filter((line) => line.length > 0);
}

const chainWatchers = new Set();

export function onChainWritten(fn) {
  chainWatchers.add(fn);
  return () => chainWatchers.delete(fn);
}

export function writeChain(dir, lines) {
  if (!Array.isArray(lines)) throw new TypeError('chain lines');
  for (const line of lines) {
    if (typeof line !== 'string' || line.length < 2 || /[\r\n]/.test(line)) throw new TypeError('chain line');
  }
  writePrivate(join(dir, CHAIN_FILE), lines.length ? lines.join('\n') + '\n' : '');
  for (const fn of chainWatchers) {
    try { fn(lines); } catch { /* empty */ }
  }
}

export function readPeer(dir, chainId) {
  if (!ID_RE.test(chainId)) return [];
  const got = readTrusted(join(dir, chainId + '.jsonl'));
  if (got.refused || got.text == null || got.text === '') return [];
  return got.text.split('\n').filter((line) => line.length > 0);
}

const PEER_CACHE_MAX_FILES = 32;
const PEER_CACHE_MAX_BYTES = 8 * 1024 * 1024;

function peerFileExists(dir, chainId) {
  try {
    const st = lstatSync(join(dir, chainId + '.jsonl'));
    return !!st && st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function peerCacheUsage(dir) {
  let names;
  try { names = readdirSync(dir); }
  catch { return { files: 0, bytes: 0 }; }
  let files = 0;
  let bytes = 0;
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    files += 1;
    try { bytes += statSync(join(dir, name)).size; }
    catch { /* empty */ }
  }
  return { files, bytes };
}

function oldestPeerFile(dir) {
  let names;
  try { names = readdirSync(dir); }
  catch { return null; }
  let best = null;
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const path = join(dir, name);
    let st;
    try { st = lstatSync(path); }
    catch { continue; }
    if (st.isSymbolicLink() || !st.isFile()) continue;
    if (!best || st.mtimeMs < best.mtimeMs || (st.mtimeMs === best.mtimeMs && path < best.path)) {
      best = { path, mtimeMs: st.mtimeMs };
    }
  }
  return best ? best.path : null;
}

export function writePeer(dir, chainId, lines) {
  if (!ID_RE.test(chainId)) throw new TypeError('chain id');
  if (!Array.isArray(lines)) throw new TypeError('chain lines');
  for (const line of lines) {
    if (typeof line !== 'string' || /[\r\n]/.test(line)) throw new TypeError('chain line');
  }
  const text = lines.length ? lines.join('\n') + '\n' : '';
  if (peerFileExists(dir, chainId)) {
    const oldLines = readPeer(dir, chainId);
    if (oldLines.length) {
      const old = verifyChain(oldLines);
      if (old.ok) {
        const picked = chooseCopy([lines], { seq: old.seq, hash: old.head, chain: old.chain }, old.chain);
        if (!picked.ok) {
          const err = new Error('peer chain does not extend the cached copy');
          err.code = 'chain-extend';
          throw err;
        }
      }
    }
  } else {
    const next = Buffer.byteLength(text, 'utf8');
    if (next > PEER_CACHE_MAX_BYTES) {
      const err = new Error('peer chain cache is full');
      err.code = 'peer-cache-full';
      throw err;
    }
    for (;;) {
      const usage = peerCacheUsage(dir);
      if (usage.bytes + next <= PEER_CACHE_MAX_BYTES && usage.files < PEER_CACHE_MAX_FILES) break;
      const oldest = oldestPeerFile(dir);
      if (!oldest) {
        const err = new Error('peer chain cache is full');
        err.code = 'peer-cache-full';
        throw err;
      }
      unlinkSync(oldest);
    }
  }
  writePrivate(join(dir, chainId + '.jsonl'), text);
}

export function backupPins(peersFile) {
  if (!peersFile) return { moved: false };
  let st;
  try { st = lstatSync(peersFile); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { moved: false };
    return { moved: false };
  }
  if (st.isSymbolicLink() || !st.isFile()) return { moved: false, refused: true };
  const base = peersFile + PIN_BACKUP_SUFFIX;
  let target = null;
  for (let i = 0; i < 20; i++) {
    const cand = i === 0 ? base : `${base}.${i}`;
    try { lstatSync(cand); }
    catch (e) {
      if (e && e.code === 'ENOENT') { target = cand; break; }
      return { moved: false, kept: true };
    }
  }
  if (!target) return { moved: false, kept: true };
  try { renameSync(peersFile, target); }
  catch { return { moved: false, kept: true }; }
  return { moved: true, dest: target };
}

export const RESET_BACKUP_INFIX = '.reset-';

function stampOf(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

export function backupSocial(dir, ms) {
  const base = dir + RESET_BACKUP_INFIX + stampOf(ms);
  const copies = [];
  for (const name of [CHAIN_FILE, STATE_FILE]) {
    const got = readTrusted(join(dir, name));
    if (got.refused) return { ok: false, reason: 'untrusted' };
    if (got.text != null) copies.push([name, got.text]);
  }
  let dest = null;
  for (let i = 0; i < 20 && !dest; i++) {
    const cand = i === 0 ? base : `${base}.${i}`;
    try { mkdirSync(cand, { mode: 0o700 }); dest = cand; }
    catch (e) {
      if (!(e && e.code === 'EEXIST')) return { ok: false, reason: 'backup' };
    }
  }
  if (!dest) return { ok: false, reason: 'backup' };
  try {
    for (const [name, text] of copies) {
      const fd = openSync(join(dest, name), FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | (FS.O_NOFOLLOW || 0), 0o600);
      try { writeSync(fd, text); fsyncSync(fd); }
      finally { closeSync(fd); }
    }
  } catch {
    return { ok: false, reason: 'backup', dest };
  }
  return { ok: true, dest };
}

export function createSocialStore({ configDir, peerDir, peersFile }) {
  const dir = socialDir(configDir);
  return {
    dir,
    peerDir,
    readState: () => readState(dir),
    writeState: (state) => writeState(dir, state),
    readNames: () => readNames(dir),
    writeNames: (names) => writeNames(dir, names),
    readChain: () => readChain(dir),
    writeChain: (lines) => writeChain(dir, lines),
    backup: (ms) => backupSocial(dir, ms),
    readPeer: (chainId) => readPeer(peerDir, chainId),
    writePeer: (chainId, lines) => writePeer(peerDir, chainId, lines),
    upgrade({ syncOff, collabOff, peersFile: file } = {}) {
      return upgradeOnce({ dir, peersFile: file || peersFile, syncOff, collabOff });
    },
  };
}

export function upgradeOnce({ dir, peersFile, syncOff, collabOff }) {
  const cur = readState(dir);
  if (cur.upgraded) return { upgraded: false, state: cur };
  const pins = backupPins(peersFile);
  if (pins.kept && !pins.moved) return { upgraded: false, state: cur, pins, reason: 'pins' };
  const sync = typeof syncOff === 'function' ? syncOff() : { ok: true };
  const collab = typeof collabOff === 'function' ? collabOff() : { ok: true };
  const syncStuck = !sync || (sync.ok === false && !sync.locked);
  const collabStuck = !collab || (collab.ok === false && collab.reason !== 'no-record');
  if (syncStuck) {
    return { upgraded: false, state: cur, pins, sync, collab, reason: 'sync' };
  }
  if (collabStuck) {
    return { upgraded: false, state: cur, pins, sync, collab, reason: (collab && collab.reason) || 'collab' };
  }
  const state = writeState(dir, { ...cur, state: 'off', upgraded: true });
  return { upgraded: true, state, pins, sync, collab };
}
