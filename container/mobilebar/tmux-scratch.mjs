import { execFile } from 'node:child_process';
import { tmuxBin } from './tmux.mjs';
import { tmuxEnv, utf8Args } from './tmux-env.mjs';

const ENV = Object.freeze(tmuxEnv(process.env));

export function scratchTmuxRunner(name) {
  const lead = [...utf8Args(ENV), '-L', String(name), '-f', '/dev/null'];
  const run = (args, cb) => execFile(tmuxBin(), [...lead, ...args], { env: ENV, timeout: 5000, maxBuffer: 1 << 20 }, (err, out, stderr) => {
    if (err) err.stderr = String(stderr || '');
    cb(err, String(out || ''));
  });
  run.socket = `${ENV.TMUX_TMPDIR || '/tmp'}/tmux-${process.getuid()}/${name}`;
  return run;
}

export const SCRATCH_STOP = Object.freeze(['kill-server']);
