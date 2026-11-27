
const UNSAFE_HOME_RE = /['"\\$#`\u0000-\u001f\u007f]/u;
const SAFE_NOTIFY_BIN_RE = /^[\p{L}\p{N}_./~+@:,=-]+$/u;

export function confHomeProblem(home) {
  const h = String(home ?? '');
  if (!h) return 'home directory is empty';
  return UNSAFE_HOME_RE.test(h) ? 'home directory contains a quote, $, #, backslash, backtick or control character' : '';
}

export function notifyBinProblem(bin) {
  return SAFE_NOTIFY_BIN_RE.test(String(bin ?? '')) ? '' : 'notifier path contains a character that is not safe unquoted in a shell command';
}

function refuse(problem) {
  if (problem) throw new Error(`refusing to write tmux.conf: ${problem}`);
}
export const assertConfHome = (home) => refuse(confHomeProblem(home));
export const assertNotifyBin = (bin) => refuse(notifyBinProblem(bin));
