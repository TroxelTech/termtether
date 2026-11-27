import { foldSubject } from './ident-fold.mjs';
import { isOwnerOnly, isManagerRoute } from './route-policy.mjs';
import { resolveSubRole, leastRole, ROLE_OWNER, ROLE_CO_OWNER, ROLE_READ_ONLY, ROLE_HEADER } from './share-role-gate.mjs';
import { isMcpRequest, mcpOwnerOnlyAllowed } from './mcp-token.mjs';


export function callerIsOwner({ tls = false, relayed = false, subject = '', owners } = {}) {
  if (tls || relayed) {
    const s = foldSubject(subject);
    return !!s && !!owners && owners.has(s);
  }
  return true;
}

const SHARE_CAP_ROUTES = new Set(['/__termtether/subscribe']);
let shareCapAdmit = () => false;
export function setShareCapAdmit(fn) {
  shareCapAdmit = typeof fn === 'function' ? fn : () => false;
}

export function ownerOnlyRefused(req, path, owners, role) {
  if (!isOwnerOnly(path)) return false;
  if (isMcpRequest(req)) return !mcpOwnerOnlyAllowed(req.method, path);
  if (requestIsOwner(req, owners)) return false;
  if (role === ROLE_CO_OWNER && isManagerRoute(path)) return false;
  if (SHARE_CAP_ROUTES.has(path)) {
    try { if (shareCapAdmit(req, path) === true) return false; } catch { /* empty */ }
  }
  return true;
}

export function requestIsOwner(req, owners) {
  if (isMcpRequest(req)) return false;
  const tls = !!(req && req.socket && req.socket._ttTls);
  const relayed = !tls && !!req && !!req.headers && req.headers['x-termtether-sub'] !== undefined;
  return callerIsOwner({ tls, relayed, subject: req && req._ttSubject, owners });
}

export function requestRole(req, { owners, roleOf, allowedSubs } = {}) {
  try {
    if (!req || typeof req !== 'object' || !req.headers) return ROLE_READ_ONLY;
    if (isMcpRequest(req)) return null;
    const tls = !!(req.socket && req.socket._ttTls);
    const relayed = !tls && !!req && !!req.headers && req.headers['x-termtether-sub'] !== undefined;
    if (!tls && !relayed) return ROLE_OWNER;
    const own = resolveSubRole({ sub: req && req._ttSubject, owners, roleOf, allowedSubs });
    if (tls) return own;
    return leastRole(own, req.headers[ROLE_HEADER]);
  } catch {
    return ROLE_READ_ONLY;
  }
}

export const READ_ONLY_BODY = JSON.stringify({ ok: false, code: 'read-only', error: 'you have view-only access to this box' });

const GUEST_EVENT_FIELDS = {
  snapshot: ['type', 'windows', 'automode'],
  event: ['type', 'win', 'winName', 'kind', 'ts'],
  openfiles: ['type', 'path', 'session'],
  automode: ['type', 'automode'],
};

export function eventForGuest(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const keep = Object.prototype.hasOwnProperty.call(GUEST_EVENT_FIELDS, obj.type) ? GUEST_EVENT_FIELDS[obj.type] : null;
  if (!keep) return null;
  const out = {};
  for (const k of keep) if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
  return out;
}

export function sseFrame(obj) {
  return obj ? 'data: ' + JSON.stringify(obj) + '\n\n' : null;
}

export function eventFrames(obj) {
  return { owner: sseFrame(obj), guest: sseFrame(eventForGuest(obj)) };
}

export const OWNER_ONLY_BODY = JSON.stringify({ ok: false, code: 'owner-only', error: 'only the box owner can do that' });

export const RELAYED_NO_CALLER = 'none';
