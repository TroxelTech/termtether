import * as nodeFs from 'node:fs';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { HOME } from './config.mjs';
import { tmuxOut } from './tmux.mjs';
import { tmuxEnv } from './tmux-env.mjs';
import { AGENT_FIELDS_FMT, AGENT_FIELDS_N, parseAgentFields } from './agent-state.mjs';
import { paneIdOk } from './pane-target.mjs';
import { HOOK_DIR_REL } from './hook-last-message.mjs';

export const TICK_MS = 20_000;
const TAIL_MAX = 256 * 1024;
const LATE_MAX_S = 12 * 3600;
const TS_SLACK_MS = 2000;
const UUID_RE = /^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/;
const FILE_RE = /^(claude|codex)-(\d{1,10})$/;
const WIN_RE = /^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/;
const TURN_END = new Set(['task_complete', 'turn_complete', 'turn_aborted']);
const TURN_START = new Set(['task_started', 'turn_started']);

export function codexLimit(text, { since = 0, now = Date.now() } = {}) {
  const lines = String(text || '').split('\n');
  let ended = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    let o;
    try { o = JSON.parse(lines[i]); } catch { continue; }
    const p = o && o.type === 'event_msg' && o.payload;
    if (!p || typeof p !== 'object') continue;
    if (!ended) {
      if (TURN_START.has(p.type)) return 0;
      if (!TURN_END.has(p.type)) continue;
      if (!p.error || p.error.codex_error_info !== 'usage_limit_exceeded') return 0;
      if (!(Date.parse(o.timestamp) >= since - TS_SLACK_MS)) return 0;
      ended = true;
    } else if (TURN_START.has(p.type)) return 0;
    else if (p.type === 'token_count' && p.rate_limits) {
      const at = [p.rate_limits.primary, p.rate_limits.secondary]
        .filter((w) => w && w.used_percent >= 100 && Number.isSafeInteger(w.resets_at) && w.resets_at * 1000 > now)
        .map((w) => w.resets_at);
      return at.length ? Math.max(...at) : 0;
    }
  }
  return 0;
}

async function readTail(file, fs) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const len = Math.min(size, TAIL_MAX);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, size - len);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally { await fh.close(); }
}

const PANE_FMT = '#{pane_id}\t#{socket_path}\t#{pid}\t' + AGENT_FIELDS_FMT;
export function codexWorking(out) {
  const rows = [];
  for (const l of String(out || '').split('\n')) {
    const f = l.split('\t');
    const s = parseAgentFields(f.slice(3, 3 + AGENT_FIELDS_N));
    if (!s || s.harness !== 'codex' || s.state !== 'working' || !UUID_RE.test(s.session || '')) continue;
    if (!paneIdOk(f[0]) || !f[1].startsWith('/')) continue;
    rows.push({ pane: f[0], tmux: `${f[1]},${f[2]},0`, session: s.session, ts: s.ts });
  }
  return rows;
}

export const scriptEnv = (env, extra = {}) => ({ ...tmuxEnv(env), ...extra });

function runScript(name, args, { env = {}, input = '' } = {}) {
  return new Promise((resolve) => {
    const child = execFile(join(HOME, '.local', 'bin', name), args, { env: scriptEnv(process.env, env), timeout: 30_000 }, (e) => {
      if (e) console.error(`[termtether/agent-limit] ${name} failed: ${e.code || e.signal || 'error'}`);
      resolve(!e);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export function makeAgentLimits({
  home = HOME, codexHome = process.env.CODEX_HOME || join(home, '.codex'), fs = nodeFs, panes = () => tmuxOut(['list-panes', '-a', '-F', PANE_FMT]),
  run = runScript, now = Date.now,
} = {}) {
  const dir = join(home, HOOK_DIR_REL, 'limits');
  let files = new Map();

  async function sessionFile(session) {
    if (files.has(session)) return files.get(session);
    const base = join(codexHome, 'sessions');
    const all = await fs.promises.readdir(base, { recursive: true }).catch(() => []);
    const rel = all.map(String).find((f) => f.endsWith(`-${session}.jsonl`) && /(^|\/)rollout-[^/]*$/.test(f));
    if (rel) files.set(session, join(base, rel));
    return rel ? join(base, rel) : null;
  }

  async function codex() {
    let out;
    try { out = await panes(); } catch { return; }
    const rows = codexWorking(out);
    files = new Map([...files].filter(([s]) => rows.some((r) => r.session === s)));
    for (const r of rows) {
      const file = await sessionFile(r.session);
      const text = file ? await readTail(file, fs).catch(() => '') : '';
      const at = codexLimit(text, { since: r.ts, now: now() });
      if (!at) continue;
      await run('termtether-agent-hook', ['codex'], {
        env: { TMUX: r.tmux, TMUX_PANE: r.pane },
        input: JSON.stringify({ hook_event_name: 'StopFailure', session_id: r.session, error: 'usage_limit_exceeded', tt_resets_at: at, tt_seen_ts: r.ts }),
      });
    }
  }

  async function resets() {
    const names = await fs.promises.readdir(dir).catch(() => []);
    for (const name of names) {
      const m = FILE_RE.exec(name);
      const late = m ? Math.floor(now() / 1000) - Number(m[2]) : -1;
      if (late < 0) continue;
      const file = join(dir, name);
      const win = (await fs.promises.readFile(file, 'utf8').catch(() => '')).trim();
      try { await fs.promises.unlink(file); } catch { continue; }
      if (late > LATE_MAX_S) continue;
      const who = m[1] === 'claude' ? 'Claude' : 'Codex';
      const body = `${who} can be used again.`;
      await run('termtether-notify', [`${who} usage limit has reset`, body, 'default', 'hourglass', WIN_RE.test(win) ? win : ''], { env: { TT_PUSH_BODY: body } });
    }
  }

  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try { await codex(); await resets(); } catch (e) { console.error(`[termtether/agent-limit] ${e && e.message}`); } finally { busy = false; }
  }
  return { tick, start: () => setInterval(tick, TICK_MS).unref() };
}
