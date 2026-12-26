import { openSync, fstatSync, fchmodSync, readFileSync, closeSync, lstatSync, chmodSync, mkdirSync, constants as FS } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { showUntrusted } from './untrusted-text.mjs';

export const PEERS_FILE_NAME = 'collab-peers.json';

const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GIST_RE = /^[0-9a-f]{1,64}$/i;
const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

const PERSON_KEY_RE = /^[1-9][0-9]{0,15}$/;

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function peersPath(configDir) {
  const dir = configDir || process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');
  return join(dir, PEERS_FILE_NAME);
}

function emptyDoc() {
  return { v: 1, peers: {} };
}

function stamp(now) {
  if (typeof now === 'string' && ISO_RE.test(now)) return now;
  const d = now instanceof Date ? now : new Date();
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function gistOf(id) {
  const s = String(id || '');
  return GIST_RE.test(s) ? s.toLowerCase() : '';
}

function safeId(n) {
  return Number.isSafeInteger(n) && n > 0;
}

export function trustCommand(handle, fp, cliName = 'termtether') {
  if (typeof handle !== 'string' || !HANDLE_RE.test(handle)) return null;
  if (typeof fp !== 'string' || !FP_RE.test(fp)) return null;
  return `${showUntrusted(cliName)} collab trust ${handle} ${fp}`;
}

export function confirmPrompt({ handle, login, githubId, keyFp }) {
  return `handle ${showUntrusted(handle)} is GitHub @${showUntrusted(login)} (id ${showUntrusted(githubId)}), box key ${showUntrusted(keyFp)}`;
}

export function keyChangedWarning({ handle, login, githubId, oldFp, newFp, cliName = 'termtether' }) {
  const h = showUntrusted(handle);
  const who = showUntrusted(login);
  const id = showUntrusted(githubId);
  const pinned = showUntrusted(oldFp);
  const presented = showUntrusted(newFp);
  const cli = showUntrusted(cliName);
  const confirm = `${who} out-of-band, then run on this box:  ${cli} collab trust ${h} ${presented}`;
  return [
    `KEY CHANGED for handle ${h} (GitHub @${who}, id ${id}). Pinned: ${pinned}  Presented: ${presented}`,
    `GitHub serves the new key under the same account, so either ${who} reinstalled or replaced this box, or`,
    `someone controls ${who}'s GitHub account. The channel is HELD: nothing is sent or received. Confirm with`,
    confirm,
  ].join('\n');
}

export function ownerChangedWarning({ handle, oldLogin, oldId, newLogin, newId, oldFp, newFp, cliName = 'termtether' }) {
  const h = showUntrusted(handle);
  const pinned = showUntrusted(oldFp);
  const presented = showUntrusted(newFp);
  const cli = showUntrusted(cliName);
  return [
    `OWNER CHANGED for handle ${h} (pinned GitHub @${showUntrusted(oldLogin)}, id ${showUntrusted(oldId)}; presented GitHub @${showUntrusted(newLogin)}, id ${showUntrusted(newId)}). Pinned: ${pinned}  Presented: ${presented}`,
    'This handle now belongs to a different GitHub account: the handle was reassigned, or infra is lying.',
    'The channel is HELD: nothing is sent or received. Nothing is trusted until you confirm on this box.',
    `Confirm only if you know who controls the new GitHub account, then run:  ${cli} collab trust ${h} ${presented}`,
  ].join('\n');
}

export function agentHoldWarning(reason, { handle, held = null, cliName = 'termtether' } = {}) {
  const h = showUntrusted(handle);
  const cli = showUntrusted(cliName);
  const clear = `Only your user can clear this hold, after checking out-of-band, in their own terminal on this box (\`${cli} collab peers\` shows it). You cannot clear it; do not try.`;
  if (reason === 'owner-changed') {
    const who = held
      ? ` (pinned GitHub @${showUntrusted(held.old_login)}, id ${showUntrusted(held.old_github_id)}; presented GitHub @${showUntrusted(held.new_login)}, id ${showUntrusted(held.new_github_id)})`
      : '';
    return [
      `OWNER CHANGED for handle ${h}${who}.`,
      'This handle now belongs to a different GitHub account: the handle was reassigned, or infra is lying.',
      'The channel is HELD: nothing is sent or received.',
      clear,
    ].join('\n');
  }
  const login = held ? showUntrusted(held.new_login) : null;
  return [
    `KEY CHANGED for handle ${h}${held ? ` (GitHub @${login}, id ${showUntrusted(held.new_github_id)})` : ''}.`,
    login
      ? `GitHub serves a new key under the same account, so either ${login} reinstalled or replaced this box, or someone controls ${login}'s GitHub account.`
      : 'The peer presented a new key: its owner reinstalled or replaced the box, or someone controls its GitHub account.',
    'The channel is HELD: nothing is sent or received.',
    clear,
  ].join('\n');
}

function sideBySide(held) {
  const lines = [];
  if (held.reason === 'owner-changed') {
    lines.push(`    github pinned:   @${showUntrusted(held.old_login)} id ${showUntrusted(held.old_github_id)}`);
    lines.push(`           offered:  @${showUntrusted(held.new_login)} id ${showUntrusted(held.new_github_id)}`);
  }
  lines.push(`    key    pinned:   ${showUntrusted(held.old_fp)}`);
  lines.push(`           offered:  ${showUntrusted(held.new_fp)}`);
  return lines;
}

function validateGithub(g) {
  if (!g || !safeId(g.id) || typeof g.login !== 'string' || !LOGIN_RE.test(g.login)) return null;
  if (!Array.isArray(g.logins_seen) || g.logins_seen.length === 0) return null;
  const seen = [];
  for (const login of g.logins_seen) {
    if (typeof login !== 'string' || !LOGIN_RE.test(login) || seen.includes(login)) return null;
    seen.push(login);
  }
  if (!seen.includes(g.login)) return null;
  return { id: g.id, login: g.login, logins_seen: seen };
}

export const GRACE_SPENT = 'spent';
function validateKey(k) {
  if (!k || typeof k !== 'object') return null;
  const gist = gistOf(k.gist);
  if (!FP_RE.test(k.fp) || !gist || (k.via !== 'confirmed' && k.via !== 'same-owner' && k.via !== 'person')) return null;
  if (typeof k.first !== 'string' || !ISO_RE.test(k.first) || typeof k.last !== 'string' || !ISO_RE.test(k.last)) return null;
  if (k.live != null && (typeof k.live !== 'string' || !ISO_RE.test(k.live))) return null;
  if (k.grace != null && k.grace !== GRACE_SPENT && (typeof k.grace !== 'string' || !ISO_RE.test(k.grace))) return null;
  return copyKey(k, gist);
}

function copyKey(k, gist = k.gist) {
  const out = { fp: k.fp, gist, first: k.first, last: k.last, via: k.via };
  if (k.live != null) out.live = k.live;
  if (k.grace != null) out.grace = k.grace;
  return out;
}

export function stalePinHint(key) {
  const ms = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };
  return {
    liveAt: key && key.live != null ? ms(key.live) : null,
    graceAt: key && key.grace != null ? (key.grace === GRACE_SPENT ? 0 : ms(key.grace)) : null,
  };
}

