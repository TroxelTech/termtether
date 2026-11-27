import { mayRequest, ownerOnlyPolicy } from './box-mcp-identity.mjs';

const T = '/__termtether';
export const AUDIT_DOWN_MSG = 'The audit log could not be written, so the call was refused.';
export const NOT_ALLOWED_MSG = 'Owner-only tools need a scope with ownerOnly allow, and only a caller the box attested to its own pane can use them.';
export const OWNER_REFUSED_MSG = 'The box refused this owner-only call, so nothing was done.';
export const SUB_PATTERN = '^[\\x21-\\x7e]{1,300}$';
export const KEY_PATTERN = '^[A-Za-z][A-Za-z0-9._-]{0,63}$';
const SUB_RE = new RegExp(SUB_PATTERN);
const KEY_RE = new RegExp(KEY_PATTERN);
export const SETTABLE_KEYS = Object.freeze(['continuum.boot', 'files.deleteWarn']);
const OUT_MAX = 200;

const schema = (properties, required = []) => ({
  type: 'object', properties, additionalProperties: false, ...(required.length ? { required } : {}),
});
const ann = (readOnly, destructive = false) => Object.freeze({ readOnlyHint: readOnly, destructiveHint: destructive, openWorldHint: false });
const READ = 'Runs at once.';
const TELL = 'Runs at once; the owner gets a push afterwards.';
const SUB = { type: 'string', minLength: 1, maxLength: 300, pattern: SUB_PATTERN, description: 'github:<login> or email:<address>' };

function def(name, write, text, inputSchema, annotations) {
  return Object.freeze({ name, write, description: `${text} ${write ? TELL : READ}`, inputSchema, annotations });
}

export const OWNER_CATALOG = Object.freeze([
  def('share_list', false, 'List who this box is shared with.', schema({}), ann(true)),
  def('share_remove', true, 'Remove a GitHub login or an email address from this box\'s share list.', schema({ sub: SUB }, ['sub']), ann(false, true)),
  def('sign_out_all', true, 'Sign out every signed-in device and session on this box.', schema({}), ann(false, true)),
  def('update_now', true, 'Run the TermTether update now, in a new tmux window named "update".', schema({}), ann(false)),
  def('set_autoupdate', true, 'Turn automatic updates on or off.', schema({ on: { type: 'boolean' } }, ['on']), ann(false)),
  def('get_settings', false, 'Read this box\'s TermTether settings.', schema({}), ann(true)),
  def('set_setting', true, `Change one TermTether setting: ${SETTABLE_KEYS.join(' or ')}, to true or false.`, schema({
    key: { type: 'string', enum: [...SETTABLE_KEYS] },
    value: { type: 'boolean' },
  }, ['key', 'value']), ann(false)),
]);

export const OWNER_TOOLS = Object.freeze(OWNER_CATALOG.map((t) => t.name));
const BY_NAME = new Map(OWNER_CATALOG.map((t) => [t.name, t]));

export const isOwnerTool = (name) => BY_NAME.has(name);

export function ownerToolAllowed(scope, name, caller) {
  const spec = BY_NAME.get(name);
  if (!spec || !scope || typeof scope !== 'object' || !caller || typeof caller !== 'object') return false;
  if (spec.write && scope.write !== true) return false;
  if (!mayRequest(scope, name)) return false;
  return ownerOnlyPolicy({ ...caller, scope }) === 'allow';
}

export function listOwnerTools(scope, caller) {
  return OWNER_CATALOG.filter((t) => ownerToolAllowed(scope, t.name, caller)).map((t) => ({
    name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations,
  }));
}

function bad(error) { return { error }; }

