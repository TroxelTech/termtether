
import { CONFIG_DIR } from './config.mjs';
import { JSON_HEADERS, readJson, sameOrigin } from './http-util.mjs';
import { registerRoutes } from './route-registry.mjs';
import { openSocial } from './social-boot.mjs';
import { RESET_REASON } from './social-client.mjs';
import { socialFailureText } from './social-text.mjs';
import { LOGIN_RE } from './collab-people.mjs';
import { homedir } from 'node:os';

const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;

function send(res, status, body) {
  try {
    res.writeHead(status, { ...JSON_HEADERS });
    res.end(JSON.stringify(body));
  } catch { /* empty */ }
}

function withFailure(result, cli) {
  if (!result || typeof result !== 'object' || result.ok !== false) return result;
  if (typeof result.error === 'string' && /\s/.test(result.error)) return result;
  return { ...result, error: socialFailureText(result, cli) };
}

export async function handleSocial(req, res, ops) {
  const cli = ops && typeof ops.cliName === 'string' ? ops.cliName : 'termtether';
  const fail = (status, result) => send(res, status, withFailure(result, cli));
  if (req && req._ttMcp === true) return send(res, 403, { ok: false, error: 'not available to the box MCP' });
  if (req.method === 'GET') {
    const refresh = /(?:\?|&)refresh=1(?:&|$)/.test(String(req.url || ''));
    try { return send(res, 200, await ops.status({ refresh })); }
    catch { return fail(500, { ok: false, reason: 'social' }); }
  }
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST required' });
  if (!sameOrigin(req)) return send(res, 403, { ok: false, error: 'cross-site blocked' });
  const body = await readJson(req, res);
  if (body === undefined) return;
  if (!body || typeof body !== 'object') return send(res, 400, { ok: false, error: 'json' });
  const op = body.op;
  try {
    if (op === 'enable' || op === 'again') {
      const result = await ops.enable();
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'cancel') return fail(200, await ops.cancel());
    if (op === 'code') {
      if (typeof body.code !== 'string') return fail(400, { ok: false, reason: 'code-format' });
      const result = await ops.confirmCode(body.code);
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'approve') {
      const result = await ops.approve(body.fp);
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'rejoin') {
      const result = await ops.rejoin();
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'deny') {
      const result = await ops.deny(body.fp);
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'remove') {
      const result = await ops.remove(body.fp || body.handle);
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'trust-keep' || op === 'trust-remove') {
      if (typeof body.fp !== 'string' || body.fp === '') return fail(400, { ok: false, reason: 'fp' });
      if (typeof body.githubId !== 'string' || !/^(?:[1-9][0-9]{0,15}|[A-Za-z0-9_-]{43})$/.test(body.githubId)) {
        return fail(400, { ok: false, reason: 'github-id', error: 'That GitHub id is not valid.' });
      }
      const result = op === 'trust-keep'
        ? await ops.keepTrust(body.fp, body.githubId)
        : await ops.removeTrust(body.fp, body.githubId);
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'trust-keep-all' || op === 'trust-remove-all') {
      if (typeof body.fp !== 'string' || !FP_RE.test(body.fp)) return fail(400, { ok: false, reason: 'fp' });
      const result = op === 'trust-keep-all' ? await ops.keepAll(body.fp) : await ops.removeAll(body.fp);
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'fresh') {
      const result = await ops.fresh();
      return fail(result.ok ? 200 : 400, result);
    }
    if (op === 'reset') {
      const why = typeof ops.resetText === 'function' ? ops.resetText() : RESET_REASON;
      return fail(403, { ok: false, reason: 'owner-login', error: why });
    }
    if (op === 'person-lookup') {
      if (typeof body.login !== 'string' || !LOGIN_RE.test(body.login)) return fail(400, { ok: false, reason: 'login' });
      const result = await ops.lookupPerson(body.login);
      return fail(result && result.ok ? 200 : 400, result || { ok: false, reason: 'social' });
    }
    if (op === 'person-trust') {
      if (typeof body.login !== 'string' || !LOGIN_RE.test(body.login)) return fail(400, { ok: false, reason: 'login' });
      if (typeof body.confirm !== 'string' || body.confirm.toLowerCase() !== body.login.toLowerCase()) {
        return fail(400, { ok: false, reason: 'not-confirmed' });
      }
      const result = await ops.trustPerson(body.login, body.confirm);
      return fail(result && result.ok ? 200 : 400, result || { ok: false, reason: 'social' });
    }
    if (op === 'link-make') {
      if (body.kind !== 'code' && body.kind !== 'link') return fail(400, { ok: false, reason: 'link-kind' });
      if (body.name !== undefined && typeof body.name !== 'string') return fail(400, { ok: false, reason: 'link-name' });
      const result = await ops.myLink({ kind: body.kind, ...(body.name !== undefined ? { name: body.name } : {}) });
      return fail(result && result.ok ? 200 : 400, result || { ok: false, reason: 'social' });
    }
    if (op === 'link-peek' || op === 'link-add') {
      if (typeof body.link !== 'string' || body.link.length > 512) return fail(400, { ok: false, reason: 'not-a-link' });
      if (body.chain !== undefined && typeof body.chain !== 'string') return fail(400, { ok: false, reason: 'not-a-link' });
      const result = op === 'link-peek' ? await ops.peekLink(body.link) : await ops.addLink(body.link, body.chain);
      return fail(result && result.ok ? 200 : 400, result || { ok: false, reason: 'social' });
    }
    if (op === 'person-untrust') {
      if (typeof body.person !== 'string' || !body.person) return fail(400, { ok: false, reason: 'login' });
      if (body.confirm !== true) return fail(400, { ok: false, reason: 'not-confirmed' });
      const result = await ops.untrustPerson(body.person);
      return fail(result && result.ok ? 200 : 400, result || { ok: false, reason: 'social' });
    }
    return send(res, 400, { ok: false, error: 'unknown op' });
  } catch {
    return fail(500, { ok: false, reason: 'social' });
  }
}

async function serveSocial(req, res) {
  return handleSocial(req, res, openSocial({
    configDir: CONFIG_DIR,
    home: homedir(),
    env: process.env,
  }));
}

registerRoutes('social-route.mjs', [
  { path: '/__termtether/social', handler: serveSocial, async: true },
]);
