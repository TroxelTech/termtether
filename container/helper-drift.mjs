
import { createHash } from 'node:crypto';

export function legacyClientCids(records) {
  return (records || [])
    .filter((r) => r && typeof r.cid === 'string' && r.cid)
    .filter((r) => {
      const parts = String(r.raw == null ? '' : r.raw).trim().split(/\s+/);
      return parts.length < 2 || !/^\d{1,10}$/.test(parts[1] || '');
    })
    .map((r) => r.cid);
}

export const HELPER_VERSION_MARKER = 'tt-helper-version';
const VERSION_RE = new RegExp(`^#\\s*${HELPER_VERSION_MARKER}:\\s*(\\S+)\\s*$`, 'm');
const VERSION_LINE_RE = new RegExp(`^# ${HELPER_VERSION_MARKER}: \\S+\\n(?:# tt-helper-product: \\S+\\n)?`, 'gm');

export function helperVersion(text) {
  const m = VERSION_RE.exec(String(text == null ? '' : text));
  return m ? m[1] : null;
}

export function stripHelperVersion(text) {
  return String(text == null ? '' : text).replace(VERSION_LINE_RE, '');
}

export function stampFreeSha(text) {
  if (text == null) return null;
  return createHash('sha256').update(stripHelperVersion(text)).digest('hex');
}

