import { JSON_HEADERS, jsonFail } from './http-util.mjs';
import { tmuxRun, tmuxErrorFrom } from './tmux.mjs';
import { paneIdOk } from './pane-target.mjs';
import { registerRoutes } from './route-registry.mjs';

export const CAPTURE_MAX_BYTES = 32 * 1024;
export const CAPTURE_LINES_DEFAULT = 60;
export const CAPTURE_LINES_MAX = 500;

const TEXT_HEADERS = Object.freeze({
  'content-type': 'text/plain; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
});

export function parseCaptureQuery(url) {
  let u;
  try { u = new URL(String(url || ''), 'http://x'); } catch { return { error: 'bad-query' }; }
  const pane = u.searchParams.get('t') || '';
  if (!paneIdOk(pane)) return { error: 'bad-pane' };
  const raw = u.searchParams.get('lines');
  let lines = CAPTURE_LINES_DEFAULT;
  if (raw !== null && raw !== '') {
    if (!/^\d{1,4}$/.test(raw)) return { error: 'bad-lines' };
    lines = Number(raw);
    if (lines < 1 || lines > CAPTURE_LINES_MAX) return { error: 'bad-lines' };
  }
  const h = u.searchParams.get('history');
  return { pane, lines, history: h === '1' || h === 'true' };
}

export function captureArgv({ pane, lines, history }) {
  const argv = ['capture-pane', '-p', '-J'];
  if (history) argv.push('-S', '-' + String(lines));
  argv.push('-t', pane);
  return argv;
}

export function selectCaptureLines(text, { lines, history }) {
  const s = String(text ?? '');
  if (history) return s;
  const rows = s.split('\n');
  if (rows.length && rows[rows.length - 1] === '') rows.pop();
  return (rows.length > lines ? rows.slice(-lines) : rows).join('\n');
}

export function capCaptureText(text, max = CAPTURE_MAX_BYTES) {
  const s = String(text ?? '');
  if (Buffer.byteLength(s) <= max) return s;
  const buf = Buffer.from(s, 'utf8');
  let start = buf.length - max;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  let out = buf.subarray(start).toString('utf8');
  if (start > 0) {
    const nl = out.indexOf('\n');
    if (nl >= 0 && nl < out.length - 1) out = out.slice(nl + 1);
  }
  return out;
}

export function serveCapture(req, res, run = tmuxRun) {
  if (req.method !== 'GET') {
    res.writeHead(405, { ...JSON_HEADERS, allow: 'GET' });
    return res.end('{"ok":false}');
  }
  const q = parseCaptureQuery(req.url);
  if (q.error) return jsonFail(res, 400, q.error);
  run(captureArgv(q), (err, out) => {
    const tooBig = err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
    if (err && !tooBig) {
      const code = tmuxErrorFrom(err, ['capture-pane']).code;
      return code === 'pane-gone' || code === 'no-server' ? jsonFail(res, 404, 'no-pane', { tag: 'capture', err }) : jsonFail(res, 500, 'tmux', { tag: 'capture', err });
    }
    const text = capCaptureText(selectCaptureLines(out, q));
    res.writeHead(200, TEXT_HEADERS);
    res.end(text);
  });
}

registerRoutes('capture-route.mjs', [
  { path: '/__termtether/capture', handler: serveCapture },
]);
