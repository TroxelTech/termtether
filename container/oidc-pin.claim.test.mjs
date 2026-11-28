import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = readFileSync(fileURLToPath(new URL('./termtether.mjs', import.meta.url)), 'utf8');
const m = SRC.match(/const mayPinTrustRoot = \([^)]*\) => [^;]+;/);
assert.ok(m, 'could not find mayPinTrustRoot in termtether.mjs — update this extractor if it was renamed');
const { mayPinTrustRoot } = new Function(m[0] + '\nreturn { mayPinTrustRoot };')();

test('claim: only an owner-authenticated login may establish the OIDC trust root — a background update/doctor may NOT establish the trust root', () => {
  assert.equal(mayPinTrustRoot({ ownerAuthenticated: false, optIn: false }), false);
  assert.equal(mayPinTrustRoot({}), false, 'absent flags must not be treated as permission');
});

test('an owner-authenticated login MAY establish it', () => {
  assert.equal(mayPinTrustRoot({ ownerAuthenticated: true, optIn: false }), true);
});

test('the automated-enroll escape hatch is explicit, never implicit', () => {
  assert.equal(mayPinTrustRoot({ ownerAuthenticated: false, optIn: true }), true);
});

test('login passes the owner-authenticated signal; update and doctor do not', () => {
  assert.match(SRC, /saveCred\(handle[\s\S]{0,1600}?ensureConfig\(false, \{ ownerAuthenticated: true[,} ]/,
    'login() must mark its ensureConfig call as owner-authenticated');
  assert.match(SRC, /saveCred\(pollHandle[\s\S]{0,1600}?ensureConfig\(false, \{ ownerAuthenticated: true[,} ]/,
    'enroll() must mark its ensureConfig call as owner-authenticated');
  assert.doesNotMatch(SRC, /dropKey\(env, 'TT_OIDC_ISSUER'\)/,
    'saveCred must not clear the OIDC pin before ensureConfig');
  assert.match(SRC, /keeping the previous OIDC pin/,
    'a failed ensureConfig after login must not restartProxy into tt_session');
  const others = [...SRC.matchAll(/ensureConfig\(([^)]*)\)/g)].map((x) => x[1].trim());
  const granting = others.filter((a) => /ownerAuthenticated:\s*true/.test(a));
  assert.equal(granting.length, 2, `login and enroll may claim owner-authentication, found ${granting.length}: ${JSON.stringify(others)}`);
  assert.ok(granting.some((a) => /verdict\.backfill/.test(a) && /acceptNewOidc/.test(a)), 'login keeps its own confirm flags');
  assert.ok(granting.some((a) => /claim\.backfill/.test(a) && /accept: false/.test(a)), 'enroll asks on the box instead of taking a flag');
});

test('the opt-in is read from TT_PIN_FROM_AUTHZ and parsed strictly', () => {
  assert.match(SRC, /TT_PIN_FROM_AUTHZ/, 'the escape hatch must be a named, greppable env var');
  const gate = SRC.match(/optIn: [^}]+\}/);
  assert.ok(gate && /\^\(1\|true\|yes\|on\)\$/.test(gate[0]), 'must accept only explicit truthy values, not any non-empty string');
});

test('the opt-in is reachable from the PROCESS env, not just relay.env', () => {
  const gate = SRC.match(/optIn: [^}]+\}/)[0];
  assert.match(gate, /process\.env\.TT_PIN_FROM_AUTHZ/, 'must consult process.env');
});

test('the opt-in is NEVER read from relay.env', () => {
  const gate = SRC.match(/optIn: [^}]+\}/)[0];
  assert.doesNotMatch(gate, /readEnv\(/, 'the gate must not consult relay.env');
  assert.doesNotMatch(SRC, /readEnv\('TT_PIN_FROM_AUTHZ'\)/, 'nor may anything else read the opt-in from relay.env');
});

test('the opt-in is ignored under the unattended auto-update', () => {
  const gate = SRC.match(/optIn: [^}]+\}/)[0];
  assert.match(gate, /optIn: !isUnattended\(process\.env\) && /);
});

