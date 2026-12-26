
import { isIPv4, isIPv6 } from 'node:net';

export const NETDATA_DEFAULT_HOST = '127.0.0.1';
export const NETDATA_DEFAULT_PORT = 19999;
const MAX_LEN = 64;

export function validPort(p) {
  const n = typeof p === 'string' && /^\d{1,5}$/.test(p.trim()) ? Number(p.trim()) : p;
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

function okV4(h) {
  if (!isIPv4(h)) return false;
  const a = h.split('.').map(Number);
  return !(a[0] === 0 || a[0] >= 224);
}
function okV6(h) {
  if (!/^[0-9a-f:.]+$/i.test(h) || !isIPv6(h)) return false;
  const u = new URL('http://[' + h + ']/').hostname.slice(1, -1);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(u)) return false;
  return u !== '::' && !/^ff/i.test(u);
}

export function parseNetdataAddr(raw) {
  if (typeof raw === 'number') {
    const port = validPort(raw);
    return port ? addr(NETDATA_DEFAULT_HOST, port, false) : null;
  }
  if (typeof raw !== 'string' || raw.length > MAX_LEN) return null;
  const s = raw.trim();
  if (/^\d{1,5}$/.test(s)) { const port = validPort(s); return port ? addr(NETDATA_DEFAULT_HOST, port, false) : null; }
  let m = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(s);
  if (m) {
    const port = m[2] === undefined ? NETDATA_DEFAULT_PORT : validPort(m[2]);
    if (!port || !okV6(m[1])) return null;
    return addr(new URL('http://[' + m[1] + ']/').hostname.slice(1, -1), port, true);
  }
  m = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(s);
  if (m) {
    const port = m[2] === undefined ? NETDATA_DEFAULT_PORT : validPort(m[2]);
    if (!port || !okV4(m[1])) return null;
    return addr(m[1], port, false);
  }
  return null;
}

function addr(host, port, v6) {
  const text = (v6 ? '[' + host + ']' : host) + ':' + port;
  return { host, port, v6, text, url: 'http://' + text };
}

export function isLoopbackAddr(a) {
  return !!a && (a.v6 ? a.host === '::1' : a.host.startsWith('127.'));
}

export function storedNetdataAddr(a) {
  return a.host === NETDATA_DEFAULT_HOST ? a.port : a.text;
}

export function netdataAddrOr(raw) {
  return parseNetdataAddr(raw) || addr(NETDATA_DEFAULT_HOST, NETDATA_DEFAULT_PORT, false);
}
