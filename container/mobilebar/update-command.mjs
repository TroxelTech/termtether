
import { shellQuote, updateEnvPrefix, attendedUpdateEnvPrefix, UPDATE_FAILED_MARK } from './autoupdate.mjs';

export function updateWindowCommand(cli, env = {}) {
  return 'clear; echo "==> Updating termtether server…"; echo; ' + attendedUpdateEnvPrefix(env)
    + shellQuote(cli) + ' update; ec=$?; echo; '
    + 'if [ "$ec" = 0 ]; then echo "✓ Update complete — press Enter to close this window."; '
    + 'else echo "✗ Update exited with code $ec — press Enter to close this window."; fi; read _';
}

export function autoUpdateCommand({ cli, floor = '', env = {} } = {}) {
  return 'clear; echo "==> auto-updating termtether server…"; echo; '
    + (floor ? `export TT_MIN_VERSION=${shellQuote(floor)}; ` : 'unset TT_MIN_VERSION; ')
    + updateEnvPrefix(env)
    + shellQuote(cli) + ' update; ec=$?; '
    + '[ "$ec" = 0 ] && exit 0; '
    + 'echo; echo "✗ ' + UPDATE_FAILED_MARK + ' (exit $ec) — scroll up for details, press Enter to close."; read _';
}
