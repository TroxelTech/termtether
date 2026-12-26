import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../scratch-home.mjs';
import { startProxy, listeningSockets, proxySkipReason } from '../proxy-box-kit.mjs';
import { createCliBox } from '../cli-box-kit.mjs';
import { pinOptOutIgnored, pinOptOutIgnoredLine, pinMissingLine, pinSelfHostedLine, pinStartLines, pinDecision, parsePin, sha256Hex, matchPin, checkLive, pinEnabled, pinVerdict, MAX_HASHES_PER_PATH, tierForUpdateChannel, pinDocForBases, channelMatchesBase } from './bootstrap-pin.mjs';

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


test('pinEnabled: ON for every listed tier, qa included; an unknown base is self-hosted and OFF', () => {
  assert.equal(pinEnabled('termtether.dev', ''), true);
  assert.equal(pinEnabled('sub.termtether.dev', ''), true);
  assert.equal(pinEnabled('termtether.io', ''), true, 'Fork B: prod apex fail-closed by default');
  assert.equal(pinEnabled('qa.termtether.io', ''), true, 'qa is pinned like every base: dark, with no pin, it fails closed');
  assert.equal(pinEnabled('x.qa.termtether.io', ''), true);
  for (const b of ['example.com', 'tt.selfhosted.example', 'nottermtether.dev', 'termtether.dev.evil.test', 'nottermtether.io',
    'termtether.io.evil.test', 'sh.termtether.io', 'x.termtether.test', 'termtether.testing', '', null, undefined]) {
    assert.deepEqual(pinDecision(b, ''), { on: false, why: 'self-hosted', tier: 'self-hosted', owned: null }, JSON.stringify(b));
  }
  assert.equal(pinEnabled('tt.selfhosted.example', '1'), true, 'TT_BOOTSTRAP_PIN=1 still enforces on a self-hosted base');
  for (const b of ['termtether.io.', 'termtether.io:443', 'termtether.dev.', 'sub.termtether.dev:8443', 'qa.termtether.io.']) {
    assert.deepEqual([pinDecision(b, '').on, pinDecision(b, '').why], [true, 'default'], b);
    assert.equal(pinEnabled(b, '0'), true, `${b}: the opt-out is still refused`);
  }
  assert.equal(pinEnabled('termtether.test', ''), true, 'the test tier is pinned unless its relay.env opts out');
});

test('pinEnabled: 1 forces it on anywhere; 0 is honoured where the tier allows it, and nowhere that publishes pins', () => {
  assert.equal(pinEnabled('termtether.io', '1'), true);
  assert.equal(pinEnabled('termtether.io', 'yes'), true);
  assert.equal(pinEnabled('qa.termtether.io', '1'), true);
  for (const [b, v] of [['termtether.dev', '0'], ['termtether.dev', 'off'], ['termtether.io', '0'], ['sub.termtether.dev', 'no'], ['test.termtether.dev', '0']]) {
    assert.equal(pinEnabled(b, v), true, `${b} ${v}`);
  }
  assert.deepEqual(pinDecision('termtether.test', '0'), { on: false, why: 'opted-out', tier: 'test', owned: null });
  assert.equal(pinEnabled('TermTether.TEST', 'off'), false, 'case-insensitive base');
  assert.deepEqual(pinDecision('tt.selfhosted.example', '0'), { on: false, why: 'opted-out', tier: 'self-hosted', owned: null });
  assert.equal(pinEnabled('x.termtether.test', 'false'), false);
  assert.equal(pinEnabled('termtether.dev', '  '), true, 'blank is not an override');
  assert.equal(pinEnabled('termtether.io', 'maybe'), true, 'an unrecognised value is not an opt-out');
});

test('the proxy start lines: an unpinned self-hosted base, an opt-out, an ignored opt-out and a missing pin are said out loud', () => {
  const lines = (b, o = '', hasPin = false) => pinStartLines(pinDecision(b, o), b, o, hasPin);
  assert.deepEqual(lines('tt.selfhosted.example'), ['⚠ ' + pinSelfHostedLine('tt.selfhosted.example')]);
  assert.match(pinSelfHostedLine('tt.selfhosted.example'), /^bootstrap pinning is off for self-hosted base tt\.selfhosted\.example: /);
  assert.deepEqual(lines('termtether.io', '', true), [], 'prod with its pin: nothing to say');
  assert.deepEqual(lines('sub.termtether.dev', '', true), []);
  assert.deepEqual(lines('termtether.io', '0', true), [pinOptOutIgnoredLine('termtether.io')]);
  assert.deepEqual(lines('termtether.test', '0'), ['bootstrap pin OFF on termtether.test: TT_BOOTSTRAP_PIN=0 is set, so this box does not check the bootstrap it is served']);
  assert.deepEqual(lines('qa.termtether.io'), ['no bootstrap pin for qa.termtether.io in this agent: every new peer is refused until a pin for this base is published']);
  assert.deepEqual(lines('termtether.test'), ['no bootstrap pin for termtether.test in this agent: every new peer is refused until a pin for this base is published, or TT_BOOTSTRAP_PIN=0 is set in relay.env to run unpinned']);
  assert.deepEqual(lines('tt.selfhosted.example', '1'), [pinMissingLine('tt.selfhosted.example')], 'forced on with no pin: fails closed, says so');
});

