import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const CLI = fileURLToPath(new URL('./termtether.mjs', import.meta.url));

const SYSTEMCTL = `#!/bin/sh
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
`;

const PRELOAD = `
import { appendFileSync } from 'node:fs';
if (process.env.MOCK_TTY === '1') for (const s of [process.stdin, process.stdout]) Object.defineProperty(s, 'isTTY', { value: true, configurable: true });
const mockOwner = process.env.MOCK_OWNER || null;
globalThis.fetch = async (url) => {
  const u = String(url);
  appendFileSync(process.env.MOCK_LOG, u + '\\n');
  const json = (o, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(o), json: async () => o });
  if (process.env.MOCK_ENROLL === '1' && u.endsWith('/__enroll/start')) return json({ request_id: 'RID-0123456789abcdef', user_code: 'ABCD-EFGH', verification_uri: 'https://app.example/approve', verification_uri_complete: 'https://app.example/approve?code=ABCD-EFGH', expires_in: 600, interval: 0.01 });
  if (process.env.MOCK_ENROLL === '1' && u.endsWith('/__enroll/poll')) return json({ status: 'authorized', handle: 'h', credential: 'NEWCRED', approver: mockOwner || 'email:owner@x.io' });
  if (u.includes('/__device/start')) return json({ poll_id: 'p1', verification_uri: 'https://github.com/login/device', user_code: 'WDJB-MJHT', expires_in: 899, interval: 0.01 });
  if (u.includes('/__device/poll')) return json({ status: 'authorized', handle: 'h', credential: 'NEWCRED', superseded: 0, owner: mockOwner, owner_email: mockOwner ? null : 'owner@x.io' });
  const bind = 'MOCK_BIND' in process.env ? { bindJwk: process.env.MOCK_BIND } : {};
  const hdn = 'MOCK_HDN_AUD' in process.env ? { hdnAud: process.env.MOCK_HDN_AUD } : {};
  if (u.includes('/__authz') && process.env.MOCK_AUTHZ_RAW != null) return { ok: true, status: 200, text: async () => process.env.MOCK_AUTHZ_RAW, json: async () => JSON.parse(process.env.MOCK_AUTHZ_RAW) };
  const extra = process.env.MOCK_AUTHZ_EXTRA ? JSON.parse(process.env.MOCK_AUTHZ_EXTRA) : {};
  if (u.includes('/__authz')) return json({ owner: mockOwner || 'email:owner@x.io', active: true, subs: [], oidc: { issuer: process.env.MOCK_ISS, aud: process.env.MOCK_AUD, ...bind, ...hdn }, ...extra });
  return json({ error: 'mocked out' }, 503);
};
`;

export function createCliBox({ prefix = 'tt-cli-box-' } = {}) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const fakebin = join(root, 'bin');
  mkdirSync(fakebin);
  mkdirSync(join(root, 'no-tmux'));
  for (const b of ['sudo', 'launchctl', 'tmux', 'journalctl', 'loginctl']) writeFileSync(join(fakebin, b), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(fakebin, 'systemctl'), SYSTEMCTL, { mode: 0o755 });
  const preload = join(root, 'mock-fetch.mjs');
  writeFileSync(preload, PRELOAD);

  let n = 0;
  const box = (relayEnv) => {
    const cfg = join(root, 'cfg-' + (++n));
    mkdirSync(cfg, { recursive: true, mode: 0o700 });
    writeFileSync(join(cfg, 'relay.env'), relayEnv, { mode: 0o600 });
    return cfg;
  };
  const run = (cfg, argv, { iss, aud, env = {}, cli = CLI, input = '' } = {}) => {
    const log = cfg + '.fetch.log';
    writeFileSync(log, '');
    const r = spawnSync(process.execPath, ['--import', preload, cli, ...argv], {
      encoding: 'utf8', input,
      env: { ...process.env, HOME: root, TT_CONFIG_DIR: cfg, TT_RELAY_ENV: join(cfg, 'relay.env'), TT_INSTALL_ROOT: join(root, 'no-install'), TT_SITE_ENV: '',
        NO_COLOR: '1', MOCK_LOG: log, MOCK_ISS: iss, MOCK_AUD: aud, TT_PIN_FROM_AUTHZ: '', TT_AUTO_UPDATE: '', TMUX: '', TMUX_TMPDIR: join(root, 'no-tmux'),
        RELAY_BASE_DOMAIN: '',
        MOCK_PROXY_ACTIVE_ENTER: `@${Math.floor(Date.now() / 1000) + 86400 * 365}`,
        PATH: fakebin + ':' + process.env.PATH, XDG_RUNTIME_DIR: join(root, 'no-bus'), ...env },
      timeout: 60000,
    });
    r.fetched = readFileSync(log, 'utf8');
    r.env = existsSync(join(cfg, 'relay.env')) ? readFileSync(join(cfg, 'relay.env'), 'utf8') : '';
    r.key = (k) => { const m = new RegExp(`^${k}=(.*)$`, 'm').exec(r.env); return m ? m[1] : null; };
    return r;
  };
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  return { root, box, run, cleanup };
}
