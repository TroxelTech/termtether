import { shellQuote, attendedUpdateEnvPrefix } from './autoupdate.mjs';

export const SETUP_FLOWS = Object.freeze({
  collab: Object.freeze({ title: 'Turn on collaboration', window: 'collab-setup', steps: Object.freeze([['collab', 'setup']]) }),
  'collab-off': Object.freeze({ title: 'Turn off collaboration', window: 'collab-off', steps: Object.freeze([['collab', 'off']]) }),
  verify: Object.freeze({ title: 'Verify this box with GitHub', window: 'verify-github', steps: Object.freeze([['verify', 'on']]) }),
  'verify-off': Object.freeze({ title: 'Turn off GitHub verification', window: 'verify-off', steps: Object.freeze([['verify', 'off']]) }),
  'gist-delete': Object.freeze({ title: 'Delete the GitHub gist', window: 'gist-delete', steps: Object.freeze([['verify', 'delete']]) }),
  'box-mcp': Object.freeze({ title: 'Add agent access to my agents', window: 'box-mcp-setup', steps: Object.freeze([['box-mcp', 'install'], ['box-mcp', 'register']]) }),
});

export function isSetupFlow(flow) {
  return typeof flow === 'string' && Object.prototype.hasOwnProperty.call(SETUP_FLOWS, flow);
}

export function setupSteps(flow) {
  if (!isSetupFlow(flow)) return null;
  return SETUP_FLOWS[flow].steps.map((argv) => argv.slice());
}

export function setupWindowCommand({ cli, flow, env = {}, back = '' }) {
  const steps = setupSteps(flow);
  if (!steps) throw new Error('unknown setup flow');
  const run = steps.map((argv) => [cli, ...argv].map(shellQuote).join(' ')).join(' && ');
  const home = /^@\d+$/.test(String(back)) ? back : '';
  return 'trap : INT; clear; echo ' + shellQuote('==> ' + SETUP_FLOWS[flow].title) + '; echo; '
    + attendedUpdateEnvPrefix(env)
    + run + '; ec=$?; echo; '
    + 'if [ "$ec" = 0 ]; then echo "Done — press Enter to close."; '
    + 'else echo "✗ Failed (exit $ec). The error is above. Press Enter to close."; fi; read _; '
    + (home ? '[ "$(tmux display-message -p -t "$TMUX_PANE" \'#{window_active}\' 2>/dev/null)" = 1 ] && tmux select-window -t ' + home + ' 2>/dev/null; ' : '')
    + 'exit 0';
}
