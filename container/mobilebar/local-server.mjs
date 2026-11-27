import http from 'node:http';
import { createHash } from 'node:crypto';
import { guardRequest, JSON_HEADERS, safeEqual } from './http-util.mjs';
import { LOCAL_HOST, NONCE_RE, SESSION_TTL_MS, checkSession, checkToken, mintSession, newSessionKey, proofFor, readLocalState, readToken, redeemCode, revokeSessions } from './local-mode.mjs';
import { APP_CSP, APP_JS, assembleLocalApp, defaultLocalAssets, publicFields } from './local-page.mjs';

export const LOOPBACK_HOSTS = Object.freeze([LOCAL_HOST, '::1']);
export const TOKEN_HEADER = 'x-tt-local-token';
const MAX_REDEEM_BODY = 256;
export const MAX_OFFER_BODY = 65536;
export const OFFER_PATH = '/__local/rtc/offer';
export const HEADERS_TIMEOUT_MS = 5000;
export const REQUEST_TIMEOUT_MS = 10000;
const CLI_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const cookieNameFor = (port) => `tt_local_${Number(port) || 0}`;
export function sessionCookie(name, id, maxAgeS = Math.floor(SESSION_TTL_MS / 1000)) {
  return `${name}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeS}`;
}
function cookieValue(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
export const EXPIRED_MESSAGE = (cli) => `Session expired or ended — run \`${cli} local open\` (or your shortcut) to start a new one`;

const BASE_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
});

const CSS = 'body{font:16px/1.5 system-ui,sans-serif;margin:3rem auto;max-width:36rem;padding:0 1rem;color:#222;background:#fff}'
  + '@media (prefers-color-scheme:dark){body{color:#ddd;background:#111}}code{font-size:.95em}';
const CSS_HASH = createHash('sha256').update(CSS).digest('base64');
const PAGE_CSP = `default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'sha256-${CSS_HASH}'; `
  + "img-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const ELSEWHERE_CSP = `default-src 'none'; style-src 'sha256-${CSS_HASH}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
function elsewherePage(cliName) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + `<title>TermTether (local)</title><style>${CSS}</style></head><body>`
    + `<h1>TermTether</h1><p>Run <code>${cliName} local open</code> (or your shortcut) to open TermTether on this machine.</p>`
    + '</body></html>';
}

function page(cliName) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + `<title>TermTether (local)</title><style>${CSS}</style></head><body>`
    + '<h1>TermTether</h1>'
    + `<p id="st" data-expired="${EXPIRED_MESSAGE(cliName)}">Connecting to this machine…</p>`
    + '<script src="/__local/boot.js"></script></body></html>';
}

const BOOT_JS = `(() => {
  const st = document.getElementById('st');
  const say = (t) => { st.textContent = t; };
  const m = /^#([0-9a-f]{64})$/.exec(location.hash);
  if (location.hash) history.replaceState(null, '', location.pathname);
  (async () => {
    if (m) await fetch('/__local/redeem', { method: 'POST', body: JSON.stringify({ code: m[1] }), cache: 'no-store' });
    const r = await fetch('/__local/check', { cache: 'no-store' });
    if (r.ok) { if (location.pathname === '/') location.replace('/__local/app'); return; }
    let msg = st.dataset.expired;
    try { msg = (await r.json()).message || msg; } catch (e) {}
    say(msg);
  })().catch(() => say('Could not reach TermTether on this machine.'));
})();
`;

function send(res, status, headers, body) {
  res.writeHead(status, { ...BASE_HEADERS, ...headers });
  res.end(body);
}
const sendJson = (res, status, o) => send(res, status, JSON_HEADERS, JSON.stringify(o));

function hostHeaderCount(req) {
  let n = 0;
  const raw = req.rawHeaders || [];
  for (let i = 0; i < raw.length; i += 2) if (String(raw[i]).toLowerCase() === 'host') n++;
  return n;
}

