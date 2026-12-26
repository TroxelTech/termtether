
import { CO_OWNER_AI, READ_ONLY_ANY_WORKSPACE, READ_ONLY_FILES } from './share-role-gate.mjs';

export const PUBLIC = 'public';
export const BOX = 'box';
export const CALLER = 'caller';

export const PART_ROUTE_PREFIX = '/__termtether/p/';
const PART_ROUTE_RE = /^\/__termtether\/p\/[a-z][a-z0-9-]{0,31}\/[a-z0-9][a-z0-9._-]{0,63}$/;
const PART_ROUTES = new Set();

export function registerPartRoute(path) {
  if (typeof path !== 'string' || !PART_ROUTE_RE.test(path) || path.includes('..')) throw new TypeError(`registerPartRoute: bad path ${String(path)}`);
  PART_ROUTES.add(path);
}

export function isPartRoute(path) { return PART_ROUTES.has(path); }

const PREFIXES = Object.freeze([
  ['/__termtether/fonts/', BOX],
  ['/__termtether/ttyd-client.', BOX],
]);

const EXACT = new Map([
  ['/__termtether/health', PUBLIC],

  ['/__termtether/select', CALLER],
  ['/__termtether/win', CALLER],
  ['/__termtether/open', CALLER],
  ['/__termtether/panes', CALLER],
  ['/__termtether/tapgeom', CALLER],
  ['/__termtether/last', CALLER],
  ['/__termtether/server-update', CALLER],
  ['/__termtether/sys-job', CALLER],
  ['/__termtether/setup-window', CALLER],
  ['/__termtether/pathstat', CALLER],
  ['/__termtether/forwards', CALLER],
  ['/__termtether/role', CALLER],
  ['/__termtether/ime-state', CALLER],

  ['/__termtether/approve', BOX],
  ['/__termtether/apple-touch-icon.png', BOX],
  ['/__termtether/automode', BOX],
  ['/__termtether/autoupdate', BOX],
  ['/__termtether/bundle-hash', BOX],
  ['/__termtether/collab/setup', BOX],
  ['/__termtether/collab/transcript', BOX],
  ['/__termtether/collab/roster', BOX],
  ['/__termtether/collab/open', BOX],
  ['/__termtether/collab/join', BOX],
  ['/__termtether/collab/send', BOX],
  ['/__termtether/collab/send-file', BOX],
  ['/__termtether/collab/read', BOX],
  ['/__termtether/collab/save-file', BOX],
  ['/__termtether/collab/channels', BOX],
  ['/__termtether/collab/close', BOX],
  ['/__termtether/collab/people', BOX],
  ['/__termtether/chat-read', BOX],
  ['/__termtether/capture', BOX],
  ['/__termtether/pin-check', BOX],
  ['/__termtether/conn-card.js', BOX],
  ['/__termtether/dep-versions', BOX],
  ['/__termtether/dev-usage', BOX],
  ['/__termtether/dl', BOX],
  ['/__termtether/events', BOX],
  ['/__termtether/exitcopy', BOX],
  ['/__termtether/feedback', BOX],
  ['/__termtether/find', BOX],
  ['/__termtether/fsop', BOX],
  ['/__termtether/handles', BOX],
  ['/__termtether/icon-192.png', BOX],
  ['/__termtether/icon-512.png', BOX],
  ['/__termtether/ime-shim.js', BOX],
  ['/__termtether/install', BOX],
  ['/__termtether/lastws', BOX],
  ['/__termtether/lint', BOX],
  ['/__termtether/ls', BOX],
  ['/__termtether/manifest.webmanifest', BOX],
  ['/__termtether/mcp/audit', BOX],
  ['/__termtether/box-mcp', BOX],
  ['/__termtether/setup-window/status', BOX],
  ['/__termtether/mute', BOX],
  ['/__termtether/notif-badge.png', BOX],
  ['/__termtether/notifs', BOX],
  ['/__termtether/openfiles', BOX],
  ['/__termtether/prefs', BOX],
  ['/__termtether/quickstart', BOX],
  ['/__termtether/push', BOX],
  ['/__termtether/question-over', BOX],
  ['/__termtether/pview', BOX],
  ['/__termtether/pzip', BOX],
  ['/__termtether/quiet', BOX],
  ['/__termtether/restore-alarm', BOX],
  ['/__termtether/revoke-all', BOX],
  ['/__termtether/term-notice', BOX],
  ['/__termtether/session-policy', BOX],
  ['/__termtether/rewrite', BOX],
  ['/__termtether/rewrite/models', BOX],
  ['/__termtether/rtc/diag', BOX],
  ['/__termtether/rtc/ice', BOX],
  ['/__termtether/rtc/offer', BOX],
  ['/__termtether/rtc/stat', BOX],
  ['/__termtether/rtc/stats', BOX],
  ['/__termtether/say', BOX],
  ['/__termtether/shell-talk', BOX],
  ['/__termtether/send', BOX],
  ['/__termtether/server-version', BOX],
  ['/__termtether/backup', BOX],
  ['/__termtether/settings', BOX],
  ['/__termtether/share', BOX],
  ['/__termtether/snippets', BOX],
  ['/__termtether/social', BOX],
  ['/__termtether/chat', BOX],
  ['/__termtether/status', BOX],
  ['/__termtether/subscribe', BOX],
  ['/__termtether/summary', BOX],
  ['/__termtether/sw.js', BOX],
  ['/__termtether/telemetry', BOX],
  ['/__termtether/tmux.conf', BOX],
  ['/__termtether/tmux-options', BOX],
  ['/__termtether/feedback-capture.js', BOX],
  ['/__termtether/settings-ui.js', BOX],
  ['/__termtether/link-mode.js', BOX],
  ['/__termtether/toolbar.js', BOX],
  ['/__termtether/toolbar-sheets.js', BOX],
  ['/__termtether/ttyd-client', BOX],
  ['/__termtether/upload', BOX],
  ['/__termtether/urlat', BOX],
  ['/__termtether/agent-cost', BOX],
  ['/__termtether/metrics', BOX],
  ['/__termtether/load-strip.js', BOX],
  ['/__termtether/agent-usage.js', BOX],
  ['/__termtether/parts', BOX],
  ['/__termtether/vapidPublicKey', BOX],
  ['/__termtether/notify-live', BOX],
  ['/__termtether/windows', BOX],
  ['/__termtether/winevent', BOX],
  ['/__termtether/zip', BOX],
]);


