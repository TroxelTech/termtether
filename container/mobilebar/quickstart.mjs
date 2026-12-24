import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR, cfg } from './config.mjs';
import { JSON_HEADERS, readJsonBody, writeFileAtomic } from './http-util.mjs';
import { registerRoutes } from './route-registry.mjs';

export const QUICKSTART_FILE = 'quickstart.json';
export const QUICKSTART_FLAG = 'TT_QUICKSTART';
export const QUICKSTART_VERSION = 3;
const HOW = new Set(['done', 'skipped']);
const MAX_MARKER = 1024;
const ID_RE = /^[a-z]{1,12}$/;
const MAX_IDS = 20;
const DAY_RE = /^\d{4}-\d\d-\d\d$/;

const CLI_RE = /^[a-z][a-z0-9-]{0,31}$/;

export function quickstartEnabled(env) {
  return !(env && env[QUICKSTART_FLAG] === '0');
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

export function parseHighlights(text) {
  let d = null;
  if (parseMarker(text)) d = JSON.parse(text).hl;
  if (!d || typeof d !== 'object') d = {};
  const ids = (x) => (Array.isArray(x) ? [...new Set(x.filter((i) => typeof i === 'string' && ID_RE.test(i)))].slice(-MAX_IDS) : []);
  const last = ids([d.last])[0] || '';
  return { off: d.off === true, seen: ids(d.seen), gone: ids(d.gone), last, day: last && DAY_RE.test(d.day) ? d.day : '' };
}

export function markerRecord(how, now = new Date(), hl = null) {
  const keep = hl && (hl.off || hl.last || hl.seen.length || hl.gone.length) ? { hl } : {};
  return JSON.stringify({ v: QUICKSTART_VERSION, doneAt: now.toISOString(), how, ...keep }) + '\n';
}

const dayOf = (d) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');

export function highlightsView(hl, now = new Date()) {
  return { on: !hl.off, seen: hl.seen, gone: hl.gone, last: hl.last, today: !!hl.day && hl.day === dayOf(now) };
}

export function nextHighlights(hl, action, id, now = new Date()) {
  if (action === 'stop' || action === 'resume') return { ...hl, off: action === 'stop' };
  if (typeof id !== 'string' || !ID_RE.test(id)) return null;
  const add = (list) => [...list.filter((i) => i !== id), id].slice(-MAX_IDS);
  if (action === 'seen') return { ...hl, seen: add(hl.seen), last: id, day: dayOf(now) };
  if (action === 'dismiss') return { ...hl, gone: add(hl.gone) };
  return null;
}

export function quickstartView(enabled, marker) {
  const m = marker || null;
  return { enabled: !!enabled, show: !!enabled && !m, dot: !!enabled && !!m && m.v < QUICKSTART_VERSION, marker: m };
}

const readText = (dir) => { try { return readFileSync(join(dir, QUICKSTART_FILE), 'utf8'); } catch (e) { return ''; } };
export function readMarker(dir) { return parseMarker(readText(dir)); }
export function readHighlights(dir) { return parseHighlights(readText(dir)); }

export function writeMarker(dir, how, now = new Date()) {
  if (!HOW.has(how)) throw new TypeError('quickstart: how must be done or skipped');
  writeFileAtomic(join(dir, QUICKSTART_FILE), markerRecord(how, now, readHighlights(dir)), { mode: 0o600 });
  return readMarker(dir);
}

export function writeHighlights(dir, hl) {
  const m = readMarker(dir);
  if (!m) throw new Error('quickstart: no marker');
  writeFileAtomic(join(dir, QUICKSTART_FILE), JSON.stringify({ ...m, hl }) + '\n', { mode: 0o600 });
}

export function makeQuickstartHandler({
  dir = CONFIG_DIR, env = { [QUICKSTART_FLAG]: String(cfg(QUICKSTART_FLAG, '')).trim() },
  cli = cliNameFrom(process.env.TT_CLI), now = () => new Date(),
} = {}) {
  return function serveQuickstart(req, res) {
    const j = (status, o) => { try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch (e) { /* empty */ } };
    const enabled = quickstartEnabled(env);
    const view = () => {
      const m = enabled ? readMarker(dir) : null;
      return { ok: true, ...quickstartView(enabled, m), cli, highlights: m ? highlightsView(readHighlights(dir), now()) : null };
    };
    if (req.method === 'GET') return j(200, view());
    if (req.method !== 'POST') return j(405, { ok: false, error: 'GET or POST' });
    if (!enabled) return j(409, { ok: false, error: 'feature highlights are off on this box' });
    return readJsonBody(req, res, (m) => {
      const how = m && typeof m.action === 'string' ? m.action : '';
      const hl = HOW.has(how) ? null : nextHighlights(readHighlights(dir), how, m && m.id, now());
      if (!HOW.has(how) && !hl) return j(400, { ok: false, error: 'action must be done, skipped, seen, dismiss, stop or resume' });
      if (hl && !readMarker(dir)) return j(409, { ok: false, error: 'the first page has not been closed yet' });
      try {
        if (hl) writeHighlights(dir, hl); else writeMarker(dir, how, now());
        return j(200, view());
      } catch (e) { return j(500, { ok: false, error: 'could not save' }); }
    }, 1024);
  };
}

const serveQuickstart = makeQuickstartHandler();
registerRoutes('quickstart.mjs', [
  { path: '/__termtether/quickstart', handler: serveQuickstart },
]);
