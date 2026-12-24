import * as nodeFs from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { HOME } from './config.mjs';
import { JSON_HEADERS, readJsonBody, writeFileAtomicWith } from './http-util.mjs';
import { SEC_HEADERS } from './bundle.mjs';
import { tmuxRun } from './tmux.mjs';
import { registerRoutes } from './route-registry.mjs';
import {
  tmuxConfPath, confPlatform, stockTmuxConf, stockUserConf, extractNotifyTail, extractSettingsBlock, extractOptionsBlock,
  optionsBlockBody, applyOptionsBlock, MAX_CONF_BYTES, OPTIONS_START, OPTIONS_END, validateConfText, hasNotifyHooks, withConfLock,
} from './tmux-conf.mjs';
import { confHash, planConfEdit, checkCopy, semanticCheck, loadsContinuum, ownedProbes, JOB } from './tmux-conf-edit.mjs';
import { scratchTmuxRunner, SCRATCH_STOP } from './tmux-scratch.mjs';
import { isMcpRequest } from './mcp-token.mjs';
import { refreshSharedConf, setOverride, sharedStatus } from './tmux-shared-conf.mjs';
import {
  TMUX_OPTIONS, GROUPS, FEATURES, RECIPES, optionSpec, parseVersion, versionAtLeast, supportedOn,
  normalizeValue, refusal, scopeFlags, setArgv, confLines, parseSetLine, parseManaged, renderManaged,
  setManaged, unsetManaged, searchOptions, targetLevel, defaultOn, continuumHook, withContinuumHook,
  CONTINUUM_SAVE_RE,
} from './tmux-options.mjs';

export const PATH = '/__termtether/tmux-options';
const BODY_KEYS = new Set(['op', 'name', 'value', 'target', 'persist', 'append']);
const NAMES_MAX = 40;
const AUTOSAVE_OPTIONS = new Set(['status-right', 'status', 'status-interval', 'status-format']);
const LINES_MAX = 200;
const LINE_MAX = 400;

const clip = (s, n = LINE_MAX) => [...String(s)].slice(0, n).join('');

// SAFETY: the box MCP token sets options, it does not get to run commands through them. For an MCP-class
export function mcpRefusal(spec, { op, value, append = false } = {}) {
  if (!spec || spec.owned || op !== 'set') return '';
  if (spec.runs && !spec.format) return `${spec.name} runs a command, so the box MCP cannot set it; the owner can, in Settings → tmux`;
  if (!spec.mcp) return `${spec.name} is not on the box MCP's list, so the box MCP cannot set it; the owner can, in Settings → tmux`;
  if (append && !spec.array && (spec.format || spec.type === 'style')) {
    return `appending to ${spec.name} joins onto its current text, which could build a #(…) job, so the box MCP cannot append to it; set the whole value instead`;
  }
  if (JOB.test(String(value ?? ''))) {
    return `a #(…) job or an E:/T: expansion in ${spec.name} would run a shell command, so the box MCP cannot set it; the owner can, in Settings → tmux`;
  }
  return '';
}

export function parseShow(out) {
  const m = new Map();
  for (const raw of String(out || '').split('\n')) {
    const r = /^([a-z@][a-z0-9_@-]*)(\[\d+\])?(?: (.*))?$/.exec(raw);
    if (!r || r[1].startsWith('@')) continue;
    const v = unquoteShow(r[3] ?? '');
    if (r[2]) m.set(r[1], [...(Array.isArray(m.get(r[1])) ? m.get(r[1]) : []), v]);
    else if (r[3] === undefined && optionSpec(r[1]) && optionSpec(r[1]).array) m.set(r[1], []);
    else m.set(r[1], v);
  }
  return m;
}

function unquoteShow(v) {
  if (v === '\'\'') return '';
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\(.)/g, '$1');
  return v;
}

const valueText = (v) => (Array.isArray(v) ? v.join(',') : (v ?? ''));

function lastLine(err) {
  const msg = String((err && (err.stderr || err.message)) || '').trim().split('\n').filter(Boolean);
  return clip(msg.length ? msg[msg.length - 1].replace(/^Command failed: .*$/, 'tmux refused it') : 'tmux refused it', 300);
}

