import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

export const SESSION_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const FILE_MAX = 256 * 1024 * 1024;
export const CHUNK = 8 * 1024 * 1024;
export const RUN_MAX = 256 * 1024 * 1024;
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

function readCapped(p) {
  try { const st = statSync(p); if (!st.isFile() || st.size > FILE_MAX) return null; return readFileSync(p, 'utf8'); } catch { return null; }
}
function dirs(p) { try { return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } }
function isFile(p) { try { return statSync(p).isFile(); } catch { return false; } }
export const newBudget = (n = RUN_MAX) => ({ left: n });

export function scanAppended(p, s, fresh, onLine, budget = newBudget(), chunk = CHUNK) {
  let fd;
  try {
    const st = statSync(p);
    if (!st.isFile()) return null;
    if (!s || s.path !== p || s.ino !== st.ino || st.size < s.off) s = { path: p, ino: st.ino, off: 0, skip: false, ...fresh() };
    if (s.off >= st.size) return s;
    fd = openSync(p, 'r');
    const buf = Buffer.allocUnsafe(Math.min(chunk, st.size - s.off));
    while (s.off < st.size && budget.left > 0) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - s.off, budget.left), s.off);
      if (n <= 0) break;
      budget.left -= n;
      let from = 0;
      if (s.skip) {
        const e = buf.indexOf(10);
        if (e < 0 || e >= n) { s.off += n; continue; }
        from = e + 1; s.skip = false;
      }
      const nl = buf.lastIndexOf(10, n - 1);
      if (nl < from) {
        if (from === 0 && n >= chunk) { s.off += n; s.skip = true; continue; }
        s.off += from;
        break;
      }
      const text = buf.toString('utf8', from, nl);
      for (const line of text.split('\n')) if (line) onLine(s, line);
      const end = s.off + n;
      s.off += nl + 1;
      if (end >= st.size) break;
    }
    return s;
  } catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* empty */ } }
}

function claudeLine(s, line) {
  if (line.indexOf('"usage"') < 0 || line.indexOf('assistant') < 0) return;
  let o; try { o = JSON.parse(line); } catch { return; }
  const m = o && o.type === 'assistant' && o.message;
  const u = m && m.usage; if (!u) return;
  if (m.id) { if (s.ids.has(m.id)) return; s.ids.add(m.id); }
  s.tokens += num(u.input_tokens) + num(u.output_tokens) + num(u.cache_creation_input_tokens);
  s.cacheRead += num(u.cache_read_input_tokens);
  s.output += num(u.output_tokens);
}
const claudeFresh = () => ({ tokens: 0, output: 0, cacheRead: 0, ids: new Set() });

export function claudeScan(home, session, prev, budget) {
  const base = join(home, '.claude', 'projects');
  let p = prev && prev.path && isFile(prev.path) ? prev.path : null;
  if (!p) for (const proj of dirs(base)) { const q = join(base, proj, session + '.jsonl'); if (isFile(q)) { p = q; break; } }
  const s = p ? scanAppended(p, prev, claudeFresh, claudeLine, budget) : null;
  if (!s) return { usage: null, state: null };
  return { usage: { tokens: s.tokens, output: s.output, cacheRead: s.cacheRead, usd: null }, state: s };
}
export function claudeUsage(home, session) { return claudeScan(home, session, null, newBudget()).usage; }

function codexLine(s, line) {
  if (line.indexOf('"token_count"') < 0) return;
  try {
    const t = JSON.parse(line).payload.info.total_token_usage;
    if (t) { s.tokens = num(t.total_tokens); s.output = num(t.output_tokens); }
  } catch { /* empty */ }
}
const codexFresh = () => ({ tokens: 0, output: 0 });

export function codexScan(codexHome, session, prev, budget) {
  const base = join(codexHome, 'sessions');
  let p = prev && prev.path && isFile(prev.path) ? prev.path : null;
  if (!p) {
    let rel = null;
    try { rel = readdirSync(base, { recursive: true }).map(String).find((f) => f.endsWith('-' + session + '.jsonl') && /(^|\/)rollout-[^/]*$/.test(f)); } catch { rel = null; }
    if (rel) p = join(base, rel);
  }
  const s = p ? scanAppended(p, prev, codexFresh, codexLine, budget) : null;
  if (!s) return { usage: null, state: null };
  return { usage: { tokens: s.tokens, output: s.output, cacheRead: 0, usd: null }, state: s };
}
export function codexUsage(codexHome, session) { return codexScan(codexHome, session, null, newBudget()).usage; }

export function grokUsage(grokHome, session) {
  const base = join(grokHome, 'sessions');
  for (const cwd of dirs(base)) {
    const data = readCapped(join(base, cwd, session, 'usage.json'));
    if (data == null) continue;
    let s; try { s = JSON.parse(data).session; } catch { return null; }
    if (!s || typeof s !== 'object') return null;
    const ticks = Number(s.costUsdTicks);
    return { tokens: num(s.totalTokens), output: num(s.outputTokens), cacheRead: 0, usd: Number.isFinite(ticks) && ticks >= 0 ? ticks / 1e10 : null };
  }
  return null;
}

export function computeAgentCostState({ HOME, CODEX_HOME, GROK_HOME, sessions, state }, budget = newBudget()) {
  const out = {}, next = {}, prev = state && typeof state === 'object' ? state : {};
  for (const { harness, session } of sessions || []) {
    if (!SESSION_RE.test(String(session || ''))) continue;
    const key = harness + ':' + session;
    if (key in out) continue;
    let r = null;
    if (harness === 'claude') r = claudeScan(HOME, session, prev[key] || null, budget);
    else if (harness === 'codex') r = codexScan(CODEX_HOME || join(HOME, '.codex'), session, prev[key] || null, budget);
    else if (harness === 'grok') r = { usage: grokUsage(GROK_HOME || join(HOME, '.grok'), session), state: null };
    if (r && r.usage) out[key] = r.usage;
    if (r && r.state) next[key] = r.state;
  }
  return { data: out, state: next };
}
export function computeAgentCost(input) { return computeAgentCostState(input).data; }

if (parentPort && workerData && workerData.sessions) {
  try { const r = computeAgentCostState(workerData); parentPort.postMessage({ ok: true, data: r.data, state: r.state }); }
  catch (e) { parentPort.postMessage({ ok: false, error: String((e && e.message) || e) }); }
}
