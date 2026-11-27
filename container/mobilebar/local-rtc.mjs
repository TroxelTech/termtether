import { randomBytes } from 'node:crypto';
import { safeEqual } from './http-util.mjs';
import { offerFingerprint } from './fwd-peer.mjs';
import { LOCAL_OWNER_SUB, TICKET_RE, ctrlTicket } from './local-mode.mjs';

export const LOCAL_REVOKED = 'local-revoked';
export const TOKEN_WATCH_MS = 2000;

export function offerRefusal(status, code) {
  return Object.assign(new Error(`local offer refused: ${code}`), { status, code });
}

export function createLocalPeers({ token, watchMs = TOKEN_WATCH_MS, setTimer = setInterval, clearTimer = clearInterval, log = () => {} }) {
  const live = new Set();
  let timer = null;
  const stop = () => { if (timer) { clearTimer(timer); timer = null; } };
  const sweep = () => {
    let now = null;
    try { now = token(); } catch { /* empty */ }
    let closed = 0;
    for (const e of [...live]) {
      if (now && safeEqual(e.token, now)) continue;
      live.delete(e);
      closed++;
      try { e.close(LOCAL_REVOKED); } catch { /* empty */ }
    }
    if (closed) log(closed);
    if (!live.size) stop();
    return closed;
  };
  const start = () => {
    if (timer || !live.size) return;
    timer = setTimer(sweep, watchMs);
    if (timer && timer.unref) timer.unref();
  };
  return {
    forToken(t) {
      return {
        track({ close }) {
          const e = { token: String(t || ''), close };
          live.add(e);
          start();
          return () => { live.delete(e); if (!live.size) stop(); };
        },
      };
    },
    sweep,
    closeAll(reason = LOCAL_REVOKED) {
      const all = [...live];
      live.clear();
      stop();
      for (const e of all) { try { e.close(reason); } catch { /* empty */ } }
      return all.length;
    },
    size: () => live.size,
  };
}

export function createLocalOffer({ rtc, token, peers, now = Date.now, random = () => randomBytes(32).toString('hex') }) {
  if (!rtc || typeof rtc.handleOffer !== 'function') throw new Error('local mode: no rtc to answer offers with');
  return async function localOffer({ sdp, candidates, nonce, admitted, valid } = {}) {
    // SAFETY: An offer is answered only under the token its credential was admitted with, and only while that credential still passes the listener's gate: checked here, again before the ticket is issued, and again when the ticket is presented.
    const current = () => { try { return token(); } catch { return null; } };
    const live = () => {
      const now = current();
      if (!now || typeof admitted !== 'string' || !admitted || !safeEqual(now, admitted)) return false;
      try { return valid() === true; } catch { return false; }
    };
    if (typeof valid !== 'function' || !live()) throw offerRefusal(403, 'session');
    if (typeof sdp !== 'string' || !sdp) throw offerRefusal(400, 'bad-offer');
    const fp = offerFingerprint(sdp);
    if (!fp) throw offerRefusal(400, 'bad-offer');
    const list = Array.isArray(candidates) ? candidates : [];
    const offerNonce = random();
    let used = false;
    const authorize = (offered) => {
      if (used) return null;
      if (!live()) return null;
      if (typeof offered !== 'string' || !TICKET_RE.test(offered)) return null;
      if (!safeEqual(offered, ctrlTicket(admitted, fp, offerNonce))) return null;
      used = true;
      return { sub: LOCAL_OWNER_SUB, iat: Math.floor(now() / 1000) };
    };
    const ans = await rtc.handleOffer(sdp, list, {
      nonce,
      authorize,
      live: peers.forToken(admitted),
      iceServers: [],
    });
    if (!live()) throw offerRefusal(403, 'session');
    return { ...ans, auth: ctrlTicket(admitted, fp, offerNonce) };
  };
}
