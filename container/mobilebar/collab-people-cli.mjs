import { peersPath, isTerminal, storeRefusal } from './collab-peers.mjs';
import {
  createPeopleStore, peoplePath, findId, trustPerson, untrustPerson, unblockId, refuseRequest, resolveLogin, RESOLVE_WHY,
  PEOPLE_FILE_NAME,
} from './collab-people.mjs';
import { showUntrusted } from './untrusted-text.mjs';
import { installPeopleSync } from './sync-wire.mjs';
import { dirname } from 'node:path';

const u = (v) => showUntrusted(v);
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export { resolveLogin };

export const PEOPLE_SUBCOMMANDS = Object.freeze(['trust-person', 'untrust-person', 'refuse', 'unblock']);

export const NO_TTY_PEOPLE_LINES = (verb) => [
  `collab ${verb}: refused, this is not a terminal. Changing who this box trusts is a human step:`,
  'run it yourself in a terminal on this box. An agent cannot trust, untrust, refuse or unblock a person.',
];

export const trustPersonQuestion = (login) => `Type the login ${u(login)} to trust this GitHub account and all its boxes, or press Enter to cancel: `;

async function askLine(question) {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(question); } finally { rl.close(); }
}

async function defaultOwnId(file, opts) {
  try {
    const { githubIdForBox } = await import('./github-identity.mjs');
    return githubIdForBox({ configDir: opts.configDir || dirname(file) });
  } catch { return null; }
}

async function defaultGh() {
  const { createGhApi } = await import('./gh-api.mjs');
  return createGhApi();
}

export async function collabPeopleCommand(argv, opts = {}) {
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  const file = opts.file || peersPath();
  const store = createPeopleStore({ file: opts.peopleFile || peoplePath(file) });
  const sub = argv && argv[0];
  const usage = () => {
    out.error([
      `usage: ${cliName} collab trust-person <github-login>`,
      `       ${cliName} collab untrust-person <github-login|id>`,
      `       ${cliName} collab refuse <handle>`,
      `       ${cliName} collab unblock <github-login|id>`,
    ].join('\n'));
    return 2;
  };
  if (!PEOPLE_SUBCOMMANDS.includes(sub) || !argv || argv.length !== 2) return usage();
  if (!isTerminal(opts)) {
    for (const line of NO_TTY_PEOPLE_LINES(sub)) out.error(line);
    return 1;
  }
  const arg = argv[1];
  const now = opts.now != null ? opts.now : Date.now();
  const refused = (why) => { out.error(storeRefusal(`collab ${sub}`, why, PEOPLE_FILE_NAME)); return 1; };
  if (opts.peopleSync !== false) {
    try { await (opts.installPeopleSync || installPeopleSync)({ configDir: opts.configDir || dirname(file) }); } catch { /* empty */ }
  }
  const unsynced = (r) => {
    if (r && r.synced && r.synced.ok === false) out.error(`collab ${sub}: saved on this box, but not in box sync (${r.synced.refused && r.synced.refused.length ? 'the sync store refused it' : u(r.synced.reason || 'error')}); your other boxes do not get this change`);
  };

  if (sub === 'trust-person') {
    if (!LOGIN_RE.test(arg)) { out.error(`collab trust-person: ${u(arg)} is not a GitHub login`); return 1; }
    const loaded = store.read();
    if (!loaded.ok) return refused(loaded.reason);
    const gh = opts.gh || await defaultGh();
    const who = await resolveLogin(gh, arg);
    if (!who.ok) { out.error(`collab trust-person: ${RESOLVE_WHY[who.reason] || who.reason} (${u(arg)}); nothing was changed`); return 1; }
    if (who.type && who.type !== 'User') {
      out.error(`collab trust-person: @${u(who.login)} is a GitHub ${u(who.type)}, not a person; nothing was changed`);
      return 1;
    }
    const ownId = opts.ownGithubId !== undefined ? opts.ownGithubId : await defaultOwnId(file, opts);
    if (Number.isSafeInteger(ownId) && who.id === ownId) {
      out.error(`collab trust-person: @${u(who.login)} is this box's own GitHub account; your own boxes are accepted already`);
      return 1;
    }
    out.log(`GitHub @${u(who.login)}  id ${who.id}${who.name ? `  name ${u(who.name)}` : ''}`);
    out.log(`profile  https://github.com/${u(who.login)}`);
    out.log('Open the profile and check it is the person you mean: a look-alike login is a different account.');
    out.log('Trusting this account accepts every box whose key its GitHub gist publishes, with no prompt, until you untrust it.');
    if (loaded.doc.blocked[String(who.id)]) out.log('This account is blocked now; trusting it unblocks it.');
    if (loaded.doc.people[String(who.id)]) out.log('This account is trusted already; confirming renews it.');
    const ask = typeof opts.ask === 'function' ? opts.ask : askLine;
    let typed = '';
    try { typed = String(await ask(trustPersonQuestion(who.login)) ?? '').trim(); } catch { typed = ''; }
    if (typed.toLowerCase() !== who.login.toLowerCase()) {
      out.error(`collab trust-person: not confirmed (you did not type ${u(who.login)}); nothing was changed`);
      return 1;
    }
    const r = store.update((doc) => trustPerson(doc, { id: who.id, login: who.login, now }));
    if (!r.ok) return refused(r.reason);
    unsynced(r);
    out.log(`trusted GitHub @${u(who.login)} (id ${who.id}). A channel waiting on them re-checks within a few seconds.`);
    return 0;
  }

  if (sub === 'untrust-person' || sub === 'unblock') {
    const loaded = store.read();
    if (!loaded.ok) return refused(loaded.reason);
    const map = sub === 'untrust-person' ? loaded.doc.people : loaded.doc.blocked;
    const id = findId(map, arg);
    if (!id) {
      out.error(`collab ${sub}: no ${sub === 'unblock' ? 'blocked account' : 'trusted person'} matches ${u(arg)} (\`${u(cliName)} collab peers\` lists them)`);
      return 1;
    }
    const login = map[id].login;
    const r = store.update((doc) => (sub === 'untrust-person' ? untrustPerson(doc, id) : unblockId(doc, id)));
    if (!r.ok) return refused(r.reason);
    unsynced(r);
    out.log(sub === 'untrust-person'
      ? `untrusted GitHub @${u(login)} (id ${id}). Live channels with their boxes end within a few seconds; a new contact is a first contact again.`
      : `unblocked GitHub @${u(login)} (id ${id}). Their next contact is a first-contact request again.`);
    return 0;
  }

  if (!HANDLE_RE.test(arg)) { out.error(`collab refuse: refusing handle ${u(arg)}`); return 1; }
  const r = refuseRequest({ peersFile: file, store, handle: arg, now });
  if (!r.ok) {
    if (r.why === 'no-request') { out.error(`collab refuse: no first-contact request from ${u(arg)}`); return 1; }
    if (r.why === 'pin-store') { out.error(storeRefusal('collab refuse', r.reason)); return 1; }
    return refused(r.reason);
  }
  if (!r.pinWrite.ok) out.error(storeRefusal('collab refuse', r.pinWrite.reason));
  unsynced(r);
  const p = { login: r.login, github_id: r.github_id };
  out.log(`refused ${u(arg)}: blocked GitHub @${u(p.login)} (id ${p.github_id}). No request from that account reaches you until \`${u(cliName)} collab unblock ${p.github_id}\`.`);
  return 0;
}
