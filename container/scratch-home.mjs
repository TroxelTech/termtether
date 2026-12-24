import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEARED, scratchEnv } from './scratch-env.mjs';

export const SCRATCH_HOME = mkdtempSync(join(tmpdir(), 'tt-home-'));
process.on('exit', () => {
  try { rmSync(SCRATCH_HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (e) { console.error(`scratch-home: left ${SCRATCH_HOME} behind (${e.code || e.message})`); }
});
const env = scratchEnv(process.env, SCRATCH_HOME);
for (const k of CLEARED) delete process.env[k];
Object.assign(process.env, env);
