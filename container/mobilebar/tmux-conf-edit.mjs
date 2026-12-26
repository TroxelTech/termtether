import { createHash } from 'node:crypto';
import {
  OPTIONS_START, OPTIONS_END, extractOptionsBlock, optionsBlockBody, applyOptionsBlock, hasSourceLine,
} from './tmux-conf.mjs';
import {
  TMUX_OPTIONS, optionSpec, normalizeValue, confLines, parseManaged, renderManaged, CONTINUUM_SAVE_RE,
  withContinuumHook, versionAtLeast,
} from './tmux-options.mjs';

export function confHash(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}


export const HOOK_MARK = 'TTCONTINUUMHOOK';
const MARK_LINE = `set -gF status-right '${HOOK_MARK}#{status-right}'`;
const RUN_CONTINUUM_RE = /^[ \t]*run(?:-shell)?[ \t][^\n]*\/tmux-continuum\/continuum\.tmux/;
const RUN_TPM_RE = /^[ \t]*run(?:-shell)?[ \t][^\n]*\/tpm\/tpm\b/;
const SOURCE_SHARED_RE = /^[ \t]*source-file\b[^\n]*\.tmux\/termtether\.conf\b/;
const TPM_CONTINUUM_RE = /^[ \t]*set(?:-option)?[ \t]+-g[ \t]+@plugin[ \t]+['"]?tmux-plugins\/tmux-continuum['"]?[ \t]*$/m;
const BLANK = /[ \t]/;
const atWordStart = (s, j) => j === 0 || BLANK.test(s[j - 1]) || ';{}'.includes(s[j - 1]);

function block(s, i) {
  let depth = 1;
  let q = '';
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (q) {
      if (c === '\\' && q === '"') j++;
      else if (c === q) q = '';
    } else if (c === '\\') j++;
    else if (c === '$' && s[j + 1] === '{') j = s.includes('}', j) ? s.indexOf('}', j) : s.length;
    else if (c === '\'' || c === '"') q = c;
    else if (c === '#' && atWordStart(s, j)) break;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return { raw: s.slice(i, j + 1), inner: s.slice(i + 1, j), closed: true, end: j + 1 };
  }
  return { raw: s.slice(i), inner: s.slice(i + 1), closed: false, end: s.length };
}

function lex(s) {
  const cmds = [[]];
  const cur = () => cmds[cmds.length - 1];
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (BLANK.test(c)) { i++; continue; }
    if (c === '#') break;
    if (c === ';') { cmds.push([]); i++; continue; }
    if (c === '}') { cur().push({ raw: '}' }); i++; continue; }
    if (c === '{') { const b = block(s, i); cur().push(b); i = b.end; continue; }
    let j = i;
    let q = '';
    for (; j < s.length; j++) {
      const d = s[j];
      if (q) {
        if (d === '\\' && q === '"') j++;
        else if (d === q) q = '';
      } else if (d === '\\') j++;
      else if (d === '$' && s[j + 1] === '{') j = s.includes('}', j) ? s.indexOf('}', j) : s.length;
      else if (d === '\'' || d === '"') q = d;
      else if (BLANK.test(d) || ';{}'.includes(d)) break;
    }
    j = Math.min(j, s.length);
    cur().push({ raw: s.slice(i, j) });
    i = j;
  }
  return cmds.filter((w) => w.length);
}

