import { createHash } from 'node:crypto';

export const OWNER_TAG_RE = /^[0-9a-f]{16}$/;

export function ownerTag(sub) {
  if (!sub || typeof sub !== 'string') return '';
  return createHash('sha256').update('termtether/cid-owner\0' + sub).digest('hex').slice(0, 16);
}

export function ownerMismatch(recOwner, callerOwner) {
  return !!recOwner && !!callerOwner && recOwner !== callerOwner;
}

export function withOwnerArg(url, tag) {
  const s = String(url || '');
  const q = s.indexOf('?');
  const base = q < 0 ? s : s.slice(0, q);
  const parts = (q < 0 ? '' : s.slice(q + 1)).split('&').filter((p) => p && !/^arg=sub(?::|%3a)/i.test(p));
  if (OWNER_TAG_RE.test(tag)) parts.push('arg=sub:' + tag);
  return parts.length ? `${base}?${parts.join('&')}` : base;
}

export function callerOwner(req) { return (req && req._ttOwner) || ''; }
