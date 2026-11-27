import { requestIsOwner, eventFrames, callerIsOwner } from './owner-guard.mjs';
import { alertSummary } from './alert-feed.mjs';

export function createEventBus(d) {
  const {
    sseClients, serveWindowsData, pruneNotifsWith, notifList, autoModeOn, readAutoSums, liveSessions, ownerSubs,
    alerts = null, events = null, JSON_HEADERS,
  } = d;
  const logStr = d.logStr || String;
  const logNum = d.logNum || String;
  const warn = d.warn || ((m) => console.warn(m));

  function sseBroadcast(obj) {
    const f = eventFrames(obj);
    sseClients.broadcast(f.owner, f.guest);
    if (alerts && obj && (obj.type === 'notifs' || obj.type === 'event')) alerts.poke();
    if (events) events.publish(obj);
  }

  if (events) events.owner((subject) => callerIsOwner({ relayed: true, subject, owners: ownerSubs() }));

  if (alerts) {
    alerts.source(async () => {
      const wins = await serveWindowsData().catch(() => null);
      if (wins) pruneNotifsWith(wins);
      return alertSummary(notifList(), wins);
    });
    alerts.owner((subject) => callerIsOwner({ relayed: true, subject, owners: ownerSubs() }));
  }

  function serveEvents(req, res) {
    if (req.method !== 'GET') { res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' }); return res.end('{"ok":false,"error":"method"}'); }
    const owner = requestIsOwner(req, ownerSubs());
    const adm = sseClients.add(res, { guest: !owner });
    if (!adm.ok) {
      warn('[termtether/sse] refused stream reason=' + logStr(adm.reason, 16) + ' live=' + logNum(sseClients.size));
      res.writeHead(503, { ...JSON_HEADERS, 'retry-after': String(adm.retryAfter) });
      return res.end('{"ok":false,"error":"too many event streams"}');
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 3000\n\n');
    serveWindowsData().then((wins) => {
      pruneNotifsWith(wins); const nl = notifList();
      const f = eventFrames({ type: 'snapshot', windows: wins, automode: autoModeOn(), summaries: readAutoSums(), notifs: nl, notifCount: nl.length });
      const out = owner ? f.owner : f.guest;
      try { if (out) res.write(out); } catch (e) {}
    }).catch(() => {});
    const untrack = (req.socket && req.socket._ttTls && req._ttSubject)
      ? liveSessions.track({ kind: 'sse', sub: req._ttSubject, iat: req._ttIat, close: () => { sseClients.remove(res); try { res.end(); } catch (e) {} } })
      : null;
    req.on('close', () => { sseClients.remove(res); if (untrack) untrack(); });
  }

  return { serveEvents, sseBroadcast };
}