export function createTmuxOptions({ run, scratch = scratchTmuxRunner, confFile, platform = process.platform, home = HOME, fs = nodeFs }) {
  const tmux = (argv) => new Promise((resolve) => {
    try { run(argv, (err, out) => resolve(err ? { ok: false, err } : { ok: true, out: String(out || '') })); }
    catch (err) { resolve({ ok: false, err }); }
  });
  const readConf = () => { try { return String(fs.readFileSync(confFile, 'utf8')); } catch { return ''; } };
  const realConf = () => {
    try { if (fs.realpathSync) return fs.realpathSync(confFile); } catch { /* empty */ }
    try { if (fs.readlinkSync) return resolve(dirname(confFile), fs.readlinkSync(confFile)); } catch { /* empty */ }
    return confFile;
  };
  const writeConf = (text) => {
    const file = realConf();
    writeFileAtomicWith(fs, file, text, { mode: 0o644 });
    try { fs.chmodSync(file, 0o644); } catch { /* empty */ }
  };
  async function liveContinuumHook(running) {
    let statusRight = '';
    if (running) {
      const r = await tmux(['show-options', '-gv', 'status-right']);
      if (r.ok) statusRight = r.out;
    }
    return continuumHook({ statusRight, conf: readConf(), home });
  }
  const serial = withConfLock;

  async function versions() {
    const srv = await tmux(['display-message', '-p', '#{version}']);
    const bin = await tmux(['-V']);
    const server = srv.ok ? parseVersion(srv.out) : null;
    const binary = bin.ok ? parseVersion(bin.out) : null;
    return { server, binary, running: srv.ok, effective: server || binary };
  }

  async function liveValues(target = '') {
    const g = new Map();
    for (const flags of [['-s'], ['-g'], ['-gw']]) {
      const r = await tmux(['show-options', ...flags]);
      if (r.ok) for (const [k, v] of parseShow(r.out)) g.set(k, v);
    }
    let local = null;
    const level = targetLevel(target);
    if (target && level) {
      const flags = level === 'session' ? ['-t', target] : level === 'window' ? ['-w', '-t', target] : ['-p', '-t', target];
      const r = await tmux(['show-options', ...flags]);
      local = r.ok ? parseShow(r.out) : new Map();
    }
    return { global: g, local };
  }

  function confView(text) {
    const managed = parseManaged(optionsBlockBody(text));
    const ours = new Set();
    try { for (const l of (stockUserConf({ platform, home }) + stockTmuxConf({ platform, home })).split('\n')) if (l.trim()) ours.add(l.trim()); } catch { /* empty */ }
    const skip = [extractOptionsBlock(text), extractSettingsBlock(text), extractNotifyTail(text)].filter(Boolean);
    let rest = text;
    for (const b of skip) rest = rest.replace(b, '\n');
    const optsAt = extractOptionsBlock(text) ? text.indexOf(extractOptionsBlock(text)) + extractOptionsBlock(text).length : -1;
    const user = [];
    const otherLines = [];
    for (const line of rest.split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#') || ours.has(t)) continue;
      const s = parseSetLine(t);
      if (s && optionSpec(s.name)) user.push({ line: clip(t), name: s.name, after: optsAt >= 0 && text.lastIndexOf(line) > optsAt });
      else otherLines.push(clip(t));
    }
    for (const it of managed) {
      if (it.kind === 'opt' && optionSpec(it.name)) continue;
      for (const l of it.lines) if (l.trim() && !l.trim().startsWith('#')) otherLines.push(clip(l.trim()));
    }
    const file = new Map();
    let inBlock = false;
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (t === OPTIONS_START) inBlock = true;
      else if (t === OPTIONS_END) inBlock = false;
      const s = parseSetLine(t);
      if (s && optionSpec(s.name) && !s.append && /[gs]/.test(s.flags)) file.set(s.name, { value: s.value, managed: inBlock });
    }
    return { managed, user, other: otherLines.length, otherLines, file };
  }

  async function info(q = {}) {
    const ver = await versions();
    const want = (() => {
      if (q.all) return TMUX_OPTIONS;
      if (q.names) return String(q.names).split(',').slice(0, NAMES_MAX).map((n) => optionSpec(n.trim())).filter(Boolean);
      if (q.q || q.group) return searchOptions(q.q, { group: q.group || '' });
      return null;
    })();
    const target = typeof q.target === 'string' && q.target ? q.target : '';
    if (target && !targetLevel(target)) return { status: 400, body: { ok: false, error: 'target must be a session name, a window (session:index or @id) or a pane id (%N)' } };
    const live = ver.running ? await liveValues(target) : { global: new Map(), local: null };
    const text = readConf();
    const view = confView(text);
    const shared = sharedStatus({ platform, home, conf: text, fs });
    const ownerSet = new Set(shared.override || !shared.loaded ? [] : shared.ownerSet);
    const managedBy = new Map();
    for (const it of view.managed) if (it.kind === 'opt') managedBy.set(it.name, [...(managedBy.get(it.name) || []), it.append ? `+${it.value}` : it.value]);
    const row = (e) => {
      const r = {
        name: e.name, scope: e.scope, type: e.type, group: e.group, since: e.since, default: defaultOn(e, ver.effective),
        description: e.description, asks: e.asks, supported: supportedOn(e, ver.effective),
        status: e.owned ? 'owned' : e.appendOnly ? 'append-only' : supportedOn(e, ver.effective) === false ? 'unsupported' : 'ok',
      };
      for (const k of ['values', 'min', 'max', 'array', 'format', 'runs', 'mcp', 'note', 'owned', 'appendOnly']) if (e[k] !== undefined) r[k] = e[k];
      if (live.global.has(e.name)) r.current = live.global.get(e.name);
      if (live.local && live.local.has(e.name)) r.local = live.local.get(e.name);
      if (managedBy.has(e.name)) r.managed = managedBy.get(e.name);
      if (view.file.has(e.name)) r.file = view.file.get(e.name);
      if (ownerSet.has(e.name)) r.owner = true;
      return r;
    };
    const changed = ver.running
      ? TMUX_OPTIONS.filter((e) => live.global.has(e.name) && valueText(live.global.get(e.name)) !== defaultOn(e, ver.effective))
        .map((e) => ({ name: e.name, value: live.global.get(e.name), default: defaultOn(e, ver.effective) }))
      : [];
    const conflicts = view.user.filter((u) => u.after && managedBy.has(u.name)).map((u) => u.name);
    return {
      status: 200,
      body: {
        ok: true,
        version: { server: ver.server && ver.server.text, binary: ver.binary && ver.binary.text, running: ver.running },
        features: FEATURES.map((f) => ({ id: f.id, label: f.label, since: f.since, supported: ver.effective ? versionAtLeast(ver.effective, f.since) : null })),
        groups: GROUPS.map((g) => ({ ...g, count: TMUX_OPTIONS.filter((e) => e.group === g.id).length })),
        catalogue: TMUX_OPTIONS.length,
        changed,
        managed: view.managed.flatMap((it) => it.lines).slice(0, LINES_MAX).map((l) => clip(l)),
        user: view.user.slice(0, LINES_MAX).map(({ line, name }) => ({ line, name })),
        userOtherLines: view.other,
        otherLines: view.otherLines.slice(0, LINES_MAX),
        conflicts: [...new Set(conflicts)],
        shared: {
          loaded: shared.loaded, override: shared.override, ownerSet: [...ownerSet], unresolved: shared.unresolved, stale: shared.stale,
        },
        recipes: RECIPES.map((r) => ({ ...r, supported: ver.effective ? versionAtLeast(ver.effective, r.since) : null })),
        ...(want ? { options: want.map(row) } : {}),
        ...(target ? { target } : {}),
      },
    };
  }

  async function change(m, { mcp = false } = {}) {
    const bad = (error, status = 400, extra = {}) => ({ status, body: { ok: false, error, ...extra } });
    if (!m || typeof m !== 'object' || Array.isArray(m)) return bad('body must be a JSON object');
    for (const k of Object.keys(m)) if (!BODY_KEYS.has(k)) return bad(`unknown field ${clip(k, 40)}`);
    const op = m.op;
    if (op !== 'set' && op !== 'unset') return bad('op must be set or unset');
    const spec = optionSpec(m.name);
    if (typeof m.name !== 'string' || !spec) return bad(`${clip(String(m.name ?? ''), 60) || 'name'} is not a tmux option TermTether knows; tmux_info lists them`);
    const persist = m.persist === undefined ? true : m.persist;
    const append = m.append === undefined ? false : m.append;
    if (typeof persist !== 'boolean' || typeof append !== 'boolean') return bad('persist and append must be true or false');
    const target = m.target === undefined ? '' : m.target;
    if (typeof target !== 'string') return bad('target must be a string');
    if (persist && target) return bad('a persistent change is global: leave out target, or set persist false to change one session, window or pane until tmux restarts');
    const mcpWhy = mcp ? mcpRefusal(spec, { op, value: m.value, append }) : '';
    if (mcpWhy) return bad(mcpWhy, 403, { code: 'runs' });
    const ver = await versions();
    const why = refusal(spec, { append, unset: op === 'unset', version: ver.effective });
    if (why) return bad(why, spec.owned || spec.appendOnly ? 403 : 400, { code: spec.owned || spec.appendOnly ? 'owned' : 'unsupported' });
    let value = null;
    if (op === 'set' || append) {
      const n = normalizeValue(spec, m.value);
      if (n.error) return bad(n.error);
      value = n.value;
    }
    const s = scopeFlags(spec, target);
    if (s.error) return bad(s.error);
    if (!ver.running && !persist) return bad('no tmux server is running, so there is nothing to change until it restarts; use persist true', 409);

    let hook = '';
    let autosave = '';
    if (AUTOSAVE_OPTIONS.has(spec.name)) {
      hook = await liveContinuumHook(ver.running);
      if (hook && op === 'set' && !append) {
        if (spec.name === 'status-interval' && value === '0') {
          return bad('status-interval 0 never refreshes the status line, and tmux-continuum saves sessions from that refresh, so TermTether\'s autosave would stop. Use 1 or more.', 409, { code: 'autosave' });
        }
        if (spec.name === 'status-right' && !CONTINUUM_SAVE_RE.test(value)) {
          value = withContinuumHook(value, hook);
          autosave = 'Kept tmux-continuum\'s autosave hook at the front of status-right; it shows nothing.';
        }
        if (spec.name === 'status' && value === 'off') autosave = 'With the status line off, tmux-continuum no longer autosaves sessions (it runs from status-right); they are not saved for a reboot until the status line is back on.';
        if (spec.name === 'status-format' && !/status-right/.test(value)) autosave = 'This status-format does not show status-right, where tmux-continuum autosaves sessions from; without it they are not saved for a reboot.';
      }
    }

    return serial(async () => {
      let live = false;
      let warn = '';
      if (ver.running) {
        let argv;
        if (op === 'set') argv = setArgv(spec, value, { target, append }).argv;
        else if (append) {
          const shown = await tmux(['show-options', ...s.flags, spec.name]);
          const list = shown.ok ? parseShow(shown.out).get(spec.name) : null;
          const at = Array.isArray(list) ? list.indexOf(value) : -1;
          argv = at >= 0 ? ['set-option', '-u', ...s.flags, `${spec.name}[${at}]`] : null;
        } else argv = setArgv(spec, null, { target }).argv;
        if (argv) {
          const r = await tmux(argv);
          if (!r.ok) return bad(`tmux refused it: ${lastLine(r.err)}`);
          live = true;
        }
        if (live && hook && spec.name === 'status-right' && op === 'unset' && !append && !target) {
          const cur = await tmux(['show-options', '-gv', 'status-right']);
          if (cur.ok && !CONTINUUM_SAVE_RE.test(cur.out)) {
            await tmux(['set-option', '-g', 'status-right', withContinuumHook(cur.out.replace(/\n$/, ''), hook)]);
            autosave = 'Kept tmux-continuum\'s autosave hook at the front of status-right.';
          }
        }
      }
      let lines = [];
      if (persist) {
        const text = readConf();
        const items = parseManaged(optionsBlockBody(text));
        const next = op === 'set' ? setManaged(items, spec, value, { append }) : unsetManaged(items, spec.name, { append, value });
        const out = applyOptionsBlock(text, renderManaged(next));
        if (Buffer.byteLength(out, 'utf8') > MAX_CONF_BYTES) return bad('~/.tmux.conf would be too large', 413);
        if (out !== text) {
          try { writeConf(out); } catch { return bad(live ? 'applied to the running tmux, but ~/.tmux.conf could not be written' : '~/.tmux.conf could not be written', 500); }
        }
        if (op === 'set') lines = confLines(spec, value, { append });
        const own = confView(out).user.filter((u) => u.name === spec.name);
        if (own.length) warn = `Your own line in ~/.tmux.conf also sets ${spec.name} (${own[0].line}); the later line wins when tmux loads the file.`;
      }
      if (!ver.running) warn = [warn, 'No tmux server is running: the change applies when tmux next starts.'].filter(Boolean).join(' ');
      if (autosave) warn = [autosave, warn].filter(Boolean).join(' ');
      let now;
      if (ver.running && !(op === 'unset' && append)) {
        const r = await tmux(['show-options', '-v', ...s.flags.filter((f) => f !== '-u'), spec.name]);
        if (r.ok) now = r.out.replace(/\n$/, '');
      }
      return {
        status: 200,
        body: {
          ok: true, op, name: spec.name, scope: spec.scope, ...(target ? { target } : {}), ...(append ? { append: true } : {}),
          ...(value !== null ? { value } : {}), ...(now !== undefined ? { current: clip(now, 2000) } : {}),
          persisted: persist, live, lines, ...(warn ? { warn } : {}), ...(spec.note ? { note: spec.note } : {}),
        },
      };
    });
  }

  function confText() {
    const text = readConf();
    return { status: 200, body: { ok: true, path: '~/.tmux.conf', text, hash: confHash(text), hasNotify: hasNotifyHooks(text) } };
  }

  async function loadCopy(text, probe) {
    const first = await loadOnce(text, probe);
    return first.error || first.gone ? loadOnce(text, probe) : first;
  }
  let loads = 0;
  async function loadOnce(text, probe) {
    const name = `tt-cfchk-${process.pid}-${randomBytes(4).toString('hex')}`;
    const t = scratch(name);
    const call = (argv) => new Promise((done) => {
      try { t(argv, (err, out) => done(err ? { ok: false, err, out: String(out || '') } : { ok: true, out: String(out || '') })); } catch (err) { done({ ok: false, err }); }
    });
    const answered = (r) => r.ok || (!!r.err && typeof r.err.code === 'number' && !r.err.killed);
    const silent = { error: 'tmux did not answer in time while checking the edit, so the box may be busy; try again' };
    const n = ++loads;
    const file = `${realConf()}.tt-load-${process.pid}-${n}.tmp`;
    const whole = `${realConf()}.tt-parse-${process.pid}-${n}.tmp`;
    const msgs = (r, f) => {
      if (r.ok) return [];
      const m = `${(r.err && r.err.stderr) || ''}\n${r.out || ''}`.split('\n')
        .map((l) => l.split(f).join('').replace(/^:\d+:\s*/, '').trim()).filter(Boolean);
      return m.length ? m : ['tmux could not load it'];
    };
    let sock = typeof t.socket === 'string' ? t.socket : '';
    try {
      fs.writeFileSync(file, checkCopy(text), { mode: 0o600 });
      fs.writeFileSync(whole, String(text), { mode: 0o600 });
      const up = await call(['new-session', '-d', '-P', '-F', '#{socket_path} #{session_id} #{window_id} #{pane_id}', '-s', 'tt-check', '-x', '80', '-y', '24', 'sleep 300',
        ...ownedProbes(probe).flatMap((argv) => [';', ...argv])]);
      if (!up.ok) return { error: 'could not start a throwaway tmux server to check the edit' };
      const [path, sid, wid, pid] = up.out.trim().split(' ');
      if (path) sock = path;
      if (!pid) return { error: 'could not start a throwaway tmux server to check the edit' };
      const parse = await call(['source-file', '-n', whole]);
      if (!answered(parse)) return silent;
      const load = await call(['source-file', file]);
      if (!answered(load)) return silent;
      const errors = [...msgs(parse, whole).filter((l) => !/unknown flag|usage:/i.test(l)), ...msgs(load, file)];
      const part = `tt-part-${randomBytes(8).toString('hex')}`;
      const scopes = [['', ['-s']], ['', ['-g']], ['', ['-gw']], ['session:', ['-t', sid]], ['window:', ['-w', '-t', wid]], ['pane:', ['-p', '-t', pid]]];
      const read = await call(scopes.flatMap(([, flags], i) => [...(i ? [';', 'display-message', '-p', part, ';'] : []), 'show-options', ...flags]));
      if (!answered(read)) return silent;
      const values = new Map();
      read.out.split(`${part}\n`).forEach((out, i) => {
        for (const [k, v] of parseShow(out)) values.set(scopes[i][0] + k, v);
      });
      if (!read.ok && !values.size) return { values, errors, gone: true };
      return { values, errors };
    } finally {
      await call([...SCRATCH_STOP]);
      for (const f of [file, whole]) { try { fs.unlinkSync(f); } catch { /* empty */ } }
      if (sock && sock.endsWith(`/${name}`)) { try { fs.unlinkSync(sock); } catch { /* empty */ } }
    }
  }

  async function saveConf(m) {
    const bad = (error, status = 400, extra = {}) => ({ status, body: { ok: false, error, ...extra } });
    if (!m || typeof m !== 'object' || Array.isArray(m)) return bad('body must be a JSON object');
    for (const k of Object.keys(m)) if (!['op', 'text', 'base'].includes(k)) return bad(`unknown field ${clip(k, 40)}`);
    const v = validateConfText(m.text);
    if (!v.ok) return bad(v.error === 'too large' ? '~/.tmux.conf would be too large' : v.error, v.error === 'too large' ? 413 : 400);
    if (typeof m.base !== 'string' || !/^[0-9a-f]{64}$/.test(m.base)) return bad('base must be the hash the editor loaded with the file');
    const stale = (cur) => bad('~/.tmux.conf changed since this editor loaded it (an option set from Settings or the box MCP, or another editor). Nothing was saved: load the current file and make the edit again.', 409, { code: 'stale', text: cur, hash: confHash(cur) });
    return serial(async () => {
      const cur = readConf();
      if (confHash(cur) !== m.base) return stale(cur);
      const ver = await versions();
      const hook = await liveContinuumHook(ver.running).then((h) => h || continuumHook({ conf: m.text, home }));
      const plan = planConfEdit({ before: cur, text: m.text, version: ver.effective, hook });
      if (plan.error) return bad(plan.error, plan.status, { code: plan.code, ...(plan.line ? { line: plan.line } : {}) });
      if (Buffer.byteLength(plan.text, 'utf8') > MAX_CONF_BYTES) return bad('~/.tmux.conf would be too large', 413);
      const loaded = [];
      for (const [t, probe] of [[cur, 'a'], [plan.text, 'a'], [cur, 'b'], [plan.text, 'b']]) {
        const l = await loadCopy(t, probe);
        if (l.error) return bad(`${l.error}; nothing was saved`, 503, { code: 'unchecked' });
        loaded.push(l);
      }
      const [before, after, beforeB, afterB] = loaded;
      const sem = semanticCheck({ before, after, beforeB, afterB, continuum: loadsContinuum(plan.text) });
      if (sem.error) return bad(sem.error, sem.status, { code: sem.code, ...(sem.line ? { line: sem.line } : {}) });
      const now = readConf();
      if (confHash(now) !== m.base) return stale(now);
      if (plan.text !== now) {
        try { writeConf(plan.text); } catch { return bad('~/.tmux.conf could not be written', 500); }
      }
      try { refreshSharedConf({ platform, home, conf: plan.text, fs }); } catch { /* empty */ }
      let reloaded = false;
      let error;
      if (ver.running) {
        const r = await tmux(['source-file', confFile]);
        reloaded = r.ok;
        if (!r.ok) error = `saved, but tmux reported: ${lastLine(r.err).replace(realConf(), '~/.tmux.conf').replace(confFile, '~/.tmux.conf')}`;
      }
      const warn = [...plan.warn, ...sem.warn, ...(ver.running ? [] : ['No tmux server is running: the file applies when tmux next starts.'])];
      return {
        status: 200,
        body: {
          ok: true, text: plan.text, hash: confHash(plan.text), changed: plan.text !== m.text, reloaded,
          hasNotify: hasNotifyHooks(plan.text), ...(warn.length ? { warn: [...new Set(warn)].join(' ') } : {}), ...(error ? { error } : {}),
        },
      };
    });
  }

  async function setOverrideOp(m) {
    const bad = (error, status = 400) => ({ status, body: { ok: false, error } });
    if (!m || typeof m !== 'object' || Array.isArray(m)) return bad('body must be a JSON object');
    for (const k of Object.keys(m)) if (!['op', 'on'].includes(k)) return bad(`unknown field ${clip(k, 40)}`);
    if (typeof m.on !== 'boolean') return bad('on must be true or false');
    return serial(async () => {
      try { setOverride({ home, on: m.on, fs }); } catch { return bad('~/.tmux/termtether.override could not be changed', 500); }
      const text = readConf();
      try { refreshSharedConf({ platform, home, conf: text, fs }); } catch { return bad('~/.tmux/termtether.conf could not be written', 500); }
      const ver = await versions();
      let reloaded = false;
      if (ver.running) reloaded = (await tmux(['source-file', confFile])).ok;
      const st = sharedStatus({ platform, home, conf: text, fs });
      return { status: 200, body: { ok: true, override: st.override, reloaded, ownerSet: st.override ? [] : st.ownerSet } };
    });
  }

  return { info, change, versions, confText, saveConf, setOverride: setOverrideOp };
}

