import { peersPath, isTerminal, storeRefusal } from './collab-peers.mjs';
import {
  createPeopleStore, peoplePath, findId, trustPerson, untrustPerson, unblockId, refuseRequest, resolveLogin, RESOLVE_WHY,
  PEOPLE_FILE_NAME, LOGIN_RE, profileUrl, CHAIN_ID_RE, removeChainPerson, unblockChain,
} from './collab-people.mjs';
import { showUntrusted } from './untrusted-text.mjs';
import { installPeopleSync } from './sync-wire.mjs';
import { dirname } from 'node:path';

const u = (v) => showUntrusted(v);
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export { resolveLogin, LOGIN_RE };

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

async function defaultGh(base) {
  const { createGhApi } = await import('./gh-api.mjs');
  return createGhApi({ base });
}

export async function previewTrustPerson(login, opts = {}) {
  const file = opts.file || peersPath();
  const store = opts.store || createPeopleStore({ file: opts.peopleFile || peoplePath(file) });
  if (typeof login !== 'string' || !LOGIN_RE.test(login)) return { ok: false, reason: 'login' };
  const loaded = store.read();
  if (!loaded.ok) return { ok: false, reason: 'store', storeReason: loaded.reason };
  const gh = opts.gh || await defaultGh(opts.base);
  const who = await resolveLogin(gh, login);
  if (!who.ok) return { ok: false, reason: who.reason || 'unreachable' };
  if (who.type && who.type !== 'User') return { ok: false, reason: 'not-person', login: who.login, type: who.type };
  const ownId = opts.ownGithubId !== undefined ? opts.ownGithubId : await defaultOwnId(file, opts);
  if (Number.isSafeInteger(ownId) && who.id === ownId) return { ok: false, reason: 'own', login: who.login };
  const advice = [
    'Open the profile and check it is the person you mean: a look-alike login is a different account.',
    'Trusting this account accepts every box whose key its GitHub gist publishes, with no prompt, until you untrust it.',
  ];
  if (loaded.doc.blocked[String(who.id)]) advice.push('This account is blocked now; trusting it unblocks it.');
  if (loaded.doc.people[String(who.id)]) advice.push('This account is trusted already; confirming renews it.');
  const lines = [
    `GitHub @${u(who.login)}  id ${who.id}${who.name ? `  name ${u(who.name)}` : ''}`,
    `profile  ${profileUrl(u(who.login))}`,
    ...advice,
  ];
  return {
    ok: true,
    id: who.id,
    login: who.login,
    name: who.name || '',
    profile: profileUrl(who.login),
    lines,
    advice,
  };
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
    const preview = await previewTrustPerson(arg, {
      file, store, gh: opts.gh, base: opts.base, ownGithubId: opts.ownGithubId, configDir: opts.configDir,
    });
    if (!preview.ok) {
      if (preview.reason === 'login') { out.error(`collab trust-person: ${u(arg)} is not a GitHub login`); return 1; }
      if (preview.reason === 'store') return refused(preview.storeReason);
      if (preview.reason === 'not-person') {
        out.error(`collab trust-person: @${u(preview.login)} is a GitHub ${u(preview.type)}, not a person; nothing was changed`);
        return 1;
      }
      if (preview.reason === 'own') {
        out.error(`collab trust-person: @${u(preview.login)} is this box's own GitHub account; your own boxes are accepted already`);
        return 1;
      }
      out.error(`collab trust-person: ${RESOLVE_WHY[preview.reason] || preview.reason} (${u(arg)}); nothing was changed`);
      return 1;
    }
    for (const line of preview.lines) out.log(line);
    const ask = typeof opts.ask === 'function' ? opts.ask : askLine;
    let typed = '';
    try { typed = String(await ask(trustPersonQuestion(preview.login)) ?? '').trim(); } catch { typed = ''; }
    if (typed.toLowerCase() !== preview.login.toLowerCase()) {
      out.error(`collab trust-person: not confirmed (you did not type ${u(preview.login)}); nothing was changed`);
      return 1;
    }
    const r = store.update((doc) => trustPerson(doc, { id: preview.id, login: preview.login, now }));
    if (!r.ok) return refused(r.reason);
    unsynced(r);
    out.log(`trusted GitHub @${u(preview.login)} (id ${preview.id}). A channel waiting on them re-checks within a few seconds.`);
    return 0;
  }

  if (sub === 'untrust-person' || sub === 'unblock') {
    const loaded = store.read();
    if (!loaded.ok) return refused(loaded.reason);
    if (CHAIN_ID_RE.test(arg)) {
      const untrust = sub === 'untrust-person';
      const cmap = untrust ? loaded.doc.chains : loaded.doc.blocked_chains;
      if (!cmap || !Object.prototype.hasOwnProperty.call(cmap, arg)) {
        out.error(`collab ${sub}: no ${untrust ? 'trusted person' : 'blocked identity'} has the identity ID ${u(arg)} (\`${u(cliName)} collab peers\` lists them)`);
        return 1;
      }
      const name = cmap[arg].name;
      const r = store.update((doc) => (untrust ? removeChainPerson(doc, arg) : unblockChain(doc, arg)));
      if (!r.ok) return refused(r.reason);
      unsynced(r);
      out.log(untrust
        ? `removed ${name ? u(name) + ' ' : ''}(identity ${u(arg)}). Live channels with their boxes end within a few seconds.`
        : `unblocked identity ${u(arg)}. They can be added again from their link or code.`);
      return 0;
    }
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
