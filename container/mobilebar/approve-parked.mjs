import { JSON_HEADERS } from './http-util.mjs';

export const APPROVE_PARKED_BODY = Object.freeze({ ok: false, code: 'gone', error: 'approve is parked' });

export function serveApproveParked(req, res) {
  try { res.writeHead(410, { ...JSON_HEADERS }); res.end(JSON.stringify(APPROVE_PARKED_BODY)); } catch (e) { /* empty */ }
}
