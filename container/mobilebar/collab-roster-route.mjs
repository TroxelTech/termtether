import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { CONFIG_DIR, HOME, RELAY_BASE } from './config.mjs';
import { socialOn } from './social-store.mjs';
import { JSON_HEADERS, readJsonBody } from './http-util.mjs';
import { resolveWorkspace } from './windows-api.mjs';
import { clientTty, clientFormat, tmuxRun } from './tmux.mjs';
import { tmuxLiteral } from './pane-target.mjs';
import { sessionDest } from './workspace.mjs';
import { callerOwner } from './client-owner.mjs';
import { TT_CLI } from './updates.mjs';
import { shellQuote, attendedUpdateEnvPrefix } from './autoupdate.mjs';
import { peersPath, readPeerFile } from './collab-peers.mjs';
import {
  createPeopleStore, peoplePath, untrustPerson, refuseRequest, liveRequests, profileUrl,
} from './collab-people.mjs';
import { registerRoutes } from './route-registry.mjs';

export const COLLAB_ROSTER = '/__termtether/collab/roster';
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ID_RE = /^[1-9][0-9]{0,15}$/;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const WIN_ID = /^@\d+$/;

const own = (map, id) => (map && Object.prototype.hasOwnProperty.call(map, id) ? map[id] : null);

export function rosterTrustCommand({ cli, login, env = {}, back = '' }) {
  if (typeof cli !== 'string' || !cli) throw new Error('bad-cli');
  if (typeof login !== 'string' || !LOGIN_RE.test(login)) throw new Error('bad-login');
  const run = [cli, 'collab', 'trust-person', login].map(shellQuote).join(' ');
  const home = /^@\d+$/.test(String(back)) ? back : '';
  return 'trap : INT; clear; echo ' + shellQuote('==> Trust a GitHub account') + '; echo; '
    + attendedUpdateEnvPrefix(env)
    + run + '; ec=$?; echo; '
    + 'if [ "$ec" = 0 ]; then echo "Done — press Enter to close."; '
    + 'else echo "Failed (exit $ec). The error is above. Press Enter to close."; fi; read _; '
    + (home
      ? '[ "$(tmux display-message -p -t "$TMUX_PANE" \'#{window_active}\' 2>/dev/null)" = 1 ] && tmux select-window -t ' + home + ' 2>/dev/null; '
      : '')
    + 'exit 0';
}

const trustBusy = new Set();

export function openRosterWindow(req, login, cb) {
  if (trustBusy.has('trust')) return cb(409, { ok: false, error: 'opening' });
  trustBusy.add('trust');
  const done = (status, o) => { trustBusy.delete('trust'); cb(status, o); };
  const spawn = (dest, back) => {
    let cmd;
    try {
      cmd = rosterTrustCommand({
        cli: TT_CLI, login, back,
        env: {
          RELAY_BASE_DOMAIN: RELAY_BASE, TT_CONFIG_DIR: CONFIG_DIR,
          TT_RELAY_ENV: process.env.TT_RELAY_ENV, TT_INSTALL_ROOT: process.env.TT_INSTALL_ROOT,
        },
      });
    } catch {
      return done(400, { ok: false, error: 'bad-args' });
    }
    const args = ['new-window', '-P', '-F', '#{window_id}', '-c', tmuxLiteral(HOME)];
    if (dest) args.push('-t', dest);
    args.push('-n', 'trust-person', 'bash', '-lc', cmd);
    tmuxRun(args, (e, out) => {
      const id = String(out || '').trim();
      if (e || !WIN_ID.test(id)) return done(500, { ok: false, error: 'tmux' });
      done(202, { ok: true, window: true });
    });
  };
  let url;
  try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { return done(400, { ok: false, error: 'url' }); }
  const tty = clientTty(url.searchParams.get('cid') || '', callerOwner(req));
  if (tty) {
    return clientFormat(tty, '#{session_name}\t#{window_id}', (e, out) => {
      const [sess, back] = String(out || '').split('\t');
      if (sess) return spawn(sessionDest(sess), back || '');
      resolveWorkspace(url.searchParams.get('s') || '', (t) => spawn(t ? sessionDest(t) : '', ''));
    });
  }
  resolveWorkspace((url.searchParams.get('s') || '').trim(), (t) => {
    if (!t) return spawn('', '');
    tmuxRun(['display-message', '-p', '-t', sessionDest(t), '#{window_id}'], (e, out) => {
      spawn(sessionDest(t), e ? '' : String(out || '').trim());
    });
  });
}

function personRow(id, rec) {
  return {
    github_id: Number(id), login: rec.login, added: rec.added,
    profile: profileUrl(rec.login),
  };
}

function rosterView(store, peersFile, nowMs) {
  const ppl = store.read();
  if (!ppl.ok) return { status: 500, body: { ok: false, error: 'people-store' } };
  const pins = readPeerFile(peersFile);
  const doc = pins.ok ? pins.doc : { v: 1, peers: {} };
  const byId = (m) => Object.keys(m).sort((a, b) => Number(a) - Number(b));
  const requests = pins.ok ? liveRequests(doc, nowMs) : [];
  return {
    status: 200,
    body: {
      ok: true,
      people: byId(ppl.doc.people).map((id) => personRow(id, ppl.doc.people[id])),
      blocked: byId(ppl.doc.blocked).map((id) => ({
        github_id: Number(id), login: ppl.doc.blocked[id].login, at: ppl.doc.blocked[id].at,
        profile: profileUrl(ppl.doc.blocked[id].login),
      })),
      requests: requests.map((r) => ({
        handle: r.handle, github_id: r.github_id, login: r.login, expires_at: r.expires_at,
        profile: profileUrl(r.login),
      })),
    },
  };
}

