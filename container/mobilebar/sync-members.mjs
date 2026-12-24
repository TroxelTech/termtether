
import { createHash } from 'node:crypto';
import { canon, BOX_ID_RE } from './sync-version.mjs';
import { publicKeyFingerprint, signSyncRecord, verifySyncRecord, signSyncHello, verifySyncHello } from './identity.mjs';
import { buildHello, checkHello } from './collab-hello.mjs';

export const MEMBERS_NS = 'core.members';
export const MEMBER_WRITES_MAX = 32;
export const TOMB_WRITES_MAX = 32;
export const RE_MAX = 16;
export const VERIFY_PER_HOUR = 12;
export const VERIFY_RETRY_MS = 3_600_000;
export const VERIFY_RETRY_MAX_MS = 24 * 3_600_000;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const GIST_RE = /^[0-9a-f]{1,64}$/;
const ID_RE = /^[A-Za-z0-9_-]{43}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function memberValueOk(v) {
  if (!isObj(v)) return false;
  const keys = Object.keys(v);
  if (!['handle', 'gist', 'pub'].every((k) => keys.includes(k))) return false;
  if (keys.some((k) => !['handle', 'gist', 'pub', 're'].includes(k))) return false;
  if (typeof v.handle !== 'string' || !HANDLE_RE.test(v.handle)) return false;
  if (typeof v.gist !== 'string' || !GIST_RE.test(v.gist)) return false;
  if ('re' in v && (!Array.isArray(v.re) || v.re.length < 1 || v.re.length > RE_MAX || !v.re.every((h) => typeof h === 'string' && ID_RE.test(h)))) return false;
  return publicKeyFingerprint(v.pub) !== null;
}

export const membersRules = Object.freeze({
  maxKeys: 256, maxValueBytes: 2048, keepTombstones: true,
  keyOk: (k) => BOX_ID_RE.test(k),
  valueOk: memberValueOk,
});

export function recordText(ns, key, v) {
  const body = { ns, key, vv: v.vv, by: v.by, at: v.at, s: v.s };
  if (v.del) body.del = true; else body.val = v.val;
  return canon(body);
}

export function tombId(key, t) {
  return createHash('sha256').update(recordText(MEMBERS_NS, key, t) + '\n' + String(t.sig || '')).digest('base64url');
}

const entryOf = (doc, fp) => {
  const recs = doc.ns && Object.hasOwn(doc.ns, MEMBERS_NS) ? doc.ns[MEMBERS_NS] : null;
  return recs && Object.hasOwn(recs, fp) ? recs[fp].vs : [];
};
const liveOk = (fp, v) => !v.del && memberValueOk(v.val) && publicKeyFingerprint(v.val.pub) === fp;

export function memberOf(doc, fp) {
  if (typeof fp !== 'string' || !BOX_ID_RE.test(fp)) return { state: 'unknown', tombs: [] };
  const vs = entryOf(doc, fp);
  const tombs = vs.filter((v) => v.del).map((t) => tombId(fp, t)).sort();
  const lives = vs.filter((v) => liveOk(fp, v));
  const hint = lives.length ? [...lives].sort((a, b) => (canon(a) < canon(b) ? 1 : -1))[0].val : null;
  const mine = doc.local && Object.hasOwn(doc.local.verified, fp) ? doc.local.verified[fp] : null;
  const ver = mine && publicKeyFingerprint(mine.pub) === fp ? mine : null;
  const info = ver ? { pub: ver.pub, handle: ver.handle, gist: ver.gist } : hint ? { pub: hint.pub, handle: hint.handle, gist: hint.gist } : {};
  if (tombs.length) {
    const named = new Set(lives.flatMap((v) => v.val.re || []));
    if (!tombs.every((id) => named.has(id))) return { state: 'removed', tombs, ...info };
    if (!ver || !tombs.every((id) => ver.seen.includes(id))) return { state: 'readd', tombs, ...info };
    return { state: 'member', tombs, ...info };
  }
  if (ver) return { state: 'member', tombs, ...info };
  return { state: hint ? 'hint' : 'unknown', tombs, ...info };
}

export function versionSigner({ sign = signSyncRecord } = {}) {
  return (ns, key, v) => {
    const s = sign(recordText(ns, key, v));
    return s && s.fp === v.by && typeof s.sig === 'string' ? s.sig : null;
  };
}

function liveAuthored(doc, by, key) {
  const recs = doc.ns && Object.hasOwn(doc.ns, MEMBERS_NS) ? doc.ns[MEMBERS_NS] : {};
  let n = 0;
  for (const k of Object.keys(recs)) if (k !== key && recs[k].vs.some((w) => !w.del && w.by === by)) n += 1;
  return n;
}

function tombsAuthored(doc, by, key) {
  const recs = doc.ns && Object.hasOwn(doc.ns, MEMBERS_NS) ? doc.ns[MEMBERS_NS] : {};
  let n = 0;
  for (const k of Object.keys(recs)) {
    if (k === key || Object.hasOwn(doc.local.verified, k)) continue;
    if (recs[k].vs.some((w) => w.del && w.by === by)) n += 1;
  }
  return n;
}

export function versionAcceptor({ verify = verifySyncRecord, pubOf } = {}) {
  return (ns, key, v, doc) => {
    if (typeof v.sig !== 'string') return false;
    if (typeof pubOf !== 'function') return false;
    if (ns === MEMBERS_NS) {
      if (v.by === key) return false;
      if (!v.del) {
        if (publicKeyFingerprint(v.val && v.val.pub) !== key) return false;
        if (liveAuthored(doc, v.by, key) >= MEMBER_WRITES_MAX) return false;
      } else if (!Object.hasOwn(doc.local.verified, key) && tombsAuthored(doc, v.by, key) >= TOMB_WRITES_MAX) {
        return false;
      }
    }
    let pub = null;
    try { pub = pubOf(v.by); } catch { pub = null; }
    if (!pub) return false;
    return verify(pub, v.sig, recordText(ns, key, v)) === true;
  };
}

export function memberDecision({ activeOf }) {
  return ({ keyFp }) => {
    let on = false;
    try { on = typeof activeOf === 'function' && activeOf(keyFp) === true; } catch { on = false; }
    if (!on) return { outcome: 'refused', reason: 'not-in-chain' };
    return { outcome: 'ok', via: 'chain' };
  };
}

export function buildSyncHello(args) {
  return buildHello({ sign: signSyncHello, ...args, requireGist: false });
}

export function checkSyncHello(h, ctx, { activeOf, verify = verifySyncHello } = {}) {
  return checkHello(h, ctx, {
    gist: async (a) => ({ ok: true, live: true, githubId: null, gistId: a && a.gistId, keyFp: null }),
    verify,
    pinnedFor: () => null,
    decide: memberDecision({ activeOf }),
    requireGist: false,
  });
}

