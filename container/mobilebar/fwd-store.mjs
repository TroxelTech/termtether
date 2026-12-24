import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import { writeFileAtomic } from './http-util.mjs';
import { readTrustedFile } from './trusted-file.mjs';
import { OWNER_TAG_RE } from './client-owner.mjs';
import { parseTarget, literalAddr, targetAllowed, LOCAL_HOST } from './fwd-target.mjs';
import { normalizeFp } from './fwd-tls.mjs';
import { parseShares, pruneShares, addShare, findShare, listedShare, setMaker, shareView, SHARE_TOKEN_TTL_MS, USED_WRITE_MS } from './fwd-shares.mjs';

export const LABEL_RE = /^[a-z2-7]{26}$/;
export const TOKEN_PREFIX = 'ttf1';
export const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_RETIRED_LABELS = 64;
export const MAX_PORTS = 32;
export const RULE_KEY_RE = /^r[A-Za-z0-9_-]{43}$/;
export const MAX_NOSYNC = 64;
const VIA_FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;
export function fwdRuleKey(host, port) {
  return 'r' + createHash('sha256').update(`${host}:${port}`).digest('base64url');
}
function parseVia(v) {
  if (!v || typeof v !== 'object' || !VIA_FP_RE.test(String(v.fp || '')) || !Number.isSafeInteger(v.at) || v.at < 0) return null;
  return { fp: v.fp, at: v.at };
}
function parseNosync(list) {
  const out = [];
  for (const k of Array.isArray(list) ? list : []) if (RULE_KEY_RE.test(String(k)) && !out.includes(k)) out.push(k);
  return out.slice(-MAX_NOSYNC);
}
export const PEER_FP_RE = /^sha-256 [0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;
const NAME_RE = /^[\p{L}\p{N} ._()-]{1,40}$/u;

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function mintLabel(random = randomBytes) { return base32(random(16)); }

const b64u = (buf) => Buffer.from(buf).toString('base64url');

export function validPort(p, deny = []) {
  const n = typeof p === 'string' && /^\d{1,5}$/.test(p) ? Number(p) : p;
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  if (typeof deny.has === 'function' ? deny.has(n) : deny.includes(n)) return null;
  return n;
}

export function validPath(p) {
  if (p == null || p === '') return '/';
  const s = String(p);
  if (s.length > 200 || !s.startsWith('/') || s.startsWith('//') || /[\s\\#]/.test(s) || s.startsWith('/__ttfwd/')) return null;
  return s;
}

export function validName(n) {
  if (n == null || n === '') return '';
  const s = String(n).trim();
  return NAME_RE.test(s) ? s : null;
}

const hostOf = (e) => (e && e.host != null ? e.host : LOCAL_HOST);
const sameTarget = (x, t) => x.port === t.port && x.host === t.host;
function storedTarget(e, deny) {
  const host = hostOf(e);
  const t = parseTarget(host === LOCAL_HOST ? String(e.port) : `${host}:${e.port}`);
  if (!t || (t.host !== host && !literalAddr(host))) return null;
  const port = validPort(t.port, deny); if (!port) return null;
  const addr = t.local ? LOCAL_HOST : (literalAddr(t.host) || String(e.addr || ''));
  if (!net.isIP(addr) || !targetAllowed(t.host, addr)) return null;
  return { host: t.host, port, addr };
}

function emptyDoc(random) { return { v: 1, key: b64u(random(32)), ports: [], retired: [] }; }

function warnDenied(log, port) {
  log.warn(`[termtether/fwd] NOT forwarding port ${Number(port)}: this box never forwards it (its own or a sibling product's proxy/ttyd) — remove it from forwards.json`);
}

function resolveDeny(deny) {
  if (typeof deny !== 'function') return deny;
  const d = deny();
  if (Array.isArray(d) || (d && typeof d.has === 'function')) return d;
  return { has: () => true };
}

function parseRetired(list, ports) {
  const out = [];
  for (const l of Array.isArray(list) ? list : []) {
    if (LABEL_RE.test(String(l)) && !out.includes(l) && !ports.some((x) => x.label === l)) out.push(l);
  }
  return out.slice(-MAX_RETIRED_LABELS);
}

function parseDoc(raw, deny = [], log = console) {
  let j; try { j = JSON.parse(raw); } catch { return null; }
  if (!j || j.v !== 1 || typeof j.key !== 'string' || Buffer.from(j.key, 'base64url').length !== 32 || !Array.isArray(j.ports)) return null;
  const ports = [], dropped = [];
  const drop = (e) => { if (e && LABEL_RE.test(String(e.label || ''))) dropped.push(e.label); };
  for (const e of j.ports) {
    if (e && validPort(e.port) && !validPort(e.port, deny)) { warnDenied(log, e.port); drop(e); continue; }
    const t = e && storedTarget(e, deny);
    if (!t || !LABEL_RE.test(String(e.label || '')) || ports.some((x) => sameTarget(x, t) || x.label === e.label)) { drop(e); continue; }
    const scheme = e.scheme === 'https' ? 'https' : 'http';
    const pin = scheme === 'https' ? normalizeFp(e.pin) : '';
    const via = parseVia(e.via);
    ports.push({ host: t.host, port: t.port, addr: t.addr, scheme, pin, label: e.label, name: validName(e.name) || '', path: validPath(e.path) || '/', created: Number(e.created) || 0, shares: parseShares(e.shares), ...(via ? { via } : {}) });
  }
  const nosync = parseNosync(j.nosync);
  return { v: 1, key: j.key, ports, retired: parseRetired([...(Array.isArray(j.retired) ? j.retired : []), ...dropped], ports), ...(nosync.length ? { nosync } : {}) };
}

export const DENY_TTL_MS = 2000;

export function createFwdStore({ file, deny = [], now = Date.now, random = randomBytes, fs = { readTrustedFile, writeFileAtomic }, log = console, denyTtlMs = DENY_TTL_MS, onChange = null } = {}) {
  let doc = null, broken = false, denyAt = -Infinity;
  let hook = typeof onChange === 'function' ? onChange : null;
  const ruleOf = (e) => (e ? { host: e.host, port: e.port, scheme: e.scheme || 'http', name: e.name, path: e.path } : null);
  const isGuest = (actor) => actor !== 'owner' && actor !== 'mcp' && actor !== 'sync';
  const keyOf = (e) => fwdRuleKey(e.host, e.port);
  const inNosync = (d, key) => Array.isArray(d.nosync) && d.nosync.includes(key);
  const markNosync = (d, key) => {
    const list = (d.nosync || []).filter((k) => k !== key);
    list.push(key);
    d.nosync = list.slice(-MAX_NOSYNC);
  };
  const local = (d, actor, key, e) => {
    if (isGuest(actor)) markNosync(d, key);
    else if (e && actor !== 'sync') delete e.via;
  };
  const fire = (op, key, before, after, actor) => {
    if (!hook) return true;
    try { const r = hook({ op, key, before, after, actor: typeof actor === 'string' ? actor : 'guest', nosync: inNosync(doc, key) }); return !(r && r.ok === false); }
    catch (err) { if (typeof log.warn === 'function') log.warn(`[termtether/fwd] sync hook failed: ${(err && err.message) || err}`); return false; }
  };
  const load = () => {
    if (doc || broken) return doc;
    const r = fs.readTrustedFile(file);
    if (r.absent) { doc = emptyDoc(random); return doc; }
    if (r.refused) { broken = true; log.error(`[termtether/fwd] ${file} ${r.refused} — forwarding is OFF until it is fixed (chmod 600, owned by this user) or removed (not trusting its token key, not rewriting it)`); return doc; }
    doc = parseDoc(r.raw || '', resolveDeny(deny), log);
    denyAt = now();
    if (!doc) { broken = true; log.error(`[termtether/fwd] ${file} is unreadable${r.error ? ` (${r.error})` : ''} — forwarding is OFF until it is fixed or removed (not rewriting it: that would rotate every label and token)`); }
    return doc;
  };
  const save = () => {
    const kept = (e) => (e.shares || []).filter((s) => !s.ended);
    const ports = doc.ports.filter((e) => !e.ended), gone = doc.ports.filter((e) => e.ended);
    fs.writeFileAtomic(file, JSON.stringify({ ...doc, ports: ports.map((e) => ({ ...e, shares: kept(e) })) }, null, 2) + '\n', { mode: 0o600 });
    for (const e of doc.ports) for (const s of e.shares || []) if (s.ended || e.ended) usedAt.delete(s.id);
    doc.ports = ports;
    for (const e of ports) e.shares = kept(e);
    for (const e of gone) tell(e);
  };
  const tell = (e) => { if (!e.ended.told) e.ended.told = fire('remove', keyOf(e), ruleOf(e), null, e.ended.actor); };
  const saveEnded = (error) => {
    try { save(); return null; } catch (err) {
      log.error(`[termtether/fwd] could not save ${file}: ${(err && (err.code || err.message)) || err}`);
      return { error, unsaved: true };
    }
  };
  // SAFETY: only these are served, opened, shared or synced.
  const running = (d) => d.ports.filter((x) => !x.ended);
  const pub = (e) => ({ port: e.port, host: e.host, addr: e.addr, scheme: e.scheme || 'http', pin: e.pin || '', target: e.host === LOCAL_HOST ? String(e.port) : `${e.host}:${e.port}`, label: e.label, name: e.name, path: e.path, ...(e.via ? { via: { ...e.via } } : {}), ...(e.ended ? { unsaved: true } : {}) });
  const find = (d, target) => { const t = parseTarget(target); return t ? running(d).find((x) => sameTarget(x, t)) : undefined; };
  const findEnded = (d, target) => { const t = parseTarget(target); return t ? d.ports.find((x) => x.ended && sameTarget(x, t)) : undefined; };
  const retire = (d, label) => {
    d.retired = (d.retired || []).filter((l) => l !== label);
    d.retired.push(label);
    if (d.retired.length > MAX_RETIRED_LABELS) d.retired.splice(0, d.retired.length - MAX_RETIRED_LABELS);
  };
  const dropDenied = (d, denyList) => {
    const kept = [];
    for (const e of d.ports) {
      if (validPort(e.port) && !validPort(e.port, denyList)) {
        warnDenied(log, e.port);
        if (LABEL_RE.test(String(e.label || ''))) retire(d, e.label);
        continue;
      }
      kept.push(e);
    }
    const dropped = kept.length !== d.ports.length;
    d.ports = kept;
    return dropped;
  };
  const loadFresh = () => {
    const d = load();
    if (!d || typeof deny !== 'function' || now() - denyAt < denyTtlMs) return d;
    denyAt = now();
    if (dropDenied(d, resolveDeny(deny))) save();
    return d;
  };
  const usedAt = new Map();
  const mac = (payload) => createHmac('sha256', Buffer.from(load().key, 'base64url')).update(TOKEN_PREFIX + '.' + payload).digest();

  return {
    ok() { return !!load(); },
    list({ stopped = false } = {}) { const d = loadFresh(); return d ? (stopped ? d.ports : running(d)).map(pub) : []; },
    byTarget(target) { const d = loadFresh(); const e = d && find(d, target); return e ? pub(e) : null; },
    byLabel(label) { const d = loadFresh(); const e = d && running(d).find((x) => x.label === label); return e ? pub(e) : null; },
    labelKnown(label) {
      const d = load(); if (!d || !LABEL_RE.test(String(label || ''))) return false;
      return d.ports.some((x) => x.label === label) || (d.retired || []).includes(label);
    },
    add({ port, name, path, addr } = {}, { actor, via } = {}) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const denyNow = resolveDeny(deny);
      denyAt = now();
      if (dropDenied(d, denyNow)) save();
      const t = parseTarget(port); if (!t) return { error: 'not a port this box will forward' };
      const p = validPort(t.port, denyNow); if (!p) return { error: 'not a port this box will forward' };
      const ad = t.local ? LOCAL_HOST : (literalAddr(t.host) || String(addr || ''));
      if (!net.isIP(ad)) return { error: `could not resolve ${t.host}` };
      if (!targetAllowed(t.host, ad)) return { error: 'not a host this box will forward to' };
      const nm = validName(name); if (nm == null) return { error: 'bad name' };
      const pa = validPath(path); if (pa == null) return { error: 'bad path' };
      if (running(d).some((x) => sameTarget(x, { host: t.host, port: p }))) return { error: 'already forwarded' };
      if (running(d).length >= MAX_PORTS) return { error: 'too many HTTP forwards' };
      const e = { host: t.host, port: p, addr: ad, scheme: t.scheme || 'http', pin: '', label: mintLabel(random), name: nm, path: pa, created: now(), shares: [] };
      const v = actor === 'sync' ? parseVia(via) : null;
      if (v) e.via = v;
      const key = keyOf(e);
      if (isGuest(actor)) markNosync(d, key);
      else if (actor !== 'sync' && inNosync(d, key)) d.nosync = d.nosync.filter((k) => k !== key);
      d.ports.push(e); save();
      fire('add', key, null, ruleOf(e), actor);
      return { entry: pub(e) };
    },
    remove(target, { actor } = {}) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = find(d, target) || findEnded(d, target);
      if (!e) return { error: 'not forwarded' };
      for (const x of e.shares || []) x.ended = true;
      retire(d, e.label);
      if (isGuest(actor)) markNosync(d, keyOf(e));
      if (!e.ended) e.ended = { actor, told: false };
      const bad = saveEnded('It is stopped, but this box could not save that, so a restart would bring it back. Try again.');
      if (bad) tell(e);
      return bad || { ok: true };
    },
    move(target, to) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const i = d.ports.indexOf(find(d, target));
      if (i < 0) return { error: 'not forwarded' };
      if (!Number.isInteger(to)) return { error: 'bad position' };
      const j = Math.max(0, Math.min(d.ports.length - 1, to));
      if (j !== i) { d.ports.splice(j, 0, d.ports.splice(i, 1)[0]); save(); }
      return { ok: true };
    },
    setScheme(target, scheme, { actor } = {}) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = find(d, target);
      if (!e) return { error: 'not forwarded' };
      if (scheme !== 'http' && scheme !== 'https') return { error: 'bad scheme' };
      const before = ruleOf(e);
      e.scheme = scheme; if (scheme === 'http') e.pin = '';
      local(d, actor, keyOf(e), e);
      save();
      fire('scheme', keyOf(e), before, ruleOf(e), actor);
      return { entry: pub(e) };
    },
    edit(target, { name, path } = {}, { actor } = {}) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = find(d, target);
      if (!e) return { error: 'not forwarded' };
      const nm = name === undefined ? e.name : validName(name); if (nm == null) return { error: 'bad name' };
      const pa = path === undefined ? e.path : validPath(path); if (pa == null) return { error: 'bad path' };
      const before = ruleOf(e);
      e.name = nm; e.path = pa;
      local(d, actor, keyOf(e), e);
      save();
      fire('edit', keyOf(e), before, ruleOf(e), actor);
      return { entry: pub(e) };
    },
    setOnChange(fn) { hook = typeof fn === 'function' ? fn : null; },
    byKey(key) {
      const d = loadFresh(); if (!d || !RULE_KEY_RE.test(String(key || ''))) return null;
      const e = running(d).find((x) => keyOf(x) === key);
      return e ? pub(e) : null;
    },
    stoppedHere(key) { const d = load(); return !!d && d.ports.some((x) => x.ended && x.ended.actor !== 'sync' && keyOf(x) === key); },
    nosync() { const d = load(); return d ? (d.nosync || []).slice() : null; },
    resync(key) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      if (!RULE_KEY_RE.test(String(key || ''))) return { error: 'bad key' };
      if (!inNosync(d, key)) return { ok: true };
      d.nosync = d.nosync.filter((k) => k !== key);
      if (!d.nosync.length) delete d.nosync;
      const e = running(d).find((x) => keyOf(x) === key);
      save();
      if (e) fire('resync', key, null, ruleOf(e), 'owner');
      return { ok: true, ...(e ? { entry: pub(e) } : {}) };
    },
    keepLocal(key) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      if (!RULE_KEY_RE.test(String(key || ''))) return { error: 'bad key' };
      markNosync(d, key); save();
      return { ok: true };
    },
    pin(target, fp) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = find(d, target);
      if (!e) return { error: 'not forwarded' };
      if (e.scheme !== 'https') return { error: 'only an HTTPS forward has a certificate to trust' };
      const f = fp ? normalizeFp(fp) : '';
      if (fp && !f) return { error: 'bad fingerprint' };
      e.pin = f; save();
      return { entry: pub(e) };
    },
    rotate(target) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = find(d, target);
      if (!e) return { error: 'not forwarded' };
      for (const x of e.shares || []) x.ended = true;
      retire(d, e.label); e.label = mintLabel(random);
      return { ...saveEnded('It has a new origin, but this box could not save that, so a restart would bring back the old one and its shared links. Try again.'), entry: pub(e) };
    },
    mint({ label, owner, fp, ttlMs = TOKEN_TTL_MS, sid }) {
      const d = load(); if (!d) return null;
      const e = running(d).find((x) => x.label === label);
      if (!e || !OWNER_TAG_RE.test(String(owner || '')) || !PEER_FP_RE.test(String(fp || ''))) return null;
      const share = sid != null ? findShare(e, sid) : null;
      if (sid != null && (!share || share.redeemed)) return null;
      const iat = Math.floor(now() / 1000);
      const life = share ? SHARE_TOKEN_TTL_MS : ttlMs;
      const payload = b64u(JSON.stringify({ l: e.label, p: e.port, o: owner, f: fp, iat, exp: iat + Math.floor(life / 1000), ...(share ? { s: share.id } : {}) }));
      if (share) { share.redeemed = share.used = now(); setMaker(share, owner); save(); }
      return `${TOKEN_PREFIX}.${payload}.${b64u(mac(payload))}`;
    },
    verify(token, { fp } = {}) {
      const no = (why = 'token') => ({ ok: false, why });
      const d = load(); if (!d || typeof token !== 'string' || token.length > 1024) return no();
      const parts = token.split('.');
      if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return no();
      let sig; try { sig = Buffer.from(parts[2], 'base64url'); } catch { return no(); }
      const want = mac(parts[1]);
      if (sig.length !== want.length || !timingSafeEqual(sig, want)) return no();
      let c; try { c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return no(); }
      if (!c || !LABEL_RE.test(String(c.l)) || !Number.isInteger(c.exp) || !Number.isInteger(c.iat) || !OWNER_TAG_RE.test(String(c.o || '')) || !PEER_FP_RE.test(String(c.f || ''))) return no();
      const e = running(d).find((x) => x.label === c.l);
      if (!e || e.port !== c.p) return no('gone');
      if (Math.floor(now() / 1000) >= c.exp) return no();
      if (c.f !== fp) return no();
      let sid;
      if (c.s !== undefined) {
        const sh = findShare(e, c.s);
        if (!sh || !sh.redeemed) return no();
        sid = sh.id;
      }
      return { ok: true, label: e.label, port: e.port, host: e.host, addr: e.addr, scheme: e.scheme || 'http', pin: e.pin || '', owner: c.o, iat: c.iat, exp: c.exp, ...(sid ? { sid } : {}) };
    },
    addShare(label, { live = null, by = '' } = {}) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = running(d).find((x) => x.label === label);
      if (!e) return { error: 'not forwarded' };
      const r = addShare(e, now(), random, live, by);
      save();
      return r;
    },
    shareActive(label, sid, { redeemed = false } = {}) {
      const d = load(); const e = d && running(d).find((x) => x.label === label);
      const s = findShare(e, sid);
      return !!s && (!redeemed || !!s.redeemed);
    },
    revokeShare(target, sid) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const all = [find(d, target), findEnded(d, target)].filter(Boolean);
      if (!all.length) return { error: 'not forwarded' };
      const e = all.find((x) => listedShare(x, sid));
      if (!e) return { error: 'no such shared link' };
      listedShare(e, sid).ended = true;
      return saveEnded('Access is stopped, but this box could not save that, so a restart would bring the link back. Try again.') || { ok: true, entry: pub(e) };
    },
    touchShare(label, sid, by = '') {
      const d = load(); const e = d && running(d).find((x) => x.label === label);
      const s = findShare(e, sid); if (!s) return;
      const t = now(); s.used = t;
      if (setMaker(s, by) || t - (usedAt.get(sid) || 0) >= USED_WRITE_MS) { usedAt.set(sid, t); save(); }
    },
    shares(target, { live = null } = {}) {
      const d = load(); const e = d && (find(d, target) || findEnded(d, target));
      if (!e) return [];
      pruneShares(e, now(), live);
      return e.shares.map(shareView);
    },
    sharesBy(by, { live = null } = {}) {
      const d = load(), out = { links: [], unknown: 0 };
      if (!d || !OWNER_TAG_RE.test(String(by || ''))) return out;
      for (const e of d.ports) {
        pruneShares(e, now(), live);
        for (const s of e.shares) {
          if (s.by === by) out.links.push({ id: s.id, port: pub(e).target, name: e.name, ...(s.ended ? { unsaved: true } : {}) });
          else if (!s.by) out.unknown++;
        }
      }
      return out;
    },
  };
}
