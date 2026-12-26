import { readdirSync } from 'node:fs';
import { firstPath } from './config.mjs';
import { runOneShot } from './oneshot-run.mjs';
import { classifyShellDanger, shellCommandNames } from './shell-danger.mjs';

export const SHELL_FIX_MAX = 2000;
export const SHELL_FIX_TIMEOUT_MS = 3000;
const PARSE_OUT_MAX = 4096;
const PARSE_PATH = '/usr/bin:/bin';

export const SHELL_FIX_PARSERS = Object.freeze({
  bash: Object.freeze({ paths: ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash'], args: ['--norc', '--noprofile', '-n'] }),
  dash: Object.freeze({ paths: ['/bin/dash', '/usr/bin/dash'], args: ['-n'] }),
  sh: Object.freeze({ paths: ['/bin/sh', '/usr/bin/sh'], args: ['-n'] }),
});

export function shellFixKind(cmd) {
  let s = String(cmd || '').trim().toLowerCase();
  const cut = s.lastIndexOf('/');
  if (cut >= 0) s = s.slice(cut + 1);
  if (s.startsWith('-')) s = s.slice(1);
  return Object.prototype.hasOwnProperty.call(SHELL_FIX_PARSERS, s) ? s : '';
}

export async function shellParses(kind, text, o = {}) {
  const p = SHELL_FIX_PARSERS[kind];
  if (!p) return false;
  const s = String(text ?? '');
  if (!s.trim() || s.length > SHELL_FIX_MAX) return false;
  const bin = o.bin !== undefined ? o.bin : firstPath(p.paths);
  if (!bin) return false;
  const job = { bin, args: p.args.slice(), opts: { env: { PATH: PARSE_PATH }, cwd: '/' }, stdin: s + '\n', timeoutMs: o.timeoutMs || SHELL_FIX_TIMEOUT_MS };
  const r = await runOneShot(job, o.spawn ? { maxOut: PARSE_OUT_MAX, spawn: o.spawn } : { maxOut: PARSE_OUT_MAX });
  return r.ok === true;
}


const BUILTINS = new Set(('alias bg bind break builtin caller cd command compgen complete continue declare dirs disown echo '
  + 'enable eval exec exit export false fc fg getopts hash help history jobs kill let local logout mapfile popd printf '
  + 'pushd pwd read readarray readonly return set shift shopt source suspend test times trap true type typeset ulimit '
  + 'umask unalias unset wait if then else elif fi case esac for select while until do done function time coproc').split(' '));

const ONE_DASH = /(?:^|[\s;&|(/])(?:find|java|javac|openssl|ffmpeg|ffprobe|terraform|go|gcc|g\+\+|clang|ld|magick|convert|xrandr|xset|qemu-\S+)(?=\s)/;

function wordDashes(em, rest, all) {
  if (/^(?:\d|[A-Za-z]\d*(?![\w\u2013-]))/.test(rest)) return em ? null : '-';
  const w = (/^[A-Za-z].*/.exec(rest) || [''])[0];
  if (!w || ONE_DASH.test(all)) return null;
  return em || /[a-z0-9][-\u2013][a-z0-9]/i.test(w) || /^[a-z]{7,}$/.test(w) || /^(?:help|all|quiet)$/.test(w) ? '--' : null;
}

export function phoneFix(s) {
  const t = String(s), SINGLE = /[\u2018\u2019\u201a\u201b\u2032]/, DOUBLE = /[\u201c\u201d\u201e\u201f\u2033]/, wordChar = /[\p{L}\p{N}]/u;
  let out = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i], prev = t[i - 1] || '', next = t[i + 1] || '';
    if (c === '\\') { out += c + next; i++; continue; }
    if (c === "'" || c === '"') {
      if (c === "'" && prev === '$') return null;
      const span = scanShell(t.slice(i)).quotes[0];
      if (!span) return out + t.slice(i);
      out += t.slice(i, i + span[1]); i += span[1] - 1;
      continue;
    }
    if (c === '#' && (!prev || /\s/.test(prev))) {
      const nl = t.indexOf('\n', i);
      if (nl < 0) return out + t.slice(i);
      out += t.slice(i, nl); i = nl - 1;
      continue;
    }
    if (c === '<' && next === '<') return null;
    const one = SINGLE.test(c);
    if (one || DOUBLE.test(c)) {
      if (one && wordChar.test(prev) && wordChar.test(next)) return null;
      let k = i + 1;
      while (k < t.length && !(one ? SINGLE : DOUBLE).test(t[k])) k++;
      const body = t.slice(i + 1, k), q = one ? "'" : '"';
      if (k >= t.length || body.includes(q) || (one && wordChar.test(t[k - 1]) && wordChar.test(t[k + 1] || ''))) return null;
      if (!one && /\\$/.test(body)) return null;
      out += q + body + q; i = k;
      continue;
    }
    if (/[\u2013\u2014\u2212]/.test(c) && (!prev || /\s/.test(prev))) {
      const name = /^[\w\u2013-]*/.exec(t.slice(i + 1))[0], d = c === '\u2212' ? '-' : wordDashes(c === '\u2014', name, t);
      if (!d) return null;
      out += d + name.replace(/\u2013/g, '-'); i += name.length;
      continue;
    }
    out += c === '\u2026' ? '...' : c === '\u00a0' || c === '\u202f' ? ' ' : c;
  }
  return out;
}

export function scanShell(s) {
  const stack = [], quotes = [];
  let qStart = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i], top = stack[stack.length - 1];
    if (top === "'") { if (c === "'") { stack.pop(); if (!stack.length) quotes.push([qStart, i + 1]); } continue; }
    if (c === '\\') { i++; continue; }
    if (top === '"') {
      if (c === '"') { stack.pop(); if (!stack.length) quotes.push([qStart, i + 1]); }
      else if (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{')) { stack.push(s[i + 1] === '(' ? ')' : '}'); i++; }
      else if (c === '`') stack.push('`');
      continue;
    }
    if (top === '`' && c === '`') { stack.pop(); continue; }
    if (c === "'" || c === '"') { if (!stack.length) qStart = i; stack.push(c); continue; }
    if (c === '#' && !stack.length && (i === 0 || /\s/.test(s[i - 1]))) { const nl = s.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (c === '$' && (s[i + 1] === '(' || s[i + 1] === '{')) { stack.push(s[i + 1] === '(' ? ')' : '}'); i++; continue; }
    if (c === '(') { stack.push(')'); continue; }
    if (c === '`') { stack.push('`'); continue; }
    if ((c === ')' || c === '}') && top === c) { stack.pop(); continue; }
  }
  return { open: stack, quotes };
}

export function closeOpen(s) {
  const { open } = scanShell(s);
  if (!open.length || open.length > 3 || /\\$/.test(s)) return s;
  return s + open.slice().reverse().join('');
}

const TOK_A = '\ue000', TOK_B = '\ue001';
function masked(s, fn) {
  if (s.includes(TOK_A) || s.includes(TOK_B)) return s;
  const { quotes, open } = scanShell(s);
  if (open.length) return s;
  const kept = [];
  let m = '', at = 0;
  for (const [a, b] of quotes) { m += s.slice(at, a) + TOK_A + kept.length + TOK_B; kept.push(s.slice(a, b)); at = b; }
  m += s.slice(at);
  const out = fn(m);
  return out.replace(new RegExp(TOK_A + '(\\d+)' + TOK_B, 'g'), (x, n) => kept[Number(n)]);
}

const PLAIN = /^[^\\\n(){}`#]*$/;
const KEYWORD = /(?<![^\s;&|])(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|select|function|time|coproc)(?![^\s;&|])/g;
const NAME = /(^[ \t]*|(?<!>)\|\|?[ \t]*|&&[ \t]*|;[ \t]*)([A-Za-z][\w.+-]*)(?=[ \t]|$)/g;

function nearMiss(w, c) {
  if (w === c) return false;
  if (w.length < 3) return false;
  if (w.length === c.length) {
    const d = [];
    for (let i = 0; i < w.length; i++) if (w[i] !== c[i]) d.push(i);
    if (d.length === 2 && d[1] === d[0] + 1 && w[d[0]] === c[d[1]] && w[d[1]] === c[d[0]]) return true;
    return w.length >= 5 && d.length === 1;
  }
  if (w.length < 5 || Math.abs(w.length - c.length) !== 1) return false;
  const [a, b] = w.length > c.length ? [w, c] : [c, w];
  for (let i = 0; i < a.length; i++) if (a.slice(0, i) + a.slice(i + 1) === b) return true;
  return false;
}

const NEVER_NAME = new RegExp('^(?:reboot|halt|poweroff|shutdown|init|telinit|kexec|wipe|wipefs|scrub|shred|dd|badblocks|blkdiscard|nvme|cryptsetup'
  + '|mkfs(?:\\..*)?|mk(?:e2|nt|dos|exfat|udf)fs|mkswap|resize2fs|[sc]?fdisk|[sc]?gdisk|parted|(?:lv|vg|pv)(?:remove|reduce)|zpool|zfs'
  + '|kill|pkill|killall|crontab|user(?:del|mod)|groupdel|deluser|drop(?:db|user)|ip6?tables|rm|rmdir|unlink|truncate|sudo|doas|su)$');
const STOPS = /(?:^|[\s;&|(])(?:reboot|halt|poweroff|shutdown|kexec)(?=$|[\s;&|)])/;

export function respell(s, has, names) {
  return masked(s, (m) => (!PLAIN.test(m) || m.includes('[[') || m.match(KEYWORD) ? m : m.replace(NAME, (all, pre, word) => {
    const w = /^[A-Z][a-z0-9._+-]*$/.test(word) ? word.toLowerCase() : word;
    if (has(word) || BUILTINS.has(word) || !/^[a-z]/.test(w)) return all;
    let hit = has(w) || BUILTINS.has(w) ? w : '';
    if (!hit) for (const c of names()) {
      if (Math.abs(c.length - w.length) > 1 || !nearMiss(w, c)) continue;
      if (hit && hit !== c) return all;
      hit = c;
    }
    return hit && !NEVER_NAME.test(hit) ? pre + hit : all;
  })));
}

export function testBrackets(s) {
  const at = '((?:^|;|&&|\\|\\|)[ \\t]*(?:(?:if|while|until)[ \\t]+)?)\\[(?!\\[)';
  return masked(s, (m) => (!PLAIN.test(m) ? m : m
    .replace(new RegExp(at + '(?=[-!$\ue000])', 'g'), '$1[ ')
    .replace(new RegExp(at + '([ \\t][^[\\]]*[^\\s[\\]])\\](?=[ \\t]*(?:$|[;&|]|(?:then|do)(?:[ \\t]|$)))', 'g'), '$1[$2 ]')));
}

export function keywordSemis(s) {
  return masked(s, (m) => {
    const words = (m.match(KEYWORD) || []).join(' ');
    if (!PLAIN.test(m) || !/^\s*(?:if|while|until|for)\s/.test(m) || !/^(?:if then (?:else )?fi|(?:while|until|for) do done)$/.test(words)) return m;
    if (/[^\s;&|][ \t]+else(?![^\s;&|])/.test(m)) return m;
    return m.replace(/([^\s;&|])[ \t]+(then|do|fi|done)(?![^\s;&|])/g, '$1; $2');
  });
}


const COUNTED = [/\bsudo\b/g, /\bdoas\b/g, /\bsu\b/g, /\brm\b/g, /\beval\b/g, />/g, /</g, /\*/g, /\?/g, /`/g, /\$\(/g, /&/g, /\|/g, /\[[^\s\]]+\]/g];
const count = (s, re) => (s.match(re) || []).length;
const unwrap = (t) => String(t).replace(/(^|[\s;&|(])(?:then|else|elif|do|if|while|until)(?=\s)/g, '$1;');
export const shellFixDanger = (t) => classifyShellDanger(unwrap(t));

export function shellFixRiskier(before, after) {
  const had = new Set(shellFixDanger(before).reasons);
  if (shellFixDanger(after).reasons.some((r) => !had.has(r))) return true;
  return COUNTED.some((re) => count(after, re) > count(before, re));
}

const LIFTED = /^(?:fi|done|esac|\})$/;
const commandsOf = (t) => shellCommandNames(unwrap(t)).filter((n) => !LIFTED.test(n));
function sameCommand(was, now) {
  const w = was.replace(/[\u2018-\u201f\u2032\u2033]/g, '').trim().split(/[\u00a0\u202f]/)[0];
  const lo = w.toLowerCase();
  return w === now || lo === now || nearMiss(lo, now) || (/^\[\[?$/.test(now) && w.startsWith(now));
}

export function shellFixAddsCommand(before, after) {
  const had = commandsOf(closeOpen(before)), now = commandsOf(after);
  if (now.some((n) => NEVER_NAME.test(n))) return true;
  let bare = after;
  masked(after, (m) => { bare = m; return m; });
  const fresh = [];
  for (const n of now) { const k = had.indexOf(n); if (k >= 0) had.splice(k, 1); else fresh.push(n); }
  if (fresh.length && STOPS.test(bare)) return true;
  return fresh.some((n) => { const k = had.findIndex((w) => sameCommand(w, n)); if (k < 0) return true; had.splice(k, 1); return false; });
}


let _names = null, _namesAt = 0;
export function installedCommands(dirs) {
  if (!dirs && _names && Date.now() - _namesAt < 60000) return _names;
  const home = process.env.HOME || '';
  const list = dirs || [...new Set([...(process.env.PATH || '').split(':'), '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin',
    '/opt/homebrew/bin', home && `${home}/.local/bin`, home && `${home}/bin`].filter((d) => d && d.startsWith('/')))];
  const set = new Set();
  for (const d of list) {
    let ents = [];
    try { ents = readdirSync(d); } catch (e) { continue; }
    for (const n of ents) if (n.length <= 64 && set.size < 20000) set.add(n);
  }
  if (!dirs) { _names = set; _namesAt = Date.now(); }
  return set;
}


export async function localShellFix(text, kind, deps = {}) {
  if (!SHELL_FIX_PARSERS[kind]) return { ok: false, why: 'unsupported' };
  const draft = String(text ?? '').replace(/\s+$/, '');
  if (!draft.trim()) return { ok: false, why: 'nothing' };
  if (draft.length > SHELL_FIX_MAX) return { ok: false, why: 'too-long' };
  const parses = deps.parses || ((k, t) => shellParses(k, t));
  const cmds = deps.commands || null;
  const names = () => cmds || installedCommands();
  const has = (w) => names().has(w);
  const typed = phoneFix(draft);
  if (typed === null) return { ok: false, why: 'nothing' };
  const parsed = await parses(kind, typed);
  const works = parsed && commandsOf(typed).every((n) => has(n) || BUILTINS.has(n) || n === '[' || n === '[[');
  const base = works ? typed : testBrackets(respell(typed, has, names));
  const worse = (t) => shellFixRiskier(draft, t) || shellFixAddsCommand(draft, t);
  const ok = (t) => t !== draft && !worse(t) && !shellFixDanger(t).flag;
  const guessQuotes = /[\u2018\u2019\u201a\u201b\u2032\u201c\u201d\u201e\u201f\u2033]/.test(draft);
  if (base === typed ? parsed : await parses(kind, base)) return ok(base) ? { ok: true, text: base } : { ok: false, why: 'nothing' };
  const semis = keywordSemis(base);
  for (const t of guessQuotes ? [semis] : [closeOpen(semis), semis, closeOpen(base)]) {
    if (!ok(t)) continue;
    if (await parses(kind, t)) return { ok: true, text: t };
  }
  return { ok: false, why: 'nothing' };
}

export function activePaneCommand(run) {
  return new Promise((resolve) => {
    try { run(['display-message', '-p', '#{pane_current_command}'], (err, out) => resolve(err ? '' : String(out || '').trim())); }
    catch (e) { resolve(''); }
  });
}
