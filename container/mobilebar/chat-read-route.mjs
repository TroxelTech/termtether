import { JSON_HEADERS, readJsonBody } from './http-util.mjs';
import { readChatStored, chatOrder, chatStateDir, chatProductOf } from './chat-store.mjs';
import { chatMessageEnvelope } from './collab-envelope.mjs';
import { githubIdForBox } from './github-identity.mjs';
import { chatSwitchOn } from './chat-switch.mjs';
import { verifyChain } from './chain-core.mjs';
import { readChain, socialDir } from './social-store.mjs';

export const CHAT_READ_PATH = '/__termtether/chat-read';
export const CHAT_READ_LIMIT_DEFAULT = 50;
export const CHAT_READ_LIMIT_MAX = 200;
export const CHAT_READ_BYTES_MAX = 128 * 1024;
export const BODY_MAX = 4096;

const CONV_RE = /^[A-Za-z0-9_-]{43}$/;
const CURSOR_RE = /^(\d{1,16})\.(\d{1,16})\.([0-9A-HJKMNP-TV-Z]{26})$/;
const plain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

export function chatReadCallerAllowed(req) {
  if (!req || !req.socket || req.socket._ttTls) return false;
  if (!req.headers || req.headers['x-termtether-sub'] !== undefined) return false;
  return req._ttMcp === true;
}

export function cursorOf(message) {
  return `${message.hlc.t}.${message.hlc.c}.${message.id}`;
}

export function parseCursor(s) {
  const m = typeof s === 'string' ? CURSOR_RE.exec(s) : null;
  if (!m) return null;
  const t = Number(m[1]);
  const c = Number(m[2]);
  if (!Number.isSafeInteger(t) || !Number.isSafeInteger(c)) return null;
  return { hlc: { t, c }, id: m[3] };
}

export function chatReadArgs(m) {
  if (!plain(m)) return { error: 'body must be an object' };
  for (const k of Object.keys(m)) if (!['conv', 'since', 'limit'].includes(k)) return { error: `unknown field ${k}` };
  const out = { limit: CHAT_READ_LIMIT_DEFAULT };
  if (m.conv !== undefined) {
    if (typeof m.conv !== 'string' || !CONV_RE.test(m.conv)) return { error: 'conv is not a conversation id' };
    out.conv = m.conv;
  }
  if (m.since !== undefined) {
    if (typeof m.since === 'string') {
      const cur = parseCursor(m.since);
      if (!cur) return { error: 'since is not a cursor' };
      out.after = cur;
    } else if (Number.isSafeInteger(m.since) && m.since >= 0) out.fromT = m.since;
    else return { error: 'since must be a cursor or a time in ms' };
  }
  if (m.limit !== undefined) {
    if (!Number.isSafeInteger(m.limit) || m.limit < 1 || m.limit > CHAT_READ_LIMIT_MAX) {
      return { error: `limit must be an integer 1..${CHAT_READ_LIMIT_MAX}` };
    }
    out.limit = m.limit;
  }
  return { args: out };
}

export function chatPage(messages, args, { ownerId = null, ownerChain = null, bytesMax = CHAT_READ_BYTES_MAX } = {}) {
  const known = (Number.isSafeInteger(ownerId) && ownerId > 0) || (typeof ownerChain === 'string' && ownerChain.length > 0);
  const fromOwner = (a) => (known ? a === ownerId || (ownerChain != null && a === ownerChain) : undefined);
  let rows = messages;
  if (args.after) rows = rows.filter((r) => chatOrder(r.message, args.after) > 0);
  else if (args.fromT !== undefined) rows = rows.filter((r) => r.message.hlc.t >= args.fromT);
  const forward = args.after !== undefined || args.fromT !== undefined;
  const envOf = (r) => chatMessageEnvelope({
    conv: r.message.conv, id: r.message.id, author: r.message.author, box: r.message.box,
    hlc: r.message.hlc, sentAt: r.message.sent_at, replyTo: r.message.reply_to, text: r.message.text,
    fromOwner: fromOwner(r.message.author),
  });
  const picked = [];
  let bytes = 0;
  let cut = false;
  const order = forward ? rows : [...rows].reverse();
  for (const r of order) {
    if (picked.length >= args.limit) break;
    const env = envOf(r);
    const n = Buffer.byteLength(env, 'utf8') + 1;
    if (picked.length && bytes + n > bytesMax) { cut = true; break; }
    picked.push({ r, env });
    bytes += n;
  }
  if (!forward) picked.reverse();
  const shown = picked.length;
  const more = shown < rows.length;
  const last = shown ? picked[shown - 1].r.message : null;
  const at = last || (args.after ? { hlc: args.after.hlc, id: args.after.id } : null);
  return {
    entries: picked.map(({ r, env }) => ({ conv: r.message.conv, id: r.message.id, enveloped: env })),
    cursor: at ? cursorOf(at) : null,
    more,
    truncated: cut,
    total: rows.length,
  };
}

export function chatReadDeps({ configDir, home, env = process.env } = {}) {
  return {
    stateDir: () => chatStateDir(env, home, chatProductOf(configDir)),
    configDir: () => configDir,
    ownerId: () => githubIdForBox({ configDir }),
    ownerChain: () => { try { const v = verifyChain(readChain(socialDir(configDir))); return v.ok ? v.chain : null; } catch { return null; } },
    switchOn: () => chatSwitchOn({ configDir, env }),
  };
}

export function createChatReadRoute({ stateDir, configDir, ownerId = () => null, ownerChain = () => null, switchOn = () => false } = {}) {
  const reply = (res, status, body) => {
    try { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(body)); } catch { /* empty */ }
  };
  const on = () => { try { return switchOn() === true; } catch { return false; } };
  const owner = () => { try { const v = ownerId(); return Number.isSafeInteger(v) && v > 0 ? v : null; } catch { return null; } };
  const ownChainId = () => { try { const v = ownerChain(); return typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null; } catch { return null; } };

  function serve(req, res) {
    if (!chatReadCallerAllowed(req)) return reply(res, 403, { ok: false, code: 'mcp-only' });
    if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS, allow: 'POST' }); return res.end('{"ok":false,"error":"method"}'); }
    if (String(req.url || '').includes('?')) return reply(res, 400, { ok: false, code: 'query' });
    return new Promise((resolve) => {
      readJsonBody(req, res, (m) => {
        const got = chatReadArgs(m);
        if (got.error) { reply(res, 200, { ok: false, fault: 'bad-args', detail: got.error }); resolve(); return; }
        if (!on()) {
          reply(res, 200, { ok: true, off: true, entries: [], cursor: null, more: false, truncated: false, total: 0 });
          resolve();
          return;
        }
        const sd = typeof stateDir === 'function' ? stateDir() : stateDir;
        const cd = typeof configDir === 'function' ? configDir() : configDir;
        let read;
        try { read = readChatStored({ stateDir: sd, configDir: cd, ...(got.args.conv ? { conv: got.args.conv } : {}) }); } catch { read = { ok: false, rule: 'io' }; }
        if (!read.ok) {
          reply(res, 200, { ok: false, fault: 'store', detail: `The chat history on this box could not be read (${String(read.rule || 'io')}).` });
          resolve();
          return;
        }
        reply(res, 200, { ok: true, ...chatPage(read.messages, got.args, { ownerId: owner(), ownerChain: ownChainId() }) });
        resolve();
      }, BODY_MAX).then((ran) => { if (!ran) resolve(); });
    });
  }
  return { serve };
}