test('a CHANGED issuer/aud is not authorised by mayPin alone', () => {
  assert.doesNotMatch(SRC, /curIss !== az\.oidc\.issuer\) \{ if \(mayPin\)/);
  assert.doesNotMatch(SRC, /curAud !== az\.oidc\.aud\) \{ if \(mayPin\)/);
  const block = SRC.slice(SRC.indexOf("const curIss = readEnv('TT_OIDC_ISSUER')"), SRC.indexOf("const curBind = readEnv('TT_OIDC_BIND_JWK')"));
  assert.match(block, /oidcTofu\.confirmChange\(rotated, opts\.oidcConfirm\)/, 'a change goes through the on-box confirmation');
  assert.match(SRC, /oidcConfirm: \{ accept: acceptNewOidc, ask \}/, 'login hands its flag and TTY ask to ensureConfig');
});

test('refusing to pin does not silently continue', () => {
  const refusals = SRC.match(/Refusing to (?:let a background|establish the trust root)[\s\S]{0,700}?(?:return;|writeFileSync)/g) || [];
  assert.equal(refusals.length, 2, `expected a refusal for the owner pin and one for the OIDC pin, got ${refusals.length}`);
  for (const r of refusals) assert.match(r, /return;$/, 'a refusal must stop, not fall through into the write');
});

test('a changed issuer/aud is refused (the mismatch refusal)', () => {
  assert.match(SRC, /REFUSING to adopt it/, 'the runtime-repoint guard must not be lost while changing the first-pin path');
  const warn = SRC.slice(SRC.indexOf('REFUSING to adopt it'), SRC.indexOf('REFUSING to adopt it') + 600);
  assert.match(warn, /possible control-plane compromise\./);
  assert.doesNotMatch(warn, /audit H\d/, 'the warning the owner reads must not name an internal audit id');
});

test('handle-bind JWK is filled if absent even on a background update', () => {
  assert.match(SRC, /TT_OIDC_BIND_JWK/, 'ensureConfig must write the bind public JWK');
  assert.match(SRC, /az\.oidc\.bindJwk/, 'the value comes from /__authz, not a hardcoded key');
  assert.match(SRC, /const fill = saasOidc\.bindFill\(BASE, wantBind\);\s*if \(fill\.fill\) pin\('TT_OIDC_BIND_JWK', fill\.value\);/);
  const absent = SRC.slice(SRC.indexOf('if (!curBind)'), SRC.indexOf("pin('TT_OIDC_BIND_JWK', fill.value)"));
  assert.ok(absent.length > 0 && !/mayPin/.test(absent), 'absent bind JWK is filled without a mayPin gate');
});

const g = SRC.match(/const TEST_IDP_HOST_RE = [\s\S]*?const mayPinIssuer = [^;]+;/);
assert.ok(g, 'could not find the issuer guard in termtether.mjs — update this extractor if it was renamed');
const { isTestIdpIssuer, mayPinIssuer } = new Function(g[0] + '\nreturn { isTestIdpIssuer, mayPinIssuer };')();

test('a prod box refuses a test issuer EVEN under mayPin', () => {
  assert.equal(mayPinIssuer('https://id-test.termtether.dev', 'termtether.io'), false);
  assert.equal(mayPinIssuer('https://id-test.termtether.dev', 'qa.termtether.io'), false);
  assert.equal(mayPinIssuer('https://id-test.evil.example', 'termtether.io'), false);
});

test('a box on the test tier accepts its own issuer — the harness must still work', () => {
  assert.equal(mayPinIssuer('https://id.termtether.test', 'termtether.test'), true);
  assert.equal(mayPinIssuer('https://id.termtether.test', 'TermTether.TEST'), true, 'the base compare is case-insensitive');
  assert.equal(mayPinIssuer('https://id-test.termtether.dev', 'termtether.test'), true, 'legacy shape, on the test base');
});

test('infra 2026-11-27: neither a dev nor a prod box pins ANY test issuer (prod, dev, test bases)', () => {
  const testIssuers = ['https://id.termtether.test', 'https://termtether.test', 'https://a.b.termtether.test/x',
    'https://ID.TERMTETHER.TEST', 'https://id.termtether.test./', 'https://id-test.termtether.dev', 'https://id-test.termtether.io'];
  for (const iss of testIssuers) {
    assert.equal(isTestIdpIssuer(iss), true, iss);
    for (const base of ['termtether.io', 'termtether.dev', 'qa.termtether.io', 'sub.termtether.dev', 'test.termtether.dev', 'x.termtether.test', 'termtether.testing', '']) {
      assert.equal(mayPinIssuer(iss, base), false, `${iss} on ${base}`);
    }
  }
  for (const iss of ['https://termtether.test.evil.example', 'https://eviltermtether.test', 'https://termtether.testing', 'https://id.test.termtether.dev', 'https://id.termtether.dev', 'https://example-team.cloudflareaccess.com']) {
    assert.equal(isTestIdpIssuer(iss), false, iss);
  }
  assert.equal(mayPinIssuer('https://example-team.cloudflareaccess.com', 'termtether.io'), true);
  assert.equal(mayPinIssuer('https://example-team.cloudflareaccess.com', 'termtether.dev'), true);
});

