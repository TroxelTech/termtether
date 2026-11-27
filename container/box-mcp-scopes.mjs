import { timingSafeEqual } from 'node:crypto';

export const AGENT_SCOPE_NAME = 'agent';

const CROSS = new Set(['deny', 'attested', 'allow']);
const OWNER = new Set(['allow', 'off']);
const CROSS_LEGACY = Object.freeze({ approve: 'attested' });
const OWNER_LEGACY = Object.freeze({ approve: 'allow' });
const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const TOOL_RE = /^[a-z][a-z0-9_]{0,63}$/;
const WS_RE = /^[A-Za-z0-9 ._-]{1,60}$/;
const TOKEN_RE = /^[0-9a-f]{32,128}$/;
const TOKEN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const AGENT_SCOPE = Object.freeze({
  name: AGENT_SCOPE_NAME,
  builtin: true,
  workspaces: '*',
  tools: '*',
  write: true,
  crossAgent: 'attested',
  ownerOnly: 'allow',
  recap: true,
});

function listOrStar(value, re, label) {
  if (value === '*') return { value: '*' };
  if (!Array.isArray(value) || value.some((x) => typeof x !== 'string' || !re.test(x))) {
    return { error: `${label} must be "*" or a list of names` };
  }
  return { value: Object.freeze([...value]) };
}

function parseScope(name, raw) {
  if (name === AGENT_SCOPE_NAME) return { error: 'scope "agent" is built in and cannot be redefined' };
  if (!NAME_RE.test(name)) return { error: `scope name ${JSON.stringify(name)} is not a short lowercase name` };
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return { error: `scope ${name} is not an object` };
  const known = new Set(['workspaces', 'tools', 'write', 'crossAgent', 'ownerOnly', 'recap']);
  for (const k of Object.keys(raw)) {
    if (!known.has(k)) return { error: `scope ${name} has unknown field ${k}` };
  }
  const ws = listOrStar(raw.workspaces, WS_RE, `${name}.workspaces`);
  if (ws.error) return ws;
  const tools = listOrStar(raw.tools, TOOL_RE, `${name}.tools`);
  if (tools.error) return tools;
  if (typeof raw.write !== 'boolean') return { error: `${name}.write must be true or false` };
  const crossAgent = Object.hasOwn(CROSS_LEGACY, raw.crossAgent) ? CROSS_LEGACY[raw.crossAgent] : raw.crossAgent;
  if (!CROSS.has(crossAgent)) return { error: `${name}.crossAgent must be deny, attested, or allow` };
  const ownerOnly = Object.hasOwn(OWNER_LEGACY, raw.ownerOnly) ? OWNER_LEGACY[raw.ownerOnly] : raw.ownerOnly;
  if (!OWNER.has(ownerOnly)) return { error: `${name}.ownerOnly must be allow or off` };
  if (typeof raw.recap !== 'boolean') return { error: `${name}.recap must be true or false` };
  return {
    scope: Object.freeze({
      name,
      builtin: false,
      workspaces: ws.value,
      tools: tools.value,
      write: raw.write,
      crossAgent,
      ownerOnly,
      recap: raw.recap,
    }),
  };
}

export function parseScopes(text) {
  const builtin = { [AGENT_SCOPE_NAME]: AGENT_SCOPE };
  if (text == null) return { scopes: builtin, tokens: [], error: '' };
  let json;
  try { json = JSON.parse(String(text)); } catch {
    return { scopes: builtin, tokens: [], error: 'box-mcp.json is not JSON; HTTP tokens are off' };
  }
  if (json == null || typeof json !== 'object' || Array.isArray(json)) {
    return { scopes: builtin, tokens: [], error: 'box-mcp.json must be an object; HTTP tokens are off' };
  }
  const known = new Set(['scopes', 'tokens']);
  for (const k of Object.keys(json)) {
    if (!known.has(k)) return { scopes: builtin, tokens: [], error: `box-mcp.json has unknown field ${k}; HTTP tokens are off` };
  }
  const scopes = { ...builtin };
  const rawScopes = json.scopes == null ? {} : json.scopes;
  if (rawScopes == null || typeof rawScopes !== 'object' || Array.isArray(rawScopes)) {
    return { scopes: builtin, tokens: [], error: 'box-mcp.json scopes must be an object; HTTP tokens are off' };
  }
  for (const [name, raw] of Object.entries(rawScopes)) {
    const parsed = parseScope(name, raw);
    if (parsed.error) return { scopes: builtin, tokens: [], error: `${parsed.error}; HTTP tokens are off` };
    scopes[name] = parsed.scope;
  }
  const rawTokens = json.tokens == null ? [] : json.tokens;
  if (!Array.isArray(rawTokens)) return { scopes: builtin, tokens: [], error: 'box-mcp.json tokens must be a list; HTTP tokens are off' };
  const tokens = [];
  const seenToken = new Set();
  const seenName = new Set();
  for (const row of rawTokens) {
    if (row == null || typeof row !== 'object' || Array.isArray(row)) {
      return { scopes: builtin, tokens: [], error: 'a box-mcp.json token is not an object; HTTP tokens are off' };
    }
    for (const k of Object.keys(row)) {
      if (k !== 'name' && k !== 'token' && k !== 'scope') {
        return { scopes: builtin, tokens: [], error: `token ${JSON.stringify(row.name)} has unknown field ${k}; HTTP tokens are off` };
      }
    }
    if (typeof row.name !== 'string' || !TOKEN_NAME_RE.test(row.name)) {
      return { scopes: builtin, tokens: [], error: 'a box-mcp.json token has a bad name; HTTP tokens are off' };
    }
    if (typeof row.token !== 'string' || !TOKEN_RE.test(row.token)) {
      return { scopes: builtin, tokens: [], error: `token ${row.name} must be 32–128 hex characters; HTTP tokens are off` };
    }
    if (typeof row.scope !== 'string' || !scopes[row.scope]) {
      return { scopes: builtin, tokens: [], error: `token ${row.name} names an unknown scope; HTTP tokens are off` };
    }
    if (seenName.has(row.name) || seenToken.has(row.token)) {
      return { scopes: builtin, tokens: [], error: `token ${row.name} is duplicated; HTTP tokens are off` };
    }
    seenName.add(row.name);
    seenToken.add(row.token);
    tokens.push(Object.freeze({ name: row.name, token: row.token, scope: row.scope }));
  }
  return { scopes, tokens, error: '' };
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function matchBearer(header, tokens) {
  const m = /^bearer (.*)$/is.exec(String(header || ''));
  if (!m || !Array.isArray(tokens)) return null;
  let found = null;
  for (const row of tokens) {
    if (row && typeof row.token === 'string' && safeEqual(m[1], row.token)) found = row;
  }
  return found;
}
