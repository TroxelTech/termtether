import { createInterface } from 'node:readline';
import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { CONFIG_DIR } from './config.mjs';
import { socialOn } from './social-store.mjs';
import { setCollabSwitch, turnCollabOff } from './collab-switch.mjs';
import { createGhApi, OWNER_CLIENT_ID } from './gh-api.mjs';
import { runDeviceFlow, DeviceFlowError } from './gh-device-flow.mjs';
import { readOwnerRecord } from './gh-owner-store.mjs';
import { boxIdentity, boxIdentityPath, recordGist, clearGist } from './identity.mjs';
import { publishIdentityGist } from './publish.mjs';
import { collabPeersCommand, collabUsage, peersPath } from './collab-peers.mjs';
import { effectiveSettings, readStore, writeStoreValue, settingsFile, SCOPE_PRODUCT } from './settings.mjs';
import { READ_RECEIPTS_KEY } from './collab-receipts.mjs';
import { collabTranscriptCommand } from './collab-cli.mjs';
import { collabPeopleCommand, PEOPLE_SUBCOMMANDS } from './collab-people-cli.mjs';
import {
  featureList, readFeatureState, writeFeatureState, removeFeatureState,
} from './github-identity.mjs';

export { boxIdentityPath };

export const GIST_SCOPE = 'gist';
export const GRANT_NOTE = 'The GitHub grant remains until you revoke it under GitHub → Settings → Applications. Revoking the grant does not unpublish the gist.';
export const MISMATCH = 'github-account-mismatch';
export const DELETE_PROMPT = 'Also delete the gist on GitHub? (one approval) [Y/n]';

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quietLog = { error() {} };
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

function scopeHasGist(scope) {
  return String(scope || '').split(/[,\s]+/).includes('gist');
}

export function acceptsDelete(answer) {
  const s = String(answer == null ? '' : answer).trim().toLowerCase();
  return s === '' || s === 'y' || s === 'yes';
}

function defaultAsk(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(prompt + ' ', (ans) => { rl.close(); resolve(ans); });
  });
}

export function samePub(k, pub) {
  if (!k || !pub || typeof k !== 'object' || typeof pub !== 'object') return false;
  return k.kty === pub.kty && k.crv === pub.crv && k.x === pub.x && k.y === pub.y
    && typeof pub.x === 'string' && pub.x.length > 0 && typeof pub.y === 'string' && pub.y.length > 0;
}

function gistKey(body) {
  const file = body && body.files && body.files['data.json'];
  if (!file || file.truncated || typeof file.content !== 'string') return undefined;
  try {
    const parsed = JSON.parse(file.content);
    return parsed && parsed.k ? parsed.k : null;
  } catch { return null; }
}

async function readPublished(api, id, pub) {
  const r = await api.gistGet('', id);
  if (!r || r.kind !== 'ok') {
    if (r && r.kind === 'error' && r.status === 404) return 'absent';
    return 'unreadable';
  }
  const ownerId = r.body && r.body.owner && r.body.owner.id;
  const k = gistKey(r.body);
  if (k === undefined || k === null || !samePub(k, pub)) return 'differs';
  if (pub && pub._expectId != null && ownerId != null && String(ownerId) !== String(pub._expectId)) return 'differs';
  return 'match';
}

function pubFor(id, githubId) {
  return id && id.pubJwk ? { ...id.pubJwk, _expectId: githubId } : null;
}

export function readIdentityView(file) {
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (!raw || typeof raw.pub !== 'object' || typeof raw.fp !== 'string' || !raw.fp) return null;
  const gist = raw.gist && raw.gist.id ? { id: String(raw.gist.id) } : null;
  return { pubJwk: raw.pub, fp: raw.fp, gist };
}

function resolveIdentity(opts, { allowLoad }) {
  if (opts.identityFile) {
    const view = readIdentityView(opts.identityFile);
    if (view && view.pubJwk) return view;
    if (allowLoad && opts.loadIdentity) return opts.loadIdentity();
    return view;
  }
  if (allowLoad && opts.loadIdentity) return opts.loadIdentity();
  return readIdentityView(boxIdentityPath());
}

