import * as nodeFs from 'node:fs';
import { maskIdentityLinks } from './identity-link-mask.mjs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { safeEqual } from './http-util.mjs';
import { isOwnerOnly } from './route-policy.mjs';

export const MCP_TOKEN_HEADER = 'x-termtether-mcp-token';
export const MCP_TOKEN_FILE = 'box-mcp.token';
const TOKEN_RE = /^[0-9a-f]{64}$/;

export function loadMcpToken(configDir, { fs = nodeFs, random = () => randomBytes(32).toString('hex'), log = () => {} } = {}) {
  if (!configDir) return '';
  const file = join(configDir, MCP_TOKEN_FILE);
  if (!fs.existsSync(file)) {
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, random() + '\n', { mode: 0o600, flag: 'wx' });
      try { fs.linkSync(tmp, file); } catch (e) { if (!e || e.code !== 'EEXIST') throw e; }
    } catch (e) { log('could not create ' + file + ': ' + (e && e.message)); } finally { try { fs.unlinkSync(tmp); } catch { /* empty */ } }
  }
  try {
    fs.chmodSync(file, 0o600);
    const t = String(fs.readFileSync(file, 'utf8')).trim();
    if (TOKEN_RE.test(t)) return t;
    log(file + ' is not a box MCP token; the MCP class is off until it is replaced');
  } catch (e) { log('could not read ' + file + ': ' + (e && e.message)); }
  return '';
}

export function mcpTokenOffered(headers) {
  return !!headers && headers[MCP_TOKEN_HEADER] !== undefined;
}

const MCP_ROUTES = Object.freeze([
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

export function mcpRoutes() { return MCP_ROUTES.map((r) => ({ ...r })); }

const OWNER_ONLY_EXCEPTIONS = Object.freeze([
  'POST /__termtether/chat-read',
  'GET /__termtether/notifs',
  'POST /__termtether/summary',
  'GET /__termtether/status',
  'GET /__termtether/share',
  'POST /__termtether/share',
  'POST /__termtether/revoke-all',
  'POST /__termtether/server-update',
  'POST /__termtether/autoupdate',
  'GET /__termtether/settings',
  'POST /__termtether/settings',
  'GET /__termtether/tmux-options',
  'POST /__termtether/tmux-options',
]);

export function mcpOwnerOnlyExceptions() { return [...OWNER_ONLY_EXCEPTIONS]; }

export const MCP_SHARE_UI_ONLY_MSG = 'Adding a share recipient is a UI-only action; the box MCP may only remove one.';

export const MCP_FWD_OPS = Object.freeze(['add', 'edit', 'remove']);
export const MCP_SNIPPET_OPS = Object.freeze(['add', 'edit', 'del']);
export const MCP_OP_MSG = 'not allowed for the box MCP token';

export function mcpBodyOpAllowed(path, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  if (path === '/__termtether/forwards') {
    if (!MCP_FWD_OPS.includes(body.op)) return false;
    return Number.isInteger(body.port) && body.port >= 1 && body.port <= 65535;
  }
  if (path === '/__termtether/snippets') {
    if (!MCP_SNIPPET_OPS.includes(body.op)) return false;
    if (body.op === 'add') return true;
    return Number.isInteger(body.i) && typeof body.expect === 'string';
  }
  return false;
}

export function mcpRouteAllowed(method, url) {
  if (typeof method !== 'string' || typeof url !== 'string') return false;
  const path = url.split('?')[0];
  const row = MCP_ROUTES.find((r) => r.method === method && r.path === path);
  if (!row) return false;
  if (row.op === undefined) return true;
  let ops;
  try { ops = new URL(url, 'http://x').searchParams.getAll('op'); } catch { return false; }
  return ops.length === 1 && ops[0] === row.op;
}

export function mcpOwnerOnlyAllowed(method, path) {
  if (!isOwnerOnly(path)) return true;
  return OWNER_ONLY_EXCEPTIONS.includes(`${method} ${path}`);
}

export const MCP_TOKEN_BODY = JSON.stringify({ ok: false, code: 'mcp-token', error: 'bad box MCP token' });
export const MCP_ROUTE_BODY = JSON.stringify({ ok: false, code: 'mcp-route', error: 'not allowed for the box MCP token' });

export function mcpRefusal(req, token) {
  if (!token || !safeEqual(String(req.headers[MCP_TOKEN_HEADER] || ''), token)) return MCP_TOKEN_BODY;
  if (!mcpRouteAllowed(req.method, req.url)) return MCP_ROUTE_BODY;
  return '';
}

export function isMcpRequest(req) { return !!req && req._ttMcp === true; }

export const MCP_PUSH_TEXT_MAX = 200;
const WIN_RE = /^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/;
const AGENT_RE = /^[a-z][a-z0-9-]{0,23}$/;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f]+/g;

export function mcpPushTitle(agent, win) {
  if (agent && win) return `Agent: ${agent} in ${win}`;
  if (win) return `Agent in ${win}`;
  return 'Agent on this box';
}

export function mcpPushMessage(m, handle) {
  m = (m && typeof m === 'object') ? m : {};
  const win = (typeof m.win === 'string' && WIN_RE.test(m.win)) ? m.win : '';
  const agent = (typeof m.agent === 'string' && AGENT_RE.test(m.agent)) ? m.agent : '';
  const body = [...maskIdentityLinks(typeof m.body === 'string' ? m.body : '').replace(CONTROLS, ' ').trim()].slice(0, MCP_PUSH_TEXT_MAX).join('');
  const tag = ['termtether-mcp', String(handle || ''), win].filter(Boolean).join(':');
  const pane = (typeof m.pane === 'string' && /^%\d{1,6}$/.test(m.pane)) ? { pane: m.pane } : {};
  return { title: mcpPushTitle(agent, win), body, win, urgent: m.urgent === true, tag, ...pane };
}

const MCP_PUSH_WINDOW_MS = 10 * 60 * 1000;
const MCP_PUSH_MAX = 60;
const MCP_RECAP_FRESH_WINDOW_MS = 60 * 60 * 1000;
const MCP_RECAP_FRESH_MAX = 100;

export function createMcpClassLimiter({ now = () => Date.now() } = {}) {
  const pushAt = [];
  const freshAt = [];
  const take = (list, windowMs, max, t) => {
    const when = Number.isFinite(t) ? t : now();
    const kept = list.filter((ts) => when - ts < windowMs);
    list.length = 0;
    if (kept.length >= max) {
      list.push(...kept);
      return false;
    }
    kept.push(when);
    list.push(...kept);
    return true;
  };
  return {
    push(t) { return take(pushAt, MCP_PUSH_WINDOW_MS, MCP_PUSH_MAX, t); },
    fresh(t) { return take(freshAt, MCP_RECAP_FRESH_WINDOW_MS, MCP_RECAP_FRESH_MAX, t); },
  };
}

let mcpClassLimit = createMcpClassLimiter();

export function mcpClassPushAllowed() { return mcpClassLimit.push(); }

export function mcpClassFreshAllowed() { return mcpClassLimit.fresh(); }

export function _resetMcpClassLimit() { mcpClassLimit = createMcpClassLimiter(); }
