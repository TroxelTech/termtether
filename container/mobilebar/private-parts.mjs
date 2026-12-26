import { readdirSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDevTier } from './appver.mjs';
import { registerRoutes } from './route-registry.mjs';
import { PART_ROUTE_PREFIX, registerPartRoute } from './route-policy.mjs';
import { checkPartSetting, declarePartSetting, settingSpec, settingsFile, readStore, operatorValue, coerceValue, SCOPE_PRODUCT } from './settings.mjs';
import { partEventName, partEventFields } from './ctrl-events.mjs';
import { parsePartBudget, PART_BUDGET_FILE } from './part-budget.mjs';
import { isMcpRequest } from './mcp-token.mjs';
import { JSON_HEADERS } from './http-util.mjs';

const FOLDER = ['private', 'parts'].join('-');
export const PARTS_DIR = fileURLToPath(new URL('./' + FOLDER + '/', import.meta.url));
const SUB_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FILE_RE = /^[a-z0-9][a-z0-9-]{0,59}\.js$/;
const REFUSED = JSON.stringify({ ok: false, code: 'mcp-route', error: 'not allowed for the box MCP token' });
const JS_HEADERS = Object.freeze({ 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });

const listed = [];

export function servePartList(req, res) {
  if (isMcpRequest(req)) { res.writeHead(403, { ...JSON_HEADERS }); return res.end(REFUSED); }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' }); return res.end('{"ok":false,"error":"method"}'); }
  res.writeHead(200, { ...JSON_HEADERS });
  return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ parts: listed }));
}

function shortMessage(e) {
  return String((e && e.message) || e).slice(0, 200)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));
}

function partNames(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && partEventName(d.name) === d.name)
      .map((d) => d.name).sort();
  } catch (e) {
    return [];
  }
}

function makeApi(name, root, ctx, staged) {
  let open = true, live = false;
  const need = (what) => { if (!open) throw new Error(`${what} after register`); };
  const api = {
    route(sub, handler) {
      need('route');
      if (typeof sub !== 'string' || !SUB_RE.test(sub) || sub.includes('..')) throw new TypeError(`route: bad path ${String(sub)}`);
      if (typeof handler !== 'function') throw new TypeError(`route ${sub}: handler is not a function`);
      const path = PART_ROUTE_PREFIX + name + '/' + sub;
      if (staged.routes.some((r) => r.path === path)) throw new Error(`route ${sub}: registered twice`);
      staged.routes.push({ path, handler });
    },
    setting(key, spec) {
      need('setting');
      if (staged.settings.some((s) => s.key === key)) throw new Error(`setting ${key}: declared twice`);
      const s = spec || {};
      const label = String(s.label || '').trim();
      staged.settings.push({ key, label: /\(experimental\)$/.test(label) ? label : label + ' (experimental)', help: s.help, env: s.env });
      return () => settingOn(key, ctx);
    },
    ownerEvent(what, fields) {
      if (!live) throw new Error(open ? 'ownerEvent during register' : 'ownerEvent from a part that was skipped');
      if (what !== name) throw new Error(`ownerEvent: what must be ${name}`);
      const f = partEventFields(fields || {});
      if (!f) throw new TypeError('ownerEvent: a field is not a short scalar');
      ctx.publish({ ...f, type: 'part-event', what: name });
    },
    pagePart(file) {
      need('pagePart');
      if (typeof file !== 'string' || !FILE_RE.test(file)) throw new TypeError(`pagePart: bad file ${String(file)}`);
      let lines;
      try { lines = parsePartBudget(name, JSON.parse(readFileSync(join(root, PART_BUDGET_FILE), 'utf8'))); } catch (e) { lines = []; }
      if (!lines.some((l) => l.file === file)) throw new Error(`pagePart ${file}: no line in ${PART_BUDGET_FILE}`);
      let body;
      try { body = readFileSync(join(root, file)); } catch (e) { throw new Error(`pagePart ${file}: not readable`, { cause: e }); }
      staged.pages.push({ file, body, sri: 'sha256-' + createHash('sha256').update(body).digest('base64') });
    },
  };
  return { api, close: () => { open = false; }, live: () => { live = true; } };
}

function settingOn(key, ctx) {
  try {
    const spec = settingSpec(key);
    if (!spec || !spec.part) return false;
    const op = operatorValue(spec, ctx.env);
    if (op !== undefined) return op === true;
    const store = readStore(settingsFile(SCOPE_PRODUCT, { configDir: ctx.configDir }));
    if (!Object.prototype.hasOwnProperty.call(store, key)) return false;
    const c = coerceValue(spec, store[key]);
    return c.ok && c.value === true;
  } catch (e) {
    return false;
  }
}

function commit(name, staged) {
  for (const s of staged.settings) checkPartSetting(s);
  const pages = staged.pages.map((p) => ({
    path: PART_ROUTE_PREFIX + name + '/' + p.file,
    handler: (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' }); return res.end('{"ok":false,"error":"method"}'); }
      res.writeHead(200, { ...JS_HEADERS });
      return res.end(req.method === 'HEAD' ? undefined : p.body);
    },
    sri: p.sri,
  }));
  const rows = [...staged.routes, ...pages];
  const paths = new Set();
  for (const r of rows) {
    if (paths.has(r.path)) throw new Error(`route ${r.path.slice(PART_ROUTE_PREFIX.length)}: registered twice`);
    paths.add(r.path);
  }
  const settings = staged.settings.map((s) => declarePartSetting(name, s));
  for (const r of rows) registerPartRoute(r.path);
  registerRoutes('part:' + name, rows.map((r) => ({
    path: r.path,
    name: name + ':' + r.path.slice(PART_ROUTE_PREFIX.length + name.length + 1),
    handler: (req, res) => {
      if (isMcpRequest(req)) { res.writeHead(403, { ...JSON_HEADERS }); return res.end(REFUSED); }
      return r.handler(req, res);
    },
  })));
  listed.push({
    name,
    pages: pages.map((p) => ({ url: p.path, sri: p.sri })),
    settings: settings.map((s) => ({ key: s.key, label: s.label, help: s.help.linux })),
  });
}

export async function loadPrivateParts(o = {}) {
  const out = { loaded: [], skipped: [] };
  if (!isDevTier(o.relayBase)) return out;
  const dir = o.dir || PARTS_DIR;
  const log = typeof o.log === 'function' ? o.log : (m) => console.warn(m);
  const ctx = {
    configDir: o.configDir || '',
    env: o.env || process.env,
    publish: typeof o.publish === 'function' ? o.publish : () => {},
  };
  let base;
  try { base = realpathSync(dir); } catch (e) { return out; }
  for (const name of partNames(base)) {
    const root = join(base, name);
    const entry = join(root, 'part.mjs');
    try { if (!statSync(entry).isFile()) continue; } catch (e) { continue; }
    const staged = { routes: [], settings: [], pages: [] };
    try {
      const mod = await import(pathToFileURL(entry).href);
      if (typeof mod.register !== 'function') throw new Error('part.mjs exports no register()');
      const { api, close, live } = makeApi(name, root, ctx, staged);
      try { await mod.register(api); } finally { close(); }
      commit(name, staged);
      live();
      out.loaded.push(name);
    } catch (e) {
      log(`[termtether/parts] ${name} skipped: ${shortMessage(e)}`);
      out.skipped.push(name);
    }
  }
  return out;
}
