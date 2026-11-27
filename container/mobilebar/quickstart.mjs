import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR, RELAY_BASE, cfg } from './config.mjs';
import { JSON_HEADERS, readJsonBody, writeFileAtomic } from './http-util.mjs';
import { registerRoutes } from './route-registry.mjs';

export const QUICKSTART_FILE = 'quickstart.json';
export const QUICKSTART_FLAG = 'TT_QUICKSTART';
export const QUICKSTART_VERSION = 1;
const HOW = new Set(['done', 'skipped']);
const MAX_MARKER = 1024;

const CLI_RE = /^[a-z][a-z0-9-]{0,31}$/;

export function quickstartEnabled(env, base = '') {
  const v = env ? env[QUICKSTART_FLAG] : undefined;
  if (v === '1') return true;
  if (v === '0') return false;
  const b = String(base || '').toLowerCase();
  return b === 'termtether.dev' || b.endsWith('.termtether.dev');
}

export function cliNameFrom(path) {
  const n = String(path || '').split('/').pop();
  return CLI_RE.test(n) ? n : 'termtether';
}

export function parseMarker(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_MARKER) return null;
  let d; try { d = JSON.parse(text); } catch (e) { return null; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  if (!Number.isInteger(d.v) || d.v < 1) return null;
  if (!HOW.has(d.how)) return null;
  if (typeof d.doneAt !== 'string' || Number.isNaN(Date.parse(d.doneAt))) return null;
  return { v: d.v, doneAt: d.doneAt, how: d.how };
}

export function markerRecord(how, now = new Date()) {
  return JSON.stringify({ v: QUICKSTART_VERSION, doneAt: now.toISOString(), how }) + '\n';
}

export function quickstartView(enabled, marker) {
  const m = marker || null;
  return { enabled: !!enabled, show: !!enabled && !m, dot: !!enabled && !!m && m.v < QUICKSTART_VERSION, marker: m };
}

export function readMarker(dir) {
  try { return parseMarker(readFileSync(join(dir, QUICKSTART_FILE), 'utf8')); } catch (e) { return null; }
}

export function writeMarker(dir, how, now = new Date()) {
  if (!HOW.has(how)) throw new TypeError('quickstart: how must be done or skipped');
  writeFileAtomic(join(dir, QUICKSTART_FILE), markerRecord(how, now), { mode: 0o600 });
  return readMarker(dir);
}

export function makeQuickstartHandler({
  dir = CONFIG_DIR, env = { [QUICKSTART_FLAG]: String(cfg(QUICKSTART_FLAG, '')).trim() }, base = RELAY_BASE,
  cli = cliNameFrom(process.env.TT_CLI), now = () => new Date(),
} = {}) {
  return function serveQuickstart(req, res) {
    const j = (status, o) => { try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch (e) { /* empty */ } };
    const enabled = quickstartEnabled(env, base);
    if (req.method === 'GET') return j(200, { ok: true, ...quickstartView(enabled, enabled ? readMarker(dir) : null), cli });
    if (req.method !== 'POST') return j(405, { ok: false, error: 'GET or POST' });
    if (!enabled) return j(409, { ok: false, error: 'quick start is off on this box' });
    return readJsonBody(req, (m) => {
      const how = m && typeof m.action === 'string' ? m.action : '';
      if (!HOW.has(how)) return j(400, { ok: false, error: 'action must be done or skipped' });
      try { return j(200, { ok: true, ...quickstartView(true, writeMarker(dir, how, now())), cli }); } catch (e) { return j(500, { ok: false, error: 'could not save' }); }
    }, 1024);
  };
}

const serveQuickstart = makeQuickstartHandler();
registerRoutes('quickstart.mjs', [
  { path: '/__termtether/quickstart', handler: serveQuickstart },
]);
