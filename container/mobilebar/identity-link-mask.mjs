
export const LINK_HIDDEN = '[identity link hidden]';

const B64 = '[A-Za-z0-9_-]';
const WS = '[\\t\\r\\n]*';
const run = (n) => Array.from({ length: n }, () => B64).join(WS);
const LINK_RE = new RegExp('(?:https?:\\/\\/[^\\s/?#]+)?(?:\\/p)?#?(?<!' + B64 + ')' + run(43) + WS + '\\.\\S*', 'gi');

export function maskIdentityLinks(text) {
  if (typeof text !== 'string' || text.length < 44) return text;
  return text.replace(LINK_RE, LINK_HIDDEN);
}
