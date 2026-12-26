import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import './scratch-home.mjs';
import { SAAS_OIDC } from './mobilebar/saas-oidc-pin.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'termtether.mjs');
const root = mkdtempSync(join(tmpdir(), 'tt-saas-oidc-'));
test.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* empty */ } });

const PROD = 'termtether.io';
const DEV = 'termtether.dev';
const ATTACK = 'https://attacker.example/oidc';
const ATTACK_AUD = 'attacker-aud';
const REFUSED = /\/__authz offered an OIDC issuer this (\S+) release does not bake — the offered issuer was refused\.[\s\S]*Nothing was written, and the proxy is not restarted onto it\./;
const BIND_MISS = /the served handle-bind key is not the key in this (\S+) release — TT_OIDC_BIND_JWK left unset\.[\s\S]*Bind stays off until a release whose baked key matches what is served\./;

const FAKEBIN = join(root, 'bin');
mkdirSync(FAKEBIN);
mkdirSync(join(root, 'no-tmux'));
for (const b of ['sudo', 'launchctl', 'tmux', 'journalctl', 'loginctl']) writeFileSync(join(FAKEBIN, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
writeFileSync(join(FAKEBIN, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const PRELOAD = join(root, 'mock-fetch.mjs');
writeFileSync(PRELOAD, `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url) => {
  const u = String(url);
  appendFileSync(process.env.MOCK_LOG, u + '\\n');
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o), json: async () => o });
  if (u.includes('/__device/start')) return json({ poll_id: 'p1', verification_uri: 'https://github.com/login/device', user_code: 'WDJB-MJHT', expires_in: 899, interval: 0.01 });
  if (u.includes('/__device/poll')) return json({ status: 'authorized', handle: 'h', credential: 'NEWCRED', superseded: 0, owner_email: 'owner@x.io' });
  const bind = 'MOCK_BIND' in process.env ? { bindJwk: process.env.MOCK_BIND } : {};
  if (u.includes('/__authz')) return json({ owner: 'email:owner@x.io', active: true, subs: [], oidc: { issuer: process.env.MOCK_ISS, aud: process.env.MOCK_AUD, ...bind } });
  return json({ error: 'mocked out' }, 503);
};
`);

let n = 0;
function box(text) {
  const cfg = join(root, 'cfg-' + (++n));
  mkdirSync(cfg, { recursive: true, mode: 0o700 });
  writeFileSync(join(cfg, 'relay.env'), text, { mode: 0o600 });
  return cfg;
}
function envText({ base = PROD, iss = '', aud = '', extra = '' } = {}) {
  return `RELAY_BASE_DOMAIN=${base}\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\nTT_OWNER=email:owner@x.io\n`
    + (iss ? `TT_OIDC_ISSUER=${iss}\n` : '') + (aud ? `TT_OIDC_AUD=${aud}\n` : '') + extra;
}
function run(cfg, argv, { iss = ATTACK, aud = ATTACK_AUD, env = {} } = {}) {
  const log = cfg + '.fetch.log';
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', PRELOAD, CLI, ...argv], {
    encoding: 'utf8',
    env: {
      ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'),
      TT_INSTALL_ROOT: join(root, 'no-install'), TT_SITE_ENV: '', RELAY_BASE_DOMAIN: '',
      NO_COLOR: '1', MOCK_LOG: log, MOCK_ISS: iss, MOCK_AUD: aud, TT_PIN_FROM_AUTHZ: '', TT_AUTO_UPDATE: '',
      TMUX: '', TMUX_TMPDIR: join(root, 'no-tmux'), PATH: FAKEBIN + ':' + process.env.PATH,
      XDG_RUNTIME_DIR: join(root, 'no-bus'), ...env,
    },
    timeout: 60000,
  });
  r.fetched = readFileSync(log, 'utf8');
  r.env = existsSync(join(cfg, 'relay.env')) ? readFileSync(join(cfg, 'relay.env'), 'utf8') : '';
  r.key = (k) => { const m = new RegExp(`^${k}=(.*)$`, 'm').exec(r.env); return m ? m[1] : null; };
  r.out = r.stdout + r.stderr;
  return r;
}
const login = (cfg, opts = {}) => run(cfg, ['login', 'h', ...(opts.flags || [])], opts);
const baked = (base) => ({ iss: SAAS_OIDC[base].issuer, aud: SAAS_OIDC[base].aud });
const withD = (jwk) => { const j = JSON.parse(jwk); j.d = 'not-a-scalar'; return JSON.stringify(j); };

function assertRefused(r, tier) {
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.stderr, REFUSED, r.out);
  assert.equal(REFUSED.exec(r.stderr)[1], tier);
  assert.match(r.stderr, /config after login failed: the offered OIDC issuer was refused/);
  assert.match(r.stderr, /proxy not restarted/);
  assert.doesNotMatch(r.stdout, /restarting the proxy/);
  assert.equal(r.out.includes(ATTACK), false, 'the refusal must not print the offered issuer');
  assert.equal(r.key('TT_OIDC_ISSUER'), null);
  assert.equal(r.key('TT_OIDC_AUD'), null);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), null);
}

