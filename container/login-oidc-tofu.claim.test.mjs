import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, cpSync, utimesSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { output } from './hostexec.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'termtether.mjs');
const root = mkdtempSync(join(tmpdir(), 'tt-login-oidc-'));
test.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* empty */ } });

const FAKEBIN = join(root, 'bin');
mkdirSync(FAKEBIN);
for (const b of ['sudo', 'launchctl', 'tmux', 'journalctl', 'loginctl']) writeFileSync(join(FAKEBIN, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
writeFileSync(join(FAKEBIN, 'systemctl'), `#!/bin/sh
for a in "$@"; do
  case "$a" in
    *ActiveEnterTimestamp*)
      if [ -n "$MOCK_PROXY_ACTIVE_ENTER" ]; then
        printf '%s\\n' "$MOCK_PROXY_ACTIVE_ENTER"
        exit 0
      fi
      ;;
  esac
done
exit 1
`, { mode: 0o755 });
const PRELOAD = join(root, 'mock-fetch.mjs');
writeFileSync(PRELOAD, `
import { appendFileSync } from 'node:fs';
// MOCK_TTY=1 makes the run look like the update's tmux pane (stdin/stdout are a TTY there; spawnSync's are pipes).
if (process.env.MOCK_TTY === '1') for (const s of [process.stdin, process.stdout]) Object.defineProperty(s, 'isTTY', { value: true, configurable: true });
// MOCK_OWNER (unset = the email owner) names the owner both the device poll and /__authz answer with.
const mockOwner = process.env.MOCK_OWNER || null;
globalThis.fetch = async (url) => {
  const u = String(url);
  appendFileSync(process.env.MOCK_LOG, u + '\\n');
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o), json: async () => o });
  if (u.includes('/__device/start')) return json({ poll_id: 'p1', verification_uri: 'https://github.com/login/device', user_code: 'WDJB-MJHT', expires_in: 899, interval: 0.01 });
  if (u.includes('/__device/poll')) return json({ status: 'authorized', handle: 'h', credential: 'NEWCRED', superseded: 0, owner: mockOwner, owner_email: mockOwner ? null : 'owner@x.io' });
  // MOCK_BIND unset = no bindJwk member at all; set (even to '') = served as that string.
  const bind = 'MOCK_BIND' in process.env ? { bindJwk: process.env.MOCK_BIND } : {};
  // MOCK_HDN_AUD: the same rule for oidc.hdnAud.
  const hdn = 'MOCK_HDN_AUD' in process.env ? { hdnAud: process.env.MOCK_HDN_AUD } : {};
  // a 200 whose body is not JSON. r.json() would quote it; getAuthz must not.
  if (u.includes('/__authz') && process.env.MOCK_AUTHZ_RAW != null) return { ok: true, status: 200, text: async () => process.env.MOCK_AUTHZ_RAW, json: async () => JSON.parse(process.env.MOCK_AUTHZ_RAW) };
  if (u.includes('/__authz')) return json({ owner: mockOwner || 'email:owner@x.io', active: true, subs: [], oidc: { issuer: process.env.MOCK_ISS, aud: process.env.MOCK_AUD, ...bind, ...hdn } });
  return json({ error: 'mocked out' }, 503);
};
`);

const A = 'https://a.cloudflareaccess.com', B = 'https://evil.example';
const AUD_A = 'aud-a', AUD_B = 'aud-b';
const pinned = ({ iss = A, aud = AUD_A, extra = '', base = 'termtether.io' } = {}) => `RELAY_BASE_DOMAIN=${base}\nTT_HANDLE=h\nTT_CONNECTOR_CRED=OLDCRED\n`
  + 'TT_OWNER=email:owner@x.io\n' + (iss ? `TT_OIDC_ISSUER=${iss}\n` : '') + (aud ? `TT_OIDC_AUD=${aud}\n` : '') + extra;

let n = 0;
function box(relayEnv) {
  const cfg = join(root, 'cfg-' + (++n));
  mkdirSync(cfg, { recursive: true, mode: 0o700 });
  writeFileSync(join(cfg, 'relay.env'), relayEnv, { mode: 0o600 });
  return cfg;
}
function run(cfg, argv, { iss = B, aud = AUD_A, env = {}, cli = CLI, input = '' } = {}) {
  const log = cfg + '.fetch.log';
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, ['--import', PRELOAD, cli, ...argv], {
    encoding: 'utf8', input,
    env: { ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'), TT_INSTALL_ROOT: join(root, 'no-install'), TT_SITE_ENV: '',
      NO_COLOR: '1', MOCK_LOG: log, MOCK_ISS: iss, MOCK_AUD: aud, TT_PIN_FROM_AUTHZ: '', TT_AUTO_UPDATE: '', TMUX: '', TMUX_TMPDIR: join(root, 'no-tmux'),
      MOCK_PROXY_ACTIVE_ENTER: `@${Math.floor(Date.now() / 1000) + 86400 * 365}`,
      PATH: FAKEBIN + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus'), ...env },
    timeout: 60000,
  });
  r.fetched = readFileSync(log, 'utf8');
  r.env = existsSync(join(cfg, 'relay.env')) ? readFileSync(join(cfg, 'relay.env'), 'utf8') : '';
  r.key = (k) => { const m = new RegExp(`^${k}=(.*)$`, 'm').exec(r.env); return m ? m[1] : null; };
  return r;
}
const login = (cfg, opts = {}) => run(cfg, ['login', 'h', ...(opts.flags || [])], opts);

test('claim: a changed OIDC issuer/aud from infra is refused unless confirmed on the box — login with the same owner refuses a changed OIDC issuer without on-box confirmation', () => {
  const cfg = box(pinned());
  const r = login(cfg, { iss: B });
  assert.notEqual(r.status, 0, 'a refused re-pin is a failed login');
  assert.doesNotMatch(r.stderr, /login REFUSED: TermTether's answer names a different owner/, 'the owner check passed (same owner)');
  assert.match(r.fetched, /__authz/, 'the refusal happens at the /__authz answer');
  assert.match(r.stderr, /login REFUSED to re-pin/);
  assert.ok(r.stderr.includes(A) && r.stderr.includes(B), `stderr names both issuers:\n${r.stderr}`);
  assert.match(r.stderr, /--accept-new-oidc/, 'and says how to confirm it on the box');
  assert.match(r.stderr, /keeping the previous OIDC pin; proxy not restarted/);
  assert.doesNotMatch(r.stdout, /restarting the proxy/, 'the proxy is never restarted onto anything');
  assert.equal(r.key('TT_OIDC_ISSUER'), A, 'relay.env keeps A');
  assert.equal(r.key('TT_OIDC_AUD'), AUD_A);
  assert.equal(r.key('TT_OWNER'), 'email:owner@x.io');
});

test('a changed aud alone is refused the same way', () => {
  const cfg = box(pinned());
  const r = login(cfg, { iss: A, aud: AUD_B });
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(AUD_A) && r.stderr.includes(AUD_B), r.stderr);
  assert.equal(r.key('TT_OIDC_AUD'), AUD_A);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

test('--accept-new-oidc is the on-box confirmation and re-pins both values', () => {
  const cfg = box(pinned());
  const r = login(cfg, { iss: B, aud: AUD_B, flags: ['--accept-new-oidc'] });
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.match(r.stdout, /pinned OIDC trust root at enroll/);
  assert.equal(r.key('TT_OIDC_ISSUER'), B);
  assert.equal(r.key('TT_OIDC_AUD'), AUD_B);
  assert.match(r.stdout, /restarting the proxy/);
});

test('the flag before the handle works too', () => {
  const cfg = box(pinned());
  const r = run(cfg, ['login', '--accept-new-oidc', 'h'], { iss: B });
  assert.match(r.fetched, /__device\/start\?handle=h\b/, 'the flag is not taken for the handle');
  assert.equal(r.key('TT_OIDC_ISSUER'), B, r.stderr);
});

test('--accept-new-owner alone does not confirm a new OIDC trust root', () => {
  const cfg = box(pinned());
  const r = login(cfg, { iss: B, flags: ['--accept-new-owner'] });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /login REFUSED to re-pin/);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

test('a same-issuer re-login needs no extra step', () => {
  const cfg = box(pinned());
  const r = login(cfg, { iss: A, aud: AUD_A });
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.doesNotMatch(r.stdout, /pinned OIDC trust root/, 'nothing to re-pin');
  assert.match(r.stdout, /restarting the proxy/);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

test('a refused change does not half-adopt: an absent aud is NOT filled from the same answer', () => {
  const cfg = box(pinned({ aud: '' }));
  const r = login(cfg, { iss: B, aud: AUD_B });
  assert.notEqual(r.status, 0);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
  assert.equal(r.key('TT_OIDC_AUD'), null, 'the aud of the refused trust root must not land');
});

test('first login on a self-host box with no OIDC pin still pins what infra says (trust on first use)', () => {
  const cfg = box(pinned({ iss: '', aud: '', base: 'selfhost.example' }));
  const r = login(cfg, { iss: A, aud: AUD_A });
  assert.doesNotMatch(r.stderr, /REFUSED/);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
  assert.equal(r.key('TT_OIDC_AUD'), AUD_A);
});


test('TT_PIN_FROM_AUTHZ=1 in relay.env only: a background run leaves the issuer unchanged', () => {
  const cfg = box(pinned({ extra: 'TT_PIN_FROM_AUTHZ=1\n' }));
  const r = run(cfg, ['doctor'], { iss: B });
  assert.match(r.stdout + r.stderr, /DIFFERENT from the pinned values — REFUSING to adopt it/);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

test('TT_PIN_FROM_AUTHZ=1 in the process env is a FIRST-pin escape hatch only; it never changes a pin', () => {
  const cfg = box(pinned());
  const r = run(cfg, ['doctor'], { iss: B, env: { TT_PIN_FROM_AUTHZ: '1' } });
  assert.match(r.stdout + r.stderr, /REFUSING to adopt it/);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

test('TT_PIN_FROM_AUTHZ=1 in relay.env does not let a background run establish a first pin either', () => {
  const cfg = box(pinned({ iss: '', aud: '', extra: 'TT_PIN_FROM_AUTHZ=1\n' }));
  const r = run(cfg, ['doctor'], { iss: A });
  assert.match(r.stdout + r.stderr, /OIDC issuer\/aud are NOT pinned/);
  assert.equal(r.key('TT_OIDC_ISSUER'), null);
});

test('...while the process-env escape hatch still does, for the headless enrol it exists for', () => {
  const cfg = box(pinned({ iss: '', aud: '', base: 'selfhost.example' }));
  const r = run(cfg, ['doctor'], { iss: A, env: { TT_PIN_FROM_AUTHZ: '1' } });
  assert.equal(r.key('TT_OIDC_ISSUER'), A, r.stdout + r.stderr);
  assert.equal(r.key('TT_OIDC_AUD'), AUD_A);
});

test('a refused change says the box is not serving and how to restart it on the kept trust root', () => {
  const cfg = box(pinned());
  const r = login(cfg, { iss: B });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /This box is NOT serving right now/, r.stderr);
  assert.match(r.stderr, /back on the kept trust root: {2}(systemctl --user restart \S+\.service|sudo launchctl kickstart -k \S+)/);
  assert.equal(r.key('TT_CONNECTOR_CRED'), 'NEWCRED', 'what the text says is true: the new credential is saved');
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

test('an issuer with a terminal escape is shown escaped in the refusal, and never pinned', () => {
  const cfg = box(pinned());
  const evil = `${B}\x1b[2K\r`;
  const r = login(cfg, { iss: evil });
  assert.notEqual(r.status, 0);
  assert.ok(!r.stderr.includes('\x1b'), JSON.stringify(r.stderr));
  assert.ok(r.stderr.includes(`offered:  "${B}\\u001b[2K"`), r.stderr);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

const LINK = { v: 1, github_id: 42, login: 'alice', token: 'gho_T', scope: 'read:user,user:email',
  emails: [{ email: 'owner@x.io', verified: true }] };
const linked = (relayEnv) => {
  const cfg = box(relayEnv);
  writeFileSync(join(cfg, 'github-owner.json'), JSON.stringify(LINK), { mode: 0o600 });
  return cfg;
};
const noOwner = (s) => s.replace(/^TT_OWNER=.*\n/m, '');

test('doctor on a linked box with no TT_OWNER prints the login hint and starts no sign-in', () => {
  const cfg = linked(noOwner(pinned()));
  const r = run(cfg, ['doctor'], { iss: A });
  assert.match(r.stdout, /config OK \(owner pinned by the GitHub link, github:42;/, r.stdout + r.stderr);
  assert.match(r.stdout, /OIDC owner: the linked GitHub account's verified emails — run `\S+ login h` to write the pin \(github:42\) as TT_OWNER/);
  assert.doesNotMatch(r.stdout, /owner needs \(re\)pinning|OIDC enabled but owner is/);
  assert.doesNotMatch(r.fetched, /__device/);
  assert.equal(r.key('TT_OWNER'), null, 'a background run writes no owner');
});

test('doctor on a linked box pinned to the link\'s github:<id> is OK as it is', () => {
  const cfg = linked(pinned().replace('TT_OWNER=email:owner@x.io', 'TT_OWNER=github:42'));
  const r = run(cfg, ['doctor'], { iss: A });
  assert.match(r.stdout, /OIDC owner: the linked GitHub account's verified emails \(pinned as github:42\)/, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /owner needs \(re\)pinning|OIDC enabled but owner is/);
});

test('an unlinked github:-pinned box still gets the email-owner warning', () => {
  const cfg = box(pinned().replace('TT_OWNER=email:owner@x.io', 'TT_OWNER=github:42'));
  const r = run(cfg, ['doctor'], { iss: A });
  assert.match(r.stdout, /OIDC enabled but owner is github:42/, r.stdout + r.stderr);
});

const jwk = () => JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }));
const KEY1 = jwk(), KEY2 = jwk();
const withBind = (k = KEY1) => pinned({ extra: `TT_OIDC_BIND_JWK=${k}\n` });
const KEPT = /served no handle-bind key — KEEPING the pinned TT_OIDC_BIND_JWK[\s\S]*replayed at this one,\n\s+so infra may not switch it off from a background run\.\n[\s\S]*run `\S+ login h` on this box to clear it/;

test('claim: a background run served a blank handle-bind key keeps the pinned key — and says why', () => {
  const cfg = box(withBind());
  const before = readFileSync(join(cfg, 'relay.env'), 'utf8');
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: '' } });
  assert.match(r.fetched, /__authz/, 'the run did read /__authz');
  assert.match(r.stdout + r.stderr, KEPT, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /cleared TT_OIDC_BIND_JWK/);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1, 'the pin is kept');
  assert.equal(r.env, before, 'relay.env is byte-identical');
  assert.match(r.stdout, /hdn-bind: on/, 'and doctor still reports the bind on');
});

test('a background run served NO bindJwk member at all keeps the pinned key too', () => {
  const cfg = box(withBind());
  const r = run(cfg, ['doctor'], { iss: A });
  assert.match(r.stdout + r.stderr, KEPT);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1);
});

test('a whitespace-only served key is blank, and is kept against the same way', () => {
  const cfg = box(withBind());
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: '  ' } });
  assert.match(r.stdout + r.stderr, KEPT);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1);
});

test('infra cannot move a pinned key in two background runs (blank, then a new key)', () => {
  const cfg = box(withBind());
  run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: '' } });
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY2 } });
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1, 'the blank run kept KEY1, so KEY2 is a change, which a background run may not make');
});

