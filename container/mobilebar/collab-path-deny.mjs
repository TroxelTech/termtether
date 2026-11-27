import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { sep } from 'node:path';

const DATA_VOLUME = '/System/Volumes/Data';
const within = (p, root) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

export function homeSegmentsRefusal(segs, platform = process.platform) {
  const s = (segs || []).map((x) => String(x).toLowerCase());
  if (s[0] !== 'library') return null;
  if (platform === 'darwin') return '~/Library (macOS autostart items and keychains)';
  if (s[1] === 'launchagents') return '~/Library/LaunchAgents (autostart items)';
  return null;
}

export function homeDirs(home = process.env.HOME || homedir(), realpath = realpathSync) {
  if (!home) return [];
  const out = [home];
  try { const r = realpath(home); if (r !== home) out.push(r); } catch { /* empty */ }
  return out;
}

export function homePathRefusal(p, { homes = homeDirs(), platform = process.platform } = {}) {
  const mac = platform === 'darwin';
  const fold = (x) => (mac ? String(x).normalize('NFD').toLowerCase() : String(x));
  const fp = fold(p);
  const all = mac ? homes.flatMap((h) => (h ? [h, DATA_VOLUME + h] : [])) : homes;
  for (const h of all) {
    if (!h) continue;
    const fh = fold(h);
    if (!within(fp, fh)) continue;
    const why = homeSegmentsRefusal(fp.slice(fh.length).split(sep).filter(Boolean), platform);
    if (why) return why;
  }
  return null;
}
