import * as nodeFs from 'node:fs';
import { join, dirname, basename, delimiter } from 'node:path';
import { defaultRun } from './box-mcp-install.mjs';

export const AGENT_CLIS = Object.freeze(['claude', 'codex', 'grok', 'gemini']);
const CODEX_ENV_VARS = Object.freeze(['TMUX_PANE', 'XDG_RUNTIME_DIR']);
const CODEX_TIMEOUT_SEC = 180;

export function serverSpec({ home, product }) {
  return { name: product, command: join(home, '.local', 'bin', product), args: ['box-mcp'] };
}

export function sameServer(entry, spec) {
  if (!entry || typeof entry.command !== 'string' || !Array.isArray(entry.args)) return false;
  const cmdOk = entry.command === spec.command || entry.command === spec.name;
  return cmdOk && entry.args.length === 1 && entry.args[0] === 'box-mcp';
}

export function configFile(cli, { home, env = {} }) {
  if (cli === 'claude') return join(env.CLAUDE_CONFIG_DIR || home, '.claude.json');
  if (cli === 'codex') return join(env.CODEX_HOME || join(home, '.codex'), 'config.toml');
  if (cli === 'grok') return join(home, '.grok', 'config.toml');
  if (cli === 'gemini') return join(home, '.gemini', 'settings.json');
  throw new Error(`unknown agent CLI ${cli}`);
}

export function findCli(cli, { home, env = {}, fs = nodeFs }) {
  const dirs = [...String(env.PATH || '').split(delimiter).filter(Boolean), join(home, '.local', 'bin')];
  for (const d of dirs) {
    const p = join(d, cli);
    try { fs.accessSync(p, nodeFs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* empty */ }
  }
  return '';
}


const MARK_START = (name) => `# >>> ${name} box MCP (added by \`${name} box-mcp register\`; \`${name} box-mcp unregister\` removes it)`;
const MARK_END = (name) => `# <<< ${name} box MCP`;

function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function tomlString(raw) {
  const t = raw.trim();
  if (t.startsWith('"')) { try { return JSON.parse(t); } catch { return null; } }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1);
  return null;
}

function tomlStringArray(raw) {
  const t = raw.trim();
  if (!t.startsWith('[') || !t.endsWith(']')) return null;
  try {
    const v = JSON.parse(t.replace(/'([^'\\]*)'/g, '"$1"'));
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null;
  } catch { return null; }
}

