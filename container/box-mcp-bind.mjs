import { defaultHttpPort, defaultProxyPort } from './box-mcp-path.mjs';

const HAS = (v) => v != null && String(v) !== '';

export function parseEnvFile(text) {
  const env = Object.create(null);
  const KEY_RE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;
  for (const line of String(text == null ? '' : text).split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const m = KEY_RE.exec(t);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) v = v.slice(1, -1);
    env[m[1]] = v;
  }
  return env;
}

export function layeredKey(key, env, site, fallback) {
  const e = env[key];
  const s = site[key];
  if (HAS(e) && e !== s) return String(e).trim();
  if (HAS(s)) return String(s).trim();
  if (HAS(e)) return String(e).trim();
  return fallback;
}

export function normalizeBind(bind) {
  const b = String(bind == null ? '' : bind).trim();
  if (b === '[::1]') return '::1';
  return b;
}

export function isLoopbackBind(bind) {
  const b = normalizeBind(bind);
  if (b === 'localhost' || b === '::1') return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(b);
  if (!m) return false;
  return m.slice(1).every((n) => Number(n) <= 255);
}

export function bindRefusal(bind) {
  const b = normalizeBind(bind);
  if (!b) return 'TT_BOX_MCP_BIND is empty; refusing to start';
  if (!isLoopbackBind(b)) return `TT_BOX_MCP_BIND ${b} is not a loopback address; refusing to start`;
  return '';
}

function parseListenPort(raw) {
  if (!HAS(raw)) return { error: 'empty' };
  const t = String(raw).trim();
  if (!/^\d+$/.test(t)) return { error: 'not a port' };
  const n = Number(t);
  if (!Number.isInteger(n) || n < 0 || n > 65535) return { error: 'not a port' };
  return { port: n };
}

export function proxyBaseForProduct(product, relayEnv = {}) {
  const raw = relayEnv.TT_LISTEN_PORT;
  let port;
  if (!HAS(raw)) {
    port = defaultProxyPort(product);
    if (port == null) return { base: '', error: `no TT_LISTEN_PORT in relay.env for ${product}; refusing to guess a proxy` };
  } else {
    const p = parseListenPort(raw);
    if (p.error || p.port < 1) return { base: '', error: `TT_LISTEN_PORT ${String(raw).trim()} in relay.env is not a port` };
    port = p.port;
  }
  return { base: `http://127.0.0.1:${port}`, error: '' };
}

export function resolveDaemonConfig({ product, env = {}, site = {}, relay = {} } = {}) {
  const bind = normalizeBind(layeredKey('TT_BOX_MCP_BIND', env, site, '127.0.0.1'));
  let error = bindRefusal(bind);
  let port = null;
  if (!error) {
    const chosen = layeredKey('TT_BOX_MCP_PORT', env, site, null);
    if (chosen == null) {
      port = defaultHttpPort(product);
      if (port == null) error = `TT_BOX_MCP_PORT is not set for ${product}; refusing to guess a port`;
    } else {
      const p = parseListenPort(chosen);
      if (p.error) error = `TT_BOX_MCP_PORT ${chosen} is not a port`;
      else port = p.port;
    }
  }
  const proxy = proxyBaseForProduct(product, relay);
  if (!error && proxy.error) error = proxy.error;
  return { product, bind: error ? bind : normalizeBind(bind), port, proxyBase: proxy.base, error };
}