export function spendStalePin(peer, fp) {
  const stored = validatePeer(peer);
  if (!stored || !stored.github) return null;
  const key = stored.keys.find((k) => k.fp === fp);
  if (!key || (key.live == null && key.grace === GRACE_SPENT)) return null;
  const next = copyPinned(stored);
  const k = next.keys.find((x) => x.fp === fp);
  delete k.live;
  k.grace = GRACE_SPENT;
  return next;
}

function validateHeld(h) {
  if (!h || (h.reason !== 'key-changed' && h.reason !== 'owner-changed')) return null;
  if (!FP_RE.test(h.old_fp) || !FP_RE.test(h.new_fp) || h.old_fp === h.new_fp) return null;
  if (!safeId(h.old_github_id) || !safeId(h.new_github_id)) return null;
  if (typeof h.old_login !== 'string' || !LOGIN_RE.test(h.old_login)) return null;
  if (typeof h.new_login !== 'string' || !LOGIN_RE.test(h.new_login)) return null;
  const gist = gistOf(h.gist);
  if (!gist || typeof h.at !== 'string' || !ISO_RE.test(h.at)) return null;
  if (h.reason === 'key-changed' && h.old_github_id !== h.new_github_id) return null;
  if (h.reason === 'owner-changed' && h.old_github_id === h.new_github_id) return null;
  return {
    reason: h.reason,
    old_fp: h.old_fp,
    new_fp: h.new_fp,
    old_github_id: h.old_github_id,
    new_github_id: h.new_github_id,
    old_login: h.old_login,
    new_login: h.new_login,
    gist,
    at: h.at,
  };
}

function validatePending(p) {
  if (!p || typeof p !== 'object') return null;
  const gist = gistOf(p.gist);
  if (!FP_RE.test(p.fp) || !gist || !safeId(p.github_id)) return null;
  if (typeof p.login !== 'string' || !LOGIN_RE.test(p.login)) return null;
  if (typeof p.at !== 'string' || !ISO_RE.test(p.at)) return null;
  return { fp: p.fp, gist, github_id: p.github_id, login: p.login, at: p.at };
}

export function validatePeer(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  if (!Array.isArray(rec.keys)) return null;
  const keys = [];
  for (const k of rec.keys) {
    const key = validateKey(k);
    if (!key) return null;
    keys.push(key);
  }
  const held = rec.held == null ? null : validateHeld(rec.held);
  if (rec.held != null && !held) return null;
  const pending = rec.pending == null ? null : validatePending(rec.pending);
  if (rec.pending != null && !pending) return null;
  if (keys.length === 0) {
    if (rec.github != null || held || !pending) return null;
    return { keys, held: null, pending };
  }
  if (pending) return null;
  const github = validateGithub(rec.github);
  if (!github) return null;
  if (held && !keys.some((k) => k.fp === held.old_fp)) return null;
  return { github, keys, held };
}

export function validatePerson(id, rec) {
  if (typeof id !== 'string' || !PERSON_KEY_RE.test(id) || !safeId(Number(id))) return null;
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  const github = validateGithub({ id: Number(id), login: rec.login, logins_seen: rec.logins_seen });
  if (!github) return null;
  if (typeof rec.added !== 'string' || !ISO_RE.test(rec.added)) return null;
  const pin = chainPin(rec);
  if (pin === null) return null;
  return { login: github.login, logins_seen: github.logins_seen, added: rec.added, ...pin };
}

const PERSON_CHAIN_RE = /^[A-Za-z0-9_-]{43}$/;
function chainPin(rec) {
  const any = rec.chain != null || rec.seq != null || rec.hash != null;
  if (!any) return {};
  if (typeof rec.chain !== 'string' || !PERSON_CHAIN_RE.test(rec.chain)) return null;
  if (typeof rec.hash !== 'string' || !PERSON_CHAIN_RE.test(rec.hash)) return null;
  if (!Number.isSafeInteger(rec.seq) || rec.seq < 1) return null;
  return { chain: rec.chain, seq: rec.seq, hash: rec.hash };
}