export function tomlEntry(text, name) {
  const lines = String(text || '').split('\n');
  const n = esc(name);
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${n}|"${n}"|'${n}')\\s*\\]\\s*(?:#.*)?$`);
  const sub = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${n}|"${n}"|'${n}')\\s*\\.`);
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*mcp_servers\s*[.=]/.test(l) || /^\s*\[\s*mcp_servers\s*\]/.test(l)) return { state: 'opaque' };
    if (header.test(l)) { if (at !== -1) return { state: 'opaque' }; at = i; }
    else if (sub.test(l) && at === -1) return { state: 'opaque' };
  }
  if (at === -1) return { state: 'absent' };
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i]) && !sub.test(lines[i])) { end = i; break; }
  }
  const entry = { command: null, args: null };
  for (let i = at + 1; i < end; i++) {
    const m = /^\s*(command|args)\s*=\s*(.*?)\s*(?:#[^"'\]]*)?$/.exec(lines[i]);
    if (!m) continue;
    if (m[1] === 'command') entry.command = tomlString(m[2]);
    else entry.args = tomlStringArray(m[2]);
  }
  const managed = at > 0 && lines[at - 1] === MARK_START(name);
  let mEnd = -1;
  if (managed) { for (let i = at; i < lines.length; i++) if (lines[i] === MARK_END(name)) { mEnd = i; break; } }
  return { state: 'present', entry, managed: managed && mEnd !== -1, start: managed ? at - 1 : at, end: managed && mEnd !== -1 ? mEnd + 1 : end };
}

export function codexBlock(spec) {
  return [
    MARK_START(spec.name),
    `[mcp_servers.${spec.name}]`,
    `command = ${JSON.stringify(spec.command)}`,
    `args = ${JSON.stringify(spec.args)}`,
    '# hints only (BOX-MCP.md, "Adding it to your agent CLIs"); the server works without them',
    `env_vars = ${JSON.stringify(CODEX_ENV_VARS)}`,
    '# Codex defaults to 60 s; an approval may wait two minutes (BOX-MCP.md, "Sending into another agent\'s pane")',
    `tool_timeout_sec = ${CODEX_TIMEOUT_SEC}`,
    MARK_END(spec.name),
  ].join('\n');
}


function jsonEntry(text, name) {
  let d;
  try { d = JSON.parse(text); } catch (e) { return { state: 'unreadable', why: 'not valid JSON' }; }
  const servers = d && typeof d === 'object' ? d.mcpServers : null;
  if (!servers || typeof servers !== 'object' || !Object.prototype.hasOwnProperty.call(servers, name)) return { state: 'absent' };
  const e = servers[name] || {};
  return { state: 'present', entry: { command: typeof e.command === 'string' ? e.command : null, args: Array.isArray(e.args) ? e.args : null } };
}

export function readEntry(cli, { home, env = {}, fs = nodeFs, product }) {
  const file = configFile(cli, { home, env });
  let text;
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() && cli === 'codex') return { file, state: 'unreadable', why: 'a symlink (not edited here)' };
    text = String(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e && e.code === 'ENOENT') return { file, state: 'absent', missing: true };
    return { file, state: 'unreadable', why: e && e.code ? e.code : 'unreadable' };
  }
  const r = cli === 'claude' || cli === 'gemini' ? jsonEntry(text, product) : tomlEntry(text, product);
  if (r.state === 'opaque') return { file, state: 'unreadable', why: 'mcp_servers is written in a form this does not edit', text };
  return { file, text, ...r };
}

function classify(read, spec) {
  if (read.state === 'present') return sameServer(read.entry, spec) ? 'registered' : 'different';
  return read.state;
}

export function registrationStatus({ home, product, env = {}, fs = nodeFs } = {}) {
  const spec = serverSpec({ home, product });
  return AGENT_CLIS.map((cli) => {
    const read = readEntry(cli, { home, env, fs, product });
    return { cli, name: product, installed: !!findCli(cli, { home, env, fs }), file: read.file, state: classify(read, spec), why: read.why || '' };
  });
}

export function backupFile(fs, file, now = new Date()) {
  try { fs.lstatSync(file); } catch { return ''; }
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  let dest = `${file}.termtether-bak-${stamp}`;
  for (let i = 1; (() => { try { fs.lstatSync(dest); return true; } catch { return false; } })(); i++) dest = `${file}.termtether-bak-${stamp}-${i}`;
  fs.copyFileSync(file, dest, nodeFs.constants.COPYFILE_EXCL);
  fs.chmodSync(dest, 0o600);
  return dest;
}

export function atomicWrite(fs, file, text) {
  let mode = 0o600;
  try { mode = fs.statSync(file).mode & 0o777; } catch { fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); }
  const tmp = join(dirname(file), `.${basename(file)}.tt-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, text, { mode, flag: 'wx' });
  try { fs.chmodSync(tmp, mode); fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* empty */ } throw e; }
}

function cliAddArgv(cli, spec) {
  if (cli === 'claude') return ['mcp', 'add', '--scope', 'user', spec.name, '--', spec.command, ...spec.args];
  if (cli === 'grok') return ['mcp', 'add', '--scope', 'user', spec.name, spec.command, '--', ...spec.args];
  if (cli === 'gemini') return ['mcp', 'add', '--scope', 'user', spec.name, spec.command, ...spec.args];
  return null;
}

function cliRemoveArgv(cli, spec) {
  if (cli === 'claude' || cli === 'grok' || cli === 'gemini') return ['mcp', 'remove', '--scope', 'user', spec.name];
  return null;
}

function pickClis(only) {
  const want = Array.isArray(only) && only.length ? only : AGENT_CLIS;
  for (const c of want) if (!AGENT_CLIS.includes(c)) throw new Error(`unknown agent CLI ${c} (one of ${AGENT_CLIS.join(', ')})`);
  return want;
}

export function registerAll({ home, product, env = {}, fs = nodeFs, run = defaultRun, only, now } = {}) {
  const spec = serverSpec({ home, product });
  const results = [];
  for (const cli of pickClis(only)) {
    const bin = findCli(cli, { home, env, fs });
    if (!bin) { results.push({ cli, outcome: 'skipped', detail: 'not installed' }); continue; }
    const read = readEntry(cli, { home, env, fs, product });
    const state = classify(read, spec);
    if (state === 'registered') { results.push({ cli, outcome: 'unchanged', detail: `already registered in ${read.file}` }); continue; }
    if (state === 'different') { results.push({ cli, outcome: 'skipped', detail: `${read.file} already has a "${spec.name}" server that runs something else; left alone` }); continue; }
    if (state === 'unreadable') { results.push({ cli, outcome: 'skipped', detail: `${read.file}: ${read.why}; add it by hand` }); continue; }
    let backup = '';
    try { backup = backupFile(fs, read.file, now); } catch (e) { results.push({ cli, outcome: 'failed', detail: `could not back up ${read.file} (${e.code || e.message}); nothing changed` }); continue; }
    if (cli === 'codex') {
      try {
        const text = read.text || '';
        const sep = text === '' ? '' : (text.endsWith('\n') ? '\n' : '\n\n');
        atomicWrite(fs, read.file, `${text}${sep}${codexBlock(spec)}\n`);
      } catch (e) { results.push({ cli, outcome: 'failed', detail: `could not write ${read.file}: ${e.code || e.message}`, backup }); continue; }
    } else {
      const r = run(bin, cliAddArgv(cli, spec), { env: { ...env, HOME: home } });
      if (r.status !== 0) { results.push({ cli, outcome: 'failed', detail: `${cli} mcp add exited ${r.status}: ${(r.stderr || r.error || '').trim().split('\n')[0]}`, backup }); continue; }
    }
    const after = classify(readEntry(cli, { home, env, fs, product }), spec);
    results.push(after === 'registered'
      ? { cli, outcome: 'registered', detail: read.file, backup }
      : { cli, outcome: 'failed', detail: `${read.file} does not show the entry after the change (${after})`, backup });
  }
  return { ok: results.every((r) => r.outcome !== 'failed'), results };
}