export function classify(path) {
  if (typeof path !== 'string' || !path) return null;
  const hit = EXACT.get(path);
  if (hit) return hit;
  if (PART_ROUTES.has(path)) return BOX;
  for (const [prefix, policy] of PREFIXES) if (path.startsWith(prefix)) return policy;
  return null;
}

export function isCallerScoped(path) { return classify(path) === CALLER; }

const POST_ONLY = new Set([
  '/__termtether/server-update',
  '/__termtether/setup-window',
  '/__termtether/fsop',
  '/__termtether/exitcopy',
  '/__termtether/rewrite',
  '/__termtether/lint',
  '/__termtether/say',
  '/__termtether/shell-talk',
  '/__termtether/summary',
  '/__termtether/approve',
  '/__termtether/collab/open',
  '/__termtether/collab/join',
  '/__termtether/collab/send',
  '/__termtether/collab/send-file',
  '/__termtether/collab/read',
  '/__termtether/collab/save-file',
  '/__termtether/collab/channels',
  '/__termtether/collab/close',
  '/__termtether/collab/people',
  '/__termtether/chat-read',
]);

export function methodAllowed(path, method) {
  if (!POST_ONLY.has(path)) return true;
  return method === 'POST';
}

const OWNER_ONLY = new Set([
  '/__termtether/chat-read',
  '/__termtether/revoke-all',
  '/__termtether/handles',
  '/__termtether/subscribe',
  '/__termtether/dev-usage',
  '/__termtether/telemetry',
  '/__termtether/collab/setup',
  '/__termtether/collab/transcript',
  '/__termtether/collab/roster',
  '/__termtether/notifs',
  '/__termtether/mute',
  '/__termtether/quiet',
  '/__termtether/agent-cost',
  '/__termtether/metrics',
  '/__termtether/feedback',
  '/__termtether/automode',
  '/__termtether/mcp/audit',
  '/__termtether/box-mcp',
  '/__termtether/social',
  '/__termtether/chat',
  '/__termtether/parts',
]);
const AI_ROUTES = Object.freeze([
  '/__termtether/say',
  '/__termtether/shell-talk',
  '/__termtether/rewrite',
  '/__termtether/rewrite/models',
  '/__termtether/summary',
]);
const MANAGER = new Set([
  '/__termtether/share',
  '/__termtether/settings',
  '/__termtether/quickstart',
  '/__termtether/backup',
  '/__termtether/server-update',
  '/__termtether/sys-job',
  '/__termtether/autoupdate',
  '/__termtether/status',
  '/__termtether/setup-window',
  '/__termtether/setup-window/status',
  '/__termtether/tmux-options',
  '/__termtether/tmux.conf',
]);
for (const p of AI_ROUTES) (CO_OWNER_AI ? MANAGER : OWNER_ONLY).add(p);

