
const NEEDS_ESC = /[&<>"']/;
export function escHtml(s) {
  s = String(s);
  if (!NEEDS_ESC.test(s)) return s;
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function safeHref(raw) {
  const s = String(raw || '').trim();
  if (!s || /[\u0000- <>"'`]/.test(s)) return '';
  if (!/^(https?:\/\/|mailto:)/i.test(s)) return '';
  try { const u = new URL(s); if (!/^(https?|mailto):$/.test(u.protocol)) return ''; return u.href; } catch (e) { return ''; }
}

const MAX_URL = 2048, MAX_TITLE = 512;
const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || (c > '\x7f' && /\s/.test(c));

function inline(raw) {
  const s = String(raw);
  const runs = [];
  for (let i = 0; i < s.length;) {
    if (s[i] !== '`') { i++; continue; }
    let j = i; while (j < s.length && s[j] === '`') j++;
    runs.push(i, j - i); i = j;
  }
  const nextSame = new Int32Array(runs.length / 2).fill(-1);
  const seen = new Map();
  for (let k = runs.length / 2 - 1; k >= 0; k--) {
    const len = runs[2 * k + 1];
    if (seen.has(len)) nextSame[k] = seen.get(len);
    seen.set(len, k);
  }
  let out = '', last = 0;
  for (let k = 0; k < nextSame.length; k++) {
    const m = nextSame[k];
    if (m < 0) continue;
    const st = runs[2 * k], len = runs[2 * k + 1], en = runs[2 * m];
    out += spans(s.slice(last, st)) + '<code>' + escHtml(s.slice(st + len, en)) + '</code>';
    last = en + len; k = m;
  }
  return out + spans(s.slice(last));
}

function linkTail(s, p) {
  const lim = Math.min(s.length, p + MAX_URL);
  let q = p;
  for (;;) {
    while (q < lim && s[q] !== '(' && s[q] !== ')' && !isWs(s[q])) q++;
    if (q < lim && s[q] === '(') {
      let r = q + 1;
      while (r < lim && s[r] !== '(' && s[r] !== ')' && !isWs(s[r])) r++;
      if (r < lim && s[r] === ')') { q = r + 1; continue; }
      return null;
    }
    break;
  }
  if (q >= s.length) return null;
  const url = s.slice(p, q);
  if (s[q] === ')') return { url, end: q + 1 };
  if (!isWs(s[q])) return null;
  let t = q; const tl = Math.min(s.length, q + MAX_TITLE);
  while (t < tl && isWs(s[t])) t++;
  if (s[t] !== '"') return null;
  let e = t + 1; while (e < tl && s[e] !== '"') e++;
  if (e >= tl || s[e + 1] !== ')') return null;
  return { url, end: e + 2 };
}

function autolinkAt(s, i) {
  const pre = s.startsWith('https://', i + 1) ? 8 : s.startsWith('http://', i + 1) ? 7 : s.startsWith('mailto:', i + 1) ? 7 : 0;
  if (!pre) return null;
  const lim = Math.min(s.length, i + 1 + MAX_URL);
  let e = i + 1 + pre;
  while (e < lim && s[e] !== '<' && s[e] !== '>' && !isWs(s[e])) e++;
  if (e >= lim || s[e] !== '>' || e === i + 1 + pre) return null;
  return { href: s.slice(i + 1, e), end: e + 1 };
}

export function spans(s) {
  const n = s.length;
  const nextClose = new Int32Array(n + 1); nextClose[n] = -1;
  for (let i = n - 1; i >= 0; i--) nextClose[i] = s[i] === ']' ? i : nextClose[i + 1];
  let out = '', last = 0, i = 0, tailRb = -1, tail = null;
  while (i < n) {
    const c = s[i];
    if (c === '[' || (c === '!' && s[i + 1] === '[')) {
      const img = c === '!', lb = img ? i + 1 : i;
      const rb = nextClose[lb + 1];
      if (rb !== tailRb) { tailRb = rb; tail = rb > 0 && s[rb + 1] === '(' ? linkTail(s, rb + 2) : null; }
      const t = tail;
      if (t) {
        out += fmt(s.slice(last, i));
        const h = safeHref(t.url);
        const label = img ? (s.slice(lb + 1, rb) || 'image') : s.slice(lb + 1, rb);
        out += h ? `<a href="${escHtml(h)}" rel="noopener noreferrer" target="_blank">${img ? '🖼 ' : ''}${fmt(label)}</a>` : fmt(label);
        i = last = t.end;
        continue;
      }
      i = lb + 1;
      continue;
    }
    if (c === '<') {
      const a = autolinkAt(s, i);
      if (a) {
        out += fmt(s.slice(last, i));
        const h = safeHref(a.href);
        out += h ? `<a href="${escHtml(h)}" rel="noopener noreferrer" target="_blank">${escHtml(a.href)}</a>` : escHtml(s.slice(i, a.end));
        i = last = a.end;
        continue;
      }
    }
    i++;
  }
  return out + fmt(s.slice(last));
}

const EMPH = /[*_~]/;
function fmt(raw) {
  const e = escHtml(raw);
  if (!EMPH.test(e)) return e;
  return e
    .replace(/\*\*(?=\S)([^*]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/__(?=\S)([^_]*?\S)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([^~]*?\S)~~/g, '<del>$1</del>');
}

function atxHeading(ln) {
  let i = 0; while (i < 3 && (ln[i] === ' ' || ln[i] === '\t')) i++;
  let j = i; while (j < ln.length && j - i < 7 && ln[j] === '#') j++;
  const level = j - i;
  if (level < 1 || level > 6 || j >= ln.length || !isWs(ln[j])) return null;
  let text = ln.slice(j).trim();
  let e = text.length; while (e > 0 && text[e - 1] === '#') e--;
  return { level, text: text.slice(0, e).trimEnd() };
}

function isRule(ln) {
  let i = 0; while (i < 3 && (ln[i] === ' ' || ln[i] === '\t')) i++;
  const ch = ln[i];
  if (ch !== '-' && ch !== '*' && ch !== '_') return false;
  let n = 0;
  for (let k = i; k < ln.length; k++) { if (ln[k] === ch) n++; else if (!isWs(ln[k])) return false; }
  return n >= 3;
}

export function normalizeNewlines(src) {
  return String(src || '').replace(/\r\n|[\r\u0085\u2028\u2029]/g, '\n');
}

export function isBlank(ln) {
  for (let k = 0; k < ln.length; k++) if (!isWs(ln[k])) return false;
  return true;
}

export function listItem(ln) {
  let i = 0; while (i < 3 && i < ln.length && isWs(ln[i])) i++;
  let j = i, ordered = false;
  const c = ln[i];
  if (c === '-' || c === '*' || c === '+') j = i + 1;
  else {
    while (j < ln.length && j - i < 9 && ln[j] >= '0' && ln[j] <= '9') j++;
    if (j === i || (ln[j] !== '.' && ln[j] !== ')')) return null;
    j++; ordered = true;
  }
  if (j >= ln.length || !isWs(ln[j])) return null;
  while (j < ln.length && isWs(ln[j])) j++;
  return { ordered, text: ln.slice(j) };
}

export function fenceOpen(ln) {
  let i = 0; while (i < 3 && i < ln.length && isWs(ln[i])) i++;
  const ch = ln[i];
  if (ch !== '`' && ch !== '~') return null;
  let j = i; while (j < ln.length && ln[j] === ch) j++;
  return j - i >= 3 ? { ch, len: j - i } : null;
}

export function fenceCloses(ln, f) {
  let i = 0; while (i < 3 && i < ln.length && isWs(ln[i])) i++;
  let j = i; while (j < ln.length && ln[j] === f.ch) j++;
  if (j - i < f.len) return false;
  for (; j < ln.length; j++) if (!isWs(ln[j])) return false;
  return true;
}

const INDENT = /^(?: {4}|\t)/;

export const MD_INLINE_MAX = 256 * 1024;
export const MD_MAX_DEPTH = 8;

export const MD_TABLE_MAX_COLS = 64;
export function tableCells(ln) {
  let s = String(ln).trim();
  if (s[0] === '|') s = s.slice(1);
  if (s.length && s[s.length - 1] === '|' && s[s.length - 2] !== '\\') s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (c === '\\' && s[k + 1] === '|') { cur += '|'; k++; continue; }
    if (c === '|') { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}
export function delimAlign(cell) {
  let a = 0, b = cell.length;
  const L = cell[0] === ':', R = b > 1 && cell[b - 1] === ':';
  if (L) a++;
  if (R) b--;
  if (b - a < 1) return null;
  for (let k = a; k < b; k++) if (cell[k] !== '-') return null;
  return L && R ? 'center' : R ? 'right' : L ? 'left' : '';
}
export function tableAt(lines, i) {
  const ln = lines[i], dl = lines[i + 1];
  if (dl === undefined || ln.indexOf('|') < 0 || dl.indexOf('|') < 0 || dl.indexOf('-') < 0) return null;
  const head = tableCells(ln);
  if (head.length > MD_TABLE_MAX_COLS) return null;
  const dc = tableCells(dl);
  if (dc.length !== head.length) return null;
  const al = dc.map(delimAlign);
  if (al.some((a) => a === null)) return null;
  const cell = (tag, t, c) => `<${tag}${al[c] ? ` style="text-align:${al[c]}"` : ''}>` + inline(t) + `</${tag}>`;
  const rows = [];
  let j = i + 2;
  while (j < lines.length && !isBlank(lines[j]) && lines[j].indexOf('|') >= 0) {
    const cs = tableCells(lines[j++]);
    rows.push('<tr>' + head.map((_, c) => cell('td', cs[c] || '', c)).join('') + '</tr>');
  }
  const html = '<div class="tw"><table><thead><tr>' + head.map((t, c) => cell('th', t, c)).join('') + '</tr></thead>'
    + (rows.length ? '<tbody>' + rows.join('') + '</tbody>' : '') + '</table></div>';
  return { html, end: j };
}

export function renderMarkdown(src) {
  if (String(src || '').length > MD_INLINE_MAX) return '<pre>' + escHtml(String(src)) + '</pre>';
  return renderLines(normalizeNewlines(src).split('\n'), 0);
}

function renderLines(lines, dep) {
  const out = [];
  let para = [], list = null, quote = [];
  const flushPara = () => { if (para.length) { out.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>` + list.items.map((t) => '<li>' + inline(t) + '</li>').join('') + `</${list.tag}>`); list = null; } };
  const flushQuote = () => {
    if (!quote.length) return;
    out.push('<blockquote>' + (dep + 1 >= MD_MAX_DEPTH ? '<pre>' + escHtml(quote.join('\n')) + '</pre>' : renderLines(quote, dep + 1)) + '</blockquote>');
    quote = [];
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const fence = fenceOpen(ln);
    if (fence) {
      flushAll();
      const body = [];
      let j = i + 1;
      while (j < lines.length && !fenceCloses(lines[j], fence)) body.push(lines[j++]);
      out.push('<pre><code>' + escHtml(body.join('\n')) + '</code></pre>');
      i = j;
      continue;
    }
    if (ln[0] === '>') { flushPara(); flushList(); quote.push(ln.slice(ln[1] !== undefined && isWs(ln[1]) ? 2 : 1)); continue; }
    flushQuote();
    if (isBlank(ln)) { flushPara(); flushList(); continue; }
    if (INDENT.test(ln) && !para.length && !list) {
      const body = [];
      let j = i;
      while (j < lines.length && (INDENT.test(lines[j]) || isBlank(lines[j]))) body.push(lines[j++].replace(INDENT, ''));
      while (body.length && isBlank(body[body.length - 1])) body.pop();
      out.push('<pre><code>' + escHtml(body.join('\n')) + '</code></pre>');
      i = j - 1;
      continue;
    }
    const tbl = tableAt(lines, i);
    if (tbl) { flushAll(); out.push(tbl.html); i = tbl.end - 1; continue; }
    const h = atxHeading(ln);
    if (h) { flushAll(); out.push(`<h${h.level}>` + inline(h.text) + `</h${h.level}>`); continue; }
    if (isRule(ln)) { flushAll(); out.push('<hr>'); continue; }
    const li = listItem(ln);
    if (li) {
      flushPara();
      const tag = li.ordered ? 'ol' : 'ul';
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push(li.text);
      continue;
    }
    if (list && isWs(ln[0])) { list.items[list.items.length - 1] += ' ' + ln.trim(); continue; }
    flushList();
    para.push(ln.trim());
  }
  flushAll();
  return out.join('\n');
}
