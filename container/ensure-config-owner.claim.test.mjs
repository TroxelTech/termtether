import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import './scratch-home.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'termtether.mjs');
const root = mkdtempSync(join(tmpdir(), 'tt-owner-race-'));
test.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* empty */ } });

const FAKEBIN = join(root, 'bin');
mkdirSync(FAKEBIN);
mkdirSync(join(root, 'no-tmux'));
for (const b of ['sudo', 'launchctl', 'tmux', 'journalctl', 'loginctl', 'systemctl']) writeFileSync(join(FAKEBIN, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const PRELOAD = join(root, 'preload.mjs');
writeFileSync(PRELOAD, `
import fs from 'node:fs';
import { basename, dirname } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
globalThis.fetch = async (url) => {
  const u = String(url);
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o), json: async () => o });
  if (u.includes('/__authz')) return json({ owner: 'email:infra@x.io', active: true, subs: [] });
  return json({ error: 'mocked out' }, 503);
};
const RELAY = process.env.TT_RELAY_ENV, FIRST = process.env.MOCK_FIRST_OWNER;
const read = fs.readFileSync;
let done = !FIRST;
fs.readFileSync = function (p, ...rest) {
  if (!done && String(p) === RELAY && fs.readdirSync(dirname(RELAY)).some((f) => f.startsWith('.config-lock.' + process.pid + '-'))) {
    done = true;
    fs.writeFileSync(RELAY, read(RELAY, 'utf8') + 'TT_OWNER=' + FIRST + '\\n', { mode: 0o600 });
  }
  return read.call(this, p, ...rest);
};
syncBuiltinESMExports();
`);

function doctor(env = {}) {
  const cfg = mkdtempSync(join(root, 'cfg-'));
  const relay = join(cfg, 'relay.env');
  writeFileSync(relay, 'RELAY_BASE_DOMAIN=selfhost.example\nTT_HANDLE=h\nTT_CONNECTOR_CRED=CRED\n', { mode: 0o600 });
  const r = spawnSync(process.execPath, ['--import', PRELOAD, CLI, 'doctor'], {
    encoding: 'utf8',
    env: {
      ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: relay,
      TT_INSTALL_ROOT: join(root, 'no-install'), TT_SITE_ENV: '', RELAY_BASE_DOMAIN: '',
      NO_COLOR: '1', TT_PIN_FROM_AUTHZ: '1', TT_AUTO_UPDATE: '',
      TMUX: '', TMUX_TMPDIR: join(root, 'no-tmux'), PATH: FAKEBIN + ':' + process.env.PATH,
      XDG_RUNTIME_DIR: join(root, 'no-bus'), ...env,
    },
    timeout: 60000,
  });
  r.out = r.stdout + r.stderr;
  r.owners = readFileSync(relay, 'utf8').split('\n').filter((l) => l.startsWith('TT_OWNER='));
  return r;
}

test('control: with no owner pinned and TT_PIN_FROM_AUTHZ=1, doctor fills it from /__authz', () => {
  const r = doctor();
  assert.deepEqual(r.owners, ['TT_OWNER=email:infra@x.io'], r.out);
  assert.match(r.stdout, /pinned owner: email:infra@x\.io/);
});

test('an owner another enrollment pinned while doctor was deciding stays', () => {
  const r = doctor({ MOCK_FIRST_OWNER: 'email:first@x.io' });
  assert.deepEqual(r.owners, ['TT_OWNER=email:first@x.io'], r.out);
  assert.match(r.stdout, /another command pinned the owner first: email:first@x\.io/);
  assert.doesNotMatch(r.stdout, /pinned owner: email:infra/);
});
