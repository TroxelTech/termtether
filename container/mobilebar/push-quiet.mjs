import { existsSync, unlinkSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import nodePath from 'node:path';
import { CONFIG_DIR, HOME } from './config.mjs';
import { json, jsonFail, readJsonBody, writeFileAtomic } from './http-util.mjs';
import { tmuxRun } from './tmux.mjs';
import { paneIdOk, winTgtOk } from './pane-target.mjs';
import { registerRoutes } from './route-registry.mjs';

const MUTE_FILE = `${CONFIG_DIR}/push-muted`;
const PRESENCE_WINDOW = 180;
function isMuted() { return existsSync(MUTE_FILE); }
function saveConfig(file, text) {
  mkdirSync(nodePath.dirname(file), { recursive: true });
  writeFileAtomic(file, text);
}
export function serveMute(req, res) {
  const j = (o) => json(res, o);
  if (req.method === 'POST') {
    if (isMuted()) {
      try { unlinkSync(MUTE_FILE); } catch (e) {
        if (!e || e.code !== 'ENOENT') return jsonFail(res, 500, 'mute-not-saved', { tag: 'push-quiet', err: e });
      }
      return j({ muted: false });
    }
    try { saveConfig(MUTE_FILE, String(Date.now())); } catch (e) { return jsonFail(res, 500, 'mute-not-saved', { tag: 'push-quiet', err: e }); }
    return j({ muted: true });
  }
  j({ muted: isMuted() });
}
const QUIET_FILE = `${CONFIG_DIR}/quiet.json`;
function readQuiet() { try { return JSON.parse(readFileSync(QUIET_FILE, 'utf8')); } catch (e) { return null; } }
function quietActive() {
  const c = readQuiet();
  if (!c || !c.enabled || c.start === c.end) return false;
  const localMin = (((Math.floor(Date.now() / 60000) - (c.tz || 0)) % 1440) + 1440) % 1440;
  return c.start < c.end ? (localMin >= c.start && localMin < c.end) : (localMin >= c.start || localMin < c.end);
}
export function serveQuiet(req, res) {
  const j = (o) => json(res, o);
  if (req.method === 'POST') {
    return readJsonBody(req, res, (m) => {
      m = m || {};
      if (!m.enabled) {
        try { saveConfig(QUIET_FILE, JSON.stringify({ enabled: false })); } catch (e) { return jsonFail(res, 500, 'quiet-not-saved', { tag: 'push-quiet', err: e }); }
        return j({ enabled: false });
      }
      const start = Number(m.start), end = Number(m.end), tz = Number(m.tz) || 0;
      if (!(start >= 0 && start < 1440 && end >= 0 && end < 1440)) return j({ ok: false, error: 'bad times' });
      const cfg = { enabled: true, start, end, tz };
      try { saveConfig(QUIET_FILE, JSON.stringify(cfg)); } catch (e) { return jsonFail(res, 500, 'quiet-not-saved', { tag: 'push-quiet', err: e }); }
      j({ ...cfg, active: quietActive() });
    });
  }
  const c = readQuiet() || { enabled: false };
  j({ ...c, active: quietActive() });
}
export function pushAllowed(urgent, cb, away = false) {
  if (isMuted()) return cb(false, 'muted');
  if (urgent) return cb(true);
  if (quietActive()) return cb(false, 'quiet');
  if (away) return cb(true);
  tmuxRun(['list-clients', '-F', '#{client_activity}'], (err, out) => {
    if (err) return cb(true);
    const now = Math.floor(Date.now() / 1000);
    const present = out.split('\n').filter(Boolean).map(Number).some((t) => t && (now - t) < PRESENCE_WINDOW);
    cb(!present, present ? 'present' : undefined);
  });
}

registerRoutes('push-quiet.mjs', [
  { path: '/__termtether/mute', handler: serveMute },
  { path: '/__termtether/quiet', handler: serveQuiet },
]);

const PANES_FMT = '#{pane_id}\t#{window_id}\t#{session_name}:#{window_index}\t#{@tt_agent_replied}';
const CLIENTS_FMT = '#{client_activity}\t#{pane_id}\t#{window_id}\t#{client_created}';
const nowSec = () => Math.floor(Date.now() / 1000);
const monoSec = () => Math.floor(Number(process.hrtime.bigint() / 1000000000n));
const readRows = (run, args, n, cb) => run(args, (err, out) => cb(err ? null : String(out || '').split('\n').map((l) => l.split('\t')).filter((f) => f.length >= n)));
function readTmux(run, cb) {
  readRows(run, ['list-panes', '-a', '-F', PANES_FMT], 4, (panes) => readRows(run, ['list-clients', '-F', CLIENTS_FMT], 3, (clients) => cb(
    panes && panes.map((f) => ({ pane: f[0], id: f[1], win: f[2], replied: /^\d{13}$/.test(f[3]) ? Number(f[3]) : 0 })),
    (clients || []).map((f) => ({ active: Number(f[0]) || 0, pane: f[1], id: f[2], created: Number(f[3]) || 0 })),
  )));
}
function aboutWindow(built, panes) {
  if (!built.win || built.question || !panes || panes.some((p) => p.pane === built.pane && p.win === built.win)) return '';
  return (panes.find((p) => p.win === built.win) || { id: '' }).id;
}
const windowNow = (built, about, panes) => (panes.find((p) => (about ? p.id === about : p.pane === built.pane)) || { id: '' }).id;
function renamed(built, id, panes) {
  const was = built.win, names = (panes || []).filter((p) => p.id === id).map((p) => p.win);
  if (!was || !names.length || names.includes(was) || !winTgtOk(names[0])) return built;
  const swap = (s) => (typeof s === 'string' && s.endsWith(was) ? s.slice(0, -was.length) + names[0] : s);
  return { ...built, win: names[0], title: swap(built.title), tag: swap(built.tag) };
}
export function pushInView(built, cb, run = tmuxRun, nowS = nowSec) {
  if (!built.pane && !built.win) return cb(false, '');
  readTmux(run, (panes, clients) => {
    const about = aboutWindow(built, panes);
    const id = panes ? windowNow(built, about, panes) : '';
    cb(!!id && clients.some((c) => c.id === id && nowS() - c.active < PRESENCE_WINDOW), about);
  });
}

const CHAT_STALE_S = 75;
export function createChatViews(nowS = monoSec) {
  const open = new Map();
  return {
    seen(page, pane, usedS) {
      for (const [k, c] of open) if (nowS() >= c.until) open.delete(k);
      open.set(page, { pane, active: nowS() - usedS, until: nowS() + CHAT_STALE_S });
    },
    left(page) { open.delete(page); },
    usedAt(pane) {
      const here = [...open.values()].filter((c) => nowS() < c.until && c.pane === pane);
      return Math.max(-Infinity, ...here.map((c) => c.active));
    },
  };
}
export const chatViews = createChatViews();

const HELD_CHECK_MS = 15 * 1000;
const REPLY_STAYED_S = 60;
const HOLD_MAX_S = 30 * 60;
const NOTE_STALE_S = HOLD_MAX_S + PRESENCE_WINDOW;
const NOTE_RE = /^(\d{1,9})\.(form|p[0-9-]{1,40})$/;
export function createHeldPushes({ run = tmuxRun, nowS = nowSec, mono = monoSec, quiet = quietActive, muted = isMuted, chats = chatViews, every = setInterval, stop = clearInterval, file = '', notes = '' } = {}) {
  const held = new Map();
  let timer = null;
  const save = () => {
    if (!file) return true;
    const rows = [...held].filter(([, h]) => h.built.question).map(([key, h]) => ({ key, at: h.at, built: h.built }));
    try { writeFileAtomic(file, JSON.stringify(rows), { mode: 0o600 }); return true; } catch (e) {
      console.error(`[termtether/push-quiet] held questions not saved: ${String((e && e.message) || e).slice(0, 200)}`);
      return false;
    }
  };
  const watch = () => {
    if (held.size && !timer) { timer = every(check, HELD_CHECK_MS); if (timer && timer.unref) timer.unref(); }
    if (!held.size && timer) { stop(timer); timer = null; }
  };
  const drop = (key) => {
    const h = held.get(key);
    held.delete(key);
    watch();
    if (h && h.built.question) save();
  };
  const replied = (h, panes, clients) => {
    const at = Math.floor(((panes || []).find((p) => p.pane === h.built.pane) || { replied: 0 }).replied / 1000);
    return at > h.at && at <= nowS() && clients.some((c) => c.pane === h.built.pane && c.created <= at && c.active >= at + 2 && c.active <= at + REPLY_STAYED_S);
  };
  const usedInChat = (built, about) => (about ? -Infinity : chats.usedAt(built.pane));
  const sweepNotes = (panes) => {
    if (!notes || !panes) return;
    const live = new Set(panes.map((p) => p.pane));
    let names = [];
    try { names = readdirSync(notes); } catch (e) { return; }
    for (const n of names) {
      const m = NOTE_RE.exec(n);
      if (!m || live.has(`%${m[1]}`)) continue;
      try {
        if (nowS() - statSync(`${notes}/${n}`).mtimeMs / 1000 >= NOTE_STALE_S) unlinkSync(`${notes}/${n}`);
      } catch (e) { /* empty */ }
    }
  };
  const check = () => readTmux(run, (panes, clients) => {
    sweepNotes(panes);
    for (const [key, h] of [...held]) {
      if (h.sending) continue;
      if (!h.built.question && replied(h, panes, clients)) { drop(key); continue; }
      const id = panes ? windowNow(h.built, h.about, panes) : '';
      const gone = !!panes && !id && !!(h.about || h.built.pane);
      const here = clients.filter((c) => id && c.id === id).map((c) => c.active);
      const input = here.join(' ');
      if (here.length && input !== h.input) h.seen = Math.max(h.seen, mono() - Math.max(0, nowS() - Math.max(...here)));
      h.input = input;
      h.seen = Math.max(h.seen, usedInChat(h.built, h.about));
      const due = gone || mono() - h.seen >= PRESENCE_WINDOW || mono() - h.since >= HOLD_MAX_S;
      if (!due || (quiet() && !h.built.urgent)) continue;
      h.sending = true;
      if (!h.built.question) { held.delete(key); watch(); }
      h.send(renamed(h.built, id, panes), () => {
        if (!h.built.question) return;
        if (held.get(key) === h) held.delete(key);
        watch();
        save();
      }, true);
    }
  });
  return {
    hold(key, built, send, about = '') {
      held.set(key, { built, send, about, at: nowS(), input: '', seen: mono(), since: (held.get(key) || { since: mono() }).since });
      const kept = !built.question || save();
      if (!kept) held.delete(key);
      watch();
      return kept;
    },
    restore(send) {
      let rows = [];
      try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
        if (e && e.code !== 'ENOENT') console.error('[termtether/push-quiet] held questions not readable');
      }
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !r.built || typeof r.key !== 'string' || held.has(r.key)) continue;
        const age = Math.max(0, nowS() - (Number(r.at) || 0));
        held.set(r.key, { built: { ...r.built, question: true }, send, about: '', at: Number(r.at) || 0, input: '', seen: mono() - age, since: mono() - Math.max(age, HOLD_MAX_S - PRESENCE_WINDOW) });
      }
      watch();
      check();
    },
    drop,
    check,
    inChat: (built, about) => mono() - usedInChat(built, about) < PRESENCE_WINDOW,
    off: () => (muted() ? 'muted' : quiet() ? 'quiet' : ''),
  };
}
const heldPushes = createHeldPushes({
  file: `${CONFIG_DIR}/held-questions.json`,
  notes: `${process.env.TT_AGENT_HOOK_DIR || `${HOME}/.local/state/termtether-agent-hooks`}/question`,
});
export function personTyped(pane, held = heldPushes) { held.drop(pane); }

