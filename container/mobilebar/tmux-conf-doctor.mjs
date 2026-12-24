import { ANY_STOCK_RE, isStockConf } from './tmux-conf.mjs';
import { loadsContinuum } from './tmux-conf-edit.mjs';

export function tmuxConfReport({ conf, status, linked = false, cliName = 'termtether' }) {
  const lines = [];
  if (conf === null || conf === undefined) {
    lines.push(`  ⚠ ~/.tmux.conf does not exist: tmux runs without termtether's settings and session persistence (autosave is off). \`${cliName} update\` writes it.`);
    return { lines };
  }
  if (ANY_STOCK_RE.test(conf) && !isStockConf(conf)) {
    lines.push(`  ✓ ~/.tmux.conf is an older termtether stock file (it carries its own settings); \`${cliName} update\` moves it to the current one`);
    return { lines };
  }
  const st = status || {};
  const why = linked ? ' (removed by you)' : '';
  if (!st.loaded) {
    lines.push(`  ⚠ ~/.tmux.conf does not load ~/.tmux/termtether.conf${why}: termtether's tmux settings are not applied`);
    if (loadsContinuum(conf)) lines.push('  ✓ session persistence: ~/.tmux.conf loads tmux-continuum itself');
    else lines.push('  ⚠ no session persistence: autosave is off, and sessions are not restored after a reboot');
    return { lines };
  }
  if (!st.exists) {
    lines.push(`  ⚠ ~/.tmux/termtether.conf is missing: tmux runs without termtether's settings and session persistence (autosave is off). \`${cliName} update\` writes it.`);
    return { lines };
  }
  lines.push('  ✓ ~/.tmux.conf loads termtether\'s settings and session persistence');
  if (st.override) lines.push('  ✓ TermTether settings override ~/.tmux.conf (Settings → tmux): termtether\'s values win where both set an option');
  else if ((st.skipped || []).length) lines.push(`  ✓ your ~/.tmux.conf wins for ${st.skipped.join(', ')}: termtether leaves those out`);
  if ((st.unresolved || []).length) {
    lines.push(`  ✓ ~/.tmux.conf uses ${st.unresolved.join(', ')}: an option set that way is not seen, so termtether's value applies to it`);
  }
  if (st.newer) lines.push('  ✓ ~/.tmux/termtether.conf has a newer termtether release\'s settings (the other product\'s): kept, with your options still yours');
  if (st.unusable) lines.push(`  ⚠ ~/.tmux/termtether.conf is stamped by a newer termtether release, but ${st.unusable}: termtether writes it again from this release's settings (\`${cliName} update\`, or a save in Settings → tmux)`);
  if (st.stale) {
    lines.push(`  ⚠ ~/.tmux/termtether.conf is out of date for your ~/.tmux.conf (edited since): \`${cliName} update\` brings it up to date, and so does saving in Settings → tmux`);
  }
  return { lines };
}