export function isOwnerOnly(path) { return OWNER_ONLY.has(path) || MANAGER.has(path) || PART_ROUTES.has(path); }

export function isManagerRoute(path) { return MANAGER.has(path); }

export function ownerOnlyRoutes() { return [...OWNER_ONLY, ...MANAGER]; }

export function strictOwnerOnlyRoutes() { return [...OWNER_ONLY]; }

export function managerRoutes() { return [...MANAGER]; }

const GET = Object.freeze(['GET', 'HEAD']);
const READONLY_ALLOW = new Map([
  ['/__termtether/health', GET],
  ['/__termtether/role', GET],
  ['/__termtether/ime-state', GET],
  ['/__termtether/events', GET],
  ['/__termtether/prefs', GET],
  ['/__termtether/lastws', GET],
  ['/__termtether/subscribe', null],
  ['/__termtether/rtc/ice', GET],
  ['/__termtether/rtc/offer', ['POST']],
  ['/__termtether/server-version', GET],
  ['/__termtether/bundle-hash', GET],
  ['/__termtether/pin-check', GET],
  ['/__termtether/term-notice', GET],
  ['/__termtether/session-policy', GET],
  ['/__termtether/notify-live', GET],
  ['/__termtether/vapidPublicKey', GET],
  ['/__termtether/ttyd-client', GET],
  ['/__termtether/toolbar.js', GET],
  ['/__termtether/toolbar-sheets.js', GET],
  ['/__termtether/settings-ui.js', GET],
  ['/__termtether/link-mode.js', GET],
  ['/__termtether/sw.js', GET],
  ['/__termtether/manifest.webmanifest', GET],
  ['/__termtether/icon-192.png', GET],
  ['/__termtether/icon-512.png', GET],
  ['/__termtether/apple-touch-icon.png', GET],
  ['/__termtether/notif-badge.png', GET],
  ['/__termtether/conn-card.js', GET],
  ['/__termtether/ime-shim.js', GET],
]);
if (READ_ONLY_ANY_WORKSPACE) {
  READONLY_ALLOW.set('/__termtether/capture', GET);
  READONLY_ALLOW.set('/__termtether/windows', GET);
  READONLY_ALLOW.set('/__termtether/panes', GET);
  READONLY_ALLOW.set('/__termtether/urlat', ['POST']);
}
if (READ_ONLY_FILES) {
  for (const p of ['/__termtether/ls', '/__termtether/dl', '/__termtether/zip', '/__termtether/pview', '/__termtether/pzip', '/__termtether/openfiles']) READONLY_ALLOW.set(p, GET);
  READONLY_ALLOW.set('/__termtether/pathstat', ['POST']);
}
const READONLY_PREFIXES = Object.freeze(['/__termtether/fonts/', '/__termtether/ttyd-client.']);

export function readOnlyAllowed(path, method = 'GET') {
  if (typeof path !== 'string') return false;
  const m = String(method || 'GET').toUpperCase();
  if (READONLY_ALLOW.has(path)) {
    const methods = READONLY_ALLOW.get(path);
    return methods === null || methods.includes(m);
  }
  if (READONLY_PREFIXES.some((p) => path.startsWith(p))) return GET.includes(m);
  return false;
}

export function readOnlyAllowRoutes() { return [...READONLY_ALLOW].map(([p, m]) => [p, m ? [...m] : null]); }

export function postOnlyRoutes() { return [...POST_ONLY]; }

export function knownRoutes() { return [...EXACT.keys()]; }

export function knownPrefixes() { return PREFIXES.map(([p, v]) => [p, v]); }
