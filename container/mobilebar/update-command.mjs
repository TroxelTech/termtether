
import { shellQuote, updateEnvPrefix, attendedUpdateEnvPrefix, UPDATE_FAILED_MARK } from './autoupdate.mjs';

export function updateJobCommand(cli, env = {}) {
  return attendedUpdateEnvPrefix(env) + shellQuote(cli) + ' update';
}

export function autoUpdateCommand({ cli, floor = '', env = {} } = {}) {
  return 'clear; echo "==> auto-updating termtether server…"; echo; '
    + (floor ? `export TT_MIN_VERSION=${shellQuote(floor)}; ` : 'unset TT_MIN_VERSION; ')
    + updateEnvPrefix(env)
    + shellQuote(cli) + ' update; ec=$?; '
    + '[ "$ec" = 0 ] && exit 0; '
    + 'echo; echo "✗ ' + UPDATE_FAILED_MARK + ' (exit $ec) — scroll up for details, press Enter to close."; read _';
}
