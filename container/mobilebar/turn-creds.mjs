import { tierPolicy } from './tier-policy.mjs';
import { createHash, createHmac } from 'node:crypto';
import { OWNER_TAG_RE } from './client-owner.mjs';

export const TURN_TTL_DEFAULT_SEC = 28800;
export const REUSE_KEEP = 0.75;
export const REUSE_FLOOR_SEC = 600;
export const MAX_SLOTS = 256;
export const MINT_TIMEOUT_MS = 10000;
export const BOX_CALLER = 'box';
export const MAX_LEDGER_CALLERS = 256;
export const MAX_CREDS_PER_CALLER = 16;
export const REVOKE_TIMEOUT_MS = 5000;

export function turnTtlSec(v) {
  const n = Math.floor(Number(v));
  return n > 0 ? Math.min(n, TURN_TTL_DEFAULT_SEC) : TURN_TTL_DEFAULT_SEC;
}

export function reuseWindowMs(ttlSec) {
  const ttl = Number(ttlSec);
  if (!Number.isFinite(ttl) || ttl <= 0) return 0;
  return Math.max(0, ttl - Math.max(ttl * REUSE_KEEP, REUSE_FLOOR_SEC)) * 1000;
}

export function callerKey(owner) {
  if (owner === BOX_CALLER) return BOX_CALLER;
  return (typeof owner === 'string' && OWNER_TAG_RE.test(owner)) ? 'c:' + owner : '';
}

export function turnUserTag(caller) {
  return createHash('sha256').update('termtether/turn-user\0' + caller).digest('hex').slice(0, 16);
}

export function coturnCred({ secret, urls, ttl, caller, now = Date.now() }) {
  if (!secret || !urls) return null;
  const exp = Math.floor(now / 1000) + turnTtlSec(ttl);
  const key = callerKey(caller);
  const username = key ? `${exp}:${turnUserTag(key)}` : String(exp);
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  return { urls: String(urls).split(',').map((s) => s.trim()).filter(Boolean), username, credential };
}