export function createLocalHandler({ authority, token, redeem, session, offer = null, cookieName = cookieNameFor(0), cliName = 'termtether', log = console.error, assets = null }) {
  if (typeof authority !== 'string' || !authority) throw new Error('local mode: no authority to serve');
  const cli = CLI_RE.test(cliName) ? cliName : 'termtether';
  const html = page(cli);
  const elsewhere = elsewherePage(cli);
  const expired = EXPIRED_MESSAGE(cli);
  let assetsP = null;
  const getAssets = () => {
    if (assets) return Promise.resolve(assets);
    if (!assetsP) assetsP = defaultLocalAssets().catch((e) => { assetsP = null; throw e; });
    return assetsP;
  };
  const failPage = (e) => {
    try { log(`[termtether/local] page FAILED: ${e && e.message}`); } catch { /* empty */ }
  };
  return (req, res) => {
    if (!String(req.url || '').startsWith('/') || hostHeaderCount(req) !== 1) {
      return send(res, 400, { 'content-type': 'text/plain' }, 'bad request');
    }
    if (req.headers.host !== authority) {
      return send(res, 421, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': ELSEWHERE_CSP }, elsewhere);
    }
    const url = new URL(req.url || '/', 'http://local');
    const path = url.pathname;
    const get = req.method === 'GET' || req.method === 'HEAD';
    const only = (want) => { send(res, 405, { allow: want, 'content-type': 'text/plain' }, 'method not allowed'); };

    if (path === '/__local/health') return get ? send(res, 200, { 'content-type': 'text/plain' }, 'ok') : only('GET');
    if (path === '/__local/proof') {
      if (!get) return only('GET');
      const n = url.searchParams.get('n') || '';
      if (!NONCE_RE.test(n)) return send(res, 400, { 'content-type': 'text/plain' }, 'bad nonce');
      const t = token();
      if (!t) return send(res, 503, { 'content-type': 'text/plain' }, 'no token');
      return send(res, 200, { 'content-type': 'text/plain' }, proofFor(t, n));
    }
    if (path === '/') return get ? send(res, 200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP }, html) : only('GET');
    if (path === '/__local/boot.js') return get ? send(res, 200, { 'content-type': 'text/javascript; charset=utf-8' }, BOOT_JS) : only('GET');
    if (path === '/__local/redeem') {
      if (req.method !== 'POST') return only('POST');
      let body = '';
      let over = false;
      req.setEncoding('utf8');
      req.on('data', (c) => { body += c; if (body.length > MAX_REDEEM_BODY) { over = true; req.destroy(); } });
      req.on('error', () => {});
      req.on('end', () => {
        if (over) return;
        let code = '';
        try { code = String(JSON.parse(body).code || ''); } catch { /* empty */ }
        const t = token();
        if (!t || !redeem(code)) return sendJson(res, 403, { ok: false, error: 'expired or used', message: expired });
        return send(res, 200, { ...JSON_HEADERS, 'set-cookie': sessionCookie(cookieName, session.mint(t)) }, JSON.stringify({ ok: true }));
      });
      return;
    }
    const t = token();
    const offeredToken = req.headers[TOKEN_HEADER];
    const offeredSession = cookieValue(req, cookieName);
    const admits = (tok) => checkToken(tok, offeredToken) || !!(tok && session.check(tok, offeredSession));
    if (!admits(t)) {
      if (get && path === '/__local/app') return send(res, 403, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP }, html);
      return sendJson(res, 403, { ok: false, error: 'session', message: expired });
    }
    // SAFETY: A credential admitted when the headers arrived is checked again, against the token as it is now and required to be the same token, before anything it asked for is done; `local rotate` and `local off` end a request that is still in flight.
    const stillAdmitted = () => { let now = null; try { now = token(); } catch { /* empty */ } return !!now && safeEqual(now, t) && admits(now); };
    if (path === '/__local/check') return get ? sendJson(res, 200, { ok: true, mode: 'local' }) : only('GET');
    if (path === '/__local/app') {
      if (!get) return only('GET');
      // SAFETY: The document embeds only the four public JWK fields, and only after the session gate. The private key and the local token are not in it.
      getAssets().then(async (a) => {
        if (res.writableEnded || res.destroyed) return;
        if (!stillAdmitted()) return sendJson(res, 403, { ok: false, error: 'session', message: expired });
        let key = null;
        try {
          const raw = typeof a.publicKey === 'function' ? await a.publicKey() : a.publicKey;
          key = publicFields(raw);
        } catch { key = null; }
        if (res.writableEnded || res.destroyed) return;
        if (!stillAdmitted()) return sendJson(res, 403, { ok: false, error: 'session', message: expired });
        const body = assembleLocalApp({ ttydHtml: a.ttydHtml, inject: a.inject || '', publicKey: key });
        return send(res, 200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': APP_CSP }, body);
      }).catch((e) => { failPage(e); if (!res.writableEnded) send(res, 500, { 'content-type': 'text/plain' }, 'page unavailable'); });
      return;
    }
    if (path === '/__local/app.js') {
      if (!get) return only('GET');
      return send(res, 200, { 'content-type': 'text/javascript; charset=utf-8' }, APP_JS);
    }
    if (path.startsWith('/__termtether/')) {
      if (!get) return only('GET');
      if (path === '/__termtether/sw.js') return sendJson(res, 404, { ok: false, error: 'no such endpoint' });
      getAssets().then((a) => {
        if (res.writableEnded || res.destroyed) return;
        if (!stillAdmitted()) return sendJson(res, 403, { ok: false, error: 'session', message: expired });
        if (path.startsWith('/__termtether/fonts/')) {
          if (typeof a.serveFont === 'function' && a.serveFont(req, res, path)) return;
          return sendJson(res, 404, { ok: false, error: 'no such endpoint' });
        }
        const file = a.files && a.files[path];
        if (!file || file.body == null) return sendJson(res, 404, { ok: false, error: 'no such endpoint' });
        return send(res, 200, { 'content-type': file.type || 'application/octet-stream' }, file.body);
      }).catch((e) => { failPage(e); if (!res.writableEnded) send(res, 500, { 'content-type': 'text/plain' }, 'page unavailable'); });
      return;
    }
    if (path === OFFER_PATH) {
      if (req.method !== 'POST') return only('POST');
      if (typeof offer !== 'function') return sendJson(res, 503, { ok: false, error: 'rtc-off' });
      const chunks = [];
      let size = 0;
      let over = false;
      req.on('data', (c) => {
        if (over) return;
        size += c.length;
        if (size > MAX_OFFER_BODY) { over = true; chunks.length = 0; sendJson(res, 413, { ok: false, error: 'too-large' }); req.resume(); return; }
        chunks.push(c);
      });
      req.on('error', () => {});
      req.on('end', async () => {
        if (over) return;
        let m = null;
        try { m = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* empty */ }
        if (!stillAdmitted()) return sendJson(res, 403, { ok: false, error: 'session', message: expired });
        if (!m || typeof m !== 'object' || typeof m.sdp !== 'string' || !m.sdp) return sendJson(res, 400, { ok: false, error: 'bad-offer' });
        try {
          return sendJson(res, 200, await offer({ sdp: m.sdp, candidates: m.candidates, nonce: m.nonce, admitted: t, valid: stillAdmitted }));
        } catch (e) {
          if (e && Number.isInteger(e.status) && typeof e.code === 'string') return sendJson(res, e.status, { ok: false, error: e.code, ...(e.code === 'session' ? { message: expired } : {}) });
          try { log(`[termtether/local] offer FAILED: ${e && e.message}`); } catch { /* empty */ }
          return sendJson(res, 500, { ok: false, error: 'offer-failed' });
        }
      });
      return;
    }
    return sendJson(res, 404, { ok: false, error: 'no such endpoint' });
  };
}

