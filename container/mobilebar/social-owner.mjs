
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GITHUB_API, githubEndpoints } from './gh-api.mjs';
import { ownerFile, readOwnerRecord } from './gh-owner-store.mjs';
import { envBase } from './tier-policy.mjs';

export const GITHUB_WAIT = 'Can\'t reach GitHub to confirm this identity is yours';
export const NOT_YOURS = 'This identity isn\'t verified as yours';
export const NO_LIVE_GIST = 'This identity isn\'t verified as yours. Verify one of your existing boxes with GitHub (`termtether verify on`, or Settings: Verify this box with GitHub).';
export const OWNER_NOTICES = new Set([GITHUB_WAIT, NOT_YOURS, NO_LIVE_GIST]);

const GIST_ID_RE = /^[0-9a-f]{1,64}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{1,255}$/;
const PAGES = 2;

export function eldestGithubId(lines) {
  if (!Array.isArray(lines) || !lines.length) return null;
  try {
    const id = JSON.parse(lines[0]).p.body.github_id;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export function activePubs(lines, active) {
  const want = new Set(Array.isArray(active) ? active : []);
  const pubs = new Map();
  for (const line of lines || []) {
    let parsed;
    try { parsed = JSON.parse(line); }
    catch { continue; }
    const body = parsed && parsed.p && parsed.p.body;
    const type = parsed && parsed.p && parsed.p.type;
    if (!body || typeof body !== 'object') continue;
    if (body.key && typeof body.key.fp === 'string' && body.key.pub) pubs.set(body.key.fp, body.key.pub);
    if (type === 'box.revoke' && typeof body.fp === 'string') pubs.delete(body.fp);
  }
  const out = [];
  for (const fp of want) {
    if (pubs.has(fp)) out.push({ fp, pub: pubs.get(fp) });
  }
  return out;
}

function fail(reason, error) {
  const wait = reason === 'github-wait';
  return {
    ok: false,
    reason: wait ? 'github-wait' : 'not-yours',
    error: error || (wait ? GITHUB_WAIT : NOT_YOURS),
  };
}

function rowsOf(listed) {
  const ids = listed && listed.ids;
  if (!Array.isArray(ids)) return null;
  const rows = [];
  for (const row of ids) {
    if (typeof row === 'string') rows.push({ id: row, ownerId: null });
    else if (row && typeof row.id === 'string') {
      rows.push({ id: row.id, ownerId: Number.isSafeInteger(row.ownerId) ? row.ownerId : null });
    }
  }
  return rows;
}

function defaultOwnerPath() {
  const dir = process.env.TT_CONFIG_DIR || join(homedir(), '.config', 'termtether');
  return ownerFile(dir);
}

function bearerOf(token, ownerPath, readOwner) {
  if (token !== undefined) return typeof token === 'string' && TOKEN_RE.test(token) ? token : '';
  try {
    const rec = (readOwner || readOwnerRecord)(ownerPath || defaultOwnerPath());
    if (rec && typeof rec.token === 'string' && TOKEN_RE.test(rec.token)) return rec.token;
  } catch { /* empty */ }
  return '';
}

export async function confirmOwnerChain({
  lines, result, githubId, listGists, verifyGist,
} = {}) {
  if (!Number.isSafeInteger(githubId) || githubId <= 0) return fail('not-yours');
  if (eldestGithubId(lines) !== githubId) return fail('not-yours');
  const keys = activePubs(lines, result && result.active);
  if (!keys.length) return fail('not-yours');
  if (typeof listGists !== 'function' || typeof verifyGist !== 'function') return fail('github-wait');
  let listed;
  try { listed = await listGists(githubId); }
  catch { return fail('github-wait'); }
  if (!listed || listed.ok !== true) return fail('github-wait');
  const rows = rowsOf(listed);
  if (!rows) return fail('github-wait');
  const pubs = keys.map((key) => key.pub);
  let unreachable = false;
  for (const row of rows) {
    if (!GIST_ID_RE.test(row.id)) continue;
    if (row.ownerId != null && row.ownerId !== githubId) continue;
    let got;
    try { got = await verifyGist({ gistId: row.id, pubs }); }
    catch { unreachable = true; continue; }
    const sameKey = !!(got && keys.some((key) => got.keyFp === key.fp));
    if (got && got.ok === true && got.live === true && got.githubId === githubId && sameKey) {
      return { ok: true };
    }
    if (got && got.reason === 'github-unreachable') unreachable = true;
  }
  if (unreachable) return fail('github-wait');
  return fail('not-yours', NO_LIVE_GIST);
}

export async function listOwnerGists(githubId, {
  fetch: f = globalThis.fetch,
  base = envBase(),
  api = githubEndpoints(base).api || GITHUB_API,
  token,
  ownerPath,
  readOwner,
} = {}) {
  if (!Number.isSafeInteger(githubId) || githubId <= 0) return { ok: false, reason: 'login' };
  const bearer = bearerOf(token, ownerPath, readOwner);
  const ids = [];
  for (let page = 1; page <= PAGES; page++) {
    const url = `${api}/user/${githubId}/gists?per_page=100&page=${page}`;
    const got = await gistPage(f, url, bearer);
    if (got.unreachable) return { ok: false, reason: 'unreachable' };
    if (got.empty) break;
    if (!Array.isArray(got.body)) return { ok: false, reason: 'unreachable' };
    for (const g of got.body) {
      if (!g || g.public === false) continue;
      const id = String(g.id || '');
      if (!GIST_ID_RE.test(id) || !g.files || !g.files['data.json']) continue;
      const ownerId = g.owner && Number.isSafeInteger(g.owner.id) ? g.owner.id : null;
      ids.push({ id, ownerId });
    }
    if (got.body.length < 100) break;
  }
  return { ok: true, ids };
}

async function gistPage(f, url, bearer) {
  const once = async (auth) => {
    const headers = {
      accept: 'application/vnd.github+json',
      'user-agent': 'termtether-box',
      'x-github-api-version': '2022-11-28',
    };
    if (auth) headers.authorization = `Bearer ${auth}`;
    try {
      return await f(url, { method: 'GET', redirect: 'error', headers });
    } catch {
      return null;
    }
  };
  let res = await once(bearer);
  if (!res) return { unreachable: true };
  if (res.status === 401 && bearer) {
    res = await once('');
    if (!res) return { unreachable: true };
  }
  if (res.status === 404) return { empty: true, body: [] };
  if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) return { unreachable: true };
  if (res.status < 200 || res.status >= 300) return { unreachable: true };
  try {
    return { body: await res.json() };
  } catch {
    return { unreachable: true };
  }
}