const REFUSED_BIND = /served a DIFFERENT handle-bind key — KEEPING the pinned TT_OIDC_BIND_JWK[\s\S]*A background run may not move it: the key decides which sign-in tokens count as minted for THIS box\.\n[\s\S]*deliberate rotation, run `\S+ login h` on this box/;
test('claim: a background run served a DIFFERENT handle-bind key keeps the pin and says how to rotate it', () => {
  const cfg = box(withBind());
  const before = readFileSync(join(cfg, 'relay.env'), 'utf8');
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY2 } });
  assert.match(r.stderr, REFUSED_BIND, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /served no handle-bind key/, 'not the blank-key warning');
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1);
  assert.equal(r.env, before, 'relay.env is byte-identical');
});

test('the owner\'s login adopts the rotated key, with no refusal', () => {
  const cfg = box(withBind());
  const r = login(cfg, { iss: A, aud: AUD_A, flags: ['--accept-bind-change'], env: { MOCK_BIND: KEY2 } });
  assert.doesNotMatch(r.stdout + r.stderr, /DIFFERENT handle-bind key/, r.stdout + r.stderr);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY2);
});

test('the same key served again, or a first fill on a self-host base, prints no refusal', () => {
  assert.doesNotMatch((r => r.stdout + r.stderr)(run(box(withBind()), ['doctor'], { iss: A, env: { MOCK_BIND: KEY1 } })), /DIFFERENT handle-bind key/);
  assert.doesNotMatch((r => r.stdout + r.stderr)(run(box(pinned({ base: 'selfhost.example' })), ['doctor'], { iss: A, env: { MOCK_BIND: KEY1 } })), /DIFFERENT handle-bind key/);
});

