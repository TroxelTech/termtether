const TERM_ID = '[A-Za-z0-9._-]{1,64}';
const TERM_WS = '[A-Za-z0-9._-]{1,60}';
const TERM_LABEL_RE = new RegExp(`^term(?:&cid=${TERM_ID}(?:&inst=${TERM_ID}(?:&prev=${TERM_ID})?)?)?(?:&ws=${TERM_WS})?$`);

export function channelVerdict({ label, kind, fwdEnabled, via = '' }) {
  if (label === 'fwd') {
    if (!fwdEnabled || kind || via === 'ui') return 'refuse';
    return 'fwd';
  }
  if (kind === 'fwd' || via === 'fwd') return 'refuse';
  if (label !== 'ctrl' && !TERM_LABEL_RE.test(String(label))) return 'refuse';
  return 'ui';
}

const LABEL_RE = /^[a-z2-7]{26}$/;

export function offerVia(m) {
  const v = m && m.via;
  if (v === 'ui') return { via: 'ui', label: '' };
  if (v === 'fwd' && LABEL_RE.test(String(m.label || ''))) return { via: 'fwd', label: m.label };
  return { via: '', label: '' };
}

export function offerFingerprint(sdp) {
  const fps = new Set();
  for (const m of String(sdp || '').matchAll(/^a=fingerprint:(\S+)\s+([0-9A-Fa-f:]+)\s*$/gim)) fps.add(m[1].toLowerCase() + ' ' + m[2].toUpperCase());
  if (fps.size !== 1) return '';
  const fp = [...fps][0];
  return /^sha-256 [0-9A-F]{2}(?::[0-9A-F]{2}){31}$/.test(fp) ? fp : '';
}
