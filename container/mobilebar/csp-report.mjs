
export const CSP_ENDPOINT_GROUP = 'csp-endpoint';

const BAD = /["'`;,\\<>]|[^\x21-\x7e]/;

export function parseCspReportUri(raw) {
  const s = String(raw == null ? '' : raw);
  if (s === '') return { uri: '', why: '' };
  if (s.length > 512) return { uri: '', why: 'too long' };
  if (BAD.test(s)) return { uri: '', why: 'contains a quote, separator, whitespace, control or non-ASCII character' };
  let u;
  try { u = new URL(s); } catch (e) { return { uri: '', why: 'not a URL' }; }
  if (u.protocol !== 'https:') return { uri: '', why: 'not https:' };
  if (u.username || u.password) return { uri: '', why: 'carries credentials' };
  return { uri: s, why: '' };
}

export function withCspReport(policy, uri) {
  return uri ? `${policy}; report-uri ${uri}; report-to ${CSP_ENDPOINT_GROUP}` : policy;
}

export function reportingEndpointsHeader(uri) {
  return uri ? { 'reporting-endpoints': `${CSP_ENDPOINT_GROUP}="${uri}"` } : {};
}

export function cspReportNotice(uri) {
  if (!uri) return '';
  let host = '';
  try { host = new URL(uri).host; } catch (e) { return ''; }
  return `CSP violation reports go to ${host}. Each one carries the page URL with its query string: `
    + 'tmux session/window names (?arg=, ?win=) and, on a share link, ?tt_share=. Dev diagnostic only; do not enable on prod.';
}