test('an owner-authenticated login served a blank key clears the pin (a rollback, one sign-in per box)', () => {
  const cfg = box(withBind());
  const r = login(cfg, { iss: A, aud: AUD_A, flags: ['--accept-bind-change'], env: { MOCK_BIND: '' } });
  assert.doesNotMatch(r.stderr, /REFUSED/, r.stderr);
  assert.match(r.stdout, /⚠ cleared TT_OIDC_BIND_JWK — handle-bind is OFF: a sign-in token minted for another box is now accepted here\.\n.*treat this as a possible control-plane compromise/, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /KEEPING the pinned TT_OIDC_BIND_JWK/);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), null, 'the key line is gone');
  assert.equal(r.key('TT_OIDC_ISSUER'), A, 'and nothing else moved');
});

const UNCONFIRMED_ROTATE = /asked a DIFFERENT handle-bind key — NOT confirmed on this box, so the pinned TT_OIDC_BIND_JWK is KEPT[\s\S]*--accept-bind-change/;
const UNCONFIRMED_OFF = /asked to turn handle-bind OFF \(served no key\) — NOT confirmed on this box, so the pinned TT_OIDC_BIND_JWK is KEPT[\s\S]*--accept-bind-change/;

test('claim: a non-TTY login does not adopt a rotated handle-bind key without --accept-bind-change', () => {
  const cfg = box(withBind());
  const r = login(cfg, { iss: A, aud: AUD_A, env: { MOCK_BIND: KEY2 } });
  assert.match(r.stdout + r.stderr, UNCONFIRMED_ROTATE, r.stdout + r.stderr);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1, 'the pin is kept');
  assert.match(r.stdout, /restarting the proxy/, 'the login continues; only the key change is refused');
  assert.doesNotMatch(r.stdout + r.stderr, /cleared TT_OIDC_BIND_JWK/);
});

test('claim: a non-TTY login served a blank key keeps the pin without --accept-bind-change', () => {
  const cfg = box(withBind());
  const r = login(cfg, { iss: A, aud: AUD_A, env: { MOCK_BIND: '' } });
  assert.match(r.stdout + r.stderr, UNCONFIRMED_OFF, r.stdout + r.stderr);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1);
  assert.doesNotMatch(r.stdout + r.stderr, /cleared TT_OIDC_BIND_JWK/);
});

test('claim: y on a TTY adopts a rotated handle-bind key; n keeps it', () => {
  const yes = login(box(withBind()), { iss: A, aud: AUD_A, env: { MOCK_BIND: KEY2, MOCK_TTY: '1' }, input: 'y\n' });
  assert.doesNotMatch(yes.stdout + yes.stderr, /NOT confirmed/, yes.stdout + yes.stderr);
  assert.equal(yes.key('TT_OIDC_BIND_JWK'), KEY2);
  const no = login(box(withBind()), { iss: A, aud: AUD_A, env: { MOCK_BIND: KEY2, MOCK_TTY: '1' }, input: 'n\n' });
  assert.match(no.stdout + no.stderr, UNCONFIRMED_ROTATE, no.stdout + no.stderr);
  assert.equal(no.key('TT_OIDC_BIND_JWK'), KEY1);
});

