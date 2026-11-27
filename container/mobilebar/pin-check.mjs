
import { matchPin } from './bootstrap-pin.mjs';

export const MAX_FILES = 8;
const HEX64 = /^[0-9a-f]{64}$/;

export function pinCheckAnswer({ params, enforced, pin, source = '', seq = 0 }) {
  const files = [];
  const asked = params && typeof params.getAll === 'function' ? params.getAll('f') : [];
  for (const raw of asked.slice(0, MAX_FILES)) {
    const s = String(raw || '');
    const i = s.lastIndexOf(' ');
    if (i <= 0) continue;
    const path = s.slice(0, i), sha = s.slice(i + 1).toLowerCase();
    if (!path.startsWith('/') || path.length > 200 || !HEX64.test(sha)) continue;
    let state = 'no-path', newest = '';
    // SAFETY: "pinned" only for a hash the enforced set lists for that exact path; with no pin, or pins off, nothing is pinned.
    const entry = enforced && pin && Array.isArray(pin.files) ? pin.files.find((f) => f.path === path) : null;
    if (entry) {
      state = matchPin(pin, path, sha) ? 'pinned' : 'unpinned';
      newest = String((entry.sha256 || [])[0] || '');
    }
    files.push(newest ? { path, sha256: sha, state, newest } : { path, sha256: sha, state });
  }
  return { v: 1, enforced: !!(enforced && pin), source: enforced && pin ? String(source || '') : '', seq: enforced && pin ? Number(seq) || 0 : 0, files };
}
