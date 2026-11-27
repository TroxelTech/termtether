

import { createHmac, randomBytes } from 'node:crypto';

const SHORT = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

const UNSAFE = /[\\ \u0000-\u001f\u007f-\u009f]/g;

export function logStr(v, max = 64) {
  if (v == null) return '';
  const n = Number.isInteger(max) && max > 0 ? max : 64;
  return String(v).slice(0, n).replace(UNSAFE, (ch) => (
    SHORT[ch] || '\\x' + ch.charCodeAt(0).toString(16).padStart(2, '0')
  ));
}

export function logNum(v) {
  return (typeof v === 'number' && Number.isFinite(v)) ? String(v) : '?';
}

const TAG_KEY = randomBytes(32);

export function logSecretText(v) {
  const str = String(v ?? '');
  const tag = createHmac('sha256', TAG_KEY).update(str, 'utf8').digest('hex').slice(0, 8);
  return `len=${[...str].length} tag=${tag}`;
}
