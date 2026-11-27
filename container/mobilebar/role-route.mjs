import { requestIsOwner } from './owner-guard.mjs';
import { SHARE_ROLES, SHARE_ROLE_STANDARD, SHARE_ROLE_READ_ONLY } from './share-store.mjs';
import { JSON_HEADERS } from './http-util.mjs';

export function roleForCaller(isOwner, shareRole) {
  if (isOwner) return 'owner';
  if (shareRole === null) return SHARE_ROLE_STANDARD;
  return SHARE_ROLES.includes(shareRole) ? shareRole : SHARE_ROLE_READ_ONLY;
}

export function createRoleRoute({ ownerSubs, notificationsFor = () => false, telemetryOff = () => false, shareRoleFor = () => undefined, callerRole = null }) {
  return function serveRole(req, res) {
    if (req.method !== 'GET') { res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' }); return res.end('{"ok":false,"error":"method"}'); }
    let isOwner = false;
    try { isOwner = requestIsOwner(req, ownerSubs()) === true; } catch { isOwner = false; }
    let notifications = false;
    if (isOwner) notifications = true;
    else { try { notifications = notificationsFor(req) === true; } catch { notifications = false; } }
    let role = SHARE_ROLE_READ_ONLY;
    if (isOwner) role = 'owner';
    else if (typeof callerRole === 'function') {
      try { const r = callerRole(req); role = SHARE_ROLES.includes(r) ? r : SHARE_ROLE_READ_ONLY; } catch { role = SHARE_ROLE_READ_ONLY; }
    } else { try { role = roleForCaller(false, shareRoleFor(req)); } catch { role = SHARE_ROLE_READ_ONLY; } }
    let tOff = true;
    if (isOwner) {
      try { tOff = telemetryOff() === true; } catch { tOff = true; }
    }
    res.writeHead(200, { ...JSON_HEADERS });
    return res.end(JSON.stringify({ ok: true, isOwner, role, notifications, telemetryOff: tOff }));
  };
}
