
import { readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes as cryptoRandom } from 'node:crypto';
import { writeFileAtomic } from './http-util.mjs';
import { connectLink, newRvId } from './collab-link.mjs';
import { buildSyncHello, checkSyncHello } from './sync-members.mjs';
import { BOX_ID_RE } from './sync-version.mjs';
import {
  SYNC_LABEL, SYNC_LANE, OPEN_TTL_S, HANDSHAKE_MS, FRAME_MAX_BYTES, RATE_LIMITED_MS, BACKOFF_MIN, backoffMs, roleFor, logId,
} from './sync-engine.mjs';

export const HELLO_TICK_MS = 5 * 60_000;
export const HELLO_IDLE_TICK_MS = 30 * 60_000;
export const HELLO_EVERY_MS = 24 * 3_600_000;
export const HELLO_DIALS_PER_HOUR = 6;
export const HELLO_LINKS_MAX = 2;
export const HELLO_LINGER_MS = 5_000;
export const HELLO_FRAMES_MAX = 4;
export const NAMES_MAX = 64;
export const HANDLES_MAX = 50;
const HOUR_MS = 3_600_000;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

export function readHelloNames(path) {
  const names = new Map();
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (!raw || raw.v !== 1 || !raw.names || typeof raw.names !== 'object' || Array.isArray(raw.names)) return names;
    for (const [fp, name] of Object.entries(raw.names)) {
      if (names.size >= NAMES_MAX) break;
      if (BOX_ID_RE.test(fp) && typeof name === 'string' && HANDLE_RE.test(name)) names.set(fp, name);
    }
  } catch { /* empty */ }
  return names;
}