export function startLocalServer({ host = LOCAL_HOST, port, handler, createServer = http.createServer }) {
  if (!LOOPBACK_HOSTS.includes(host)) return Promise.reject(new Error(`local mode binds loopback only, not ${host}`));
  const server = createServer({ connectionsCheckingInterval: 2000 }, guardRequest(handler));
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(server); });
  });
}

const NO_FAMILY = new Set(['EADDRNOTAVAIL', 'EAFNOSUPPORT']);

export async function startLocalListeners({ port, handler, hosts = LOOPBACK_HOSTS, start = startLocalServer }) {
  const servers = [];
  const closeAll = () => Promise.all(servers.map((s) => new Promise((r) => s.close(() => r()))));
  for (const host of hosts) {
    try {
      servers.push(await start({ host, port, handler }));
    } catch (e) {
      if (host !== LOCAL_HOST && e && NO_FAMILY.has(e.code)) continue;
      await closeAll();
      const where = `${host === '::1' ? '[::1]' : host}:${port}`;
      const err = new Error(`${where}: ${e && (e.code || e.message)}`);
      err.code = e && e.code;
      err.where = where;
      throw err;
    }
  }
  return {
    servers,
    hosts: servers.map((s) => s.address().address),
    address: () => servers[0].address(),
    close: (cb) => { closeAll().then(() => cb && cb()); },
  };
}

