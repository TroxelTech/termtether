
export const BODY_MAX = 65536;

export class BodyError extends Error {
  constructor(status, code) { super(code); this.name = 'BodyError'; this.status = status; this.code = code; }
}

export function readBody(req, { max = BODY_MAX, json = false } = {}) {
  return new Promise((resolve, reject) => collectBody(req, max, json, (e, v) => (e ? reject(e) : resolve(v))));
}

export function collectBody(req, max, json, done) {
  if (req.readableEnded || req.destroyed) { done(new BodyError(400, 'body-aborted')); return; }
  let chunks = [], size = 0, settled = false;
  const settle = (e, v) => { settled = true; chunks = null; done(e, v); };
  req.on('data', (c) => {
    if (settled) return;
    const b = typeof c === 'string' ? Buffer.from(c, 'utf8') : c;
    size += b.length;
    if (size <= max) { chunks.push(b); return; }
    req.resume();
    settle(new BodyError(413, 'body-too-large'));
  });
  req.on('end', () => {
    if (settled) return;
    const text = Buffer.concat(chunks).toString('utf8');
    if (!json) { settle(null, text); return; }
    let v;
    try { v = JSON.parse(text); } catch (e) { settle(new BodyError(400, 'bad-json')); return; }
    settle(null, v);
  });
  const abort = () => { if (!settled) settle(new BodyError(400, 'body-aborted')); };
  req.on('error', abort);
  req.on('close', abort);
}
