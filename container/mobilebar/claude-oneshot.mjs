
export const CLAUDE_ONESHOT_FLAGS = Object.freeze([
  '--tools', '',
  '--setting-sources', '',
  '--strict-mcp-config',
  '--safe-mode',
  '--permission-mode', 'dontAsk',
  '--no-session-persistence',
]);

export function claudeOneShot({ bin, model, home, cwd, path, timeoutMs, input }) {
  if (!bin || !model || !home || !cwd || !path) throw new Error('claudeOneShot: bin, model, home, cwd and path are required');
  if (typeof model !== 'string' || model.startsWith('-')) throw new Error('claudeOneShot: bad model');
  const norm = (s) => String(s).replace(/\/+$/, '');
  if (norm(cwd) === norm(home)) throw new Error('claudeOneShot: cwd must not be HOME');
  if (!(timeoutMs > 0)) throw new Error('claudeOneShot: timeoutMs is required');
  if (typeof input !== 'string' || !input.trim()) throw new Error('claudeOneShot: input is required');
  if (input.trimStart().startsWith('/')) throw new Error('claudeOneShot: input must not start with "/" (it would run a slash command)');
  return {
    bin,
    args: ['-p', '--model', model, ...CLAUDE_ONESHOT_FLAGS],
    opts: { env: { HOME: home, PATH: path, TT_TTS: '1' }, cwd },
    timeoutMs,
    stdin: input,
  };
}
