
import { envBase, isTestTierBase, TEST_GITHUB } from './test-tier.mjs';

export const GITHUB_WEB = 'https://github.com';
export const GITHUB_API = 'https://api.github.com';
export const GITHUB_GIST_RAW = 'https://gist.githubusercontent.com';

export function githubEndpoints(base) {
  return isTestTierBase(base) ? { ...TEST_GITHUB } : { web: GITHUB_WEB, api: GITHUB_API, raw: GITHUB_GIST_RAW };
}
export const OWNER_CLIENT_ID = 'Ov23li8ZrTodpVoCBnHf';
export const OWNER_SCOPE = 'read:user user:email';

export function scopeCoversEmails(scope) {
  const got = String(scope || '').split(/[,\s]+/).filter(Boolean);
  return got.includes('user:email') || got.includes('user');
}

export function classify(res) {
  if (!res) return { kind: 'transient' };
  const st = res.status;
  if (st === 304) return { kind: 'not-modified' };
  if (st === 401) return { kind: 'unauthorized' };
  const h = (k) => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : null);
  if (st === 429 || (st === 403 && (h('x-ratelimit-remaining') === '0' || h('retry-after') != null))) return { kind: 'rate-limited' };
  if (st >= 500) return { kind: 'transient', status: st };
  if (st >= 200 && st < 300) return { kind: 'ok', status: st, etag: h('etag') || null };
  return { kind: 'error', status: st };
}

function gistFailure(res) {
  if (!res || typeof res.status !== 'number') return { ok: false, reason: 'unreachable' };
  const st = res.status;
  const h = (k) => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : null);
  if (st === 401) return { ok: false, reason: 'unauthorized' };
  if (st === 403 || st === 429) {
    const retry = Number(h('retry-after')) || 0;
    if (retry > 0) return { ok: false, reason: 'secondary-limit', retryAfter: retry };
    if (h('x-ratelimit-remaining') === '0') {
      const reset = Number(h('x-ratelimit-reset')) || 0;
      return { ok: false, reason: 'rate-limited', resetAt: reset, limit: h('x-ratelimit-limit') || '' };
    }
  }
  if (st === 403 || st === 429 || st >= 500) return { ok: false, reason: 'http-' + st };
  if (st >= 200 && st < 300) return null;
  return { ok: false, reason: 'not-found' };
}

const GIST_ID_RE = /^[0-9a-f]{1,64}$/i;
const GIST_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

export function createGhApi({ fetch: f = globalThis.fetch, base = envBase(), web, api, raw, timeoutMs = 10_000 } = {}) {
  const ep = githubEndpoints(base);
  if (web == null) web = ep.web;
  if (api == null) api = ep.api;
  if (raw == null) raw = ep.raw;
  const budgetMs = timeoutMs;
  const signalFor = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
  const signal = () => signalFor(budgetMs);
  async function gistRead(url, headers, ms, read) {
    let res;
    try { res = await f(url, { method: 'GET', headers, redirect: 'error', signal: signalFor(ms) }); }
    catch (e) {
      const name = e && e.name;
      return { ok: false, reason: (name === 'TimeoutError' || name === 'AbortError') ? 'timeout' : 'unreachable' };
    }
    const failed = gistFailure(res);
    if (failed) return failed;
    try { return await read(res); } catch { return { ok: false, reason: 'unreachable' }; }
  }
  async function call(url, init) {
    let res;
    try { res = await f(url, { ...init, redirect: 'error', signal: signal() }); } catch { return { kind: 'transient' }; }
    const c = classify(res);
    if (c.kind !== 'ok') return c;
    try { return { ...c, body: await res.json() }; } catch { return { kind: 'transient', status: res.status }; }
  }
  const form = (o) => new URLSearchParams(o).toString();
  const formInit = (o) => ({ method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: form(o) });
  const apiInit = (token, etag) => ({
    method: 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'termtether-box',
      ...(etag ? { 'if-none-match': etag } : {}),
    },
  });
  return {
    deviceCode: ({ clientId = OWNER_CLIENT_ID, scope = OWNER_SCOPE } = {}) =>
      call(`${web}/login/device/code`, formInit({ client_id: clientId, scope })),
    deviceToken: ({ clientId = OWNER_CLIENT_ID, deviceCode }) =>
      call(`${web}/login/oauth/access_token`, formInit({ client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' })),
    user: (token, etag) => call(`${api}/user`, apiInit(token, etag)),
    emails: (token, etag) => call(`${api}/user/emails?per_page=100`, apiInit(token, etag)),
    userByLogin(login) {
      if (typeof login !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) return Promise.resolve({ kind: 'error', status: 400 });
      return call(`${api}/users/${encodeURIComponent(login)}`, {
        method: 'GET',
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'termtether-box', 'x-github-api-version': '2022-11-28' },
      });
    },
    gist(id, token, { timeoutMs: ms = budgetMs } = {}) {
      const gistId = String(id || '');
      if (!GIST_ID_RE.test(gistId)) return Promise.resolve({ ok: false, reason: 'bad-id' });
      const headers = {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'termtether-box',
      };
      if (typeof token === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(token)) headers.authorization = `Bearer ${token}`;
      return gistRead(`${api}/gists/${encodeURIComponent(gistId)}`, headers, ms, async (res) => (
        { ok: true, via: 'api', body: await res.json() }
      ));
    },
    gistRaw(owner, id, { timeoutMs: ms = budgetMs, suffix = 'data.json' } = {}) {
      const gistId = String(id || '');
      const who = String(owner || '');
      if (!GIST_ID_RE.test(gistId) || !GIST_OWNER_RE.test(who)) return Promise.resolve({ ok: false, reason: 'bad-id' });
      if (suffix !== 'data.json' && suffix !== '') return Promise.resolve({ ok: false, reason: 'bad-id' });
      const tail = suffix ? `raw/${suffix}` : 'raw/';
      const url = `${raw}/${encodeURIComponent(who)}/${encodeURIComponent(gistId)}/${tail}`;
      return gistRead(url, { accept: 'application/json, text/plain, */*', 'user-agent': 'termtether-box' }, ms, async (res) => (
        { ok: true, via: 'raw', text: await res.text() }
      ));
    },
    gistGet: (token, id) => call(`${api}/gists/${encodeURIComponent(id)}`, token ? apiInit(token) : {
      method: 'GET',
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'termtether-box', 'x-github-api-version': '2022-11-28' },
    }),
    gistCreate: (token, body) => call(`${api}/gists`, gistWriteInit(token, 'POST', body)),
    gistUpdate: (token, id, body) => call(`${api}/gists/${encodeURIComponent(id)}`, gistWriteInit(token, 'PATCH', body)),
    async gistDelete(token, id) {
      const gistId = String(id || '');
      if (!GIST_ID_RE.test(gistId)) return { kind: 'error', status: 400 };
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(token)) return { kind: 'unauthorized' };
      let res;
      try {
        res = await f(`${api}/gists/${encodeURIComponent(gistId)}`, {
          method: 'DELETE',
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${token}`,
            'x-github-api-version': '2022-11-28',
            'user-agent': 'termtether-box',
          },
          redirect: 'error',
          signal: signal(),
        });
      } catch { return { kind: 'transient' }; }
      if (res.status === 204 || (res.status >= 200 && res.status < 300)) return { kind: 'ok', status: res.status };
      return classify(res);
    },
  };
}

function gistWriteInit(token, method, body) {
  return {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'termtether-box',
    },
    body: JSON.stringify(body),
  };
}
