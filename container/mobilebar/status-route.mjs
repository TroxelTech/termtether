import { JSON_HEADERS, json } from './http-util.mjs';

const CHANNEL_MAX = 300;

function whole(n) {
  const x = Number(n);
  if (!Number.isFinite(x) || x < 0) return 0;
  return Math.floor(x);
}

export function createStatusRoute({ viewers = () => 0, channel = () => '', uptime = () => process.uptime() } = {}) {
  return function serveStatus(req, res) {
    if (req.method !== 'GET') {
      res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' });
      return res.end('{"ok":false}');
    }
    const ch = String(channel() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, CHANNEL_MAX);
    json(res, { uptime: whole(uptime()), channel: ch, viewers: whole(viewers()) });
  };
}
