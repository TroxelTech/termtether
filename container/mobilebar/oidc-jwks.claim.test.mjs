import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJwksCache, UNKNOWN_KID_MIN_MS, JWKS_STALE_MAX_MS } from './oidc-jwks.mjs';

const quiet = { log() {} };
const parse = (j) => new Map((j.keys || []).map((k) => [k.kid, { kid: k.kid }]));

function manualFetch() {
  const pending = [];
  const f = (url, opts) => new Promise((resolve, reject) => { pending.push({ url, opts, resolve, reject }); });
  f.pending = pending;
  f.ok = (i, keys) => pending[i].resolve({ ok: true, json: async () => ({ keys }) });
  f.fail = (i, status = 503) => pending[i].resolve({ ok: false, status, json: async () => ({}) });
  return f;
}

test('claim: a JWKS the box cannot refresh stops verifying after 24h — the age runs from the last SUCCESSFUL fetch; a newer set that expires logs again; the cap is a parameter', async () => {
  const HOUR = 3_600_000;
  let t = 0, ok = true;
  const fetchImpl = async () => (ok ? { ok: true, json: async () => ({ keys: [{ kid: 'k1' }] }) } : { ok: false, status: 503, json: async () => ({}) });
  const errors = [];
  const c = createJwksCache({ url: 'https://idp/certs', parse, fetchImpl, now: () => t, log: { log() {}, error: (l) => errors.push(l) } });
  await c.refresh();
  t = 20 * HOUR;
  await c.refresh();
  ok = false;
  t = 20 * HOUR + JWKS_STALE_MAX_MS - 1;
  assert.ok(c.keys().has('k1'));
  t += 1;
  assert.equal(c.keys().size, 0);
  ok = true; await c.refresh();
  ok = false; t += JWKS_STALE_MAX_MS;
  assert.equal(c.keys().size, 0);
  assert.equal(errors.length, 2, 'one line per expired key set');
  const short = createJwksCache({ url: 'https://idp/certs', parse, fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [{ kid: 'k1' }] }) }), now: () => t, log: quiet, maxStaleMs: HOUR });
  await short.refresh();
  t += HOUR;
  assert.equal(short.keys().size, 0, 'a log object without error() falls back to log()');
});

test('concurrent unknown-kid tokens start ONE fetch (single-flight)', async () => {
  const f = manualFetch();
  const c = createJwksCache({ url: 'https://idp/certs', parse, fetchImpl: f, log: quiet, now: () => 1_000_000 });
  const started = [];
  for (let i = 0; i < 50; i++) started.push(c.onUnknownKid());
  assert.equal(f.pending.length, 1);
  assert.deepEqual(started.filter(Boolean).length, 1);
  assert.ok(f.pending[0].opts.signal, 'the fetch has a timeout signal');
  const p = c.refresh();
  assert.equal(f.pending.length, 1);
  f.ok(0, [{ kid: 'k1' }]);
  assert.equal(await p, true);
  assert.ok(c.keys().has('k1'));
});

test('a FAILED fetch still advances the gate: an outage costs one unknown-kid fetch per minute', async () => {
  let t = 5_000_000;
  const f = manualFetch();
  const c = createJwksCache({ url: 'https://idp/certs', parse, fetchImpl: f, log: quiet, now: () => t });
  assert.equal(c.onUnknownKid(), true);
  f.fail(0);
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 20; i++) c.onUnknownKid();
  assert.equal(f.pending.length, 1);
  t += UNKNOWN_KID_MIN_MS - 1;
  assert.equal(c.onUnknownKid(), false);
  t += 1;
  assert.equal(c.onUnknownKid(), true);
  assert.equal(f.pending.length, 2);
  f.fail(1);
});

