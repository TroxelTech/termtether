import { readJsonBody } from './http-util.mjs';
import { registerRoutes } from './route-registry.mjs';

import './agent-cost.mjs';
import './ai-tools.mjs';
import './capture-route.mjs';
import './chat-route.mjs';
import './collab-roster-route.mjs';
import './exit-copy-route.mjs';
import './files-api.mjs';
import './files-find.mjs';
import './files-ops.mjs';
import './fix-routes.mjs';
import './ime-state-route.mjs';
import './notifs.mjs';
import './notify-live.mjs';
import './prefs-route.mjs';
import './push-quiet.mjs';
import './quickstart.mjs';
import './rtc-stats.mjs';
import './session-auth.mjs';
import './settings-api.mjs';
import './setup-window.mjs';
import './shell-talk.mjs';
import './snippets-route.mjs';
import './social-route.mjs';
import './syntax-lint.mjs';
import './sys-job-route.mjs';
import './tmux-conf-route.mjs';
import './tmux-options-route.mjs';
import './updates.mjs';
import './urlat.mjs';
import './windows-api.mjs';

export { dispatchRoutes, routeFor, routeTable } from './route-registry.mjs';

const COLLAB_CHANNEL_PATHS = new Set([
  '/__termtether/collab/open',
  '/__termtether/collab/join',
  '/__termtether/collab/send',
  '/__termtether/collab/send-file',
  '/__termtether/collab/read',
  '/__termtether/collab/save-file',
  '/__termtether/collab/channels',
  '/__termtether/collab/close',
  '/__termtether/collab/people',
]);

const bound = Object.create(null);
const ROOT_ROWS = [
  { path: '/__termtether/events', name: 'serveEvents' },
  { path: '/__termtether/metrics', name: 'serveMetrics' },
  { path: '/__termtether/winevent', name: 'serveWinEvent' },
  { path: '/__termtether/automode', name: 'serveAutoMode' },
  { path: '/__termtether/status', name: 'serveStatus' },
  { path: '/__termtether/mcp/audit', name: 'serveAudit' },
  { path: '/__termtether/box-mcp', name: 'serveBoxMcp', async: true },
  { path: '/__termtether/approve', name: 'serveApprove' },
  { path: '/__termtether/share', name: 'serveShare' },
  { path: '/__termtether/collab/setup', name: 'serveCollabSetup', async: true, pathArg: true },
  { path: '/__termtether/collab/transcript', name: 'serveCollabTranscript' },
  { paths: COLLAB_CHANNEL_PATHS, name: 'serveCollabChannels', async: true, pathArg: true },
  { path: '/__termtether/chat-read', name: 'serveChatRead', async: true },
  { path: '/__termtether/role', name: 'serveRole' },
  { path: '/__termtether/forwards', name: 'serveForwards' },
  { path: '/__termtether/backup', name: 'serveBackup' },
  { path: '/__termtether/server-version', name: 'serveServerVersion' },
  { path: '/__termtether/dep-versions', name: 'serveDepVersions' },
  { path: '/__termtether/openfiles', name: 'serveOpenFiles' },
  { path: '/__termtether/open', name: 'serveOpen' },
  { path: '/__termtether/vapidPublicKey', name: 'serveVapidKey' },
  { path: '/__termtether/subscribe', name: 'serveSubscribe' },
  { path: '/__termtether/push', name: 'servePush' },
  { path: '/__termtether/question-over', name: 'serveQuestionOver' },
  { path: '/__termtether/dev-usage', name: 'serveDevUsage' },
  { path: '/__termtether/feedback', name: 'serveFeedback' },
  { path: '/__termtether/restore-alarm', name: 'serveRestoreAlarm' },
  { path: '/__termtether/term-notice', name: 'serveTermNotice' },
  { path: '/__termtether/session-policy', name: 'serveSessionPolicy' },
  { path: '/__termtether/handles', name: 'serveHandles' },
];
const BOUND_NAMES = new Set([...ROOT_ROWS.map((r) => r.name), 'pathRoutes']);
const late = ({ name, pathArg }) => (pathArg
  ? (req, res, path) => bound[name](req, res, path)
  : (req, res) => bound[name](req, res));
registerRoutes('routes.mjs', [
  ...ROOT_ROWS.map((r) => ({ ...r, handler: late(r) })),
  { path: '/__termtether/pathstat', name: 'pathRoutes.servePathStat', handler: (req, res) => bound.pathRoutes.servePathStat(req, res, (r, cb) => readJsonBody(r, res, cb, 16384)) },
  { path: '/__termtether/pview', name: 'pathRoutes.servePathView', handler: (req, res) => bound.pathRoutes.servePathView(req, res) },
  { path: '/__termtether/pzip', name: 'pathRoutes.servePathZip', handler: (req, res) => bound.pathRoutes.servePathZip(req, res) },
]);

export function bindRoutes(deps) {
  for (const key of Object.keys(deps)) if (BOUND_NAMES.has(key)) bound[key] = deps[key];
}