export function unregisterAll({ home, product, env = {}, fs = nodeFs, run = defaultRun, only, now } = {}) {
  const spec = serverSpec({ home, product });
  const results = [];
  for (const cli of pickClis(only)) {
    const read = readEntry(cli, { home, env, fs, product });
    const state = classify(read, spec);
    if (state === 'absent') { results.push({ cli, outcome: 'unchanged', detail: 'not registered' }); continue; }
    if (state !== 'registered') { results.push({ cli, outcome: 'skipped', detail: `${read.file}: ${state === 'different' ? `"${spec.name}" runs something else` : read.why}; left alone` }); continue; }
    let backup = '';
    try { backup = backupFile(fs, read.file, now); } catch (e) { results.push({ cli, outcome: 'failed', detail: `could not back up ${read.file} (${e.code || e.message}); nothing changed` }); continue; }
    if (cli === 'codex') {
      if (!read.managed) { results.push({ cli, outcome: 'skipped', detail: `${read.file}: the entry was not added by register; remove it by hand`, backup }); continue; }
      const lines = read.text.split('\n');
      let from = read.start;
      if (from > 0 && lines[from - 1] === '') from -= 1;
      try { atomicWrite(fs, read.file, [...lines.slice(0, from), ...lines.slice(read.end)].join('\n')); } catch (e) { results.push({ cli, outcome: 'failed', detail: `could not write ${read.file}: ${e.code || e.message}`, backup }); continue; }
    } else {
      const bin = findCli(cli, { home, env, fs });
      if (!bin) { results.push({ cli, outcome: 'skipped', detail: `${cli} is not installed; its entry in ${read.file} stays` }); continue; }
      const r = run(bin, cliRemoveArgv(cli, spec), { env: { ...env, HOME: home } });
      if (r.status !== 0) { results.push({ cli, outcome: 'failed', detail: `${cli} mcp remove exited ${r.status}: ${(r.stderr || r.error || '').trim().split('\n')[0]}`, backup }); continue; }
    }
    const after = classify(readEntry(cli, { home, env, fs, product }), spec);
    results.push(after === 'absent'
      ? { cli, outcome: 'removed', detail: read.file, backup }
      : { cli, outcome: 'failed', detail: `${read.file} still shows the entry (${after})`, backup });
  }
  return { ok: results.every((r) => r.outcome !== 'failed'), results };
}

export function resultLines(res) {
  return res.results.map((r) => `  ${r.cli}: ${r.outcome} — ${r.detail}${r.backup ? ` (backup: ${r.backup})` : ''}`);
}


export const HOOK_MARK = 'termtether-agent-hook';
export const HOOK_EVENTS = Object.freeze({
  claude: Object.freeze(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SessionEnd']),
  codex: Object.freeze(['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop', 'Interrupt', 'SessionEnd']),
  grok: Object.freeze(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'StopCancelled', 'SessionEnd']),
});
export const OPTIONAL_HOOK_EVENTS = Object.freeze({ claude: Object.freeze(['Interrupt']), codex: Object.freeze([]), grok: Object.freeze([]) });
export const HOOK_HARNESSES = Object.freeze(['claude', 'codex', 'grok']);
export const HOOK_NAMES = Object.freeze({ claude: 'Claude Code', codex: 'Codex', grok: 'Grok' });

export function hookFile(harness, home, env = {}) {
  if (harness === 'claude') return join(home, '.claude', 'settings.json');
  if (harness === 'codex') return join(env.CODEX_HOME || join(home, '.codex'), 'hooks.json');
  return join(home, '.grok', 'hooks', 'termtether-agent.json');
}

