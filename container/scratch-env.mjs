import { lstatSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CLEARED = ['TT_HOME', 'TT_SITE_ENV', 'TT_CONFIG_DIR', 'TT_RELAY_ENV', 'TT_IDENTITY_FILE', 'TT_HANDLE', 'TT_CONNECTOR_CRED',
  'TT_INSTALL_LOG', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'TMUX', 'TMUX_PANE', 'TT_TMUX_SOCKET'];

export function scratchTmuxDir(dir = `/var/tmp/tt-test-tmux-${process.getuid()}`) {
  try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid()) throw new Error(`${dir} is not a folder of this user: tests cannot keep away from the live tmux server`);
  utimesSync(dir, new Date(), new Date());
  return dir;
}

export function scratchEnv(env, home) {
  const cfg = join(home, '.config', 'termtether');
  mkdirSync(cfg, { recursive: true, mode: 0o700 });
  writeFileSync(join(cfg, 'relay.env'), '', { mode: 0o600 });
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !CLEARED.includes(k))), HOME: home, TMUX_TMPDIR: scratchTmuxDir() };
}
