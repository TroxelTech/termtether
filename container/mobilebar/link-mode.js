(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttLink) return;

  const MAX_MSG = 512 * 1024;
  const MAX_ID = 999999999;
  const WIN = '[A-Za-z0-9%._*+-]{1,256}';
  const ALLOWED = [
    ['GET', /^\/__termtether\/windows$/],
    ['GET', /^\/__termtether\/notifs$/],
    ['POST', new RegExp('^/__termtether/notifs\\?op=clear&win=' + WIN + '$')],
    ['POST', new RegExp('^/__termtether/summary\\?win=' + WIN + '$')],
    ['POST', /^\/__termtether\/send$/],
    ['POST', /^\/__termtether\/win\?op=new$/],
  ];
  const allowed = (m, p) => typeof m === 'string' && typeof p === 'string' && ALLOWED.some((a) => a[0] === m && a[1].test(p));
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

  function readMsg(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > MAX_MSG) return null;
    let j;
    try { j = JSON.parse(raw); } catch (e) { return null; }
    if (!isObj(j)) return null;
    if (j.op === 'sub') return { kind: 'sub' };
    if (j.op !== 'call') return null;
    const id = typeof j.id === 'string' && /^c[1-9][0-9]{0,8}$/.test(j.id) ? j.id : '';
    if (!id || Number(id.slice(1)) > MAX_ID || !allowed(j.m, j.p)) return null;
    const send = j.p === '/__termtether/send';
    if (send ? !isObj(j.b) : j.b !== null) return null;
    return { kind: 'call', id, m: j.m, p: j.p, b: send ? j.b : null };
  }

  function failStatus(e) {
    const s = e && e.status;
    if (Number.isInteger(s) && s >= 0 && s <= 599 && !(s >= 200 && s < 300)) return s;
    return e instanceof SyntaxError ? 502 : 0;
  }
  function okMsg(id, body) {
    if (body !== null && typeof body !== 'object') return { ev: 'err', id, status: 502 };
    let s;
    try { s = JSON.stringify({ ev: 'ok', id, body }); } catch (e) { return { ev: 'err', id, status: 502 }; }
    return s.length > MAX_MSG ? { ev: 'err', id, status: 413 } : s;
  }

  const DOWN = { signin: 'auth', trust: 'auth', reconnecting: 'net', stalled: 'net', netblocked: 'net', contended: 'net', blocked: 'net' };

  const RENEW_MS = 2 * 60 * 1000;
  const PAGE_MAX_MS = 2 * 60 * 60 * 1000;
  function askLease(voiceLink) {
    if (!voiceLink || typeof voiceLink.send !== 'function') return false;
    return voiceLink.send({ type: 'bg', app: true });
  }

  function start(env) {
    const E = env || {};
    const link = E.link || window.ttLink;
    const voice = E.voice || window.__ttVoice;
    const mb = E.mb || window.__ttMultibox;
    const conn = E.conn || window.__termtetherConn;
    if (!link || typeof link.postMessage !== 'function' || !voice || typeof voice.call !== 'function') return null;
    const nonce = typeof E.nonce === 'string' ? E.nonce : window.__ttLinkNonce;
    if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) return null;
    const post = (o) => { try { link.postMessage(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) {} };
    const voiceLink = E.voiceLink || window.__ttVoiceLink;
    const term = E.term || window.__ttLinkTerm;
    const setT = E.setInterval || setInterval, clearT = E.clearInterval || clearInterval;
    const now = E.now || (() => Date.now());
    let state = '', authed = false, subbed = false;
    let renew = null, first = 0;
    const offs = [];
    const stopRenew = () => { if (renew !== null) { clearT(renew); renew = null; } };
    const onLease = (ok) => {
      if (!term || state === 'cap') return;
      try { if (ok) term.park(); else term.unpark(); } catch (e) {}
    };
    if (term && typeof term.onLease === 'function') term.onLease(onLease);
    const capped = () => first > 0 && now() - first >= PAGE_MAX_MS;
    const endCap = () => {
      if (state === 'cap') return;
      state = 'cap'; stopRenew();
      try { if (typeof term.end === 'function') term.end(); } catch (e) {}
      post({ ev: 'down', why: 'cap' });
    };
    const ask = () => {
      if (capped()) { endCap(); return; }
      if (!first) first = now();
      askLease(voiceLink);
    };
    const setUp = () => {
      if (state === 'up' || state === 'cap') return;
      if (term && capped()) { endCap(); return; }
      state = 'up'; post({ ev: 'ready', n: nonce });
      if (!term) return;
      ask();
      stopRenew();
      renew = setT(ask, RENEW_MS);
    };
    const goDown = (why) => { if (state === why || state === 'cap') return; state = why; stopRenew(); post({ ev: 'down', why }); };
    const changed = () => post({ ev: 'box-event' });

    function onCall(c) {
      if (state === 'cap') { post({ ev: 'err', id: c.id, status: 0 }); return; }
      Promise.resolve().then(() => voice.call(c.m, c.p, c.b)).then(
        (body) => post(okMsg(c.id, body === undefined ? null : body)),
        (e) => post({ ev: 'err', id: c.id, status: failStatus(e) }));
    }
    function onSub() {
      if (subbed || !mb) return;
      subbed = true;
      if (typeof mb.listenEvents === 'function') offs.push(mb.listenEvents((ev) => { if (ev && ev.what === 'event') changed(); }));
      if (typeof mb.listenAlerts === 'function') offs.push(mb.listenAlerts(changed));
    }
    const onMessage = (ev) => {
      const m = readMsg(ev && ev.data);
      if (!m) return;
      if (m.kind === 'sub') onSub();
      else onCall(m);
    };
    if (typeof link.addEventListener === 'function') link.addEventListener('message', onMessage);
    else link.onmessage = onMessage;

    Promise.resolve(voice.ready).then(() => { authed = true; setUp(); }, () => goDown('auth'));
    if (conn && typeof conn.subscribe === 'function') {
      try {
        conn.subscribe((s) => {
          const ph = s && s.phase;
          if (ph === 'connected') { if (authed) setUp(); }
          else if (DOWN[ph]) goDown(DOWN[ph]);
        });
      } catch (e) {}
    }
    return {
      state: () => state,
      stop: () => {
        stopRenew();
        if (term && typeof term.onLease === 'function') term.onLease(null);
        for (const f of offs.splice(0)) { try { if (typeof f === 'function') f(); } catch (e) {} }
        if (typeof link.removeEventListener === 'function') link.removeEventListener('message', onMessage);
        else if (link.onmessage === onMessage) link.onmessage = null;
      },
    };
  }

  window.__ttLink = { start, readMsg, failStatus, okMsg };
})();
