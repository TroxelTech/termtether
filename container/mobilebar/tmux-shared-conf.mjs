import nodeFs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomicWith } from './atomic-write.mjs';
import {
  sharedConfPath, overridePath, renderSharedConf, ownerSetOptions, skippedInShared, hasSourceLine,
  newerTemplateProblem,
} from './tmux-conf.mjs';

export const OVERRIDE_TEXT = '# termtether: TermTether settings override ~/.tmux.conf (Settings → tmux). Delete this file to turn it off.\n';

export function readOverride(home, fs = nodeFs) {
  const p = overridePath(home);
  try { return !!p && fs.existsSync(p); } catch { return false; }
}

export function refreshSharedConf({ platform, home, conf, fs = nodeFs, own = false }) {
  const path = sharedConfPath(home);
  if (!path) return null;
  let cur;
  try { cur = String(fs.readFileSync(path, 'utf8')); } catch { return null; }
  let text;
  try { text = renderSharedConf({ platform, home, conf: String(conf || ''), override: readOverride(home, fs), current: own ? null : cur }); } catch { return null; }
  if (text === cur) return { path, text, changed: false };
  writeFileAtomicWith(fs, path, text, { mode: 0o644 });
  return { path, text, changed: true };
}

export function setOverride({ home, on, fs = nodeFs }) {
  const p = overridePath(home);
  if (!p) throw new Error('no home for ~/.tmux');
  const was = readOverride(home, fs);
  if (!!on === was) return false;
  if (on) {
    fs.mkdirSync(dirname(p), { recursive: true });
    writeFileAtomicWith(fs, p, OVERRIDE_TEXT, { mode: 0o644 });
  } else {
    fs.unlinkSync(p);
  }
  return true;
}

export function sharedStatus({ platform, home, conf, fs = nodeFs }) {
  const text = String(conf || '');
  const override = readOverride(home, fs);
  const owner = ownerSetOptions(text);
  let cur = null;
  try { cur = String(fs.readFileSync(sharedConfPath(home), 'utf8')); } catch { /* empty */ }
  const problem = cur === null ? 'not newer' : newerTemplateProblem(cur, { platform, home });
  const newer = problem === '';
  const unusable = newer || problem === 'not newer' ? '' : problem;
  let want = null;
  try { want = renderSharedConf({ platform, home, conf: text, override, current: cur }); } catch { /* empty */ }
  return {
    loaded: hasSourceLine(text),
    override,
    ownerSet: [...owner.names].sort(),
    unresolved: owner.unresolved,
    exists: cur !== null,
    skipped: cur === null ? [] : skippedInShared(cur),
    newer,
    unusable,
    stale: cur !== null && want !== null && cur !== want,
  };
}

const isMain = () => {
  try { return !!process.argv[1] && nodeFs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
};
if (isMain()) {
  const [cmd, platform, home] = process.argv.slice(2);
  if (cmd !== 'refresh-own' || !platform || !home) {
    process.stderr.write('usage: tmux-shared-conf.mjs refresh-own <linux|darwin> <home>\n');
    process.exit(2);
  }
  let conf = '';
  try { conf = nodeFs.readFileSync(join(home, '.tmux.conf'), 'utf8'); } catch { /* empty */ }
  let r = null;
  try { r = refreshSharedConf({ platform, home, conf, own: true }); } catch (e) { process.stderr.write(`tmux config: ${(e && e.message) || e}\n`); }
  process.stdout.write((r ? (r.changed ? 'refreshed' : 'unchanged') : 'none') + '\n');
}
