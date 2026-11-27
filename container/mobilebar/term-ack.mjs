
export const ACK_MARK = '\u0006';
export const TERM_ACK_CAP = 'tack';
const ACK_RE = /^\u0006(\d{1,15})$/;

export function readTermAck(msg) {
  if (typeof msg === 'string') {
    if (msg[0] !== ACK_MARK) return null;
    const m = ACK_RE.exec(msg);
    return m ? Number(m[1]) : NaN;
  }
  if (msg && msg.length > 0 && msg[0] === 6) return NaN;
  return null;
}
