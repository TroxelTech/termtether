import { after } from 'node:test';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function withTmp(fn, { prefix = 'tt-test-', mode } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const drop = () => rmSync(dir, { recursive: true, force: true });
  let out;
  try {
    if (mode !== undefined) chmodSync(dir, mode);
    out = fn(dir);
  } catch (e) {
    drop();
    throw e;
  }
  if (out && typeof out.then === 'function') return Promise.resolve(out).finally(drop);
  drop();
  return out;
}

export function tmpDirs(defaultPrefix = 'tt-test-') {
  const made = [];
  after(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
  return (prefix = defaultPrefix) => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    made.push(d);
    return d;
  };
}
