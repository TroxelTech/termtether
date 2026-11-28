import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pinOptOutIgnored, pinOptOutIgnoredLine, parsePin, sha256Hex, matchPin, checkLive, pinEnabled, pinVerdict, MAX_HASHES_PER_PATH, tierForUpdateChannel, pinDocForBases, channelMatchesBase } from './bootstrap-pin.mjs';

const hex = (s) => createHash('sha256').update(s).digest('hex');
const tiered = (files, base = 'termtether.dev') => ({ tiers: { [base]: { files } } });

test('claim: the box refuses a peer when the served bootstrap is not in the signed hash set — parsePin rejects junk and keeps only path+64-hex hashes', () => {
  assert.equal(parsePin('nope', 'termtether.dev'), null);
  assert.equal(parsePin({}, 'termtether.dev'), null);
  const p = parsePin(tiered([
    { path: '/assets/bootstrap.js', sha256: [hex('a'), 'not-a-hash', hex('b')] },
    { path: 'relative', sha256: [hex('c')] },
    { path: '/', sha256: hex('d') },
  ]), 'termtether.dev');
  assert.equal(p.files.length, 2);
  assert.equal(p.files[0].sha256.length, 2);
  assert.ok(matchPin(p, '/assets/bootstrap.js', hex('a')));
  assert.ok(matchPin(p, '/assets/bootstrap.js', hex('b')));
  assert.ok(!matchPin(p, '/assets/bootstrap.js', hex('c')));
  assert.ok(matchPin(p, '/', hex('d')));
});

test('checkLive fail-closes on a mismatch and on fetch failure', async () => {
  const body = Buffer.from('tiny-bootstrap');
  const pin = parsePin(tiered([{ path: '/assets/bootstrap.js', sha256: [sha256Hex(body)] }]), 'termtether.dev');
  const okFetch = async (url) => {
    assert.match(String(url), /ttpin=/);
    return { ok: true, arrayBuffer: async () => body };
  };
  assert.equal((await checkLive(pin, 'https://sh.example', okFetch)).ok, true);

  const badFetch = async () => ({ ok: true, arrayBuffer: async () => Buffer.from('poison') });
  const r = await checkLive(pin, 'https://sh.example', badFetch);
  assert.equal(r.ok, false);
  assert.equal(r.mismatches.length, 1);

  await assert.rejects(() => checkLive(pin, 'https://sh.example', async () => ({ ok: false, status: 503 })));
});

test('dual-hash window: old and new both match', () => {
  const pin = parsePin(tiered([{ path: '/', sha256: [hex('new'), hex('old')] }]), 'termtether.dev');
  assert.ok(matchPin(pin, '/', hex('old')));
  assert.ok(matchPin(pin, '/', hex('new')));
});

test('optional path may 404 during a dual-hash cutover; a 200 must still match', async () => {
  const body = Buffer.from('boot');
  const pin = parsePin(tiered([
    { path: '/', sha256: [hex('idx')] },
    { path: '/assets/bootstrap.js', sha256: [sha256Hex(body)], optional: true },
  ]), 'termtether.dev');
  const fetch404 = async (url) => {
    if (String(url).includes('bootstrap.js')) return { ok: false, status: 404 };
    return { ok: true, arrayBuffer: async () => Buffer.from('idx') };
  };
  assert.equal((await checkLive(pin, 'https://sh.example', fetch404)).ok, true);
});


test('a box reads only its own tier — never another tier\'s bytes', () => {
  const raw = { tiers: {
    'termtether.dev': { files: [{ path: '/', sha256: [hex('dev-index')] }] },
    'termtether.io': { files: [{ path: '/', sha256: [hex('prod-index')] }] },
  } };
  const dev = parsePin(raw, 'termtether.dev');
  assert.ok(matchPin(dev, '/', hex('dev-index')));
  assert.ok(!matchPin(dev, '/', hex('prod-index')), 'a dev box must not accept prod bytes');
  const prod = parsePin(raw, 'termtether.io');
  assert.ok(matchPin(prod, '/', hex('prod-index')));
  assert.ok(!matchPin(prod, '/', hex('dev-index')));
});

