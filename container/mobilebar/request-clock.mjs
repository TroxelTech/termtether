export const REQUEST_TIMEOUT_MS = 300 * 1000;
export const STALL_CLOCK_MAX_MS = 24 * 60 * 60 * 1000;
const STEPS = 5;

const later = (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; };

export function clockRequests(server, { ms = REQUEST_TIMEOUT_MS, setTimer = later, clearTimer = clearTimeout } = {}) {
  server.requestTimeout = 0;
  server.prependListener('request', (req, res) => {
    if (req.headers['transfer-encoding'] === undefined && !(Number(req.headers['content-length']) > 0)) return;
    const { socket } = req;
    let timer = null;
    const stop = () => { clearTimer(timer); timer = null; };
    const cut = () => {
      if (req.complete || socket.destroyed) return;
      if (!res.headersSent && socket.writable) socket.write('HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n');
      socket.destroy();
    };
    timer = setTimer(cut, ms);
    req.once('close', stop);
    req._ttStallClock = () => {
      if (timer === null) return;
      let seen = socket.bytesRead, quiet = 0, looks = 0;
      const look = () => {
        if (req.complete) return;
        if (++looks * (ms / STEPS) >= STALL_CLOCK_MAX_MS) { cut(); return; }
        if (socket.bytesRead !== seen) { seen = socket.bytesRead; quiet = 0; } else if (++quiet >= STEPS) { cut(); return; }
        timer = setTimer(look, ms / STEPS);
      };
      stop();
      timer = setTimer(look, ms / STEPS);
    };
  });
  return server;
}
