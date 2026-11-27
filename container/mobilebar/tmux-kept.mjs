import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { depById, meetsFloor, parseTmuxVersionOutput } from './depver.mjs';

export const KEPT_TMUX_FLOOR = depById('tmux').floor;
export const PLAIN_TMUX_VERSION_RE = /^\d+\.\d+[a-z]?$/;

export const keptTmuxPath = (home) => `${home}/.local/bin/tmux`;

function readVersion(p) {
  if (!existsSync(p)) return '';
  return execFileSync(p, ['-V'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
}

export function keptTmux(home, { versionOut = readVersion } = {}) {
  if (!home) return null;
  const p = keptTmuxPath(home);
  let out;
  try { out = versionOut(p); } catch { return null; }
  const v = parseTmuxVersionOutput(out);
  if (!v || !PLAIN_TMUX_VERSION_RE.test(v)) return null;
  return meetsFloor(v, KEPT_TMUX_FLOOR) === true ? p : null;
}
