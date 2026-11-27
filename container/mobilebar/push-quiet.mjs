import { existsSync, unlinkSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import nodePath from 'node:path';
import { CONFIG_DIR } from './config.mjs';
import { json, readJsonBody } from './http-util.mjs';
import { tmuxRun } from './tmux.mjs';
import { registerRoutes } from './route-registry.mjs';

const MUTE_FILE = `${CONFIG_DIR}/push-muted`;
const PRESENCE_WINDOW = 180;
function isMuted() { return existsSync(MUTE_FILE); }
export function serveMute(req, res) {
  const j = (o) => json(res, o);
  if (req.method === 'POST') {
    if (isMuted()) { try { unlinkSync(MUTE_FILE); } catch (e) {} return j({ muted: false }); }
    try { mkdirSync(nodePath.dirname(MUTE_FILE), { recursive: true }); writeFileSync(MUTE_FILE, String(Date.now())); } catch (e) {}
    return j({ muted: true });
  }
  j({ muted: isMuted() });
}
const QUIET_FILE = `${CONFIG_DIR}/quiet.json`;
function readQuiet() { try { return JSON.parse(readFileSync(QUIET_FILE, 'utf8')); } catch (e) { return null; } }
function quietActive() {
  const c = readQuiet();
  if (!c || !c.enabled || c.start === c.end) return false;
  const localMin = (((Math.floor(Date.now() / 60000) - (c.tz || 0)) % 1440) + 1440) % 1440;
  return c.start < c.end ? (localMin >= c.start && localMin < c.end) : (localMin >= c.start || localMin < c.end);
}
export function serveQuiet(req, res) {
  const j = (o) => json(res, o);
  if (req.method === 'POST') {
    return readJsonBody(req, (m) => {
      m = m || {};
      if (!m.enabled) { try { writeFileSync(QUIET_FILE, JSON.stringify({ enabled: false })); } catch (e) {} return j({ enabled: false }); }
      const start = Number(m.start), end = Number(m.end), tz = Number(m.tz) || 0;
      if (!(start >= 0 && start < 1440 && end >= 0 && end < 1440)) return j({ ok: false, error: 'bad times' });
      const cfg = { enabled: true, start, end, tz };
      try { mkdirSync(nodePath.dirname(QUIET_FILE), { recursive: true }); writeFileSync(QUIET_FILE, JSON.stringify(cfg)); } catch (e) {}
      j({ ...cfg, active: quietActive() });
    });
  }
  const c = readQuiet() || { enabled: false };
  j({ ...c, active: quietActive() });
}
export function pushAllowed(urgent, cb) {
  if (isMuted()) return cb(false, 'muted');
  if (urgent) return cb(true);
  if (quietActive()) return cb(false, 'quiet');
  tmuxRun(['list-clients', '-F', '#{client_activity}'], (err, out) => {
    if (err) return cb(true);
    const now = Math.floor(Date.now() / 1000);
    const present = out.split('\n').filter(Boolean).map(Number).some((t) => t && (now - t) < PRESENCE_WINDOW);
    cb(!present, present ? 'present' : undefined);
  });
}

registerRoutes('push-quiet.mjs', [
  { path: '/__termtether/mute', handler: serveMute },
  { path: '/__termtether/quiet', handler: serveQuiet },
]);
