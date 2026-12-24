import * as nodeFs from 'node:fs';
import { execRun, replayRun } from './box-mcp-route.mjs';
import { loadLazyShared } from './shared-modules.mjs';

export const LOOK_DELAYS_MS = Object.freeze([30_000, 60_000, 5 * 60_000, 15 * 60_000]);
const PRINT_TIMEOUT_MS = 5000;
const INSTALL_TIMEOUT_MS = 120_000;

export async function ensureBoxMcpLoaded({ home, configDir, product, uid, cli, env = process.env, load = loadLazyShared, run = execRun, fs = nodeFs }) {
  const install = await load('box-mcp-install.mjs');
  const target = install.unitTarget({ platform: 'darwin', home, product });
  if (target.body == null || !fs.existsSync(target.file)) return { done: true, why: 'not installed' };
  if (install.offSwitch({ configDir, fs })) return { done: true, why: 'off' };
  let silent = false;
  const { state } = await replayRun(
    (r) => install.boxMcpStatus({ platform: 'darwin', home, product, configDir, uid, run: r, fs, registrations: [], env }),
    async (cmd, args) => {
      const r = await run(cmd, args, { timeout: PRINT_TIMEOUT_MS });
      if (r.status < 0) silent = true;
      return r;
    },
  );
  if (state.domain) return { done: true, why: `loaded in ${state.domain}` };
  if (silent) return { done: false, why: 'launchctl did not answer' };
  const r = await run(cli, ['box-mcp', 'install'], { timeout: INSTALL_TIMEOUT_MS });
  if (r.status === install.INSTALL_EXIT.enabled) return { done: true, why: 'it was not loaded after a restart, so it was loaded again' };
  if (r.status === install.INSTALL_EXIT.off) return { done: true, why: 'off' };
  return { done: false, why: `not loaded, and \`box-mcp install\` failed: ${(r.stdout.trim().split('\n').at(-1) || r.stderr.trim().split('\n').at(-1) || r.error || `exit ${r.status}`).trim()}` };
}

export function startBoxMcpBoot({ platform = process.platform, ensure = ensureBoxMcpLoaded, setTimer = setTimeout, log = console.log, ...box }) {
  if (platform !== 'darwin' || !box.uid || !box.cli) return false;
  let last = '';
  const next = (i) => {
    const t = setTimer(async () => {
      let r;
      try { r = await ensure(box); } catch (e) { r = { done: false, why: (e && e.message) || 'failed' }; }
      if (r.why !== last) log(`[termtether/box-mcp] agent at start: ${r.why}`);
      last = r.why;
      if (!r.done) next(i + 1);
    }, LOOK_DELAYS_MS[Math.min(i, LOOK_DELAYS_MS.length - 1)]);
    if (t && t.unref) t.unref();
  };
  next(0);
  return true;
}
