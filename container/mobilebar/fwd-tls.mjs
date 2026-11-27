import tls from 'node:tls';
import http from 'node:http';
import { literalAddr, LOCAL_HOST } from './fwd-target.mjs';

export const CERT_FP_RE = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;
export const PROBE_MS = 3000;

export function normalizeFp(v) {
  const hex = String(v || '').replace(/^sha-?256[/: ]?/i, '').replace(/:/g, '').toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) return '';
  return hex.match(/../g).join(':');
}

export function certName(host) {
  if (!host || host === LOCAL_HOST) return 'localhost';
  return literalAddr(host) ? '' : host;
}

const fail = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});

export function tlsVerdict(seen, target) {
  const fp = normalizeFp(seen && seen.fp);
  const pin = normalizeFp(target && target.pin);
  if (pin) {
    if (fp && fp === pin) return { ok: true, state: 'pinned', fp };
    return { ok: false, state: 'changed', fp, why: 'certificate changed', error: fail('ERR_FWD_CERT_CHANGED', 'the target\'s certificate changed since you trusted it — refused. If you expected that, trust the new one in HTTP Forwarding') };
  }
  if (!certName(target && target.host)) {
    return { ok: false, state: 'untrusted', fp, why: 'IP address', error: fail('ERR_FWD_CERT_NEEDS_PIN', 'an IP address cannot be checked by name — trust this target\'s certificate in HTTP Forwarding first') };
  }
  if (seen && seen.authorized) return { ok: true, state: 'verified', fp };
  const why = String((seen && seen.authorizationError) || 'not trusted');
  return { ok: false, state: 'untrusted', fp, why, error: fail('ERR_FWD_CERT_UNTRUSTED', `the target's certificate is not trusted (${why}) — trust it in HTTP Forwarding if this is your device`) };
}

function handshake(target, { ca, timeoutMs, connect = tls.connect }, cb) {
  const name = certName(target.host);
  let done = false;
  const s = connect({ host: target.addr, port: target.port, ...(name ? { servername: name } : {}), rejectUnauthorized: false, ALPNProtocols: ['http/1.1'], ...(ca ? { ca } : {}) });
  try { if (typeof s.disableRenegotiation === 'function') s.disableRenegotiation(); } catch {}
  const finish = (err, seen) => {
    if (done) return; done = true;
    s.setTimeout(0);
    if (err) { try { s.destroy(); } catch {} cb(err, null, seen); } else cb(null, s, seen);
  };
  s.setTimeout(timeoutMs, () => finish(new Error('timeout')));
  s.on('error', (e) => finish(e));
  s.once('secureConnect', () => {
    let fp = ''; try { fp = (s.getPeerCertificate() || {}).fingerprint256 || ''; } catch {}
    finish(null, { authorized: !!s.authorized, authorizationError: s.authorizationError ? String(s.authorizationError) : '', fp });
  });
}

export function tlsConnector(target, { ca, timeoutMs = 60000, connect, onVerdict = () => {} } = {}) {
  return (_opts, cb) => {
    handshake(target, { ca, timeoutMs, connect }, (err, s, seen) => {
      if (err) { cb(err); return; }
      const v = tlsVerdict(seen, target);
      try { onVerdict(v); } catch {}
      if (!v.ok) { try { s.destroy(); } catch {} cb(v.error); return; }
      cb(null, s);
    });
    return undefined;
  };
}

export function probeTls(target, { ca, timeoutMs = PROBE_MS, connect } = {}) {
  return new Promise((resolve) => {
    handshake(target, { ca, timeoutMs, connect }, (err, s, seen) => {
      if (err) { resolve({ tls: false }); return; }
      try { s.end(); s.destroy(); } catch {}
      resolve({ tls: true, seen });
    });
  });
}

const PLAIN_TO_TLS = /plain HTTP request was sent to HTTPS port|combination of host and port requires TLS|speaking plain HTTP to an SSL-enabled server|client sent an HTTP request to an HTTPS server/i;

export function saysHttpsPort(status, head) {
  return status === 400 && PLAIN_TO_TLS.test(String(head || ''));
}

export function mayBeHttpsPort(err) {
  const c = String((err && err.code) || '');
  return c === 'ECONNRESET' || c === 'EPIPE' || c.startsWith('HPE_') || /socket hang up/.test(String(err && err.message));
}

export async function probeTarget(e, { ca, timeoutMs = PROBE_MS, request = http.request, connect } = {}) {
  if (!e || !e.addr) return {};
  if (e.scheme === 'https') {
    const r = await probeTls(e, { ca, timeoutMs, connect });
    if (!r.tls) return { tls: { state: 'unreachable', fp: '' } };
    const v = tlsVerdict(r.seen, e);
    return { tls: { state: v.state, fp: v.fp, ...(v.why ? { why: v.why } : {}) } };
  }
  const suspicious = await new Promise((resolve) => {
    let settled = false;
    const done = (x) => { if (!settled) { settled = true; resolve(x); } };
    let req;
    try {
      req = request({ host: e.addr, port: e.port, method: 'GET', path: '/', headers: { host: `${certName(e.host) || e.host}:${e.port}`, 'accept-encoding': 'identity' }, timeout: timeoutMs }, (res) => {
        let head = '';
        res.on('data', (b) => { head += b.toString('latin1'); if (head.length > 2048) { done(saysHttpsPort(res.statusCode, head)); res.destroy(); } });
        res.on('end', () => done(saysHttpsPort(res.statusCode, head)));
        res.on('error', () => done(false));
      });
    } catch { done(false); return; }
    req.on('timeout', () => { req.destroy(); done(false); });
    req.on('error', (err) => done(mayBeHttpsPort(err)));
    req.end();
  });
  if (!suspicious) return {};
  const r = await probeTls(e, { ca, timeoutMs, connect });
  return r.tls ? { suggest: 'https' } : {};
}

export function createFwdHints({ max = 256 } = {}) {
  const m = new Map();
  return {
    get: (label) => m.get(label) || null,
    set(label, h) { if (!label) return; if (m.size >= max && !m.has(label)) m.delete(m.keys().next().value); m.set(label, { ...(m.get(label) || {}), ...h }); },
    clear: (label) => { m.delete(label); },
    report(info) {
      if (!info || !info.label) return;
      const h = {};
      if (info.tls) h.tls = { state: info.tls.state, fp: info.tls.fp || '', ...(info.tls.why ? { why: info.tls.why } : {}) };
      if (info.suggest) h.suggest = info.suggest;
      this.set(info.label, h);
    },
  };
}
