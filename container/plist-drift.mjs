
import { productFromBase } from './product.mjs';
import { nodeFromPlist } from './node-shim.mjs';
import { unitEnv } from './term-daemon.mjs';

export const EXPECTED_MB_ENV = Object.freeze([
  'HOME',
  'LISTEN_PORT',
  'TTYD_SOCKET',
  'PATH',
  'TT_RELAY_ENV',
  'TT_SITE_ENV',
  'TT_CONFIG_DIR',
  'TT_CLI',
  'TT_INSTALL_ROOT',
]);

export const OPTIONAL_MB_ENV = Object.freeze([]);

export function plistEnvDict(xml) {
  const out = Object.create(null);
  const s = String(xml == null ? '' : xml);
  const m = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(s);
  if (!m) return out;
  for (const kv of m[1].matchAll(/<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g)) {
    out[kv[1].trim()] = kv[2];
  }
  return out;
}

export function plistDriftState({ xml = null, expected = EXPECTED_MB_ENV, nodeExists = null } = {}) {
  if (xml == null || String(xml).trim() === '') return { state: 'absent', missing: [], present: [] };
  const env = plistEnvDict(xml);
  const present = Object.keys(env);
  const missing = expected.filter((k) => !(k in env) && !OPTIONAL_MB_ENV.includes(k));
  const node = typeof nodeExists === 'function' ? nodeFromPlist(xml) : null;
  if (node && !nodeExists(node)) missing.push(`ProgramArguments[0] (node at ${node} is gone)`);
  return { state: missing.length ? 'stale' : 'ok', missing, present };
}

export function plistDriftReport(r, { cliName = 'termtether', isMac = true, label = '' } = {}) {
  const lines = [];
  if (!isMac) return { lines, degraded: false };
  if (!r || r.state === 'absent') {
    lines.push(`  ? service definition: could not read ${label || 'this product\'s'} LaunchDaemon — skipping the drift check`);
    return { lines, degraded: false };
  }
  if (r.state === 'ok') {
    lines.push(`  ✓ service definition: ${label} carries every setting this agent expects`);
    return { lines, degraded: false };
  }
  lines.push(`  ! service definition: ${label} is OLDER than the agent running from it.`);
  lines.push(`      Missing: ${r.missing.join(', ')}`);
  if (r.missing.includes('TT_CLI')) {
    lines.push(`      Without TT_CLI the proxy uses ~/.local/bin/termtether, so this box names \`termtether\` instead of \`${cliName}\`.`);
  }
  lines.push(`      \`${cliName} update\` CANNOT fix this — update is code-only on macOS and never`);
  lines.push('      rewrites a root-owned LaunchDaemon. Settings that live in the plist therefore stay');
  lines.push('      at whatever install day wrote, however current the agent is.');
  lines.push(`      Fix:  ${cliName} repair      (as you, NOT under sudo: re-runs the installer's service-definition step once; it asks for sudo itself)`);
  return { lines, degraded: false };
}

function shq(w) {
  const v = String(w);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`;
}

export function repairPlan({ drift = null, containerDir = '', interactive = false, isMac = true, base = '', product = '' } = {}) {
  if (!isMac) return { action: 'none', reason: 'repair is macOS-only: on Linux the installer rewrites the unit on every update' };
  if (!drift || drift.state === 'absent') return { action: 'none', reason: 'no service definition could be read' };
  if (drift.state === 'ok') return { action: 'none', reason: 'the service definition is current' };
  if (!containerDir) {
    return {
      action: 'blocked',
      reason: 'no verified agent source is on this box to re-run the installer from. Run `<cli> update` '
        + 'first, which leaves the verified source in the channel cache, then `<cli> repair` again.',
    };
  }
  const b = String(base || '').trim();
  if (!b) return { action: 'blocked', reason: 'this CLI could not tell which product it is (no RELAY_BASE_DOMAIN) — refusing to re-run an installer that would default to prod' };
  const derived = productFromBase(b);
  const p = String(product || '').trim() || derived;
  if (p !== derived) {
    return { action: 'blocked', reason: `product ${p} does not match base ${b} (that base is ${derived}) — refusing a cross-product re-install` };
  }
  const script = `${containerDir}/setup-macos.sh`;
  const env = { RELAY_BASE_DOMAIN: b, TT_PRODUCT: p };
  const argv = ['bash', script];
  const command = `RELAY_BASE_DOMAIN=${shq(b)} TT_PRODUCT=${shq(p)} ${argv.map(shq).join(' ')}`;
  return interactive
    ? { action: 'run', command, argv, env, containerDir }
    : { action: 'instruct', command, argv, env, containerDir, reason: 'no interactive terminal — refusing to sudo unattended' };
}

export function orderedUnitTexts(main, fragments) {
  const texts = [main];
  const ins = [...(fragments || [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const d of ins) texts.push(d.text);
  return texts;
}

export function serviceTtCli(texts) {
  let value = null;
  for (const text of texts || []) {
    const env = unitEnv(text);
    if (Object.prototype.hasOwnProperty.call(env, 'TT_CLI')) value = env.TT_CLI;
  }
  return value;
}

export function ttCliUnitReport({ defined = false, ttCli = null, cliName = 'termtether', label = '' } = {}) {
  if (!defined || (ttCli != null && String(ttCli) !== '')) return { lines: [], degraded: false };
  const name = label || 'the service unit';
  return {
    lines: [
      `  ! service definition: ${name} does not set TT_CLI.`,
      '      The proxy then uses ~/.local/bin/termtether, so this box names `termtether`',
      `      instead of \`${cliName}\` on the refusal card and when it runs an update.`,
      '      site.env, or relay.env via EnvironmentFile=, can still set it.',
      `      Otherwise fix: \`${cliName} update\` rewrites this user unit with Environment=TT_CLI.`,
    ],
    degraded: false,
  };
}
