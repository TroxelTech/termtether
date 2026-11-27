
import { createHash } from 'node:crypto';
import { canon, BOX_ID_RE, SyncError } from './sync-version.mjs';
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

export function versionAcceptor({ verify = verifySyncRecord } = {}) {
  return (ns, key, v, doc) => {
    if (typeof v.sig !== 'string') return false;
    if (ns === MEMBERS_NS) {
      if (v.by === key) return false;
      if (!v.del) {
        if (publicKeyFingerprint(v.val && v.val.pub) !== key) return false;
        if (liveAuthored(doc, v.by, key) >= MEMBER_WRITES_MAX) return false;
      } else if (!Object.hasOwn(doc.local.verified, key) && tombsAuthored(doc, v.by, key) >= TOMB_WRITES_MAX) {
        return false;
      }
    }
    const m = memberOf(doc, v.by);
    if (m.state !== 'member') return false;
    return verify(m.pub, v.sig, recordText(ns, key, v)) === true;
  };
}

export function memberDecision({ ownGithubId, stateOf }) {
  return ({ githubId, keyFp, live }) => {
    const own = ownGithubId();
    if (!Number.isSafeInteger(own) || own <= 0) return { outcome: 'refused', reason: 'no-own-identity' };
    if (live !== true) return { outcome: 'refused', reason: 'not-live' };
    if (githubId !== own) return { outcome: 'refused', reason: 'other-owner' };
    if (stateOf(keyFp) === 'removed') return { outcome: 'refused', reason: 'removed' };
    return { outcome: 'ok', via: 'same-owner' };
  };
}

export function buildSyncHello(args) {
  return buildHello({ sign: signSyncHello, ...args });
}

export function checkSyncHello(h, ctx, { gist, ownGithubId, stateOf, verify = verifySyncHello }) {
  return checkHello(h, ctx, {
    gist: (a) => gist({ ...a, pinned: null }),
    verify,
    pinnedFor: () => null,
    decide: memberDecision({ ownGithubId, stateOf }),
  });
}

export function tombsOf(store, fp) {
  return memberOf(store.read(), fp).tombs;
}

export function removePeer(store, fp) {
  return store.delete(MEMBERS_NS, fp) !== null;
}

export function selfState(store, fp) {
  const s = memberOf(store.read(), fp).state;
  return s === 'removed' ? 'removed' : 'ok';
}

const capCheck = (doc, self, key) => {
  if (liveAuthored(doc, self, key) >= MEMBER_WRITES_MAX) throw new SyncError('member-cap');
};

export function admitPeer(store, { fp, handle, gist, pub }, { self, now = Date.now, before } = {}) {
  if (publicKeyFingerprint(pub) !== fp) throw new TypeError('sync members: key does not match fingerprint');
  const doc = store.read();
  const cur = memberOf(doc, fp);
  if (cur.state === 'removed') return 'removed';
  const seen = Array.isArray(before) ? cur.tombs.filter((id) => before.includes(id)) : cur.tombs;
  store.setVerified(fp, { pub, handle, gist, at: now(), seen: seen.slice(-32) });
  const st = memberOf(store.read(), fp).state;
  if (st !== 'member') return st === 'removed' ? 'removed' : 'pending';
  const how = cur.state === 'member' ? 'known' : cur.state === 'readd' ? 'readmitted' : 'joined';
  const lives = entryOf(doc, fp).filter((v) => liveOk(fp, v));
  if (!lives.some((v) => v.val.handle === handle && v.val.gist === gist)) {
    const re = [...new Set(lives.flatMap((v) => v.val.re || []))].filter((id) => cur.tombs.includes(id)).slice(0, RE_MAX);
    if (self) capCheck(doc, self, fp);
    store.set(MEMBERS_NS, fp, { handle, gist, pub, ...(re.length ? { re } : {}) });
  }
  return how;
}

export function confirmPeer(store, { fp, handle, gist, pub }, { self } = {}) {
  if (publicKeyFingerprint(pub) !== fp) throw new TypeError('sync members: key does not match fingerprint');
  if (fp === self) throw new SyncError('self');
  if (!memberValueOk({ handle, gist, pub })) throw new SyncError('bad-entry');
  const doc = store.read();
  const cur = memberOf(doc, fp);
  if (cur.state === 'removed' || cur.state === 'readd') return 'removed';
  if (cur.state !== 'unknown') return 'known';
  if (self) capCheck(doc, self, fp);
  store.set(MEMBERS_NS, fp, { handle, gist, pub });
  return 'confirmed';
}

export function readmitPeer(store, { fp, handle, gist, pub }, { self, checked = false, now = Date.now } = {}) {
  if (publicKeyFingerprint(pub) !== fp) throw new TypeError('sync members: key does not match fingerprint');
  if (checked !== true) throw new SyncError('not-verified');
  const doc = store.read();
  const cur = memberOf(doc, fp);
  if (cur.state !== 'removed' && cur.state !== 'readd') return false;
  if (cur.tombs.length > RE_MAX) throw new SyncError('record-too-large');
  if (self) capCheck(doc, self, fp);
  store.set(MEMBERS_NS, fp, { handle, gist, pub, re: cur.tombs });
  store.setVerified(fp, { pub, handle, gist, at: now(), seen: cur.tombs });
  return true;
}

export function createVerifier({ store, gist, ownGithubId, self, now = Date.now, perHour = VERIFY_PER_HOUR }) {
  const failed = new Map();
  const started = [];
  let running = null;
  async function run() {
    const out = [];
    const own = ownGithubId();
    if (!Number.isSafeInteger(own) || own <= 0) return out;
    const doc = store.read();
    const recs = doc.ns && Object.hasOwn(doc.ns, MEMBERS_NS) ? Object.keys(doc.ns[MEMBERS_NS]) : [];
    for (const fp of [...recs.sort().filter((k) => !failed.has(k)), ...recs.filter((k) => failed.has(k))]) {
      if (fp === self) continue;
      const m = memberOf(store.read(), fp);
      if (m.state !== 'hint' && m.state !== 'readd') continue;
      const f = failed.get(fp);
      if (f && f.tombs === m.tombs.join() && now() - f.at < f.wait) continue;
      const t = now();
      while (started.length && started[0] <= t - 3_600_000) started.shift();
      if (started.length >= perHour) break;
      started.push(t);
      let g = null;
      try { g = await gist({ gistId: m.gist, pub: m.pub, handle: m.handle, pinned: null }); } catch { g = null; }
      const ok = !!g && g.ok === true && g.live === true && g.githubId === own && (!g.keyFp || g.keyFp === fp);
      if (!ok) {
        failed.set(fp, { at: now(), wait: Math.min(VERIFY_RETRY_MAX_MS, f ? f.wait * 2 : VERIFY_RETRY_MS), tombs: m.tombs.join() });
        if (failed.size > 512) failed.delete(failed.keys().next().value);
        continue;
      }
      failed.delete(fp);
      const after = memberOf(store.read(), fp);
      if (after.state === 'removed') continue;
      store.setVerified(fp, { pub: m.pub, handle: m.handle, gist: m.gist, at: now(), seen: m.tombs.filter((id) => after.tombs.includes(id)) });
      if (memberOf(store.read(), fp).state === 'member') out.push(fp);
    }
    return out;
  }
  return {
    scan() {
      if (!running) running = run().finally(() => { running = null; });
      return running;
    },
    pending: () => failed.size,
  };
}
