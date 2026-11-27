import { readFileSync, mkdirSync } from 'node:fs';
import { CONFIG_DIR } from './config.mjs';
import { JSON_HEADERS, writeFileAtomic } from './http-util.mjs';
import { tmuxRun } from './tmux.mjs';
import { createStatusThemer } from './tmux-status-theme.mjs';
import { registerRoutes } from './route-registry.mjs';
import { validTheme, cleanKeymap, cleanOrder } from './prefs-schema.mjs';

const PREFS_DIR = CONFIG_DIR;
const PREFS_FILE = PREFS_DIR + '/prefs.json';
function readPrefs() { try { return JSON.parse(readFileSync(PREFS_FILE, 'utf8')); } catch (e) { return {}; } }
const statusThemer = createStatusThemer({
  run: (args) => new Promise((r) => tmuxRun(args, (e, out) => r({ ok: !e, out: out || '' }))),
  theme: () => readPrefs().theme,
  env: process.env,
});
statusThemer.reconcile().catch(() => {});
setInterval(() => { statusThemer.reconcile().catch(() => {}); }, 60_000).unref();
export function servePrefs(req, res) {
  if (req.method === 'POST') {
    const u = new URL(req.url, 'http://x');
    const prefs = readPrefs(); let changed = false;
    const font = parseInt(u.searchParams.get('font') || '', 10);
    if (font >= 8 && font <= 40) { prefs.font = font; changed = true; }
    const theme = u.searchParams.get('theme');
    const themeSet = validTheme(theme);
    if (themeSet) { prefs.theme = theme; changed = true; }
    const keys = u.searchParams.get('keys');
    if (keys) { try { const c = cleanKeymap(JSON.parse(keys)); if (c) { prefs.keys = c; changed = true; } } catch (e) {} }
    const order = u.searchParams.get('order');
    if (order) { try { const c = cleanOrder(JSON.parse(order)); if (c) { prefs.order = c; changed = true; } } catch (e) {} }
    if (!changed) { res.writeHead(400, { ...JSON_HEADERS }); return res.end('{"ok":false,"error":"nothing to set"}'); }
    try { mkdirSync(PREFS_DIR, { recursive: true }); writeFileAtomic(PREFS_FILE, JSON.stringify(prefs)); } catch (e) {}
    if (themeSet) statusThemer.set(prefs.theme).catch(() => {});
    res.writeHead(200, { ...JSON_HEADERS }); return res.end('{"ok":true}');
  }
  res.writeHead(200, { ...JSON_HEADERS });
  res.end(JSON.stringify(readPrefs()));
}

export function readBoxPrefs() { return readPrefs(); }
export function writeBoxPrefs(patch) {
  const prefs = readPrefs();
  for (const k of ['theme', 'keys', 'order']) if (patch && patch[k] !== undefined) prefs[k] = patch[k];
  try { mkdirSync(PREFS_DIR, { recursive: true }); writeFileAtomic(PREFS_FILE, JSON.stringify(prefs)); } catch (e) { return false; }
  if (patch && patch.theme !== undefined) statusThemer.set(prefs.theme).catch(() => {});
  return true;
}

registerRoutes('prefs-route.mjs', [
  { path: '/__termtether/prefs', handler: servePrefs },
]);
