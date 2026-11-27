import { sha256Hex, matchPin } from './bootstrap-pin.mjs';

export const PROBE_TIMEOUT_MS = 5000;
export const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const COMMON = {
  'user-agent': BROWSER_UA,
  'accept-language': 'en-US,en;q=0.9',
  'sec-ch-ua': '"Chromium";v="140", "Not=A?Brand";v="24", "Google Chrome";v="140"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Linux"',
};

export function probeRequests(origin, path = '/', pin = null) {
  const o = String(origin).replace(/\/+$/, '');
  // SAFETY: Only a single-slash absolute path is probed, so a crafted path cannot become a protocol-relative URL to another host or carry control characters.
  const p = /^\/(?!\/)[\x21-\x7e]*$/.test(String(path || '')) ? path : '/';
  // SAFETY: Probe the real label and path the way a browser loads them, so an edge cannot single out the box's check and serve it different bytes.
  return [
    { pin: '/__ttfwd/', url: o + p, headers: { ...COMMON, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site', 'sec-fetch-user': '?1', 'upgrade-insecure-requests': '1' } },
    { pin: '/__ttfwd/fwd.js', url: o + '/__ttfwd/fwd.js', headers: { ...COMMON, accept: '*/*', 'sec-fetch-dest': 'script', 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'same-origin', referer: o + '/' } },
    { pin: '/__ttfwd/sw.js', url: o + '/__ttfwd/sw.js', headers: { ...COMMON, accept: '*/*', 'sec-fetch-dest': 'serviceworker', 'sec-fetch-mode': 'same-origin', 'sec-fetch-site': 'same-origin', 'service-worker': 'script', 'cache-control': 'max-age=0' } },
    ...(pinsShim(pin) ? [{ pin: SHIM, url: o + SHIM, headers: { ...COMMON, accept: '*/*', 'sec-fetch-dest': 'script', 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'same-origin', referer: o + p } }] : []),
  ];
}
const SHIM = '/__ttfwd/ws.js';
const pinsShim = (pin) => !!(pin && Array.isArray(pin.files) && pin.files.some((f) => f && f.path === SHIM));

export async function probeFwdPin(pin, origin, path, { fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  // SAFETY: No fwd pin means no forward: throw so the caller fails closed.
  if (!pin || !pin.files || !pin.files.length) throw new Error('no-pin');
  const signal = AbortSignal.timeout(timeoutMs);
  const reqs = probeRequests(origin, path, pin);
  const bufs = await Promise.all(reqs.map(async (r) => {
    // SAFETY: Redirects are errors, so the hashed bytes are the bytes at the probed origin and path, not wherever the edge points.
    const res = await fetchImpl(r.url, { headers: r.headers, redirect: 'error', cache: 'no-store', signal });
    // SAFETY: Only a 404 for the optional shim is tolerated, and then nothing is injected; any bytes that are served must match the pin.
    if (r.pin === SHIM && res.status === 404) { try { await res.body?.cancel?.(); } catch {} return null; }
    if (!res.ok) throw new Error(`http ${res.status} for ${r.pin}`);
    return Buffer.from(await res.arrayBuffer());
  }));
  const mismatches = [];
  reqs.forEach((r, i) => { if (bufs[i] === null) return; const hex = sha256Hex(bufs[i]); if (!matchPin(pin, r.pin, hex)) mismatches.push({ path: r.pin, got: hex, want: (pin.files.find((f) => f.path === r.pin) || {}).sha256 || [] }); });
  const shim = reqs.some((r) => r.pin === SHIM) ? { shim: bufs[reqs.findIndex((r) => r.pin === SHIM)] !== null } : {};
  return { ok: mismatches.length === 0, mismatches, ...shim };
}