export function bindFailureText(code, where, port) {
  if (code === 'EADDRINUSE') return `another process holds ${where}. \`local open\` will refuse to hand out links until it is freed or the port is moved (\`local on --port N\`).`;
  if (code === 'EACCES' || code === 'EPERM') return `this user may not listen on ${where}. Pick a port this user may bind (\`local on --port N\`).`;
  if (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT') return `this machine has no ${where.replace(/:\d+$/, '')} address to listen on. Local mode needs the IPv4 loopback interface.`;
  if (code === 'EMFILE' || code === 'ENFILE') return `the proxy is out of file descriptors and could not open ${where}. Restart it once the limit is raised or the load has passed.`;
  return `could not listen on ${where}${code ? ` (${code})` : ''}. Check that port ${port} is usable on this machine.`;
}

export async function startLocalModeFromConfig({ configDir, cliName, offer = null, log = console.log, start = startLocalServer }) {
  let st;
  try { st = readLocalState(configDir); } catch (e) { log(`[termtether/local] cannot read local mode state: ${e && e.message}`); return null; }
  if (!st.enabled) return null;
  // SAFETY: Every start of the local listener draws a new in-memory session key and deletes the session file before binding, so a cookie minted before this start (including one collected while the port was free during a restart) never verifies again.
  const sessionKey = newSessionKey();
  let cleared = true;
  try { revokeSessions(configDir); } catch { cleared = false; }
  const handler = createLocalHandler({
    authority: `${st.name}:${st.port}`,
    token: () => readToken(configDir),
    redeem: (code) => redeemCode(configDir, code),
    session: { mint: (t) => mintSession(configDir, t, Date.now(), sessionKey), check: (t, id) => checkSession(configDir, t, id, Date.now(), sessionKey) },
    cookieName: cookieNameFor(st.port),
    cliName,
    offer,
    log,
  });
  try {
    const l = await startLocalListeners({ port: st.port, handler, start });
    log(`[termtether/local] local mode on http://${st.name}:${st.port}/ (bound to ${l.hosts.join(' and ')}, this machine only). Browser sessions from before this start are ended; run \`${cliName || 'termtether'} local open\` to start one.`);
    if (!cleared) log('[termtether/local] could not delete the old session file; its entries no longer verify under this start\'s key.');
    return l;
  } catch (e) {
    // SAFETY: A listener that did not bind both loopback addresses revokes every session before it reports, so a cookie the process on that address collects opens nothing, now or after a later successful start.
    let revoked = true;
    try { revokeSessions(configDir); } catch { revoked = false; }
    const where = (e && e.where) || `port ${st.port}`;
    log(`[termtether/local] ERROR: local mode is NOT serving: ${bindFailureText(e && e.code, where, st.port)}`);
    log(revoked
      ? `[termtether/local] every local browser session was ended, because a bookmark opened now reaches whatever answers on that port. Run \`${cliName || 'termtether'} local open\` once local mode is serving again.`
      : `[termtether/local] ERROR: could not end the local browser sessions. Run \`${cliName || 'termtether'} local rotate\` before using local mode again.`);
    return null;
  }
}
