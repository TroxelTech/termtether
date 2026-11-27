import { readFileSync, writeFileSync } from 'node:fs';
import { CONFIG_DIR } from './config.mjs';
import { json } from './http-util.mjs';
import { registerRoutes } from './route-registry.mjs';

const NOTIFS_FILE = CONFIG_DIR + '/notifs.json';

let sseBroadcast = () => {};
let serveWindowsData = async () => null;

export function bindNotifs({ sseBroadcast: broadcast, serveWindowsData: windows }) {
  sseBroadcast = broadcast;
  serveWindowsData = windows;
}

function readNotifs() { try { const o = JSON.parse(readFileSync(NOTIFS_FILE, 'utf8')); return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; } }
function writeNotifs(o) { try { writeFileSync(NOTIFS_FILE, JSON.stringify(o)); } catch (e) {} }
function notifList() { return Object.values(readNotifs()).sort((a, b) => (b.ts || 0) - (a.ts || 0)); }
function broadcastNotifs() { const l = notifList(); sseBroadcast({ type: 'notifs', count: l.length, notifs: l }); }
function addNotif(n) { const o = readNotifs(); o[n.win] = n; writeNotifs(o); broadcastNotifs(); }
function clearNotif(win) { const o = readNotifs(); if (win && o[win]) { delete o[win]; writeNotifs(o); broadcastNotifs(); return true; } return false; }
function pruneNotifsWith(wins) {
  if (!Array.isArray(wins) || !wins.length) return;
  const o = readNotifs(); const live = new Set(wins.map((w) => w.session + ':' + w.index));
  let changed = false;
  for (const k of Object.keys(o)) if (!live.has(k)) { delete o[k]; changed = true; }
  if (changed) { writeNotifs(o); broadcastNotifs(); }
}
function pruneNotifs(cb) {
  if (!Object.keys(readNotifs()).length) { if (cb) cb([]); return; }
  serveWindowsData().then((wins) => { pruneNotifsWith(wins); if (cb) cb(notifList()); }).catch(() => { if (cb) cb(notifList()); });
}
function serveNotifs(req, res) {
  const j = (o) => json(res, o);
  if (req.method === 'POST') {
    const u = new URL(req.url, 'http://x'); const op = u.searchParams.get('op') || '';
    if (op === 'clearall') { writeNotifs({}); broadcastNotifs(); return j({ ok: true, notifs: [], count: 0 }); }
    if (op === 'clear') clearNotif(u.searchParams.get('win') || '');
    const l = notifList(); return j({ ok: true, notifs: l, count: l.length });
  }
  pruneNotifs((l) => j({ notifs: l, count: l.length }));
}

export { readNotifs, writeNotifs, broadcastNotifs, clearNotif, notifList, addNotif, pruneNotifsWith, pruneNotifs, serveNotifs };

registerRoutes('notifs.mjs', [
  { path: '/__termtether/notifs', handler: serveNotifs },
]);