export function compareVersions(a, b) {
  const f = (v) => String(v == null ? '' : v).split('.').map((x) => parseInt(x, 10) || 0);
  const x = f(a), y = f(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

export function helperState({ shipped, installed, skip, present, version, agentVersion }) {
  if (skip) return 'skipped';
  if (installed == null) return present ? 'unmarked' : 'uninstalled';
  if (shipped == null) return 'unshipped';
  if (shipped === installed) return 'ok';
  if (version && agentVersion && compareVersions(version, agentVersion) > 0) return 'newer';
  return 'stale';
}

export const HELPER_SRC_MARKER = 'tt-helper-src-sha';
const MARKER_RE = new RegExp(`^#\\s*${HELPER_SRC_MARKER}:\\s*([0-9a-f]{64})\\s*$`, 'm');

export function markerSha(text) {
  const m = MARKER_RE.exec(String(text == null ? '' : text));
  return m ? m[1] : null;
}

export const HELPER_INSTALLER_LINUX = 'install-helpers.sh';
export const HELPER_INSTALLER_MAC = 'install-helpers-macos.sh';
export function helperInstallerName(isMac) { return isMac ? HELPER_INSTALLER_MAC : HELPER_INSTALLER_LINUX; }

export function helperChecks({ isMac = false, container = '', bin = '', sha = () => null, text = () => null, peers = [], agentVersion = '' } = {}) {
  const at = (dir, f) => `${String(dir).replace(/\/+$/, '')}/${f}`;
  const shippedIn = (dir, f) => (dir ? sha(at(dir, f)) : null);
  const shipped = (f) => shippedIn(container, f);
  const peersFor = (f) => (peers || [])
    .filter((p) => p && p.product)
    .map((p) => ({ product: p.product, shipped: shippedIn(p.container, f) }));
  if (isMac) {
    const installed = text(at(bin, 'tt-attach'));
    return [{
      name: 'tt-attach',
      shipped: shipped(HELPER_INSTALLER_MAC),
      installed: markerSha(installed),
      present: installed != null,
      peers: peersFor(HELPER_INSTALLER_MAC),
      version: helperVersion(installed),
      agentVersion,
    }, {
      name: 'termtether-attach',
      shipped: shipped('termtether-attach.sh'),
      installed: sha(at(bin, 'termtether-attach')),
      peers: peersFor('termtether-attach.sh'),
      version: helperVersion(text(at(bin, 'termtether-attach'))),
      agentVersion,
    }];
  }
  return [
    { name: 'termtether-attach', src: 'termtether-attach.sh' },
    { name: 'termtether-title-watch', src: 'termtether-title-watch.sh' },
  ].map((h) => ({
    name: h.name,
    shipped: shipped(h.src),
    installed: sha(at(bin, h.name)),
    peers: peersFor(h.src),
    version: helperVersion(text(at(bin, h.name))),
    agentVersion,
  }));
}

export function sharedHelperNote({ state, installed, shipped, peers = [] } = {}) {
  const others = (peers || []).filter((p) => p && p.product);
  if (!others.length) return null;
  const differing = others.filter((p) => p.shipped !== shipped);
  const names = (list) => list.map((p) => p.product).sort();
  if (state === 'ok') {
    return differing.length
      ? { kind: 'ahead', products: names(differing) }
      : { kind: 'aligned', products: names(others) };
  }
  if (state === 'stale' || state === 'unmarked') {
    const writer = installed == null ? null : others.find((p) => p.shipped != null && p.shipped === installed);
    return writer
      ? { kind: 'written-by-peer', products: [writer.product] }
      : { kind: 'skew', products: names(differing.length ? differing : others) };
  }
  return null;
}

export function containerProbeNames(isMac) {
  return [helperInstallerName(isMac), 'termtether-attach.sh'];
}

export function resolveContainer({ isMac = false, find = () => null } = {}) {
  for (const name of containerProbeNames(isMac)) {
    const dir = find(name);
    if (dir) return dir;
  }
  return '';
}

export function helperRefreshPlan({ isMac = false, containerDir = '' } = {}) {
  const script = helperInstallerName(isMac);
  return {
    script,
    path: containerDir ? `${containerDir.replace(/\/+$/, '')}/${script}` : script,
    env: { TT_SRC: containerDir },
  };
}

export const NOTIFY_HOOKS_INSTALLER = 'notify/install-hooks.sh';

export const AGENT_OPTION_HELPER = 'termtether-agent-option';
export function agentOptionCheck({ home = '', executable = () => false, cliName = 'termtether' } = {}) {
  const paths = [`${String(home).replace(/\/+$/, '')}/.local/bin/${AGENT_OPTION_HELPER}`, `/usr/local/bin/${AGENT_OPTION_HELPER}`];
  const found = paths.find((p) => executable(p));
  if (found) return { lines: [`  ✓ ${AGENT_OPTION_HELPER}: installed (${found})`], degraded: false, fixable: false };
  return {
    lines: [
      `  ✗ ${AGENT_OPTION_HELPER}: NOT INSTALLED (looked in ${paths.join(' and ')}).`,
      '      The agent hooks and the Claude title hook cannot name their panes, so the box cannot tell agent panes apart.',
      `      Fix: \`${cliName} update\` (it re-runs ${NOTIFY_HOOKS_INSTALLER}).`,
    ],
    degraded: true,
    fixable: true,
  };
}
export function notifyHooksRefreshPlan({ isMac = false, srcRoot = '', env = {} } = {}) {
  if (!isMac || !srcRoot) return null;
  const runEnv = { ...env };
  delete runEnv.TT_NOTIFY_BIN;
  return {
    script: NOTIFY_HOOKS_INSTALLER,
    path: `${srcRoot.replace(/\/+$/, '')}/${NOTIFY_HOOKS_INSTALLER}`,
    env: runEnv,
  };
}

export function driftReport({ helpers = [], legacyCids = [], cliName = 'termtether', installerScript = HELPER_INSTALLER_LINUX, isMac = false } = {}) {
  const lines = [];
  let degraded = false;
  let fixable = false;
  const fix = () => {
    lines.push(`      Fix: \`${cliName} update\` (or re-run container/${installerScript}).`);
    if (isMac) lines.push('      No sudo and no plist change: the helper is a user file in ~/.local/bin.');
  };
  const shared = (h, state) => {
    const n = sharedHelperNote({ ...h, state });
    if (!n) return;
    const who = n.products.join(', ');
    const plural = n.products.length > 1;
    if (n.kind === 'aligned') {
      lines.push(`      Shared with ${who} under this user — ${plural ? 'they ship' : 'it ships'} the same ${h.name}, so the one file fits every product here.`);
    } else if (n.kind === 'ahead') {
      lines.push(`  ⚠ ${h.name}: ${who} ${plural ? 'are' : 'is'} installed under this user and ${plural ? 'ship' : 'ships'} a DIFFERENT ${h.name}.`);
      lines.push('      ~/.local/bin is shared by every product under one account and the last installer to');
      lines.push(`      run owns it, so the next install or update on either side flips which product matches.`);
      lines.push('      Not a fault today — but keep them on the same release: one shared helper that fits only');
      lines.push('      one of its consumers is the shared-helper skew, which can break BOTH products at once.');
    } else if (n.kind === 'written-by-peer') {
      lines.push(`      Written by ${who}, installed under this same user and at a different release.`);
      lines.push(`      ~/.local/bin is shared and the last installer to run owns it, so updating only this`);
      lines.push(`      product just moves the staleness onto ${who}. Update BOTH.`);
    } else {
      lines.push(`      ${who} ${plural ? 'are' : 'is'} also installed under this user and ${plural ? 'share' : 'shares'} ~/.local/bin.`);
      lines.push('      Update BOTH — whichever installer runs last owns this file.');
    }
  };
  for (const h of helpers) {
    const state = helperState(h);
    if (state === 'ok') {
      lines.push(`  ✓ ${h.name}: matches this release`);
      shared(h, state);
    } else if (state === 'newer') {
      lines.push(`  ⚠ shared helper ${h.name} was written by a newer TermTether (${h.version}); this product is older (${h.agentVersion}), so update it.`);
      lines.push(`      Fix: \`${cliName} update\`. Its installer will not overwrite the newer helper (TT_FORCE_HELPER_DOWNGRADE=1 would).`);
    } else if (state === 'skipped') lines.push(`  · ${h.name}: generated by the platform installer — not byte-compared`);
    else if (state === 'unshipped') lines.push(`  ? ${h.name}: no shipped copy to compare (older layout)`);
    else if (state === 'uninstalled') {
      lines.push(`  ✗ ${h.name}: NOT INSTALLED.`);
      fix();
    } else if (state === 'unmarked') {
      lines.push(`  ✗ ${h.name}: STALE — no ${HELPER_SRC_MARKER} marker, so it was written by an installer older than this release.`);
      shared(h, state);
      fix();
    } else if (state === 'stale') {
      lines.push(`  ✗ ${h.name}: STALE — this box runs a helper this release did not ship.`);
      shared(h, state);
      fix();
    }
    if (state === 'stale' || state === 'unmarked' || state === 'uninstalled') { degraded = true; fixable = true; }
  }
  if (legacyCids.length) {
    degraded = true;
    lines.push(`  ✗ ${legacyCids.length} client record(s) without a pid — per-tab targeting is failing closed:`);
    lines.push('      @@split, the pane sheet (break/join/pull) and the `mine` flag all resolve to nothing.');
    lines.push(`      This is the shared-helper skew signature. Fix the helper, then RECONNECT the tab (an open tab`);
    lines.push('      already ran the old script).');
  }
  return { lines, degraded, fixable };
}