test('claim: y on a TTY clears a pinned handle-bind key when /__authz serves none', () => {
  const r = login(box(withBind()), { iss: A, aud: AUD_A, env: { MOCK_BIND: '', MOCK_TTY: '1' }, input: 'y\n' });
  assert.match(r.stdout, /⚠ cleared TT_OIDC_BIND_JWK/, r.stdout + r.stderr);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), null);
  assert.doesNotMatch(r.stdout + r.stderr, /NOT confirmed/);
});

test('a first fill on login needs no --accept-bind-change', () => {
  const r = login(box(pinned({ base: 'selfhost.example' })), { iss: A, aud: AUD_A, env: { MOCK_BIND: KEY1 } });
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /NOT confirmed|accept-bind-change/);
});

test('TT_PIN_FROM_AUTHZ=1 in a hand-started run\'s env (the explicit trust-infra opt-in) may clear it too; relay.env may not', () => {
  const opt = box(withBind());
  assert.equal(run(opt, ['doctor'], { iss: A, env: { MOCK_BIND: '', TT_PIN_FROM_AUTHZ: '1' } }).key('TT_OIDC_BIND_JWK'), null);
  const file = box(pinned({ extra: `TT_OIDC_BIND_JWK=${KEY1}\nTT_PIN_FROM_AUTHZ=1\n` }));
  assert.equal(run(file, ['doctor'], { iss: A, env: { MOCK_BIND: '' } }).key('TT_OIDC_BIND_JWK'), KEY1, 'a persisted line is not the opt-in');
});

test('claim: the unattended auto-update ignores an inherited TT_PIN_FROM_AUTHZ=1, so a blank served key is kept', () => {
  const cfg = box(withBind());
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: '', TT_PIN_FROM_AUTHZ: '1', TT_AUTO_UPDATE: '1' } });
  assert.match(r.stdout + r.stderr, KEPT, r.stdout + r.stderr);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1);
  const k2 = box(withBind());
  assert.equal(run(k2, ['doctor'], { iss: A, env: { MOCK_BIND: KEY2, TT_PIN_FROM_AUTHZ: '1', TT_AUTO_UPDATE: '1' } }).key('TT_OIDC_BIND_JWK'), KEY1,
    'nor may it rotate the key');
});

test('a background run still FILLS an absent key on a self-host base (turning the bind on only narrows; update is the migration)', () => {
  const cfg = box(pinned({ base: 'selfhost.example' }));
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1 } });
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /KEEPING the pinned/);
});

test('a self-host box with no key, served none, says nothing about keeping one', () => {
  const cfg = box(pinned({ base: 'selfhost.example' }));
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: '' } });
  assert.doesNotMatch(r.stdout + r.stderr, /KEEPING the pinned|cleared TT_OIDC_BIND_JWK/);
  assert.equal(r.key('TT_OIDC_BIND_JWK'), null);
});

const unlinkedGithub = () => withBind().replace('TT_OWNER=email:owner@x.io', 'TT_OWNER=github:123');
const TTY_GH = { MOCK_TTY: '1', MOCK_OWNER: 'github:123', MOCK_BIND: '' };

test('claim: the unattended auto-update on a TTY never starts a sign-in, so infra cannot clear the pin through it', () => {
  const cfg = box(unlinkedGithub());
  const r = run(cfg, ['doctor'], { iss: A, env: { ...TTY_GH, TT_AUTO_UPDATE: '1' } });
  assert.match(r.fetched, /__authz/, 'the run did read /__authz');
  assert.doesNotMatch(r.fetched, /__device\/start/, 'no device flow was started');
  assert.doesNotMatch(r.stdout, /starting sign-in/, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, KEPT, r.stdout + r.stderr);
  assert.match(r.stdout, /OIDC enabled but owner is github:123 — run `termtether login h`/, 'it says how the owner pins instead');
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1, 'the pin is kept');
  assert.equal(r.key('TT_CONNECTOR_CRED'), 'OLDCRED', 'and no enrolment happened');
});

test('the same run started by hand on a TTY does sign in (the forced TTY reaches that branch)', () => {
  const cfg = box(unlinkedGithub());
  const r = run(cfg, ['doctor'], { iss: A, env: TTY_GH });
  assert.match(r.stdout, /owner needs \(re\)pinning for OIDC — starting sign-in/, r.stdout + r.stderr);
  assert.match(r.fetched, /__device\/start/);
});

const ORIGIN1 = 'https://sec-' + 'a'.repeat(32) + '.termtether.io', ORIGIN2 = 'https://sec-' + 'b'.repeat(32) + '.termtether.io';
const withAud = (aud = ORIGIN1, extra = '') => withBind().replace('TT_OIDC_BIND_JWK=', `TT_HDN_AUD=${aud}\n${extra}TT_OIDC_BIND_JWK=`);
const KEPT_AUD = /served no origin for this box — KEEPING the pinned TT_HDN_AUD \(https:\/\/sec-a{32}\.termtether\.io\)[\s\S]*replayed at this one,\n\s+so infra may not switch it off from a background run\.\n[\s\S]*run `\S+ login h` on this box to clear it/;
const ORIGIN_LINE = /hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io — a wrapper minted for any other origin is rejected/;

test('claim: a background run served a blank origin keeps the pinned TT_HDN_AUD, says why, and doctor reports it', () => {
  const cfg = box(withAud());
  const before = readFileSync(join(cfg, 'relay.env'), 'utf8');
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '' } });
  assert.match(r.fetched, /__authz/, 'the run did read /__authz');
  assert.match(r.stdout + r.stderr, KEPT_AUD, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /cleared TT_HDN_AUD/);
  assert.equal(r.key('TT_HDN_AUD'), ORIGIN1, 'the pin is kept');
  assert.equal(r.env, before, 'relay.env is byte-identical');
  assert.match(r.stdout, ORIGIN_LINE, 'doctor reports the origin the proxy still enforces');
});

test('no hdnAud member at all, or a whitespace-only one, is kept against the same way', () => {
  for (const env of [{ MOCK_BIND: KEY1 }, { MOCK_BIND: KEY1, MOCK_HDN_AUD: '   ' }]) {
    const cfg = box(withAud());
    const r = run(cfg, ['doctor'], { iss: A, env });
    assert.match(r.stdout + r.stderr, KEPT_AUD, JSON.stringify(env) + '\n' + r.stdout + r.stderr);
    assert.equal(r.key('TT_HDN_AUD'), ORIGIN1);
  }
});

