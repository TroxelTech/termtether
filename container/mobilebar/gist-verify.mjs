import { homedir } from 'node:os';
import { join } from 'node:path';
import { createGhApi } from './gh-api.mjs';
import { publicKeyFingerprint } from './identity.mjs';
import { ownerFile, readOwnerRecord } from './gh-owner-store.mjs';

export const GIST_MEMO_TTL_MS = 60 * 60 * 1000;
export const GIST_STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const GIST_STALE_GRACE_MS = 24 * 60 * 60 * 1000;
export const GIST_CLOCK_SKEW_MS = 5 * 60 * 1000;
const OVERALL_MS = 12_000;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GIST_ID_RE = /^[0-9a-f]{1,64}$/i;

const memo = new Map();

export function clearGistMemo(handle) {
  if (handle == null) memo.clear();
  else memo.delete(handle);
}

function gistSoftFail(why) {
  const w = String(why || '');
  return w === 'rate-limited' || w === 'secondary-limit' || w === 'timeout' || w === 'unreachable' || /^http-5\d\d$/.test(w);
}

function keyIdOf(pub) {
  return JSON.stringify({ kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y });
}

function canonicalGistId(id) {
  const s = String(id || '');
  return GIST_ID_RE.test(s) ? s.toLowerCase() : '';
}

function remembered(pinned) {
  if (!pinned || typeof pinned !== 'object') return null;
  const id = pinned.githubId;
  const login = pinned.login;
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  if (typeof login !== 'string' || !LOGIN_RE.test(login)) return null;
  if (typeof pinned.keyFp !== 'string' || !pinned.keyFp) return null;
  const stampOf = (v) => (v == null ? null : (typeof v === 'number' && Number.isFinite(v) ? v : undefined));
  const liveAt = stampOf(pinned.liveAt);
  const graceAt = stampOf(pinned.graceAt);
  if (liveAt === undefined || graceAt === undefined) return null;
  return { id, login, keyFp: pinned.keyFp, liveAt, graceAt };
}

function staleWindow(pin, at) {
  const fresh = (t, maxMs) => { const age = at - t; return age >= -GIST_CLOCK_SKEW_MS && age < maxMs; };
  if (pin.liveAt !== null) return fresh(pin.liveAt, GIST_STALE_MAX_MS) ? { ok: true } : { ok: false, why: 'stale-expired' };
  if (pin.graceAt === null) return { ok: true, graceStart: true };
  return fresh(pin.graceAt, GIST_STALE_GRACE_MS) ? { ok: true } : { ok: false, why: 'stale-grace-over' };
}

function readMemo(handle, keyId, gistId, pinned, now) {
  if (!handle || !pinned) return null;
  const entry = memo.get(handle);
  if (!entry || entry.keyId !== keyId || entry.gistId !== gistId) return null;
  if (!entry.owner || typeof entry.at !== 'number') return null;
  if (entry.at > now || now - entry.at > GIST_MEMO_TTL_MS) return null;
  if (entry.owner.id !== pinned.id) return null;
  return entry;
}

function writeMemo(handle, keyId, gistId, owner, now) {
  if (!handle || !keyId || !gistId || !owner) return;
  memo.set(handle, { keyId, gistId, owner: { id: owner.id, login: owner.login }, at: now });
}

function publishedKey(text, pub, keyFp) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return 'bad-body'; }
  if (!parsed || typeof parsed !== 'object') return 'bad-body';
  const fp = publicKeyFingerprint(parsed.k);
  if (!fp || fp !== keyFp) return 'key';
  if (parsed.k.x !== pub.x || parsed.k.y !== pub.y || parsed.k.kty !== pub.kty || parsed.k.crv !== pub.crv) return 'key';
  if (parsed.fp != null && parsed.fp !== '' && parsed.fp !== keyFp) return 'fp';
  return null;
}

function ownerFromApi(body) {
  const owner = body && body.owner;
  if (!owner || typeof owner !== 'object') return null;
  if (!Number.isSafeInteger(owner.id) || owner.id <= 0) return null;
  if (typeof owner.login !== 'string' || !LOGIN_RE.test(owner.login)) return null;
  return { id: owner.id, login: owner.login };
}

function fail(reason, why) {
  return { ok: false, live: false, reason, why: why || reason };
}

function okResult(via, owner, gistId, keyFp, why, extra = null) {
  return {
    ok: true,
    live: via === 'live',
    via,
    githubId: owner.id,
    githubLogin: owner.login,
    gistId,
    keyFp,
    ...(why ? { why } : {}),
    ...(extra || {}),
  };
}

function ownerToken(file, read) {
  try {
    const rec = read(file);
    if (rec && typeof rec.token === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(rec.token)) return rec.token;
  } catch { /* empty */ }
  return '';
}

function defaultOwnerPath() {
  const dir = process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');
  return ownerFile(dir);
}

function fromApiBody(body, pub, keyFp) {
  const file = body && body.files && body.files['data.json'];
  if (!file || file.truncated === true || typeof file.content !== 'string') return fail('identity-mismatch', 'no-file');
  const why = publishedKey(file.content, pub, keyFp);
  if (why) return fail('identity-mismatch', why);
  const owner = ownerFromApi(body);
  if (!owner) return fail('identity-mismatch', 'owner-id');
  return { owner };
}