export function validatePeople(raw) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const people = {};
  for (const [id, rec] of Object.entries(raw)) {
    const person = validatePerson(id, rec);
    if (!person) return null;
    people[id] = person;
  }
  return people;
}

function validateDoc(parsed) {
  if (!parsed || parsed.v !== 1 || !parsed.peers || typeof parsed.peers !== 'object' || Array.isArray(parsed.peers)) return null;
  const peers = {};
  for (const [handle, rec] of Object.entries(parsed.peers)) {
    if (!HANDLE_RE.test(handle)) return null;
    const peer = validatePeer(rec);
    if (!peer) return null;
    peers[handle] = peer;
  }
  return { v: 1, peers };
}

export function withPeers(doc, peers) {
  return { v: 1, peers };
}

export function upgradePins(peersDoc, { people = {}, blocked = {}, ownGithubId, now } = {}) {
  const at = stamp(now);
  const nextPeople = { ...people };
  const upgraded = [];
  const peers = {};
  for (const [handle, rec] of Object.entries(peersDoc.peers || {})) {
    const id = rec && rec.github ? rec.github.id : null;
    const eligible = safeId(id) && id !== ownGithubId && !isBlockedId(blocked, id) && rec.keys.some((k) => k.via === 'confirmed');
    if (!eligible) { peers[handle] = rec; continue; }
    const next = copyPinned(rec);
    for (const k of next.keys) if (k.via === 'confirmed') k.via = 'person';
    peers[handle] = next;
    const key = String(id);
    if (!nextPeople[key]) {
      nextPeople[key] = { login: rec.github.login, logins_seen: rec.github.logins_seen.slice(), added: at };
      upgraded.push(id);
    }
  }
  return { peers, people: nextPeople, upgraded };
}

export const REQUEST_TTL_MS = 7 * 24 * 3600 * 1000;

export function requestExpired(at, nowMs) {
  const t = Date.parse(at);
  return !Number.isFinite(t) || nowMs - t >= REQUEST_TTL_MS;
}

export function isBlockedId(blocked, githubId) {
  if (!safeId(githubId) || !blocked || typeof blocked !== 'object') return false;
  return Object.prototype.hasOwnProperty.call(blocked, String(githubId));
}

export function isTrustedPerson(people, githubId) {
  if (!safeId(githubId)) return false;
  if (!people || typeof people !== 'object') return false;
  return !!validatePerson(String(githubId), people[String(githubId)]);
}

function closed(outcome, handle) {
  return {
    outcome, write: false, handle: handle || '', via: null, pinnedNow: false,
    display: null, prompt: null, warning: null, loginRenamed: false, next: null,
  };
}

function copyPinned(peer) {
  return {
    github: { id: peer.github.id, login: peer.github.login, logins_seen: peer.github.logins_seen.slice() },
    keys: peer.keys.map((k) => copyKey(k)),
    held: peer.held ? { ...peer.held } : null,
  };
}

function newestFp(peer) {
  return peer.keys.reduce((best, k) => (k.last > best.last ? k : best), peer.keys[0]).fp;
}

function ownBox(peer, handle) {
  return peer.keys.some((k) => k.via === 'same-owner') ? `your own box ${showUntrusted(handle)}` : null;
}

function finishOk(peer, handle, { fp, gist, login, live, graceStart = false, now }) {
  const next = copyPinned(peer);
  const key = next.keys.find((k) => k.fp === fp);
  key.last = now;
  if (live && gist) key.gist = gist;
  if (live) { key.live = now; delete key.grace; } else if (graceStart && key.live == null && key.grace == null) key.grace = now;
  let loginRenamed = false;
  if (live && login !== next.github.login) {
    loginRenamed = true;
    if (!next.github.logins_seen.includes(login)) next.github.logins_seen.push(login);
    next.github.login = login;
  }
  return {
    outcome: 'ok', write: true, handle, via: key.via, pinnedNow: false,
    display: ownBox(next, handle), prompt: null, warning: null, loginRenamed, next,
  };
}

function holdOf(peer, reason, input, now) {
  const oldFp = newestFp(peer);
  const next = copyPinned(peer);
  next.held = {
    reason,
    old_fp: oldFp,
    new_fp: input.keyFp,
    old_github_id: peer.github.id,
    new_github_id: input.githubId,
    old_login: peer.github.login,
    new_login: input.githubLogin,
    gist: gistOf(input.gistId),
    at: now,
  };
  const warning = reason === 'key-changed'
    ? keyChangedWarning({
      handle: input.handle, login: input.githubLogin, githubId: input.githubId,
      oldFp, newFp: input.keyFp, cliName: input.cliName,
    })
    : ownerChangedWarning({
      handle: input.handle, oldLogin: peer.github.login, oldId: peer.github.id,
      newLogin: input.githubLogin, newId: input.githubId, oldFp, newFp: input.keyFp, cliName: input.cliName,
    });
  return {
    outcome: reason, write: true, handle: input.handle, via: null, pinnedNow: false,
    display: null, prompt: null, warning, loginRenamed: false, next,
  };
}

function withoutRevoked(peer, people) {
  if (!peer.keys.some((k) => k.via === 'person')) return peer;
  if (isTrustedPerson(people, peer.github.id)) return peer;
  const keys = peer.keys.filter((k) => k.via !== 'person');
  if (keys.length === 0) return null;
  const next = copyPinned(peer);
  next.keys = next.keys.filter((k) => k.via !== 'person');
  if (next.held && !keys.some((k) => k.fp === next.held.old_fp)) next.held = null;
  return next;
}