test('a served origin is still adopted by a background run: filled when absent, moved when rotated', () => {
  const fill = box(withBind());
  const f = run(fill, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1 } });
  assert.equal(f.key('TT_HDN_AUD'), ORIGIN1, f.stdout + f.stderr);
  assert.match(f.stdout, /✓ pinned TT_HDN_AUD origin: https:\/\/sec-a{32}\.termtether\.io[^\n]*\n\s+apply it: /, f.stdout);
  assert.match(f.stdout, /⚠ hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io — pinned by this run; the proxy enforces it after a restart/);
  assert.doesNotMatch(f.stdout, ORIGIN_LINE, 'not "rejected" before the proxy has the value');
  assert.doesNotMatch(f.stdout, /pinned OIDC trust root at enroll/, 'nothing but the origin moved, so no trust-root header');
  const later = run(fill, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1, MOCK_PROXY_ACTIVE_ENTER: '' } });
  assert.match(later.stdout, /proxy start time unknown; not reporting it as enforced/, later.stdout);
  assert.doesNotMatch(later.stdout, ORIGIN_LINE, 'an unreadable start is not "enforced"');
  assert.doesNotMatch(later.stdout, /changed since the proxy started|pinned by this run/, 'and it does not invent a pending restart');
  const rot = box(withAud());
  const r = run(rot, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN2 } });
  assert.equal(r.key('TT_HDN_AUD'), ORIGIN2, 'a rotated origin label moves it (it only narrows to the new origin)');
  assert.match(r.stdout, /pinned by this run; the proxy enforces it after a restart/, r.stdout);
  assert.doesNotMatch(r.stdout + r.stderr, /KEEPING the pinned TT_HDN_AUD/);
});

test('blank then a new origin: the blank run keeps the pin, so the box is never left with none in between', () => {
  const cfg = box(withAud());
  assert.equal(run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '' } }).key('TT_HDN_AUD'), ORIGIN1);
  assert.equal(run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN2 } }).key('TT_HDN_AUD'), ORIGIN2);
});

test('an owner-authenticated login served no origin clears TT_HDN_AUD, and says so', () => {
  const cfg = box(withAud());
  const r = login(cfg, { iss: A, aud: AUD_A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '' } });
  assert.doesNotMatch(r.stderr, /REFUSED/, r.stderr);
  assert.match(r.stdout, /cleared TT_HDN_AUD — infra serves no origin for this box[^\n]*\n\s+apply it: /, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /KEEPING the pinned TT_HDN_AUD/);
  assert.equal(r.key('TT_HDN_AUD'), null, 'the line is gone');
  assert.equal(r.key('TT_OIDC_BIND_JWK'), KEY1, 'and the bind key did not move');
});

test('TT_PIN_FROM_AUTHZ=1 in a hand-started run\'s env may clear TT_HDN_AUD; a relay.env line may not', () => {
  const opt = box(withAud());
  assert.equal(run(opt, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '', TT_PIN_FROM_AUTHZ: '1' } }).key('TT_HDN_AUD'), null);
  const file = box(withAud(ORIGIN1, 'TT_PIN_FROM_AUTHZ=1\n'));
  assert.equal(run(file, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '' } }).key('TT_HDN_AUD'), ORIGIN1, 'a persisted line is not the opt-in');
});

test('claim: the unattended auto-update never clears TT_HDN_AUD, even with an inherited opt-in or on a TTY', () => {
  const cfg = box(withAud());
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '', TT_PIN_FROM_AUTHZ: '1', TT_AUTO_UPDATE: '1' } });
  assert.match(r.stdout + r.stderr, KEPT_AUD, r.stdout + r.stderr);
  assert.equal(r.key('TT_HDN_AUD'), ORIGIN1);
  const gh = box(withAud().replace('TT_OWNER=email:owner@x.io', 'TT_OWNER=github:123'));
  const t = run(gh, ['doctor'], { iss: A, env: { MOCK_TTY: '1', MOCK_OWNER: 'github:123', MOCK_BIND: KEY1, MOCK_HDN_AUD: '', TT_AUTO_UPDATE: '1' } });
  assert.doesNotMatch(t.fetched, /__device\/start/, 'no device flow was started');
  assert.match(t.stdout + t.stderr, KEPT_AUD, t.stdout + t.stderr);
  assert.equal(t.key('TT_HDN_AUD'), ORIGIN1);
});

test('doctor says plainly when the bind is on but no origin is pinned', () => {
  const cfg = box(withBind());
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '' } });
  assert.match(r.stdout, /hdn-bind: on/);
  assert.match(r.stdout, /⚠ hdn-bind origin: NOT pinned \(TT_HDN_AUD unset\) — a wrapper minted at another box's origin for this handle is accepted; `\S+ update` pins it once infra serves it/, r.stdout);
  assert.doesNotMatch(r.stdout + r.stderr, /KEEPING the pinned TT_HDN_AUD|cleared TT_HDN_AUD/, 'nothing to keep or clear');
  const off = run(box(pinned()), ['doctor'], { iss: A, env: { MOCK_BIND: '' } });
  assert.match(off.stdout, /hdn-bind: off/);
  assert.doesNotMatch(off.stdout, /hdn-bind origin/, 'with the bind off the origin is not consulted, so not reported');
});

test('a hand-started opt-in run that clears TT_HDN_AUD says the old origin holds until the proxy restarts', () => {
  const cfg = box(withAud());
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '', TT_PIN_FROM_AUTHZ: '1' } });
  assert.equal(r.key('TT_HDN_AUD'), null, r.stdout + r.stderr);
  assert.match(r.stdout, /⚠ hdn-bind origin: cleared by this run; until the proxy restarts it still enforces the previous origin/, r.stdout);
  assert.doesNotMatch(r.stdout, /NOT pinned \(TT_HDN_AUD unset\)/, 'not the steady-state "none pinned" line on the run that cleared it');
});

const touchAt = (file, sec) => utimesSync(file, sec, sec);
test('a later doctor does not call a TT_HDN_AUD fill enforced while the proxy is older than the file', () => {
  const cfg = box(withBind());
  const f = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1 } });
  assert.match(f.stdout, /pinned by this run; the proxy enforces it after a restart/, f.stdout);
  const relay = join(cfg, 'relay.env');
  const fileS = Math.floor(Date.now() / 1000);
  touchAt(relay, fileS);
  const oldEnv = { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1, MOCK_PROXY_ACTIVE_ENTER: `@${fileS - 3600}` };
  const old = run(cfg, ['doctor'], { iss: A, env: oldEnv });
  assert.match(old.stdout, /⚠ hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io — changed since the proxy started; restart to apply/, old.stdout);
  assert.doesNotMatch(old.stdout, /a wrapper minted for any other origin is rejected/, old.stdout);
  assert.match(old.stdout, /⚠ hdn-bind: on — changed since the proxy started; restart to apply/, old.stdout);
  assert.doesNotMatch(old.stdout, /raw Access JWTs are rejected/, old.stdout);
  const neu = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1, MOCK_PROXY_ACTIVE_ENTER: `@${fileS + 3600}` } });
  assert.match(neu.stdout, ORIGIN_LINE, neu.stdout);
  assert.match(neu.stdout, /✓ hdn-bind: on — raw Access JWTs are rejected/, neu.stdout);
  assert.doesNotMatch(neu.stdout, /changed since the proxy started/, neu.stdout);
});