function plain(raw) {
  let m;
  if (/^(?!~)[^'"\\${}]+$/.test(raw)) return raw;
  if ((m = /^'([^']*)'$/.exec(raw))) return m[1];
  if ((m = /^"(?!~)([^"\\$]*)"$/.exec(raw))) return m[1];
  return null;
}

const COMMANDS = {
  'attach-session': 'attach', 'bind-key': 'bind', 'break-pane': 'breakp', 'capture-pane': 'capturep', 'choose-buffer': '',
  'choose-client': '', 'choose-tree': '', 'clear-history': 'clearhist', 'clear-prompt-history': 'clearphist', 'clock-mode': '',
  'command-prompt': '', 'confirm-before': 'confirm', 'copy-mode': '', 'customize-mode': '', 'delete-buffer': 'deleteb',
  'detach-client': 'detach', 'display-menu': 'menu', 'display-message': 'display', 'display-popup': 'popup',
  'display-panes': 'displayp', 'find-window': 'findw', 'has-session': 'has', 'if-shell': 'if', 'join-pane': 'joinp',
  'kill-pane': 'killp', 'kill-server': '', 'kill-session': '', 'kill-window': 'killw', 'last-pane': 'lastp',
  'last-window': 'last', 'link-window': 'linkw', 'list-buffers': 'lsb', 'list-clients': 'lsc', 'list-commands': 'lscm',
  'list-keys': 'lsk', 'list-panes': 'lsp', 'list-sessions': 'ls', 'list-windows': 'lsw', 'load-buffer': 'loadb',
  'lock-client': 'lockc', 'lock-server': 'lock', 'lock-session': 'locks', 'move-pane': 'movep', 'move-window': 'movew',
  'new-session': 'new', 'new-window': 'neww', 'next-layout': 'nextl', 'next-window': 'next', 'paste-buffer': 'pasteb',
  'pipe-pane': 'pipep', 'previous-layout': 'prevl', 'previous-window': 'prev', 'refresh-client': 'refresh',
  'rename-session': 'rename', 'rename-window': 'renamew', 'resize-pane': 'resizep', 'resize-window': 'resizew',
  'respawn-pane': 'respawnp', 'respawn-window': 'respawnw', 'rotate-window': 'rotatew', 'run-shell': 'run',
  'save-buffer': 'saveb', 'select-layout': 'selectl', 'select-pane': 'selectp', 'select-window': 'selectw',
  'send-keys': 'send', 'send-prefix': '', 'server-access': '', 'set-buffer': 'setb', 'set-environment': 'setenv',
  'set-hook': '', 'set-option': 'set', 'set-window-option': 'setw', 'show-buffer': 'showb', 'show-environment': 'showenv',
  'show-hooks': '', 'show-messages': 'showmsgs', 'show-options': 'show', 'show-prompt-history': 'showphist',
  'show-window-options': 'showw', 'source-file': 'source', 'split-window': 'splitw', 'start-server': 'start',
  'suspend-client': 'suspendc', 'swap-pane': 'swapp', 'swap-window': 'swapw', 'switch-client': 'switchc',
  'unbind-key': 'unbind', 'unlink-window': 'unlinkw', 'wait-for': 'wait',
};
const ALIAS = new Map(Object.entries(COMMANDS).filter(([, a]) => a).map(([n, a]) => [a, n]));
const DEFAULT_ALIAS = new Set(['split-pane', 'splitp', 'server-info', 'info', 'choose-window', 'choose-session']);
function resolve(w) {
  if (Object.hasOwn(COMMANDS, w)) return { name: w };
  if (ALIAS.has(w)) return { name: ALIAS.get(w) };
  if (DEFAULT_ALIAS.has(w)) return { name: w };
  const c = Object.keys(COMMANDS).filter((n) => n.startsWith(w));
  return c.length === 1 ? { name: c[0] } : { ambiguous: c };
}

const KEEP = { 'set-option': 't', 'set-window-option': 't', 'bind-key': 'NT', 'unbind-key': 'T', 'if-shell': 't', 'run-shell': 'cdst' };
const BARE = /^(?!~)[^'"\\${}\s\x00-\x1f\x7f]+$/;
const HOOKS = ['after-', 'alert-activity', 'alert-bell', 'alert-silence', 'client-', 'command-error', 'session-closed',
  'session-created', 'session-renamed', 'session-window-changed', 'window-linked', 'window-unlinked', 'window-layout-changed',
  'window-pane-changed', 'window-renamed', 'window-resized', 'pane-died', 'pane-exited', 'pane-focus-in', 'pane-focus-out',
  'pane-mode-changed', 'pane-set-clipboard', 'pane-title-changed'];
const isHook = (o) => o.length >= 3 && HOOKS.some((h) => h.startsWith(o) || o.startsWith(h));
const SIDE_EFFECT = ['history-file'];
const isRename = (o) => o.length >= 2 && 'automatic-rename-format'.startsWith(o);
export const JOB_PLACE = '#[ttjob](';
export const unjob = (v) => String(v ?? '').split(JOB_PLACE).join('#(');
export const JOB = /#\(|#\{[^}]*\b[ET][:;]/;

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const ESC = { a: 7, b: 8, e: 27, f: 12, n: 10, r: 13, s: 32, t: 9, v: 11 };
function hiddenCopy(line) {
  const m = /^([ \t]*%hidden[ \t]+)([\s\S]*)$/.exec(line);
  if (!m) return line;
  const raw = lex(m[2])[0]?.[0]?.raw;
  if (raw === undefined || !/[#\\$]/.test(raw)) return line;
  const parts = [];
  const text = (s) => { for (const b of Buffer.from(s, 'utf8')) parts.push({ b }); };
  let q = '', last = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\n' && q) {
      text(c);
      while (raw[i + 1] === ' ' || raw[i + 1] === '\t') i++;
      if (raw[i + 1] === '#' && (raw[i + 2] === undefined || !',#{}:'.includes(raw[i + 2]))) return null;
      continue;
    }
    if (q === '\'') { if (c === '\'') q = ''; else { text(c); last = q; } continue; }
    if (c === '~' && last !== q) {
      if (raw[i + 1] !== undefined && !'/ \t\n"\''.includes(raw[i + 1])) return null;
      parts.push({ home: true });
      last = q;
      continue;
    }
    if (c === '\\') {
      const d = raw[++i];
      if (d === undefined) return null;
      if (/[0-3]/.test(d)) {
        if (!/^[0-7]{2}$/.test(raw.slice(i + 1, i + 3))) return null;
        parts.push({ b: parseInt(raw.slice(i, i + 3), 8) });
        i += 2;
      } else if (/[4-7]/.test(d)) return null;
      else if (d === 'u' || d === 'U') {
        const n = d === 'u' ? 4 : 8;
        const h = raw.slice(i + 1, i + 1 + n);
        if (!new RegExp(`^[0-9A-Fa-f]{${n}}$`).test(h) || parseInt(h, 16) > 0x10ffff || (parseInt(h, 16) >= 0xd800 && parseInt(h, 16) < 0xe000)) return null;
        text(String.fromCodePoint(parseInt(h, 16)));
        i += n;
      } else if (Object.hasOwn(ESC, d)) parts.push({ b: ESC[d] });
      else text(d);
      last = q;
      continue;
    }
    if (c === '$') {
      const r = /^\{([A-Za-z_][A-Za-z0-9_]*)\}|^([A-Za-z_][A-Za-z0-9_]*)/.exec(raw.slice(i + 1));
      if (!r) return null;
      parts.push({ ref: r[1] ?? r[2] });
      i += r[0].length;
      last = q;
      continue;
    }
    if (c === '"') q = q ? '' : '"';
    else if (c === '\'' && !q) q = c;
    else { text(c); last = q; }
  }
  const eq = parts.findIndex((p) => p.b === 0x3d);
  if (eq < 0 || /[\\$]/.test(raw.slice(0, raw.indexOf('='))) || parts.slice(0, eq).some((p) => p.b === undefined)) return null;
  const name = Buffer.from(parts.slice(0, eq).map((p) => p.b)).toString('latin1');
  if (!NAME.test(name)) return null;
  const v = parts.slice(eq + 1);
  if (v.some((p, i) => p.home && (i > 0 || !(v.length === 1 || v[1].b === 0x2f || v[1].b === 0x20)))) return null;
  const out = v.map((p, i) => {
    if (p.home) return '~';
    if (p.ref !== undefined) return `\${${p.ref}}`;
    if (p.b === 0x23) {
      const next = v[i + 1];
      return next === undefined || next.ref !== undefined || next.b === 0x28 ? '#[ttjob]' : '#';
    }
    if (p.b === 0x22 || p.b === 0x24 || p.b === 0x5c) return `\\${String.fromCharCode(p.b)}`;
    if (p.b === 0x7e) return '\\176';
    return p.b >= 0x20 && p.b < 0x7f ? String.fromCharCode(p.b) : `\\${p.b.toString(8).padStart(3, '0')}`;
  }).join('');
  return `${m[1]}${name}="${out}"`;
}

const NOOP = '{ }';
const DROP = { text: null, changed: true, opaque: false };
const OPAQUE = { text: null, changed: true, opaque: true };
const same = (w) => ({ text: w.raw, changed: false, opaque: false });

function flagsOf(words, valued) {
  let flags = '';
  let i = 1;
  for (; i < words.length; i++) {
    const raw = words[i].raw;
    if (words[i].inner !== undefined) break;
    const v = plain(raw);
    if (v === null || (!BARE.test(raw) && v.startsWith('-'))) return null;
    if (v === '--') return [flags, i + 1];
    if (!/^-[A-Za-z]/.test(v)) break;
    for (let k = 1; k < v.length; k++) {
      flags += v[k];
      if (valued.includes(v[k])) { if (k === v.length - 1) i++; break; }
    }
  }
  return [flags, i];
}

function commandArg(w, depth) {
  if (w.raw === '}') return same(w);
  if (w.inner !== undefined) {
    const r = clean(w.inner, depth);
    const body = r.text.trim() ? `{ ${r.text}` : '{';
    return r.changed ? { text: w.closed ? `${body} }` : body, changed: true, opaque: r.opaque } : same(w);
  }
  const v = plain(w.raw);
  if (v === null) return { text: NOOP, changed: true, opaque: true };
  const r = clean(v, depth);
  if (!r.changed) return same(w);
  if (!r.text.trim()) return { text: NOOP, changed: true, opaque: r.opaque };
  const q = w.raw[0] === '"' ? '"' : '\'';
  if (q === '\'' ? r.text.includes('\'') : /["\\$]/.test(r.text)) return { text: NOOP, changed: true, opaque: true };
  return { text: q + r.text + q, changed: true, opaque: r.opaque };
}

function command(words, depth) {
  const join = (parts) => {
    const changed = parts.some((p) => p.changed);
    return { text: changed ? parts.map((p) => p.text).join(' ') : words.map((w) => w.raw).join(' '), changed, opaque: parts.some((p) => p.opaque) };
  };
  if (words[0].raw === '}' || words[0].inner !== undefined) return join(words.map((w) => commandArg(w, depth + 1)));
  if (!BARE.test(words[0].raw)) return OPAQUE;
  const r = resolve(words[0].raw);
  if (!r.name && !r.ambiguous.length) return ASSIGN.test(words[0].raw) ? DROP : OPAQUE;
  if (!r.name) return r.ambiguous.some((n) => Object.hasOwn(KEEP, n)) ? OPAQUE : DROP;
  if (!Object.hasOwn(KEEP, r.name)) return DROP;
  const name = r.name;
  const f = flagsOf(words, KEEP[name]);
  if (!f) return OPAQUE;
  const [flags, at] = f;
  if (name === 'bind-key' || name === 'unbind-key') return same({ raw: words.map((w) => w.raw).join(' ') });
  if (name === 'set-option' || name === 'set-window-option') {
    if (at < words.length) {
      if (!BARE.test(words[at].raw)) return OPAQUE;
      const opt = words[at].raw.replace(/\[.*$/, '');
      if (opt.length >= 3 && 'command-alias'.startsWith(opt)) return OPAQUE;
      if (isHook(opt) || SIDE_EFFECT.includes(opt) || isRename(opt)) return DROP;
    }
    if (flags.includes('F')) return OPAQUE;
    if (words.slice(at + 1).some((w) => w.inner === undefined && plain(w.raw) === null && /#|\\[^; ]/.test(w.raw))) return OPAQUE;
    const inert = (w) => (w.raw.includes('#(') ? { text: w.raw.split('#(').join(JOB_PLACE), changed: true, opaque: false } : same(w));
    return join(words.map((w, i) => (w.inner !== undefined ? commandArg(w, depth + 1) : i > at ? inert(w) : same(w))));
  }
  const iff = name === 'if-shell';
  if (!flags.includes(iff ? 'F' : 'C')) return DROP;
  if (depth > 3) return OPAQUE;
  if (words.slice(at).some((w) => JOB.test(w.raw))) return OPAQUE;
  if (!iff && words.slice(at).some((w) => w.raw.includes('#'))) return OPAQUE;
  const keep = iff ? at + 1 : at;
  return join(words.map((w, i) => (i < keep ? same(w) : commandArg(w, depth + 1))));
}

function clean(s, depth = 0) {
  const out = [];
  let changed = false;
  let opaque = false;
  for (const words of lex(s)) {
    const r = command(words, depth);
    changed ||= r.changed;
    opaque ||= r.opaque;
    if (r.text !== null) out.push(r.text);
  }
  return { text: out.join(' ; '), changed, opaque };
}

function logicalLines(text) {
  const joined = [];
  for (const line of String(text ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const prev = joined.length ? joined[joined.length - 1] : null;
    if (prev !== null && /(^|[^\\])(\\\\)*\\$/.test(prev)) joined[joined.length - 1] = prev.slice(0, -1) + line;
    else joined.push(line);
  }
  const out = [];
  let cur = null;
  let q = '';
  for (const line of joined) {
    if (cur === null) cur = { text: line, opaque: false };
    else {
      if (/^[ \t]*#(?![,#{}:])/.test(line)) cur.opaque = true;
      cur.text += '\n' + line;
    }
    if (/[\x00-\x08\x0b-\x1f\x7f]/.test(line)) cur.opaque = true;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q === '\'') { if (c === '\'') q = ''; continue; }
      if (c === '\\') { i++; continue; }
      if (q === '"') { if (c === '"') q = ''; continue; }
      if (c === '\'' || c === '"') q = c;
      else if (c === '#' && atWordStart(line, i)) break;
    }
    if (!q) { out.push(cur); cur = null; }
  }
  if (cur !== null) out.push({ ...cur, opaque: true });
  return out;
}

const HASH_IN_QUOTE = /[ \t]*#(?![,#{}:])/y;
export function strayCrLine(text) {
  if (!String(text ?? '').includes('\r')) return null;
  const s = String(text).replace(/(?<!\\)((?:\\\\)*)\\\n/g, '$1');
  const at = (i) => {
    const end = s.indexOf('\n', i);
    return s.slice(s.lastIndexOf('\n', i - 1) + 1, end < 0 ? s.length : end).replace(/\r/g, '');
  };
  let q = '';
  let comment = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\r') {
      if (q || s[i + 1] !== '\n' || s[i - 1] === '\\') return at(i);
      if (/^[ \t]*%/.test(s.slice(s.lastIndexOf('\n', i - 1) + 1, i))) return at(i);
      continue;
    }
    if (c === '\n') {
      comment = false;
      HASH_IN_QUOTE.lastIndex = i + 1;
      if (q && HASH_IN_QUOTE.test(s)) return at(i + 1);
      continue;
    }
    if (comment) {
      if (c === '\\') { if (s[i + 1] === '\r') return at(i + 1); i++; }
      continue;
    }
    if (q === '\'') { if (c === '\'') q = ''; continue; }
    if (c === '\\') {
      if (s[i + 1] === '\r') return at(i + 1);
      i++;
      continue;
    }
    if (q === '"') { if (c === '"') q = ''; continue; }
    if (c === '\'' || c === '"') q = c;
    else if (c === '#' && (i === 0 || /[ \t\n;{}]/.test(s[i - 1]))) comment = true;
  }
  return null;
}

const directive = (l) => /^[ \t]*%/.test(l);
const continuumRun = (l) => RUN_CONTINUUM_RE.test(l) || RUN_TPM_RE.test(l);

export function unsplitLines(text) {
  return logicalLines(text).filter((l) => !continuumRun(l.text) && (directive(l.text) ? hiddenCopy(l.text) === null : l.opaque || clean(l.text).opaque))
    .map((l) => l.text);
}

export function loadsContinuum(text) {
  const lines = String(text ?? '').split('\n');
  return hasSourceLine(text) || lines.some((l) => RUN_CONTINUUM_RE.test(l))
    || (TPM_CONTINUUM_RE.test(String(text ?? '')) && lines.some((l) => RUN_TPM_RE.test(l)));
}

export function checkCopy(text) {
  const src = String(text ?? '').replace(/\r\n/g, '\n');
  const tpm = TPM_CONTINUUM_RE.test(src);
  return logicalLines(src).map(({ text: l, opaque }) => {
    if (RUN_CONTINUUM_RE.test(l) || SOURCE_SHARED_RE.test(l) || (tpm && RUN_TPM_RE.test(l))) return MARK_LINE;
    if (opaque) return '# (not run by the check)';
    if (directive(l)) return hiddenCopy(l) ?? '# (not run by the check)';
    const r = clean(l);
    if (!r.changed) return l;
    return r.text.trim() ? r.text : '# (not run by the check) ' + l.split('\n')[0];
  }).join('\n') + '\n';
}


const OWNED = TMUX_OPTIONS.filter((e) => e.owned);

const NOT_PROBED = new Set(['exit-unattached', 'destroy-unattached']);
const FLAGS = { server: ['-s'], session: ['-g'], window: ['-gw'], pane: ['-gw'] };
export function ownedProbes(which, token = 'tt-probe') {
  return OWNED.filter((e) => !NOT_PROBED.has(e.name)).map((e) => {
    let v;
    if (e.type === 'bool') v = which === 'a' ? 'on' : 'off';
    else if (e.type === 'enum') v = e.values[which === 'a' ? 0 : 1];
    else v = `${token}-${which}`;
    return ['set-option', ...FLAGS[e.scope], e.name, v];
  });
}
const tf = optionSpec('terminal-features');
export const KEPT_FEATURES = Object.freeze([...tf.default.split(','), '*:clipboard', 'xterm*:hyperlinks']);
const show = (v) => (Array.isArray(v) ? unjob(v.join(',')) : v === undefined ? '(unset)' : unjob(v));
const fail = (status, code, error, line) => ({ status, code, error, ...(line ? { line } : {}) });
const clip = (s, n = 200) => [...String(s)].slice(0, n).join('');
const hooked = (v) => CONTINUUM_SAVE_RE.test(unjob(v)) || unjob(v).includes(HOOK_MARK);
const zero = (v) => v !== undefined && /^\s*-?\d+\s*$/.test(String(v)) && Number(v) === 0;

export function semanticCheck({ before, after, beforeB = before, afterB = after, continuum = false }) {
  const warn = [];
  const b = before.values;
  const a = after.values;
  const old = new Set(before.errors);
  const added = after.errors.filter((m) => !old.has(m));
  if (added.length) return fail(400, 'parse', `tmux reports an error loading the edited file: ${clip(added[0], 300)}. Nothing was saved.`, clip(added[0]));
  for (const e of OWNED) {
    for (const [scope, key] of [['', e.name], ['session', `session:${e.name}`], ['window', `window:${e.name}`], ['pane', `pane:${e.name}`]]) {
      for (const [x, y] of [[b, a], [beforeB.values, afterB.values]]) {
        if (show(x.get(key)) === show(y.get(key))) continue;
        const probed = String(show(x.get(key))).startsWith('tt-probe') || String(show(y.get(key))).startsWith('tt-probe');
        const where = scope ? ` on a ${scope}` : '';
        return fail(403, 'owned', `${e.name} is TermTether's: ${e.owned} This edit ${probed || scope ? `sets or unsets it${where}` : `changes it from ${clip(show(x.get(key)), 80)} to ${clip(show(y.get(key)), 80)}`}; nothing was saved.`);
      }
    }
  }
  const had = Array.isArray(b.get('terminal-features')) ? b.get('terminal-features') : [];
  const has = Array.isArray(a.get('terminal-features')) ? a.get('terminal-features') : [];
  const gone = had.filter((x) => KEPT_FEATURES.includes(x) && !has.includes(x));
  if (gone.length) {
    return fail(403, 'owned', `terminal-features: ${tf.appendOnly} This edit drops ${gone.join(', ')}; nothing was saved. Add entries with set -as instead.`);
  }
  if (continuum) {
    if (!hooked(a.get('status-right'))) {
      if (hooked(b.get('status-right'))) {
        return fail(409, 'autosave', 'After this edit status-right no longer carries tmux-continuum\'s autosave hook (#(…continuum_save.sh)), so sessions would stop being saved for a reboot. Set status-right in the options view (it keeps the hook), put the line above continuum\'s run-shell, or keep the hook at its front. Nothing was saved.');
      }
      warn.push('status-right does not carry tmux-continuum\'s autosave hook, so sessions are not autosaved (it was already so before this edit).');
    }
    if (zero(a.get('status-interval'))) {
      if (!zero(b.get('status-interval'))) {
        return fail(409, 'autosave', 'After this edit status-interval is 0, which never refreshes the status line, and tmux-continuum saves sessions from that refresh, so TermTether\'s autosave would stop. Use 1 or more; nothing was saved.');
      }
      warn.push('status-interval is 0, so tmux-continuum never autosaves (it was already so before this edit).');
    }
    if (a.get('status') === 'off' && b.get('status') !== 'off') warn.push('With the status line off, tmux-continuum no longer autosaves sessions (it runs from status-right).');
  } else if (hooked(b.get('status-right'))) {
    warn.push('This edit stops loading tmux-continuum, so sessions are no longer autosaved for a reboot.');
  }
  return { warn };
}


const lineBag = (text) => {
  const m = new Map();
  for (const l of String(text).split('\n').map((x) => x.trim())) m.set(l, (m.get(l) || 0) + 1);
  return m;
};

export function planConfEdit({ before = '', text, version = null, hook = '' } = {}) {
  for (const [t, whose] of [[before, '~/.tmux.conf has'], [text, 'This edit has']]) {
    const cr = strayCrLine(t);
    if (cr !== null) {
      return fail(400, 'cr', `${whose} a carriage return (CR) that tmux reads as part of the line, not as a line end (inside quotes, after a backslash, or with no newline after it). The editor turns it into a plain newline and the check cannot see the difference, so a save would change what tmux reads. Remove it with a text editor on the box, then edit here; nothing was saved.`, clip(cr));
    }
  }
  const src = String(text ?? '').replace(/\r\n/g, '\n');
  const was = lineBag(before);
  const now = lineBag(src);
  const added = new Set([...now.keys()].filter((l) => (now.get(l) || 0) > (was.get(l) || 0)));
  const warn = [];

  const had = new Map();
  for (const l of unsplitLines(before)) had.set(l.trim(), (had.get(l.trim()) || 0) + 1);
  const unsplit = unsplitLines(src).find((l) => {
    const n = had.get(l.trim()) || 0;
    had.set(l.trim(), n - 1);
    return n <= 0;
  });
  if (unsplit !== undefined) {
    return fail(400, 'unsplit', 'The check cannot read this line exactly (a command, flag or option name in quotes or escaped, a command string with escapes or $VAR, any set -F, a #(…) job where a format is expanded, a value with # that is not one plain word, a # in run -C\'s command, a command alias or a command name tmux does not know (an alias from another file), a %hidden it cannot read (its name, or an escape or a $ it does not decode), a control character, or a quote left open), so it cannot check what it would change. Write it with plain words and \'…\' quotes, or put the set on a line of its own; nothing was saved.', clip(unsplit));
  }

  const count = (m) => src.split(m).length - 1;
  const ns = count(OPTIONS_START);
  const ne = count(OPTIONS_END);
  if (ns > 1 || ne > 1 || ns !== ne || (ns && src.indexOf(OPTIONS_END) < src.indexOf(OPTIONS_START))) {
    return fail(400, 'parse', 'The TermTether options block needs exactly one start line and one end line, in that order; nothing was saved', OPTIONS_START);
  }

  let out = src;
  if (ns) {
    const next = [];
    for (const it of parseManaged(optionsBlockBody(src))) {
      const s = it.kind === 'opt' ? optionSpec(it.name) : null;
      if (!s || s.owned || (s.appendOnly && !it.append)) { next.push(it); continue; }
      const fresh = it.lines.some((l) => added.has(l.trim()));
      const n = normalizeValue(s, it.value);
      if (n.error) {
        if (fresh) return fail(400, 'value', `${n.error}; nothing was saved`, clip(it.lines.find((l) => !/^%/.test(l.trim())) || it.lines[0]));
        next.push(it);
        continue;
      }
      let value = n.value;
      if (hook && s.name === 'status-right' && !it.append && !CONTINUUM_SAVE_RE.test(value)) {
        value = withContinuumHook(value, hook);
        warn.push('Kept tmux-continuum\'s autosave hook at the front of status-right; it shows nothing.');
      }
      if (fresh && version && !versionAtLeast(version, s.since)) {
        warn.push(`${s.name} needs tmux ${s.since} or later, so this tmux skips it until tmux is upgraded.`);
      }
      next.push({ ...it, value, lines: confLines(s, value, { append: it.append }) });
    }
    out = applyOptionsBlock(src, renderManaged(next));
    const block = extractOptionsBlock(out);
    const tail = out.slice(out.indexOf(block) + block.length);
    if (tail.split('\n').some((l) => l.trim() && !l.trim().startsWith('#'))) {
      const body = optionsBlockBody(out);
      out = applyOptionsBlock(applyOptionsBlock(out, ''), body);
      warn.push('Moved the TermTether options block back to the end of the file, so its lines still come last.');
    }
  }
  if (!out.endsWith('\n') && out) out += '\n';
  return { text: out, warn: [...new Set(warn)] };
}