function personPin(stored, handle, { githubId, githubLogin, keyFp, gist, now, via = 'person' }) {
  const fresh = { fp: keyFp, gist, first: now, last: now, via, live: now };
  let next;
  let pinnedNow = true;
  if (stored && stored.github.id === githubId) {
    next = copyPinned(stored);
    next.held = null;
    const key = next.keys.find((k) => k.fp === keyFp);
    if (key) { key.last = now; key.gist = gist; key.live = now; delete key.grace; pinnedNow = false; }
    else next.keys.push(fresh);
    if (githubLogin !== next.github.login) {
      if (!next.github.logins_seen.includes(githubLogin)) next.github.logins_seen.push(githubLogin);
      next.github.login = githubLogin;
    }
  } else {
    next = { github: { id: githubId, login: githubLogin, logins_seen: [githubLogin] }, keys: [fresh], held: null };
  }
  return {
    outcome: 'ok', write: true, handle, via, pinnedNow,
    display: via === 'same-owner' ? `your own box ${showUntrusted(handle)}` : `GitHub @${showUntrusted(githubLogin)}`,
    prompt: null, warning: null, loginRenamed: false, next,
  };
}

export function decidePeer({
  record = null, handle = '', githubId, githubLogin, keyFp, gistId, live = false, graceStart = false, ownGithubId, people = null, blocked = null, reason = '', now, cliName = 'termtether',
} = {}) {
  if (typeof handle !== 'string' || !HANDLE_RE.test(handle)) return closed('malformed', '');
  const valid = record == null ? null : validatePeer(record);
  if (record != null && !valid) return closed('malformed', handle);
  const stored = valid && valid.github ? withoutRevoked(valid, people) : valid;
  const at = stamp(now);
  const isLive = live === true;
  const idOk = safeId(githubId);
  const loginOk = typeof githubLogin === 'string' && LOGIN_RE.test(githubLogin);
  const fpOk = typeof keyFp === 'string' && FP_RE.test(keyFp);
  const gist = gistOf(gistId);
  const sameOwner = isLive && idOk && safeId(ownGithubId) && githubId === ownGithubId;
  const offerOk = idOk && loginOk && fpOk && !!gist;
  const trusted = isLive && offerOk && !sameOwner && isTrustedPerson(people, githubId);
  const ownId = safeId(ownGithubId) && githubId === ownGithubId;
  if (idOk && !ownId && isBlockedId(blocked, githubId)) return closed('blocked', handle);

  if (!stored || stored.keys.length === 0) {
    if (!isLive) return closed(reason === 'identity-mismatch' ? 'identity-mismatch' : 'github-unreachable', handle);
    if (!offerOk) return closed('malformed', handle);
    if (trusted) return personPin(null, handle, { githubId, githubLogin, keyFp, gist, now: at });
    if (sameOwner) {
      const next = {
        github: { id: githubId, login: githubLogin, logins_seen: [githubLogin] },
        keys: [{ fp: keyFp, gist, first: at, last: at, via: 'same-owner', live: at }],
        held: null,
      };
      return {
        outcome: 'ok', write: true, handle, via: 'same-owner', pinnedNow: true,
        display: `your own box ${showUntrusted(handle)}`, prompt: null, warning: null, loginRenamed: false, next,
      };
    }
    const prev = stored && stored.pending;
    const sameRequest = prev && prev.github_id === githubId && prev.fp === keyFp && !requestExpired(prev.at, Date.parse(at));
    const next = {
      keys: [],
      held: null,
      pending: { fp: keyFp, gist, github_id: githubId, login: githubLogin, at: sameRequest ? prev.at : at },
    };
    return {
      outcome: 'confirming', write: true, handle, via: null, pinnedNow: false,
      display: null, prompt: confirmPrompt({ handle, login: githubLogin, githubId, keyFp }),
      warning: null, loginRenamed: false, next,
    };
  }

  const known = fpOk && stored.keys.some((k) => k.fp === keyFp);
  const sameId = idOk && githubId === stored.github.id;
  if (!isLive) {
    if (reason === 'identity-mismatch') return closed('identity-mismatch', handle);
    if (known && sameId) return finishOk(stored, handle, { fp: keyFp, gist: '', login: githubLogin, live: false, graceStart: graceStart === true, now: at });
    return closed('github-unreachable', handle);
  }
  if (!offerOk) return closed('malformed', handle);
  if (trusted && (!sameId || !known || stored.held)) {
    return personPin(stored, handle, { githubId, githubLogin, keyFp, gist, now: at });
  }
  if (sameOwner && offerOk && (!sameId || !known || stored.held)) {
    return personPin(stored, handle, { githubId, githubLogin, keyFp, gist, now: at, via: 'same-owner' });
  }
  const input = { handle, githubId, githubLogin, keyFp, gistId: gist, cliName };
  if (!sameId) return holdOf(stored, 'owner-changed', input, at);
  if (!known) return holdOf(stored, 'key-changed', input, at);
  return finishOk(stored, handle, { fp: keyFp, gist, login: githubLogin, live: true, now: at });
}

function dirProblem(dir, uid) {
  let st;
  try { st = lstatSync(dir); }
  catch (e) {
    if (e && e.code === 'ENOENT') return 'missing';
    return 'unreadable';
  }
  if (st.isSymbolicLink()) return 'symlink';
  if (!st.isDirectory()) return 'not-directory';
  if (uid != null && st.uid !== uid) return 'owner';
  if (st.mode & 0o022) return 'writable';
  return null;
}

