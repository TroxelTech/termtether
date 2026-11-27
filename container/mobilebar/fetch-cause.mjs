
import { logStr } from './log-safe.mjs';

const GENERIC = new Set(['Error', 'TypeError']);
const MAX_DEPTH = 4;
const MSG_MAX = 160;

const MSG_UNSAFE = /[\\\u0000-\u001f\u007f-\u009f]/g;
const MSG_SHORT = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
const msgStr = (v) => String(v).slice(0, MSG_MAX).replace(MSG_UNSAFE, (ch) => (
  MSG_SHORT[ch] || '\\x' + ch.charCodeAt(0).toString(16).padStart(2, '0')
));

export function fetchCause(e) {
  let found = null;
  let named = '';
  for (let c = e, d = 0; c && typeof c === 'object' && d < MAX_DEPTH; c = c.cause, d++) {
    if (typeof c.code === 'string' && c.code) {
      found = { code: c.code };
      if (typeof c.syscall === 'string' && c.syscall) found.syscall = c.syscall;
      if (Array.isArray(c.errors)) {
        const codes = c.errors.map((x) => (x && typeof x.code === 'string' && x.code) || '?');
        if (codes.length) found.errors = codes.slice(0, 4);
      }
      return found;
    }
    if (!named && typeof c.name === 'string' && c.name && !GENERIC.has(c.name)) named = c.name;
  }
  return named ? { code: named } : null;
}

export function describeFetchError(e) {
  const msg = msgStr((e && e.message) || e || 'unknown error');
  const c = fetchCause(e);
  if (!c) return msg;
  let s = `cause=${logStr(c.code, 40)}`;
  if (c.syscall) s += ` syscall=${logStr(c.syscall, 24)}`;
  if (c.errors) s += ` errors=${c.errors.map((x) => logStr(x, 40)).join(',')}`;
  return `${msg} (${s})`;
}
