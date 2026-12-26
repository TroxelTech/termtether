import { buildBundle, parseBundle, planImport, MAX_BACKUP_BYTES } from './backup-bundle.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { resolveTarget, LOCAL_HOST } from './fwd-target.mjs';

const SECTIONS = ['settings', 'snippets', 'forwards'];

export function createBackupRoute({
  snippets, fwd, fwdEnabled = () => false, deny = [], resolve = resolveTarget,
  settingsRows, writeSetting, readPrefs, writePrefs, readJsonBody, now = Date.now, log = console,
  isBoxOwner = () => false,
}) {
  const reply = (res, code, obj, headers = {}) => {
    res.writeHead(code, { ...JSON_HEADERS, ...headers });
    res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
  };
  const partKey = (key) => { try { return settingsRows().some((r) => r && r.key === key && r.part); } catch { return true; } };
  const current = () => {
    const on = fwdEnabled();
    return {
      settingsRows: settingsRows(), prefs: readPrefs() || {}, snippets: snippets.read(),
      forwards: on ? fwd.list() : [], forwardsEnabled: on, deny,
    };
  };

  const actorOf = (req) => { try { return isBoxOwner(req) === true ? 'owner' : 'guest'; } catch { return 'guest'; } };
  async function applyForward(it, by) {
    if (it.status === 'new') {
      const port = it.scheme === 'https' ? `https://${it.host}:${it.port}` : it.target;
      let addr;
      if (it.host !== LOCAL_HOST) {
        try { addr = await resolve(it.host); } catch (e) { return { error: `could not resolve ${it.host}` }; }
      }
      return fwd.add({ port, name: it.name, path: it.path, addr }, by);
    }
    if (it.status !== 'conflict') return null;
    const r = fwd.edit(it.target, { name: it.name, path: it.path }, by);
    if (r.error || it.current.scheme === it.scheme) return r;
    return fwd.setScheme(it.target, it.scheme, by);
  }

  async function apply(plan, take, scope, by) {
    const done = { added: 0, replaced: 0, kept: 0, same: 0, skipped: 0, failed: [] };
    const want = (it) => take.has(it.id);
    const count = (it, r) => {
      if (it.status === 'same') { done.same++; return; }
      if (it.status === 'skip') { done.skipped++; return; }
      if (!want(it)) { if (it.status === 'conflict') done.kept++; return; }
      if (r && (r.ok === false || (r.error && r.ok !== true))) {
        done.failed.push({ kind: it.kind, what: it.label || it.target, why: String(r.error || 'failed') });
        return;
      }
      if (it.status === 'new') done.added++;
      else done.replaced++;
    };
    if (scope.settings) {
      const patch = {};
      const prefTaken = [];
      for (const it of plan.settings) {
        if (it.kind === 'pref') {
          if (want(it)) { patch[it.key] = it.value; prefTaken.push(it); }
          else count(it, null);
          continue;
        }
        if (want(it) && by.actor !== 'owner' && partKey(it.key)) { count(it, { error: 'only the box owner can change this setting' }); continue; }
        count(it, want(it) ? writeSetting(it.key, it.value) : null);
      }
      if (prefTaken.length) {
        const ok = writePrefs(patch);
        for (const it of prefTaken) count(it, ok ? null : { error: 'could not save' });
      }
    }
    if (scope.snippets) {
      const items = plan.snippets;
      for (const it of items) if (it.status !== 'new') count(it, want(it) ? snippets.apply({ op: 'edit', i: it.i, label: it.label, text: it.text }) : null);
      for (const it of items) if (it.status === 'new') count(it, want(it) ? snippets.apply({ op: 'add', label: it.label, text: it.text }) : null);
    }
    if (scope.forwards) {
      for (const it of plan.forwards) {
        let r = null;
        if (want(it)) {
          try { r = await applyForward(it, by); } catch (e) { r = { error: 'failed' }; }
        }
        count(it, r);
      }
    }
    return done;
  }

  function indexPlan(plan) {
    const byId = new Map();
    for (const key of SECTIONS) {
      for (const it of plan[key] || []) {
        if (!it || typeof it.id !== 'string' || byId.has(it.id)) return { error: 'the plan has no stable id for an item' };
        byId.set(it.id, it);
      }
    }
    return { byId };
  }

  function takesFromItems(plan, items) {
    const idx = indexPlan(plan);
    if (idx.error) return idx;
    const take = new Set();
    const seen = new Set();
    for (const row of items) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || row.take !== 'file') {
        return { error: 'each chosen item needs an id and take "file"' };
      }
      if (seen.has(row.id)) return { error: 'an item is listed twice' };
      seen.add(row.id);
      const it = idx.byId.get(row.id);
      if (!it || (it.status !== 'new' && it.status !== 'conflict')) {
        return { error: 'unknown or stale item "' + row.id + '" — preview the file again' };
      }
      take.add(row.id);
    }
    return { take };
  }

  function takesFromLegacy(plan, conflicts, sections) {
    const take = new Set();
    for (const key of SECTIONS) {
      if (!sections[key]) continue;
      for (const it of plan[key]) {
        if (it.status === 'new' || (it.status === 'conflict' && conflicts === 'replace')) take.add(it.id);
      }
    }
    return take;
  }

  return function serveBackup(req, res) {
    if (req._ttMcp === true) return reply(res, 403, { ok: false, error: 'not available to the box MCP' });
    if (req.method === 'GET') {
      const body = JSON.stringify(buildBundle({
        settingsRows: settingsRows(), prefs: readPrefs() || {}, snippets: snippets.read(),
        forwards: fwdEnabled() ? fwd.list() : [], now,
      }), null, 2) + '\n';
      return reply(res, 200, body, { 'content-disposition': 'attachment; filename="termtether-export.json"' });
    }
    if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method not allowed' });
    return readJsonBody(req, res, (m) => {
      if (!m || typeof m !== 'object') return reply(res, 400, { ok: false, error: 'the file is too large or not JSON' });
      if (m.op !== 'preview' && m.op !== 'apply') return reply(res, 400, { ok: false, error: 'unknown op' });
      const p = parseBundle(m.bundle);
      if (!p.ok) return reply(res, 400, { ok: false, error: p.error });
      const plan = planImport(p.bundle, current());
      if (m.op === 'preview') return reply(res, 200, { ok: true, exported: p.bundle.exported, plan });
      const allOn = { settings: true, snippets: true, forwards: true };
      let take, scope;
      if (Object.prototype.hasOwnProperty.call(m, 'items')) {
        if (!Array.isArray(m.items)) return reply(res, 400, { ok: false, error: 'items must be a list' });
        const chosen = takesFromItems(plan, m.items);
        if (chosen.error) return reply(res, 400, { ok: false, error: chosen.error });
        take = chosen.take;
        scope = allOn;
      } else {
        if (m.conflicts !== 'keep' && m.conflicts !== 'replace') return reply(res, 400, { ok: false, error: 'choose keep or replace for conflicts' });
        const sec = m.sections && typeof m.sections === 'object' ? m.sections : {};
        scope = Object.fromEntries(SECTIONS.map((k) => [k, sec[k] !== false]));
        take = takesFromLegacy(plan, m.conflicts, scope);
      }
      return apply(plan, take, scope, { actor: actorOf(req) }).then((done) => {
        if (typeof log.log === 'function') log.log(`[termtether/backup] import: ${done.added} added, ${done.replaced} replaced, ${done.kept} kept, ${done.failed.length} failed`);
        reply(res, 200, { ok: true, done, plan: planImport(p.bundle, current()) });
      }, () => reply(res, 500, { ok: false, error: 'import failed' }));
    }, MAX_BACKUP_BYTES + 4096);
  };
}
