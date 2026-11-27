export const SHIM_PATH = '/__ttfwd/ws.js';
export const SHIM_SCAN = 8 * 1024;

export function shimIntegrity(pin) {
  const f = pin && Array.isArray(pin.files) ? pin.files.find((x) => x && x.path === SHIM_PATH) : null;
  if (!f) return '';
  return [].concat(f.sha256 || []).filter((h) => /^[0-9a-f]{64}$/i.test(h)).map((h) => `sha256-${Buffer.from(h, 'hex').toString('base64')}`).join(' ');
}

export const shimTag = (integrity) => `<script src="${SHIM_PATH}" integrity="${integrity}"></script>`;

const HEAD_RE = /<head(?=[\s>/])[^>]*>/i;
const HTML_RE = /<html(?=[\s>/])[^>]*>/i;
const COMMENT_RE = /<!--[\s\S]*?(?:-->|$)|<(script|style)(?=[\s>/])[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const DOCTYPE_RE = /^(?:\xef\xbb\xbf)?\s*<!doctype(?=[\s>])[^>]*>/i;
const BOM_RE = /^\xef\xbb\xbf/;
const blankComments = (s) => s.replace(COMMENT_RE, (m) => ' '.repeat(m.length));
function insertAt(s, final) {
  const m = HEAD_RE.exec(s);
  if (m) return m.index + m[0].length;
  if (!final) return -1;
  const h = HTML_RE.exec(s) || DOCTYPE_RE.exec(s) || BOM_RE.exec(s);
  return h ? h.index + h[0].length : 0;
}
export function htmlInjector(tag, scan = SHIM_SCAN) {
  const ins = Buffer.from(tag);
  let held = [], size = 0, done = false;
  const place = (buf, final) => {
    const at = insertAt(blankComments(buf.toString('latin1')), final);
    if (at < 0) return null;
    done = true; held = []; size = 0;
    return Buffer.concat([buf.subarray(0, at), ins, buf.subarray(at)]);
  };
  return {
    push(buf) {
      if (done) return buf;
      held.push(buf); size += buf.length;
      const all = Buffer.concat(held);
      const head = all.subarray(0, scan);
      const out = place(head, size >= scan);
      if (out) return Buffer.concat([out, all.subarray(head.length)]);
      held = [all];
      return Buffer.alloc(0);
    },
    end() { if (done) return Buffer.alloc(0); return place(Buffer.concat(held), true); },
  };
}
