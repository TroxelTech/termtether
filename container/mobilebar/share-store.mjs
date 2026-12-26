import { openSync, fstatSync, readFileSync, closeSync, lstatSync, mkdirSync, chmodSync, constants as FS } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { withConfigLock } from './config-lock.mjs';
import { untrustedReason } from './gh-owner-store.mjs';
import { foldIdentity, foldSubject } from './ident-fold.mjs';

export const SHARE_FILE_NAME = 'shares.json';
export const shareFile = (configDir) => join(configDir, SHARE_FILE_NAME);
export const MAX_SHARES = 50;
export const SHARE_WATCH_MS = 5_000;

export const SHARE_EMAIL_NOTE = 'An email share only matches the address the guest signs in with — on GitHub '
  + 'sign-in that is their PRIMARY verified GitHub email. Prefer email shares.';
export const SHARE_LOGIN_NOTE = 'A github: share follows the LOGIN: if they rename or delete their account, '
  + 'whoever registers that login next gets in. Prefer an email share.';
export const SHARE_ACCESS_NOTE = 'A standard guest gets FULL access: a shell as your Unix account, in your tmux sessions. '
  + 'Share only with someone you would hand your unlocked laptop to. A read-only guest can watch every workspace '
  + 'on this TermTether but cannot type, and gets no file browsing or downloads and no forwarded HTTP.';
export const SHARE_KICK_NOTE = 'Removing someone cuts their access and closes their sessions, but cannot undo '
  + 'anything they did or set up while they had a shell (an SSH key, a cron job, a running process, another '
  + 'share, a TT_ALLOWED_SUBS line). Check `share ls` and relay.env afterwards.';

export const SHARE_CAP_NOTIFICATIONS = 'notifications';
export const SHARE_CAPS = Object.freeze([SHARE_CAP_NOTIFICATIONS]);

export const SHARE_ROLE_CO_OWNER = 'co-owner';
export const SHARE_ROLE_STANDARD = 'standard';
export const SHARE_ROLE_READ_ONLY = 'read-only';
export const SHARE_ROLES = Object.freeze([SHARE_ROLE_CO_OWNER, SHARE_ROLE_STANDARD, SHARE_ROLE_READ_ONLY]);
export const DEFAULT_SHARE_ROLE = SHARE_ROLE_STANDARD;

export function parseShareRole(input) {
  const r = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (SHARE_ROLES.includes(r)) return { ok: true, role: r };
  return { ok: false, why: `role must be ${SHARE_ROLES.join(', ')}` };
}
export function storedRole(entry) {
  if (!entry || typeof entry !== 'object' || !Object.prototype.hasOwnProperty.call(entry, 'role') || entry.role === undefined) return DEFAULT_SHARE_ROLE;
  return SHARE_ROLES.includes(entry.role) ? entry.role : SHARE_ROLE_READ_ONLY;
}

const GH_LOGIN_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
const EMAIL_RE = /^[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function parseShareTarget(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return { ok: false, why: 'say who to share with: email:<address> or github:<login>' };
  if (raw.length > 300 || /[^\x21-\x7e]/.test(raw)) return { ok: false, why: 'only plain ASCII, with no spaces' };
  const s = foldIdentity(raw);
  if (/^local:/.test(s)) return { ok: false, why: 'local: is this box\'s own local-mode subject and is never shared' };
  let kind, value;
  const m = /^([a-z]+):(.*)$/.exec(s);
  if (m && (m[1] === 'email' || m[1] === 'github')) { kind = m[1]; value = m[2]; }
  else if (m) return { ok: false, why: `unknown kind "${m[1].slice(0, 16)}" — use email:<address> or github:<login>` };
  else if (s.includes('@') && !s.startsWith('@')) { kind = 'email'; value = s; }
  else { kind = 'github'; value = s.replace(/^@/, ''); }
  if (kind === 'email') {
    if (value.length > 254 || !EMAIL_RE.test(value)) return { ok: false, why: 'that is not an email address' };
  } else if (!GH_LOGIN_RE.test(value)) return { ok: false, why: 'that is not a GitHub login' };
  return { ok: true, sub: `${kind}:${value}`, kind };
}

function cleanCaps(raw) {
  const caps = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return caps;
  for (const name of SHARE_CAPS) if (raw[name] === true) caps[name] = true;
  return caps;
}
function withCaps(entry, caps) {
  const row = { sub: entry.sub, added: entry.added || '', role: storedRole(entry) };
  if (caps && Object.keys(caps).length) row.caps = caps;
  return row;
}
export function capPatch(raw) {
  if (raw == null) return { ok: true, patch: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, why: 'capabilities must be flags' };
  const patch = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!SHARE_CAPS.includes(k)) return { ok: false, why: 'unknown share capability' };
    if (v !== true && v !== false) return { ok: false, why: 'a capability is on or off' };
    patch[k] = v;
  }
  return { ok: true, patch };
}
function applyPatch(entry, patch) {
  const caps = cleanCaps(entry && entry.caps);
  for (const [k, v] of Object.entries(patch || {})) { if (v === true) caps[k] = true; else delete caps[k]; }
  return withCaps(entry, caps);
}
const sameCaps = (a, b) => JSON.stringify(cleanCaps(a)) === JSON.stringify(cleanCaps(b));