test('a later doctor does not say a cleared origin is what the proxy accepts when that clear is newer than the proxy', () => {
  const cfg = box(withAud());
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '', TT_PIN_FROM_AUTHZ: '1' } });
  assert.match(r.stdout, /cleared by this run/, r.stdout);
  const fileS = Math.floor(Date.now() / 1000);
  touchAt(join(cfg, 'relay.env'), fileS);
  const old = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '', TT_PIN_FROM_AUTHZ: '1', MOCK_PROXY_ACTIVE_ENTER: `@${fileS - 3600}` } });
  assert.match(old.stdout, /⚠ hdn-bind origin: changed since the proxy started; restart to apply/, old.stdout);
  assert.doesNotMatch(old.stdout, /NOT pinned \(TT_HDN_AUD unset\)/, old.stdout);
  assert.doesNotMatch(old.stdout, /a wrapper minted at another box's origin for this handle is accepted/, old.stdout);
  const neu = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '', TT_PIN_FROM_AUTHZ: '1', MOCK_PROXY_ACTIVE_ENTER: `@${fileS + 3600}` } });
  assert.match(neu.stdout, /⚠ hdn-bind origin: NOT pinned \(TT_HDN_AUD unset\)/, neu.stdout);
  assert.doesNotMatch(neu.stdout, /changed since the proxy started/, neu.stdout);
});

test('a site.env value older than the proxy stays enforced when a shadowed relay.env write is newer', () => {
  const cfg = box(withAud());
  const site = join(cfg, 'site.env');
  writeFileSync(site, `TT_HDN_AUD=${ORIGIN1}\nTT_OIDC_BIND_JWK=${KEY1}\n`, { mode: 0o600 });
  const nowS = Math.floor(Date.now() / 1000);
  touchAt(site, nowS - 7200);
  touchAt(join(cfg, 'relay.env'), nowS - 7200);
  const b = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN2, MOCK_PROXY_ACTIVE_ENTER: `@${nowS - 3600}` } });
  assert.equal(b.key('TT_HDN_AUD'), ORIGIN2, 'relay.env still follows infra');
  assert.match(b.stdout, /hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io \(set in site\.env, which overrides relay\.env and \/__authz\) — a wrapper minted for any other origin is rejected/, b.stdout);
  assert.doesNotMatch(b.stdout, /changed since the proxy started|pinned by this run/, b.stdout);
});

test('a site.env origin newer than the proxy is not reported as enforced', () => {
  const cfg = box(withAud());
  writeFileSync(join(cfg, 'site.env'), `TT_HDN_AUD=${ORIGIN1}\n`, { mode: 0o600 });
  const nowS = Math.floor(Date.now() / 1000);
  touchAt(join(cfg, 'site.env'), nowS);
  touchAt(join(cfg, 'relay.env'), nowS - 7200);
  const b = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1, MOCK_PROXY_ACTIVE_ENTER: `@${nowS - 3600}` } });
  assert.match(b.stdout, /⚠ hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io \(set in site\.env, which overrides relay\.env and \/__authz\) — changed since the proxy started; restart to apply/, b.stdout);
  assert.doesNotMatch(b.stdout, /a wrapper minted for any other origin is rejected/, b.stdout);
  assert.match(b.stdout, /✓ hdn-bind: on — raw Access JWTs are rejected/, 'the bind key lives in the older relay.env, so that line stays enforced');
});

test('doctor reads the site.env TT_SITE_ENV names, including its mtime', () => {
  const cfg = box(withBind());
  const outside = join(cfg, 'elsewhere.env');
  writeFileSync(outside, `TT_HDN_AUD=${ORIGIN1}\nTT_OIDC_BIND_JWK=${KEY1}\n`, { mode: 0o600 });
  writeFileSync(join(cfg, 'site.env'), `TT_HDN_AUD=${ORIGIN2}\n`, { mode: 0o600 });
  const nowS = Math.floor(Date.now() / 1000);
  touchAt(outside, nowS);
  touchAt(join(cfg, 'site.env'), nowS - 7200);
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: '', MOCK_HDN_AUD: '', TT_SITE_ENV: outside, MOCK_PROXY_ACTIVE_ENTER: `@${nowS - 3600}` } });
  assert.match(r.stdout, /⚠ hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io \(set in site\.env, which overrides relay\.env and \/__authz\) — changed since the proxy started; restart to apply/, r.stdout);
  assert.doesNotMatch(r.stdout, /sec-b{32}/, 'CONFIG_DIR/site.env is not the file the proxy opens when TT_SITE_ENV is set');
  assert.doesNotMatch(r.stdout, /a wrapper minted for any other origin is rejected/);
});

test('hdn-bind off is not claimed as enforced when its file is newer than the proxy', () => {
  const cfg = box(pinned());
  const nowS = Math.floor(Date.now() / 1000);
  touchAt(join(cfg, 'relay.env'), nowS);
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: '', MOCK_PROXY_ACTIVE_ENTER: `@${nowS - 60}` } });
  assert.match(r.stdout, /⚠ hdn-bind: off — changed since the proxy started; restart to apply/, r.stdout);
  assert.doesNotMatch(r.stdout, /✓ hdn-bind: off/);
  assert.doesNotMatch(r.stdout, /hdn-bind origin/, 'with the bind off the origin is not consulted');
});