function tightenDir(dir) {
  try {
    if ((lstatSync(dir).mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  } catch { /* empty */ }
}

export function readStoreFile(file, validate, empty, { uid = currentUid() } = {}) {
  const dir = dirname(file);
  const dwhy = dirProblem(dir, uid);
  if (dwhy === 'missing') return { ok: true, missing: true, doc: empty(), tightened: false };
  if (dwhy) return { ok: false, reason: 'directory-' + dwhy, doc: null, tightened: false };
  let fd;
  try { fd = openSync(file, FS.O_RDONLY | (FS.O_NOFOLLOW || 0)); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, missing: true, doc: empty(), tightened: false };
    if (e && (e.code === 'ELOOP' || e.code === 'EPERM')) return { ok: false, reason: 'symlink', doc: null, tightened: false };
    return { ok: false, reason: 'unreadable', doc: null, tightened: false };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: 'not-file', doc: null, tightened: false };
    if (uid != null && st.uid !== uid) return { ok: false, reason: 'owner', doc: null, tightened: false };
    if (st.mode & 0o022) return { ok: false, reason: 'writable', doc: null, tightened: false };
    let tightened = false;
    if ((st.mode & 0o777) !== 0o600) {
      try { fchmodSync(fd, 0o600); tightened = true; }
      catch { return { ok: false, reason: 'mode', doc: null, tightened: false }; }
    }
    let parsed;
    try { parsed = JSON.parse(readFileSync(fd, 'utf8')); }
    catch { return { ok: false, reason: 'malformed', doc: null, tightened }; }
    const doc = validate(parsed);
    if (!doc) return { ok: false, reason: 'malformed', doc: null, tightened };
    tightenDir(dir);
    return { ok: true, missing: false, doc, tightened };
  } catch {
    return { ok: false, reason: 'unreadable', doc: null, tightened: false };
  } finally {
    try { closeSync(fd); } catch { /* empty */ }
  }
}

