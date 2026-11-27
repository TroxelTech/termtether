import { writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';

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
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (!m) throw new Error(`relay.env: line ${i + 1} is not KEY=value`);
    if (Object.hasOwn(out, m[1])) throw new Error(`relay.env: duplicate key ${m[1]} (line ${i + 1}) — refusing to guess which one is meant`);
    out[m[1]] = m[2].trim();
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
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, t, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* empty */ }
    throw e;
  }
}
