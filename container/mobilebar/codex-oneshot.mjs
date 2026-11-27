
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const CODEX_ONESHOT_FEATURES_OFF = Object.freeze([
  'shell_tool', 'unified_exec', 'code_mode', 'code_mode_host', 'apps', 'plugins', 'hooks', 'multi_agent',
  'multi_agent_v2', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser',
  'image_generation', 'memories', 'skill_mcp_dependency_install', 'tool_suggest', 'goals', 'skill_search',
  'view_image',
]);

export const CODEX_ONESHOT_FLAGS = Object.freeze([
  '--skip-git-repo-check',
  '--ignore-user-config',
  '--ignore-rules',
  '--ephemeral',
  '--sandbox', 'read-only',
  '-c', 'approval_policy="never"',
  ...CODEX_ONESHOT_FEATURES_OFF.flatMap((f) => ['-c', `features.${f}=false`]),
  '-c', 'web_search="disabled"',
  '-c', 'project_doc_max_bytes=0',
  '--color', 'never',
]);

export const CODEX_ONESHOT_FEATURES_REVIEWED_ON = Object.freeze([
  'auth_elicitation', 'browser_use_full_cdp_access', 'enable_request_compression', 'fast_mode',
  'guardian_approval', 'in_app_updates', 'mentions_v2', 'personality', 'plugin_sharing',
  'remote_compaction_v2', 'remote_plugin', 'shell_snapshot', 'tool_call_mcp_elicitation',
  'workspace_dependencies',
]);

export function codexFeaturesArgs() {
  const args = ['features', 'list'];
  for (let i = 0; i < CODEX_ONESHOT_FLAGS.length; i++) if (CODEX_ONESHOT_FLAGS[i] === '-c') args.push('-c', CODEX_ONESHOT_FLAGS[++i]);
  return args;
}

export function codexFeaturesVerdict(out) {
  const rows = [];
  for (const line of String(out || '').split('\n')) {
    if (!line.trim()) continue;
    const m = line.match(/^([A-Za-z0-9_.-]+)\s+(\S(?:.*\S)?)\s+(true|false)\s*$/);
    if (!m) return { ok: false, reason: 'unreadable `codex features list` row: ' + JSON.stringify(line.slice(0, 80)) };
    rows.push({ name: m[1], stage: m[2], on: m[3] === 'true' });
  }
  if (!rows.length) return { ok: false, reason: '`codex features list` printed no features' };
  const off = new Set(CODEX_ONESHOT_FEATURES_OFF), reviewed = new Set(CODEX_ONESHOT_FEATURES_REVIEWED_ON);
  const stillOn = rows.filter((r) => r.on && off.has(r.name)).map((r) => r.name);
  if (stillOn.length) return { ok: false, reason: 'tool feature(s) still on: ' + stillOn.join(', ') };
  const unreviewed = rows.filter((r) => r.on && r.stage !== 'removed' && !off.has(r.name) && !reviewed.has(r.name)).map((r) => r.name);
  if (unreviewed.length) return { ok: false, reason: 'feature(s) on that Fix has not reviewed: ' + unreviewed.join(', ') };
  return { ok: true };
}

function featuresProbe(bin, env, cwd, timeoutMs) {
  return new Promise((resolve) => {
    try {
      execFile(bin, codexFeaturesArgs(), { timeout: timeoutMs || 8000, env, cwd, maxBuffer: 1 << 20 }, (err, out) => {
        if (err) return resolve({ ok: false, reason: '`codex features list` failed: ' + (err.killed ? 'timed out' : typeof err.code === 'number' ? 'exit ' + err.code : String(err.code || err.message || err).slice(0, 120)) });
        resolve(codexFeaturesVerdict(out));
      });
    } catch (e) { resolve({ ok: false, reason: '`codex features list` failed: ' + String(e.message || e).slice(0, 120) }); }
  });
}

export async function codexToolsOff({ bin, home, path, cwd, timeoutMs }) {
  try { mkdirSync(cwd, { recursive: true }); } catch (e) {}
  const owner = await featuresProbe(bin, { HOME: home, PATH: path }, cwd, timeoutMs);
  if (!owner.ok) return owner;
  let bare;
  try { bare = mkdtempSync(join(cwd, 'codex-home-')); } catch (e) { return { ok: false, reason: 'no empty CODEX_HOME for `codex features list`: ' + String(e.code || e.message || e).slice(0, 120) }; }
  try {
    const r = await featuresProbe(bin, { HOME: home, PATH: path, CODEX_HOME: bare }, cwd, timeoutMs);
    return r.ok ? r : { ok: false, reason: r.reason + ' (with no config.toml)' };
  } finally { try { rmSync(bare, { recursive: true, force: true }); } catch (e) {} }
}

export function codexTopLevel(text) {
  const out = {};
  let depth = 0, ml = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw;
    if (ml) { const end = line.indexOf(ml); if (end < 0) continue; line = line.slice(end + 3); ml = null; }
    else if (depth === 0) {
      if (/^\s*\[/.test(line)) break;
      const kv = line.match(/^\s*("?)(model|model_provider)\1\s*=\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/);
      if (kv) { const k = kv[2] === 'model' ? 'model' : 'provider'; if (!(k in out)) out[k] = kv[3] != null ? kv[3] : kv[4]; continue; }
    }
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '#') break;
      if (c === '"' || c === "'") {
        const q3 = c.repeat(3);
        if (line.startsWith(q3, i)) { const end = line.indexOf(q3, i + 3); if (end < 0) { ml = q3; break; } i = end + 2; continue; }
        let j = i + 1;
        while (j < line.length && line[j] !== c) j += (c === '"' && line[j] === '\\') ? 2 : 1;
        i = j; continue;
      }
      if (c === '[' || c === '{') depth++;
      else if ((c === ']' || c === '}') && depth > 0) depth--;
    }
  }
  return out;
}

export function codexOwnerConfig(file) {
  try { return codexTopLevel(readFileSync(file, 'utf8')); } catch (e) { return {}; }
}

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

export function codexOneShot({ bin, model, provider, home, cwd, path, timeoutMs, input, outFile }) {
  if (!bin || !home || !cwd || !path || !outFile) throw new Error('codexOneShot: bin, home, cwd, path and outFile are required');
  if (provider != null && provider !== '' && provider !== 'openai') {
    const name = String(provider).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || '?';
    throw new Error(`codex Fix needs the default provider: ~/.codex/config.toml sets model_provider = "${name}", and Fix runs codex without your config`);
  }
  if (model != null && model !== '' && (typeof model !== 'string' || !MODEL_RE.test(model))) throw new Error('codexOneShot: bad model');
  if (typeof outFile !== 'string' || !outFile.startsWith('/') || outFile.startsWith('-')) throw new Error('codexOneShot: outFile must be an absolute path');
  const norm = (s) => String(s).replace(/\/+$/, '');
  if (norm(cwd) === norm(home)) throw new Error('codexOneShot: cwd must not be HOME');
  if (!(timeoutMs > 0)) throw new Error('codexOneShot: timeoutMs is required');
  if (typeof input !== 'string' || !input.trim()) throw new Error('codexOneShot: input is required');
  return {
    bin,
    args: ['exec', ...CODEX_ONESHOT_FLAGS, ...(model ? ['-m', model] : []), '--output-last-message', outFile, '-'],
    opts: { env: { HOME: home, PATH: path, TT_TTS: '1' }, cwd },
    timeoutMs,
    stdin: input,
    outFile,
  };
}