test('the guard has no opinion on ordinary issuers, so it cannot fail an ordinary box closed', () => {
  for (const base of ['termtether.io', 'termtether.dev', 'qa.termtether.io', '']) {
    assert.equal(mayPinIssuer('https://example-team.cloudflareaccess.com', base), true, `real CF Access on ${base}`);
    assert.equal(mayPinIssuer('', base), true, 'an absent issuer is handled by the existing checks');
    assert.equal(mayPinIssuer('not a url', base), true);
  }
});

test('only the id-test host shape is treated as a test issuer', () => {
  assert.equal(isTestIdpIssuer('https://id-test.termtether.dev'), true);
  assert.equal(isTestIdpIssuer('https://ID-TEST.termtether.dev/x'), true, 'hostnames are case-insensitive');
  assert.equal(isTestIdpIssuer('https://id.termtether.dev'), false, 'the real id host is not the test one');
  assert.equal(isTestIdpIssuer('https://myid-test.termtether.dev'), false, 'the label must START with id-test');
  assert.equal(isTestIdpIssuer('https://example-team.cloudflareaccess.com'), false);
  assert.equal(isTestIdpIssuer('https://evil.example/?x=id-test.termtether.dev'), false);
  assert.equal(isTestIdpIssuer('https://evil.example/id-test.termtether.dev'), false);
  assert.equal(isTestIdpIssuer(null), false);
  assert.equal(isTestIdpIssuer('id-test.termtether.dev'), false, 'a bare host is not a URL and is left to the existing checks');
});

test('the refusal runs BEFORE any pin is collected, and returns', () => {
  const block = SRC.slice(SRC.indexOf("const curIss = readEnv('TT_OIDC_ISSUER')"));
  const guard = block.indexOf('mayPinIssuer(az.oidc.issuer, BASE)');
  const firstPin = block.indexOf("pin('TT_OIDC_ISSUER'");
  const mayPinUse = block.indexOf('needsFirstPin && !mayPin');
  assert.ok(guard > 0, 'the guard must be inside the pin block');
  assert.ok(guard < firstPin, 'nothing may be pinned before the issuer is judged');
  assert.ok(guard < mayPinUse, 'and it must be checked before mayPin can authorise an overwrite');
  const refusal = block.slice(guard, firstPin);
  assert.match(refusal, /return;/, 'a refusal must stop, not fall through into the write');
  assert.match(refusal, /REFUSING to pin it/, 'and must say so where the owner can see it');
});

test('the guard is judged against the box\'s OWN base, never a value from /__authz', () => {
  const block = SRC.slice(SRC.indexOf("const curIss = readEnv('TT_OIDC_ISSUER')"));
  const call = /mayPinIssuer\(([^)]*)\)/.exec(block);
  assert.ok(call, 'the guard must be called with explicit arguments');
  assert.equal(call[1].trim(), 'az.oidc.issuer, BASE');
  assert.doesNotMatch(call[1], /az\.(?!oidc\.issuer)/, 'the apex must not come from /__authz');
});


