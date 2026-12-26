import { closeSync, chmodSync, fstatSync, mkdirSync, openSync, readFileSync, unlinkSync, constants as FS } from 'node:fs';
import { dirname, join } from 'node:path';
import { readOwnerRecord, untrustedReason } from './gh-owner-store.mjs';
import { writeFileAtomic } from './http-util.mjs';

export const GITHUB_IDENTITY_FILE = 'github-identity.json';
export const FEATURES = Object.freeze(['verify', 'collab']);

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GIST_RE = /^[A-Za-z0-9]{1,64}$/;
const quiet = { error() {}, warn() {}, log() {} };

export function githubIdentityFile(ownerFile) {
  return join(dirname(ownerFile), GITHUB_IDENTITY_FILE);
}

export function featureList(users) {
  const have = new Set(Array.isArray(users) ? users : []);
  return FEATURES.filter((name) => have.has(name));
}

export function validGithubIdentity(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  if (Object.prototype.hasOwnProperty.call(r, 'token')) return false;
  const noId = r.github_id === null;
  if (!noId && (!Number.isSafeInteger(r.github_id) || r.github_id <= 0)) return false;
  if (typeof r.login !== 'string' || (r.login !== '' && !LOGIN_RE.test(r.login))) return false;
  if (typeof r.gist_id !== 'string' || !GIST_RE.test(r.gist_id)) return false;
  if (!Array.isArray(r.users) || r.users.length > FEATURES.length) return false;
  const seen = new Set();
  for (const u of r.users) {
    if (typeof u !== 'string' || !FEATURES.includes(u) || seen.has(u)) return false;
    seen.add(u);
  }
  if (noId && seen.has('collab')) return false;
  if (r.fp != null && (typeof r.fp !== 'string' || r.fp.length === 0)) return false;
  if (r.at != null && (typeof r.at !== 'number' || !Number.isFinite(r.at))) return false;
  return true;
}

function inspect(file) {
  if (!file) return { exists: false, record: null };
  let fd;
  try { fd = openSync(file, FS.O_RDONLY | (FS.O_NOFOLLOW || 0)); }
  catch (e) {
    if (e && e.code === 'ELOOP') return { exists: true, record: null };
    return { exists: false, record: null };
  }
  try {
    const st = fstatSync(fd);
    if (untrustedReason(st)) return { exists: true, record: null };
    let raw;
    try { raw = JSON.parse(readFileSync(fd, 'utf8')); } catch { return { exists: true, record: null }; }
    if (!validGithubIdentity(raw)) return { exists: true, record: null };
    return { exists: true, record: raw };
  } catch { return { exists: true, record: null }; }
  finally { try { closeSync(fd); } catch { /* empty */ } }
}

function blank(file, gistId, owner) {
  const gist = gistId && GIST_RE.test(String(gistId)) ? String(gistId) : null;
  const githubId = owner && Number.isSafeInteger(owner.github_id) && owner.github_id > 0 ? owner.github_id : null;
  return {
    source: 'none', file, login: owner && owner.login ? owner.login : null, githubId,
    gistId: gist, at: null, fp: null, users: [],
  };
}

export function readFeatureState({ configDir, ownerFile, boxGist } = {}) {
  const ownerPath = ownerFile || (configDir ? join(configDir, 'github-owner.json') : null);
  const file = ownerPath ? githubIdentityFile(ownerPath) : (configDir ? join(configDir, GITHUB_IDENTITY_FILE) : null);
  const got = inspect(file);
  if (got.record) {
    return {
      source: 'file', file, login: got.record.login || null, githubId: got.record.github_id,
      gistId: got.record.gist_id, at: got.record.at ?? null, fp: got.record.fp || null,
      users: featureList(got.record.users),
    };
  }
  const owner = ownerPath ? readOwnerRecord(ownerPath, { log: quiet }) : null;
  const gist = boxGist && GIST_RE.test(String(boxGist)) ? String(boxGist) : '';
  if (!got.exists && owner && Number.isSafeInteger(owner.github_id) && owner.github_id > 0 && gist) {
    return {
      source: 'legacy', file, login: owner.login || null, githubId: owner.github_id,
      gistId: gist, at: null, fp: null, users: ['verify', 'collab'],
    };
  }
  if (!got.exists && gist) {
    return {
      source: 'legacy', file, login: owner && owner.login ? owner.login : null, githubId: null,
      gistId: gist, at: null, fp: null, users: ['verify'],
    };
  }
  return blank(file, gist, owner);
}

export function writeFeatureState(file, { login, githubId, gistId, at, fp, users }) {
  const rec = {
    v: 1,
    login: typeof login === 'string' ? login : '',
    github_id: githubId == null ? null : githubId,
    gist_id: String(gistId),
    at: typeof at === 'number' && Number.isFinite(at) ? at : Date.now(),
    users: featureList(users),
  };
  if (typeof fp === 'string' && fp.length > 0) rec.fp = fp;
  if (!validGithubIdentity(rec)) throw new Error('refusing to write a malformed GitHub identity record');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, JSON.stringify(rec) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return rec;
}

export function removeFeatureState(file) {
  try { unlinkSync(file); return true; }
  catch (e) { if (e && e.code === 'ENOENT') return false; throw e; }
}

function gistFor(state, feature) {
  if (!state || !state.users.includes(feature)) return null;
  return state.gistId || null;
}

export function browserGistId({ configDir, ownerFile, boxGist } = {}) {
  return gistFor(readFeatureState({ configDir, ownerFile, boxGist }), 'verify');
}

export function collabGistId({ configDir, ownerFile, boxGist } = {}) {
  const state = readFeatureState({ configDir, ownerFile, boxGist });
  return state && state.users.length ? (state.gistId || null) : null;
}

export function githubIdForBox({ configDir, ownerFile } = {}) {
  const ownerPath = ownerFile || (configDir ? join(configDir, 'github-owner.json') : null);
  if (!ownerPath) return null;
  const got = inspect(githubIdentityFile(ownerPath));
  if (got.record && Number.isSafeInteger(got.record.github_id)) return got.record.github_id;
  const owner = readOwnerRecord(ownerPath, { log: quiet });
  return owner && Number.isSafeInteger(owner.github_id) ? owner.github_id : null;
}