function cleanEntries(doc) {
  const out = []; const seen = new Set();
  for (const e of (doc && Array.isArray(doc.shares)) ? doc.shares : []) {
    const p = parseShareTarget(e && e.sub);
    if (!p.ok || p.sub !== e.sub || seen.has(p.sub)) continue;
    seen.add(p.sub);
    out.push(withCaps({ sub: p.sub, added: typeof e.added === 'string' ? e.added.slice(0, 40) : '', role: storedRole(e) }, cleanCaps(e && e.caps)));
    if (out.length >= MAX_SHARES) break;
  }
  return out;
}

const currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

export function shareFileKey(file) {
  try { const st = lstatSync(file); return `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`; } catch (e) { return e && e.code === 'ENOENT' ? null : 'unreadable'; }
}

export function readShares(file, { uid = currentUid() } = {}) {
  let fd;
  const key = shareFileKey(file);
  try { fd = openSync(file, FS.O_RDONLY | (FS.O_NOFOLLOW || 0) | (FS.O_NONBLOCK || 0)); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { shares: [], refused: null, key: null };
    return { shares: [], refused: e && e.code === 'ELOOP' ? 'is a symlink' : `could not be opened (${(e && e.code) || 'error'})`, key };
  }
  try {
    const why = untrustedReason(fstatSync(fd), uid);
    if (why) return { shares: [], refused: why, key };
    let doc; try { doc = JSON.parse(readFileSync(fd, 'utf8')); } catch { return { shares: [], refused: 'is not valid JSON', key }; }
    return { shares: cleanEntries(doc), refused: null, key };
  } catch { return { shares: [], refused: 'could not be read', key }; }
  finally { try { closeSync(fd); } catch { /* empty */ } }
}

export function writeShares(file, shares, opts = {}) {
  const r = saveShares(file, shares, opts);
  return r.shares || null;
}
function saveShares(file, shares, { expectKey } = {}) {
  const doc = { v: 1, shares: cleanEntries({ shares }) };
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    return withConfigLock(dirname(file), () => {
      const wrote = writeFileAtomic(file, JSON.stringify(doc, null, 2) + '\n', {
        mode: 0o600, ...(expectKey !== undefined ? { precondition: () => shareFileKey(file) === expectKey } : {}),
      });
      if (wrote === false) return RACED;
      chmodSync(file, 0o600);
      return { shares: doc.shares };
    });
  } catch (e) { if (e && e.configLock) return { ok: false, why: e.message }; throw e; }
}
const RACED = { ok: false, why: 'the share list changed while saving — look again and retry' };

export function addShare(file, input, { owners = new Set(), now = () => new Date(), caps, role } = {}) {
  const p = parseShareTarget(input);
  if (!p.ok) return p;
  const want = capPatch(caps);
  if (!want.ok) return want;
  let wantRole = null;
  if (role != null) { const r = parseShareRole(role); if (!r.ok) return r; wantRole = r.role; }
  if (owners.has(p.sub)) return { ok: false, why: 'that identity is already this box\'s owner' };
  const cur = readShares(file);
  if (cur.refused) return { ok: false, why: `${SHARE_FILE_NAME} ${cur.refused} — remove it, then share again` };
  const have = cur.shares.find((e) => e.sub === p.sub);
  const unchanged = () => ({ ok: true, sub: p.sub, kind: p.kind, role: have.role, added: false, changed: false, shares: cur.shares });
  if (have && !want.patch && (!wantRole || wantRole === have.role)) return unchanged();
  if (!have && cur.shares.length >= MAX_SHARES) return { ok: false, why: `at most ${MAX_SHARES} shares per box` };
  const base = have ? { ...have, ...(wantRole ? { role: wantRole } : {}) } : { sub: p.sub, added: now().toISOString(), role: wantRole || DEFAULT_SHARE_ROLE };
  const row = applyPatch(base, want.patch || {});
  if (have && sameCaps(have.caps, row.caps) && row.role === have.role) return unchanged();
  const next = have ? cur.shares.map((e) => (e.sub === p.sub ? row : e)) : cur.shares.concat([row]);
  const saved = saveShares(file, next, { expectKey: cur.key });
  if (!saved.shares) return saved;
  const { shares } = saved;
  return { ok: true, sub: p.sub, kind: p.kind, role: row.role, added: !have, changed: true, shares };
}