test('handle-bind JWK is CLEARED when /__authz withdraws bindJwk — but only on an owner-authenticated run', () => {
  const block = SRC.slice(SRC.indexOf("const curBind = readEnv('TT_OIDC_BIND_JWK')"));
  const end = block.indexOf('if (mismatch)');
  assert.ok(end > 0, 'bind block must precede the issuer/aud mismatch refusal');
  const bind = block.slice(0, end);
  assert.match(bind, /else if \(curBind\) \{\s*if \(mayPin && await bindMoveOk\('off'\)\) drop\('TT_OIDC_BIND_JWK'\);\s*else if \(!mayPin\) keptBind = true;/,
    'absent/blank wantBind with a pinned curBind drops TT_OIDC_BIND_JWK only under mayPin, and only after the on-box confirmation');
  assert.doesNotMatch(bind, /else if \(curBind\) \{\s*drop\('TT_OIDC_BIND_JWK'\);/, 'the ungated clear is gone');
  assert.doesNotMatch(bind, /else if \(curBind\) \{\s*if \(mayPin\) drop\('TT_OIDC_BIND_JWK'\);/,
    'mayPin alone must not clear: a login still has to confirm');
  assert.match(bind, /cleared TT_OIDC_BIND_JWK — handle-bind is OFF: a sign-in token minted for another box is now accepted here/,
    'the clear must say what it switched off, where the operator can see it');
  assert.match(bind, /treat this as a possible control-plane compromise/,
    'and that an unintended clear is a compromise signal');
  const kept = bind.slice(bind.indexOf('if (keptBind)'));
  assert.ok(bind.indexOf('if (keptBind)') > 0, 'a kept pin is reported');
  assert.match(kept, /KEEPING the pinned TT_OIDC_BIND_JWK/, 'the keep must say so');
  assert.match(kept, /login \$\{handle\}\\`? on this box to clear it/, 'and how the owner clears it on purpose');
  assert.match(bind, /NOT confirmed on this box, so the pinned TT_OIDC_BIND_JWK is KEPT/,
    'an unconfirmed login keeps the pin');
  assert.match(bind, /--accept-bind-change/, 'and says how to confirm the clear or the rotation');
  assert.match(bind, /if \(!curBind\) \{[\s\S]*?bindFill\(BASE, wantBind\)[\s\S]*?if \(fill\.fill\) pin\('TT_OIDC_BIND_JWK', fill\.value\);/);
  assert.match(bind, /curBind !== wantBind\) \{ if \(mayPin && await bindMoveOk\('rotate'\)\) pin\('TT_OIDC_BIND_JWK', wantBind\); else if \(!mayPin\) refusedBind = true;/);
});

test('only the FILL of the handle-bind key skips mayPin; a change or a clear of a pinned key needs it', () => {
  const at = SRC.indexOf("const curBind = readEnv('TT_OIDC_BIND_JWK')");
  const bind = SRC.slice(at, SRC.indexOf('if (mismatch)', at));
  assert.match(bind, /if \(!curBind\) \{[\s\S]*?if \(fill\.fill\) pin\('TT_OIDC_BIND_JWK', fill\.value\);/, 'fill-if-absent is not gated on mayPin');
  const writes = [...bind.matchAll(/(?:pin|drop)\('TT_OIDC_BIND_JWK'[^;]*;/g)].map((m) => bind.slice(Math.max(0, m.index - 80), m.index));
  assert.equal(writes.length, 3, 'one fill, one rotate, one clear');
  assert.equal(writes.filter((w) => /mayPin && await bindMoveOk\('(rotate|off)'\)\) $/.test(w)).length, 2,
    'the rotate and the clear are both behind mayPin and the on-box confirmation');
  const fill = writes.find((w) => !/bindMoveOk/.test(w));
  assert.ok(fill && !/mayPin/.test(fill), 'the fill is not behind mayPin');
});

test('clear-when-empty uses the same atomic writeRelayEnv path as pins (unset, not a second writer)', () => {
  assert.match(SRC, /relayenv\.unset/,
    'writeRelayEnv must expose unset so a drop goes through the validated atomic writer');
  const wre = SRC.slice(SRC.indexOf('function writeRelayEnv'), SRC.indexOf('function writeRelayEnv') + 700);
  assert.match(wre, /mutate\(cur, \(env, k, v\) => relayenv\.set\(env, k, v\), \(env, k\) => relayenv\.unset\(env, k\)\)/,
    'writeRelayEnv must pass set and unset into mutate');
  const block = SRC.slice(SRC.indexOf("const curBind = readEnv('TT_OIDC_BIND_JWK')"));
  const write = block.slice(0, block.indexOf('if (mismatch)'));
  assert.match(write, /writeRelayEnv\(\(env, set, unset\)/,
    'the bind clear must share the pin write, not a side-channel writeFileSync');
  assert.match(write, /for \(const k of drops\) e = unset\(e, k\)/);
});

test('doctor surfaces hdn-bind on/off so a green doctor cannot hide a bind lockout', () => {
  assert.match(SRC, /function hdnBindReport\(/, 'doctor must have an hdn-bind reporter');
  assert.match(SRC, /hdn-bind: off/, 'off when TT_OIDC_BIND_JWK is absent');
  assert.match(SRC, /hdn-bind: on — raw Access JWTs are rejected; browser must present typ=tt-hdn from \/bridge2/,
    'on must name the rejection and the /bridge2 mint path');
  assert.match(SRC, /hdn-bind: ON but TT_OIDC_BIND_JWK is not a usable JWK/,
    'garbage pin must be called out — proxy bindRequired with a null key fails every login');
  const doctor = SRC.slice(SRC.indexOf("else if (cmd === 'doctor')"));
  assert.match(doctor, /checking handle-bind/);
  assert.match(doctor, /hdnBindReport\(\)/);
  assert.match(doctor, /if \(r\.degraded\) bad = true/);
});

test('TT_HDN_AUD follows a served /__authz oidc.hdnAud on every update; only a mayPin run clears it', () => {
  const block = SRC.slice(SRC.indexOf("const curHdnAud = readEnv('TT_HDN_AUD')"), SRC.indexOf('if (pins.length || drops.length)'));
  assert.ok(block.length > 0, 'ensureConfig reads the current TT_HDN_AUD');
  assert.match(block, /const wantHdnAud = String\(az\.oidc\.hdnAud \|\| ''\)\.trim\(\);/);
  assert.match(block, /if \(wantHdnAud\) \{ if \(curHdnAud !== wantHdnAud\) pin\('TT_HDN_AUD', wantHdnAud\); \}/, 'set when absent OR different — not gated on mayPin');
  assert.match(block, /else if \(curHdnAud\) \{\s*if \(mayPin\) drop\('TT_HDN_AUD'\);\s*else keptHdnAud = true;\s*\}/, 'the clear is behind mayPin');
  assert.equal((block.match(/drop\('TT_HDN_AUD'\)/g) || []).length, 1, 'no other clear');
});

test('proxy.mjs passes TT_HDN_AUD to the verifier, held live', () => {
  const proxy = readFileSync(fileURLToPath(new URL('./mobilebar/proxy.mjs', import.meta.url)), 'utf8');
  assert.match(proxy, /initial: String\(cfg\('TT_HDN_AUD', ''\)\)\.trim\(\),/, 'seeded from TT_HDN_AUD at start');
  assert.match(proxy, /source: cfgSource\('TT_HDN_AUD'\)\.source,/, 'an operator override is known to the holder');
  assert.match(proxy, /hdnAud: hdnAudLive\.get\(\),/, 'the verify call reads the CURRENT value on every token');
  assert.match(proxy, /onAuthzOidc: \(oidc\) => \{ if \(OIDC_ON\) hdnAudLive\.offer\(oidc\); \},/, 'each counted /__authz refresh offers oidc');
  assert.doesNotMatch(proxy, /const TT_HDN_AUD = /, 'no read-once copy left behind');
});

test('the proxy\'s guard module agrees with the CLI\'s on every case', async () => {
  const mod = await import('./mobilebar/test-issuer.mjs');
  const issuers = ['https://id.termtether.test', 'https://termtether.test', 'https://a.b.termtether.test/x', 'https://ID.TERMTETHER.TEST',
    'https://id.termtether.test./', 'https://id-test.termtether.dev', 'https://termtether.test.evil.example', 'https://eviltermtether.test',
    'https://termtether.testing', 'https://id.test.termtether.dev', 'https://example-team.cloudflareaccess.com', '', 'not a url', null];
  for (const iss of issuers) {
    assert.equal(mod.isTestIdpIssuer(iss), isTestIdpIssuer(iss), String(iss));
    for (const base of ['termtether.test', 'TermTether.TEST', 'termtether.io', 'termtether.dev', 'x.termtether.test', '']) {
      assert.equal(mod.mayPinIssuer(iss, base), mayPinIssuer(iss, base), `${iss} on ${base}`);
    }
  }
});

test('the proxy refuses a pinned test issuer when its own base is not termtether.test; the CLI checks the relay.env base', () => {
  const proxy = readFileSync(new URL('./mobilebar/proxy.mjs', import.meta.url), 'utf8');
  assert.match(proxy, /const TT_OIDC_ISSUER = testIssuer\.mayPinIssuer\(TT_OIDC_ISSUER_PINNED, RELAY_BASE\) \? TT_OIDC_ISSUER_PINNED : '';/);
  assert.match(proxy, /const OIDC_ON = !!\(TT_OIDC_ISSUER && /, 'OIDC is off when the issuer was refused');
  const block = SRC.slice(SRC.indexOf("const curIss = readEnv('TT_OIDC_ISSUER')"));
  assert.match(block, /const fileBase = readEnv\('RELAY_BASE_DOMAIN'\) \|\| BASE;/);
  assert.match(block, /if \(!mayPinIssuer\(az\.oidc\.issuer, BASE\) \|\| !mayPinIssuer\(az\.oidc\.issuer, fileBase\)\) \{/);
});
