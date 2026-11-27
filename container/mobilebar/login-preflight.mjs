import { dirname } from 'node:path';
import { showUntrusted } from './untrusted-text.mjs';

export function dirWriteError(dir, access) {
  for (let d = dir; ;) {
    try { access(d); return null; } catch (e) {
      const up = dirname(d);
      if (!(e && e.code === 'ENOENT') || up === d) return e || new Error('not writable');
      d = up;
    }
  }
}

export function relayEnvRefusal({ path, read, parse, set, access, cliName = 'termtether', handle = '<handle>' } = {}) {
  const retry = `  Then run \`${cliName} login ${showUntrusted(handle)}\` again.`;
  const kept = '  Nothing was started and nothing was changed: this box\'s current enrolment is still the live one.';
  if (typeof parse !== 'function') {
    return [`\n✗ login REFUSED: cannot load mobilebar/relayenv.mjs, so ${path} could not be saved after login.`,
      kept, `  Run \`${cliName} update\` to repair the install.`, retry];
  }
  let text = '';
  try { text = read(); } catch (e) {
    if (!(e && e.code === 'ENOENT')) {
      return [`\n✗ login REFUSED: cannot read ${path} (${(e && e.code) || 'read failed'}), so login could not save into it.`,
        kept, '  Check that this user owns the file and can read and write it.', retry];
    }
  }
  try { parse(text); } catch (e) {
    const why = String((e && e.message) || e).replace(/^relay\.env:\s*/, '');
    return [`\n✗ login REFUSED: ${path} cannot be read unambiguously (${why}).`,
      '  login would not be able to save the new credential into it.', kept,
      '  Fix or remove that line (every line must be KEY=value, a #comment, or blank, with no key twice).', retry];
  }
  if (typeof set === 'function') {
    try { parse(set(text, 'TT_HANDLE', handle)); } catch (e) {
      const why = String((e && e.message) || e).replace(/^relay\.env:\s*/, '').replace(/^refusing TT_HANDLE — /, '');
      return [`\n✗ login REFUSED: the handle ${showUntrusted(handle)} cannot be saved in ${path} (${why}).`, kept,
        '  A handle has no spaces, quotes or shell characters: use the one shown on your TermTether dashboard.'];
    }
  }
  if (typeof access === 'function') {
    const e = dirWriteError(dirname(path), access);
    if (e) {
      return [`\n✗ login REFUSED: cannot write to ${dirname(path)} (${e.code || 'not writable'}), so login could not save the new credential.`,
        kept, '  Check that this user owns that directory and can write to it.', retry];
    }
  }
  return [];
}