test('a thrown fetch (timeout, DNS) is a failure too, and a failure keeps the keys we had', async () => {
  let t = 0, mode = 'ok';
  const fetchImpl = async () => {
    if (mode === 'throw') throw new Error('The operation was aborted due to timeout');
    if (mode === 'empty') return { ok: true, json: async () => ({ keys: [] }) };
    return { ok: true, json: async () => ({ keys: [{ kid: 'k1' }] }) };
  };
  const lines = [];
  const c = createJwksCache({ url: 'https://idp/certs', parse, fetchImpl, log: { log: (...a) => lines.push(a.join(' ')) }, now: () => t });
  assert.equal(await c.refresh(), true);
  mode = 'throw'; t += UNKNOWN_KID_MIN_MS;
  assert.equal(await c.refresh(), false);
  mode = 'empty';
  assert.equal(await c.refresh(), false);
  assert.ok(c.keys().has('k1'), 'kept the last good keys');
  assert.equal(lines.length, 2);
  assert.match(lines.join('\n'), /JWKS refresh failed/);
});

test('no URL (OIDC off): never fetches', async () => {
  let n = 0;
  const c = createJwksCache({ url: '', parse, fetchImpl: async () => { n++; return { ok: true, json: async () => ({}) }; }, log: quiet });
  assert.equal(c.onUnknownKid(), false);
  assert.equal(await c.refresh(), false);
  assert.equal(n, 0);
  assert.equal(c.keys().size, 0);
});

for (const mode of ['throw', '503', 'empty']) {
  test(`${mode}: held keys verify while younger than 24h after a failed refresh, and none are served at the cap`, async () => {
    const T0 = 1_800_000_000_000, HOUR = 3_600_000;
    let t = T0, state = 'ok', fetches = 0;
    const fetchImpl = async () => {
      fetches++;
      if (state === 'throw') throw new Error('The operation was aborted due to timeout');
      if (state === '503') return { ok: false, status: 503, json: async () => ({}) };
      if (state === 'empty') return { ok: true, json: async () => ({ keys: [] }) };
      return { ok: true, json: async () => ({ keys: [{ kid: 'k1' }] }) };
    };
    const errors = [];
    const c = createJwksCache({ url: 'https://idp/certs', parse, fetchImpl, now: () => t, log: { log() {}, error: (l) => errors.push(l) } });
    assert.equal(await c.refresh(), true);
    state = mode;
    t = T0 + HOUR;
    assert.equal(await c.refresh(), false, 'the hourly reload fails');
    assert.ok(c.keys().has('k1'), 'a blip keeps the last good keys (unchanged)');
    t = T0 + JWKS_STALE_MAX_MS - 1;
    assert.ok(c.keys().has('k1'), 'just under 24h: still served');
    assert.deepEqual(errors, []);
    t = T0 + JWKS_STALE_MAX_MS;
    assert.equal(c.keys().size, 0, 'at 24h: no keys, so every identity is refused (master kept serving k1)');
    t += 5 * HOUR;
    assert.equal(c.keys().size, 0);
    assert.equal(errors.length, 1, 'logged ONCE per stale key set, not once per token');
    assert.match(errors[0], /\[termtether\/oidc\] !!! JWKS refresh failing and the held key set is 24h old \(cap 24h\)/);
    const before = fetches;
    state = 'ok';
    assert.equal(c.onUnknownKid(), true);
    await new Promise((r) => setImmediate(r));
    assert.equal(fetches, before + 1);
    assert.ok(c.keys().has('k1'), 'a successful refresh resets the age');
  });
}

test('proxy.mjs wiring: the OIDC JWKS goes through this cache — no second, ungated fetch path', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'proxy.mjs'), 'utf8');
  assert.match(src, /import \{ createJwksCache \} from '\.\/oidc-jwks\.mjs';/);
  assert.match(src, /createJwksCache\(\{ url: OIDC_ON \? TT_OIDC_JWKS_URL : ''/);
  assert.match(src, /onUnknownKid: \(\) => \{ oidcJwks\.onUnknownKid\(\); \}/);
  assert.doesNotMatch(src, /fetch\(TT_OIDC_JWKS_URL/);
});
