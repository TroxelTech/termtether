import { PANE_ID_OK } from './pane-target.mjs';

export const IDLE_SINK = 'tt_voice_idle';

export function paneNum(paneId) {
  const s = String(paneId || '');
  return PANE_ID_OK.test(s) ? s.slice(1) : '';
}

export function deviceNames(paneId) {
  const n = paneNum(paneId);
  if (!n) return null;
  return { feed: `tt_voice_feed_${n}`, mic: `tt_voice_mic_${n}`, spk: `tt_voice_spk_${n}` };
}

export function loadPlan(names, paneId) {
  if (!names) return [];
  const d = (s) => `device.description=${s.replace(/[^A-Za-z0-9_-]/g, '_')}`;
  const pane = String(paneId || '').replace('%', 'pane');
  return [
    ['load-module', 'module-null-sink', `sink_name=${names.feed}`, `sink_properties=${d(`termtether-voice-feed-${pane}`)}`, 'rate=48000', 'channels=1'],
    ['load-module', 'module-remap-source', `master=${names.feed}.monitor`, `source_name=${names.mic}`, `source_properties=${d(`termtether-voice-mic-${pane}`)}`],
    ['load-module', 'module-null-sink', `sink_name=${names.spk}`, `sink_properties=${d(`termtether-voice-speaker-${pane}`)}`, 'rate=48000', 'channels=1'],
  ];
}
export function idlePlan() {
  return [['load-module', 'module-null-sink', `sink_name=${IDLE_SINK}`, 'sink_properties=device.description=termtether-voice-idle', 'rate=48000', 'channels=1']];
}

export const SUSPEND_MODULE = 'module-suspend-on-idle';
export const KEEP_AWAKE_RATE = 8000;
export const KEEP_AWAKE_MS = 100;
export const CODEX_WATCH_MS = 1000;
export const CODEX_RESTART_MS = 8000;
export const CODEX_DEVICE_HINT = "Codex's voice device closed. Reconnecting.";
export const CODEX_DEVICE_AGAIN = "Codex's voice device closed. Talk again to reconnect.";

export function suspendModuleIndexes(mods) {
  return (mods || []).filter((m) => m && m.name === SUSPEND_MODULE).map((m) => m.index);
}
export function suspendStillArms(mods) {
  return (mods || []).some((m) => m && m.name === SUSPEND_MODULE);
}

const keepPlay = (dev, stream) => ['pacat', '--playback', '-d', dev, '--raw', '--format=s16le', `--rate=${KEEP_AWAKE_RATE}`, '--channels=1', '--latency-msec=200', '--client-name=termtether-voice-keep', `--stream-name=${stream}`];
export function keepAwakePlan(names, { idle = false } = {}) {
  if (!names) return [];
  const out = [
    { sink: names.feed, args: keepPlay(names.feed, 'keep-feed') },
    { sink: names.spk, args: keepPlay(names.spk, 'keep-spk') },
  ];
  if (idle) out.push({ sink: IDLE_SINK, args: keepPlay(IDLE_SINK, 'keep-idle') });
  return out;
}
export function keepAwakeChunk(ms = KEEP_AWAKE_MS) {
  const n = Math.max(1, Math.round(KEEP_AWAKE_RATE * (Number(ms) / 1000)));
  return Buffer.alloc(n * 2);
}
export function unsuspendPlan(names, { idle = false } = {}) {
  if (!names) return [];
  const out = [
    ['suspend-sink', names.feed, '0'],
    ['suspend-sink', names.spk, '0'],
    ['suspend-source', names.mic, '0'],
  ];
  if (idle) out.push(['suspend-sink', IDLE_SINK, '0'], ['suspend-source', `${IDLE_SINK}.monitor`, '0']);
  return out;
}