const PUSH = randomBytes(24).toString('hex');
const READY = /\[termtether\/control-socket\] listening on /;
const AGENT_RAW = JSON.parse(readFileSync(fileURLToPath(new URL('./bootstrap-pin.json', import.meta.url)), 'utf8'));
const agentHashes = (base, path = '/') => (AGENT_RAW.tiers[base]?.files.find((f) => f.path === path)?.sha256) || [];

async function pinCheck(t, { relayEnv, env = {}, files = {}, ask = [] }) {
  if (process.platform !== 'linux') { t.skip('finds the proxy\'s port in /proc'); return null; }
  const why = proxySkipReason();
  if (why) { t.skip(why); return null; }
  const p = startProxy({ relayEnv, files, env: { PUSH_TOKEN: PUSH, ...env } });
  t.after(() => p.stop());
  await p.waitFor(READY);
  const [{ port }] = listeningSockets(p.pid).tcp;
  const q = ask.map((f) => 'f=' + encodeURIComponent(f)).join('&');
  const r = await fetch(`http://127.0.0.1:${port}/__termtether/pin-check?${q}`, { headers: { 'x-termtether-token': PUSH }, signal: AbortSignal.timeout(10000) });
  assert.equal(r.status, 200, await r.clone().text());
  return { answer: await r.json(), out: p.output() };
}

test('the proxy and doctor take their answer from pinDecision, TT_CHANNEL included, wherever it is set', async (t) => {
  const kit = createCliBox({ prefix: 'tt-boot-pin-' });
  t.after(kit.cleanup);
  const INSTALL = fileURLToPath(new URL('..', import.meta.url));
  const doctorPinLines = (relayEnv, env = {}) => {
    const r = kit.run(kit.box(relayEnv), ['doctor', '--json'], { env: { TT_INSTALL_ROOT: INSTALL, ...env } });
    const c = JSON.parse(r.stdout).checks.find((x) => x.name === 'bootstrap-pin');
    assert.ok(c, r.stdout + r.stderr);
    return c.detail;
  };
  const siteEnv = join(kit.root, 'site.env');
  writeFileSync(siteEnv, 'TT_CHANNEL=https://get.termtether.io/dev\n');
  const PROD = 'RELAY_BASE_DOMAIN=termtether.io\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\nTT_OWNER=email:owner@x.io\n';
  const NOT_OURS = /not enforced — TT_CHANNEL is for termtether\.dev but RELAY_BASE is termtether\.io/;
  for (const [where, relayEnv, env] of [
    ['no channel', PROD, {}],
    ['a dev channel in relay.env', PROD + 'TT_CHANNEL=https://get.termtether.io/dev\n', {}],
    ['a dev channel in site.env', PROD, { TT_SITE_ENV: siteEnv }],
  ]) {
    const proxy = await pinCheck(t, { relayEnv, env });
    if (!proxy) return;
    const doc = doctorPinLines(relayEnv, env);
    const devChannel = where !== 'no channel';
    assert.equal(proxy.answer.enforced, !devChannel, `${where}: the proxy ${devChannel ? 'does not enforce' : 'enforces'} prod's pins`);
    if (devChannel) assert.match(doc, NOT_OURS, `${where}: doctor says the same:\n${doc}`);
    else assert.doesNotMatch(doc, NOT_OURS, `${where}:\n${doc}`);
  }
});

