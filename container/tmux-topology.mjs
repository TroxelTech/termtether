
export const ATTACH_BLOCK_RE = /^case "\$sock" in[\s\S]*?\nfi$/m;

export function attachDerivation(src) {
  const m = ATTACH_BLOCK_RE.exec(String(src == null ? '' : src));
  return m ? m[0] : '';
}

export const COMPARED = ['socketArgs', 'termDir', 'clientsDir', 'lastWsFile', 'lockFileName', 'haltFile', 'resurrectDir'];

export function comparable(resolved) {
  const r = resolved || {};
  return {
    socketArgs: (r.args || []).join(' '),
    termDir: r.termDir || '',
    clientsDir: r.clientsDir || '',
    lastWsFile: r.lastWsFile || '',
    lockFileName: r.lockFileName || '',
    haltFile: r.haltFile || '',
    resurrectDir: r.resurrectDir || '',
  };
}

export function comparePaths(resolved, derived) {
  const ours = comparable(resolved);
  const theirs = derived || {};
  return COMPARED
    .filter((k) => String(theirs[k] == null ? '' : theirs[k]) !== ours[k])
    .map((k) => ({ key: k, proxy: ours[k], helper: String(theirs[k] == null ? '' : theirs[k]) }));
}

export function topologyState({ resolved = {}, exists = {}, server = {}, helper = {} } = {}) {
  const mode = resolved.mode === 'own' ? 'own' : 'shared';
  const paths = ['clientsDir', 'lastWsFile', 'resurrectDir']
    .map((key) => ({ key, path: resolved[key] || '', exists: exists[key] === true }));

  let helperState = 'absent';
  let diffs = [];
  if (helper.present) {
    if (!helper.derived && helper.hasBlock) {
      helperState = 'unreadable';
    } else if (!helper.derived) {
      helperState = 'no-derivation';
    } else {
      diffs = comparePaths(resolved, helper.derived);
      helperState = diffs.length ? 'skew' : 'ok';
    }
  }

  const serverState = ['up', 'down', 'no-tmux'].includes(server.state) ? server.state : 'unknown';
  const degraded = Boolean(resolved.invalid)
    || helperState === 'skew'
    || (helperState === 'no-derivation' && mode === 'own');

  return {
    mode,
    socket: resolved.socket || '',
    invalid: resolved.invalid || '',
    paths,
    server: { state: serverState, socketPath: server.socketPath || '' },
    helper: { state: helperState, diffs },
    degraded,
  };
}

export function topologyReport(state, { cliName = 'termtether', envKey = 'TT_TMUX_SOCKET' } = {}) {
  const lines = [];
  if (!state) return { lines: ['  ? tmux topology: check produced no answer'], degraded: false };

  if (state.invalid) {
    lines.push(`  ✗ tmux topology: ${envKey}=${state.invalid} is not a usable socket name — this install fell back to the SHARED tmux server.`);
    lines.push('      A socket name is 1-32 of [A-Za-z0-9._-] and cannot be "default", "." or "..".');
    lines.push(`      This handle is NOT separated from any other handle on this box. Fix ${envKey} in relay.env and restart the proxy.`);
  } else if (state.mode === 'own') {
    lines.push(`  ✓ tmux topology: own server, socket "${state.socket}" (${envKey}=${state.socket})`);
  } else {
    lines.push(`  ✓ tmux topology: shared server (${envKey} unset) — every handle on this box shares one tmux`);
  }

  for (const p of state.paths) {
    lines.push(`      ${p.exists ? '·' : '-'} ${p.key}: ${p.path}${p.exists ? '' : '  (not created yet)'}`);
  }

  if (state.server.state === 'up') {
    lines.push(`  ✓ tmux server: answering on ${state.server.socketPath || 'that socket'}`);
  } else if (state.server.state === 'down') {
    lines.push('  ? tmux server: no server is answering on that socket yet — normal until the first attach');
  } else if (state.server.state === 'no-tmux') {
    lines.push('  ? tmux server: no tmux on PATH or in ~/.local/bin — cannot check which server is running');
  } else {
    lines.push('  ? tmux server: could not be checked');
  }

  const h = state.helper;
  if (h.state === 'ok') {
    lines.push('  ✓ attach helper: ~/.local/bin/termtether-attach derives the same server and paths the proxy does');
  } else if (h.state === 'absent') {
    lines.push('  ? attach helper: ~/.local/bin/termtether-attach is not installed — nothing to compare');
  } else if (h.state === 'unreadable') {
    lines.push('  ? attach helper: its socket derivation could not be evaluated — cannot compare it with the proxy');
  } else if (h.state === 'no-derivation') {
    const pre688 = '      It has no per-handle socket and can only ever reach the shared server.';
    if (state.mode === 'own') {
      lines.push('  ✗ attach helper: ~/.local/bin/termtether-attach has no socket derivation, but this install is on its own server.');
      lines.push(pre688);
      lines.push(`      Every pane op from the terminal would target the SHARED server while the proxy manages "${state.socket}". Run \`${cliName} update\`.`);
    } else {
      lines.push('  · attach helper: no socket derivation found — an older helper, which derives exactly these shared paths');
    }
  } else {
    lines.push('  ✗ attach helper: ~/.local/bin/termtether-attach disagrees with the proxy about this box\'s tmux server.');
    for (const d of h.diffs) {
      lines.push(`      ${d.key}: proxy ${d.proxy || '(none)'} · helper ${d.helper || '(none)'}`);
    }
    lines.push(`      The terminal and the proxy would drive DIFFERENT tmux servers. Run \`${cliName} update\` to reinstall the helper.`);
  }

  return { lines, degraded: Boolean(state.degraded) };
}