export function parseShortModules(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const f = line.split('\t');
    if (f.length < 2 || !/^\d+$/.test(f[0])) continue;
    out.push({ index: Number(f[0]), name: f[1], args: f[2] || '' });
  }
  return out;
}
const argHas = (args, k, v) => new RegExp(`(?:^|\\s)${k}=${v.replace(/[.]/g, '\\.')}(?:\\s|$)`).test(args);
export function paneModules(mods, names) {
  if (!names) return [];
  const mine = (m) => argHas(m.args, 'sink_name', names.feed) || argHas(m.args, 'sink_name', names.spk) || argHas(m.args, 'source_name', names.mic);
  return mods.filter(mine).sort((a, b) => (a.name === 'module-remap-source' ? -1 : 0) - (b.name === 'module-remap-source' ? -1 : 0)).map((m) => m.index);
}
export function hasDevices(mods, names) {
  if (!names) return false;
  return mods.some((m) => argHas(m.args, 'sink_name', names.feed))
    && mods.some((m) => argHas(m.args, 'source_name', names.mic))
    && mods.some((m) => argHas(m.args, 'sink_name', names.spk));
}
export const hasIdle = (mods) => mods.some((m) => argHas(m.args, 'sink_name', IDLE_SINK));
export const idleModules = (mods) => mods.filter((m) => argHas(m.args, 'sink_name', IDLE_SINK)).map((m) => m.index);

const VIRTUAL_DEV = /^(?:auto_null|tt_voice_[A-Za-z0-9_]+)(?:\.monitor)?$|\.monitor$/;
export function realDevices(sources, sinks) {
  return [...sources.values(), ...sinks.values()].filter((n) => !VIRTUAL_DEV.test(String(n)));
}
export const boxOwnedServer = (sources, sinks) => realDevices(sources, sinks).length === 0;
export function idleInUse(streams, sources, sinks, self = 0) {
  return streams.some((s) => (!s.pid || s.pid !== self) && (
    (s.kind === 'source-output' && sources.get(s.device) === `${IDLE_SINK}.monitor`)
    || (s.kind === 'sink-input' && sinks.get(s.device) === IDLE_SINK)));
}

export function parseStat(text) {
  const s = String(text || '');
  const r = s.lastIndexOf(')');
  if (r < 0) return null;
  const f = s.slice(r + 2).split(' ');
  const ppid = Number(f[1]);
  return Number.isInteger(ppid) ? { ppid, comm: s.slice(s.indexOf('(') + 1, r) } : null;
}

