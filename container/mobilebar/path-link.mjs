
import nodePath from 'node:path';

const PATH_CH = /[\p{L}\p{N}_.~/+@%=,-]/u;

export function looksLikePath(t) {
  const s = String(t || '');
  if (!s || s.length > 1024) return false;
  if (/^~\/*$/.test(s)) return false;
  if (s.startsWith('~/')) return true;
  if (s[0] === '~') return false;
  if (!/\p{L}|\p{N}/u.test(s)) return false;
  if (s[0] === '/') return s.length > 1 && s[1] !== '/';
  if (/^\.\.?\//.test(s)) return s.length > 2;
  if (s.includes('/')) return /\p{L}/u.test(s) && !s.includes('//');
  if (/^\.[\p{L}_-][\p{L}\p{N}_.-]*$/u.test(s)) return true;
  return /^[\p{L}\p{N}_+@-][\p{L}\p{N}_.+@-]*\.[A-Za-z0-9]{1,10}$/u.test(s) && /\p{L}/u.test(s) && !s.includes('..');
}

export function pathTokenAt(line, col) {
  const raw = String(line || '');
  const s = raw.replace(/\s+$/, '');
  const i = col > 0 ? col - 1 : 0;
  if (!s || i >= s.length || !PATH_CH.test(s[i])) return null;
  let a = i, b = i;
  while (a > 0 && PATH_CH.test(s[a - 1])) a--;
  while (b < s.length - 1 && PATH_CH.test(s[b + 1])) b++;
  let wa = a, wb = b;
  while (wa > 0 && !/\s/.test(s[wa - 1])) wa--;
  while (wb < s.length - 1 && !/\s/.test(s[wb + 1])) wb++;
  if (/:\/\/|(^|[^\p{L}\p{N}])www\./iu.test(s.slice(wa, wb + 1))) return null;
  const touchesEnd = b === s.length - 1;
  const lead = s.length - s.replace(/^\s+/, '').length;
  const atRowStart = a === lead;
  for (let k = a; k <= b; k++) {
    if (s[k] === '=' || s[k] === ',') { if (k < i) a = k + 1; else if (k > i) { b = k - 1; break; } else return null; }
  }
  let token = s.slice(a, b + 1);
  if (!/(^|\/)\.{1,2}$/.test(token)) token = token.replace(/[.,]+$/, '');
  token = token.replace(/-+$/, '');
  if (!token) return null;
  return { token, start: a, end: a + token.length - 1, touchesEnd: touchesEnd && b === s.length - 1, atRowStart };
}

export function pathCandidates(rows, R, col, cols, extents) {
  if (!Array.isArray(rows) || R < 0 || R >= rows.length) return [];
  const hit = pathTokenAt(rows[R], col);
  if (!hit) return [];
  const trim = (r) => String(r || '').replace(/\s+$/, '');
  const extent = (i) => {
    const e = extents && extents[i];
    return typeof e === 'number' && e >= 0 ? e : trim(rows[i]).length;
  };
  const width = cols > 0 ? cols : Math.max(0, ...rows.map((_, i) => extent(i)));
  const full = (i) => extent(i) >= width - 1;
  let text = hit.token;
  let rr = R, g = 0, ends = hit.touchesEnd;
  while (ends && g++ < 8 && rr + 1 < rows.length && full(rr)) {
    const nx = trim(rows[rr + 1]);
    let w = 0; while (w < nx.length && /\s/.test(nx[w])) w++;
    let e = w; while (e < nx.length && PATH_CH.test(nx[e])) e++;
    if (e === w) break;
    text += nx.slice(w, e);
    rr++;
    ends = e === nx.length;
  }
  let rl = R, g2 = 0;
  while (hit.atRowStart && g2++ < 8 && rl - 1 >= 0 && !/^[~/]/.test(text) && full(rl - 1)) {
    const pv = trim(rows[rl - 1]);
    let s0 = pv.length; while (s0 > 0 && PATH_CH.test(pv[s0 - 1])) s0--;
    if (s0 === pv.length) break;
    text = pv.slice(s0) + text;
    rl--;
    if (s0 > 0) break;
  }
  if (!/(^|\/)\.{1,2}$/.test(text)) text = text.replace(/[.,]+$/, '');
  const out = [];
  for (const c of [text, hit.token]) if (looksLikePath(c) && !out.includes(c)) out.push(c);
  return out;
}

export function createPathStatCache(opts) {
  const o = opts || {};
  const hitMs = o.hitMs || 10000, missMs = o.missMs || 3000, max = o.max || 200;
  const m = new Map();
  return {
    get(key, now) {
      const e = m.get(key);
      if (!e) return undefined;
      if (now - e.at > (e.val ? hitMs : missMs)) { m.delete(key); return undefined; }
      return e.val;
    },
    put(key, val, now) {
      m.delete(key);
      m.set(key, { val: val || null, at: now });
      while (m.size > max) m.delete(m.keys().next().value);
    },
    size() { return m.size; },
  };
}


export function resolveRawPath(raw, ctx) {
  const s = String(raw || '');
  const home = (ctx && ctx.home) || '';
  const cwd = (ctx && ctx.cwd) || '';
  if (!s || /[\u0000-\u001f]/.test(s)) return '';
  if (s === '~') return home ? nodePath.resolve(home) : '';
  if (s.startsWith('~/')) return home ? nodePath.resolve(home, s.slice(2)) : '';
  if (s[0] === '~') return '';
  if (s[0] === '/') return nodePath.resolve(s);
  return cwd && cwd[0] === '/' ? nodePath.resolve(cwd, s) : '';
}

export const PANE_GEOM_FMT = '#{pane_left} #{pane_top} #{pane_width} #{pane_height} #{pane_active} #{pane_id} #{pane_current_path}|#{pane_id}';

export function parsePaneGeom(out) {
  const panes = [], ids = new Map();
  for (const line of String(out || '').split('\n')) {
    const m = /^(\d+) (\d+) (\d+) (\d+) ([01]) (%\d+) (.*)$/.exec(line);
    if (!m) continue;
    const tail = '|' + m[6];
    let path = m[7].endsWith(tail) ? m[7].slice(0, -tail.length) : '';
    if (/[\u0000-\u001f\u007f]/.test(path) || path[0] !== '/') path = '';
    ids.set(m[6], (ids.get(m[6]) || 0) + 1);
    panes.push({ id: m[6], left: +m[1], top: +m[2], width: +m[3], height: +m[4], active: m[5] === '1', path });
  }
  for (const p of panes) if (ids.get(p.id) > 1) p.path = '';
  return panes;
}

export function paneAtCell(panes, x, y) {
  const list = Array.isArray(panes) ? panes : [];
  for (const p of list) if (x >= p.left && x < p.left + p.width && y >= p.top && y < p.top + p.height) return p;
  return list.find((p) => p.active) || null;
}

export function statusRowsAbove(position, status) {
  if (String(position || '').trim() !== 'top') return 0;
  const s = String(status || '').trim();
  if (s === 'off' || s === '0' || s === '') return 0;
  return /^[2-5]$/.test(s) ? Number(s) : 1;
}

export const TAP_HEAD_FMT = '#{window_id} #{window_zoomed_flag} #{status} #{status-position} #{client_width} #{client_height} #{window_width} #{window_height}';
export const TAP_GEOM_FMT = '#{pane_left} #{pane_top} #{pane_width} #{pane_height} #{pane_active}';
export function tapGeom(head, rows) {
  const f = String(head || '').trim().split(/\s+/);
  const s = f[1] || '';
  const n = (s === 'off' || s === '0' || s === '') ? 0 : (/^[2-5]$/.test(s) ? Number(s) : 1);
  const out = { s: f[2] === 'top' ? 'top' : 'bottom', n, p: [] };
  const [cw, ch, ww, wh] = f.slice(3, 7).map(Number);
  if (!(cw > 0) || cw !== ww || ch - n !== wh) return out;
  for (const line of String(rows || '').split('\n')) {
    const m = /^(\d+) (\d+) (\d+) (\d+) ([01])$/.exec(line.trim());
    if (m && out.p.length < 64 && (f[0] !== '1' || m[5] === '1')) out.p.push([+m[1], +m[2], +m[3], +m[4], +m[5]]);
  }
  return out;
}
