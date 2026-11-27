import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export const DEFAULT_DENY = Object.freeze([4020, 4021, 4030, 4031, 4033]);

const BOX_MCP_PORT_FILE = 'box-mcp.port';
const PRODUCT_DIR = /^termtether(-[a-z0-9]+)*$/;

export const DEBUG_PORTS = Object.freeze({
  9222: 'Chrome DevTools Protocol — full control of that browser, its cookies and sessions',
  9229: 'Node.js inspector — runs any code in that process',
  5037: 'adb server — full control of attached Android devices',
  5555: 'adb over TCP — full control of that Android device',
  2375: 'Docker API without TLS — root on this machine',
});

export function debugPortWarning(port) { return DEBUG_PORTS[port] || ''; }

const num = (s) => { const n = Number(s); return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0; };

export function portsInText(text) {
  const out = [];
  const t = String(text || '');
  for (const m of t.matchAll(/^\s*Environment="?(?:LISTEN_PORT|TTYD_PORT|TT_MCP_PORT|TT_BOX_MCP_PORT)=(\d{1,5})/gm)) out.push(num(m[1]));
  for (const m of t.matchAll(/^\s*TT_(?:LISTEN|TTYD|BOX_MCP|MCP)_PORT=["']?(\d{1,5})/gm)) out.push(num(m[1]));
  for (const m of t.matchAll(/<key>(?:LISTEN_PORT|TTYD_PORT|TT_BOX_MCP_PORT)<\/key>\s*<string>(\d{1,5})<\/string>/g)) out.push(num(m[1]));
  return out.filter(Boolean);
}

const uidOf = () => (typeof process.getuid === 'function' ? process.getuid() : null);

let darwinTempMemo;
function darwinUserTemp(spawn = spawnSync) {
  if (darwinTempMemo !== undefined) return darwinTempMemo;
  try {
    const r = spawn('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' });
    darwinTempMemo = r && r.status === 0 ? String(r.stdout || '').trim() : '';
  } catch { darwinTempMemo = ''; }
  return darwinTempMemo;
}

function readBoundPort(fs, file, set) {
  try {
    const line = String(fs.readFileSync(file, 'utf8')).split(/\r?\n/, 1)[0].trim();
    const n = num(line);
    if (n) set.add(n);
  } catch { /* empty */ }
}

function readProductPortFiles(fs, root, set) {
  const dir = String(root || '').replace(/\/+$/, '');
  if (!dir) return;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!PRODUCT_DIR.test(n)) continue;
    readBoundPort(fs, `${dir}/${n}/${BOX_MCP_PORT_FILE}`, set);
  }
}

export function boxPortDeny({
  listen, upPort, home, etcDir = '/etc/termtether', fs = { readFileSync, readdirSync },
  platform = process.platform, uid = null, runtimeRoot, darwinTemp,
} = {}) {
  const set = new Set([...DEFAULT_DENY, num(listen), num(upPort)].filter(Boolean));
  const scan = (dir, match) => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const n of names) {
      if (!match(n)) continue;
      try { for (const p of portsInText(fs.readFileSync(`${dir}/${n}`, 'utf8'))) set.add(p); } catch { /* empty */ }
    }
  };
  if (etcDir) scan(etcDir, (n) => n === 'site.env');
  if (home) {
    const units = `${home}/.config/systemd/user`;
    scan(units, (n) => /^termtether.*\.service$/.test(n));
    let dropins = [];
    try { dropins = fs.readdirSync(units).filter((n) => /^termtether.*\.service\.d$/.test(n)); } catch { /* empty */ }
    for (const d of dropins) scan(`${units}/${d}`, (n) => /\.conf$/.test(n));
    scan(`${home}/Library/LaunchAgents`, (n) => /termtether.*\.plist$/i.test(n));
    let cfgs = [];
    try { cfgs = fs.readdirSync(`${home}/.config`).filter((n) => /^termtether(-[a-z0-9]+)?$/.test(n)); } catch { /* empty */ }
    for (const c of cfgs) scan(`${home}/.config/${c}`, (n) => n === 'relay.env' || n === 'site.env');
    readProductPortFiles(fs, `${home}/.local/state`, set);
  }
  if (platform === 'darwin') {
    const temp = darwinTemp === undefined ? darwinUserTemp() : darwinTemp;
    if (temp) readProductPortFiles(fs, temp, set);
  } else if (runtimeRoot !== false && runtimeRoot !== '') {
    const u = uid != null ? uid : uidOf();
    const root = runtimeRoot || (u != null ? `/run/user/${u}` : '');
    if (root) readProductPortFiles(fs, root, set);
  }
  return [...set].sort((a, b) => a - b);
}
