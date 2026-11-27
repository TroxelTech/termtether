import dns from 'node:dns';
import net from 'node:net';

export const LOCAL_HOST = '127.0.0.1';
const MAX_INPUT = 300;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function validHostname(h) {
  if (typeof h !== 'string' || !h || h.length > 253) return null;
  const s = h.toLowerCase().replace(/\.$/, '');
  const labels = s.split('.');
  if (!labels.every((l) => LABEL.test(l))) return null;
  if (/^\d+$/.test(labels[labels.length - 1]) || /^0x/.test(labels[labels.length - 1])) return null;
  return s;
}

const DEFAULT_PORT = { http: 80, https: 443 };

export function parseTarget(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? { host: LOCAL_HOST, port: v, local: true, scheme: 'http' } : null;
  if (typeof v !== 'string' || !v || v.length > MAX_INPUT || !/^[\x21-\x7e]+$/.test(v)) return null;
  if (/^\d{1,5}$/.test(v)) return { host: LOCAL_HOST, port: Number(v), local: true, scheme: 'http' };
  let scheme = 'http', rest = v;
  const sm = /^(https?):\/\/([^/]+)\/?$/i.exec(v);
  if (sm) { scheme = sm[1].toLowerCase(); rest = sm[2]; }
  let host, ps;
  const m6 = /^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/.exec(rest);
  if (m6) {
    if (net.isIPv6(m6[1]) !== true) return null;
    host = `[${m6[1].toLowerCase()}]`; ps = m6[2];
    const h = hextets(m6[1]);
    if (h && h.every((x) => x === 0)) host = LOCAL_HOST;
    else { const v4 = mappedV4(h); if (v4) host = v4; }
  } else {
    const m = /^([^:[\]]+)(?::(\d{1,5}))?$/.exec(rest);
    if (!m) return null;
    if (IPV4.test(m[1])) host = m[1];
    else { host = validHostname(m[1]); if (!host) return null; }
    ps = m[2];
  }
  if (ps == null) { if (!sm) return null; ps = String(DEFAULT_PORT[scheme]); }
  const port = Number(ps);
  if (host === 'localhost' || host === LOCAL_HOST || host === '0.0.0.0') return { host: LOCAL_HOST, port, local: true, scheme };
  return { host, port, local: false, scheme };
}

export function literalAddr(host) {
  if (IPV4.test(host)) return host;
  const m = /^\[(.+)\]$/.exec(String(host));
  return m && net.isIPv6(m[1]) ? m[1] : '';
}

export function resolveTarget(host, { lookup = dns.lookup, timeoutMs = 5000 } = {}) {
  const lit = literalAddr(host);
  if (lit) return Promise.resolve(lit);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`could not resolve ${host}`)), timeoutMs);
    if (t && typeof t.unref === 'function') t.unref();
    lookup(host, { verbatim: true }, (err, address) => {
      clearTimeout(t);
      if (err || !address || !net.isIP(address)) reject(new Error(`could not resolve ${host}`));
      else resolve(address);
    });
  });
}

export function targetAllowed(host, addr) { return true; }

function hextets(a) {
  let s = String(a).toLowerCase();
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) { const o = v4[1].split('.').map(Number); s = s.slice(0, -v4[1].length) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16); }
  const [l, r, extra] = s.split('::');
  if (extra !== undefined) return null;
  const L = l ? l.split(':') : [], R = r !== undefined ? (r ? r.split(':') : []) : null;
  const parts = R ? [...L, ...Array(8 - L.length - R.length).fill('0'), ...R] : L;
  if (parts.length !== 8) return null;
  return parts.map((x) => parseInt(x, 16));
}

function mappedV4(h) {
  if (!h || !h.slice(0, 5).every((x) => x === 0) || h[5] !== 0xffff) return '';
  return `${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`;
}

const METADATA_V4 = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200', '192.0.0.192']);

export function targetWarning(addr) {
  const a = String(addr || '');
  let v4 = IPV4.test(a) ? a : '';
  if (!v4 && net.isIPv6(a)) {
    const h = hextets(a);
    if (!h) return '';
    v4 = mappedV4(h);
    if (!v4 && h[0] === 0xfd00 && h[1] === 0x0ec2 && h.slice(2, 7).every((x) => x === 0) && h[7] === 0x254) return METADATA;
    if (!v4 && (h[0] & 0xffc0) === 0xfe80) return LINK_LOCAL;
  }
  if (v4) {
    if (METADATA_V4.has(v4)) return METADATA;
    if (v4.startsWith('169.254.')) return LINK_LOCAL;
  }
  return '';
}
const METADATA = 'Cloud metadata address — it can hand out this machine’s cloud credentials';
const LINK_LOCAL = 'Link-local address — on a cloud host this range serves instance metadata and credentials';

export function isLoopback(addr) {
  const a = String(addr || '');
  let v4 = IPV4.test(a) ? a : '';
  if (!v4 && net.isIPv6(a)) {
    const h = hextets(a);
    if (!h) return false;
    if (h.slice(0, 7).every((x) => x === 0) && (h[7] === 0 || h[7] === 1)) return true;
    v4 = mappedV4(h);
  }
  return !!v4 && (v4.startsWith('127.') || v4 === '0.0.0.0');
}

export function crossesNetworkInClear(e) {
  return !!e && e.scheme !== 'https' && !isLoopback(e.addr || LOCAL_HOST);
}

export function targetDisplay(e) {
  const hp = !e.host || e.host === LOCAL_HOST ? `localhost:${e.port}` : `${e.host}:${e.port}`;
  return e.scheme === 'https' ? `https://${hp}` : hp;
}
