
const RESET_REASON = 'This box cannot reset your identity. Use Recover my identity on the web dashboard.';
const BASE_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/;

export function identityRecoveryUrl(relayBase) {
  const base = String(relayBase == null ? '' : relayBase).trim().toLowerCase();
  return BASE_RE.test(base) ? `https://${base}/dashboard/identity` : '';
}

export function resetReason(relayBase) {
  const url = identityRecoveryUrl(relayBase);
  return url ? `This box cannot reset your identity. Use Recover my identity on the web dashboard: ${url}` : RESET_REASON;
}
const INFRA_TIMEOUT_MS = 8000;

export function signalHostFrom(raw, relayBase) {
  const cfg = String(raw || '').trim();
  if (/^(off|none|0|false|no)$/i.test(cfg)) return '';
  const host = cfg || (relayBase ? `signal.${relayBase}` : '');
  return host.replace(/^(wss?|https?):\/\//, '').replace(/\/+$/, '');
}

function plainHost(host) {
  if (typeof host !== 'string') return '';
  const h = host.trim();
  if (!h || /[\s/]/.test(h)) return '';
  return h;
}

function plainHandle(handle) {
  if (typeof handle !== 'string') return '';
  const h = handle.trim();
  if (!h || /[\s/?#]/.test(h)) return '';
  return h;
}

export function createSocialClient({ fetch: doFetch, signalHost, cred, handle, timeoutMs = INFRA_TIMEOUT_MS }) {
  const host = plainHost(signalHost);
  const base = host ? `https://${host}` : '';
  const who = plainHandle(handle);

  function chainUrl(path) {
    const url = new URL(path, base + '/');
    url.searchParams.set('handle', who);
    return url.toString();
  }

  async function call(method, path, { body, session } = {}) {
    if (!base) return { ok: false, status: 0, reason: 'no-host' };
    if (!who) return { ok: false, status: 0, reason: 'no-handle' };
    const headers = { accept: 'application/json' };
    if (session != null) {
      if (typeof session !== 'string' || !session) return { ok: false, status: 0, reason: 'owner-login' };
      headers.authorization = `Bearer ${session}`;
    } else {
      if (typeof cred !== 'string' || !cred) return { ok: false, status: 0, reason: 'no-cred' };
      headers['x-tt-cred'] = cred;
    }
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await doFetch(chainUrl(path), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, status: 0, reason: 'network' };
    }
    const text = await res.text();
    let json = null;
    if (text) {
      try { json = JSON.parse(text); }
      catch { json = null; }
    }
    const fromJson = json && typeof json.reason === 'string' && json.reason ? json.reason : '';
    const reason = fromJson || (!res.ok && res.status ? 'http' : '');
    return { ok: res.ok, status: res.status, json, reason: reason || undefined };
  }

  return {
    getChain() { return call('GET', '/chain'); },
    append(lines) { return call('POST', '/chain/append', { body: { lines } }); },
    join(req, sig) { return call('POST', '/chain/join', { body: { req, sig } }); },
    pending() { return call('GET', '/chain/join'); },
    deny(fp) { return call('DELETE', `/chain/join/${encodeURIComponent(fp)}`); },
    reset(session, lines) { return call('POST', '/chain/reset', { body: { lines }, session }); },
  };
}

export { RESET_REASON, INFRA_TIMEOUT_MS };