export async function cfRevoke({ kid, tok, username, fetchImpl = (...a) => fetch(...a) }) {
  const r = await fetchImpl(`https://rtc.live.cloudflare.com/v1/turn/keys/${kid}/credentials/${encodeURIComponent(username)}/revoke`, {
    method: 'POST', headers: { authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
  });
  if (r.status === 204 || r.status === 404 || r.ok) return true;
  throw new Error('HTTP ' + r.status);
}

export function createTurnLedger({ now = () => Date.now(), store = null, maxCallers = MAX_LEDGER_CALLERS, maxCreds = MAX_CREDS_PER_CALLER } = {}) {
  const map = new Map();
  try {
    const raw = store && store.load();
    for (const [k, v] of Object.entries((raw && raw.callers) || {})) {
      const recs = (Array.isArray(v && v.recs) ? v.recs : []).filter((r) => r && typeof r.u === 'string' && Number(r.exp) > now())
        .map((r) => ({ u: r.u, exp: Number(r.exp), iat: Number(r.iat) || 0 }));
      if (typeof v.sub === 'string' && v.sub && recs.length) map.set(k, { sub: v.sub, recs });
    }
  } catch { /* empty */ }
  const persist = () => {
    if (!store) return;
    try { store.save({ v: 1, callers: Object.fromEntries(map) }); } catch (e) { console.error('[termtether/rtc] TURN ledger: save failed: ' + e.message); }
  };
  const prune = () => {
    const t = now();
    for (const [k, v] of map) { v.recs = v.recs.filter((r) => r.exp > t); if (!v.recs.length) map.delete(k); }
  };
  return {
    note(key, { sub, username, exp, iat }) {
      if (!key || key === BOX_CALLER || !sub || !username) return [];
      prune();
      let e = map.get(key);
      const evicted = [];
      if (!e) {
        while (map.size >= maxCallers) { const [k0, v0] = map.entries().next().value; map.delete(k0); evicted.push(...v0.recs); }
        e = { sub, recs: [] };
        map.set(key, e);
      }
      e.sub = sub;
      const i = Number(iat) || 0;
      const have = e.recs.find((r) => r.u === username);
      if (have) have.iat = Math.min(have.iat, i);
      else e.recs.push({ u: username, exp, iat: i });
      e.recs.sort((a, b) => a.exp - b.exp);
      if (e.recs.length > maxCreds) evicted.push(...e.recs.splice(0, e.recs.length - maxCreds));
      persist();
      return evicted;
    },
    takeDenied(denied) {
      prune();
      const out = [];
      for (const [k, v] of map) {
        const gone = v.recs.filter((r) => { try { return !!denied(v.sub, r.iat); } catch { return false; } });
        if (!gone.length) continue;
        v.recs = v.recs.filter((r) => !gone.includes(r));
        if (!v.recs.length) map.delete(k);
        for (const r of gone) out.push({ key: k, sub: v.sub, ...r });
      }
      if (out.length) persist();
      return out;
    },
    restore(list) {
      for (const r of list || []) {
        const e = map.get(r.key) || { sub: r.sub, recs: [] };
        if (!e.sub || !(r.exp > now())) continue;
        if (!e.recs.some((x) => x.u === r.u)) e.recs.push({ u: r.u, exp: r.exp, iat: r.iat });
        map.set(r.key, e);
      }
      persist();
    },
    size: () => { prune(); return map.size; },
    snapshot: () => { prune(); return JSON.parse(JSON.stringify(Object.fromEntries(map))); },
  };
}

export function createCfTurn({ base = '', fetchImpl = (...a) => fetch(...a), now = () => Date.now(), maxSlots = MAX_SLOTS, log = (m) => console.error(m), ledger = createTurnLedger({ now }) } = {}) {
  const offline = tierPolicy(base).turn === 'static';
  const slots = new Map();
  let creds = null;

  function record(who, sub, iat, server, exp) {
    if (!who || who === BOX_CALLER || !sub || !server || typeof server.username !== 'string') return;
    const evicted = ledger.note(who, { sub, username: server.username, exp, iat });
    if (evicted.length && creds) {
      Promise.all(evicted.map((r) => cfRevoke({ ...creds, username: r.u, fetchImpl }).catch((e) => log('[termtether/rtc] cloudflare TURN: over-bound revoke failed: ' + e.message)))).catch(() => {});
    }
  }

  async function revokeDenied(denied, { kid, tok } = {}) {
    if (offline) return { revoked: 0, failed: 0 };
    const gone = ledger.takeDenied(denied);
    if (!gone.length) return { revoked: 0, failed: 0 };
    const names = new Set(gone.map((r) => r.u));
    for (const [k, sl] of slots) if (sl.server && names.has(sl.server.username)) slots.delete(k);
    if (!kid || !tok) { ledger.restore(gone); return { revoked: 0, failed: gone.length }; }
    let revoked = 0;
    const failed = [];
    await Promise.all(gone.map(async (r) => {
      try { await cfRevoke({ kid, tok, username: r.u, fetchImpl }); revoked++; } catch (e) { failed.push(r); log('[termtether/rtc] cloudflare TURN: revoke failed: ' + e.message); }
    }));
    if (failed.length) ledger.restore(failed);
    return { revoked, failed: failed.length };
  }

  function makeRoom() {
    if (slots.size < maxSlots) return;
    const t = now();
    for (const [k, s] of slots) if (!s.pending && t >= s.freshUntil) slots.delete(k);
    while (slots.size >= maxSlots) slots.delete(slots.keys().next().value);
  }

  async function mint(kid, tok, ttl) {
    const r = await fetchImpl(`https://rtc.live.cloudflare.com/v1/turn/keys/${kid}/credentials/generate`, {
      method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ ttl }),
      signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
    });
    const d = await r.json();
    const raw = d && d.iceServers;
    if (raw && raw.urls) return raw;
    throw new Error('unexpected response shape (status ' + r.status + ')');
  }

  async function get({ kid, tok, ttl: ttlEnv, caller, sub = '', iat = 0 }) {
    if (offline || !kid || !tok) return null;
    creds = { kid, tok };
    const ttl = turnTtlSec(ttlEnv);
    const who = callerKey(caller);
    const window = reuseWindowMs(ttl);
    if (!who || !window) {
      try {
        const server = await mint(kid, tok, ttl);
        record(who, sub, iat, server, now() + ttl * 1000);
        return { server, stale: false };
      } catch (e) { log('[termtether/rtc] cloudflare TURN mint failed: ' + e.message); return null; }
    }
    const key = `${kid}\n${ttl}\n${who}`;
    let s = slots.get(key);
    if (s && s.server && now() < s.freshUntil) { record(who, sub, iat, s.server, s.exp); return { server: s.server, stale: false }; }
    if (s && s.pending) return s.pending.then((got) => { if (got && got.server) record(who, sub, iat, got.server, (slots.get(key) || {}).exp || now() + ttl * 1000); return got; });
    const prev = s;
    const startedAt = now();
    const pending = mint(kid, tok, ttl).then((server) => {
      if (slots.get(key) === slot) {
        slots.delete(key);
        makeRoom();
        slots.set(key, { server, exp: startedAt + ttl * 1000, freshUntil: startedAt + window });
      }
      record(who, sub, iat, server, startedAt + ttl * 1000);
      return { server, stale: false };
    }, (e) => {
      log('[termtether/rtc] cloudflare TURN mint failed: ' + e.message);
      const live = prev && prev.server && now() < prev.exp;
      if (slots.get(key) === slot) { if (live) slots.set(key, prev); else slots.delete(key); }
      if (live) record(who, sub, iat, prev.server, prev.exp);
      return live ? { server: prev.server, stale: true, staleFor: now() - prev.freshUntil } : null;
    });
    const slot = { ...(prev || {}), pending };
    if (!prev) makeRoom();
    slots.set(key, slot);
    return pending;
  }

  return { get, revokeDenied, size: () => slots.size, ledger };
}
