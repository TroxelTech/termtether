import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import { writeFileAtomic } from './http-util.mjs';
import { readTrustedFile } from './trusted-file.mjs';
import { OWNER_TAG_RE } from './client-owner.mjs';
import { parseTarget, literalAddr, targetAllowed, LOCAL_HOST } from './fwd-target.mjs';
import { normalizeFp } from './fwd-tls.mjs';
import { parseShares, pruneShares, addShare, findShare, shareView, SHARE_ID_RE, SHARE_TOKEN_TTL_MS, USED_WRITE_MS } from './fwd-shares.mjs';

export const LABEL_RE = /^[a-z2-7]{26}$/;
export const TOKEN_PREFIX = 'ttf1';
export const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_RETIRED_LABELS = 64;
export const MAX_PORTS = 32;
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
    ports.push({ host: t.host, port: t.port, addr: t.addr, scheme, pin, label: e.label, name: validName(e.name) || '', path: validPath(e.path) || '/', created: Number(e.created) || 0, shares: parseShares(e.shares) });
  }
  return { v: 1, key: j.key, ports, retired: parseRetired([...(Array.isArray(j.retired) ? j.retired : []), ...dropped], ports) };
}

export const DENY_TTL_MS = 2000;

export function createFwdStore({ file, deny = [], now = Date.now, random = randomBytes, fs = { readTrustedFile, writeFileAtomic }, log = console, denyTtlMs = DENY_TTL_MS } = {}) {
  let doc = null, broken = false, denyAt = -Infinity;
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
  const save = () => { fs.writeFileAtomic(file, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 }); };
  const pub = (e) => ({ port: e.port, host: e.host, addr: e.addr, scheme: e.scheme || 'http', pin: e.pin || '', target: e.host === LOCAL_HOST ? String(e.port) : `${e.host}:${e.port}`, label: e.label, name: e.name, path: e.path });
  const find = (d, target) => { const t = parseTarget(target); return t ? d.ports.find((x) => sameTarget(x, t)) : undefined; };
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
    list() { const d = loadFresh(); return d ? d.ports.map(pub) : []; },
    byTarget(target) { const d = loadFresh(); const e = d && find(d, target); return e ? pub(e) : null; },
    byLabel(label) { const d = loadFresh(); const e = d && d.ports.find((x) => x.label === label); return e ? pub(e) : null; },
    labelKnown(label) {
      const d = load(); if (!d || !LABEL_RE.test(String(label || ''))) return false;
      return d.ports.some((x) => x.label === label) || (d.retired || []).includes(label);
    },
    add({ port, name, path, addr } = {}) {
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
      if (d.ports.some((x) => sameTarget(x, { host: t.host, port: p }))) return { error: 'already forwarded' };
      if (d.ports.length >= MAX_PORTS) return { error: 'too many HTTP forwards' };
      const e = { host: t.host, port: p, addr: ad, scheme: t.scheme || 'http', pin: '', label: mintLabel(random), name: nm, path: pa, created: now(), shares: [] };
      d.ports.push(e); save();
      return { entry: pub(e) };
    },
    remove(target) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const i = d.ports.indexOf(find(d, target));
      if (i < 0) return { error: 'not forwarded' };
      retire(d, d.ports[i].label);
      d.ports.splice(i, 1); save();
      return { ok: true };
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
    setScheme(target, scheme) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = find(d, target);
      if (!e) return { error: 'not forwarded' };
      if (scheme !== 'http' && scheme !== 'https') return { error: 'bad scheme' };
      e.scheme = scheme; if (scheme === 'http') e.pin = '';
      save();
      return { entry: pub(e) };
    },
    edit(target, { name, path } = {}) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = find(d, target);
      if (!e) return { error: 'not forwarded' };
      const nm = name === undefined ? e.name : validName(name); if (nm == null) return { error: 'bad name' };
      const pa = path === undefined ? e.path : validPath(path); if (pa == null) return { error: 'bad path' };
      e.name = nm; e.path = pa; save();
      return { entry: pub(e) };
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
      retire(d, e.label);
      e.label = mintLabel(random); e.shares = []; save();
      usedAt.clear();
      return { entry: pub(e) };
    },
    mint({ label, owner, fp, ttlMs = TOKEN_TTL_MS, sid }) {
      const d = load(); if (!d) return null;
      const e = d.ports.find((x) => x.label === label);
      if (!e || !OWNER_TAG_RE.test(String(owner || '')) || !PEER_FP_RE.test(String(fp || ''))) return null;
      const share = sid != null ? findShare(e, sid) : null;
      if (sid != null && (!share || share.redeemed)) return null;
      const iat = Math.floor(now() / 1000);
      const life = share ? SHARE_TOKEN_TTL_MS : ttlMs;
      const payload = b64u(JSON.stringify({ l: e.label, p: e.port, o: owner, f: fp, iat, exp: iat + Math.floor(life / 1000), ...(share ? { s: share.id } : {}) }));
      if (share) { share.redeemed = share.used = now(); save(); }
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
      const e = d.ports.find((x) => x.label === c.l);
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
    addShare(label, { live = null } = {}) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = d.ports.find((x) => x.label === label);
      if (!e) return { error: 'not forwarded' };
      const r = addShare(e, now(), random, live);
      save();
      return r;
    },
    shareActive(label, sid, { redeemed = false } = {}) {
      const d = load(); const e = d && d.ports.find((x) => x.label === label);
      const s = findShare(e, sid);
      return !!s && (!redeemed || !!s.redeemed);
    },
    revokeShare(target, sid) {
      const d = load(); if (!d) return { error: 'store unreadable' };
      const e = find(d, target);
      if (!e) return { error: 'not forwarded' };
      if (!SHARE_ID_RE.test(String(sid || '')) || !findShare(e, sid)) return { error: 'no such shared link' };
      e.shares = e.shares.filter((s) => s.id !== sid); usedAt.delete(sid); save();
      return { ok: true, entry: pub(e) };
    },
    touchShare(label, sid) {
      const d = load(); const e = d && d.ports.find((x) => x.label === label);
      const s = findShare(e, sid); if (!s) return;
      const t = now(); s.used = t;
      if (t - (usedAt.get(sid) || 0) >= USED_WRITE_MS) { usedAt.set(sid, t); save(); }
    },
    shares(target, { live = null } = {}) {
      const d = load(); const e = d && find(d, target);
      if (!e) return [];
      pruneShares(e, now(), live);
      return e.shares.map(shareView);
    },
  };
}