test('a termtether.io login refuses a foreign issuer and writes nothing, even with --accept-new-oidc', () => {
  const plain = login(box(envText()));
  assertRefused(plain, PROD);
  const flagged = login(box(envText()), { flags: ['--accept-new-oidc'], env: { MOCK_BIND: SAAS_OIDC[PROD].bindJwk } });
  assertRefused(flagged, PROD);
});

test('a termtether.dev login refuses a foreign issuer the same way', () => {
  assertRefused(login(box(envText({ base: DEV }))), DEV);
});

test('a SaaS login refuses the other tier\'s audience, and a trailing slash on the issuer', () => {
  const dev = login(box(envText({ base: DEV })), baked(PROD));
  assert.notEqual(dev.status, 0);
  assert.match(dev.stderr, REFUSED);
  assert.equal(REFUSED.exec(dev.stderr)[1], DEV);
  assert.equal(dev.key('TT_OIDC_ISSUER'), null);
  assert.equal(dev.key('TT_OIDC_AUD'), null);
  const slash = login(box(envText()), { iss: SAAS_OIDC[PROD].issuer + '/', aud: SAAS_OIDC[PROD].aud });
  assert.equal(slash.key('TT_OIDC_ISSUER'), null, slash.out);
  assert.match(slash.stderr, REFUSED);
});

test('a termtether.io. login is still the prod bake: a foreign issuer is refused, the baked pair is pinned', () => {
  const refused = login(box(envText({ base: 'termtether.io.' })));
  assertRefused(refused, PROD);
  const ok = login(box(envText({ base: 'TermTether.IO.' })), { ...baked(PROD), env: { MOCK_BIND: SAAS_OIDC[PROD].bindJwk } });
  assert.match(ok.stdout, /restarting the proxy/, ok.out);
  assert.equal(ok.key('TT_OIDC_ISSUER'), SAAS_OIDC[PROD].issuer);
  assert.equal(ok.key('TT_OIDC_AUD'), SAAS_OIDC[PROD].aud);
  assert.equal(ok.key('TT_OIDC_BIND_JWK'), SAAS_OIDC[PROD].bindJwk);
});

test('a login with no pin writes the baked pair for that base, and the baked public bind key', () => {
  for (const base of [PROD, DEV]) {
    const r = login(box(envText({ base })), { ...baked(base), env: { MOCK_BIND: SAAS_OIDC[base].bindJwk } });
    assert.match(r.stdout, /pinned OIDC trust root at enroll/, r.out);
    assert.match(r.stdout, /restarting the proxy/);
    assert.doesNotMatch(r.stderr, /offered issuer was refused/);
    assert.equal(r.key('TT_OIDC_ISSUER'), SAAS_OIDC[base].issuer);
    assert.equal(r.key('TT_OIDC_AUD'), SAAS_OIDC[base].aud);
    assert.equal(r.key('TT_OIDC_BIND_JWK'), SAAS_OIDC[base].bindJwk, base);
  }
});