export function sendMcpPush(built, send, reply, inView = pushInView, held = heldPushes) {
  const key = built.pane || built.win;
  const done = (r, about) => {
    const later = !built.urgent && (r.suppressed === 'visible' || r.suppressed === 'present');
    if (later) held.hold(key, built, send, about);
    else if (!r.suppressed) held.drop(key);
    reply(later ? { ...r, later } : r);
  };
  if (built.urgent) return send(built, done);
  inView(built, (v, about) => (v || held.inChat(built, about) ? done({ sent: 0, suppressed: held.off() || 'visible' }, about) : send(built, (r) => done(r, about))));
}

const questionKey = (q) => (q && paneIdOk(q.pane) && /^[a-z0-9-]{1,40}$/.test(q.id) ? `question:${q.pane}:${q.id}` : '');
export function sendQuestionPush(m, send, reply, inView = pushInView, held = heldPushes) {
  const key = questionKey(m.question);
  if (!key) return send(m, reply);
  const text = (s) => (typeof s === 'string' ? s : '');
  const built = { title: text(m.title), body: text(m.body), win: text(m.win), pane: m.question.pane, urgent: m.urgent === true, question: true };
  inView(built, (v) => {
    if ((v || held.inChat(built)) && held.hold(key, built, send)) return reply({ sent: 0, suppressed: 'visible', later: true });
    held.drop(key);
    send(built, reply, true);
  });
}
export function questionOver(q, held = heldPushes) {
  const key = questionKey(q);
  if (key) held.drop(key);
  return !!key;
}
export function restoreHeldQuestions(send, held = heldPushes) { held.restore(send); }