export function hookRoot(harness, home, env = {}) {
  if (harness === 'claude') return join(home, '.claude');
  if (harness === 'codex') return env.CODEX_HOME || join(home, '.codex');
  return join(home, '.grok');
}

export function hookRecordFile(harness, home, env = {}) {
  return join(env.TT_AGENT_HOOK_DIR || join(home, '.local', 'state', 'termtether-agent-hooks'), `${harness}-hooks-installed`);
}

export function hookCommands(home) {
  return [join(home, '.local', 'bin', HOOK_MARK), `/usr/local/bin/${HOOK_MARK}`];
}

const plainObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const SAFE_CMD = /^\/[A-Za-z0-9_./~+@-]+$/;

export function agentHooksCheck(harness, { home, env = {}, fs = nodeFs } = {}) {
  const file = hookFile(harness, home, env);
  let recorded = '';
  try {
    const t = String(fs.readFileSync(hookRecordFile(harness, home, env), 'utf8')).trim();
    if (SAFE_CMD.test(t)) recorded = t;
  } catch { /* empty */ }
  let text = null;
  try { text = String(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (!(e && e.code === 'ENOENT')) return { harness, file, state: 'unreadable', missing: [], found: '', want: '', changed: false };
  }
  if (text === null) {
    let root = false;
    try { fs.statSync(hookRoot(harness, home, env)); root = true; } catch { /* empty */ }
    if (!root || (!recorded && harness !== 'claude')) return { harness, file, state: 'absent', missing: [], found: '', want: '', changed: false };
  }
  let o = {};
  if (text !== null && text.trim()) {
    try { o = JSON.parse(text); } catch { o = null; }
    if (!plainObj(o)) return { harness, file, state: 'unreadable', missing: [], found: '', want: '', changed: false };
  }
  const wants = (recorded ? [recorded] : hookCommands(home)).map((c) => `${c} ${harness}`);
  const hooks = plainObj(o.hooks) ? o.hooks : {};
  const missing = [];
  let found = '';
  for (const ev of HOOK_EVENTS[harness] || []) {
    const mine = (Array.isArray(hooks[ev]) ? hooks[ev] : [])
      .flatMap((g) => (plainObj(g) && Array.isArray(g.hooks) ? g.hooks : []))
      .filter((h) => plainObj(h) && typeof h.command === 'string' && h.command.includes(HOOK_MARK))
      .map((h) => h.command.trim());
    if (mine.some((c) => wants.includes(c))) continue;
    missing.push(ev);
    if (!found && mine.length) found = mine[0];
  }
  const state = !missing.length ? 'ok' : found && missing.every((ev) => hasOurs(hooks[ev])) ? 'replaced' : 'missing';
  return { harness, file, state, missing, found, want: wants[0], changed: !!recorded && state !== 'ok', noFile: text === null };
}

function hasOurs(groups) {
  return (Array.isArray(groups) ? groups : []).some((g) => plainObj(g) && Array.isArray(g.hooks)
    && g.hooks.some((h) => plainObj(h) && typeof h.command === 'string' && h.command.includes(HOOK_MARK)));
}

export function agentHooksLine(r, { home = '', cli = 'termtether' } = {}) {
  if (!r || r.state === 'absent') return '';
  const name = HOOK_NAMES[r.harness] || r.harness;
  const where = home && r.file.startsWith(`${home}/`) ? `~/${r.file.slice(home.length + 1)}` : r.file;
  const fix = `Re-install: ${cli} update`;
  if (r.state === 'ok') return `  ✓ ${name} hooks: in ${where}`;
  if (r.state === 'unreadable') return `  ? ${name} hooks: ${where} could not be read as JSON, so they cannot be checked`;
  const evs = r.missing.length > 3 ? `${r.missing.slice(0, 3).join(', ')} and ${r.missing.length - 3} more` : r.missing.join(', ');
  const all = r.missing.length === (HOOK_EVENTS[r.harness] || []).length;
  const now = r.state === 'replaced' ? `run ${r.found} now` : all ? 'are gone now' : `are gone now (${evs})`;
  if (r.changed) return `  ! ${name} hooks: TermTether's hooks were in ${where} at install and ${now}: another program may have changed your ${name === 'Claude Code' ? 'Claude' : name} settings. ${fix}`;
  if (r.state === 'replaced') return `  ! ${name} hooks: TermTether's hooks in ${where} run ${r.found}, not this box's ${r.want}. ${fix}`;
  if (r.noFile) return `  ! ${name} hooks: ${where} does not exist, so TermTether's hooks are not installed. ${fix}`;
  return `  ! ${name} hooks: TermTether's hooks are missing from ${where} (${evs}). ${fix}`;
}
