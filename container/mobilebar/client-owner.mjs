import { createHash } from 'node:crypto';
import { withoutBoxArg } from './box-arg.mjs';

export const OWNER_TAG_RE = /^[0-9a-f]{16}$/;

export function ownerTag(sub) {
  if (!sub || typeof sub !== 'string') return '';
  return createHash('sha256').update('termtether/cid-owner\0' + sub).digest('hex').slice(0, 16);
}

export function ownerMismatch(recOwner, callerOwner) {
  return !!recOwner && !!callerOwner && recOwner !== callerOwner;
}

export function withOwnerArg(url, tag) {
  const { base, parts } = withoutBoxArg(url, 'sub');
  if (OWNER_TAG_RE.test(tag)) parts.push('arg=sub:' + tag);
  return parts.length ? `${base}?${parts.join('&')}` : base;
}

export function callerOwner(req) { return (req && req._ttOwner) || ''; }
