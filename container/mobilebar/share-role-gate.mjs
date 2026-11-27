import { foldSubject } from './ident-fold.mjs';
import { SHARE_ROLES, SHARE_ROLE_CO_OWNER, SHARE_ROLE_STANDARD, SHARE_ROLE_READ_ONLY } from './share-store.mjs';

export const ROLE_OWNER = 'owner';
export const ROLE_CO_OWNER = SHARE_ROLE_CO_OWNER;
export const ROLE_STANDARD = SHARE_ROLE_STANDARD;
export const ROLE_READ_ONLY = SHARE_ROLE_READ_ONLY;
export const ROLES = Object.freeze([ROLE_OWNER, ...SHARE_ROLES]);

export const ROLE_HEADER = 'x-termtether-role';

export const READ_ONLY_ANY_WORKSPACE = true;
export const READ_ONLY_FILES = false;
export const CO_OWNER_AI = false;
export const CO_OWNER_GRANTS_CO_OWNER = true;
export const READ_ONLY_WS = 'filter';

const RANK = Object.freeze({ [ROLE_READ_ONLY]: 0, [ROLE_STANDARD]: 1, [ROLE_CO_OWNER]: 2, [ROLE_OWNER]: 3 });

export function parseRole(v) {
  return (typeof v === 'string' && Object.prototype.hasOwnProperty.call(RANK, v)) ? v : null;
}

export function leastRole(a, b) {
  const x = parseRole(a), y = parseRole(b);
  if (!x || !y) return ROLE_READ_ONLY;
  return RANK[x] <= RANK[y] ? x : y;
}

export function isManagerRole(r) { return r === ROLE_OWNER || r === ROLE_CO_OWNER; }

export function resolveSubRole({ sub, owners, roleOf, allowedSubs } = {}) {
  try {
    const s = foldSubject(sub);
    if (!s) return ROLE_READ_ONLY;
    if (owners && owners.has(s)) return ROLE_OWNER;
    const r = typeof roleOf === 'function' ? roleOf(s) : undefined;
    if (SHARE_ROLES.includes(r)) return r;
    if (r === null && allowedSubs && allowedSubs.has(s)) return ROLE_STANDARD;
    return ROLE_READ_ONLY;
  } catch {
    return ROLE_READ_ONLY;
  }
}
