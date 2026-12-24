import { readAlarm, ackAlarm } from './restore-alarm-store.mjs';
import { alarmView } from './restore-alarm.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { readSaveGapView, dismissSaveGap } from './save-gap-store.mjs';

export function readSaveGap(dir) {
  return readSaveGapView(dir);
}

export function makeRestoreAlarmHandler({ dir, callerOwner, readJsonBody, log = () => {}, saveNow = null, logSaveGap = () => {} }) {
  return function serveRestoreAlarm(req, res) {
    const j = (status, o) => { try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); } catch { /* empty */ } };
    if (req.method === 'GET') {
      try { return j(200, { ok: true, ...alarmView(readAlarm(dir)), saveGap: readSaveGap(dir) }); } catch { return j(500, { ok: false, error: 'could not read the restore alarm' }); }
    }
    if (req.method !== 'POST') return j(405, { ok: false, error: 'GET or POST' });
    const who = callerOwner(req);
    if (!who) return j(403, { ok: false, error: 'login required' });
    readJsonBody(req, res, (m) => {
      const action = m && typeof m.action === 'string' ? m.action : '';
      if (action === 'save-gap-retry') {
        if (typeof saveNow !== 'function') return j(501, { ok: false, error: 'save not available on this box' });
        logSaveGap(who, 'save now');
        return Promise.resolve().then(() => saveNow()).then((r) => {
          if (r.result === 'failed') return j(500, { ok: false, error: r.error || 'save failed' });
          return j(200, { ok: true, result: r.result, saveGap: readSaveGap(dir) });
        }, () => j(500, { ok: false, error: 'save failed' }));
      }
      if (action === 'save-gap-dismiss') {
        const gkey = typeof m.key === 'string' ? m.key : '';
        if (!gkey) return j(400, { ok: false, error: 'key required' });
        try {
          const r = dismissSaveGap(dir, gkey, 'ui');
          if (r.result === 'dismissed') logSaveGap(who, 'dismissed');
          return j(200, { ok: true, dismissed: r.result === 'dismissed', saveGap: r.gap });
        } catch { return j(500, { ok: false, error: 'could not dismiss' }); }
      }
      if (action) return j(400, { ok: false, error: 'unknown action' });
      const key = m && typeof m.key === 'string' ? m.key : '';
      if (!key) return j(400, { ok: false, error: 'key required' });
      try {
        const r = ackAlarm(dir, key, 'ui');
        if (r.result === 'acked') log(who);
        return j(200, { ok: true, acked: r.result === 'acked', ...alarmView(r.alarm) });
      } catch { return j(500, { ok: false, error: 'could not acknowledge' }); }
    }, 4096);
  };
}
