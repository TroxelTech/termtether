import { Worker } from 'node:worker_threads';
import { json } from './http-util.mjs';
import { HOME, CONFIG_DIR } from './config.mjs';
import { tmuxOut } from './tmux.mjs';
import { AGENT_FIELDS_FMT, AGENT_FIELDS_N, parseAgentFields } from './agent-state.mjs';
import { SCOPE_PRODUCT, settingsFile, readStore, effectiveSettings } from './settings.mjs';
import { registerRoutes } from './route-registry.mjs';
import { ROLE_OWNER } from './share-role-gate.mjs';

export const AGENT_COST_KEY = 'agents.costView';
const TTL_MS = 30000;
const WORKER = new URL('./agent-cost-worker.mjs', import.meta.url);
const UUID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

export function costViewOn({ configDir = CONFIG_DIR, env = process.env } = {}) {
  try {
    const row = effectiveSettings({ stores: { [SCOPE_PRODUCT]: readStore(settingsFile(SCOPE_PRODUCT, { configDir })) }, env })
      .find((r) => r.key === AGENT_COST_KEY);
    return !!row && row.value === true;
  } catch { return false; }
}

export function agentCostFor(req, on = costViewOn) {
  return !!req && req._ttRole === ROLE_OWNER && on();
}

const PANE_FMT = '#{session_name}\t#{window_index}\t#{pane_id}\t' + AGENT_FIELDS_FMT;
export function agentPanes(out) {
  const rows = [];
  for (const l of String(out || '').split('\n')) {
    if (!l) continue;
    const f = l.split('\t');
    const s = parseAgentFields(f.slice(3, 3 + AGENT_FIELDS_N));
    if (!s || s.state === 'ended' || !s.harness || !UUID_RE.test(s.session || '')) continue;
    rows.push({ win: f[0] + ':' + f[1], pane: f[2], harness: s.harness, session: s.session });
  }
  return rows;
}

let fileState = {};
function runWorker(sessions) {
  return new Promise((resolve) => {
    let w;
    const done = (data) => { try { if (w) w.terminate(); } catch (e) {} resolve(data); };
    try {
      w = new Worker(WORKER, { workerData: { HOME, CODEX_HOME: process.env.CODEX_HOME || '', GROK_HOME: process.env.GROK_HOME || '', sessions, state: fileState } });
    } catch (e) { return done(null); }
    const t = setTimeout(() => done(null), 30000);
    w.once('message', (m) => {
      clearTimeout(t);
      if (m && m.ok && m.state && typeof m.state === 'object') fileState = m.state;
      done(m && m.ok ? m.data : null);
    });
    w.once('error', () => { clearTimeout(t); done(null); });
  });
}

let cache = { ts: 0, body: null };
let running = null;
async function refresh() {
  let listed;
  try { listed = await tmuxOut(['list-panes', '-a', '-F', PANE_FMT]); } catch (e) {
    if (e && e.code === 'no-server') listed = '';
    else { console.warn('[termtether/agent-cost] list-panes failed: ' + (e && e.message)); return null; }
  }
  const panes = agentPanes(listed);
  if (!panes.length) fileState = {};
  const usage = panes.length ? await runWorker(panes.map(({ harness, session }) => ({ harness, session }))) : {};
  if (!usage) return null;
  const out = [];
  for (const p of panes) {
    const u = usage[p.harness + ':' + p.session];
    if (u) out.push({ win: p.win, pane: p.pane, harness: p.harness, tokens: u.tokens, output: u.output, cacheRead: u.cacheRead || 0, usd: u.usd });
  }
  return { enabled: true, panes: out };
}

export async function serveAgentCost(req, res, { on = costViewOn } = {}) {
  if (!on()) { cache = { ts: 0, body: null }; fileState = {}; return json(res, { enabled: false, panes: [] }); }
  if (cache.body && Date.now() - cache.ts < TTL_MS) return json(res, cache.body);
  if (!running) running = refresh().finally(() => { running = null; });
  const body = await running;
  if (body) cache = { ts: Date.now(), body };
  return json(res, body || cache.body || { enabled: true, panes: [] });
}

registerRoutes('agent-cost.mjs', [
  { path: '/__termtether/agent-cost', handler: serveAgentCost, async: true },
]);
