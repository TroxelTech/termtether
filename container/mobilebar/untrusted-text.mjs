const PLAIN = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
export const MAX = 256;

export function showUntrusted(value, max = MAX) {
  const lim = Number.isSafeInteger(max) && max > 0 ? max : MAX;
  const s = String(value == null ? '' : value);
  const cut = s.length > lim ? s.slice(0, lim) : s;
  if (cut === s && PLAIN.test(s)) return s;
  let out = '"';
  for (let i = 0; i < cut.length; i++) {
    const ch = cut[i], c = cut.charCodeAt(i);
    if (ch === '"' || ch === '\\') out += '\\' + ch;
    else if (c >= 0x20 && c <= 0x7e) out += ch;
    else out += '\\u' + c.toString(16).padStart(4, '0');
  }
  return out + '"' + (cut === s ? '' : `…(+${s.length - lim} more)`);
}
