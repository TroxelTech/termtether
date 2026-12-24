
import { evalSub } from './authz.mjs';
import { foldSubject } from './ident-fold.mjs';

export const PUSH_HOSTS = Object.freeze([
  'fcm.googleapis.com',
  '.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
]);
const MAX_ENDPOINT = 2048;
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export function pushHostAllowed(host, hosts = PUSH_HOSTS) {
  const h = String(host || '').toLowerCase();
  return hosts.some((e) => (e.startsWith('.') ? h.endsWith(e) && h.length > e.length : h === e));
}

function b64urlBytes(s) {
  if (typeof s !== 'string' || !s || s.length > 256 || !B64URL.test(s)) return -1;
  return Buffer.from(s.replace(/=+$/, ''), 'base64url').length;
}

export function checkPushSub(raw, { hosts = PUSH_HOSTS } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { why: 'not an object' };
  const { endpoint, keys } = raw;
  if (typeof endpoint !== 'string' || !endpoint) return { why: 'no endpoint' };
  if (endpoint.length > MAX_ENDPOINT) return { why: 'endpoint too long' };
  let u;
  try { u = new URL(endpoint); } catch (e) { return { why: 'endpoint is not a URL' }; }
  if (u.protocol !== 'https:') return { why: `endpoint scheme ${u.protocol.slice(0, 16)} is not https:` };
  if (u.username || u.password) return { why: 'endpoint carries credentials' };
  if (u.port) return { why: 'endpoint names a port' };
  if (!pushHostAllowed(u.hostname, hosts)) {
    return { why: `endpoint host ${u.hostname.slice(0, 80)} is not a known push service`, host: u.hostname };
  }
  if (!keys || typeof keys !== 'object') return { why: 'no keys' };
  if (b64urlBytes(keys.p256dh) !== 65) return { why: 'keys.p256dh is not a 65-byte base64url P-256 key' };
  const authLen = b64urlBytes(keys.auth);
  if (authLen < 16 || authLen > 64) return { why: 'keys.auth is not 16+ bytes of base64url' };
  const sub = { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
  if (Number.isFinite(raw.expirationTime)) sub.expirationTime = raw.expirationTime;
  if (raw.via === 'notify') sub.via = 'notify';
  return { sub };
}

export const pushSubscription = (raw, opts) => checkPushSub(raw, opts).sub || null;

const MAX_WHO = 512;

export function bindPushSub(sub, { who, at } = {}) {
  if (!sub || typeof who !== 'string' || !who || who.length > MAX_WHO || !Number.isFinite(at)) return null;
  return { ...sub, who, at: Math.floor(at) };
}

export const storedPushSubs = (list, opts) =>
  (Array.isArray(list) ? list.map((s) => {
    const sub = pushSubscription(s, opts);
    if (!sub) return null;
    if (typeof s.who === 'string' && s.who && s.who.length <= MAX_WHO) sub.who = s.who;
    if (Number.isFinite(s.at)) sub.at = s.at;
    return sub;
  }).filter(Boolean) : []);

export function pushOwnerOnlyKind(m) {
  if (!m || typeof m !== 'object') return '';
  if (m.ownerOnly === 'pin-alarm' || m.ownerOnly === 'sign-out-all' || m.ownerOnly === 'collab' || m.ownerOnly === 'social') return m.ownerOnly;
  if (m.tag === 'tt-pin-alarm') return 'pin-alarm';
  if (m.tag === 'tt-sign-out-all') return 'sign-out-all';
  return '';
}

export function pushSubVerdict(entry, az, audience) {
  if (!entry || typeof entry.who !== 'string' || !entry.who || !Number.isFinite(entry.at)) return 'prune';
  if (!az) return 'skip';
  const v = evalSub({ ...az, active: true, superseded: false }, entry.who, entry.at);
  let base;
  if (v === 'ok') base = 'send';
  else if (v === 'revoked-before' || v === 'revoked-sub') base = 'prune';
  else base = 'skip';
  if (base !== 'send' || audience == null) return base;
  const who = foldSubject(entry.who);
  if (audience.owners instanceof Set && audience.owners.has(who)) return 'send';
  if (audience.ownerOnly) return 'skip';
  try {
    if (typeof audience.notify === 'function' && audience.notify(who) === true) return 'send';
  } catch { /* empty */ }
  return 'skip';
}

export function selectPushSubs(subs, az, audience) {
  const send = []; const prune = []; let skipped = 0;
  for (const s of Array.isArray(subs) ? subs : []) {
    const v = pushSubVerdict(s, az, audience);
    if (v === 'send') send.push(s); else if (v === 'prune') prune.push(s.endpoint); else skipped++;
  }
  return { send, prune, skipped };
}


export function pushSubOp(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || 'endpoint' in raw) return null;
  for (const op of ['status', 'remove']) {
    const e = raw[op];
    if (typeof e === 'string' && e && e.length <= MAX_ENDPOINT) return { op, endpoint: e };
  }
  return null;
}

const sameWho = (a, b) => typeof a === 'string' && typeof b === 'string' && !!a && foldSubject(a) === foldSubject(b);

export function pushSubLive(subs, endpoint, who, az) {
  return (Array.isArray(subs) ? subs : []).some((s) => s.endpoint === endpoint && sameWho(s.who, who) && pushSubVerdict(s, az) === 'send');
}

export function removePushSub(subs, endpoint, who) {
  const list = Array.isArray(subs) ? subs : [];
  const keep = list.filter((s) => !(s.endpoint === endpoint && sameWho(s.who, who)));
  return { subs: keep, removed: list.length - keep.length };
}

export const prunePushSubs = (subs, az) => (Array.isArray(subs) ? subs : []).filter((s) => pushSubVerdict(s, az) !== 'prune');
