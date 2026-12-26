export const NAME_MAX = 64;

const CHAIN_RE = /^[A-Za-z0-9_-]{43}$/;
const OLD_INVITE_RE = /^[A-Za-z0-9_-]{20}$/;
const SITE_RE = /^[a-z0-9.-]+(?::[0-9]{1,5})?$/;
export const QR_MAX_BYTES = 106;
const BAD_NAME_RE = /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{feff}\u{e0000}-\u{e007f}]/u;

export function cleanLinkName(name) {
  if (name == null) return '';
  if (typeof name !== 'string') return null;
  const t = name.trim();
  if (t.length > NAME_MAX || BAD_NAME_RE.test(t)) return null;
  return t;
}

export function buildLink({ site, chain, name = '' }) {
  const clean = cleanLinkName(name);
  if (typeof site !== 'string' || !SITE_RE.test(site) || !CHAIN_RE.test(chain || '') || clean === null) return null;
  return `https://${site}/p#${chain}.${encodeURIComponent(clean).replace(/\./g, '%2E')}`;
}

export function parseLink(text) {
  if (typeof text !== 'string') return { ok: false, reason: 'not-a-link' };
  const t = text.trim();
  if (!t || t.length > 512) return { ok: false, reason: 'not-a-link' };
  let site = '';
  let frag = t;
  if (/^https?:\/\//i.test(t)) {
    let u;
    try { u = new URL(t); } catch { return { ok: false, reason: 'not-a-link' }; }
    if (u.pathname !== '/p' || !u.hash) return { ok: false, reason: 'not-a-link' };
    site = u.host.toLowerCase();
    frag = u.hash.slice(1);
  } else if (frag.startsWith('#')) frag = frag.slice(1);
  const parts = frag.split('.');
  if (!CHAIN_RE.test(parts[0] || '')) return { ok: false, reason: 'not-a-link' };
  if (parts.length < 2) return { ok: false, reason: 'malformed' };
  const rest = parts.length >= 3 && OLD_INVITE_RE.test(parts[1]) ? parts.slice(2) : parts.slice(1);
  let name;
  try { name = decodeURIComponent(rest.join('.')); } catch { return { ok: false, reason: 'malformed' }; }
  const clean = cleanLinkName(name);
  if (clean === null) return { ok: false, reason: 'malformed' };
  return { ok: true, chain: parts[0], name: clean, site };
}

export function buildCodeLink({ site, chain, name = '' }, fits = (link) => Buffer.byteLength(link, 'utf8') <= QR_MAX_BYTES) {
  let n = cleanLinkName(name);
  if (n === null) n = '';
  for (;;) {
    const link = buildLink({ site, chain, name: n });
    if (!link) return null;
    if (fits(link)) return link;
    if (!n) return null;
    n = Array.from(n).slice(0, -1).join('').trim();
  }
}
