
export const UNKNOWN = 'unknown';
export const OK = 'ok';
export const BELOW_FLOOR = 'below-floor';

export const DEPS = [
  {
    id: 'tmux',
    label: 'tmux',
    floor: '3.5',
    reason: 'tmux 3.4 has a reachable double-free on window teardown (tmux/tmux#3857) that can kill the whole '
      + 'server, every session and pane at once. Fixed upstream in 3.5; there is no 3.4a.',
    guidance: {
      linux: 'Ubuntu 24.04 ships 3.4 and has no 3.5 candidate. Simplest: Homebrew on Linux (brew install tmux). '
        + 'Or the "tmux" snap (sudo snap install tmux --classic: classic confinement, so it runs unconfined), '
        + 'which is community-maintained and unverified (publisher aoilinux, "use at your own risk"), not a '
        + 'first-party channel. termtether picks either up on its own. A running tmux server '
        + 'keeps its old code until it restarts.',
      mac: 'Homebrew ships 3.7c: brew upgrade tmux.',
    },
  },
  {
    id: 'ttyd',
    label: 'ttyd',
    floor: '1.7.7',
    reason: 'The version the project pins and verifies for its own Linux terminal (TTYD_PIN_VERSION in container/ttyd-pin.sh). '
      + 'A ttyd below it is older than the binary we run ourselves.',
    guidance: {
      linux: 'The terminal is not on the ttyd the project pins. `termtether update` (or re-running the '
        + 'installer) installs the pinned, SHA256-verified static binary that ships with termtether and moves '
        + 'the terminal onto it; on a machine the project has no pinned build for, upgrade ttyd yourself.',
      mac: 'Homebrew\'s ttyd is unpinned here: brew upgrade ttyd.',
    },
  },
];

const byId = new Map(DEPS.map((d) => [d.id, d]));
export const depById = (id) => byId.get(String(id)) || null;


export function parseVersion(str) {
  let s = String(str == null ? '' : str).trim();
  if (!s) return null;
  let pre = false;
  const next = /^next-/i.exec(s);
  if (next) { pre = true; s = s.slice(next[0].length); }
  s = s.replace(/^v/i, '');
  const m = /^\d+(?:\.\d+)*[a-z]*/i.exec(s);
  if (!m) return null;
  const parts = [];
  for (const tok of m[0].match(/\d+|[a-z]+/gi) || []) {
    parts.push(/^\d+$/.test(tok) ? Number(tok) : tok.toLowerCase());
  }
  return parts.length ? { parts, pre } : null;
}

export function cmpVersion(a, b) {
  const A = a.parts, B = b.parts;
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    const x = A[i], y = B[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === 'number' && typeof y === 'number') { if (x !== y) return x < y ? -1 : 1; continue; }
    if (typeof x === 'number') return 1;
    if (typeof y === 'number') return -1;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (a.pre !== b.pre) return a.pre ? -1 : 1;
  return 0;
}

export function meetsFloor(running, floor) {
  const r = parseVersion(running), f = parseVersion(floor);
  if (!r || !f) return null;
  return cmpVersion(r, f) >= 0;
}


export function parseTmuxVersionOutput(out) {
  const m = /^\s*tmux\s+(\S+)/im.exec(String(out || ''));
  return m ? m[1] : null;
}

export function parseTtydVersionOutput(out) {
  const m = /ttyd\s+version\s+(\S+)/i.exec(String(out || ''));
  return m ? m[1] : null;
}

export const VERSION_PARSERS = { tmux: parseTmuxVersionOutput, ttyd: parseTtydVersionOutput };


export function evaluateDep(reading, { isMac = false } = {}) {
  const dep = depById(reading && reading.id);
  if (!dep) return null;
  const running = reading.running ? String(reading.running).trim() : '';
  const row = {
    id: dep.id,
    label: dep.label,
    floor: dep.floor,
    running: running || null,
    path: (reading && reading.path) || null,
    platform: isMac ? 'mac' : 'linux',
    state: UNKNOWN,
    reason: dep.reason,
    guidance: isMac ? dep.guidance.mac : dep.guidance.linux,
  };
  const ok = meetsFloor(running, dep.floor);
  if (ok === null) return row;
  row.state = ok ? OK : BELOW_FLOOR;
  return row;
}

export function evaluateDeps(readings, opts) {
  return (readings || []).map((r) => evaluateDep(r, opts)).filter(Boolean);
}

export function summarizeDeps(rows) {
  const list = rows || [];
  const below = list.filter((r) => r.state === BELOW_FLOOR);
  const unknown = list.filter((r) => r.state === UNKNOWN);
  return {
    worst: below.length ? BELOW_FLOOR : unknown.length ? UNKNOWN : OK,
    below: below.map((r) => r.id),
    unknown: unknown.map((r) => r.id),
    total: list.length,
  };
}
