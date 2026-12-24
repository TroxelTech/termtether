import { promises as fsp } from 'node:fs';
import nodePath from 'node:path';
import { HOME } from './config.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { fsJailRoot, jailPath, within } from './fs-jail.mjs';
import { badPath, callerKey, errFail } from './files-ops.mjs';
import { registerRoutes } from './route-registry.mjs';
import { ROLE_READ_ONLY } from './share-role-gate.mjs';

export const FIND_PATH = '/__termtether/find';
export const FIND_SKIP = Object.freeze(['node_modules', '.git']);
export const FIND_NAMES = 200000;
export const FIND_MS = 4000;
export const FIND_HITS = 200;
export const FIND_MAX = 4;
const Q_MAX = 200;
const WALKERS = 4;
const READ_AHEAD = 64;
const FS_JAIL = fsJailRoot(process.env, HOME);

const fold = (s) => s.normalize('NFC').toLowerCase();

function inOrder(text, chars) {
  let at = 0;
  for (const c of chars) {
    const i = text.indexOf(c, at);
    if (i < 0) return false;
    at = i + c.length;
  }
  return true;
}
const better = (a, b) => a.rank - b.rank || a.rel.length - b.rel.length || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);

export function startFind({ root, q, hidden = false, signal = null, jail = FS_JAIL, now = Date.now, opendir = fsp.opendir, maxNames = FIND_NAMES, maxMs = FIND_MS }) {
  const want = fold(q), chars = [...want];
  const top = { path: root, rel: '', folded: '' };
  const queue = [top];
  const deadline = now() + maxMs;
  let head = 0, busy = 0, scanned = 0, stopped = false, hits = [], worst = null;
  let settle, drain;
  const result = new Promise((r) => { settle = r; });
  const drained = new Promise((r) => { drain = r; });

  const trim = () => { hits.sort(better); hits.length = Math.min(hits.length, FIND_HITS); worst = hits.length === FIND_HITS ? hits[FIND_HITS - 1] : null; };
  const stop = (value) => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    settle(value);
  };
  const answer = (partial) => { trim(); stop({ hits: hits.map((h) => ({ path: nodePath.join(root, h.rel), dir: h.dir })), scanned, partial }); };
  const onAbort = () => stop(null);
  const timer = setTimeout(() => answer(true), maxMs);

  const take = (dir, ent) => {
    const name = ent.name;
    if (!hidden && name.startsWith('.')) return;
    const isDir = ent.isDirectory();
    const foldedName = fold(name);
    const rel = dir.rel ? dir.rel + '/' + name : name;
    const folded = dir.rel ? dir.folded + '/' + foldedName : foldedName;
    const rank = foldedName.includes(want) ? 0 : folded.includes(want) ? 1 : inOrder(folded, chars) ? 2 : -1;
    if (rank >= 0) {
      const hit = { rel, rank, dir: isDir };
      if (!worst || better(hit, worst) < 0) { hits.push(hit); if (hits.length >= FIND_HITS * 2) trim(); }
    }
    if (isDir && !FIND_SKIP.includes(name)) queue.push({ path: nodePath.join(dir.path, name), rel, folded });
  };
  const visit = async (dir) => {
    let d;
    try { d = await opendir(dir.path, { bufferSize: READ_AHEAD }); } catch (e) { if (dir === top) stop({ error: errFail(e) }); return; }
    try {
      if (jail && !within(jail, await fsp.realpath(dir.path))) return;
      while (!stopped) {
        const ent = await d.read();
        if (!ent || stopped) return;
        if (scanned >= maxNames || now() >= deadline) { answer(true); return; }
        scanned++;
        take(dir, ent);
      }
    } catch (e) { /* empty */ } finally { await d.close().catch(() => {}); }
  };
  const pump = () => {
    while (!stopped && busy < WALKERS && head < queue.length) {
      busy++;
      visit(queue[head++]).finally(() => { busy--; pump(); });
    }
    if (!busy) { answer(false); drain(); }
  };
  if (signal && signal.aborted) onAbort(); else if (signal) signal.addEventListener('abort', onAbort);
  pump();
  return { result, drained };
}

export function findRoute({ find = startFind, waitMs = FIND_MS } = {}) {
  const running = new Map();
  return function serveFind(req, res) {
    const done = (code, obj, headers = {}) => { if (res.headersSent || res.destroyed) return; res.writeHead(code, { ...JSON_HEADERS, ...headers }); res.end(JSON.stringify(obj)); };
    const no = (code, error) => done(code, { ok: false, error });
    if (req.method !== 'GET') return done(405, { ok: false, error: 'GET only' }, { allow: 'GET' });
    if (req._ttRole === ROLE_READ_ONLY) return no(403, 'read-only');
    const params = new URL(req.url, 'http://x').searchParams;
    const q = params.get('q') || '', raw = params.get('path') || '';
    if (!q) return no(400, 'type a name to find');
    if ([...q].length > Q_MAX) return no(400, 'that is too long to search for');
    const bad = badPath(raw);
    if (bad) return no(400, bad);
    const v = jailPath(FS_JAIL, raw);
    if (!v.ok) return no(v.status, v.reason);

    const key = callerKey(req), last = running.get(key);
    if (!last) {
      const guests = [...running.keys()].filter((k) => k !== 'owner').length;
      if (running.size >= FIND_MAX || (key !== 'owner' && guests >= FIND_MAX - 1)) return no(429, 'busy: other searches are running on this box');
    } else last.ctl.abort();
    const ctl = new AbortController(), me = { ctl, drained: null };
    running.set(key, me);
    ctl.signal.addEventListener('abort', () => no(409, 'stopped: a newer search replaced this one'));
    res.on('close', () => ctl.abort());
    me.drained = (async () => {
      if (last) {
        let timer;
        const free = await Promise.race([last.drained.then(() => true), new Promise((r) => { timer = setTimeout(() => r(false), waitMs); })]);
        clearTimeout(timer);
        if (!free) { no(429, 'busy: the last search is still stopping'); await last.drained; return; }
      }
      if (ctl.signal.aborted) return;
      const f = find({ root: v.path, q, hidden: params.get('hidden') === '1', signal: ctl.signal });
      const r = await f.result;
      if (r && r.error) no(r.error.status === 404 ? 400 : r.error.status, r.error.error);
      else if (r) done(200, { ok: true, ...r });
      await f.drained;
    })().catch(() => no(500, 'failed')).finally(() => { if (running.get(key) === me) running.delete(key); });
  };
}
export const serveFind = findRoute();

registerRoutes('files-find.mjs', [
  { path: FIND_PATH, handler: serveFind },
]);
