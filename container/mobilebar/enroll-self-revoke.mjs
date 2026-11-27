
export const SELF_REVOKE_TIMEOUT_MS = 3000;

export async function selfRevokeMinted(authBase, { handle, cred } = {}, { timeoutMs = SELF_REVOKE_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const c = typeof cred === 'string' ? cred : '';
  const h = typeof handle === 'string' ? handle : '';
  const base = typeof authBase === 'string' ? authBase.replace(/\/$/, '') : '';
  if (!c || !h || !base || typeof fetchImpl !== 'function') return false;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`${base}/__device/self-revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-TT-Cred': c },
      body: JSON.stringify({ handle: h }),
      signal: ac.signal,
    });
    return !!r && r.status === 200;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