export function createTmuxOptionsRoute(opts) {
  const api = opts && typeof opts.info === 'function' ? opts : createTmuxOptions(opts);
  return function serveTmuxOptions(req, res) {
    const send = (r) => { try { res.writeHead(r.status, { ...SEC_HEADERS, ...JSON_HEADERS }); res.end(JSON.stringify(r.body)); } catch { /* empty */ } };
    const fail = () => send({ status: 500, body: { ok: false, error: 'tmux options failed' } });
    if (req.method === 'GET') {
      let q = {};
      try { q = Object.fromEntries(new URL(req.url, 'http://x').searchParams); } catch { q = {}; }
      if (q.conf === '1') return Promise.resolve().then(() => api.confText()).then(send, fail);
      return api.info({ q: q.q, group: q.group, names: q.names, target: q.target, all: q.all === '1' }).then(send, fail);
    }
    if (req.method !== 'POST') return send({ status: 405, body: { ok: false, error: 'GET or POST' } });
    return readJsonBody(req, res, (m) => {
      if (m && m.op === 'conf') {
        if (isMcpRequest(req)) return send({ status: 403, body: { ok: false, code: 'ui-only', error: 'editing ~/.tmux.conf as text is for the owner in Settings; use tmux_set_option' } });
        return api.saveConf(m).then(send, fail);
      }
      if (m && m.op === 'override') {
        if (isMcpRequest(req)) return send({ status: 403, body: { ok: false, code: 'ui-only', error: 'the TermTether-settings override is for the owner in Settings' } });
        return api.setOverride(m).then(send, fail);
      }
      return api.change(m, { mcp: isMcpRequest(req) }).then(send, fail);
    }, MAX_CONF_BYTES * 2 + 1024);
  };
}

const confFile = tmuxConfPath(HOME);
export const serveTmuxOptions = createTmuxOptionsRoute({ run: tmuxRun, confFile, platform: confPlatform(process.platform), home: HOME });

registerRoutes('tmux-options-route.mjs', [
  { path: PATH, handler: serveTmuxOptions },
]);