test('a SaaS login whose issuer is already pinned does not throw when only the audience is absent and foreign', () => {
  const cfg = box(envText({ iss: SAAS_OIDC[PROD].issuer }));
  const r = login(cfg);
  assert.match(r.stdout, /restarting the proxy/, r.out);
  assert.match(r.stderr, REFUSED);
  assert.equal(r.key('TT_OIDC_ISSUER'), SAAS_OIDC[PROD].issuer);
  assert.equal(r.key('TT_OIDC_AUD'), null);
  assert.equal(r.out.includes(ATTACK), false);
});

test('a background doctor does not establish a SaaS issuer, even when /__authz serves the bake', () => {
  const r = run(box(envText()), ['doctor'], { ...baked(PROD), env: { MOCK_BIND: SAAS_OIDC[PROD].bindJwk } });
  assert.match(r.out, /OIDC issuer\/aud are NOT pinned/);
  assert.equal(r.key('TT_OIDC_ISSUER'), null);
  assert.equal(r.key('TT_OIDC_AUD'), null);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), null, 'the bind migration waits until the issuer is pinned');
});

test('TT_PIN_FROM_AUTHZ=1 pins the baked SaaS pair and refuses a foreign one', () => {
  const ok = run(box(envText()), ['doctor'], { ...baked(PROD), env: { TT_PIN_FROM_AUTHZ: '1' } });
  assert.equal(ok.key('TT_OIDC_ISSUER'), SAAS_OIDC[PROD].issuer, ok.out);
  assert.equal(ok.key('TT_OIDC_AUD'), SAAS_OIDC[PROD].aud);
  const bad = run(box(envText({ base: DEV })), ['doctor'], { env: { TT_PIN_FROM_AUTHZ: '1', MOCK_BIND: SAAS_OIDC[DEV].bindJwk } });
  assert.match(bad.stderr, REFUSED);
  assert.equal(REFUSED.exec(bad.stderr)[1], DEV);
  assert.equal(bad.key('TT_OIDC_ISSUER'), null);
  assert.equal(bad.key('TT_OIDC_AUD'), null);
  assert.equal(bad.key('TT_OIDC_BIND_JWK'), SAAS_OIDC[DEV].bindJwk, 'a matching bind may still fill once the run is allowed to pin');
  assert.equal(bad.out.includes(ATTACK), false);
});

test('a self-host login still pins an unknown issuer, and so does a self-host doctor with TT_PIN_FROM_AUTHZ=1', () => {
  const r = login(box(envText({ base: 'selfhost.example' })));
  assert.doesNotMatch(r.stderr, /offered issuer was refused/);
  assert.equal(r.key('TT_OIDC_ISSUER'), ATTACK);
  assert.equal(r.key('TT_OIDC_AUD'), ATTACK_AUD);
  const doc = run(box(envText({ base: 'selfhost.example' })), ['doctor'], { env: { TT_PIN_FROM_AUTHZ: '1' } });
  assert.equal(doc.key('TT_OIDC_ISSUER'), ATTACK, doc.out);
  assert.equal(doc.key('TT_OIDC_AUD'), ATTACK_AUD);
});

