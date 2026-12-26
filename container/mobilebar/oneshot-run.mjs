import { spawn as nodeSpawn } from 'node:child_process';
import { closeSync, openSync, readSync, unlinkSync } from 'node:fs';

export const ONESHOT_OUT_MAX = 1 << 20;
const ERR_KEEP = 2048;

function readCapped(path, max) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(max + 1);
    let n = 0;
    for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, n)) > 0;) n += r;
    return { text: buf.subarray(0, Math.min(n, max)).toString('utf8'), over: n > max };
  } catch (e) {
    return { text: '', over: false };
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch (e) { /* empty */ } }
  }
}

export function runOneShot(job, { maxOut = ONESHOT_OUT_MAX, spawn = nodeSpawn } = {}) {
  return new Promise((resolve) => {
    let out = '', outBytes = 0, err = '', overflow = false, timedOut = false, settled = false, to = null, p = null;
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      if (to) clearTimeout(to);
      let text = out;
      if (job && job.outFile) {
        const f = readCapped(job.outFile, maxOut);
        text = f.text;
        if (f.over) overflow = true;
        try { unlinkSync(job.outFile); } catch (e) { /* empty */ }
      }
      resolve({ ok: !error && code === 0 && !overflow && !timedOut, text, code, stderr: err, overflow, timedOut, error: error || null });
    };
    try { p = spawn(job.bin, job.args, job.opts || {}); } catch (e) { return finish(null, e); }
    const kill = () => {
      try { p.kill('SIGKILL'); } catch (e) { /* empty */ }
      p.stdout.destroy(); p.stderr.destroy();
    };
    to = setTimeout(() => { timedOut = true; kill(); }, job.timeoutMs);
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      if (overflow) return;
      out += d;
      outBytes += Buffer.byteLength(d);
      if (outBytes > maxOut) {
        overflow = true;
        out = Buffer.from(out).subarray(0, maxOut).toString('utf8');
        kill();
      }
    });
    p.stderr.on('data', (d) => { if (err.length < ERR_KEEP) err = (err + d).slice(0, ERR_KEEP); });
    p.on('error', (e) => finish(null, e));
    p.on('close', (code) => finish(code, null));
    if (p.stdin) {
      p.stdin.on('error', () => { /* empty */ });
      try { if (job.stdin != null) p.stdin.write(job.stdin); p.stdin.end(); } catch (e) { /* empty */ }
    }
  });
}

export function oneShotWhy(r) {
  if (r.error) return r.error.message;
  if (r.overflow) return 'output over the cap';
  if (r.timedOut) return 'timed out';
  return 'exit ' + r.code + (r.stderr ? ': ' + r.stderr.trim().slice(0, 160) : '');
}