test('a base with no entry yields no pin, so the caller fail-closes', () => {
  const raw = { tiers: { 'termtether.dev': { files: [{ path: '/', sha256: [hex('x')] }] } } };
  assert.equal(parsePin(raw, 'qa.termtether.io'), null, 'guessing another tier here would be the bug');
  assert.equal(parsePin(raw, ''), null);
});

test('more hashes than the window rejects the whole pin', () => {
  const three = [hex('1'), hex('2'), hex('3')];
  assert.equal(three.length > MAX_HASHES_PER_PATH, true);
  assert.equal(parsePin(tiered([{ path: '/', sha256: three }]), 'termtether.dev'), null,
    'a wider list is not a wider window — it is a file we do not trust');
});

test('the SHIPPED pin file is tier-keyed and within the window', () => {
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL('./bootstrap-pin.json', import.meta.url)), 'utf8'));
  assert.ok(raw.tiers && Object.keys(raw.tiers).length, 'must be keyed by tier base');
  for (const [base, tier] of Object.entries(raw.tiers)) {
    assert.ok(parsePin(raw, base), `${base} must parse`);
    for (const f of tier.files) {
      assert.ok(f.sha256.length <= MAX_HASHES_PER_PATH,
        `${base} ${f.path} lists ${f.sha256.length} hashes — history must not accumulate`);
    }
  }
});


test('pinEnabled: attested apexes on by default (dev + prod); qa and lookalikes off', () => {
  assert.equal(pinEnabled('termtether.dev', ''), true);
  assert.equal(pinEnabled('sub.termtether.dev', ''), true);
  assert.equal(pinEnabled('termtether.io', ''), true, 'Fork B: prod apex fail-closed by default');
  assert.equal(pinEnabled('qa.termtether.io', ''), false, 'qa stays opt-in');
  assert.equal(pinEnabled('', ''), false);
  assert.equal(pinEnabled('nottermtether.dev', ''), false);
  assert.equal(pinEnabled('termtether.dev.evil.test', ''), false);
  assert.equal(pinEnabled('nottermtether.io', ''), false);
  assert.equal(pinEnabled('termtether.io.evil.test', ''), false);
  assert.equal(pinEnabled('sh.termtether.io', ''), false, 'RELAY_BASE is the apex, not sh.');
});

test('pinEnabled: 1 forces it on anywhere; 0 turns it off ONLY on termtether.test', () => {
  assert.equal(pinEnabled('termtether.io', '1'), true);
  assert.equal(pinEnabled('termtether.io', 'yes'), true);
  assert.equal(pinEnabled('termtether.dev', '0'), true);
  assert.equal(pinEnabled('termtether.dev', 'off'), true);
  assert.equal(pinEnabled('termtether.io', '0'), true);
  assert.equal(pinEnabled('sub.termtether.dev', 'no'), true);
  assert.equal(pinEnabled('x.termtether.test', '1'), true);
  assert.equal(pinEnabled('termtether.test', '0'), false);
  assert.equal(pinEnabled('TermTether.TEST', 'off'), false, 'case-insensitive base');
  assert.equal(pinEnabled('termtether.test', ''), false, 'termtether.test is not an attested apex: off by default');
  assert.equal(pinEnabled('termtether.test', '1'), true);
  assert.equal(pinEnabled('test.termtether.dev', '0'), true, 'the old hosted name gets no opt-out');
  assert.equal(pinEnabled('termtether.dev', '  '), true, 'blank is not an override');
});