function matchAny(body, pubs) {
  const file = body && body.files && body.files['data.json'];
  if (!file || file.truncated === true || typeof file.content !== 'string') return fail('identity-mismatch', 'no-file');
  const owner = ownerFromApi(body);
  if (!owner) return fail('identity-mismatch', 'owner-id');
  for (const one of pubs) {
    const fp = publicKeyFingerprint(one);
    if (!fp || !one) continue;
    if (!publishedKey(file.content, one, fp)) return { owner, keyFp: fp, pub: one };
  }
  return fail('identity-mismatch', 'key');
}

export async function verifyGist({
  gistId: rawId,
  pub,
  pubs = null,
  handle = '',
  pinned = null,
  token,
  base,
  api = createGhApi({ base }),
  ownerPath = defaultOwnerPath(),
  readOwner = readOwnerRecord,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const gistId = canonicalGistId(rawId);
  const many = Array.isArray(pubs) && pubs.length > 0;
  const one = many ? pubs[0] : pub;
  const keyFp = publicKeyFingerprint(one);
  if (!gistId || !keyFp || !one) return fail('malformed', !keyFp ? 'pub' : 'gist-id');
  const clock = () => {
    const t = typeof now === 'function' ? now() : now;
    return typeof t === 'number' && Number.isFinite(t) ? t : Date.now();
  };
  const at = clock();
  const keyId = keyIdOf(one);
  const pin = remembered(pinned);
  const pinOk = !!(pin && pin.keyFp === keyFp);
  const handleOk = typeof handle === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(handle);

  if (!many && pinOk && handleOk) {
    const hit = readMemo(handle, keyId, gistId, pin, at);
    if (hit) return okResult('memo', hit.owner, gistId, keyFp, 'cached');
  }

  const bearer = token === undefined
    ? ownerToken(ownerPath, readOwner)
    : (typeof token === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(token) ? token : '');

  const deadline = at + OVERALL_MS;
  const remain = () => Math.max(0, deadline - clock());
  const once = async (ms, auth) => {
    const slice = Math.min(ms, remain());
    if (slice <= 0) return { ok: false, reason: 'timeout' };
    try {
      let got = await api.gist(gistId, auth, { timeoutMs: slice });
      if (!got || got.ok || got.reason !== 'unauthorized' || !auth) return got || { ok: false, reason: 'unreachable' };
      const left = Math.min(ms, remain());
      if (left <= 0) return got;
      return await api.gist(gistId, '', { timeoutMs: left }) || { ok: false, reason: 'unreachable' };
    } catch {
      return { ok: false, reason: 'unreachable' };
    }
  };

  let got = await once(10_000, bearer);
  if (!got.ok && gistSoftFail(got.reason) && remain() >= 200) {
    await sleep(Math.min(400, remain()));
    if (remain() >= 200) got = await once(5_000, bearer);
  }

  if (got.ok && got.via === 'api') {
    if (many) {
      const matched = matchAny(got.body, pubs);
      if (matched.reason) {
        if (handleOk) memo.delete(handle);
        return matched;
      }
      if (handleOk) writeMemo(handle, keyIdOf(matched.pub), gistId, matched.owner, clock());
      return okResult('live', matched.owner, gistId, matched.keyFp);
    }
    const parsed = fromApiBody(got.body, pub, keyFp);
    if (parsed.reason) {
      if (handleOk) memo.delete(handle);
      return parsed;
    }
    if (handleOk) writeMemo(handle, keyId, gistId, parsed.owner, clock());
    return okResult('live', parsed.owner, gistId, keyFp);
  }

  if (!got.ok && gistSoftFail(got.reason) && pinOk && remain() >= 200) {
    const rawWhy = await rawConfirms(api, pin.login, gistId, pub, keyFp, remain);
    if (rawWhy === 'key' || rawWhy === 'fp' || rawWhy === 'bad-body') {
      if (handleOk) memo.delete(handle);
      return fail('identity-mismatch', rawWhy);
    }
  }

  if (!got.ok && gistSoftFail(got.reason) && pinOk && handleOk) {
    const w = staleWindow(pin, clock());
    if (!w.ok) return fail('github-unreachable', w.why);
    return okResult('stale', pin, gistId, keyFp, 'stale:' + (got.reason || 'unreachable'), w.graceStart ? { graceStart: true } : null);
  }
  if (!got.ok && gistSoftFail(got.reason)) return fail('github-unreachable', got.reason || 'unreachable');
  if (handleOk) memo.delete(handle);
  return fail('identity-mismatch', (got && got.reason) || 'not-found');
}

async function rawConfirms(api, login, gistId, pub, keyFp, remain) {
  if (!LOGIN_RE.test(login)) return '';
  for (const suffix of ['data.json', '']) {
    const slice = Math.min(5_000, remain());
    if (slice <= 0) return '';
    const raw = await api.gistRaw(login, gistId, { timeoutMs: slice, suffix });
    if (!raw.ok) {
      if (raw.reason === 'not-found') continue;
      if (raw.reason === 'unreachable' || raw.reason === 'timeout') continue;
      return '';
    }
    return publishedKey(raw.text, pub, keyFp) || 'match';
  }
  return '';
}
