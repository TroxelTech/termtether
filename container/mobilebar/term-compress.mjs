import { deflateRawSync } from 'node:zlib';

export const TERM_Z_CAP = 'tz';
export const Z_MARK = 0x7a;
export const Z_OPTIN = '\u0006z';
export const Z_MIN = 128;
export const Z_LEVEL = 1;
export const HOLD_MS = 1000;
const OUTPUT = 0x30;
const HDR = Buffer.from([Z_MARK]);

export function backedUp(s) {
  return !!s && (s.paused || s.unacked > s.high / 2);
}

export const Z_MAX = 1 << 20;

export const LOG_GAP_MS = 10_000;
export function createSwitchLog({ log = console.log, now = Date.now, gapMs = LOG_GAP_MS } = {}) {
  let lastOn = -Infinity, open = false, skipped = 0;
  return (kind, i) => {
    if (kind === 'on') {
      const t = now();
      if (t - lastOn < gapMs) { skipped++; return; }
      lastOn = t; open = true;
      log(`[termtether/rtc] term-z on rate=${Math.round(i.rate) || 0}B/s unacked=${Math.round(i.unacked) || 0}B${i.paused ? ' paused' : ''}`
        + (skipped ? ` (${skipped} earlier switch${skipped === 1 ? '' : 'es'} not logged)` : ''));
      skipped = 0;
    } else if (open) {
      open = false;
      log(`[termtether/rtc] term-z off after=${Math.round(i.after)}ms frames=${i.frames} raw=${i.raw}B wire=${i.wire}B`);
    }
  };
}

export function createTermCompressor({ state, now = Date.now, level = Z_LEVEL, deflate = (b) => deflateRawSync(b, { level }), onSwitch = () => {} }) {
  let on = false, until = -Infinity, spell = null;
  const stats = { raw: 0, z: 0, zIn: 0, zOut: 0 };
  const sw = (kind, i) => { try { onSwitch(kind, i); } catch {} };
  const end = (t) => {
    const sp = spell; spell = null;
    sw('off', { after: Math.min(t, until) - sp.at, frames: sp.frames, raw: sp.raw, wire: sp.wire });
  };
  return {
    enable() { on = true; },
    get on() { return on; },
    get active() { return on && now() < until; },
    stats,
    encode(b) {
      const t = now();
      if (spell && t >= until) end(t);
      if (!on || b.length < Z_MIN || b.length > Z_MAX || b[0] !== OUTPUT) { stats.raw++; return b; }
      let s = null; try { s = state(); } catch {}
      if (backedUp(s)) {
        if (!spell) { spell = { at: t, frames: 0, raw: 0, wire: 0 }; sw('on', { rate: s.rate, unacked: s.unacked, paused: !!s.paused }); }
        until = t + HOLD_MS;
      }
      if (t >= until) { stats.raw++; return b; }
      let z;
      try { z = deflate(b); } catch { stats.raw++; return b; }
      if (z.length + 1 >= b.length) { stats.raw++; return b; }
      stats.z++; stats.zIn += b.length; stats.zOut += z.length + 1;
      spell.frames++; spell.raw += b.length; spell.wire += z.length + 1;
      return Buffer.concat([HDR, z], z.length + 1);
    },
    close() { if (spell) end(now()); },
  };
}