test('ActiveEnterTimestamp and launchd pid parse without a live supervisor', () => {
  const src = readFileSync(CLI, 'utf8');
  const fnSrc = (name) => {
    const start = src.indexOf(`function ${name}(`);
    assert.ok(start >= 0, name);
    let i = src.indexOf('{', start), depth = 0;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') { depth--; if (depth === 0) break; }
    }
    return src.slice(start, i + 1);
  };
  const extractFn = (name) => new Function(`${fnSrc(name)}\nreturn ${name};`)();
  const parseActiveEnter = new Function('output', `${fnSrc('parseActiveEnter')}\nreturn parseActiveEnter;`)(output);
  const parseActiveEnterState = new Function('output', `${fnSrc('parseActiveEnter')}\n${fnSrc('parseActiveEnterState')}\nreturn parseActiveEnterState;`)(output);
  const parseLaunchdPid = extractFn('parseLaunchdPid');
  const parsePsLstart = extractFn('parsePsLstart');
  assert.equal(parseActiveEnter('@1700000000'), 1700000000000);
  assert.equal(parseActiveEnter('n/a'), NaN);
  assert.equal(parseActiveEnter('0'), NaN);
  assert.equal(parseActiveEnterState('active\n@1700000000\n'), 1700000000000);
  assert.equal(parseActiveEnterState('inactive\n@1700000000\n'), NaN, 'a stopped unit keeps its old enter time — that is not a running proxy');
  assert.equal(parseActiveEnterState(''), NaN);
  const cet = 'Tue 2026-10-27 20:07:54 CET';
  assert.ok(!Number.isFinite(Date.parse(cet)), 'Date.parse cannot read a CET stamp');
  const cetSec = output('date', ['-d', cet, '+%s'], { env: { ...process.env, LC_ALL: 'C' } });
  assert.match(cetSec, /^[1-9][0-9]*$/);
  assert.equal(parseActiveEnter(cet), Number(cetSec) * 1000);
  assert.equal(parseActiveEnterState(`active\n${cet}\n`), Number(cetSec) * 1000);
  assert.equal(parseActiveEnter('not-a-timestamp'), NaN);
  assert.equal(parseLaunchdPid('state = running\n\tpid = 4242\n\truns = 3\n'), '4242');
  assert.equal(parseLaunchdPid('state = waiting\n\truns = 0\n'), '');
  const cLstart = 'Sat Oct 31 01:00:56 2026';
  assert.equal(parsePsLstart(cLstart), Date.parse(cLstart));
  assert.equal(parsePsLstart('Sat Oct  3 01:00:56 2026'), Date.parse('Sat Oct  3 01:00:56 2026'));
  assert.equal(parsePsLstart('Sa 31 Okt 2026 01:00:56'), NaN, 'a non-C lstart is not a start time');
  assert.equal(parsePsLstart('sam. 31 oct. 2026 01:00:56'), NaN);
  const siteEnvExplicit = new Function(`${src.match(/const siteEnvExplicit = \([^)]*\) => [^;]+;/)[0]}\nreturn siteEnvExplicit;`)();
  assert.equal(siteEnvExplicit({ TT_SITE_ENV: '/plist/site.env' }, { TT_SITE_ENV: '/other' }, true), '/plist/site.env', 'the process override wins');
  assert.equal(siteEnvExplicit({}, { TT_SITE_ENV: '/Library/site.env' }, true), '/Library/site.env', 'macOS falls back to the plist');
  assert.equal(siteEnvExplicit({}, { TT_SITE_ENV: '/Library/site.env' }, false), '', 'Linux does not read the plist');
  assert.match(src, /ActiveEnterTimestamp/, 'Linux asks systemd for ActiveEnterTimestamp');
  assert.match(src, /launchctl', \['print', `system\/\$\{MAC_LABEL\}`\]/, 'macOS asks launchd which pid is the proxy');
  const launch = fnSrc('launchdProxyStartedMs');
  assert.match(launch, /LC_ALL: 'C'/, 'ps must not inherit a non-C LC_TIME');
  assert.match(launch, /parsePsLstart\(output\('ps', \['-o', 'lstart=', '-p', pid\]/);
  assert.doesNotMatch(launch, /parseActiveEnter/);
});

test('a systemd 249 CET timestamp is not enforced when the file is newer', () => {
  const cet = 'Tue 2026-10-27 20:07:54 CET';
  const cetSec = Number(output('date', ['-d', cet, '+%s'], { env: { ...process.env, LC_ALL: 'C' } }));
  const cfg = box(withAud());
  const relay = join(cfg, 'relay.env');
  touchAt(relay, cetSec + 3600);
  const neu = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1, MOCK_PROXY_ACTIVE_ENTER: `active\n${cet}` } });
  assert.match(neu.stdout, /⚠ hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io — changed since the proxy started; restart to apply/, neu.stdout);
  assert.doesNotMatch(neu.stdout, /a wrapper minted for any other origin is rejected/, neu.stdout);
  assert.doesNotMatch(neu.stdout, /proxy start time unknown/, neu.stdout);
  touchAt(relay, cetSec - 3600);
  const old = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1, MOCK_PROXY_ACTIVE_ENTER: cet } });
  assert.match(old.stdout, ORIGIN_LINE, old.stdout);
});

test('a non-C lstart is not treated as enforced', () => {
  const cfg = box(withAud());
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN1, MOCK_PROXY_ACTIVE_ENTER: 'Sa 31 Okt 2026 01:00:56' } });
  assert.match(r.stdout, /⚠ hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io — proxy start time unknown; not reporting it as enforced/, r.stdout);
  assert.doesNotMatch(r.stdout, /a wrapper minted for any other origin is rejected/, r.stdout);
  assert.doesNotMatch(r.stdout, /raw Access JWTs are rejected/, r.stdout);
  assert.match(r.stdout, /⚠ hdn-bind: on — proxy start time unknown; not reporting it as enforced/, r.stdout);
});

test('doctor reads the bind key and the origin as the proxy does: a site.env value counts and is named', () => {
  const siteBind = box(pinned({ extra: `TT_HDN_AUD=${ORIGIN1}\n` }));
  writeFileSync(join(siteBind, 'site.env'), `TT_OIDC_BIND_JWK=${KEY1}\n`, { mode: 0o600 });
  const a = run(siteBind, ['doctor'], { iss: A, env: { MOCK_BIND: '', MOCK_HDN_AUD: ORIGIN1 } });
  assert.match(a.stdout, /hdn-bind: on/, a.stdout);
  assert.match(a.stdout, ORIGIN_LINE, a.stdout);
  const siteAud = box(withAud());
  writeFileSync(join(siteAud, 'site.env'), `TT_HDN_AUD=${ORIGIN1}\n`, { mode: 0o600 });
  const b = run(siteAud, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: ORIGIN2 } });
  assert.equal(b.key('TT_HDN_AUD'), ORIGIN2, 'relay.env still follows infra');
  assert.doesNotMatch(b.stdout, /pinned by this run/, b.stdout);
  assert.match(b.stdout, /hdn-bind origin: https:\/\/sec-a{32}\.termtether\.io \(set in site\.env, which overrides relay\.env and \/__authz\) — a wrapper minted for any other origin is rejected/, b.stdout);
});

const RAW = /[\x1b\u009b‮]/;
const clean = (r) => assert.doesNotMatch(r.stdout + r.stderr, RAW, JSON.stringify(r.stdout + r.stderr));

