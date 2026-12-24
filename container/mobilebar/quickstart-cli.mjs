import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export const QUICKSTART_FILE = 'quickstart.json';

export function quickstartUsage(cli) {
  return `usage: ${cli} highlights [status | --rearm]\n`
    + '  status   whether the box owner has seen the Feature highlights page, and whether the daily one is on (the default)\n'
    + '  --rearm  show it again on the owner\'s next open, and forget what was seen or dismissed\n';
}

export function readSeen(configDir) {
  let d = null;
  try { d = JSON.parse(readFileSync(join(configDir, QUICKSTART_FILE), 'utf8')); } catch (e) { return { seen: false }; }
  if (!d || typeof d !== 'object' || (d.how !== 'done' && d.how !== 'skipped') || typeof d.doneAt !== 'string') return { seen: false };
  return { seen: true, how: d.how, doneAt: d.doneAt, daily: !(d.hl && d.hl.off === true) };
}

export function rearm(configDir) {
  try { unlinkSync(join(configDir, QUICKSTART_FILE)); return true; } catch (e) {
    if (e && e.code === 'ENOENT') return false;
    throw e;
  }
}

export function quickstartCommand(argv, { configDir, cliName = 'termtether', out = (s) => console.log(s), err = (s) => console.error(s) } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  const sub = args[0] || 'status';
  if (args.length > 1) { err(quickstartUsage(cliName)); return 2; }
  if (sub === '--help' || sub === '-h' || sub === 'help') { out(quickstartUsage(cliName)); return 0; }
  if (sub === 'status') {
    const s = readSeen(configDir);
    out(s.seen
      ? `Feature highlights: seen (${s.how === 'done' ? 'Done' : 'skipped'} ${s.doneAt}). One a day in Settings: ${s.daily ? 'on' : 'stopped'}. \`${cliName} highlights --rearm\` starts over.`
      : 'Feature highlights: not seen yet. It shows on the box owner\'s next open while it is on for this box (on by default; TT_QUICKSTART=0 turns it off).');
    return 0;
  }
  if (sub === '--rearm' || sub === 'rearm') {
    try {
      const had = rearm(configDir);
      out(had ? 'Feature highlights re-armed: the page shows on the box owner\'s next open.' : 'Feature highlights was not marked seen: it already shows on the next open.');
      return 0;
    } catch (e) {
      err(`${cliName} highlights: could not remove ${join(configDir, QUICKSTART_FILE)}: ${e && e.message ? e.message : e}`);
      return 1;
    }
  }
  err(quickstartUsage(cliName));
  return 2;
}
