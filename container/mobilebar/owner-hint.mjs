
import { isCtrlAuthWhy, ctrlRefusalWhy } from './ctrl-auth-why.mjs';
import { evalSub } from './authz.mjs';
import { basename } from 'node:path';

const CLI_RE = /^[a-z][a-z0-9-]{0,31}$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const FIRST_RE = /^[a-z0-9._%+-]$/;

export function maskEmail(addr) {
  const s = String(addr || '').trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at < 1 || at !== s.indexOf('@')) return '';
  const first = s[0];
  const domain = s.slice(at + 1);
  if (!FIRST_RE.test(first) || domain.length > 253 || !DOMAIN_RE.test(domain)) return '';
  return first + '***@...' + domain.slice(domain.lastIndexOf('.') + 1);
}

export function ownerRefusal({ verdict, owner, linked = false, cli = 'termtether' } = {}) {
  if (verdict !== 'not-allowed') return null;
  const m = /^email:(.+)$/.exec(String(owner || ''));
  if (!m) return null;
  const masked = maskEmail(m[1]);
  if (!masked) return null;
  return { owner: masked, cli: CLI_RE.test(String(cli)) ? String(cli) : 'termtether', linked: linked === true };
}

export function ctrlRefusalFor(s, { authz, owner, ownerEmailSubs, cliPath = '' } = {}) {
  if (!s) return null;
  const linked = !!(ownerEmailSubs && ownerEmailSubs.size > 0);
  const cli = basename(String(cliPath || '')) || 'termtether';
  const asCaller = authz ? evalSub({ ...authz, active: true, superseded: false }, s.sub, s.iat) : 'suspended';
  const refusal = ownerRefusal({ verdict: asCaller, owner, linked, cli });
  return { sub: null, why: ctrlRefusalWhy(authz, s), ...(refusal ? { refusal } : {}) };
}

export function authRefusedFrame(who) {
  if (!who) return { type: 'auth', ok: false, why: 'token' };
  if (who.sub) return { type: 'auth', ok: false };
  const frame = isCtrlAuthWhy(who.why) ? { type: 'auth', ok: false, why: who.why } : { type: 'auth', ok: false };
  const r = who.refusal;
  if (!r || typeof r.owner !== 'string' || !r.owner) return frame;
  return { ...frame, owner: r.owner, cli: r.cli, linked: r.linked === true };
}
