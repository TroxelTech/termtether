import { connect as netConnect } from 'node:net';

export const MAX_FRAME = 1 << 20;

export function helloFrom({ pid, ppid, tmuxPane } = {}) {
  const hello = { type: 'hello' };
  if (Number.isInteger(pid) && pid >= 0) hello.pid = pid;
  if (Number.isInteger(ppid) && ppid >= 0) hello.ppid = ppid;
  if (typeof tmuxPane === 'string' && tmuxPane) hello.tmuxPane = tmuxPane;
  return hello;
}

export function isHello(msg) {
  if (msg == null || typeof msg !== 'object' || Array.isArray(msg)) return false;
  if (msg.type !== 'hello') return false;
  if (msg.pid != null && (!Number.isInteger(msg.pid) || msg.pid < 0)) return false;
  if (msg.ppid != null && (!Number.isInteger(msg.ppid) || msg.ppid < 0)) return false;
  if (msg.tmuxPane != null && typeof msg.tmuxPane !== 'string') return false;
  return true;
}

export function encodeFrame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  if (body.length > MAX_FRAME) {
    const err = new Error('frame too large');
    err.code = 'frame-size';
    throw err;
  }
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

export class FrameParser {
  constructor() { this.buf = Buffer.alloc(0); }

  push(chunk) {
    const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.buf = Buffer.concat([this.buf, next]);
    const out = [];
    for (;;) {
      const sep = this.buf.indexOf('\r\n\r\n');
      if (sep < 0) {
        if (this.buf.length > 64 * 1024) throw Object.assign(new Error('frame header too large'), { code: 'frame-header' });
        break;
      }
      const header = this.buf.slice(0, sep).toString('ascii');
      const lengths = [...header.matchAll(/^content-length:[ \t]*(\d+)[ \t]*$/gim)];
      if (lengths.length !== 1) throw Object.assign(new Error('frame missing Content-Length'), { code: 'frame-header' });
      const len = Number(lengths[0][1]);
      if (!Number.isInteger(len) || len < 0 || len > MAX_FRAME) {
        throw Object.assign(new Error('frame too large'), { code: 'frame-size' });
      }
      const start = sep + 4;
      if (this.buf.length < start + len) break;
      const body = this.buf.slice(start, start + len).toString('utf8');
      this.buf = this.buf.slice(start + len);
      try { out.push(JSON.parse(body)); } catch {
        throw Object.assign(new Error('frame is not JSON'), { code: 'frame-json' });
      }
    }
    return out;
  }
}