function keysOk(m, allowed) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  return Object.keys(m).every((k) => allowed.includes(k));
}

function storedLogin(doc, requests, id) {
  const rec = own(doc.people, id) || own(doc.blocked, id);
  if (rec && typeof rec.login === 'string') return rec.login;
  const hit = requests.find((r) => String(r.github_id) === id);
  return hit && typeof hit.login === 'string' ? hit.login : '';
}

export function createCollabRosterRoute({
  peersFile, openWindow = openRosterWindow, recheck = () => {}, cliExists = () => true, now = () => Date.now(),
  socialOn: socialOnFn = null,
}) {
  const allowed = () => (typeof socialOnFn === 'function' ? socialOnFn() : socialOn(dirname(peersFile)));
  const store = createPeopleStore({ file: peoplePath(peersFile) });
  const reply = (res, status, body) => {
    try { res.writeHead(status, { ...JSON_HEADERS, ...(status === 405 ? { allow: 'GET, POST' } : {}) }); res.end(JSON.stringify(body)); } catch { /* empty */ }
  };
  const poke = () => { try { recheck(); } catch { /* empty */ } };

  function trustLogin(m) {
    if (m.id !== undefined && m.login !== undefined) return { error: 400 };
    if (typeof m.id === 'string') {
      if (!ID_RE.test(m.id) || !Number.isSafeInteger(Number(m.id))) return { error: 400 };
      const loaded = store.read();
      if (!loaded.ok) return { error: 500, code: 'people-store' };
      const pins = readPeerFile(peersFile);
      const requests = pins.ok ? liveRequests(pins.doc, now()) : [];
      const login = storedLogin(loaded.doc, requests, m.id);
      if (!login) return { error: 404, code: 'not-known' };
      if (!LOGIN_RE.test(login)) return { error: 500, code: 'people-store' };
      return { login };
    }
    if (typeof m.login === 'string') {
      if (!LOGIN_RE.test(m.login)) return { error: 400 };
      return { login: m.login };
    }
    return { error: 400 };
  }

  function doUntrust(m) {
    if (!keysOk(m, ['op', 'id']) || typeof m.id !== 'string' || !ID_RE.test(m.id)) return { status: 400, body: { ok: false, error: 'bad-args' } };
    const loaded = store.read();
    if (!loaded.ok) return { status: 500, body: { ok: false, error: 'people-store' } };
    const rec = own(loaded.doc.people, m.id);
    if (!rec) return { status: 404, body: { ok: false, error: 'not-trusted' } };
    const wrote = store.update((doc) => untrustPerson(doc, m.id));
    if (!wrote.ok) return { status: 500, body: { ok: false, error: 'people-store' } };
    poke();
    return { status: 200, body: { ok: true, op: 'untrust', github_id: Number(m.id), login: rec.login } };
  }

  function doRefuse(m) {
    if (!keysOk(m, ['op', 'handle']) || typeof m.handle !== 'string' || !HANDLE_RE.test(m.handle)) {
      return { status: 400, body: { ok: false, error: 'bad-args' } };
    }
    const r = refuseRequest({ peersFile, store, handle: m.handle, now: now() });
    if (!r.ok) {
      if (r.why === 'no-request') return { status: 404, body: { ok: false, error: 'no-request' } };
      return { status: 500, body: { ok: false, error: 'people-store' } };
    }
    poke();
    return { status: 200, body: { ok: true, op: 'refuse', handle: m.handle, github_id: r.github_id, login: r.login } };
  }

  return function serveCollabRoster(req, res) {
    if (!allowed()) return reply(res, 403, { ok: false, error: 'social-off' });
    if (req.method === 'GET') {
      const v = rosterView(store, peersFile, now());
      return reply(res, v.status, v.body);
    }
    if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method' });
    readJsonBody(req, res, (m) => {
      if (!m || typeof m !== 'object' || Array.isArray(m)) return reply(res, 400, { ok: false, error: 'bad-args' });
      if (m.op === 'untrust') { const r = doUntrust(m); return reply(res, r.status, r.body); }
      if (m.op === 'refuse') { const r = doRefuse(m); return reply(res, r.status, r.body); }
      if (m.op !== 'trust' || !keysOk(m, ['op', 'id', 'login'])) return reply(res, 400, { ok: false, error: 'bad-args' });
      const who = trustLogin(m);
      if (who.error) return reply(res, who.error, { ok: false, error: who.code || 'bad-args' });
      if (!cliExists()) return reply(res, 503, { ok: false, error: 'cli-missing' });
      openWindow(req, who.login, (status, info) => {
        if (!info || info.ok !== true) return reply(res, status || 500, { ok: false, error: (info && info.error) || 'tmux' });
        reply(res, status, { ok: true, op: 'trust', window: true, login: who.login });
      });
    });
  };
}

function pokeRecheck() {
  import('./collab.mjs').then((m) => {
    const eng = m.collabEngine();
    try { if (eng && typeof eng.recheck === 'function') eng.recheck(); } catch { /* empty */ }
  }).catch(() => {});
}

const serveCollabRoster = createCollabRosterRoute({
  peersFile: peersPath(CONFIG_DIR),
  openWindow: openRosterWindow,
  recheck: pokeRecheck,
  cliExists: () => existsSync(TT_CLI),
});

registerRoutes('collab-roster-route.mjs', [
  { path: COLLAB_ROSTER, handler: serveCollabRoster },
]);
