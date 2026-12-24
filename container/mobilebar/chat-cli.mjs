
import { retentionDaysOk } from './chat-retain.mjs';
import { chatSwitchOn } from './chat-switch.mjs';
import { chatProductOf, chatStateDir, readRetention, setChatOptOut, setRetentionDays } from './chat-store.mjs';

export const CHAT_SUBCOMMANDS = Object.freeze(['status', 'retention', 'opt-out']);
const DAYS_RE = /^[1-9][0-9]*$/;

function pathsOf(opts) {
  return {
    configDir: opts.configDir,
    stateDir: opts.stateDir || chatStateDir(opts.env, opts.home, chatProductOf(opts.configDir)),
  };
}

const daysText = (n) => (n === 1 ? '1 day' : `${n} days`);

function status(out, paths, opts) {
  const kept = readRetention(paths);
  if (!kept.ok) {
    out.error(`chat status: settings ${kept.rule}`);
    return 1;
  }
  const on = (opts.switchOn || chatSwitchOn)({ configDir: paths.configDir, env: opts.env });
  out.log(on ? 'chat: on' : 'chat: off (turn it on in Settings, Social, Chat)');
  out.log(`retention: ${daysText(kept.days)}${kept.source === 'default' ? ' (default)' : ''}`);
  out.log(kept.opt_out ? 'opt-out: on (this box keeps no chat history)' : 'opt-out: off');
  return 0;
}

function retention(out, text, paths) {
  if (!DAYS_RE.test(text) || !retentionDaysOk(Number(text))) {
    out.error('chat retention: days must be an integer from 1 to 3650');
    return 1;
  }
  const wrote = setRetentionDays(Number(text), paths);
  if (!wrote.ok) {
    out.error(`chat retention: ${wrote.rule}`);
    return 1;
  }
  out.log(`retention: ${daysText(Number(text))}`);
  return 0;
}

function optOut(out, word, paths) {
  const wrote = setChatOptOut(word === 'on', paths);
  if (!wrote.ok) {
    out.error(`chat opt-out: ${wrote.rule}`);
    return 1;
  }
  out.log(word === 'on' ? 'opt-out: on (this box keeps no chat history)' : 'opt-out: off');
  return 0;
}

export function chatCommand(argv, opts = {}) {
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  const usage = () => {
    out.error([
      `usage: ${cliName} chat status`,
      `       ${cliName} chat retention <days>`,
      `       ${cliName} chat opt-out <on|off>`,
    ].join('\n'));
    return 2;
  };
  const sub = argv && argv[0];
  if (!CHAT_SUBCOMMANDS.includes(sub)) return usage();
  const takesWord = sub === 'retention' || sub === 'opt-out';
  if (takesWord ? argv.length !== 2 : argv.length !== 1) return usage();
  if (sub === 'opt-out' && argv[1] !== 'on' && argv[1] !== 'off') return usage();
  if (!opts.configDir) {
    out.error('chat: missing config directory');
    return 1;
  }
  const paths = pathsOf(opts);
  if (sub === 'status') return status(out, paths, opts);
  if (sub === 'retention') return retention(out, argv[1], paths);
  return optOut(out, argv[1], paths);
}