export function frameBytes(body) {
  if (body.length > MAX_FRAME) throw Object.assign(new Error('frame too large'), { code: 'frame-size' });
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export class LineParser {
  constructor() { this.buf = Buffer.alloc(0); this.scanned = 0; }

  push(chunk) {
    const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.buf = this.buf.length ? Buffer.concat([this.buf, next]) : next;
    const out = [];
    for (;;) {
      const nl = this.buf.indexOf(0x0a, this.scanned);
      if (nl < 0) {
        this.scanned = this.buf.length;
        if (this.buf.length > MAX_FRAME + 1) throw lineTooLong();
        break;
      }
      const line = this.buf.subarray(0, nl);
      this.buf = this.buf.subarray(nl + 1);
      this.scanned = 0;
      const item = checkLine(line);
      if (item) out.push(item);
    }
    return out;
  }

  end() {
    const line = this.buf;
    this.buf = Buffer.alloc(0);
    this.scanned = 0;
    const item = checkLine(line);
    return item ? [item] : [];
  }
}

function lineTooLong() {
  return Object.assign(new Error('line too long'), { code: 'line-size' });
}

function checkLine(raw) {
  const line = raw.length && raw[raw.length - 1] === 0x0d ? raw.subarray(0, raw.length - 1) : raw;
  if (line.length > MAX_FRAME) throw lineTooLong();
  const text = line.toString('utf8');
  if (!text.trim()) return null;
  let msg;
  try { msg = JSON.parse(text); } catch { return { error: 'json' }; }
  if (!isObject(msg)) return { error: 'not-object' };
  return { body: Buffer.from(line), msg };
}

const LINE_ERRORS = {
  json: { code: -32700, message: 'Parse error', note: 'a stdin line is not JSON; answered Parse error' },
  'not-object': { code: -32600, message: 'Invalid Request', note: 'a stdin line is not a JSON object; answered Invalid Request' },
};

export function runShim({ socketPath, stdin, stdout, stderr, hello, createConnection = netConnect } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let sock;
    let reading = false;
    const lines = new LineParser();
    const frames = new FrameParser();

    const onStdinData = (chunk) => {
      let items;
      try { items = lines.push(chunk); } catch (e) { fail(`${e.message} (over ${MAX_FRAME} bytes)`); return; }
      forward(items);
    };
    const onStdinEnd = () => {
      let items;
      try { items = lines.end(); } catch (e) { fail(`${e.message} (over ${MAX_FRAME} bytes)`); return; }
      forward(items);
      if (!settled) { try { sock.end(); } catch { /* empty */ } }
    };
    const onStdinError = (e) => fail(`stdin: ${e && e.message ? e.message : 'error'}`);
    const onStdoutError = () => { try { sock.destroy(); } catch { /* empty */ } done(0); };
    const onSockDrain = () => { if (reading && !settled) stdin.resume(); };
    const onStdoutDrain = () => { if (!settled) sock.resume(); };

    const stopStdin = () => {
      if (!reading) return;
      reading = false;
      stdin.removeListener('data', onStdinData);
      stdin.removeListener('end', onStdinEnd);
      try { stdin.pause(); } catch { /* empty */ }
    };
    const done = (code) => {
      if (settled) return;
      settled = true;
      stopStdin();
      stdout.removeListener('drain', onStdoutDrain);
      if (stdout.writableNeedDrain) {
        const finish = () => resolve(code);
        stdout.once('drain', finish);
        stdout.once('close', finish);
        stdout.once('error', finish);
      } else {
        resolve(code);
      }
    };
    const fail = (message) => {
      if (settled) return;
      stderr.write(`box-mcp: ${message} (${socketPath})\n`);
      try { if (sock) sock.destroy(); } catch { /* empty */ }
      done(1);
    };

    const writeLine = (obj) => {
      if (!stdout.write(`${JSON.stringify(obj)}\n`)) sock.pause();
    };
    const forward = (items) => {
      for (const item of items) {
        if (settled) return;
        if (item.error) {
          const err = LINE_ERRORS[item.error];
          stderr.write(`box-mcp: ${err.note}\n`);
          writeLine({ jsonrpc: '2.0', id: null, error: { code: err.code, message: err.message } });
          continue;
        }
        if (!sock.write(frameBytes(item.body))) stdin.pause();
      }
    };

    try { sock = createConnection(socketPath); } catch (e) {
      stderr.write(`box-mcp: ${e.message} (${socketPath})\n`);
      done(1);
      return;
    }
    stdout.once('error', onStdoutError);
    stdout.on('drain', onStdoutDrain);
    sock.once('error', (e) => {
      if (e && (e.code === 'ENOENT' || e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET')) {
        fail('daemon is not listening');
      } else {
        fail(e && e.message ? e.message : 'socket error');
      }
    });
    sock.once('connect', () => {
      try {
        sock.write(encodeFrame(hello), () => {
          if (settled) return;
          reading = true;
          stdin.on('data', onStdinData);
          stdin.once('end', onStdinEnd);
          stdin.once('error', onStdinError);
        });
      } catch (e) { fail(e.message); return; }
      sock.on('drain', onSockDrain);
      sock.on('data', (chunk) => {
        if (settled) return;
        let msgs;
        try { msgs = frames.push(chunk); } catch (e) { fail(`daemon sent a bad frame: ${e.message}`); return; }
        for (const msg of msgs) {
          if (settled) return;
          if (!isObject(msg)) { stderr.write('box-mcp: daemon sent a frame that is not a JSON object; dropped\n'); continue; }
          writeLine(msg);
        }
      });
    });
    sock.once('close', () => done(0));
  });
}
