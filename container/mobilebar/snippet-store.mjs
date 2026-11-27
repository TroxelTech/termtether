import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeFileAtomic } from './http-util.mjs';
import { mcpBodyOpAllowed, MCP_OP_MSG } from './mcp-token.mjs';

export const MAX_SNIPPETS = 200;
export const MAX_LABEL = 40;
export const MAX_TEXT = 2000;
export const DEFAULT_SNIPPETS = Object.freeze([
  { label: 'claude --resume', text: 'claude --resume' },
  { label: '/clear', text: '/clear' },
  { label: 'continue', text: 'continue' },
  { label: 'git status', text: 'git status' },
  { label: 'git diff', text: 'git diff' },
]);
const defaults = () => DEFAULT_SNIPPETS.map((s) => ({ ...s }));
const entry = (m) => ({ label: String(m.label).slice(0, MAX_LABEL), text: String(m.text).slice(0, MAX_TEXT) });
const idx = (i, list) => Number.isInteger(i) && i >= 0 && i < list.length;
export const SNIPPET_CHANGED = 'that snippet changed since it was listed — list the snippets again';
const stale = (m, list) => m.expect !== undefined && (typeof m.expect !== 'string' || String(list[m.i].label) !== m.expect);

export function applySnippetOp(list, m) {
  m = m || {};
  if (m.op === 'add' && m.label != null && typeof m.text === 'string') {
    if (list.length >= MAX_SNIPPETS) return { error: `snippet limit reached (${MAX_SNIPPETS}) — delete one first` };
    list.push(entry(m)); return { changed: true };
  }
  if ((m.op === 'del' || m.op === 'edit') && m.expect !== undefined && (!idx(m.i, list) || stale(m, list))) return { error: SNIPPET_CHANGED };
  if (m.op === 'del' && idx(m.i, list)) { list.splice(m.i, 1); return { changed: true }; }
  if (m.op === 'move' && idx(m.i, list) && idx(m.j, list)) { list.splice(m.j, 0, list.splice(m.i, 1)[0]); return { changed: true }; }
  if (m.op === 'edit' && idx(m.i, list) && m.label != null && typeof m.text === 'string') { list[m.i] = entry(m); return { changed: true }; }
  return { changed: false };
}

export function mcpSnippetRefusal(m) {
  if (!mcpBodyOpAllowed('/__termtether/snippets', m)) return MCP_OP_MSG;
  if (m.op === 'del') return '';
  if (typeof m.label !== 'string' || typeof m.text !== 'string') return 'label and text must be strings';
  if (!m.label || m.label.length > MAX_LABEL) return `label must be 1..${MAX_LABEL} characters`;
  if (!m.text || m.text.length > MAX_TEXT) return `text must be 1..${MAX_TEXT} characters`;
  return '';
}

export function createSnippetStore({ file, fs = { readFileSync, mkdirSync, writeFileAtomic } } = {}) {
  const read = () => {
    try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(s) ? s : defaults(); } catch { return defaults(); }
  };
  const write = (s) => {
    try { fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileAtomic(file, JSON.stringify(s), { mode: 0o600 }); return true; } catch { return false; }
  };
  return {
    read,
    apply(m) {
      const s = read();
      const r = applySnippetOp(s, m);
      if (r.error) return { ok: false, error: r.error, snippets: s };
      if (r.changed && !write(s)) return { ok: false, error: 'could not save snippets', snippets: read() };
      return { snippets: s };
    },
  };
}