test('the D5 TEST-IdP refusal shows the offered issuer escaped (printed before any write, so even ESC)', () => {
  const cfg = box(pinned());
  const evil = 'https://id-test.termtether.dev/\x1b[2K\u009b‮';
  const r = run(cfg, ['doctor'], { iss: evil });
  clean(r);
  assert.ok(r.stderr.includes('offered a TEST IdP issuer ("https://id-test.termtether.dev/\\u001b[2K\\u009b\\u202e") to a box on termtether.io'), r.stderr);
  assert.ok(r.stderr.includes(`its pinned issuer (${A})`), r.stderr);
  assert.equal(r.key('TT_OIDC_ISSUER'), A);
});

test('the "pinned OIDC trust root at enroll" lines show issuer, aud and origin escaped', () => {
  const cfg = box(pinned({ iss: '', aud: '', base: 'selfhost.example' }));
  const iss = 'https://a.cloudflareaccess.com/\u009b2K‮', aud = 'aud-‮a\u009b';
  const r = login(cfg, { iss, aud, env: { MOCK_HDN_AUD: 'https://sec-x.termtether.io‮' } });
  clean(r);
  assert.ok(r.stdout.includes('      issuer: "https://a.cloudflareaccess.com/\\u009b2K\\u202e"\n'), r.stdout + r.stderr);
  assert.ok(r.stdout.includes('      aud:    "aud-\\u202ea\\u009b"\n'), r.stdout);
  assert.ok(r.stdout.includes('pinned TT_HDN_AUD origin: "https://sec-x.termtether.io\\u202e"'), r.stdout);
  assert.equal(r.key('TT_OIDC_ISSUER'), iss, 'escaping is display only: the value pinned is the one served');
});

test('doctor prints the pinned owner, the pinned origin and the kept origin escaped', () => {
  const owner = 'email:own‮er@x.io', origin = 'https://sec-x.termtether.io‮\u009b';
  const cfg = box(withBind().replace('TT_OWNER=email:owner@x.io', `TT_OWNER=${owner}`).replace('TT_OIDC_BIND_JWK=', `TT_HDN_AUD=${origin}\nTT_OIDC_BIND_JWK=`));
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_HDN_AUD: '', MOCK_OWNER: owner } });
  clean(r);
  assert.ok(r.stdout.includes('✓ OIDC owner pinned: "email:own\\u202eer@x.io"'), r.stdout + r.stderr);
  assert.ok(r.stderr.includes('KEEPING the pinned TT_HDN_AUD ("https://sec-x.termtether.io\\u202e\\u009b")'), r.stderr);
  assert.ok(r.stdout.includes('hdn-bind origin: "https://sec-x.termtether.io\\u202e\\u009b"'), r.stdout);
});

test('doctor\'s "owner is …" warning and status\'s owner= show a pinned non-email owner escaped', () => {
  const owner = 'github:ev‮il\u009b';
  const cfg = box(withBind().replace('TT_OWNER=email:owner@x.io', `TT_OWNER=${owner}`));
  const r = run(cfg, ['doctor'], { iss: A, env: { MOCK_BIND: KEY1, MOCK_OWNER: owner } });
  clean(r);
  assert.ok(r.stdout.includes('OIDC enabled but owner is "github:ev\\u202eil\\u009b"'), r.stdout + r.stderr);
  const s = run(cfg, ['status']);
  clean(s);
  assert.ok(s.stdout.includes('owner="github:ev\\u202eil\\u009b"'), s.stdout + s.stderr);
});

test('without untrusted-text.mjs, login refuses before /__device/start and doctor shows a placeholder', () => {
  const tree = join(root, 'no-untrusted');
  cpSync(HERE, tree, { recursive: true, filter: (src) => !/\.test\.mjs$|untrusted-text\.mjs$|node_modules/.test(src) });
  const cli = join(tree, 'termtether.mjs');
  assert.ok(existsSync(join(tree, 'mobilebar', 'oidc-tofu.mjs')) && !existsSync(join(tree, 'mobilebar', 'untrusted-text.mjs')));
  const evil = 'https://id-test.termtether.dev/\x1b[2K\u009b‮';
  const d = run(box(pinned()), ['doctor'], { iss: evil, cli });
  clean(d);
  assert.match(d.stderr, /offered a TEST IdP issuer \(\(not shown: mobilebar\/untrusted-text\.mjs did not load — run `\S+ update`\)\)/, d.stderr);
  assert.doesNotMatch(d.stdout + d.stderr, /id-test\.termtether\.dev/, 'the value is not shown at all');
  writeFileSync(join(tree, 'mobilebar', 'enroll-claim.mjs'), `export function parseLoginArgs(args) {
  const handle = args.find((a) => !String(a).startsWith('--'));
  return { handle, owner: undefined, acceptNewOwner: false, acceptNewOidc: false, acceptBindChange: false, error: '' };
}
export function decideClaim() { return { action: 'refuse', lines: ['stub reached decideClaim'] }; }
`);
  writeFileSync(join(tree, 'mobilebar', 'owner-tofu.mjs'), `export function relayEnvRefusal() { return []; }
export function readOwnerRecord() { return null; }
export function pinnedIdentity() { return { current: '', ids: new Set(), linked: 0 }; }
export function preflightNote() { return ''; }
`);
  const l = run(box(pinned()), ['login', 'h'], { iss: A, cli });
  assert.equal(l.status, 1, l.stdout + l.stderr);
  assert.match(l.stderr, /cannot load mobilebar\/untrusted-text\.mjs/);
  assert.doesNotMatch(l.stderr, /owner-tofu|enroll-claim/, l.stderr);
  assert.doesNotMatch(l.fetched, /__device\/start/, 'infra was never asked: the live enrolment is untouched');
});

test('a 200 non-JSON /__authz body is not echoed by doctor, update or login', () => {
  const raw = 'nope\x1b[31m\u009b\u202e';
  const d = run(box(pinned()), ['doctor'], { iss: A, env: { MOCK_AUTHZ_RAW: raw } });
  clean(d);
  assert.match(d.stderr, /doctor failed: authz answered with a body that is not JSON/);
  assert.doesNotMatch(d.stdout + d.stderr, /nope/);
  assert.equal(d.key('TT_OIDC_ISSUER'), A, 'nothing written');
  const u = run(box(pinned()), ['update'], { iss: A, env: { MOCK_AUTHZ_RAW: raw, TT_UPDATE_PHASE: '2' } });
  clean(u);
  assert.match(u.stdout, /config check skipped: authz answered with a body that is not JSON/);
  assert.doesNotMatch(u.stdout + u.stderr, /nope/);
  assert.equal(u.key('TT_OIDC_ISSUER'), A);
  const l = login(box(pinned()), { iss: A, env: { MOCK_AUTHZ_RAW: raw } });
  clean(l);
  assert.match(l.stderr, /config after login failed: authz answered with a body that is not JSON/);
  assert.doesNotMatch(l.stdout + l.stderr, /nope/);
  assert.equal(l.key('TT_OIDC_ISSUER'), A);
});