test('the proxy takes its EFFECTIVE pin from selectPin: an accepted pin set for its tier, else the agent floor', async (t) => {
  const PROD = 'RELAY_BASE_DOMAIN=termtether.io\n';
  const floor = agentHashes('termtether.io');
  assert.ok(floor.length, 'this agent pins termtether.io');
  const none = await pinCheck(t, { relayEnv: PROD, ask: [`/ ${floor[0]}`] });
  if (!none) return;
  assert.deepEqual([none.answer.enforced, none.answer.source, none.answer.seq], [true, 'agent', 0]);
  assert.equal(none.answer.files[0].state, 'pinned', 'the agent floor\'s own hash is accepted');

  const forged = JSON.stringify({ doc: JSON.stringify({ v: 1, kid: 'source-signing', tier: 'termtether.io', seq: 9e12, issued: new Date().toISOString(),
    files: [{ path: '/', sha256: ['f'.repeat(64)] }] }), sig: Buffer.alloc(64, 1).toString('base64') });
  const bad = await pinCheck(t, { relayEnv: PROD, files: { 'pinset.json': forged }, ask: [`/ ${'f'.repeat(64)}`, `/ ${floor[0]}`] });
  assert.equal(bad.answer.source, 'agent', bad.out);
  assert.deepEqual(bad.answer.files.map((f) => f.state), ['unpinned', 'pinned'], 'the forged hash is not accepted; the floor is');

  const FIXTURE = fileURLToPath(new URL('../../test/fixtures/pinset-termtether.io-2026-12-04.json', import.meta.url));
  if (!existsSync(FIXTURE)) { t.diagnostic('signed pin set fixture absent: the accepted-set half is not run in this tree'); return; }
  const signed = readFileSync(FIXTURE, 'utf8');
  const set = JSON.parse(JSON.parse(signed).doc);
  const setHashes = set.files.find((f) => f.path === '/').sha256;
  const ask = [...new Set([...setHashes, ...floor])].map((h) => `/ ${h}`);
  const on = await pinCheck(t, { relayEnv: PROD, files: { 'pinset.json': signed }, ask });
  assert.deepEqual([on.answer.source, on.answer.seq], ['pinset', set.seq], on.out);
  for (const f of on.answer.files) assert.equal(f.state, setHashes.includes(f.sha256) ? 'pinned' : 'unpinned', `${f.sha256}: the set, not the floor, decides`);
  const off = await pinCheck(t, { relayEnv: PROD, env: { TT_PINSET: '0' }, files: { 'pinset.json': signed }, ask });
  assert.equal(off.answer.source, 'agent');
  const other = await pinCheck(t, { relayEnv: 'RELAY_BASE_DOMAIN=termtether.dev\n', files: { 'pinset.json': signed } });
  assert.notEqual(other.answer.source, 'pinset', other.out);
});

async function liveCheck(t, { relayEnv, env = {}, files = {}, host = 'sh.termtether.io' }) {
  if (process.platform !== 'linux') { t.skip('runs the proxy as on a box'); return null; }
  const why = proxySkipReason();
  if (why) { t.skip(why); return null; }
  const p = startProxy({ relayEnv, files, env: { PUSH_TOKEN: PUSH, ...env }, servedBootstrap: 'not the bootstrap\n' });
  t.after(() => p.stop());
  const out = await p.waitFor(/\[termtether\/bootstrap-pin\] mismatch \(enforcing the [^)]*\) .*\n/);
  const line = /\[termtether\/bootstrap-pin\] mismatch \(enforcing the ([^)]*)\) (.*)\n/.exec(out);
  assert.ok(out.includes(`[mock-sh] GET ${host}/\n`), `it fetched the served bootstrap itself, from its own base's ${host}:\n${out}`);
  return { pin: line[1], wants: JSON.parse(line[2]).map((m) => [m.path, m.want]), out };
}

