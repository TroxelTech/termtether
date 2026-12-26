import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { envLines } from './envfile.mjs';
import { withConfigLock } from './config-lock.mjs';

export const KEY_OK = /^[A-Z_][A-Z0-9_]*$/;

function checkKey(key) {
  if (!KEY_OK.test(String(key))) throw new Error(`relay.env: refusing key ${JSON.stringify(String(key))} — not [A-Z_][A-Z0-9_]*`);
}

const VALUE_BAD = /[\s$`\\;&|<>#\x00-\x1f\x7f]/;
const LEADING_QUOTE = /^["']/;

export function set(text, key, val) {
  checkKey(key);
  const v = String(val);
  if (/[\r\n]/.test(v)) throw new Error(`relay.env: refusing ${key} — value contains a line break`);
  if (VALUE_BAD.test(v)) throw new Error(`relay.env: refusing ${key} — value contains a shell metacharacter`);
  if (LEADING_QUOTE.test(v)) throw new Error(`relay.env: refusing ${key} — value starts with a quote (systemd would read it as a multi-line quoted value)`);
  const lines = String(text).split('\n');
  const isKey = (l) => l.startsWith(key + '=');
  const at = lines.findIndex(isKey);
  const out = at === -1 ? lines : lines.filter((l, i) => i === at || !isKey(l));
  if (at === -1) {
    if (out.length && out[out.length - 1] === '') out.pop();
    out.push(`${key}=${v}`, '');
  } else out[out.findIndex(isKey)] = `${key}=${v}`;
  return out.join('\n');
}

export function parse(text) {
  const out = {};
  for (const l of envLines(text)) {
    if (l.bad || !l.bare || !KEY_OK.test(l.key)) throw new Error(`relay.env: line ${l.line} is not KEY=value`);
    if (Object.hasOwn(out, l.key)) throw new Error(`relay.env: duplicate key ${l.key} (line ${l.line}) — refusing to guess which one is meant`);
    out[l.key] = l.value;
  }
  return out;
}


export function unset(text, key) {
  checkKey(key);
  const lines = String(text).split('\n');
  const isKey = (l) => l.startsWith(key + '=');
  const out = lines.filter((l) => !isKey(l));
  if (out.length && out[out.length - 1] === '') out.pop();
  out.push('');
  return out.join('\n');
}

export function write(path, text) {
  const t = String(text);
  parse(t);
  writeFileAtomic(path, t, { mode: 0o600 });
}

export function update(path, mutate, opts) {
  return withConfigLock(dirname(path), () => {
    let cur = '';
    try { cur = readFileSync(path, 'utf8'); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    write(path, mutate(cur));
  }, opts);
}