function writeHelloNames(path, names) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, JSON.stringify({ v: 1, names: Object.fromEntries(names) }) + '\n', { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function createHelloNames({
  host, cred, ownHandle, WS, ndc, listHandles, sign, activeOf, namesPath,
  link: linkFactory = connectLink,
  now = Date.now, randomBytes = cryptoRandom, setTimer = setTimeout, clearTimer = clearTimeout, log = () => {},
}) {
  const onChain = (fp) => { try { return typeof activeOf === 'function' && activeOf(fp) === true; } catch { return false; } };
  const peers = new Map();
  let dials = [];
  let pausedUntil = 0;
  let stopped = true;
  let tickTimer = null;
  let ticking = false;

  const peerOf = (handle) => {
    let p = peers.get(handle);
    if (!p) {
      p = { handle, role: roleFor(ownHandle, handle), link: null, att: null, state: 'idle', timer: null, frames: 0, failures: 0, nextAt: 0, lastDial: 0 };
      peers.set(handle, p);
    }
    return p;
  };
  const linksOpen = () => [...peers.values()].filter((p) => p.link).length;

  function keep(fp, handle) {
    const names = namesPath ? readHelloNames(namesPath) : new Map();
    if (names.get(fp) === handle && [...names.keys()].pop() === fp) return;
    names.delete(fp);
    names.set(fp, handle);
    while (names.size > NAMES_MAX) names.delete(names.keys().next().value);
    if (!namesPath) return;
    try { writeHelloNames(namesPath, names); } catch { log('[termtether/sync] hello names: write failed'); }
  }

  function end(p, ok, reason) {
    const l = p.link;
    p.link = null; p.att = null; p.frames = 0;
    if (p.timer) { clearTimer(p.timer); p.timer = null; }
    if (l) { try { l.removeAllListeners(); l.on('error', () => {}); l.close(); } catch { /* empty */ } }
    if (ok) { p.failures = 0; p.nextAt = now() + HELLO_EVERY_MS; }
    else { p.failures += 1; p.nextAt = Math.max(p.nextAt, now() + backoffMs(p.failures)); }
    p.state = ok ? 'named' : 'idle';
    log(`[termtether/sync] hello peer=${logId(p.handle)} ${ok ? 'named' : 'failed'}${reason ? ' reason=' + reason : ''}`);
  }
  const sendFrame = (p, obj) => {
    if (!p.link || !p.link.open) return false;
    const text = JSON.stringify(obj);
    if (Buffer.byteLength(text, 'utf8') > FRAME_MAX_BYTES) return false;
    return p.link.send(text) !== false;
  };
  const bye = (p, ok, reason) => { sendFrame(p, { t: 'bye', reason: ok ? 'hello-only' : reason }); end(p, ok, reason); };

  function sendHello(p) {
    const a = p.att;
    const h = buildSyncHello({
      rid: a.rid, role: p.role, handle: ownHandle, peerHandle: p.handle, dtlsSelf: a.localDtls, dtlsPeer: a.remoteDtls,
      nO: a.nO, nJ: a.nJ, gist: null, ...(sign ? { sign } : {}),
    });
    return !!h && sendFrame(p, h);
  }

  function dial(p) {
    let l;
    try {
      l = linkFactory({
        host, cred, handle: ownHandle, peer: p.handle, role: p.role, label: SYNC_LABEL, lane: SYNC_LANE,
        rid: p.role === 'open' ? newRvId(randomBytes) : null, nO: p.role === 'open' ? newRvId(randomBytes) : null,
        ttl: p.role === 'open' ? OPEN_TTL_S : null, WS, ndc, randomBytes, setTimer, clearTimer,
      });
    } catch { end(p, false, 'dial-failed'); return; }
    p.link = l; p.state = 'dialing';
    l.on('open', (att) => {
      if (p.link !== l) return;
      p.att = att; p.state = 'hello';
      p.timer = setTimer(() => { p.timer = null; if (p.link === l) bye(p, false, 'hello-timeout'); }, HANDSHAKE_MS);
      if (p.role === 'join' && !sendHello(p)) bye(p, false, 'no-identity');
    });
    l.on('message', (m) => { if (p.link === l) onFrame(p, l, m).catch(() => { if (p.link === l) end(p, false, 'frame-error'); }); });
    for (const ev of ['expired', 'nochannel', 'rejected']) l.on(ev, () => { if (p.link === l) end(p, false, ev); });
    l.on('refused', (status, afterS) => {
      if (p.link !== l) return;
      if (status === 429) pausedUntil = now() + (afterS ? afterS * 1000 : RATE_LIMITED_MS);
      if (status === 403) p.failures = Math.max(p.failures, BACKOFF_MIN.length - 1);
      end(p, false, `rv-${status}`);
    });
    l.on('down', (reason) => { if (p.link === l) end(p, p.state === 'said', String(reason || 'down')); });
  }

  async function onFrame(p, l, raw) {
    p.frames += 1;
    if (p.frames > HELLO_FRAMES_MAX) { bye(p, false, 'flood'); return; }
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > FRAME_MAX_BYTES) { bye(p, false, 'bad-frame'); return; }
    let f;
    try { f = JSON.parse(raw); } catch { bye(p, false, 'bad-frame'); return; }
    if (!f || typeof f !== 'object' || Array.isArray(f)) { bye(p, false, 'bad-frame'); return; }
    if (p.state === 'said') { if (f.t === 'bye') end(p, true, 'peer-bye'); else bye(p, true); return; }
    if (p.state !== 'hello') return;
    if (f.t !== 'hello') { bye(p, false, 'hello-first'); return; }
    p.state = 'checking';
    const a = p.att;
    const ctx = { rid: a.rid, role: p.role, ownHandle, peerHandle: p.handle, nO: a.nO, nJ: a.nJ, remoteDtls: a.remoteDtls, localDtls: a.localDtls };
    const r = await checkSyncHello(f, ctx, { activeOf: onChain });
    if (p.link !== l) return;
    if (!r.ok) { bye(p, false, `hello-${r.name}:${r.reason}`); return; }
    if (p.role === 'open' && !sendHello(p)) { bye(p, false, 'no-identity'); return; }
    keep(r.identity.keyFp, p.handle);
    if (p.role === 'join') { bye(p, true); return; }
    p.state = 'said';
    if (p.timer) clearTimer(p.timer);
    p.timer = setTimer(() => { p.timer = null; if (p.link === l) bye(p, true); }, HELLO_LINGER_MS);
  }

  async function tick() {
    if (stopped || ticking) return;
    ticking = true;
    let due = false;
    let wait = HELLO_IDLE_TICK_MS;
    try {
      let list = null;
      try { list = await listHandles(); } catch { list = null; }
      if (stopped || !Array.isArray(list)) return;
      const t = now();
      dials = dials.filter((at) => t - at < HOUR_MS);
      const live = list.filter((h) => h && typeof h.handle === 'string' && HANDLE_RE.test(h.handle) && h.handle !== ownHandle && h.online === true);
      const order = live.slice(0, HANDLES_MAX).map((h) => peerOf(h.handle)).sort((x, y) => x.lastDial - y.lastDial);
      for (const p of order) {
        if (p.link) continue;
        if (t < p.nextAt) { wait = Math.min(wait, p.nextAt - t); continue; }
        due = true;
        if (t < pausedUntil || linksOpen() >= HELLO_LINKS_MAX || dials.length >= HELLO_DIALS_PER_HOUR) continue;
        dials.push(t);
        p.lastDial = t;
        dial(p);
      }
    } finally {
      ticking = false;
      if (!stopped) {
        if (tickTimer) clearTimer(tickTimer);
        tickTimer = setTimer(() => { tickTimer = null; tick().catch(() => {}); }, due ? HELLO_TICK_MS : Math.max(HELLO_TICK_MS, wait));
      }
    }
  }

  return {
    async start() {
      if (!stopped) return;
      stopped = false;
      await tick();
    },
    stop() {
      stopped = true;
      if (tickTimer) { clearTimer(tickTimer); tickTimer = null; }
      for (const p of peers.values()) if (p.link) bye(p, false, 'closed');
    },
    tick,
    status: () => ({
      running: !stopped,
      peers: [...peers.values()].map((p) => ({ handle: p.handle, state: p.state, failures: p.failures, nextAt: p.nextAt })),
    }),
  };
}