test('the proxy takes its answer from pinEnabled, not a second copy of the rule', () => {
  const proxy = readFileSync(fileURLToPath(new URL('./proxy.mjs', import.meta.url)), 'utf8');
  assert.match(proxy, /BOOTSTRAP_PIN_ON = bootPin\.pinEnabled\(/);
  assert.ok(
    /pinEnabled\(RELAY_BASE, cfg\('TT_BOOTSTRAP_PIN', ''\), cfg\('TT_CHANNEL'/.test(proxy),
    'proxy must pass TT_CHANNEL so a /dev update cannot enforce prod-apex pins',
  );
  assert.doesNotMatch(proxy, /const BOOTSTRAP_PIN_ON = \(\(\) => \{/, 'the inline rule must be gone');
  const cli = readFileSync(fileURLToPath(new URL('../termtether.mjs', import.meta.url)), 'utf8');
  assert.match(cli, /proxyCfg\('TT_CHANNEL'\)/, 'doctor must resolve TT_CHANNEL the way cfg() does');
  assert.match(cli, /proxyCfg\('TT_BOOTSTRAP_PIN'\)/, 'doctor must resolve the pin override the way cfg() does');
  assert.match(cli, /siteenv\.layeredCfg\(key/, 'that resolver is layeredCfg, not a second precedence');
  assert.match(cli, /channelMatchesBase\(owned, BASE\)/, 'the mismatch message must use the same tier set as pinEnabled');
});

test('the proxy takes its EFFECTIVE pin from selectPin, not from the JSON file directly', () => {
  const proxy = readFileSync(fileURLToPath(new URL('./proxy.mjs', import.meta.url)), 'utf8');
  const auth = readFileSync(fileURLToPath(new URL('./session-auth.mjs', import.meta.url)), 'utf8');
  const fn = proxy.slice(proxy.indexOf('async function assertBootstrapPin()'));
  const body = fn.slice(0, fn.indexOf('\n}\n') + 2);
  assert.match(body, /pinSet\.selectPin\(\{/, 'assertBootstrapPin must ask selectPin');
  assert.doesNotMatch(body, /bootstrap-pin\.json/, 'assertBootstrapPin must not re-read the agent file itself');
  assert.doesNotMatch(body, /bootPin\.parsePin\(/, 'assertBootstrapPin must not re-parse the pin itself');
  assert.doesNotMatch(body, /verifyPinset/, 'pin-set verification must not run per offer');
  assert.doesNotMatch(proxy, /adoptPinset\(\{ raw: j\.pinset, sig: j\.pinsetSig/, 'the courier left the root with the session-auth move');
  assert.match(auth, /adoptPinset\(\{ raw: j\.pinset, sig: j\.pinsetSig/, 'the courier is the /__authz poll');
});

test('pinVerdict: a mismatch needs opposite responses, so name which one', () => {
  assert.equal(pinVerdict({ allLiveMatch: true }), 'pass');
  assert.equal(pinVerdict({ allLiveMatch: true, publishedPinsLive: false }), 'pass', 'a passing box is passing');
  assert.equal(pinVerdict({ allLiveMatch: false, publishedPinsLive: true }), 'stale');
  assert.equal(pinVerdict({ allLiveMatch: false, publishedPinsLive: false }), 'unsigned');
  assert.equal(pinVerdict({ allLiveMatch: false, publishedPinsLive: null }), 'unknown');
  assert.equal(pinVerdict({ allLiveMatch: false }), 'unknown');
});


test('prod: the fat→tiny bridge is RETIRED and the window is back to {new, previous}', async () => {
  const FAT = '4f4a4f1166b640fd9725d72c8338922aa02985fddbe065faa32e7d6df0a6451a';
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL('./bootstrap-pin.json', import.meta.url)), 'utf8'));
  const pin = parsePin(raw, 'termtether.io');
  assert.ok(pin, 'prod tier must parse');
  assert.ok(!matchPin(pin, '/', FAT), 'the fat SPA must no longer be an accepted prod bootstrap');
  assert.ok(!matchPin(pin, '/assets/bootstrap.js', FAT), 'the fat SPA fallback must no longer be accepted');
  assert.ok(!matchPin(pin, '/', hex('poison')), 'unlisted hash must still fail');

  for (const f of raw.tiers['termtether.io'].files) {
    assert.ok(f.sha256.length <= MAX_HASHES_PER_PATH, `${f.path} must stay within the dual-hash window`);
    assert.ok(f.sha256.length >= 1, `${f.path} must pin at least the current build`);
    assert.equal(new Set(f.sha256).size, f.sha256.length, `${f.path} must not list one hash twice`);
    for (const h of f.sha256) assert.match(h, /^[0-9a-f]{64}$/, `${f.path} hashes must be lowercase sha256 hex`);
  }

  const mkFetch = (bodies) => async (url) => {
    const path = new URL(String(url)).pathname;
    const body = bodies[path];
    if (!body) return { ok: false, status: 404 };
    return { ok: true, arrayBuffer: async () => body };
  };
  const fatBuf = Buffer.from('FAT_LIVE_PLACEHOLDER');
  const tinyIdx = Buffer.from('TINY_INDEX_PLACEHOLDER');
  const tinyBoot = Buffer.from('TINY_BOOT_PLACEHOLDER');
  const fatH = sha256Hex(fatBuf);
  const idxH = sha256Hex(tinyIdx);
  const bootH = sha256Hex(tinyBoot);
  const bridge = parsePin(tiered([
    { path: '/', sha256: [idxH, fatH] },
    { path: '/assets/bootstrap.js', sha256: [bootH, fatH] },
  ], 'termtether.io'), 'termtether.io');

  assert.equal((await checkLive(bridge, 'https://sh.example', mkFetch({
    '/': fatBuf, '/assets/bootstrap.js': fatBuf,
  }))).ok, true, 'fat live at both paths must pass');

  assert.equal((await checkLive(bridge, 'https://sh.example', mkFetch({
    '/': tinyIdx, '/assets/bootstrap.js': tinyBoot,
  }))).ok, true, 'tiny post-cutover at both paths must pass');

  const bad = await checkLive(bridge, 'https://sh.example', mkFetch({
    '/': Buffer.from('poison'), '/assets/bootstrap.js': tinyBoot,
  }));
  assert.equal(bad.ok, false, 'mismatch on either path must fail-closed');
  assert.equal(bad.mismatches.length, 1);
  assert.equal(bad.mismatches[0].path, '/');
});


test('tierForUpdateChannel: SaaS CDN paths map to their relay base', () => {
  assert.equal(tierForUpdateChannel('https://get.termtether.io/dev'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://get.termtether.io/dev/'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://get.termtether.io/dev/install'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://dl.termtether.dev'), 'termtether.dev', 'Q72: the dev channel host');
  assert.equal(tierForUpdateChannel('https://dl.termtether.dev/'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://dl.termtether.dev/install/source.tgz'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://dl.termtether.dev/dev'), null, 'no /dev prefix on the dev host');
  assert.equal(tierForUpdateChannel('https://dl.termtether.io'), null);
  assert.equal(tierForUpdateChannel('https://get.termtether.io/qa'), 'qa.termtether.io');
  assert.equal(tierForUpdateChannel('https://get.termtether.io'), 'termtether.io');
  assert.equal(tierForUpdateChannel('https://get.termtether.io/install'), 'termtether.io');
  assert.equal(tierForUpdateChannel(''), null);
  assert.equal(tierForUpdateChannel('local:/srv/termtether'), null);
  assert.equal(tierForUpdateChannel('https://get.termtether.io/dev/install/source.tgz'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://example.com/whatever'), null);
  assert.equal(tierForUpdateChannel('https://get.termtether.io.evil.test/dev'), null);
});

test('pinEnabled: a /dev update channel does not enforce prod-apex pins', () => {
  const devCh = 'https://get.termtether.io/dev';
  assert.equal(pinEnabled('termtether.io', '', devCh), false,
    'dev-channel agent must not fail-closed against termtether.io merely by existing');
  assert.equal(pinEnabled('termtether.dev', '', devCh), true, 'matching channel+base still enforces');
  assert.equal(pinEnabled('sub.termtether.dev', '', devCh), true, 'a dev subdomain on the dev channel stays enforced');
  assert.equal(pinEnabled('sub.termtether.dev', '', 'https://get.termtether.io'), false, 'prod channel does not enforce a dev host');
  assert.equal(pinEnabled('termtether.io', '', 'https://get.termtether.io'), true, 'prod channel on prod base');
  assert.equal(pinEnabled('qa.termtether.io', '', 'https://get.termtether.io/qa'), false, 'a matching qa channel stays opt-in');
  assert.equal(pinEnabled('termtether.io', '1', devCh), true, 'explicit override still wins');
  assert.equal(pinEnabled('termtether.io', '', ''), true, 'no channel info keeps the default');
  assert.equal(pinEnabled('termtether.io', '', 'https://get.termtether.io.evil.test/dev'), true, 'a lookalike host must not disable the pin');
  assert.equal(channelMatchesBase('termtether.dev', 'sub.termtether.dev'), true);
  assert.equal(channelMatchesBase('termtether.io', 'sh.termtether.io'), false);
});

test('pinDocForBases: packaging keeps only the channel\'s tier', () => {
  const raw = {
    _comment: 'x',
    tiers: {
      'termtether.dev': { files: [{ path: '/', sha256: [hex('d')] }] },
      'termtether.io': { files: [{ path: '/', sha256: [hex('p')] }] },
    },
  };
  const devOnly = pinDocForBases(raw, ['termtether.dev']);
  assert.deepEqual(Object.keys(devOnly.tiers), ['termtether.dev']);
  assert.ok(parsePin(devOnly, 'termtether.dev'));
  assert.equal(parsePin(devOnly, 'termtether.io'), null, 'stripped tier is gone');
  const prodOnly = pinDocForBases(raw, ['termtether.io']);
  assert.deepEqual(Object.keys(prodOnly.tiers), ['termtether.io']);
  assert.equal(pinDocForBases(raw, ['qa.termtether.io']), null, 'no matching tier => nothing to ship');
});

test('an ignored opt-out is reported as such (doctor, proxy log, pin alarm), never as a bundle mismatch', () => {
  assert.equal(pinOptOutIgnored('termtether.dev', '0'), true);
  assert.equal(pinOptOutIgnored('termtether.io', 'off'), true);
  assert.equal(pinOptOutIgnored('termtether.test', '0'), false, 'honoured there, so not ignored');
  assert.equal(pinOptOutIgnored('termtether.dev', ''), false, 'no opt-out asked');
  assert.equal(pinOptOutIgnored('termtether.dev', '1'), false);
  assert.equal(pinOptOutIgnoredLine('termtether.io'), 'TT_BOOTSTRAP_PIN=0 is ignored on termtether.io (it is honoured only on termtether.test)');
  const proxy = readFileSync(new URL('./proxy.mjs', import.meta.url), 'utf8');
  assert.match(proxy, /if \(PIN_OPTOUT_IGNORED\) console\.error\('\[termtether\/pin\] ' \+ bootPin\.pinOptOutIgnoredLine\(RELAY_BASE\)\)/);
  assert.match(proxy, /note: PIN_OPTOUT_IGNORED \? bootPin\.pinOptOutIgnoredLine\(RELAY_BASE\) : ''/);
  const cli = readFileSync(new URL('../termtether.mjs', import.meta.url), 'utf8');
  assert.match(cli, /bootPin\.pinOptOutIgnored\(BASE, proxyCfg\('TT_BOOTSTRAP_PIN'\)\)/);
});
