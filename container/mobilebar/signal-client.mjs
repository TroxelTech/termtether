import { KEEPALIVE_REQUEST, KEEPALIVE_RESPONSE, HEARTBEAT_MS, createRendezvousLiveness, createHeartbeatCadence } from './keepalive.mjs';
import { shouldReconnectRendezvous, armConnectWatchdog, HANDSHAKE_TIMEOUT_MS } from './rendezvous.mjs';
import { offerVia } from './fwd-peer.mjs';

function offerErrorCode(e) { return (e && e.message === 'bootstrap-pin mismatch') ? 'pin-refused' : 'offer-failed'; }

export async function startSignalClient(box) {
  const {
    SIGNAL_HOST, TT_HANDLE, TT_CRED, rtc,
    assertBootstrapPin, OIDC_ON, liveSessions, FWD_BASE,
    authorizeForward, fwdHints, fwdJars, fwdShimSri, fwdStore,
    verifyAccessToken, authorizeSub, reportOwnerVerified, authzSnapshot,
    ctrlRefusal, verifySessionToken,
  } = box;
  const dynAuthz = { get ok() { return box.dynAuthz().ok; } };
  const WS = (await import('ws').catch((e) => { console.error('[termtether/signal] ws unavailable — signaling disabled:', e.message); return null; }))?.WebSocket;
  if (WS) {
    let backoff = 1000;
    const connect = () => {
      let ws;
      try {
        ws = new WS(`wss://${SIGNAL_HOST}/box?handle=${encodeURIComponent(TT_HANDLE)}`, { headers: { 'x-tt-cred': TT_CRED }, handshakeTimeout: HANDSHAKE_TIMEOUT_MS });
      } catch (e) {
        const d = Math.min(backoff, 30000); backoff = Math.min(backoff * 2, 30000);
        console.error(`[termtether/signal] connect threw: ${String((e && e.message) || e).slice(0, 200)} — reconnecting in ${d}ms`);
        setTimeout(connect, d);
        return;
      }
      const disarmWatchdog = armConnectWatchdog(ws, { log: (l) => console.warn(l) });
      let hb = null;
      const beat = createRendezvousLiveness();
      const cadence = createHeartbeatCadence();
      const stopHb = () => { if (hb) { clearInterval(hb); hb = null; } };
      ws.on('pong', () => { beat.onProtocolPong(); });
      ws.on('open', () => {
        disarmWatchdog();
        backoff = 1000; console.log(`[termtether/signal] rendezvous connected (${SIGNAL_HOST})`);
        if (typeof box.onSignalConnect === 'function') {
          Promise.resolve(box.onSignalConnect()).catch(() => {});
        }
        hb = setInterval(() => {
          if (cadence.next()) {
            const t = beat.tick();
            if (t.terminate) {
              console.warn(`[termtether/signal] no keepalive answer in 30s${t.edgeOnly ? ' (edge only — the signal room no longer holds this socket)' : ''} — terminating (closes 1006)`);
              try { ws.terminate(); } catch (e) {}
              return;
            }
            try { ws.send(KEEPALIVE_REQUEST); } catch (e) {}
          }
          try { ws.ping(); } catch (e) {}
        }, HEARTBEAT_MS);
      });
      ws.on('message', async (data) => {
        const raw = data.toString();
      if (raw === KEEPALIVE_RESPONSE) { beat.onKeepaliveResponse(); return; }
      let m; try { m = JSON.parse(raw); } catch { return; }
        if (m && (m.t === 'chain-join' || m.t === 'chain-updated')) {
          if (typeof box.onChainPush === 'function') {
            try { await box.onChainPush(m); } catch { /* empty */ }
          }
          return;
        }
        if (!m || m.type !== 'offer' || !m.reqId) return;
        try {
          await assertBootstrapPin();
          let ans;
          if (OIDC_ON) {
            ans = await rtc.handleOffer(String(m.sdp || ''), Array.isArray(m.candidates) ? m.candidates : [], {
              nonce: m.nonce,
              live: liveSessions,
              ...(FWD_BASE ? { authorizeFwd: authorizeForward, fwdReport: (i) => fwdHints.report(i) } : {}),
              ...(FWD_BASE ? { fwdJars, fwdShimSri: fwdShimSri() } : {}),
              ...offerVia(m),
              fwdLabelKnown: (l) => !!FWD_BASE && fwdStore.labelKnown(l),
              authorize: (tok) => {
                const s = verifyAccessToken(tok);
                const sub = (s && authorizeSub(s.sub, s.iat)) ? s.sub : null;
                if (sub) { console.log(`[termtether/signal] ctrl-auth OK sub=${sub}`); reportOwnerVerified(s.sub); return { sub, iat: s.iat }; }
                const az = authzSnapshot(); console.warn(`[termtether/signal] ctrl-auth REJECTED (sub=${s ? s.sub : 'no-valid-oidc-token'}) — allow=${az.subs.size} active=${az.active}${az.superseded ? ' SUPERSEDED (a newer device owns this handle)' : ''}`);
                return ctrlRefusal(s);
              },
            });
          } else {
            const sess = verifySessionToken(m.session);
            if (!sess || !authorizeSub(sess.sub, sess.iat)) {
              const az = authzSnapshot();
              console.warn(`[termtether/signal] offer REJECTED (sub=${sess ? sess.sub : 'no-valid-session'}) — authz: ${dynAuthz.ok ? `${az.subs.size} sub(s), active=${az.active}` : 'never fetched'}${az.superseded ? ' SUPERSEDED (a newer device owns this handle)' : ''}${az.subs.size ? '' : ' (EMPTY allowlist)'}`);
              try { ws.send(JSON.stringify({ reqId: m.reqId, error: 'unauthorized' })); } catch (e) {}
              return;
            }
            ans = await rtc.handleOffer(String(m.sdp || ''), Array.isArray(m.candidates) ? m.candidates : [], { session: m.session, sub: sess.sub, iat: sess.iat, nonce: m.nonce, live: liveSessions });
          }
          ws.send(JSON.stringify({ type: 'answer', reqId: m.reqId, sdp: ans.sdp, candidates: ans.candidates || [], identity: ans.identity || null }));
        } catch (e) {
      if (!(e && e.logged)) console.warn(`[termtether/signal] offer FAILED reqId=${JSON.stringify(String(m.reqId ?? '').slice(0, 64))} `
        + `err=${JSON.stringify(String((e && e.message) || e).slice(0, 200))}`);
      try { ws.send(JSON.stringify({ reqId: m.reqId, error: offerErrorCode(e) })); } catch (e2) {}
    }
      });
      ws.on('close', (code, reason) => {
        stopHb(); disarmWatchdog();
        if (!shouldReconnectRendezvous(code, reason)) {
          console.log('[termtether/signal] rendezvous replaced by another box — not reconnecting');
          return;
        }
        const d = Math.min(backoff, 30000); backoff = Math.min(backoff * 2, 30000);
      console.log(`[termtether/signal] rendezvous closed code=${Number(code) || 0} `
        + `reason=${JSON.stringify(String(reason || '').slice(0, 64))} — reconnecting in ${d}ms`);
        setTimeout(connect, d);
      });
      ws.on('error', (e) => { console.error('[termtether/signal] rendezvous error:', e.message); try { ws.close(); } catch (e2) {} });
    };
    connect();
  }
}