const base = (p) => String(p || '').split('/').pop();
export function agentOfArgv(argv) {
  const a = (argv || []).map(String);
  if (!a.length) return null;
  const b0 = base(a[0]);
  if (b0 === 'claude') return 'claude';
  if (b0 === 'codex') return 'codex';
  if (/^node(js)?$|^bun$/.test(b0)) {
    const script = a.slice(1).find((x) => !x.startsWith('-')) || '';
    if (/@anthropic-ai\/claude-code\//.test(script) || base(script) === 'claude') return 'claude';
    if (/@openai\/codex\//.test(script) || base(script) === 'codex') return 'codex';
  }
  return null;
}

export function findAgent(rootPid, procs, { max = 4096 } = {}) {
  const kids = new Map();
  for (const [pid, p] of procs) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(pid); }
  const q = [Number(rootPid)];
  let seen = 0;
  while (q.length && seen++ < max) {
    const pid = q.shift();
    const p = procs.get(pid);
    const a = p ? agentOfArgv(p.argv) : null;
    if (a) return { agent: a, pid };
    for (const k of (kids.get(pid) || []).sort((x, y) => x - y)) q.push(k);
  }
  return null;
}

export function isDescendant(pid, ancestor, ppidOf, max = 64) {
  let p = Number(pid);
  const a = Number(ancestor);
  if (!Number.isInteger(p) || !Number.isInteger(a) || a <= 1) return false;
  for (let i = 0; i < max && p > 1; i++) {
    if (p === a) return true;
    const pp = ppidOf(p);
    if (!Number.isInteger(pp) || pp === p) return false;
    p = pp;
  }
  return false;
}

export function parseStreams(text) {
  const out = [];
  let cur = null;
  for (const line of String(text || '').split('\n')) {
    const h = /^(Source Output|Sink Input) #(\d+)/.exec(line);
    if (h) { cur = { kind: h[1] === 'Source Output' ? 'source-output' : 'sink-input', index: Number(h[2]), pid: 0, device: -1 }; out.push(cur); continue; }
    const p = cur && /^\s+application\.process\.id = "(\d+)"/.exec(line);
    if (p) cur.pid = Number(p[1]);
    const d = cur && /^\t(?:Source|Sink): (\d+)\s*$/.exec(line);
    if (d) cur.device = Number(d[1]);
  }
  return out;
}

export function routeMoves(streams, live, ppidOf, moved = new Set(), self = 0) {
  const out = [];
  for (const s of streams) {
    if (!s.pid || s.pid === self) continue;
    const key = `${s.kind}#${s.index}`;
    if (moved.has(key)) continue;
    const hit = live.find((l) => isDescendant(s.pid, l.panePid, ppidOf));
    if (!hit) continue;
    out.push({ key, argv: s.kind === 'source-output' ? ['move-source-output', String(s.index), hit.names.mic] : ['move-sink-input', String(s.index), hit.names.spk] });
  }
  return out;
}

export function parseShortDevices(text) {
  const m = new Map();
  for (const line of String(text || '').split('\n')) {
    const f = line.split('\t');
    if (f.length >= 2 && /^\d+$/.test(f[0])) m.set(Number(f[0]), f[1]);
  }
  return m;
}

export function parkMoves(streams, names, sources, sinks, self = 0) {
  if (!names) return [];
  const out = [];
  for (const s of streams) {
    if (s.pid && s.pid === self) continue;
    if (s.kind === 'source-output' && sources.get(s.device) === names.mic) out.push(['move-source-output', String(s.index), `${IDLE_SINK}.monitor`]);
    if (s.kind === 'sink-input' && sinks.get(s.device) === names.spk) out.push(['move-sink-input', String(s.index), IDLE_SINK]);
  }
  return out;
}

export const streamEvent = (line) => /Event 'new' on (?:source-output|sink-input) #\d+/.test(String(line || ''));

export function triggerPlan(agent) {
  if (agent === 'claude') return [{ keys: ['Space'], waitMs: 0 }];
  if (agent === 'codex') return [{ keys: ['-l', '/voice'], waitMs: 0 }, { keys: ['Enter'], waitMs: CODEX_ENTER_GAP_MS }];
  return [];
}

export const CODEX_ENTER_GAP_MS = 300;
export const CODEX_PROMPT_LINES = 20;
export function codexPrompt(screen) {
  const rows = screenTail(screen, CODEX_PROMPT_LINES).split('\n');
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = /^\s*›(.*)$/.exec(rows[i]);
    if (m) return m[1].trim();
  }
  return null;
}
export const codexVoiceTyped = (screen) => codexPrompt(screen) === '/voice';

export const VOICE_UI_LINES = Object.freeze({ claude: 5, codex: 8 });
export function screenTail(screen, n) {
  const rows = String(screen || '').replace(/\r/g, '').split('\n');
  while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
  return rows.slice(-n).join('\n');
}
export function voiceShowing(agent, screen) {
  if (!Object.hasOwn(VOICE_UI_LINES, agent)) return false;
  const t = screenTail(screen, VOICE_UI_LINES[agent]);
  if (agent === 'claude') return /● REC\b/.test(t);
  return /^\s*voice ●/m.test(t) || /\/voice stop/.test(t);
}
export function codexVoiceFailed(screen) {
  const t = screenTail(screen, VOICE_UI_LINES.codex);
  if (/voice conversation ended/i.test(t)) return false;
  return /voice conversation failed/i.test(t) || /stopped unexpectedly/i.test(t);
}

export function endPlan(agent, mode) {
  if (agent === 'claude' && mode === 'cancel') return [{ keys: ['Escape'], waitMs: 0 }];
  return triggerPlan(agent);
}

export function claudeVoiceHint(settingsText) {
  let s = null;
  try { s = JSON.parse(String(settingsText || '')); } catch { s = null; }
  const v = s && typeof s === 'object' ? s.voice : null;
  if (v && v.enabled === true && v.mode === 'tap') return '';
  return 'Claude voice must be on in tap mode: run /voice in Claude, and set "voice": {"enabled": true, "mode": "tap"} in ~/.claude/settings.json';
}

export function pulseEnv(env = {}, uid = null) {
  const out = { ...env, LANG: 'C', LC_ALL: 'C' };
  if (!out.XDG_RUNTIME_DIR && uid != null) out.XDG_RUNTIME_DIR = `/run/user/${uid}`;
  return out;
}