export function ownerRequest(name, args) {
  if (!BY_NAME.has(name)) return bad('Unknown tool');
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : null;
  if (!a) return bad('arguments must be an object');
  const allowed = Object.keys(BY_NAME.get(name).inputSchema.properties);
  for (const k of Object.keys(a)) if (!allowed.includes(k)) return bad(`Unknown argument ${k}`);
  const call = (method, path, body = '', query = '', shown = {}) => ({ method, path, query, body, args: shown });
  switch (name) {
    case 'share_list': return call('GET', `${T}/share`);
    case 'share_remove': {
      if (typeof a.sub !== 'string' || !SUB_RE.test(a.sub)) return bad('sub must be github:<login> or email:<address>');
      return call('POST', `${T}/share`, JSON.stringify({ op: 'rm', target: a.sub }), '', { sub: a.sub });
    }
    case 'sign_out_all': return call('POST', `${T}/revoke-all`);
    case 'update_now': return call('POST', `${T}/server-update`);
    case 'set_autoupdate':
      if (typeof a.on !== 'boolean') return bad('on must be true or false');
      return call('POST', `${T}/autoupdate`, '', a.on ? 'on=1' : 'on=0', { on: a.on });
    case 'get_settings': return call('GET', `${T}/settings`);
    case 'set_setting': {
      if (typeof a.key !== 'string' || !KEY_RE.test(a.key)) return bad('key has an unexpected shape');
      if (!SETTABLE_KEYS.includes(a.key)) return bad(`key must be one of: ${SETTABLE_KEYS.join(', ')}`);
      const v = a.value;
      if (typeof v !== 'boolean') return bad('value must be true or false');
      return call('POST', `${T}/settings`, JSON.stringify({ key: a.key, value: v }), '', { key: a.key, value: v });
    }
    default: return bad('Unknown tool');
  }
}

function auditCaller(caller) {
  const client = caller && caller.client;
  const label = client && typeof client === 'object' ? [client.name, client.version].filter(Boolean).join('/') : '';
  return {
    pane: caller && caller.pane && caller.pane.id ? caller.pane.id : '',
    agent: caller && typeof caller.agent === 'string' ? caller.agent : '',
    client: label,
    verification: caller && caller.verification ? caller.verification : '',
  };
}

function writeLine(ctx, ev) {
  const log = ctx && ctx.audit;
  if (!log || typeof log.recordWrite !== 'function') return false;
  try {
    const r = log.recordWrite({
      caller: auditCaller(ctx.caller), tool: ev.tool, args: ev.args, gate: 'owner-only', outcome: ev.outcome,
    });
    return !!(r && r.ok === true);
  } catch { return false; }
}

function say(ctx, line) {
  try {
    if (ctx && typeof ctx.log === 'function') ctx.log(line);
    else process.stderr.write(`${line}\n`);
  } catch { /* empty */ }
}

function noteLost(ctx, ev) {
  if (writeLine(ctx, ev)) return;
  say(ctx, `box-mcp: audit line not written: tool=${ev.tool} outcome=${ev.outcome}`);
}

function fail(text, data = {}) { return { isError: true, text, data: { ok: false, error: text, ...data } }; }
function ok(text, data) { return { isError: false, text, data: { ok: true, ...data } }; }

const clip = (v, n = OUT_MAX) => (typeof v === 'string' ? [...v].slice(0, n).join('') : '');

export function ownerResult(name, json) {
  const j = json && typeof json === 'object' ? json : {};
  switch (name) {
    case 'share_list':
    case 'share_remove': {
      const shares = (Array.isArray(j.shares) ? j.shares : []).slice(0, OUT_MAX);
      const data = { shares, max: Number.isFinite(j.max) ? j.max : null };
      if (typeof j.sub === 'string') data.sub = clip(j.sub, 300);
      if (name === 'share_remove') { data.removed = j.removed === true; data.stillAllowed = j.stillAllowed === true; }
      if (typeof j.warn === 'string') data.warn = clip(j.warn, 400);
      const head = name === 'share_list' ? `${shares.length} share(s).`
        : (data.removed ? `Removed ${data.sub}.` : `${data.sub} was not on the share list.`);
      return ok(`${head}${data.warn ? ` ${data.warn}` : ''}`, data);
    }
    case 'sign_out_all': return ok('Every session on this box was signed out.', {});
    case 'update_now': return ok(`The update is running in a new tmux window named "update".`, { window: j.window === true });
    case 'set_autoupdate': return ok(`Automatic updates are ${j.on === true ? 'on' : 'off'}.`, { on: j.on === true });
    case 'get_settings':
    case 'set_setting': {
      const settings = (Array.isArray(j.settings) ? j.settings : []).slice(0, OUT_MAX);
      const data = { platform: clip(j.platform, 40), settings };
      if (typeof j.error === 'string') data.warn = clip(j.error, 400);
      const head = name === 'get_settings' ? `${settings.length} setting(s).` : 'Setting saved.';
      return ok(`${head}${data.warn ? ` ${data.warn}` : ''}`, data);
    }
    default: return ok('Done.', {});
  }
}

