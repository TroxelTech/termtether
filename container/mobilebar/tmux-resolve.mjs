export const TMUX_CANDIDATES = Object.freeze(['/opt/homebrew/bin/tmux', '/home/linuxbrew/.linuxbrew/bin/tmux', '/usr/local/bin/tmux', '/snap/bin/tmux', '/usr/bin/tmux']);

export function resolveTmuxBin({ envTmux = '', kept = null, exists, speaks }) {
  if (envTmux) return envTmux;
  const has = (p) => { try { return exists(p); } catch { return false; } };
  const present = [...(kept ? [kept] : []), ...TMUX_CANDIDATES.filter(has)];
  if (!present.length) return 'tmux';
  const talks = (p) => { try { return speaks(p) === true; } catch { return false; } };
  return present.find(talks) || present[0];
}
