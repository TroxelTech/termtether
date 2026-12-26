import { readFileSync, writeFileSync, chmodSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { HOME } from './config.mjs';
import { readJsonBody } from './http-util.mjs';
import { SEC_HEADERS } from './bundle.mjs';
import { tmuxRun } from './tmux.mjs';
import {
  tmuxConfPath, notifyBinPath, confPlatform,
  hasNotifyHooks, confApiHeaders, restorePlan, withConfLock,
} from './tmux-conf.mjs';
import { tmuxSettingsBody } from './settings.mjs';
import { settingsRows } from './settings-api.mjs';
import { registerRoutes } from './route-registry.mjs';

export function serveTmuxConf(req, res) {
  const j = (status, o, then) => { try { res.writeHead(status, { ...SEC_HEADERS, ...confApiHeaders() }); res.end(JSON.stringify(o)); } catch (e) {} if (then) then(); };
  const file = tmuxConfPath(HOME);
  if (!file) return j(500, { ok: false, error: 'no home' });
  const platform = confPlatform(process.platform);
  const notifyBin = notifyBinPath(HOME);
  const readLive = () => { try { return readFileSync(file, 'utf8'); } catch (e) { return ''; } };
  if (req.method === 'GET') {
    const text = readLive();
    return j(200, { ok: true, path: '~/.tmux.conf', platform, text, hasNotify: hasNotifyHooks(text) });
  }
  if (req.method !== 'POST') return j(405, { ok: false, error: 'POST required' });
  return readJsonBody(req, res, (m) => {
    const op = String((m && m.op) || '');
    const source = (cb) => tmuxRun(['source-file', file], (err) => cb(!err));
    if (op === 'reload') {
      return source((ok) => j(ok ? 200 : 502, { ok, error: ok ? undefined : 'reload failed' }));
    }
    if (op === 'restore') return withConfLock(() => new Promise((done) => {
      const existing = readLive();
      let plan; try { plan = restorePlan({ platform, home: HOME, notifyBin, existing, settingsBody: tmuxSettingsBody(settingsRows(), { platform }) }); }
      catch (e) { return j(500, { ok: false, error: String((e && e.message) || e) }, done); }
      try {
        for (const f of plan.shared) {
          mkdirSync(dirname(f.path), { recursive: true });
          const tmp = `${f.path}.tt-${process.pid}`;
          writeFileSync(tmp, f.text);
          renameSync(tmp, f.path);
        }
        if (plan.backupExisting) writeFileSync(plan.backup, existing);
        writeFileSync(plan.path, plan.text);
        try { chmodSync(plan.path, 0o644); } catch (e) {}
      } catch (e) { return j(500, { ok: false, error: 'could not write' }, done); }
      const notice = plan.notifyOmitted ? `Restored without notify hooks: ${plan.notifyOmitted}` : undefined;
      return source((ok) => j(200, {
        ok: true, text: plan.text, reloaded: ok, hasNotify: hasNotifyHooks(plan.text), notice,
        error: ok ? undefined : 'saved but reload failed',
      }, done));
    }));
    if (op === 'save') return j(410, { ok: false, code: 'moved', error: 'Edit ~/.tmux.conf in Settings → tmux → config edit; it saves through /__termtether/tmux-options' });
    return j(400, { ok: false, error: 'unknown op' });
  });
}

registerRoutes('tmux-conf-route.mjs', [
  { path: '/__termtether/tmux.conf', handler: serveTmuxConf },
]);
