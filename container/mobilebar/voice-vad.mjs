
export const VAD_RATE = 16000;
export const FRAME_MS = 20;
export const MIN_SPEECH_MS = 200;
export const CALIBRATE_MS = 300;
export const PAUSE_MS_DEFAULT = 1300;
export const PAUSE_MS_MIN = 600;
export const PAUSE_MS_MAX = 4000;
export const PAUSE_MS_STEP = 100;

export function clampPauseMs(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return PAUSE_MS_DEFAULT;
  const r = Math.round(n / PAUSE_MS_STEP) * PAUSE_MS_STEP;
  return Math.min(PAUSE_MS_MAX, Math.max(PAUSE_MS_MIN, r));
}

export function frameDb(buf, off, n) {
  let sum = 0;
  for (let i = 0; i < n; i++) { const s = buf.readInt16LE(off + 2 * i) / 32768; sum += s * s; }
  const rms = Math.sqrt(sum / Math.max(1, n));
  return rms > 1e-6 ? 20 * Math.log10(rms) : -120;
}

export function speechThreshold(noiseDb, { marginDb = 14, min = -52, max = -32 } = {}) {
  return Math.min(max, Math.max(min, noiseDb + marginDb));
}

export function createVad({ pauseMs = PAUSE_MS_DEFAULT, rate = VAD_RATE, frameMs = FRAME_MS, minSpeechMs = MIN_SPEECH_MS } = {}) {
  const pause = clampPauseMs(pauseMs);
  const n = Math.round((rate * frameMs) / 1000);
  const bytes = n * 2;
  let rest = Buffer.alloc(0);
  let noise = -70;
  let voicedMs = 0;
  let gapMs = 0;
  let heard = false;
  let silentMs = 0;
  let fired = false;
  let calMs = 0, calSum = 0, calN = 0;
  const GAP_MS = 60;
  return {
    pauseMs: pause,
    heard: () => heard,
    fired: () => fired,
    push(chunk) {
      const out = [];
      if (fired) return out;
      const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      const whole = Math.floor(buf.length / bytes) * bytes;
      for (let off = 0; off < whole && !fired; off += bytes) {
        const db = frameDb(buf, off, n);
        if (calMs < CALIBRATE_MS) {
          calMs += frameMs; calSum += db; calN++;
          if (calMs >= CALIBRATE_MS) noise = calSum / calN;
          continue;
        }
        const thr = speechThreshold(noise);
        const voiced = db >= thr;
        if (!voiced) noise = db < noise ? noise * 0.7 + db * 0.3 : noise * 0.98 + db * 0.02;
        if (!heard) {
          if (voiced) { voicedMs += frameMs; gapMs = 0; }
          else if (voicedMs > 0) { gapMs += frameMs; if (gapMs > GAP_MS) { voicedMs = 0; gapMs = 0; } }
          if (voicedMs >= minSpeechMs) { heard = true; out.push('speech'); }
          continue;
        }
        if (voiced) silentMs = 0;
        else { silentMs += frameMs; if (silentMs >= pause) { fired = true; out.push('pause'); } }
      }
      rest = Buffer.from(buf.subarray(whole));
      return out;
    },
  };
}
