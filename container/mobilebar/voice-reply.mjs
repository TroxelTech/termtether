
import { posix } from 'node:path';

export const REPLY_MAX_CHARS = 1500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseSessionFile(text) {
  let j = null;
  try { j = JSON.parse(String(text || '')); } catch { return null; }
  if (!j || typeof j !== 'object' || typeof j.sessionId !== 'string' || !UUID.test(j.sessionId)) return null;
  return { sessionId: j.sessionId, status: typeof j.status === 'string' ? j.status : '' };
}

export function claudeDir(environText, home, cwd = '') {
  for (const kv of String(environText || '').split('\0')) {
    if (kv.startsWith('CLAUDE_CONFIG_DIR=') && kv.length > 18) {
      const v = kv.slice(18);
      return (v.startsWith('/') ? posix.normalize(v) : posix.resolve(cwd && cwd.startsWith('/') ? cwd : home, v)).replace(/(.)\/+$/, '$1');
    }
  }
  return `${home}/.claude`;
}

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
};
const isPrompt = (e) => {
  if (e.isMeta || e.isSidechain) return false;
  const c = e.message && e.message.content;
  if (typeof c === 'string') return c.trim() !== '' && !/^<(command-|local-command|bash-)/.test(c.trim());
  return Array.isArray(c) && c.length > 0 && c.every((b) => b && b.type === 'text');
};

export function createTurnTracker() {
  let submitted = false, ended = false, endTurn = false, text = '', lastId = '';
  return {
    feed(lines) {
      for (const line of lines) {
        if (ended) break;
        let e = null;
        try { e = JSON.parse(line); } catch { continue; }
        if (!e || typeof e !== 'object' || e.isSidechain) continue;
        if (e.type === 'user' && e.message && e.message.role === 'user') {
          if (isPrompt(e)) { submitted = true; text = ''; lastId = ''; endTurn = false; }
          else endTurn = false;
          continue;
        }
        if (!submitted) continue;
        if (e.type === 'assistant' && e.message) {
          const t = textOf(e.message.content);
          const id = String(e.message.id || '');
          if (t) { text = (id && id === lastId && text) ? `${text}\n${t}` : t; lastId = id; }
          endTurn = e.message.stop_reason === 'end_turn';
          continue;
        }
        if (e.type === 'system' && e.subtype === 'turn_duration') ended = true;
      }
    },
    state: () => ({ submitted, ended, endTurn, text }),
  };
}

export function createLineSplitter() {
  let rest = '';
  return (chunk) => {
    const parts = (rest + String(chunk || '')).split('\n');
    rest = parts.pop();
    return parts.filter((l) => l.trim());
  };
}

export function speakable(md, max = REPLY_MAX_CHARS) {
  let s = String(md || '');
  s = s.replace(/```[\s\S]*?(```|$)/g, ' (code on screen) ');
  s = s.replace(/`([^`\n]*)`/g, '$1');
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  s = s.replace(/https?:\/\/\S+/g, 'a link');
  s = s.replace(/^\s*\|?\s*:?-{3,}.*$/gm, '');
  s = s.replace(/\s*\|\s*/g, ', ');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '');
  s = s.replace(/^\s*>\s?/gm, '');
  s = s.replace(/(\*\*|__|~~)(.+?)\1/g, '$2');
  s = s.replace(/(^|\W)[*_]([^*_\n]+)[*_](?=\W|$)/g, '$1$2');
  s = s.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
  s = s.replace(/^[,\s]+|[,\s]+$/gm, '');
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '), cut.lastIndexOf('\n'));
  return `${(end > max / 2 ? cut.slice(0, end + 1) : cut).trim()} The rest is on screen.`;
}
