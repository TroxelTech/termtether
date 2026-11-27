import { TOKEN_TTL_MS } from './fwd-store.mjs';

const NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const VALUE_RE = /^[\x20-\x3a\x3c-\x7e]*$/;
const MAX_LINE = 8192;

export function defaultPath(reqPath) {
  const p = String(reqPath || '/').split('?')[0].split('#')[0];
  if (!p.startsWith('/')) return '/';
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

export function pathMatch(reqPath, cookiePath) {
  const p = String(reqPath || '/').split('?')[0].split('#')[0] || '/';
  if (p === cookiePath) return true;
  if (!p.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || p[cookiePath.length] === '/';
}

export function parseSetCookie(line, reqPath, now) {
  if (typeof line !== 'string' || !line || line.length > MAX_LINE) return null;
  const parts = line.split(';');
  const pair = parts.shift();
  const eq = pair.indexOf('=');
  if (eq < 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!NAME_RE.test(name) || !VALUE_RE.test(value)) return null;
  let path = null, secure = false, maxAge = null, expires = null;
  for (const a of parts) {
    const i = a.indexOf('=');
    const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase();
    const v = i < 0 ? '' : a.slice(i + 1).trim();
    if (k === 'path') path = v.startsWith('/') ? v : null;
    else if (k === 'secure') secure = true;
    else if (k === 'max-age') { if (/^-?\d+$/.test(v)) maxAge = Number(v); }
    else if (k === 'expires') { const t = Date.parse(v); if (Number.isFinite(t)) expires = t; }
  }
  let exp = null;
  if (maxAge != null) exp = maxAge <= 0 ? -Infinity : now + maxAge * 1000;
  else if (expires != null) exp = expires;
  if (path && !VALUE_RE.test(path)) path = null;
  return { name, value, path: path || defaultPath(reqPath), secure, expires: exp };
}

function createJar({ now, maxCookies, maxCookieBytes }) {
  const cookies = new Map();
  let seq = 0;
  const live = (c, t) => c.expires == null || c.expires > t;
  const purge = (t) => { for (const [k, c] of cookies) if (!live(c, t)) cookies.delete(k); };
  return {
    store(lines, reqPath = '/') {
      const t = now();
      for (const line of [].concat(lines || [])) {
        const c = parseSetCookie(line, reqPath, t);
        if (!c) continue;
        const k = `${c.name}\n${c.path}`;
        if (!live(c, t)) { cookies.delete(k); continue; }
        if (Buffer.byteLength(c.name) + 1 + Buffer.byteLength(c.value) > maxCookieBytes) continue;
        const old = cookies.get(k);
        if (!old) {
          if (cookies.size >= maxCookies) purge(t);
          if (cookies.size >= maxCookies) continue;
        }
        cookies.set(k, { ...c, seq: old ? old.seq : ++seq });
      }
    },
    header(reqPath = '/', secureOk = false) {
      const t = now();
      purge(t);
      const out = [];
      for (const c of cookies.values()) if ((secureOk || !c.secure) && pathMatch(reqPath, c.path)) out.push(c);
      out.sort((a, b) => (b.path.length - a.path.length) || (a.seq - b.seq));
      return out.map((c) => `${c.name}=${c.value}`).join('; ');
    },
    size: () => { purge(now()); return cookies.size; },
  };
}

export function createFwdJars({ now = Date.now, maxJars = 64, maxCookies = 50, maxCookieBytes = 4096, idleMs = TOKEN_TTL_MS } = {}) {
  const jars = new Map();
  const sweep = (t) => {
    for (const [k, e] of jars) { if (t - e.used > idleMs) jars.delete(k); else break; }
  };
  return {
    jar(key, who) {
      const k = String(key || '');
      if (!k) return null;
      const t = now();
      sweep(t);
      let e = jars.get(k);
      if (e) jars.delete(k);
      else e = { jar: createJar({ now, maxCookies, maxCookieBytes }), owner: '', iat: Infinity };
      if (who && typeof who === 'object') {
        if (!e.owner && typeof who.owner === 'string') e.owner = who.owner;
        const iat = Number(who.iat) || 0;
        if (iat < e.iat) e.iat = iat;
      }
      e.used = t;
      jars.set(k, e);
      while (jars.size > maxJars) jars.delete(jars.keys().next().value);
      return e.jar;
    },
    has: (key) => { sweep(now()); return jars.has(String(key || '')); },
    dropLabel(label) {
      const pre = `${String(label || '')}|`;
      if (pre === '|') return 0;
      let n = 0;
      for (const k of [...jars.keys()]) if (k.startsWith(pre)) { jars.delete(k); n++; }
      return n;
    },
    dropRevoked(denied) {
      let n = 0;
      for (const [k, e] of [...jars]) {
        let gone = true;
        if (e.owner && Number.isFinite(e.iat)) { try { gone = !!denied(e.owner, e.iat); } catch { gone = true; } }
        if (gone) { jars.delete(k); n++; }
      }
      return n;
    },
    size: () => { sweep(now()); return jars.size; },
  };
}

export function revokedJar(az, owner, iat, { tag, evaluate }) {
  if (!az || !owner) return true;
  for (const s of az.subs || []) if (tag(s) === owner) return evaluate(az, s, iat) !== 'ok';
  return true;
}
