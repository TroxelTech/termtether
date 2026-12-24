
import { spawnSync } from 'node:child_process';

export const NDC_PLATFORMS = Object.freeze([
  'linux-x64', 'linux-arm64', 'linuxmusl-x64', 'linuxmusl-arm64', 'darwin-x64', 'darwin-arm64',
]);

export function ndcPlatform({ platform, arch, glibc }) {
  if (platform === 'linux' && !glibc) return `linuxmusl-${arch}`;
  return `${platform}-${arch}`;
}

export function ndcDoctorReport({ suffix, version, binPresent, treePresent = false, loadError = '', cliName = 'termtether' }) {
  if (!NDC_PLATFORMS.includes(suffix)) {
    return {
      degraded: true,
      lines: [
        `  ✗ WebRTC: node-datachannel ${version || '(not installed)'} has no build for ${suffix}. Browsers reach a box only over WebRTC.`,
        '    Releases with no WebRTC build for this platform refuse to install here, so updates stop at this version.',
        '    Supported: Linux on x86_64 or 64-bit ARM (glibc or musl), and macOS. On a Raspberry Pi, use a 64-bit OS.',
      ],
    };
  }
  if (!version && treePresent) {
    return { degraded: true, lines: [`  ✗ WebRTC: node-datachannel is missing from the proxy's installed dependencies — run \`${cliName} update\``] };
  }
  if (!version) {
    return { degraded: false, lines: [`  ? WebRTC: node-datachannel is not installed here — \`${cliName} update\` puts it in place`] };
  }
  if (!binPresent) {
    return { degraded: true, lines: [`  ✗ WebRTC: node-datachannel ${version} has no native build in place for ${suffix} — run \`${cliName} update\``] };
  }
  if (loadError) {
    return { degraded: true, lines: [`  ✗ WebRTC: node-datachannel ${version}'s native build for ${suffix} does not load (${loadError}) — run \`${cliName} update\``] };
  }
  return { degraded: false, lines: [`  ✓ WebRTC: node-datachannel ${version} (${suffix}), native build in place`] };
}

export function ndcLoadError(barDir, { spawn = spawnSync, node = process.execPath } = {}) {
  const script = "import('node-datachannel').then(() => { console.log('tt-loaded'); process.exit(0); }, (e) => { console.error('tt-error ' + String(e && e.message || e).split('\\n')[0]); process.exit(1); })";
  const r = spawn(node, ['-e', script], { cwd: barDir, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (String(r.stdout || '').includes('tt-loaded') || (r.error && r.error.code === 'ETIMEDOUT')) return '';
  const said = /^tt-error (.*)$/m.exec(String(r.stderr || ''));
  return (said && said[1]) || (r.error && r.error.message) || (r.signal ? `node was killed by ${r.signal}` : `node exited ${r.status}`);
}

export async function repairNdc({ state, install, restart, log = console.log, error = console.error }) {
  const broken = (s) => s.treePresent && (!s.version || !s.binPresent || !!s.loadError);
  const before = state();
  if (!NDC_PLATFORMS.includes(before.suffix) || !broken(before)) return true;
  log(`==> WebRTC's native build ${before.loadError ? `does not load (${before.loadError})` : 'is missing'}: putting it back`);
  if (!install()) { error('  ✗ WebRTC is still off, so browsers cannot reach this box. Run this again once the problem above is fixed.'); return false; }
  const after = state();
  if (broken(after)) {
    error(`  ✗ WebRTC is still off: the verified native build is in place but does not load here (${after.loadError || 'missing'})`);
    return false;
  }
  const why = await restart();
  if (why) { error(`  ✗ the native build is back, but the proxy did not restart: ${why}`); return false; }
  log('  ✓ WebRTC is back');
  return true;
}
