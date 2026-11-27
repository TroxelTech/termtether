
import tls from 'node:tls';
import net from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const VERSION = (() => { try { return readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim() || 'unknown'; } catch { return 'unknown'; } })();
const HAS_CERT = (() => {
  try {
    const dirs = [process.env.TT_TLS_DIR, join(homedir(), '.config/termtether/tls'), join(homedir(), '.config/termtether/tls')].filter(Boolean);
    return dirs.some((d) => existsSync(join(d, 'fullchain.pem')));
  } catch { return false; }
})();
const HOST    = process.env.TT_BROKER_HOST || '127.0.0.1';
const PORT    = Number(process.env.TT_BROKER_PORT || 443);
const TOKEN   = process.env.TT_BROKER_TOKEN || 'dev-token';
const CRED    = process.env.TT_CONNECTOR_CRED || '';
const HANDLE  = process.env.TT_HANDLE || '';
const LOCAL   = Number(process.env.TT_LOCAL_PORT || 4020);
const BACKOFF = 2000;
const KEEPALIVE_MS = Number(process.env.TT_KEEPALIVE_MS || 30_000);
const CONTROL_IDLE_MS = Number(process.env.TT_CONTROL_IDLE_MS || 600_000);
const isIp    = /^[\d.]+$/.test(HOST) || HOST.includes(':');
const DATA_HOST = process.env.TT_DATA_HOST || (isIp ? HOST : HOST.replace(/^[^.]+/, 'data'));

const RELAY_BASE = process.env.RELAY_BASE_DOMAIN || 'termtether.io';
const ENROLLED = HANDLE && !HANDLE.includes('.');
if (!ENROLLED) console.error(`TT_HANDLE not set (or contains a dot) — not enrolled: on https://${RELAY_BASE}/dashboard press + Add a box (or reinstall/replace on the tile) and run its command here. Idling until then…`);

const baseTls = {
  ...(process.env.TT_BROKER_CA ? { ca: readFileSync(process.env.TT_BROKER_CA) } : {}),
  ...(process.env.TT_TLS_INSECURE === '1' ? { rejectUnauthorized: false } : {}),
};
const controlTls = { ...baseTls, host: HOST,      port: PORT, ...(isIp ? {} : { servername: HOST }) };
const dataTls    = { ...baseTls, host: DATA_HOST, port: PORT, ...(isIp ? {} : { servername: DATA_HOST }) };

function log(...a) { console.log(new Date().toISOString(), ...a); }

function openDataChannel(id) {
  const data = tls.connect(dataTls, () => {
    data.write(`${id}\n`);
    const local = net.connect(LOCAL, '127.0.0.1', () => {
      data.pipe(local);
      local.pipe(data);
    });
    const kill = () => { data.destroy(); local.destroy(); };
    local.on('error', kill); data.on('error', kill);
    local.on('close', () => data.destroy());
    data.on('close', () => local.destroy());
  });
  data.on('error', (e) => log('data channel error', id, e.message));
}

function connect() {
  const control = tls.connect(controlTls, () => {
    control.setKeepAlive(true, KEEPALIVE_MS);
    if (CONTROL_IDLE_MS > 0) control.setTimeout(CONTROL_IDLE_MS);
    const authField = CRED ? `cred=${CRED}` : `token=${TOKEN}`;
    control.write(`hello handle=${HANDLE} ${authField} proto=2 ver=${VERSION}${HAS_CERT ? ' pt=1' : ''}\n`);
  });
  let buf = '';
  control.on('data', (d) => {
    buf += d.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line === 'ok') log(`connected to broker ${HOST}:${PORT} as handle=${HANDLE}, bridging -> 127.0.0.1:${LOCAL}`);
      else if (line.startsWith('err')) { log('broker rejected:', line); control.destroy(); }
      else if (line.startsWith('newconn ')) openDataChannel(line.slice(8).trim());
    }
  });
  control.on('timeout', () => { log(`control idle for ${CONTROL_IDLE_MS}ms, reconnecting`); control.destroy(); });
  control.on('close', () => { log(`control closed, reconnecting in ${BACKOFF}ms`); setTimeout(connect, BACKOFF); });
  control.on('error', (e) => log('control error', e.message));
}

if (ENROLLED) connect();
else setInterval(() => {}, 2147483647);
