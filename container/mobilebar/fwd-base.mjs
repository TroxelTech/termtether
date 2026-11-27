export const FWD_BASES = Object.freeze({ 'termtether.dev': 'distribu.dev', 'termtether.io': 'distribu.net' });
const DOMAIN_RE = /^(?=.{4,200}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function fwdBaseFor(relayBase, override) {
  const o = String(override == null ? '' : override).trim().toLowerCase();
  if (/^(off|none|0|false|no)$/.test(o)) return '';
  if (o) return DOMAIN_RE.test(o) ? o : '';
  return FWD_BASES[String(relayBase || '').toLowerCase()] || '';
}