export function changeNotice(name, req) {
  const a = (req && req.args) || {};
  switch (name) {
    case 'share_remove': return 'Box MCP removed someone from this box\'s share list.';
    case 'sign_out_all': return 'Box MCP signed out every device and session on this box.';
    case 'update_now': return 'Box MCP started a TermTether update.';
    case 'set_autoupdate': return `Box MCP turned automatic updates ${a.on === true ? 'on' : 'off'}.`;
    case 'set_setting': return `Box MCP set ${a.key} to ${a.value === true ? 'true' : 'false'}.`;
    default: return '';
  }
}

const AGENT_RE = /^[a-z][a-z0-9-]{0,23}$/;

export function tellOwner(ctx, name, req) {
  const text = changeNotice(name, req);
  if (!text || !ctx || !ctx.proxy || typeof ctx.proxy.call !== 'function') return Promise.resolve(false);
  const caller = ctx.caller || {};
  const body = { body: text, urgent: false };
  if (typeof caller.agent === 'string' && AGENT_RE.test(caller.agent)) body.agent = caller.agent;
  if (caller.pane && typeof caller.pane.window === 'string' && caller.pane.window) body.win = caller.pane.window;
  let sent;
  try { sent = Promise.resolve(ctx.proxy.call('POST', `${T}/push`, body)); } catch (e) { sent = Promise.reject(e); }
  return sent.then((res) => {
    const good = !!res && res.status >= 200 && res.status < 300;
    if (!good) say(ctx, `box-mcp: change push not sent: tool=${name}`);
    return good;
  }, () => {
    say(ctx, `box-mcp: change push not sent: tool=${name}`);
    return false;
  });
}

export async function callOwnerTool(name, args, ctx) {
  const caller = ctx && ctx.caller;
  if (!caller || !ownerToolAllowed(caller.scope, name, caller)) return fail(NOT_ALLOWED_MSG);
  const req = ownerRequest(name, args);
  if (req.error) return fail(req.error);
  const line = { tool: name, args: req.args };
  if (!writeLine(ctx, { ...line, outcome: 'attempt' })) return fail(AUDIT_DOWN_MSG);
  if (!ctx.proxy || typeof ctx.proxy.call !== 'function') {
    noteLost(ctx, { ...line, outcome: 'error' });
    return fail('The box proxy is not configured.');
  }
  const url = req.query ? `${req.path}?${req.query}` : req.path;
  let res = null;
  try { res = await ctx.proxy.call(req.method, url, undefined, { raw: req.body }); } catch { res = null; }
  const good = !!res && res.status >= 200 && res.status < 300 && !(res.json && res.json.ok === false);
  noteLost(ctx, { ...line, outcome: good ? 'ok' : 'error' });
  if (!res) return fail('The box proxy did not answer.');
  if (res.status === 403 && res.json && res.json.code === 'owner-only') return fail(OWNER_REFUSED_MSG, { status: 403 });
  if (!good) {
    const why = res.json && typeof res.json.error === 'string' ? clip(res.json.error, 300) : `HTTP ${res.status}`;
    return fail(`The box refused it: ${why}`, { status: res.status });
  }
  if (BY_NAME.get(name).write) tellOwner(ctx, name, req);
  return ownerResult(name, res.json);
}
