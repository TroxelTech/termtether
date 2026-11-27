
export function deliversEnvFile(_platform) { return true; }
export const supervisorName = (platform) => (platform === 'darwin' ? 'launchd' : 'systemd');

export function envKeys(text) {
  const out = [];
  for (const raw of String(text == null ? '' : text).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export function siteEnvState({ exists = false, delivered = false, text = '' } = {}) {
  if (!exists) return { state: 'absent', keys: [] };
  return { state: delivered ? 'delivered' : 'inert', keys: envKeys(text) };
}

export function pinnedKeyCount(jwks) {
  try {
    const o = JSON.parse(String(jwks));
    return Array.isArray(o && o.keys) ? o.keys.length : null;
  } catch { return null; }
}

export function sessionPinState({ jwks = '', installerCanPin = true } = {}) {
  const v = String(jwks == null ? '' : jwks).trim();
  if (!v) return { state: installerCanPin ? 'unpinned' : 'unpinnable', count: null };
  const count = pinnedKeyCount(v);
  if (count == null || count === 0) return { state: 'malformed', count: null };
  return { state: 'pinned', count };
}

export function boxTurnLine({ keys = [], env = {} } = {}) {
  const has = (k) => keys.includes(k) || !!(env && env[k]);
  const set = (has('TT_CF_TURN_KEY_ID') && has('TT_CF_TURN_TOKEN')) || (has('TT_TURN_SECRET') && has('TT_TURN_URL'));
  return set
    ? '  - box TURN: set (site.env)'
    : '  - box TURN: not set (optional; browsers relay via the signal service)';
}

export function configDeliveryReport({
  site = { state: 'absent', keys: [] },
  pin = { state: 'unpinned', count: null },
  platform = 'linux',
  configDir = '~/.config/termtether',
  base = 'termtether.io',
  cliName = 'termtether',
  turn = null,
} = {}) {
  const lines = [];
  const sup = supervisorName(platform);

  if (site.state === 'delivered') {
    const how = sup === 'launchd' ? 'self-loaded by the proxy; launchd has no EnvironmentFile' : `${sup} EnvironmentFile`;
    lines.push(`  ✓ overrides: ${configDir}/site.env is read (${how}) — ${site.keys.length} key(s)`);
  } else if (site.state === 'inert') {
    lines.push(`  ! overrides: ${configDir}/site.env EXISTS BUT IS NOT READ on this platform.`);
    lines.push(`      ${sup} has no EnvironmentFile, and the proxy self-loads only relay.env and`);
    lines.push('      webpush.env. Every setting in that file is silently ignored right now:');
    lines.push(`        ${site.keys.join(', ') || '(no KEY= lines)'}`);
    lines.push('      TURN in particular cannot be configured at all, so this box ICE-fails from');
    lines.push('      cellular with no supported remedy.');
  }

  if (turn) lines.push(boxTurnLine(turn));

  if (pin.state === 'pinned') {
    lines.push(`  ✓ session signing key: pinned (${pin.count} key(s)) — the control plane cannot forge a session`);
  } else if (pin.state === 'malformed') {
    lines.push('  ✗ session signing key: TT_SESSION_JWKS is present but is not a usable JWKS.');
    lines.push('      The proxy fails CLOSED on a malformed pin, so this box will refuse sessions.');
    lines.push(`      Fix: remove that line from ${configDir}/relay.env and re-run the installer with`);
    lines.push('      TT_ALLOW_DOWNGRADE=1 (a box already on the current version otherwise stops before the pin step).');
  } else if (pin.state === 'unpinnable') {
    lines.push('  ! session signing key: NOT pinned, and this installer cannot pin it on this platform.');
    lines.push(`      The box therefore trusts whatever ES256 keys auth.${base} serves right now, so a`);
    lines.push('      compromised control plane could mint a session for an already-allowed user.');
    lines.push('      This is not something you can fix by re-running the installer — the macOS branch');
    lines.push('      never reaches the step that writes the pin.');
  } else {
    lines.push('  · session signing key: not pinned (the box trusts the live relay JWKS).');
    lines.push(`      \`${cliName} update\` pins it from a verified signed pin set when one carries the key; it never`);
    lines.push('      captures a live key. To capture one by hand, re-run the installer with');
    lines.push('      TT_ALLOW_DOWNGRADE=1 (a box already on the current version otherwise stops before the pin step).');
  }

  return { lines, degraded: false };
}

export function overrideResolution({ site = {}, relay = {} } = {}) {
  const shadowed = [];
  for (const k of Object.keys(site)) {
    const sv = site[k];
    const rv = relay[k];
    if (sv == null || sv === '') continue;
    if (rv == null || rv === '') continue;
    if (String(sv) === String(rv)) continue;
    shadowed.push(k);
  }
  return { shadowed: shadowed.sort(), winner: 'site.env' };
}

export function overrideResolutionReport({ shadowed = [], winner = 'site.env' } = {}, { configDir = '~/.config/termtether' } = {}) {
  const lines = [];
  if (!shadowed.length) return { lines, degraded: false };
  lines.push(`  ! overrides: ${shadowed.length} key(s) are set in BOTH site.env and relay.env:`);
  lines.push(`        ${shadowed.join(', ')}`);
  lines.push(`      ${winner} wins (the operator's file beats the generated one).`);
  lines.push('      This ORDER WAS REVERSED: before, relay.env won. If this box relied on the old');
  lines.push(`      behaviour, the effective value of those keys has changed. Check ${configDir}/site.env.`);
  return { lines, degraded: false };
}