export function writeStoreFile(file, doc, validate, { uid = currentUid() } = {}) {
  const normalized = validate(doc);
  if (!normalized) return { ok: false, reason: 'malformed' };
  const dir = dirname(file);
  let why = dirProblem(dir, uid);
  if (why === 'missing') {
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); }
    catch { return { ok: false, reason: 'directory-unreadable' }; }
    why = dirProblem(dir, uid);
  }
  if (why) return { ok: false, reason: 'directory-' + why };
  try { chmodSync(dir, 0o700); }
  catch { return { ok: false, reason: 'directory-mode' }; }
  let st = null;
  try { st = lstatSync(file); }
  catch (e) {
    if (!e || e.code !== 'ENOENT') return { ok: false, reason: 'unreadable' };
  }
  if (st) {
    if (st.isSymbolicLink()) return { ok: false, reason: 'symlink' };
    if (!st.isFile()) return { ok: false, reason: 'not-file' };
    if (uid != null && st.uid !== uid) return { ok: false, reason: 'owner' };
    if (st.mode & 0o022) return { ok: false, reason: 'writable' };
  }
  try {
    writeFileAtomic(file, JSON.stringify(normalized, null, 2) + '\n', { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  return { ok: true };
}

export function readPeerFile(file, opts = {}) {
  return readStoreFile(file, validateDoc, emptyDoc, opts);
}

export function writePeerFile(file, doc, opts = {}) {
  return writeStoreFile(file, doc, validateDoc, opts);
}

export function storeRefusal(cmd, reason, name = PEERS_FILE_NAME) {
  const why = {
    symlink: 'is a symlink',
    'not-file': 'is not a regular file',
    owner: 'is owned by another user',
    writable: 'is group or world writable',
    malformed: 'is not a v1 pin store',
    unreadable: 'cannot be read',
    mode: 'cannot be tightened to mode 0600',
    'directory-writable': 'lives in a group or world writable directory',
    'directory-symlink': 'lives under a symlinked directory',
    'directory-owner': 'lives in a directory owned by another user',
    'directory-not-directory': 'does not live in a directory',
    'directory-unreadable': 'directory cannot be created',
    'directory-mode': 'directory cannot be tightened to mode 0700',
  }[reason] || 'cannot be used';
  return `${cmd}: ${name} ${why}; refusing it`;
}

export function applyPeerDecision(file, input) {
  const loaded = readPeerFile(file);
  if (!loaded.ok) return { ...closed('refused', ''), reason: loaded.reason };
  const record = loaded.doc.peers[input && input.handle] || null;
  const decision = decidePeer({ people: null, blocked: null, ...input, record });
  if (!decision.write) return decision;
  const doc = withPeers(loaded.doc, { ...loaded.doc.peers, [decision.handle]: decision.next });
  const wrote = writePeerFile(file, doc);
  if (!wrote.ok) return { ...closed('refused', decision.handle), reason: wrote.reason };
  return decision;
}

function cloneDoc(doc) {
  return withPeers(doc, { ...doc.peers });
}

function clearHold(peer, now) {
  const held = peer.held;
  const next = copyPinned(peer);
  next.held = null;
  if (held.new_github_id !== next.github.id) next.github.id = held.new_github_id;
  if (held.new_login !== next.github.login) {
    if (!next.github.logins_seen.includes(held.new_login)) next.github.logins_seen.push(held.new_login);
    next.github.login = held.new_login;
  }
  if (!next.keys.some((k) => k.fp === held.new_fp)) {
    next.keys.push({ fp: held.new_fp, gist: held.gist, first: now, last: now, via: 'confirmed', live: held.at });
  }
  return next;
}

function pinPending(peer, now) {
  const p = peer.pending;
  return {
    github: { id: p.github_id, login: p.login, logins_seen: [p.login] },
    keys: [{ fp: p.fp, gist: p.gist, first: now, last: now, via: 'confirmed', live: p.at }],
    held: null,
  };
}

export function planTrust(doc, { handle, fp, now, cliName = 'termtether' } = {}) {
  if (typeof handle !== 'string' || !HANDLE_RE.test(handle)) {
    return { code: 1, changed: false, lines: [`collab trust: refusing handle ${showUntrusted(handle)}`], doc };
  }
  if (fp != null && (typeof fp !== 'string' || !FP_RE.test(fp))) {
    return {
      code: 1, changed: false, doc,
      lines: [`collab trust: refusing fingerprint ${showUntrusted(fp)} for handle ${showUntrusted(handle)}`],
    };
  }
  const peer = doc.peers[handle];
  if (!peer) {
    return { code: 1, changed: false, lines: [`collab trust: no pending confirmation for ${showUntrusted(handle)}`], doc };
  }
  const at = stamp(now);
  if (peer.held) {
    const warning = peer.held.reason === 'owner-changed'
      ? ownerChangedWarning({
        handle, oldLogin: peer.held.old_login, oldId: peer.held.old_github_id,
        newLogin: peer.held.new_login, newId: peer.held.new_github_id,
        oldFp: peer.held.old_fp, newFp: peer.held.new_fp, cliName,
      })
      : keyChangedWarning({
        handle, login: peer.held.new_login, githubId: peer.held.new_github_id,
        oldFp: peer.held.old_fp, newFp: peer.held.new_fp, cliName,
      });
    const lines = [...sideBySide(peer.held), warning];
    if (fp == null) {
      lines.push('collab trust: this hold needs the presented fingerprint');
      return { code: 1, changed: false, lines, doc };
    }
    if (fp !== peer.held.new_fp) {
      lines.push(`collab trust: ${showUntrusted(fp)} is not the presented key ${showUntrusted(peer.held.new_fp)}`);
      return { code: 1, changed: false, lines, doc };
    }
    const nextDoc = cloneDoc(doc);
    nextDoc.peers[handle] = clearHold(peer, at);
    return {
      code: 0, changed: true, lines, doc: nextDoc,
      done: `pinned ${showUntrusted(handle)} ${showUntrusted(fp)}; the previous key stays`,
    };
  }
  if (peer.pending && requestExpired(peer.pending.at, Date.parse(at))) {
    return {
      code: 1, changed: false, doc,
      lines: [`collab trust: the request from ${showUntrusted(handle)} timed out; it is pinned only if they connect again`],
    };
  }
  if (peer.pending) {
    const prompt = confirmPrompt({
      handle, login: peer.pending.login, githubId: peer.pending.github_id, keyFp: peer.pending.fp,
    });
    if (fp == null) {
      const cmd = trustCommand(handle, peer.pending.fp, cliName);
      const cli = showUntrusted(cliName);
      return {
        code: 1, changed: false, doc,
        lines: [
          prompt,
          'collab trust: a first contact needs the fingerprint you checked; the bare form pins whatever offer is pending, unseen',
          cmd
            ? `Check the key above against \`${cli} collab peers\` and with the peer, then run: ${cmd}`
            : 'The pending fingerprint is not valid, so there is nothing to trust.',
        ],
      };
    }
    if (fp !== peer.pending.fp) {
      return {
        code: 1, changed: false, doc,
        lines: [prompt, `collab trust: ${showUntrusted(fp)} is not the key waiting for confirmation`],
      };
    }
    const nextDoc = cloneDoc(doc);
    nextDoc.peers[handle] = pinPending(peer, at);
    return {
      code: 0, changed: true, lines: [prompt], doc: nextDoc,
      done: `pinned ${showUntrusted(handle)} via confirmed`,
    };
  }
  return {
    code: 1, changed: false, doc,
    lines: [`collab trust: ${showUntrusted(handle)} has no confirmation pending and no hold`],
  };
}

export function planForget(doc, { handle } = {}) {
  if (typeof handle !== 'string' || !HANDLE_RE.test(handle)) {
    return { code: 1, changed: false, lines: [`collab forget: refusing handle ${showUntrusted(handle)}`], doc };
  }
  if (!doc.peers[handle]) {
    return { code: 1, changed: false, lines: [`collab forget: no peer ${showUntrusted(handle)}`], doc };
  }
  const peers = { ...doc.peers };
  delete peers[handle];
  return { code: 0, changed: true, lines: [], done: `forgot ${showUntrusted(handle)}`, doc: withPeers(doc, peers) };
}

export function formatPeers(doc, cliName = 'termtether', {
  terminal = true, own = null, wordsOf = null, only = null, people = null, blocked = null, now = Date.now(),
} = {}) {
  const live = (h) => { const p = doc.peers[h]; return p.keys.length > 0 || !p.pending || !requestExpired(p.pending.at, now); };
  const handles = Object.keys(doc.peers).sort().filter((h) => (only == null || h === only) && live(h));
  const lines = only == null ? peopleLines(people, blocked, cliName, { terminal }) : [];
  const trustHint = terminal && only == null ? [`trust a person (all their boxes): ${showUntrusted(cliName)} collab trust-person <github-login>`] : [];
  if (handles.length === 0) return [...lines, only == null ? 'no collab peers pinned' : `no pin record for ${showUntrusted(only)}`, ...trustHint];
  const cli = showUntrusted(cliName);
  let checking = false;
  const words = (fp) => {
    if (typeof wordsOf !== 'function') return null;
    try { const w = wordsOf(fp); return Array.isArray(w) && w.length ? w.map((x) => showUntrusted(x)).join(' ') : null; } catch { return null; }
  };
  for (const handle of handles) {
    const peer = doc.peers[handle];
    const shown = showUntrusted(handle);
    if (peer.keys.length > 0) {
      const own = ownBox(peer, handle);
      const fps = terminal
        ? peer.keys.map((k) => `${showUntrusted(k.fp)} via ${k.via}${k.via === 'person' && !isTrustedPerson(people, peer.github.id) ? ' (revoked: person removed)' : ''}`).join(', ')
        : `${peer.keys.length} key${peer.keys.length === 1 ? '' : 's'}`;
      lines.push(`pinned ${shown}${own ? '  ' + own : ''}  GitHub @${showUntrusted(peer.github.login)} id ${peer.github.id}  ${fps}`);
    }
    if (!terminal) {
      if (peer.pending) {
        lines.push(`handle ${shown} is GitHub @${showUntrusted(peer.pending.login)} (id ${showUntrusted(peer.pending.github_id)}): confirming, not pinned. ${expiresPart(peer.pending.at)}`);
      }
      if (peer.held) lines.push(agentHoldWarning(peer.held.reason, { handle, held: peer.held, cliName }));
      if (peer.pending || peer.held) {
        lines.push(`  Only a person approves this, in a terminal on this box. You cannot approve it. Ask your user to run \`${showUntrusted(cliName)} collab peers\` themselves, in their own terminal on this box.`);
      }
      continue;
    }
    if (peer.pending) {
      lines.push(confirmPrompt({
        handle, login: peer.pending.login, githubId: peer.pending.github_id, keyFp: peer.pending.fp,
      }));
      const w = words(peer.pending.fp);
      if (w) lines.push(`  check words  ${w}`);
      lines.push(`  ${expiresPart(peer.pending.at)}`);
      lines.push(`  trust the person (all their boxes): ${cli} collab trust-person ${showUntrusted(peer.pending.login)}`);
      lines.push(`  refuse (blocks GitHub id ${showUntrusted(peer.pending.github_id)} until you unblock it): ${cli} collab refuse ${shown}`);
      checking = true;
      const cmd = trustCommand(handle, peer.pending.fp, cliName);
      lines.push(cmd ? `  confirming — not pinned. Run: ${cmd}` : '  confirming — not pinned. The pending fingerprint is not valid, so there is nothing to trust.');
    }
    if (peer.held) {
      lines.push(peer.held.reason === 'owner-changed'
        ? ownerChangedWarning({
          handle, oldLogin: peer.held.old_login, oldId: peer.held.old_github_id,
          newLogin: peer.held.new_login, newId: peer.held.new_github_id,
          oldFp: peer.held.old_fp, newFp: peer.held.new_fp, cliName,
        })
        : keyChangedWarning({
          handle, login: peer.held.new_login, githubId: peer.held.new_github_id,
          oldFp: peer.held.old_fp, newFp: peer.held.new_fp, cliName,
        }));
      const w = words(peer.held.new_fp);
      if (w) lines.push(`  presented key check words  ${w}`);
      checking = true;
    }
  }
  if (checking) lines.push(...ownBoxLines(own, cliName));
  return [...lines, ...trustHint];
}

function expiresPart(at) {
  const t = Date.parse(at);
  return Number.isFinite(t) ? `Request from ${showUntrusted(at)}; it times out at ${new Date(t + REQUEST_TTL_MS).toISOString()}.` : 'Request time unreadable.';
}

function peopleLines(people, blocked, cliName, { terminal }) {
  const lines = [];
  const cli = showUntrusted(cliName);
  const byId = (m) => (m && typeof m === 'object' ? Object.keys(m).sort((a, b) => Number(a) - Number(b)) : []);
  for (const id of byId(people)) {
    const p = people[id];
    lines.push(`trusted person  GitHub @${showUntrusted(p.login)} id ${showUntrusted(id)}  since ${showUntrusted(p.added)}  https://github.com/${showUntrusted(p.login)}`);
  }
  for (const id of byId(blocked)) {
    const b = blocked[id];
    lines.push(`blocked  GitHub @${showUntrusted(b.login)} id ${showUntrusted(id)}  since ${showUntrusted(b.at)}${terminal ? `  (unblock: ${cli} collab unblock ${showUntrusted(id)})` : ''}`);
  }
  return lines;
}

export function ownBoxLines(own, cliName = 'termtether') {
  const cli = showUntrusted(cliName);
  const lines = [''];
  if (own && typeof own.fp === 'string' && FP_RE.test(own.fp)) {
    const w = Array.isArray(own.words) && own.words.length ? own.words.map((x) => showUntrusted(x)).join(' ') : '';
    lines.push(`this box (yours)  ${own.fp}${w ? `  check words  ${w}` : ''}`);
  } else {
    lines.push(`this box (yours)  key not readable here; \`${cli} identity\` shows it`);
  }
  lines.push(
    'Compare before you confirm, person to person over a channel you already trust (a call, in person, a chat',
    `you know is them), not through this collaboration channel or an agent. The peer's owner runs \`${cli} identity\``,
    'on their box: its fingerprint or words must match the ones listed above for their handle. Read them this',
    "box's words so they can check you the same way.",
  );
  return lines;
}

export async function verifyAids(file, opts = {}) {
  let wordsOf = null;
  let own = null;
  try {
    const m = await import('./fp-shared.mjs');
    wordsOf = (fp) => { const w = m.fpWords(fp); return Array.isArray(w) && w.length ? w : null; };
  } catch { /* empty */ }
  try {
    const m = await import('./identity-cli.mjs');
    const env = opts.env || process.env;
    const idFile = opts.identityFile || env.TT_IDENTITY_FILE || join(opts.configDir || dirname(file), 'box-identity.json');
    const k = m.readBoxFingerprint(idFile);
    if (k && typeof k.fp === 'string') own = { fp: k.fp, words: wordsOf ? wordsOf(k.fp) : null };
  } catch { /* empty */ }
  return { own, wordsOf };
}

export function collabUsage(cliName = 'termtether') {
  return [
    `usage: ${cliName} collab on`,
    `       ${cliName} collab off`,
    `       ${cliName} collab peers`,
    `       ${cliName} collab trust <handle> SHA256:<fp>`,
    `       ${cliName} collab forget <handle>`,
    `       ${cliName} collab trust-person <github-login>`,
    `       ${cliName} collab untrust-person <github-login|id|identity-id>`,
    `       ${cliName} collab refuse <handle>`,
    `       ${cliName} collab unblock <github-login|id|identity-id>`,
    `       ${cliName} collab ls`,
    `       ${cliName} collab show <rid|handle> [--follow]`,
    `       ${cliName} collab watch [<rid|handle>]`,
    `       ${cliName} collab purge [<rid|handle>]`,
    `       ${cliName} collab read-receipts [on|off]`,
  ].join('\n');
}

function loadPlan(file, cmd) {
  const loaded = readPeerFile(file);
  if (!loaded.ok) return { error: { code: 1, lines: [storeRefusal(cmd, loaded.reason)] } };
  return { doc: loaded.doc };
}

async function commitPlan(file, plan, out) {
  if (plan.code !== 0) {
    for (const line of plan.lines) out.error(line);
    return plan.code;
  }
  for (const line of plan.lines) out.log(line);
  if (plan.changed) {
    const wrote = writePeerFile(file, plan.doc);
    if (!wrote.ok) { out.error(storeRefusal('collab', wrote.reason)); return 1; }
  }
  if (plan.done) out.log(plan.done);
  return 0;
}

const stdioIsTTY = () => !!(process.stdin.isTTY && process.stdout.isTTY);

const noTtyLines = (verb, what) => Object.freeze([
  `collab ${verb}: refused, this is not a terminal. ${what} is a human step:`,
  'run it yourself in a terminal on this box. An agent cannot approve a peer.',
]);
export const NO_TTY_LINES = noTtyLines('trust', 'Approving a peer or a new key');
export const NO_TTY_FORGET_LINES = noTtyLines('forget', 'Forgetting a peer (a held peer becomes a new first contact)');

export const trustQuestion = (handle) => `Type the handle ${showUntrusted(handle)} to pin this key, or press Enter to cancel: `;
export const forgetQuestion = (handle) => `Type the handle ${showUntrusted(handle)} to forget its pin, or press Enter to cancel: `;

async function askLine(question) {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(question); } finally { rl.close(); }
}

export const isTerminal = (opts) => (opts.isTTY === undefined ? stdioIsTTY() : opts.isTTY === true);

async function confirmAndCommit(file, plan, out, opts, { handle, question, refused }) {
  if (plan.code !== 0 || !plan.changed) return commitPlan(file, plan, out);
  for (const line of plan.lines) out.log(line);
  const ask = typeof opts.ask === 'function' ? opts.ask : askLine;
  let typed = '';
  try { typed = String(await ask(question(handle)) ?? '').trim(); } catch { typed = ''; }
  if (typed !== handle) {
    out.error(`${refused} (you did not type ${showUntrusted(handle)}); nothing was changed`);
    return 1;
  }
  return commitPlan(file, { ...plan, lines: [] }, out);
}

export async function collabPeersCommand(argv, opts = {}) {
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  const file = opts.file || peersPath();
  const sub = argv && argv[0];
  const usage = () => { out.error(collabUsage(cliName)); return 2; };
  if (sub === 'peers') {
    if (!argv || argv.length !== 1) return usage();
    const loaded = loadPlan(file, 'collab peers');
    if (loaded.error) { out.error(loaded.error.lines[0]); return loaded.error.code; }
    const terminal = isTerminal(opts);
    const aids = terminal ? await verifyAids(file, opts) : {};
    const { readPeopleFile, peoplePath } = await import('./collab-people.mjs');
    const ppl = readPeopleFile(opts.peopleFile || peoplePath(file));
    if (!ppl.ok) { out.error(storeRefusal('collab peers', ppl.reason, 'collab-people.json')); return 1; }
    const now = opts.now != null ? Date.parse(stamp(opts.now)) : Date.now();
    for (const line of formatPeers(loaded.doc, cliName, { terminal, people: ppl.doc.people, blocked: ppl.doc.blocked, now, ...aids })) out.log(line);
    return 0;
  }
  if (sub === 'trust') {
    if (!argv || (argv.length !== 2 && argv.length !== 3)) return usage();
    if (!isTerminal(opts)) {
      for (const line of NO_TTY_LINES) out.error(line);
      return 1;
    }
    const loaded = loadPlan(file, 'collab trust');
    if (loaded.error) {
      out.error(`collab trust: handle ${showUntrusted(argv[1])}`);
      for (const line of loaded.error.lines) out.error(line);
      return loaded.error.code;
    }
    const plan = planTrust(loaded.doc, { handle: argv[1], fp: argv.length === 3 ? argv[2] : undefined, now: opts.now, cliName });
    return confirmAndCommit(file, plan, out, opts, { handle: argv[1], question: trustQuestion, refused: 'collab trust: not confirmed' });
  }
  if (sub === 'forget') {
    if (!argv || argv.length !== 2) return usage();
    if (!isTerminal(opts)) {
      for (const line of NO_TTY_FORGET_LINES) out.error(line);
      return 1;
    }
    const loaded = loadPlan(file, 'collab forget');
    if (loaded.error) {
      out.error(`collab forget: handle ${showUntrusted(argv[1])}`);
      for (const line of loaded.error.lines) out.error(line);
      return loaded.error.code;
    }
    const plan = planForget(loaded.doc, { handle: argv[1] });
    return confirmAndCommit(file, plan, out, opts, { handle: argv[1], question: forgetQuestion, refused: 'collab forget: not confirmed' });
  }
  return usage();
}
