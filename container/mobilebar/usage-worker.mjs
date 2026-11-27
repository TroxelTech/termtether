import { readdirSync, readFileSync, statSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

const HOME = workerData.HOME;
const PROJECTS_DIR = `${HOME}/.claude/projects/`;

const DAY_MS = 86400000;
function spanStats(iv) {
  let ai = 0; for (const [s, e] of iv) ai += Math.max(0, e - s);
  const sorted = iv.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  let wall = 0, cs = 0, ce = 0, have = false;
  for (const [s, e] of sorted) {
    if (!have) { cs = s; ce = e; have = true; }
    else if (s <= ce) { if (e > ce) ce = e; }
    else { wall += ce - cs; cs = s; ce = e; }
  }
  if (have) wall += ce - cs;
  return { wall, ai };
}
function claudeWindow(monthStart) {
  const events = [], intervals = []; let files = [];
  try { files = readdirSync(PROJECTS_DIR, { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl')); } catch (e) {}
  for (const rel of files) {
    const p = PROJECTS_DIR + rel; let st; try { st = statSync(p); } catch (e) { continue; }
    if (st.mtimeMs < monthStart) continue;
    let data; try { data = readFileSync(p, 'utf8'); } catch (e) { continue; }
    let lo = Infinity, hi = 0;
    for (const line of data.split('\n')) {
      if (!line || line.indexOf('"usage"') < 0 || line.indexOf('assistant') < 0) continue;
      let o; try { o = JSON.parse(line); } catch (e) { continue; }
      if (o.type !== 'assistant' || !o.timestamp) continue;
      const ts = Date.parse(o.timestamp); if (!(ts >= monthStart)) continue;
      const u = o.message && o.message.usage; if (!u) continue;
      const total = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      events.push({ ts, total, output: u.output_tokens || 0 });
      if (ts < lo) lo = ts; if (ts > hi) hi = ts;
    }
    if (hi > 0) intervals.push([lo, hi]);
  }
  return { events, intervals };
}
function codexWindow(monthStart, now) {
  const events = [], intervals = [];
  const base = `${HOME}/.codex/sessions`;
  for (let t = monthStart; t <= now + DAY_MS; t += DAY_MS) {
    const dd = new Date(t);
    const dir = `${base}/${dd.getFullYear()}/${String(dd.getMonth() + 1).padStart(2, '0')}/${String(dd.getDate()).padStart(2, '0')}`;
    let files = []; try { files = readdirSync(dir).filter((f) => f.startsWith('rollout-') && f.endsWith('.jsonl')); } catch (e) { continue; }
    for (const f of files) {
      let data; try { data = readFileSync(`${dir}/${f}`, 'utf8'); } catch (e) { continue; }
      const lines = data.split('\n');
      let total = 0, output = 0;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].indexOf('"token_count"') < 0) continue;
        try { const info = JSON.parse(lines[i]).payload.info.total_token_usage; if (info) { total = info.total_tokens || 0; output = info.output_tokens || 0; break; } } catch (e) {}
      }
      let lo = Infinity, hi = 0; const m = data.match(/"20\d\d-\d\d-\d\dT[0-9:.+Z-]+"/g) || [];
      for (const s of m) { const ts = Date.parse(s.slice(1, -1)); if (Number.isFinite(ts)) { if (ts < lo) lo = ts; if (ts > hi) hi = ts; } }
      if (total > 0) events.push({ ts: hi > 0 ? hi : t, total, output });
      if (hi > lo) intervals.push([lo, hi]);
    }
  }
  return { events, intervals };
}

export function computeUsage(now) {
  const d = new Date(now);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const weekStart = dayStart - ((d.getDay() + 6) % 7) * DAY_MS;
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const cl = claudeWindow(monthStart), cx = codexWindow(monthStart, now);
  const period = (start) => {
    const sum = (evs) => evs.reduce((a, e) => (e.ts >= start ? { total: a.total + e.total, output: a.output + e.output } : a), { total: 0, output: 0 });
    const clip = (iv) => iv.map(([s, e]) => [Math.max(s, start), e]).filter(([s, e]) => e > s);
    const c = sum(cl.events), x = sum(cx.events);
    const ci = clip(cl.intervals), xi = clip(cx.intervals);
    const span = spanStats([...ci, ...xi]);
    return {
      tools: [{ name: 'Claude', total: c.total, output: c.output }, { name: 'Codex', total: x.total, output: x.output }],
      sessions: ci.length + xi.length,
      wallMin: Math.round(span.wall / 60000), aiMin: Math.round(span.ai / 60000),
      leverage: span.wall > 0 ? +(span.ai / span.wall).toFixed(1) : null,
    };
  };
  return {
    day: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    periods: { today: period(dayStart), week: period(weekStart), month: period(monthStart) },
  };
}

if (parentPort) {
  try { parentPort.postMessage({ ok: true, data: computeUsage(workerData.now || Date.now()) }); }
  catch (e) { parentPort.postMessage({ ok: false, error: String((e && e.message) || e) }); }
}