export function collabDoctorReport({ file } = {}) {
  const path = file || boxIdentityPath();
  let text;
  try { text = readFileSync(path, 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { degraded: false, lines: [] };
    return { degraded: true, lines: ['  collab: identity file unreadable'] };
  }
  let raw;
  try { raw = JSON.parse(text); } catch {
    return { degraded: true, lines: ['  collab: identity file unreadable'] };
  }
  const gistId = raw && raw.gist && raw.gist.id ? String(raw.gist.id) : '';
  if (!gistId) return { degraded: false, lines: [] };
  try { createPrivateKey({ key: raw.priv, format: 'jwk' }); }
  catch { return { degraded: true, lines: [`  collab: identity file unreadable (gist ${gistId} is recorded)`] }; }
  return { degraded: false, lines: [] };
}

function cleanLogin(s) {
  return typeof s === 'string' && LOGIN_RE.test(s) ? s : '';
}

function statusOf({ id, login, githubId, fp, gist, users }) {
  const list = featureList(users);
  const verify = list.includes('verify');
  const collab = list.includes('collab');
  return {
    ok: true,
    enabled: collab,
    verify,
    collab,
    recorded: !!gist,
    needsOwnerLink: false,
    login: login || null,
    github_id: githubId == null ? null : githubId,
    fp: fp || (id && id.fp) || null,
    gist: gist || null,
    canDelete: list.length === 0 && !!gist,
    grantNote: GRANT_NOTE,
  };
}

function enabledLines(feature, view) {
  const head = feature === 'verify' ? '  ✓ GitHub verification is on.' : '  ✓ Collaboration is on.';
  return [
    head,
    `  GitHub login: ${view.login || ''}`,
    `  numeric id: ${view.github_id == null ? '' : view.github_id}`,
    `  key fingerprint: ${view.fp || ''}`,
    `  gist published: ${view.gist || ''}`,
  ];
}

function disabledLines(feature, view) {
  const head = feature === 'verify' ? '  ✓ GitHub verification is off.' : '  ✓ Collaboration is off.';
  return [head, view.gist ? `  gist still published: ${view.gist}` : '  no gist published'];
}

function featureLabel(feature) {
  return feature === 'verify' ? 'verify' : 'collab setup';
}

export async function enableFeature(feature, {
  ownerFile, base, api = createGhApi({ base }), loadIdentity = boxIdentity, record = recordGist,
  runFlow = runDeviceFlow, sleep = realSleep, now = Date.now, out = console,
  cliName = 'termtether', onCode, identityFile,
} = {}) {
  const lines = [];
  const log = (s) => { lines.push(String(s)); try { out.log(s); } catch { /* empty */ } };
  const err = (s) => { lines.push(String(s)); try { out.error(s); } catch { /* empty */ } };
  const fail = (error, extra = {}) => ({ code: 1, ok: false, error, lines, grantNote: GRANT_NOTE, needsOwnerLink: false, ...extra });
  const opts = { ownerFile, identityFile, loadIdentity };

  const id = resolveIdentity(opts, { allowLoad: true });
  if (!id || !id.pubJwk || !id.fp) return fail('no-identity', { recorded: false });
  const boxGist = id.gist && id.gist.id ? String(id.gist.id) : '';
  const owner = ownerFile ? readOwnerRecord(ownerFile, { log: quietLog }) : null;
  const state = readFeatureState({ ownerFile, boxGist });
  const reusable = state.source !== 'none' && (!state.fp || state.fp === id.fp)
    && (state.githubId != null || state.users.includes(feature));

  if (reusable) {
    const users = featureList(state.users.includes(feature) ? state.users : [...state.users, feature]);
    const changed = users.length !== state.users.length;
    if (changed) {
      writeFeatureState(state.file, {
        login: state.login || '', githubId: state.githubId, gistId: state.gistId,
        at: state.at, fp: state.fp || id.fp, users,
      });
    }
    const view = statusOf({ id, login: state.login, githubId: state.githubId, fp: state.fp || id.fp, gist: state.gistId, users });
    for (const l of enabledLines(feature, view)) log(l);
    log(`  ${GRANT_NOTE}`);
    return { code: 0, ...view, lines };
  }

  let create = true;
  let gistId = state.gistId || boxGist || '';
  if (gistId) {
    const expect = state.githubId || (owner && owner.github_id) || null;
    const live = await readPublished(api, gistId, pubFor(id, expect));
    if (live === 'unreadable') {
      err('  Could not read the published gist, so no new GitHub grant was started.');
      return fail('gist-unreadable', statusOf({
        id, login: state.login || (owner && owner.login), githubId: expect, fp: id.fp, gist: gistId, users: state.users,
      }));
    }
    if (live === 'match' && expect) {
      const users = featureList([...state.users, feature]);
      const login = state.login || (owner && owner.login) || '';
      writeFeatureState(state.file, { login, githubId: expect, gistId, at: state.at, fp: id.fp, users });
      const view = statusOf({ id, login, githubId: expect, fp: id.fp, gist: gistId, users });
      for (const l of enabledLines(feature, view)) log(l);
      log(`  ${GRANT_NOTE}`);
      return { code: 0, ...view, lines };
    }
    create = live === 'absent';
  }

  const label = featureLabel(feature);
  const expectLogin = (state.source !== 'none' && state.login) || (owner && owner.login) || '';
  let token = '';
  try {
    let got;
    try {
      got = await runFlow({
        api, clientId: OWNER_CLIENT_ID, scope: GIST_SCOPE, sleep, now,
        onCode: (c) => {
          if (onCode) onCode(c);
          log('');
          log(`  On any device, open:  ${c.verification_uri || 'https://github.com/login/device'}`);
          log(`  and enter this code:  ${c.user_code}`);
          log(expectLogin
            ? `  (approve as ${expectLogin})`
            : '  (approve as the GitHub account that should own this box)');
          log('  waiting for approval…');
        },
      });
    } catch (e) {
      const code = e instanceof DeviceFlowError ? e.code : 'device-flow';
      err(`\n  ${label} failed: ${e && e.message ? e.message : code}`);
      return fail(code);
    }
    token = got && got.token ? String(got.token) : '';
    if (!token || !scopeHasGist(got && got.scope)) {
      err(`  ${label} failed: GitHub did not grant the gist scope. Nothing was written.`);
      return fail('gist-scope-missing');
    }
    const user = await api.user(token);
    const userId = user && user.kind === 'ok' && user.body ? user.body.id : null;
    if (userId == null || !/^\d+$/.test(String(userId)) || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) {
      err(`  ${label} failed: GitHub /user answered ${user && user.kind}${user && user.status ? ' ' + user.status : ''}.`);
      return fail('user-unreadable');
    }
    const githubId = Number(userId);
    const bound = [
      owner && owner.github_id,
      state.source !== 'none' ? state.githubId : null,
    ];
    if (bound.some((n) => n != null && String(n) !== String(githubId))) {
      err(MISMATCH);
      err('  The GitHub account that approved is not the one this box linked. The token was dropped and no gist was written.');
      return fail(MISMATCH);
    }
    const login = cleanLogin(user.body && user.body.login) || expectLogin || (owner && cleanLogin(owner.login)) || '';
    let published;
    try {
      const publishAs = { ...id, gist: !create && gistId ? { id: String(gistId) } : null };
      let publishedId = '';
      published = await publishIdentityGist({
        token, api, loadIdentity: () => publishAs, create,
        record: (g) => { publishedId = String(g); },
      });
      publishedId = published && published.id ? String(published.id) : publishedId;
      const users = featureList([...(state.source === 'none' ? [] : state.users), feature]);
      writeFeatureState(state.file, {
        login, githubId, gistId: publishedId, at: typeof now === 'function' ? now() : Date.now(), fp: id.fp, users,
      });
      if (record) record(publishedId);
      const view = statusOf({ id, login, githubId, fp: id.fp, gist: publishedId, users });
      for (const l of enabledLines(feature, view)) log(l);
      log(`  ${GRANT_NOTE}`);
      return { code: 0, ...view, lines };
    } catch (e) {
      err(`  ${label} failed: ${e && e.message ? e.message : 'publish-failed'}`);
      return fail('publish-failed');
    }
  } finally {
    token = '';
  }
}

export function enableCollaboration(opts) {
  return enableFeature('collab', opts);
}

export async function disableFeature(feature, opts = {}) {
  const out = opts.out || console;
  const lines = [];
  const log = (s) => { lines.push(String(s)); try { out.log(s); } catch { /* empty */ } };
  const id = resolveIdentity(opts, { allowLoad: false });
  const boxGist = id && id.gist && id.gist.id ? String(id.gist.id) : '';
  const state = readFeatureState({ ownerFile: opts.ownerFile, boxGist });
  const users = featureList(state.users.filter((name) => name !== feature));
  const had = state.source !== 'none';
  if (had && state.file && (state.users.includes(feature) || state.source === 'legacy')) {
    writeFeatureState(state.file, {
      login: state.login || '', githubId: state.githubId, gistId: state.gistId,
      at: state.at, fp: state.fp || (id && id.fp) || undefined, users,
    });
  }
  const gistId = state.gistId || '';
  const view = statusOf({
    id, login: state.login, githubId: state.githubId, fp: state.fp || (id && id.fp), gist: gistId, users,
  });
  for (const l of disabledLines(feature, view)) log(l);
  if (users.length === 0 && gistId && opts.tty === true) {
    const ask = opts.ask || defaultAsk;
    const answer = await ask(DELETE_PROMPT);
    if (acceptsDelete(answer)) {
      const deleted = await deletePublishedGist({ ...opts, tty: false });
      deleted.lines = lines.concat(deleted.lines || []);
      return deleted;
    }
    log('  The gist was kept.');
  }
  return { code: 0, ...view, lines };
}

export async function deletePublishedGist(opts = {}) {
  const {
    ownerFile, base, api = createGhApi({ base }), runFlow = runDeviceFlow, sleep = realSleep, now = Date.now,
    out = console, onCode, clearGist: drop = clearGist,
  } = opts;
  const lines = [];
  const log = (s) => { lines.push(String(s)); try { out.log(s); } catch { /* empty */ } };
  const err = (s) => { lines.push(String(s)); try { out.error(s); } catch { /* empty */ } };
  const fail = (error, extra = {}) => ({ code: 1, ok: false, error, lines, grantNote: GRANT_NOTE, needsOwnerLink: false, ...extra });

  const id = resolveIdentity(opts, { allowLoad: false });
  const boxGist = id && id.gist && id.gist.id ? String(id.gist.id) : '';
  const state = readFeatureState({ ownerFile, boxGist });
  if (state.users.length > 0) {
    err('  The gist is still in use. Turn off GitHub verification and collaboration first.');
    return fail('gist-in-use', statusOf({
      id, login: state.login, githubId: state.githubId, fp: state.fp || (id && id.fp), gist: state.gistId, users: state.users,
    }));
  }
  const gistId = state.gistId || boxGist;
  if (!gistId) {
    log('  No gist to delete.');
    return { code: 0, ...statusOf({ id, login: state.login, githubId: state.githubId, fp: id && id.fp, gist: null, users: [] }), lines };
  }
  const owner = ownerFile ? readOwnerRecord(ownerFile, { log: quietLog }) : null;
  const expectId = state.githubId || (owner && owner.github_id) || null;
  const expectLogin = state.login || (owner && owner.login) || '';
  let token = '';
  try {
    let got;
    try {
      got = await runFlow({
        api, clientId: OWNER_CLIENT_ID, scope: GIST_SCOPE, sleep, now,
        onCode: (c) => {
          if (onCode) onCode(c);
          log('');
          log(`  On any device, open:  ${c.verification_uri || 'https://github.com/login/device'}`);
          log(`  and enter this code:  ${c.user_code}`);
          log(expectLogin ? `  (approve as ${expectLogin})` : '  (approve as the GitHub account that should own this box)');
          log('  waiting for approval…');
        },
      });
    } catch (e) {
      const code = e instanceof DeviceFlowError ? e.code : 'device-flow';
      err(`\n  gist delete failed: ${e && e.message ? e.message : code}`);
      return fail(code);
    }
    token = got && got.token ? String(got.token) : '';
    if (!token || !scopeHasGist(got && got.scope)) {
      err('  gist delete failed: GitHub did not grant the gist scope. Nothing was deleted.');
      return fail('gist-scope-missing');
    }
    const user = await api.user(token);
    const userId = user && user.kind === 'ok' && user.body ? user.body.id : null;
    if (userId == null || !/^\d+$/.test(String(userId))) {
      err(`  gist delete failed: GitHub /user answered ${user && user.kind}${user && user.status ? ' ' + user.status : ''}.`);
      return fail('user-unreadable');
    }
    if (expectId != null && String(userId) !== String(expectId)) {
      err(MISMATCH);
      err('  The GitHub account that approved is not the one this box linked. The token was dropped and the gist was kept.');
      return fail(MISMATCH);
    }
    let gone;
    try { gone = await api.gistDelete(token, gistId); }
    catch (e) {
      err(`  gist delete failed: ${e && e.message ? e.message : 'gist-delete-failed'}`);
      return fail('gist-delete-failed');
    }
    const ok = gone && (gone.kind === 'ok' || (gone.kind === 'error' && gone.status === 404));
    if (!ok) {
      err(`  Could not delete the gist${gone && gone.status ? ' (' + gone.status + ')' : ''}. It is still published.`);
      return fail('gist-delete-failed', statusOf({
        id, login: state.login, githubId: state.githubId, fp: state.fp, gist: gistId, users: [],
      }));
    }
    try { drop(); }
    catch {
      err('  The gist was removed on GitHub, but the local pointer could not be cleared.');
      return fail('gist-clear-failed');
    }
    if (state.file) removeFeatureState(state.file);
    log(gone.status === 404 ? '  ✓ The gist was already gone.' : '  ✓ The gist was deleted.');
    log(`  ${GRANT_NOTE}`);
    return {
      code: 0, ok: true, enabled: false, verify: false, collab: false, recorded: false,
      needsOwnerLink: false, login: state.login || null, github_id: state.githubId, fp: (id && id.fp) || state.fp || null,
      gist: null, canDelete: false, grantNote: GRANT_NOTE, lines,
    };
  } finally {
    token = '';
  }
}

function featureSnapshot(opts) {
  const id = resolveIdentity(opts, { allowLoad: false });
  const boxGist = id && id.gist && id.gist.id ? String(id.gist.id) : '';
  const state = readFeatureState({ ownerFile: opts.ownerFile, boxGist });
  return statusOf({
    id, login: state.login, githubId: state.githubId, fp: state.fp || (id && id.fp), gist: state.gistId, users: state.users,
  });
}

function publicFields(base) {
  return {
    ok: true,
    phase: 'idle',
    recorded: !!base.recorded,
    enabled: !!base.enabled,
    verify: !!base.verify,
    collab: !!base.collab,
    canDelete: !!base.canDelete,
    needsOwnerLink: false,
    login: base.login,
    github_id: base.github_id,
    fp: base.fp,
    gist: base.gist,
    grantNote: GRANT_NOTE,
  };
}

export function createCollabService(deps) {
  return {
    status() {
      const view = publicFields(featureSnapshot({ identityFile: deps.identityFile, ownerFile: deps.ownerFile }));
      let on = false;
      try { on = typeof deps.collabOn === 'function' && deps.collabOn() === true; } catch { on = false; }
      return { ...view, enabled: on, collab: on };
    },
  };
}

export function verifyUsage(cliName = 'termtether') {
  return `usage: ${cliName} verify <on|off|status|delete>`;
}

function statusLines(view) {
  return [
    `  GitHub verification: ${view.verify ? 'on' : 'off'}`,
    `  Collaboration: ${view.collab ? 'on' : 'off'}`,
    `  GitHub login: ${view.login || ''}`,
    `  numeric id: ${view.github_id == null ? '' : view.github_id}`,
    `  gist: ${view.gist || ''}`,
  ];
}

export async function verifyCommand(argv, opts = {}) {
  const args = Array.isArray(argv) ? argv : (argv == null ? [] : [argv]);
  const sub = args[0];
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  if (args.length !== 1 || !['on', 'off', 'status', 'delete'].includes(sub)) {
    out.error(verifyUsage(cliName));
    return 2;
  }
  if (sub === 'status') {
    const view = featureSnapshot(opts);
    for (const line of statusLines(view)) { try { out.log(line); } catch { /* empty */ } }
    return 0;
  }
  if (sub === 'on') return (await enableFeature('verify', opts)).code;
  if (sub === 'off') return (await disableFeature('verify', opts)).code;
  return (await deletePublishedGist(opts)).code;
}

export async function collabCommand(subOrArgv, opts = {}) {
  const argv = Array.isArray(subOrArgv) ? subOrArgv : (subOrArgv == null ? [] : [subOrArgv]);
  const sub = argv[0];
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  const socialDir = opts.configDir || (opts.file ? dirname(opts.file) : CONFIG_DIR);
  const gated = sub === 'on' || sub === 'setup' || sub === 'peers' || sub === 'trust' || sub === 'forget'
    || sub === 'ls' || sub === 'show' || sub === 'watch' || sub === 'purge'
    || PEOPLE_SUBCOMMANDS.includes(sub);
  if (gated && !socialOn(socialDir)) {
    out.error(`collab ${sub}: turn Social on first.`);
    return 1;
  }
  if (sub === 'on' || sub === 'setup' || sub === 'off') {
    if (argv.length > 1) { out.error(collabUsage(cliName)); return 2; }
    const on = sub !== 'off';
    const r = on ? setCollabSwitch({ configDir: socialDir, on: true }) : turnCollabOff({ configDir: socialDir });
    if (!r.ok) { out.error(`collab ${sub}: could not save the setting.`); return 1; }
    try { out.log(on ? '  ✓ Collaboration is on.' : '  ✓ Collaboration is off.'); } catch { /* empty */ }
    return 0;
  }
  if (sub === 'peers' || sub === 'trust' || sub === 'forget') return collabPeersCommand(argv, { ...opts, cliName, out });
  if (PEOPLE_SUBCOMMANDS.includes(sub)) return collabPeopleCommand(argv, { ...opts, cliName, out });
  if (sub === 'read-receipts') return readReceiptsCommand(argv, { ...opts, cliName, out });
  if (sub === 'ls' || sub === 'show' || sub === 'watch' || sub === 'purge') return collabTranscriptCommand(argv, { ...opts, cliName, out });
  out.error(collabUsage(cliName));
  return 2;
}

export function readReceiptsCommand(argv, opts = {}) {
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  const env = opts.env || process.env;
  const configDir = opts.configDir || dirname(opts.file || peersPath());
  const want = argv[1];
  if (argv.length > 2 || (want !== undefined && want !== 'on' && want !== 'off')) {
    out.error(`usage: ${cliName} collab read-receipts [on|off]`);
    return 2;
  }
  const file = settingsFile(SCOPE_PRODUCT, { configDir });
  const row = () => effectiveSettings({ stores: { [SCOPE_PRODUCT]: readStore(file) }, env }).find((r) => r.key === READ_RECEIPTS_KEY);
  if (want !== undefined) {
    const w = writeStoreValue(file, READ_RECEIPTS_KEY, want === 'on');
    if (!w.ok) { out.error(`collab read-receipts: ${w.error}`); return 1; }
  }
  const r = row();
  const where = r.source === 'operator' ? ` (set by ${r.env}, which overrides this box's setting)` : r.source === 'default' ? ' (default)' : '';
  out.log(`read receipts: ${r.value ? 'on' : 'off'}${where}`);
  out.log(r.value
    ? 'Peers that also have them on see how far your agents have read (a message number, no time), and you see theirs.'
    : 'This box sends no read receipts and does not show you a peer\'s.');
  if (want !== undefined) out.log('Applies from each channel\'s next connection.');
  return 0;
}
