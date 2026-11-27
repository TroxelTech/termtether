import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = new URL('./', import.meta.url);

const list = (v) => (Array.isArray(v) ? v : [v]);
const show = (p) => (p instanceof RegExp ? String(p) : JSON.stringify(p));

const present = (text, pattern) => (pattern instanceof RegExp ? text.search(pattern) !== -1 : text.includes(pattern));

const bad = (why) => { throw new Error(`src-scan: ${why}`); };

export function scan(names, witness, opts = {}) {
  const files = list(names);
  const what = opts.label ? `${opts.label} (${files.join(', ')})` : files.join(', ');

  if (!files.length) bad('empty source set — a scan of nothing cannot fail, so it proves nothing');
  for (const n of files) {
    if (typeof n !== 'string' || !n.trim()) bad(`source names must be non-empty strings, got ${show(n)}`);
  }
  const dupes = files.filter((n, i) => files.indexOf(n) !== i);
  if (dupes.length) bad(`${what}: duplicate source ${dupes[0]} — a file counted twice is a set stated wrong`);

  if (witness === undefined || witness === null) {
    bad(`${what}: no witness — a scan without one cannot tell "the pattern is absent" from "the file was never read"`);
  }
  const witnesses = list(witness);
  if (!witnesses.length) bad(`${what}: empty witness list`);
  for (const w of witnesses) {
    if (!(w instanceof RegExp) && typeof w !== 'string') bad(`${what}: witness must be a RegExp or a string, got ${show(w)}`);
    if (present('', w)) bad(`${what}: witness ${show(w)} matches the empty string, so it witnesses nothing`);
  }

  const dir = opts.dir ? new URL(String(opts.dir).replace(/\/*$/, '/'), HERE) : HERE;
  const parts = files.map((n) => {
    const path = fileURLToPath(new URL(n, dir));
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch (e) {
      bad(`${what}: cannot read ${path} — ${e.code || e.message}`);
    }
    if (!text.trim()) bad(`${what}: ${path} is empty — an empty source passes every negative assertion`);
    return text;
  });

  const text = parts.join('\n');
  for (const w of witnesses) {
    if (!present(text, w)) {
      bad(`${what}: witness ${show(w)} is absent, so this set is not the code under test — `
        + 'repoint the scan (the subject probably moved) rather than trusting anything it would have asserted');
    }
  }
  return text;
}

const REGEX_OK_AFTER = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '~', '^', '<', '>']);
const REGEX_OK_KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'case', 'do', 'else', 'yield', 'await']);

function regexAllowed(src, at) {
  let i = at - 1;
  while (i >= 0 && /\s/.test(src[i])) i--;
  if (i < 0) return true;
  const c = src[i];
  if (/[A-Za-z_$\d]/.test(c)) {
    let j = i;
    while (j >= 0 && /[\w$]/.test(src[j])) j--;
    return REGEX_OK_KEYWORDS.has(src.slice(j + 1, i + 1));
  }
  return REGEX_OK_AFTER.has(c);
}

export function stripNonCode(src, { comments = true, strings = true, regex = true } = {}) {
  const out = src.split('');
  const blank = (a, b) => { for (let k = a; k < b && k < out.length; k++) if (out[k] !== '\n') out[k] = ' '; };
  const quoted = (open, quote) => {
    for (let k = open + 1; k < src.length; k++) {
      if (src[k] === '\\') { k++; continue; }
      if (src[k] === quote) return k + 1;
      if (quote !== '`' && src[k] === '\n') return k;
    }
    return src.length;
  };
  const tmplStack = [];
  let i = 0, braces = 0;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (tmplStack.length && c === '}' && braces === tmplStack[tmplStack.length - 1]) {
      tmplStack.pop();
      i = tmplText(i);
      continue;
    }
    if (c === '{') { braces++; i++; continue; }
    if (c === '}') { braces = Math.max(0, braces - 1); i++; continue; }
    if (c === '/' && d === '/') { let j = i; while (j < src.length && src[j] !== '\n') j++; if (comments) blank(i, j); i = j; continue; }
    if (c === '/' && d === '*') { const j = src.indexOf('*/', i + 2); const e = j < 0 ? src.length : j + 2; if (comments) blank(i, e); i = e; continue; }
    if (c === "'" || c === '"') { const e = quoted(i, c); if (strings) blank(i, e); i = e; continue; }
    if (c === '`') { i = tmplText(i); continue; }
    if (c === '/' && regexAllowed(src, i)) {
      let k = i + 1, cls = false, closed = false;
      for (; k < src.length; k++) {
        if (src[k] === '\\') { k++; continue; }
        if (src[k] === '\n') break;
        if (cls) { if (src[k] === ']') cls = false; continue; }
        if (src[k] === '[') { cls = true; continue; }
        if (src[k] === '/') { closed = true; break; }
      }
      if (closed) { while (k + 1 < src.length && /[a-z]/.test(src[k + 1])) k++; if (regex) blank(i, k + 1); i = k + 1; continue; }
    }
    i++;
  }
  function tmplText(open) {
    for (let k = open + 1; k < src.length; k++) {
      if (src[k] === '\\') { k++; continue; }
      if (src[k] === '`') { if (strings) blank(open, k + 1); return k + 1; }
      if (src[k] === '$' && src[k + 1] === '{') { if (strings) blank(open, k + 2); tmplStack.push(braces); return k + 2; }
    }
    if (strings) blank(open, src.length);
    return src.length;
  }
  return out.join('');
}

export function moduleScopeNames(moduleSrc) {
  const names = new Set();
  const src = stripNonCode(moduleSrc);
  const decl = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of src.matchAll(decl)) names.add(m[1]);
  for (const m of src.matchAll(/^import\s+([\s\S]*?)\sfrom\s/gm)) {
    for (const part of m[1].replace(/[{}]/g, ',').split(',')) {
      const n = part.trim().replace(/^\*\s*/, '').replace(/^.*\bas\s+/, '').trim();
      if (/^[A-Za-z_$][\w$]*$/.test(n)) names.add(n);
    }
  }
  return names;
}

const PARAM_LIST = /(\bfunction\b[^(]*|=>|\b[A-Za-z_$][\w$]*\s*|)\(([^()]*)\)\s*(=>|\{)/g;

const NOT_A_PARAM_HEAD = new Set([
  'if', 'while', 'for', 'switch', 'with', 'do', 'else',
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'await', 'yield', 'case', 'throw',
]);

export function missingInjections(block, moduleSrc, injected) {
  const code = stripNonCode(block);
  const have = new Set(injected);
  const local = new Set();
  for (const m of code.matchAll(/(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) local.add(m[1]);
  for (const m of code.matchAll(PARAM_LIST)) {
    if (m[3] === '{' && NOT_A_PARAM_HEAD.has(m[1].trim())) continue;
    for (const p of m[2].split(',')) { const n = p.trim().replace(/[=:].*$/s, '').trim(); if (/^[A-Za-z_$][\w$]*$/.test(n)) local.add(n); }
  }
  for (const m of code.matchAll(/(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/g)) {
    for (const p of m[1].split(',')) { const n = p.trim().replace(/^.*:/, '').replace(/=.*$/s, '').trim(); if (/^[A-Za-z_$][\w$]*$/.test(n)) local.add(n); }
  }
  const missing = [];
  for (const n of moduleScopeNames(moduleSrc)) {
    if (have.has(n) || local.has(n)) continue;
    if (new RegExp(`(?<![\\w$])(?<!(?<!\\.)\\.)${n}\\b(?!\\s*:)`).test(code)) missing.push(n);
  }
  return missing;
}