test('claim: the box judges the SERVED bootstrap against the effective pin — the agent floor, or an accepted pin set for its tier', async (t) => {
  const PROD = 'RELAY_BASE_DOMAIN=termtether.io\n';
  const floor = AGENT_RAW.tiers['termtether.io'].files.map((f) => [f.path, f.sha256]);
  const none = await liveCheck(t, { relayEnv: PROD });
  if (!none) return;
  assert.equal(none.pin, 'agent pin', none.out);
  assert.deepEqual(none.wants, floor, 'every agent-floor file, judged against its hashes');

  if (AGENT_RAW.tiers['termtether.dev']) {
    const dev = await liveCheck(t, { relayEnv: 'RELAY_BASE_DOMAIN=termtether.dev\n', host: 'sh.termtether.dev' });
    assert.equal(dev.pin, 'agent pin', dev.out);
    assert.deepEqual(dev.wants, AGENT_RAW.tiers['termtether.dev'].files.map((f) => [f.path, f.sha256]), 'the dev floor');
  }

  const FIXTURE = fileURLToPath(new URL('../../test/fixtures/pinset-termtether.io-2026-12-04.json', import.meta.url));
  if (!existsSync(FIXTURE)) { t.diagnostic('signed pin set fixture absent: the accepted-set half is not run in this tree'); return; }
  const signed = readFileSync(FIXTURE, 'utf8');
  const set = JSON.parse(JSON.parse(signed).doc);
  const on = await liveCheck(t, { relayEnv: PROD, files: { 'pinset.json': signed } });
  assert.equal(on.pin, `pinset pin seq=${set.seq}`, on.out);
  assert.deepEqual(on.wants, set.files.map((f) => [f.path, f.sha256]), 'judged against the pin set, not the floor');
  assert.notDeepEqual(on.wants, floor, 'the fixture differs from the floor, so this case can tell them apart');
  const off = await liveCheck(t, { relayEnv: PROD, env: { TT_PINSET: '0' }, files: { 'pinset.json': signed } });
  assert.equal(off.pin, 'agent pin', 'TT_PINSET=0: the floor again');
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
  assert.equal(tierForUpdateChannel('https://get.termtether.dev'), 'termtether.dev', 'the dev channel host');
  assert.equal(tierForUpdateChannel('https://get.termtether.dev/'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://get.termtether.dev/install/source.tgz'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://get.termtether.dev/dev'), null, 'no /dev prefix on the dev host');
  assert.equal(tierForUpdateChannel('https://dl.termtether.dev'), null, 'the channel never lived on dl');
  assert.equal(tierForUpdateChannel('https://get.termtether.io/qa'), 'qa.termtether.io');
  assert.equal(tierForUpdateChannel('https://get.termtether.io'), 'termtether.io');
  assert.equal(tierForUpdateChannel('https://get.termtether.io/install'), 'termtether.io');
  assert.equal(tierForUpdateChannel(''), null);
  assert.equal(tierForUpdateChannel('local:/srv/termtether'), null);
  assert.equal(tierForUpdateChannel('https://get.termtether.io/dev/install/source.tgz'), 'termtether.dev');
  assert.equal(tierForUpdateChannel('https://example.com/whatever'), null);
  assert.equal(tierForUpdateChannel('https://get.termtether.io.evil.test/dev'), null);
});

test('pinEnabled: a SaaS channel for another SaaS tier does not enforce', () => {
  const devCh = 'https://get.termtether.io/dev';
  assert.equal(pinEnabled('termtether.io', '', devCh), false,
    'dev-channel agent must not fail-closed against termtether.io merely by existing');
  assert.equal(pinDecision('termtether.io', '', devCh).why, 'channel');
  assert.equal(pinEnabled('termtether.dev', '', devCh), true, 'matching channel+base still enforces');
  assert.equal(pinEnabled('sub.termtether.dev', '', devCh), true, 'a dev subdomain on the dev channel stays enforced');
  assert.equal(pinEnabled('sub.termtether.dev', '', 'https://get.termtether.io'), false, 'prod channel does not enforce a dev host');
  assert.equal(pinEnabled('termtether.io', '', 'https://get.termtether.io'), true, 'prod channel on prod base');
  assert.equal(pinEnabled('qa.termtether.io', '', 'https://get.termtether.io/qa'), true, 'a matching qa channel enforces');
  assert.equal(pinEnabled('qa.termtether.io', '', 'https://get.termtether.io'), false, 'the prod channel on qa is a SaaS tier mismatch');
  assert.equal(pinEnabled('termtether.io', '1', devCh), true, 'explicit override still wins');
  assert.equal(pinEnabled('termtether.io', '', ''), true, 'no channel info keeps the default');
  assert.equal(pinEnabled('termtether.io', '', 'https://get.termtether.io.evil.test/dev'), true, 'a lookalike host must not disable the pin');
  for (const ch of [devCh, 'https://get.termtether.io', 'https://get.termtether.io/qa', 'https://get.termtether.dev']) {
    assert.equal(pinDecision('tt.selfhosted.example', '', ch).why, 'self-hosted', ch);
    assert.equal(pinEnabled('tt.selfhosted.example', '1', ch), true, ch);
  }
  assert.equal(channelMatchesBase('termtether.dev', 'sub.termtether.dev'), true);
  assert.equal(channelMatchesBase('termtether.io', 'sh.termtether.io'), false);
  assert.equal(channelMatchesBase('qa.termtether.io', 'x.qa.termtether.io'), true);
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
  assert.equal(pinOptOutIgnored('qa.termtether.io', '0'), true);
  assert.equal(pinOptOutIgnored('termtether.test', '0'), false, 'honoured there, so not ignored');
  assert.equal(pinOptOutIgnored('tt.selfhosted.example', '0'), false, 'honoured on a self-hosted base');
  assert.equal(pinOptOutIgnored('termtether.dev', ''), false, 'no opt-out asked');
  assert.equal(pinOptOutIgnored('termtether.dev', '1'), false);
  assert.equal(pinOptOutIgnoredLine('termtether.io'), 'TT_BOOTSTRAP_PIN=0 is ignored on termtether.io (the prod tier is pinned and does not allow turning it off)');
});