export function setShareRole(file, input, role) {
  const r = parseShareRole(role);
  if (!r.ok) return r;
  const p = parseShareTarget(input);
  if (!p.ok) return p;
  const cur = readShares(file);
  if (cur.refused) return { ok: false, why: `${SHARE_FILE_NAME} ${cur.refused} — remove it by hand` };
  const have = cur.shares.find((e) => e.sub === p.sub);
  if (!have) return { ok: false, why: 'not shared with that identity' };
  if (have.role === r.role) return { ok: true, sub: p.sub, role: r.role, from: have.role, changed: false, shares: cur.shares };
  const saved = saveShares(file, cur.shares.map((e) => (e.sub === p.sub ? { ...e, role: r.role } : e)), { expectKey: cur.key });
  if (!saved.shares) return saved;
  const { shares } = saved;
  return { ok: true, sub: p.sub, role: r.role, from: have.role, changed: true, shares };
}

export function setShareCap(file, input, name, on) {
  if (!SHARE_CAPS.includes(name)) return { ok: false, why: 'unknown share capability' };
  if (on !== true && on !== false) return { ok: false, why: 'a capability is on or off' };
  const p = parseShareTarget(input);
  if (!p.ok) return p;
  const cur = readShares(file);
  if (cur.refused) return { ok: false, why: `${SHARE_FILE_NAME} ${cur.refused} — remove it by hand` };
  const have = cur.shares.find((e) => e.sub === p.sub);
  if (!have) return { ok: false, why: 'not shared with that identity' };
  const row = applyPatch(have, { [name]: on });
  const nowOn = !!(row.caps && row.caps[name]);
  if (sameCaps(have.caps, row.caps)) return { ok: true, sub: p.sub, cap: name, on: nowOn, changed: false, shares: cur.shares };
  const saved = saveShares(file, cur.shares.map((e) => (e.sub === p.sub ? row : e)), { expectKey: cur.key });
  if (!saved.shares) return saved;
  const { shares } = saved;
  return { ok: true, sub: p.sub, cap: name, on: nowOn, changed: true, shares };
}

export function removeShare(file, input) {
  const p = parseShareTarget(input);
  if (!p.ok) return p;
  const cur = readShares(file);
  if (cur.refused) return { ok: false, why: `${SHARE_FILE_NAME} ${cur.refused} — remove it by hand` };
  const next = cur.shares.filter((e) => e.sub !== p.sub);
  if (next.length === cur.shares.length) return { ok: true, sub: p.sub, removed: false, shares: cur.shares };
  const saved = saveShares(file, next, { expectKey: cur.key });
  if (!saved.shares) return saved;
  const { shares } = saved;
  return { ok: true, sub: p.sub, removed: true, shares };
}

const setsEqual = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

export function createShareSync({ file, onChange = null, log = console, watchMs = SHARE_WATCH_MS, read = readShares, stat = shareFileKey }) {
  let mtime, subs = new Set(), caps = new Map(), roles = new Map(), grants = '[]', refusedLogged = null, watch = null;
  function load(force = false) {
    const m = stat(file);
    if (!force && m === mtime) return;
    mtime = m;
    const got = m === null ? { shares: [], refused: null } : read(file);
    if (got.refused && got.refused !== refusedLogged) { try { log.error(`[termtether/share] ignoring ${SHARE_FILE_NAME}: it ${got.refused} — no guests are allowed until it is fixed`); } catch { /* empty */ } }
    refusedLogged = got.refused || null;
    const next = new Set();
    const nextCaps = new Map();
    const nextRoles = new Map();
    for (const e of got.shares) {
      next.add(e.sub);
      if (e.caps) nextCaps.set(e.sub, e.caps);
      nextRoles.set(e.sub, storedRole(e));
    }
    const nextGrants = JSON.stringify([...nextRoles.keys()].sort().map((s) => [s, nextRoles.get(s), cleanCaps(nextCaps.get(s))]));
    const setChanged = !setsEqual(next, subs);
    const changed = setChanged || nextGrants !== grants;
    subs = next;
    caps = nextCaps;
    roles = nextRoles;
    grants = nextGrants;
    if (changed) {
      if (setChanged) { try { log.log(`[termtether/share] guest list now ${subs.size} sub(s)`); } catch { /* empty */ } }
      else { try { log.log('[termtether/share] a guest\'s role or capabilities changed'); } catch { /* empty */ } }
      if (onChange) { try { onChange(subs); } catch { /* empty */ } }
    }
  }
  function start() {
    if (watch) return;
    watch = setInterval(() => { try { load(); } catch { /* empty */ } }, watchMs);
    if (watch.unref) watch.unref();
  }
  function stop() { if (watch) clearInterval(watch); watch = null; }
  return {
    subs: () => { load(); return subs; },
    hasCap: (sub, name) => { load(); return SHARE_CAPS.includes(name) && !!(caps.get(foldSubject(sub)) || {})[name]; },
    roleOf: (sub) => { load(); return roles.get(foldSubject(sub)) || null; },
    failed: () => { load(); return refusedLogged != null; },
    reload: () => load(true), start, stop,
  };
}
