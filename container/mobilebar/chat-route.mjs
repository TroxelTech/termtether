
import { CONFIG_DIR } from './config.mjs';
import { JSON_HEADERS, readJson, sameOrigin } from './http-util.mjs';
import { registerRoutes } from './route-registry.mjs';
import { CHAT_TEXT_MAX } from './chat-msg.mjs';
import { CHAT_AWAY_MS, chatShareAway, chatSwitchOn } from './chat-switch.mjs';
import { PAGE_REFRESH_MS, chatPresence, chatSend, chatThread, chatView } from './chat-engine-boot.mjs';

const ID_RE = /^[1-9][0-9]{0,15}$/;
const PRESENCE = new Set(['active', 'away', 'gone']);

function send(res, status, body) {
  try {
    res.writeHead(status, { ...JSON_HEADERS });
    res.end(JSON.stringify(body));
  } catch { /* empty */ }
}

const idOf = (v) => {
  const s = typeof v === 'number' ? String(v) : v;
  return typeof s === 'string' && ID_RE.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : null;
};

export async function handleChat(req, res, deps = BOX) {
  if (req && req._ttMcp === true) return send(res, 403, { ok: false, error: 'not available to the box MCP' });
  const timing = { awayMs: CHAT_AWAY_MS, refreshMs: PAGE_REFRESH_MS };
  if (req.method === 'GET') {
    const view = { ...deps.view(), ...deps.settings() };
    const m = /[?&]with=([^&]*)/.exec(String(req.url || ''));
    const out = { ok: true, ...view, ...timing };
    if (m && view.on) {
      let raw = '';
      try { raw = decodeURIComponent(m[1]); } catch { raw = ''; }
      const id = idOf(raw);
      out.thread = id == null ? { ok: false, reason: 'not-a-contact' } : deps.thread(id);
    }
    return send(res, 200, out);
  }
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST required' });
  if (!sameOrigin(req)) return send(res, 403, { ok: false, error: 'cross-site blocked' });
  const body = await readJson(req, res);
  if (body === undefined) return;
  if (!body || typeof body !== 'object') return send(res, 400, { ok: false, error: 'json' });
  if (body.op === 'presence') {
    if (!PRESENCE.has(body.state)) return send(res, 400, { ok: false, reason: 'state' });
    const r = deps.presence(body.session, body.state);
    if (r && r.reason === 'off') return send(res, 200, { ok: false, on: false, reason: 'off', ...timing });
    return send(res, r && r.ok ? 200 : 400, { ...r, on: true, ...timing });
  }
  if (body.op === 'send') {
    const to = idOf(body.to);
    if (to == null) return send(res, 400, { ok: false, reason: 'not-a-contact' });
    const text = body.text;
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > CHAT_TEXT_MAX) {
      return send(res, 400, { ok: false, reason: 'text' });
    }
    let r;
    try { r = await deps.send(to, text); } catch { r = { ok: false, reason: 'send' }; }
    return send(res, r && r.ok ? 200 : 409, r || { ok: false, reason: 'send' });
  }
  return send(res, 400, { ok: false, error: 'unknown op' });
}

const settings = () => ({ enabled: chatSwitchOn({ configDir: CONFIG_DIR }), shareAway: chatShareAway({ configDir: CONFIG_DIR }) });
const BOX = Object.freeze({ settings, view: chatView, thread: chatThread, presence: chatPresence, send: chatSend });

async function serveChat(req, res) {
  return handleChat(req, res, BOX);
}

registerRoutes('chat-route.mjs', [
  { path: '/__termtether/chat', handler: serveChat, async: true },
]);