test('on a SaaS base a foreign or empty bind key is not written, on doctor or on login', () => {
  const pinned = envText({ iss: SAAS_OIDC[PROD].issuer, aud: SAAS_OIDC[PROD].aud });
  const foreign = '{"kty":"EC","crv":"P-256","x":"foreign","y":"foreign","kid":"not-this-release"}';
  for (const argv of [['doctor'], ['login', 'h']]) {
    const r = run(box(pinned), argv, { ...baked(PROD), env: { MOCK_BIND: foreign } });
    assert.match(r.stderr, BIND_MISS, r.out);
    assert.equal(BIND_MISS.exec(r.stderr)[1], PROD);
    assert.equal(r.key('TT_OIDC_BIND_JWK'), null);
    assert.equal(r.out.includes(foreign), false, 'the refusal must not print the served JWK');
  }
  const empty = run(box(pinned), ['doctor'], { ...baked(PROD), env: { MOCK_BIND: '' } });
  assert.match(empty.stderr, BIND_MISS);
  assert.equal(empty.key('TT_OIDC_BIND_JWK'), null);
  const priv = run(box(pinned), ['doctor'], { ...baked(PROD), env: { MOCK_BIND: withD(SAAS_OIDC[PROD].bindJwk) } });
  assert.match(priv.stderr, BIND_MISS);
  assert.equal(priv.key('TT_OIDC_BIND_JWK'), null);
  assert.equal(priv.out.includes('not-a-scalar'), false);
});

test('a background doctor fills an absent SaaS bind key when the served public fields match the bake', () => {
  const pinned = envText({ base: DEV, iss: SAAS_OIDC[DEV].issuer, aud: SAAS_OIDC[DEV].aud });
  const j = JSON.parse(SAAS_OIDC[DEV].bindJwk);
  const reordered = JSON.stringify({ kid: j.kid, y: j.y, x: j.x, crv: j.crv, kty: j.kty, alg: 'ES256' });
  const r = run(box(pinned), ['doctor'], { ...baked(DEV), env: { MOCK_BIND: reordered } });
  assert.equal(r.key('TT_OIDC_BIND_JWK'), SAAS_OIDC[DEV].bindJwk, r.out);
  assert.doesNotMatch(r.out, /not the key in this/);
  assert.match(r.stdout, /pinned OIDC trust root at enroll/);
});

test('a SaaS login fills the baked bind key without --accept-bind-change', () => {
  const pinned = envText({ iss: SAAS_OIDC[PROD].issuer, aud: SAAS_OIDC[PROD].aud });
  const r = login(box(pinned), { ...baked(PROD), env: { MOCK_BIND: SAAS_OIDC[PROD].bindJwk } });
  assert.equal(r.key('TT_OIDC_BIND_JWK'), SAAS_OIDC[PROD].bindJwk, r.out);
  assert.doesNotMatch(r.out, /accept-bind-change|NOT confirmed/);
});

test('a pinned SaaS bind key is not replaced by the other tier\'s bake unless the box confirms', () => {
  const old = '{"kty":"EC","crv":"P-256","x":"old","y":"old","kid":"already"}';
  const pinned = envText({ iss: SAAS_OIDC[PROD].issuer, aud: SAAS_OIDC[PROD].aud, extra: `TT_OIDC_BIND_JWK=${old}\n` });
  const served = SAAS_OIDC[DEV].bindJwk;
  const doctor = run(box(pinned), ['doctor'], { ...baked(PROD), env: { MOCK_BIND: served } });
  assert.equal(doctor.key('TT_OIDC_BIND_JWK'), old);
  assert.match(doctor.stderr, /DIFFERENT handle-bind key/);
  const loginKept = login(box(pinned), { ...baked(PROD), env: { MOCK_BIND: served } });
  assert.equal(loginKept.key('TT_OIDC_BIND_JWK'), old);
  assert.match(loginKept.out, /NOT confirmed/);
  const loginYes = login(box(pinned), { ...baked(PROD), flags: ['--accept-bind-change'], env: { MOCK_BIND: served } });
  assert.equal(loginYes.key('TT_OIDC_BIND_JWK'), served, loginYes.out);
});

test('a self-host doctor still fills a key this release does not bake', () => {
  const foreign = '{"kty":"EC","crv":"P-256","x":"self","y":"host","kid":"local"}';
  const r = run(box(envText({ base: 'selfhost.example', iss: ATTACK, aud: ATTACK_AUD })), ['doctor'], { env: { MOCK_BIND: foreign } });
  assert.equal(r.key('TT_OIDC_BIND_JWK'), foreign, r.out);
  assert.doesNotMatch(r.out, /not the key in this/);
});
