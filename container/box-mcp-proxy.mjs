import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TOKEN_FILE } from './box-mcp-path.mjs';
import { createSocketFetch } from './box-mcp-listener.mjs';

const TOKEN_RE = /^[0-9a-f]{64}$/;

export const FALLBACK_ROUTES = Object.freeze([
  ['GET', '/__termtether/windows'],
  ['GET', '/__termtether/panes'],
  ['GET', '/__termtether/capture'],
  ['GET', '/__termtether/notifs'],
  ['GET', '/__termtether/forwards'],
  ['POST', '/__termtether/forwards'],
  ['GET', '/__termtether/snippets'],
  ['POST', '/__termtether/snippets'],
  ['GET', '/__termtether/server-version'],
  ['GET', '/__termtether/status'],
  ['GET', '/__termtether/health'],
  ['POST', '/__termtether/send'],
  ['POST', '/__termtether/push'],
  ['POST', '/__termtether/summary'],
  ['POST', '/__termtether/win', 'new'],
  ['POST', '/__termtether/collab/open'],
  ['POST', '/__termtether/collab/join'],
  ['POST', '/__termtether/collab/send'],
  ['POST', '/__termtether/collab/send-file'],
  ['POST', '/__termtether/collab/read'],
  ['POST', '/__termtether/collab/save-file'],
  ['POST', '/__termtether/collab/channels'],
  ['POST', '/__termtether/collab/close'],
  ['POST', '/__termtether/collab/people'],
  ['POST', '/__termtether/chat-read'],
  ['GET', '/__termtether/share'],
  ['POST', '/__termtether/share'],
  ['POST', '/__termtether/revoke-all'],
  ['POST', '/__termtether/server-update'],
  ['POST', '/__termtether/autoupdate'],
  ['GET', '/__termtether/settings'],
  ['POST', '/__termtether/settings'],
  ['GET', '/__termtether/tmux-options'],
  ['POST', '/__termtether/tmux-options'],
].map(([method, path, op]) => Object.freeze({ method, path, op })));

function allowedBy(routes, method, url) {
  if (typeof method !== 'string' || typeof url !== 'string') return false;
  const path = url.split('?')[0];
  const row = routes.find((r) => r.method === method && r.path === path);
  if (!row) return false;
  if (row.op === undefined) return true;
  let ops;
  try { ops = new URL(url, 'http://x').searchParams.getAll('op'); } catch { return false; }
  return ops.length === 1 && ops[0] === row.op;
}

export function fallbackAllowed(method, url) {
  return allowedBy(FALLBACK_ROUTES, method, url);
}

let routeAllowed = fallbackAllowed;

export async function loadProxyAllowlist(env = process.env) {
  const candidates = [new URL('./mobilebar/mcp-token.mjs', import.meta.url).href];
  if (env.TT_INSTALL_ROOT) {
    candidates.push(pathToFileURL(join(env.TT_INSTALL_ROOT, 'mobilebar', 'mcp-token.mjs')).href);
  }
  for (const href of candidates) {
    try {
      const m = await import(href);
      if (m && typeof m.mcpRouteAllowed === 'function') {
        routeAllowed = m.mcpRouteAllowed;
        return 'module';
      }
    } catch { /* empty */ }
  }
  routeAllowed = fallbackAllowed;
  return 'fallback';
}

export function useAllowlist(fn) { routeAllowed = typeof fn === 'function' ? fn : fallbackAllowed; }

export function readTokenFile(configDir, fs = { readFileSync }) {
  if (!configDir) return '';
  try {
    const t = String(fs.readFileSync(join(configDir, TOKEN_FILE), 'utf8')).trim();
    return TOKEN_RE.test(t) ? t : '';
  } catch { return ''; }
}

export function assertProxyBase(base) {
  let u;
  try { u = new URL(String(base || '')); } catch {
    const err = new Error('proxy base is not a URL');
    err.code = 'proxy-base';
    throw err;
  }
  const host = u.hostname === '[::1]' ? '::1' : u.hostname;
  if (u.protocol !== 'http:' || (host !== '127.0.0.1' && host !== '::1') || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    const err = new Error('proxy base must be http://127.0.0.1:<port> for this product');
    err.code = 'proxy-base';
    throw err;
  }
  if (!u.port || !/^\d+$/.test(u.port) || Number(u.port) < 1 || Number(u.port) > 65535) {
    const err = new Error('proxy base has no port');
    err.code = 'proxy-base';
    throw err;
  }
  const shown = host === '::1' ? '[::1]' : '127.0.0.1';
  return `http://${shown}:${u.port}`;
}

export function createProxyClient({ base, readToken, configDir = '', fetch: doFetch = createSocketFetch({ configDir }) } = {}) {
  const root = assertProxyBase(base);
  if (typeof readToken !== 'function') throw new Error('readToken is required');
  let token = String(readToken() || '');

  async function attempt(method, path, body, tok, opts) {
    const headers = { 'X-termtether-Mcp-Token': tok };
    const init = { method, headers, redirect: 'error' };
    if (opts.signal) init.signal = opts.signal;
    if (typeof opts.raw === 'string') {
      if (opts.raw !== '') {
        headers['content-type'] = 'application/json';
        init.body = opts.raw;
      }
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await doFetch(root + path, init);
    const text = typeof res.text === 'function' ? await res.text() : '';
    let json = null;
    if (text) { try { json = JSON.parse(text); } catch { json = null; } }
    return { status: res.status, text, json, code: json && typeof json === 'object' ? json.code : '' };
  }

  async function call(method, path, body, opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    if (!routeAllowed(method, path)) {
      const err = new Error(`proxy route not allowed: ${method} ${String(path).split('?')[0]}`);
      err.code = 'mcp-route';
      throw err;
    }
    let result = await attempt(method, path, body, token, o);
    if (result.status === 403 && result.code === 'mcp-token') {
      token = String(readToken() || '');
      result = await attempt(method, path, body, token, o);
    }
    return result;
  }

  return { call, base: root };
}
