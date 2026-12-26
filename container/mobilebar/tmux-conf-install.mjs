import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, copyFileSync, lstatSync, rmSync, statSync, chmodSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  tmuxConfPath, tmuxConfBackupPath, sharedConfPath, overridePath, renderSharedConf, stockUserConf,
  composeRestore, isStockConf, ANY_STOCK_RE, hasSourceLine, addSourceLine, SOURCE_LINE,
  ownerLinesOfStock, withOwnerLines,
} from './tmux-conf.mjs';

export function linkedMarkerPath(home) {
  const p = sharedConfPath(home);
  return p ? join(dirname(p), 'termtether.linked') : '';
}
const LINKED_TEXT = '# termtether linked your ~/.tmux.conf to ~/.tmux/termtether.conf. If you delete its line, no termtether\n# install or update puts it back. termtether uninstall removes this file.\n';
import { confHomeProblem } from './tmux-conf-safety.mjs';

export function installPlan({ platform, home, existing, override = false, current = null }) {
  const problem = confHomeProblem(String(home || '').replace(/\/+$/, ''));
  if (problem) return { did: 'refused', problem };
  const plan = (did, conf, extra = {}) => ({
    did, ...extra, ...(conf !== undefined ? { conf } : {}),
    shared: renderSharedConf({ platform, home, conf: conf !== undefined ? conf : existing, override, current }),
  });
  if (existing === null || existing === undefined) return plan('wrote', stockUserConf({ platform, home }));
  if (isStockConf(existing)) return plan('kept');
  if (ANY_STOCK_RE.test(existing)) {
    const v4 = composeRestore({ platform, home, existing, generateNotify: false });
    return plan('upgraded', withOwnerLines(v4, ownerLinesOfStock({ platform, home, existing })), { backup: true });
  }
  if (hasSourceLine(existing)) return plan(existing.split('\n').includes(SOURCE_LINE) ? 'kept-linked' : 'kept');
  return plan('linked', addSourceLine(existing), { backup: true });
}

function writeAtomic(path, text, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.tt-${process.pid}`);
  try {
    writeFileSync(tmp, text, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function applyInstall({ platform, home }) {
  const conf = tmuxConfPath(home);
  let existing = null;
  let mode = 0o644;
  if (existsSync(conf) || isLink(conf)) {
    if (isLink(conf)) throw new Error('~/.tmux.conf is a symlink; not changing it');
    existing = readFileSync(conf, 'utf8');
    mode = statSync(conf).mode & 0o7777;
  }
  let current = null;
  try { current = readFileSync(sharedConfPath(home), 'utf8'); } catch { /* empty */ }
  const plan = installPlan({ platform, home, existing, override: existsSync(overridePath(home)), current });
  if (plan.did === 'refused') return plan;
  writeAtomic(sharedConfPath(home), plan.shared);
  if (plan.backup) {
    const bak = tmuxConfBackupPath(home);
    if (!existsSync(bak) && !isLink(bak)) copyFileSync(conf, bak);
    else if (plan.did === 'upgraded' && !sameBytes(bak, existing)) {
      let n = 0;
      let extra = `${bak}-4`;
      while (existsSync(extra) || isLink(extra)) {
        if (sameBytes(extra, existing)) { extra = ''; break; }
        extra = `${bak}-4.${++n}`;
      }
      if (extra) { copyFileSync(conf, extra); plan.extraBackup = extra; }
    }
  }
  if (plan.conf !== undefined) writeAtomic(conf, plan.conf, mode);
  if (plan.did === 'linked' || plan.did === 'kept-linked') writeAtomic(linkedMarkerPath(home), LINKED_TEXT);
  return plan;
}

function sameBytes(path, text) {
  try { return !isLink(path) && readFileSync(path, 'utf8') === text; } catch { return false; }
}

function isLink(p) {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [platform, home] = process.argv.slice(2);
  if (!platform || !home) {
    process.stderr.write('usage: tmux-conf-install.mjs <linux|darwin> <home>\n');
    process.exit(2);
  }
  try {
    const plan = applyInstall({ platform, home });
    process.stdout.write(plan.did + '\n');
    if (plan.problem) process.stderr.write(plan.problem + '\n');
  } catch (e) {
    process.stderr.write(`tmux config: ${(e && e.message) || e}\n`);
    process.exit(1);
  }
}
