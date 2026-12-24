
import { displayWidth } from './display-width.mjs';

const URLCH = /[\w.~:/?#[\]@!$&'()*+,;=%-]/;
const URL_RUN = /(?:https?:\/\/|www\.)(?:[^\s"'`<>()[\]{}\u2500-\u257f]|\([^\s"'`<>()[\]{}\u2500-\u257f]*\))+/g;
const MD_LINK = /\[[^\]]*\]\(((?:https?:\/\/|www\.)(?:[^()\s\u2500-\u257f]|\([^()\s\u2500-\u257f]*\))+)\)/g;
const BOX_EDGE = /[\u2500-\u257f]/;
const MD_WRAPPED = /\[[^\]]*\]\(((?:https?:\/\/|www\.)(?:[^()\s]|\([^()\s]*\)?)*)$/;
const ROW_SCHEME = /https?:\/\/|www\.|\]\(https?/i;

export function safeOpenUrl(raw, opts) {
  let s = String(raw || '').trim();
  if (!(opts && opts.exact)) s = s.replace(/[.,;:!?]+$/, '');
  if (!s || /[\u0000-\u001f\s]/.test(s)) return '';
  if (/^www\./i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (!/^https?:\/\//i.test(u.href)) return '';
  return u.href;
}

const OSC_URL_MAX = 2048;
export function oscLinkTarget(uri) {
  if (String(uri || '').length > OSC_URL_MAX) return null;
  const url = safeOpenUrl(uri, { exact: true });
  return url ? { url: url, osc: true } : null;
}

export function linkHost(url) {
  let h = '';
  try { h = new URL(String(url || '')).hostname.toLowerCase(); } catch { return ''; }
  return h.replace(/\.$/, '').replace(/^www\./, '');
}

const FILE_TLD = /^(?:md|mdx|js|mjs|cjs|ts|tsx|jsx|json|sh|py|rb|rs|go|txt|yml|yaml|toml|lock|log|css|html|c|h|cc|cpp|java|kt|swift|sql|xml|csv|ini|conf|env|patch|diff|png|jpg|svg|pdf)$/i;
export function labelHost(label) {
  let s = String(label || '').trim().replace(/^[<(["'`]+/, '').replace(/[>)\]"'`.,;:!?]+$/, '');
  if (!s || /\s/.test(s) || s.length > OSC_URL_MAX) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    const m = /^(?:www\.)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(\p{L}{2,}|xn--[a-z0-9-]+)(?::\d+)?(?:[/?#]|$)/iu.exec(s);
    if (!m) return '';
    if (!/^www\./i.test(s) && FILE_TLD.test(m[1])) return '';
    s = 'https://' + s;
  }
  return linkHost(s);
}

export function oscLinkPlan(uri, label) {
  const t = oscLinkTarget(uri);
  if (!t) return null;
  const host = linkHost(t.url);
  const claimed = labelHost(label);
  return { url: t.url, host: host, labelHost: claimed, confirm: !!claimed && claimed !== host };
}

export function clipText(s, n) {
  const v = String(s || '');
  return v.length > n ? v.slice(0, Math.max(0, n - 1)) + '…' : v;
}
export function oscToastText(plan) {
  return 'Opening ' + clipText(plan.host, 64);
}
export function oscConfirmText(plan) {
  return 'This link says ' + clipText(plan.labelHost, 64) + ' but goes to ' + clipText(plan.host, 64) + ' — Open?';
}

export function inLinkRange(range, x, y) {
  if (!range || !range.start || !range.end) return false;
  const s = range.start, e = range.end;
  if (y < s.y || y > e.y) return false;
  if (y === s.y && x < s.x) return false;
  if (y === e.y && x > e.x) return false;
  return true;
}

export function linkTargetOnLine(line, col, opts) {
  const s = String(line || '').replace(/\s+$/, '');
  const i = col > 0 ? col - 1 : 0;
  if (!s || i < 0 || i >= s.length || s[i] === ' ') return null;

  for (const m of s.matchAll(MD_LINK)) {
    const a = m.index, b = a + m[0].length;
    if (i >= a && i < b) {
      const url = safeOpenUrl(m[1]);
      return url ? { url } : null;
    }
  }
  for (const m of s.matchAll(URL_RUN)) {
    const a = m.index, b = a + m[0].length;
    if (i < a || i >= b) continue;
    if (b >= s.length || BOX_EDGE.test(s[b])) return { ask: true };
    const url = safeOpenUrl(m[0]);
    return url ? { url } : null;
  }
  const wrapped = MD_WRAPPED.exec(s);
  if (wrapped && i >= wrapped.index) return { ask: true };

  let a = i, b = i;
  while (a > 0 && s[a - 1] !== ' ') a--;
  while (b < s.length - 1 && s[b + 1] !== ' ') b++;
  const token = s.slice(a, b + 1);
  if (!(/[:/.]/.test(token) && token.length > 3)) return null;
  if (opts && opts.requireScheme && !ROW_SCHEME.test(s)) return null;
  if (/javascript:|data:|file:|vbscript:/i.test(token) && !/https?:\/\/|www\./i.test(token)) return null;
  return { ask: true };
}

const WRAP_SLACK = 3;

export function stitchUrl(rows, R, col, paneWidth) {
  if (!Array.isArray(rows) || R < 0 || R >= rows.length) return '';
  const isU = (ch) => !!ch && URLCH.test(ch);
  const r0 = rows[R];
  if (!r0) return '';
  let i = col > 0 ? col - 1 : 0;
  if (i >= r0.length) i = r0.length - 1;
  if (i < 0 || !isU(r0[i])) {
    let j = -1;
    for (let k = 0; k < r0.length; k++) if (isU(r0[k])) { j = k; break; }
    if (j < 0) return '';
    i = j;
  }
  const wm = MD_WRAPPED.exec(r0);
  if (wm && i >= wm.index) i = wm.index + wm[0].length - wm[1].length;
  let a = i, b = i;
  while (a > 0 && isU(r0[a - 1])) a--;
  while (b < r0.length - 1 && isU(r0[b + 1])) b++;
  let text = r0.slice(a, b + 1);
  const scheme = /^(https?:\/\/|www\.)/i;
  const lead = (row) => { let w = 0; while (w < row.length && /\s/.test(row[w])) w++; return w; };
  const paneW = paneWidth > 0 ? paneWidth : Math.max(0, ...rows.map(displayWidth));
  let rr = R, endb = b, g = 0;
  while (g++ < 40 && endb === rows[rr].length - 1 && rr + 1 < rows.length) {
    const nx = rows[rr + 1], w = lead(nx);
    if (displayWidth(rows[rr]) < paneW - WRAP_SLACK) break;
    if (w >= nx.length || !isU(nx[w])) break;
    let e = w;
    while (e < nx.length - 1 && isU(nx[e + 1])) e++;
    text += nx.slice(w, e + 1);
    rr++;
    endb = e;
    if (e !== nx.length - 1) break;
  }
  let rl = R, runStart = a, g2 = 0;
  while (g2++ < 40 && rl - 1 >= 0 && /^\s*$/.test(rows[rl].slice(0, runStart)) && !scheme.test(text)) {
    const pv = rows[rl - 1];
    if (!pv.length || !isU(pv[pv.length - 1]) || displayWidth(pv) < paneW - WRAP_SLACK) break;
    let s = pv.length - 1;
    while (s > 0 && isU(pv[s - 1])) s--;
    text = pv.slice(s) + text;
    rl--;
    runStart = s;
  }
  const m = text.match(new RegExp(URL_RUN.source));
  return m ? m[0].replace(/[.,;:!?]+$/, '') : '';
}
