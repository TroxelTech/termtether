(function () {
  'use strict';

  (function stripTtydOpts() {
    try {
      const u = new URL(location.href), keep = /^(arg|ws|h|win|k|n|play|tt_share|ttice|ttapp|ttlna|loadstrip|view|vp)$/;
      let cut = 0;
      [...u.searchParams.keys()].forEach((q) => { if (!keep.test(q)) { u.searchParams.delete(q); cut = 1; } });
      if (cut) history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    } catch (e) {}
  })();

  const _K = () => window.__ttKeys || {};
  const _ttValidHandle = (...a) => _K().validHandle(...a), ttHandle = (...a) => _K().handle(...a);
  const ttBoxUrl = (...a) => _K().boxUrl(...a);
  const CHROME_SEL = '#termtetherbar,#termtethersheet,#termtethercompose,#termtethertoast,#termtethermenu,#ttshell,#ttfull,.ttfov,#ttchatnote,#tt-rekeyed,.ttloadpanel,#ttrestore,#tt-path-confirm,#ttretry,#termtetherlanhint,#ttinfotip,#ttslow,#ttslowpop,.ttsetpage,.ttfwdmodal,.ttpk';

  window.__ttTunnel.install({ cid: () => _cid, cidArgs: () => _cidArgs(), cidConflict: (c) => _cidConflict(c) });

  const _tc = window.__ttTabCid || null;
  let _cid = '';
  try { if (_tc) _cid = _tc.cid(); } catch (e) {}
  if (!_cid) _cid = ('c' + Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
  function _cidArgs() { try { return (_tc && _tc.cid() === _cid) ? _tc.instArgs() : ''; } catch (e) { return ''; } }
  function _cidConflict(c) { try { if (_tc) _tc.conflict(c); } catch (e) {} }
  function _syncCidUrl() {
    try {
      if (!_cid || !window.history || !history.replaceState) return;
      const u = new URL(location.href);
      const args = u.searchParams.getAll('arg');
      const want = 'cid:' + _cid;
      const had = args.filter((a) => a.indexOf('cid:') === 0);
      if (had.length === 1 && had[0] === want) return;
      u.searchParams.delete('arg');
      args.filter((a) => a.indexOf('cid:') !== 0).forEach((a) => u.searchParams.append('arg', a));
      u.searchParams.append('arg', want);
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    } catch (e) {}
  }
  _syncCidUrl();
  try {
    if (_tc) _tc.onChange((c) => {
      _cid = c; _syncCidUrl();
      try { console.log('[termtether/rtc] another window holds this tab id — continuing under a new one'); } catch (e) {}
    });
  } catch (e) {}
  const cidP = () => (_cid ? '&cid=' + encodeURIComponent(_cid) : '');

  let _quietLog = null;
  function quiet(e) {
    try {
      if (_quietLog === null) _quietLog = localStorage.getItem('tt_debug') === '1';
      if (_quietLog) console.debug('[termtether] quiet:', e);
    } catch (x) { _quietLog = false; }
  }

  const _tbApi = {
    CHROME_SEL, _K, _ttValidHandle, allVoices, bumpFont, closeSheet, closeTap, configQuiet, curFont, disablePush, disarmMods,
    checkNotifySub, dropPartStores, enablePush, endSelectMode, extractLinks, fmtMin, getJson, hookSheetKeyboard, imeApply, isOwnerUi, isWebLinkHit,
    kbInset, lazyFailed, loadFwdSheet, loadPart, loadPathPane, mayNotify, modBytes, moveItem, onTap, ownerOnlyEl, ownerOnlyToast, ownerUiShows, pickVoice, postBody,
    postJson, pushBlockedHere, pushEnabled, quiet, raiseKeyboardForGesture, rebuildRows, saveOrder, setMyWs,
    sheetKeep, showSettings, showSheet, summonKeyboard, telemetrySet, toast, ttBoxUrl, twoTap, updateGripBadge, viaNotify, voiceScore, winAct,
    winsErrPanel, winsLoad, writeClip, loadStripPref, loadStripState, setLoadStrip, loadStripAt, saveLoadStripAt,
    get SpeechRec() { return SpeechRec; }, get TH() { return TH; }, get _order() { return _order; },
    get _tbTheme() { return _tbTheme; }, get aiFix() { return aiFix; }, get aiModelShort() { return aiModelShort; },
    get apkDownloadUrl() { return apkDownloadUrl; }, get bootDrop() { return bootDrop; },
    get bootJson() { return bootJson; }, get boxMcpView() { return boxMcpView; },
    get browseFiles() { return browseFiles; }, get cidP() { return cidP; }, get clearFix() { return clearFix; },
    get paneAct() { return paneAct; }, get deskOn() { return deskOn; }, get dictate() { return dictate; },
    get dlUrl() { return dlUrl; }, get exitCopyThen() { return exitCopyThen; },
    get installedAppVer() { return installedAppVer; }, get isMac() { return isMac; }, get key() { return key; },
    get liveJson() { return liveJson; }, get noteSwitch() { return noteSwitch; }, get switchWindowNow() { return switchWindowNow; },
    get orderedEss() { return orderedEss; }, get orderedTmux() { return orderedTmux; },
    get refocus() { return refocus; }, get runSnippet() { return runSnippet; }, get send() { return send; },
    get sendSubmit() { return sendSubmit; }, get showAIModel() { return showAIModel; }, get termPaste() { return termPaste; },
    get showAgents() { return showAgents; }, get showBackup() { return showBackup; }, get showBoxMcp() { return showBoxMcp; },
    get showBoxSettings() { return showBoxSettings; }, get showChannels() { return showChannels; },
    get showCollab() { return showCollab; }, get showPeople() { return showPeople; }, get showFeedback() { return showFeedback; },
    get showNotifications() { return showNotifications; }, get showPane() { return showPane; },
    get showShare() { return showShare; }, get showSnippets() { return showSnippets; },
    get showTelemetry() { return showTelemetry; }, get showThemes() { return showThemes; },
    get showTmux() { return showTmux; },
    get showQuickstart() { return showQuickstart; }, get setupWindow() { return setupWindow; },
    get _qs() { return _qs; }, set _qs(v) { _qs = v; }, get _parts() { return _parts; }, get partSettingSaved() { return partSettingSaved; },
    get showVoices() { return showVoices; }, get showWindows() { return showWindows; },
    get stopRec() { return stopRec; }, get ttHandle() { return ttHandle; }, get ttXferCap() { return ttXferCap; },
    get verName() { return verName; }, get voiceLabel() { return voiceLabel; }, get withInfo() { return withInfo; },
    get wsHint() { return wsHint; },
    get _myWs() { return _myWs; }, get _openMenu() { return _openMenu; }, get _phone() { return _phone; },
    get _shell() { return _shell; }, get _store() { return _store; },
    get _altArmed() { return _altArmed; }, get _cid() { return _cid; }, get _ctrlArmed() { return _ctrlArmed; },
    get _oscHover() { return _oscHover; }, get _reserveBar() { return _reserveBar; },
    get _selectMode() { return _selectMode; }, get _snipList() { return _snipList; },
    get _voicePref() { return _voicePref; }, set _voicePref(v) { _voicePref = v; },
    get _confirmCloses() { return _confirmCloses; }, set _confirmCloses(v) { _confirmCloses = v; },
    get _ctrlVPaste() { return _ctrlVPaste; }, set _ctrlVPaste(v) { _ctrlVPaste = v; },
    get _imeOn() { return _imeOn; }, set _imeOn(v) { _imeOn = v; },
    get _showHidden() { return _showHidden; }, set _showHidden(v) { _showHidden = v; },
    get _guestNoteOff() { return _guestNoteOff; }, set _guestNoteOff(v) { _guestNoteOff = v; },
    get _recing() { return _tbShare._recing; },
    get _ttTouch() { return _ttTouch; }, get fillGlyphLabel() { return fillGlyphLabel; },
    get saveDraft() { return saveDraft; }, get showShortcuts() { return showShortcuts; },
    get showTalk() { return showTalk; },
  };

  const _winAdd = window.addEventListener.bind(window);
  window.addEventListener = (type, fn, opts) => (type === 'beforeunload' && fn && fn.name === 'bound onWindowUnload' ? undefined : _winAdd(type, fn, opts));

  const onBoxOrigin = /^sec-[0-9a-f]{32}\./.test(String(location.hostname || '').toLowerCase());
  if ('serviceWorker' in navigator) {
    try {
      navigator.serviceWorker.register('/assets/sw.js', { scope: '/' })
        .catch(() => (onBoxOrigin ? null : navigator.serviceWorker.register('/__termtether/sw.js', { scope: '/' }).catch(() => {})));
    } catch (e) {}
  }

  function urlB64ToUint8(b64) {
    const pad = '='.repeat((4 - (b64.length % 4)) % 4);
    const s = (b64 + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(s); const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }
  function framedCrossOrigin() {
    try { if (window.top === window.self) return false; return !window.top.location.href; } catch (e) { return true; }
  }
  const PUSH_FRAMED_MSG = 'Notifications are not available in this view.';
  function notifyTarget() {
    const m = /^sec-([0-9a-f]{32})\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.exec(String(location.hostname || '').toLowerCase());
    return m ? { label: m[1], origin: 'https://notify.' + m[2] } : null;
  }
  function viaNotify() { return framedCrossOrigin() && !!notifyTarget(); }
  const NOTIFY_LS = 'tt-notify-endpoint';
  function notifyEndpoint() { try { const e = localStorage.getItem(NOTIFY_LS) || ''; return /^https:\/\/[^\s]{8,2040}$/.test(e) ? e : ''; } catch (e) { return ''; } }
  function setNotifyEndpoint(e) { try { if (e) localStorage.setItem(NOTIFY_LS, e); else localStorage.removeItem(NOTIFY_LS); } catch (x) {} }
  let _notifyLive = null;
  const NOTIFY_OFF_MSG = 'Notifications are not available on this server yet.';
  function loadNotifyLive() {
    const t = notifyTarget();
    if (!t) return Promise.resolve(false);
    return _awaitCtrlReady(8000).then(() => fetch('/__termtether/notify-live', { cache: 'no-store' })).then((r) => r.json())
      .then((d) => (_notifyLive = !!d && d.live === true && d.origin === t.origin)).catch(() => (_notifyLive = false));
  }
  function pushBlockedHere() { return ('Notification' in window) && Notification.permission !== 'granted' && framedCrossOrigin() && (!notifyTarget() || _notifyLive !== true); }
  let _vapidKey = '';
  function loadVapidKey() {
    if (_vapidKey) return Promise.resolve(_vapidKey);
    return _awaitCtrlReady(8000).then(() => fetch('/__termtether/vapidPublicKey', { cache: 'no-store' })).then((r) => r.text())
      .then((k) => { k = String(k || '').trim(); if (/^[A-Za-z0-9_-]{80,100}$/.test(k)) _vapidKey = k; return _vapidKey; }).catch(() => '');
  }
  function postSubscribe(body) {
    return fetch('/__termtether/subscribe', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }
  function openNotify(op) {
    const t = notifyTarget();
    if (!t) { toast(PUSH_FRAMED_MSG, 6000); return Promise.resolve(false); }
    if (_notifyLive !== true) {
      if (op === 'off') return Promise.resolve(false);
      if (_notifyLive === false) { toast(NOTIFY_OFF_MSG, 6000); return loadNotifyLive().then(() => false); }
      return loadNotifyLive().then((live) => { toast(live ? 'Ready — tap again to enable' : NOTIFY_OFF_MSG, live ? 4000 : 6000); return false; });
    }
    if (op === 'on' && !_vapidKey) { loadVapidKey(); toast('Still connecting — try again in a moment', 4000); return Promise.resolve(false); }
    const rnd = new Uint8Array(18); crypto.getRandomValues(rnd);
    const n = btoa(String.fromCharCode.apply(null, rnd)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const notifyUrl = t.origin + '/b/' + t.label + '/#' + (op === 'on' ? 'k=' + _vapidKey : 'op=off') + '&n=' + n;
    let w = null;
    try { w = window.open(notifyUrl, '_blank'); } catch (e) {}
    if (!w) { toast('Allow pop-ups for this site, then try again', 5000); return Promise.resolve(false); }
    return new Promise((resolve) => {
      let left = 600, busy = false, helloed = false;
      const end = (v) => { if (left < 0) return; left = -1; window.removeEventListener('message', onMsg); clearInterval(tick); resolve(v); };
      const tick = setInterval(() => { let gone = true; try { gone = w.closed; } catch (e) {} if (gone || --left <= 0) end(false); }, 1000);
      async function onMsg(ev) {
        if (ev.origin !== t.origin || ev.source !== w || busy) return;
        const d = ev.data;
        if (d && d.type === 'tt-notify-hello' && d.n === n && d.op === op) {
          if (helloed) return;
          helloed = true;
          try { w.postMessage({ type: 'tt-notify-hello-ack', n: n, op: op }, t.origin); } catch (e) {}
          return;
        }
        if (!d || d.type !== 'tt-notify' || d.n !== n || d.op !== op) return;
        if (op === 'off') return end(true);
        if (d.error) { if (d.error === 'denied') toast('Notifications are blocked for ' + t.origin.slice(8) + ' in site settings', 5000); return; }
        if (!d.sub || typeof d.sub !== 'object') return;
        busy = true;
        let status = 0;
        try { status = (await postSubscribe({ endpoint: d.sub.endpoint, expirationTime: d.sub.expirationTime, keys: d.sub.keys, via: 'notify' })).status; } catch (e) {}
        busy = false;
        const ok = status === 200;
        try { w.postMessage({ type: 'tt-notify-ack', n: n, ok: ok, status: status }, t.origin); } catch (e) {}
        if (ok) { setNotifyEndpoint(String(d.sub.endpoint || '')); toast('Notifications on ✓'); end(true); } else if (status === 403) { toast('This share does not include notifications'); end(false); } else toast('Enable failed');
      }
      window.addEventListener('message', onMsg);
    });
  }
  function disablePush() {
    const e = notifyEndpoint();
    const p = openNotify('off');
    setNotifyEndpoint('');
    const gone = e ? postSubscribe({ remove: e }).catch(() => null) : Promise.resolve(null);
    toast('Notifications off on this device');
    return Promise.all([p, gone]).then(() => true);
  }
  function checkNotifySub() {
    const e = notifyEndpoint();
    if (!e) return Promise.resolve(false);
    return _awaitCtrlReady(8000).then(() => postSubscribe({ status: e })).then((r) => {
      return r.json().then((d) => {
        if (r && r.status === 403) {
          if (d && d.code === 'owner-only') { setNotifyEndpoint(''); return false; }
          return !!notifyEndpoint();
        }
        if (d && d.on === false) { setNotifyEndpoint(''); return false; }
        return !!notifyEndpoint();
      });
    }).catch(() => !!notifyEndpoint());
  }
  async function enablePush(interactive) {
    try {
      if (viaNotify()) { if (interactive) await openNotify('on'); else await checkNotifySub(); return; }
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) { if (interactive) toast('Push not supported'); return; }
      let perm = Notification.permission;
      if (perm === 'default' && interactive) perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        if (interactive) {
          if (framedCrossOrigin()) toast(PUSH_FRAMED_MSG, 6000);
          else toast(perm === 'denied' ? 'Blocked in site settings' : 'Not enabled', 4000);
        }
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      await _awaitCtrlReady(8000);
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const kr = await fetch('/__termtether/vapidPublicKey', { cache: 'no-store' });
        if (!kr.ok) throw new Error('http ' + kr.status);
        const key = (await kr.text()).trim();
        if (!key) { if (interactive) toast('Push not configured'); return; }
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(key) });
      }
      const sr = await fetch('/__termtether/subscribe', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub) });
      if (sr.status === 403) { if (interactive) toast('This share does not include notifications'); return; }
      if (!sr.ok) { if (interactive) toast('Enable failed'); return; }
      if (interactive) toast('Notifications on ✓');
    } catch (e) { if (interactive) toast('Enable failed'); }
  }
  setTimeout(() => {
    try {
      if (viaNotify()) { loadNotifyLive(); whenRole((o) => { if (o || mayNotify()) { loadVapidKey(); enablePush(false); } else checkNotifySub(); }); }
      else if (('Notification' in window) && Notification.permission === 'granted') whenRole((o) => { if (o || mayNotify()) enablePush(false); });
    } catch (e) {}
  }, 1500);
  function pushEnabled() { if (viaNotify()) return !!notifyEndpoint(); return ('Notification' in window) && Notification.permission === 'granted'; }
  function fmtMin(m) { return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
  function configQuiet(itemEl) {
    getJson('/__termtether/quiet').then((c) => {
      const on = c && c.enabled;
      const setOff = () => postBody('/__termtether/quiet', { enabled: false }).then(() => { if (itemEl) itemEl.textContent = '🌙 Quiet hours: off'; toast('Quiet hours off'); }).catch(() => toast('Failed'));
      const s = prompt('QUIET HOURS — every day, mute routine "finished" pings during a window.\n(Permission requests still alert; Mute silences everything.)\n\nStart time (HH:MM, 24-hour) — or "off" to disable:', on ? fmtMin(c.start) : '22:00');
      if (s == null) return;
      if (/^\s*off\s*$/i.test(s)) return setOff();
      const sm = s.match(/^\s*(\d{1,2}):(\d{2})\s*$/);
      if (!sm || +sm[1] > 23 || +sm[2] > 59) { toast('Use HH:MM, e.g. 22:00'); return; }
      const e = prompt('End time (HH:MM, 24-hour) — when routine pings resume:', on ? fmtMin(c.end) : '07:00');
      if (e == null) return;
      const em = e.match(/^\s*(\d{1,2}):(\d{2})\s*$/);
      if (!em || +em[1] > 23 || +em[2] > 59) { toast('Use HH:MM, e.g. 07:00'); return; }
      const start = +sm[1] * 60 + +sm[2], end = +em[1] * 60 + +em[2];
      postBody('/__termtether/quiet', { enabled: true, start: start, end: end, tz: new Date().getTimezoneOffset() })
        .then(() => { if (itemEl) itemEl.textContent = '🌙 Quiet: daily ' + fmtMin(start) + '–' + fmtMin(end); toast('Quiet hours set'); }).catch(() => toast('Failed'));
    }).catch(() => toast('Quiet config failed'));
  }

  function _ttIsTapGesture(start, end) {
    const TAP_SLOP = 12;
    const TAP_MS = 300;
    if (!start || !end) return false;
    if ((start.touches || 1) > 1 || (end.touches || 1) > 1) return false;
    const num = (v) => (typeof v === 'number' && isFinite(v)) ? v : null;
    const sx = num(start.x), sy = num(start.y), ex = num(end.x), ey = num(end.y);
    const st = num(start.t), et = num(end.t);
    if (sx === null || sy === null || ex === null || ey === null || st === null || et === null) return false;
    const dt = et - st;
    if (dt < 0 || dt > TAP_MS) return false;
    const dx = ex - sx, dy = ey - sy;
    return (dx * dx + dy * dy) <= TAP_SLOP * TAP_SLOP;
  }

  (function hookTapReconnect() {
    let down = null;
    let muteClickUntil = 0;
    const CLICK_MUTE_MS = 700;
    document.addEventListener('touchstart', (e) => {
      const n = (e.touches && e.touches.length) || 1;
      if (n > 1) { if (down) down.touches = n; return; }
      const t = (e.touches && e.touches[0]) || null;
      down = t ? { x: t.clientX, y: t.clientY, t: Date.now(), touches: 1 } : null;
    }, { capture: true, passive: true });
    const reconnect = (e) => {
      if (!window.__termtetherDown) return;
      try { if (window.__ttContention && window.__ttContention.isHeld()) return; } catch (e2) {}
      const t = e.target;
      if (t && t.closest && t.closest(CHROME_SEL)) return;
      if (e.type === 'touchend') {
        const ct = (e.changedTouches && e.changedTouches[0]) || null;
        const up = ct ? { x: ct.clientX, y: ct.clientY, t: Date.now(), touches: 1 } : null;
        const tap = _ttIsTapGesture(down, up);
        down = null;
        if (!tap) { muteClickUntil = Date.now() + CLICK_MUTE_MS; return; }
      } else if (Date.now() < muteClickUntil) { muteClickUntil = 0; return; }
      e.preventDefault(); e.stopPropagation();
      window.__termtetherDown = false;
      try { if (window.__termtetherRetryNow && window.__termtetherRetryNow()) return; } catch (e2) {}
      try { if (window.__termtetherMarkWakeReload) window.__termtetherMarkWakeReload(); } catch (e2) {}
      try { location.reload(); } catch (e2) {}
    };
    document.addEventListener('touchend', reconnect, true);
    document.addEventListener('click', reconnect, true);
  })();

  (function hookAutoReconnect() {
    const dead = () => { const ws = window.__termtetherSock; return window.__termtetherDown || !ws || ws.readyState > 1; };
    const tryReconnect = () => {
      try { if (window.__ttContention && window.__ttContention.isHeld()) return; } catch (e) {}
      try { if (window.__termtetherRetryNow && window.__termtetherRetryNow()) return; } catch (e) {}
      if (dead()) {
        window.__termtetherDown = false;
        try { if (window.__termtetherMarkWakeReload) window.__termtetherMarkWakeReload(); } catch (e) {}
        try { location.reload(); } catch (e) {}
      }
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(tryReconnect, 800); });
    window.addEventListener('online', () => setTimeout(tryReconnect, 800));
    window.addEventListener('pageshow', (e) => { if (e.persisted) setTimeout(tryReconnect, 800); });
  })();

  const WORD = 'termtether';
  const MATRIX = '01∆<>|/\\*+=×';
  const SIM = { t: 't7+†τ‡', e: 'e3ϵєëē', r: 'rяřгɾ', m: 'mⅿмₘɱ', h: 'hħнĥ4' };
  function renderGrip(s) {
    const g = document.querySelector('#termtetherbar .c7grip'); if (!g) return;
    const intensity = s.connecting ? 0.5 : (s.connected ? 0.05 : 0);
    const sg = s.glyph || MATRIX[Math.floor(Math.random() * MATRIX.length)];
    let word = ''; for (let i = 0; i < WORD.length; i++) word += scrambleChar(WORD[i], intensity);
    const wc = s.connected ? 'var(--ttgreen)' : (s.connecting ? 'var(--ttsoft)' : 'var(--ttmute)');
    g.style.color = '';
    g.style.setProperty('--c7conn', s.connecting ? (gripRetry(s) ? CONN_RETRY : CONN_AMBER) : wc);
    let w = g.querySelector('.c7wmw');
    if (!w) {
      g.innerHTML = '';
      w = document.createElement('span'); w.className = 'c7wmw'; g.appendChild(w);
      _gripConnKey = null;
    }
    w.innerHTML = '<span class="c7wm" style="color:' + wc + '">' + word + '</span> <span class="c7wmst" style="color:' + s.glyphColor + '">' + sg + '</span>';
    g.title = s.title;
    paintGripConn(g, s);
  }
  const CONN_AMBER = '#e0b24d';
  const CONN_RETRY = 'var(--ttretry,#c58af9)';
  function gripRetry(s) { return !!s && (s.phase === 'reconnecting' || s.phase === 'stalled'); }
  let _gripConnKey = null;
  function gripConnState(s) {
    if (!s || !s.connecting) return { key: '', text: '' };
    const text = s.title || '';
    return { key: (s.phase || 'connecting') + '\u0000' + text, text };
  }
  function paintGripConn(g, s) {
    const next = gripConnState(s);
    if (next.key === _gripConnKey) return false;
    _gripConnKey = next.key;
    let c = g.querySelector('.c7connst');
    if (!next.key) {
      if (c && c.remove) c.remove();
      g.classList.remove('c7conning');
      g.classList.remove('c7retry');
      return true;
    }
    if (!c) { c = document.createElement('span'); c.className = 'c7connst'; g.appendChild(c); }
    c.textContent = next.text;
    c.title = next.text;
    g.classList.add('c7conning');
    g.classList.toggle('c7retry', gripRetry(s));
    return true;
  }
  function scrambleChar(ch, intensity) {
    const pool = SIM[ch]; if (!pool) return ch;
    return (Math.random() < intensity) ? pool[Math.floor(Math.random() * pool.length)] : ch;
  }

  const sendableSock = (ws) => {
    if (!ws || ws.readyState !== 1) return false;
    try { if (typeof ws.ttSendable === 'function') return !!ws.ttSendable(); } catch (e) {}
    return true;
  };
  let _barLocked = null;
  let _sendFailToasted = false;
  let _everSendable = false;
  let _lockPoll = 0;
  let _lockWatched = null;
  let _lastConnTitle = '';
  const lockCopy = () => _lastConnTitle || 'Link lost';
  function barLockState(ws, everSendable, linkUp) {
    const ok = sendableSock(ws);
    return { sendable: ok, locked: !ok && !linkUp && !!everSendable };
  }
  function paintBarLock(bar, locked, text) {
    if (!bar) return false;
    if (locked === _barLocked) return false;
    _barLocked = locked;
    let s = bar.querySelector('.c7lockst');
    if (!locked) {
      bar.classList.remove('c7locked');
      if (s && s.remove) s.remove();
      return true;
    }
    if (!s) { s = document.createElement('div'); s.className = 'c7lockst'; s.setAttribute('role', 'status'); bar.appendChild(s); }
    s.textContent = '🔒 ' + text + ' — taps are not reaching the terminal';
    bar.classList.add('c7locked');
    return true;
  }
  const LOCK_POLL_MS = 1000;
  function lockPollWanted(locked, armed) {
    if (locked && !armed) return 'arm';
    if (!locked && armed) return 'disarm';
    return '';
  }
  let _gaveUp = false, _relink = () => {};
  function refreshBarLock() {
    const ws = window.__termtetherSock;
    const ui = window.__ttUiTerm, rest = !!(ui && ui.parked());
    const st = barLockState(ws, _everSendable, rest && ui.linkUp());
    if (st.sendable) { _everSendable = true; _sendFailToasted = false; }
    const calm = st.locked && !_gaveUp && document.documentElement.classList.contains('tt-full');
    _relink(calm);
    const changed = paintBarLock(document.getElementById('termtetherbar'), st.locked && !calm, lockCopy());
    if (changed) { try { if (_reserveBar) _reserveBar(); } catch (e) {} }
    if (ws && ws !== _lockWatched && typeof ws.addEventListener === 'function') {
      _lockWatched = ws;
      try { ws.addEventListener('close', () => refreshBarLock()); } catch (e) {}
    }
    const want = lockPollWanted(st.locked || rest, !!_lockPoll);
    if (want === 'arm') _lockPoll = setInterval(refreshBarLock, LOCK_POLL_MS);
    else if (want === 'disarm') { clearInterval(_lockPoll); _lockPoll = 0; }
    return changed;
  }
  function onConnSnapshot(s) {
    _lastConnTitle = (s && !s.connected && s.title) ? s.title : '';
    _gaveUp = !!s && !s.connected && !s.connecting;
    refreshBarLock();
  }
  function noteSendFailed() {
    refreshBarLock();
    if (_sendFailToasted) return;
    _sendFailToasted = true;
    toast(lockCopy() + ' — that tap did not reach the terminal', 2600);
  }

  try { window.__ttBarHost = { kbDown: (...a) => ttKbDownBurst(...a), reserveBar: (...a) => (_reserveBar ? _reserveBar(...a) : undefined), foldHeld: (v) => { const b = document.getElementById('termtetherbar'); return !!(b && b._foldHeld && b._foldHeld(v)); } }; } catch (e) {}

  (function hookGrip() {
    let n = 0;
    const bind = () => {
      const c = window.__termtetherConn;
      if (c && c.subscribe) { c.subscribe(renderGrip); c.subscribe(onConnSnapshot); return true; }
      return false;
    };
    if (bind()) return;
    const id = setInterval(() => { if (bind() || ++n > 100) clearInterval(id); }, 50);
  })();


  function isEditable(el) {
    if (!el || !el.closest) return false;
    if (el.closest('.xterm')) return false;
    return !!el.closest('textarea,input,[contenteditable=""],[contenteditable="true"]');
  }
  function isWebLinkHit(hit) {
    if (!hit) return false;
    if (hit.url) return /^https?:\/\//i.test(hit.url);
    const s = String(hit.text || ''), i = (hit.col || 1) - 1;
    const md = /\[[^\]]*\]\(((?:https?:\/\/|www\.)[^)\s]*)$/.exec(s);
    if (md && i >= md.index) return true;
    let a = i, b = i;
    while (a > 0 && s[a - 1] !== ' ') a--;
    while (b < s.length - 1 && s[b + 1] !== ' ') b++;
    return /(?:https?:\/\/|www\.)/i.test(s.slice(a, b + 1));
  }
  function swallowRightMouse(e) {
    if (e.button !== 2) return;
    if (e.shiftKey) return;
    if (isEditable(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  }
  let _openMenu = null;
  function hookContextMenu() {
    const inChrome = (el) => !!(el && el.closest && el.closest(CHROME_SEL));
    const getMenu = () => document.getElementById('termtethermenu');
    const buttons = (m) => Array.prototype.slice.call((m && m.children) || []).map((c) => c._ttMain || c).filter((b) => b._ttLabel && !b.disabled);
    function closeContextMenu() {
      const m = getMenu();
      if (m) m.remove();
    }
    function newWindowHere() {
      const ws = _myWs;
      winAct('new', '', wsHint('s'), true).then((r) => {
        closeSheet(); refocus();
        if (r && r.error === 'no-such-workspace' && !_wsClient) r = { retry: true };
        if (r && r.target) switchWindowNow(r.target, () => setMyWs(ws));
        else toast(r && r.error === 'no-such-workspace' ? 'That workspace was closed' : r && r.retry ? 'Still connecting: try again' : 'Could not create window');
      });
    }
    function activate(btn) {
      if (btn._ttConfirm && !btn._ttArmed) {
        btn._ttArmed = true;
        btn._ttLabel.textContent = btn._ttConfirm;
        btn.classList.add('ttmarmed');
        try { btn.focus(); } catch (err) {}
        return;
      }
      const fn = btn._ttAct;
      closeContextMenu();
      fn();
    }
    let byKey = false;
    document.addEventListener('pointerdown', () => { byKey = false; }, true);
    document.addEventListener('keydown', () => { byKey = true; const m = getMenu(); if (m) m.classList.remove('ttmptr'); }, true);
    const RO_ROWS = ['Copy', 'Copy link', 'Open link', 'Settings', 'Open in new window', 'Open in new tab'];
    const roRows = (items) => {
      let ro = false; try { ro = _ro; } catch (err) {}
      return ro ? items.filter((it) => !it || RO_ROWS.indexOf(it[0]) >= 0) : items;
    };
    function openMenu(x, y, items, opts) {
      closeContextMenu();
      items = items || [];
      if (opts && opts.boxRows) items = roRows(items);
      if (!items.some(Boolean)) return;
      const D = window.__ttShellDom;
      const menu = document.createElement('div');
      menu.id = 'termtethermenu';
      if (!byKey) menu.className = 'ttmptr';
      menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Actions');
      menu.style.position = 'absolute';
      const sx = window.scrollX || window.pageXOffset || 0, sy = window.scrollY || window.pageYOffset || 0;
      menu.style.left = Math.max(0, x + sx) + 'px';
      menu.style.top = Math.max(0, y + sy) + 'px';
      menu.style.zIndex = '2147483647';
      const later = [];
      for (const it of D.menuRows(items)) {
        if (!it) { menu.appendChild(D.h('div', { class: 'ttmsep', attrs: { role: 'separator' } })); continue; }
        const [label, fn, confirm, opts] = it;
        const b = D.menuBtn(label, opts);
        b.setAttribute('role', 'menuitem');
        const dot = opts && opts.dot;
        if (dot) { b.title = dot; b.setAttribute('aria-label', label + ', ' + dot); b.setAttribute('data-d', dot); }
        const on = (yes) => { b.disabled = !yes; b._ttAct = yes ? fn : null; };
        on(!(opts && opts.disabled));
        if (opts && opts.when && opts.when.then) later.push(() => opts.when.then((yes) => { if (getMenu() === menu) on(!!yes); }, () => {}));
        if (confirm) b._ttConfirm = confirm;
        const sides = [].concat((opts && opts.side) || []).filter((sd) => sd && typeof sd.fn === 'function');
        if (sides.length) {
          b._ttSideBtns = sides.map((side, i) => {
            const sb = document.createElement('button');
            sb.type = 'button';
            sb.className = 'ttmside';
            let ic = null;
            if (side.icon) { try { ic = D.icon(side.icon); } catch (err) { ic = null; } }
            if (ic) sb.appendChild(ic); else sb.textContent = '\u29C9';
            if (sb.setAttribute) { sb.setAttribute('aria-label', side.label); sb.setAttribute('title', side.label); }
            sb._ttAct = side.fn;
            sb._ttMainBtn = b;
            sb._ttSideIdx = i;
            return sb;
          });
          b.className = (b.className ? b.className + ' ' : '') + 'ttmmain';
          const row = document.createElement('div');
          row.className = 'ttmrow';
          row._ttMain = b;
          row.appendChild(b);
          b._ttSideBtns.forEach((sb) => row.appendChild(sb));
          menu.appendChild(row);
        } else menu.appendChild(b);
      }
      (document.body || document.documentElement).appendChild(menu);
      later.forEach((f) => f());
      try {
        if (menu.getBoundingClientRect) {
          const r = menu.getBoundingClientRect();
          const de = document.documentElement || {};
          const vw = Math.min(window.innerWidth || Infinity, de.clientWidth || Infinity) || 0;
          const vh = Math.min(window.innerHeight || Infinity, de.clientHeight || Infinity) || 0;
          if (vw && r.right > vw) menu.style.left = Math.max(0, (x + sx) - (r.right - vw) - 4) + 'px';
          if (vh && r.bottom > vh) menu.style.top = Math.max(0, (y + sy) - (r.bottom - vh) - 4) + 'px';
        }
      } catch (err) {}
      try { buttons(menu)[0].focus(); } catch (err) {}
    }
    _openMenu = openMenu;
    function showContextMenu(e) {
      const x = (e && e.clientX) || 0, y = (e && e.clientY) || 0;
      const arrange = paneLayoutItems(x, y);
      const items = [
        ['Copy', () => copySelection()],
        ['Paste', () => pasteClipboard()],
        null,
        ['Split right', () => { closeSheet(); paneAct('split-h'); }],
        ['Split down', () => { closeSheet(); paneAct('split-v'); }],
        ['Maximize pane', () => { closeSheet(); paneAct('zoom'); }],
        ['Switch pane', () => { closeSheet(); paneAct('next'); }, null, arrange[0][3]],
        null,
        ...arrange,
        null,
        ['New window', () => newWindowHere()],
        ['Break out to new window', () => breakPaneOut()],
        null,
        ['Nav', () => showWindows()],
        ['Snippets', () => showSnippets()],
        ['Files', () => browseFiles('')],
        ['Settings', () => showSettings()],
        ['Close pane', () => { closeSheet(); paneAct('kill'); }, confirmCloses() ? 'Close pane — confirm?' : undefined],
      ];
      let hit = null;
      if (!inChrome(e && e.target)) { try { hit = linkHitAt(x, y); } catch (err) {} }
      items.unshift(null);
      if (isWebLinkHit(hit) && hit.url) items.unshift(['Copy link', () => { writeClip(hit.url); toast('Link copied'); }]);
      if (isWebLinkHit(hit)) items.unshift(['Open link', () => openLinkHit(hit)]);
      let ph = null;
      if (!inChrome(e && e.target) && _paths) { try { ph = _paths.hitAt(x, y); } catch (err) {} }
      if (ph) items.unshift(..._paths.menuItems(ph));
      openMenu(x, y, items, { boxRows: true });
    }
    document.addEventListener('mousedown', swallowRightMouse, true);
    document.addEventListener('contextmenu', (e) => {
      if (e.shiftKey) return;
      if (isEditable(e.target)) { closeContextMenu(); return; }
      try { window.__ttCtxMenuAt = Date.now(); } catch (e) {}
      dropKeyboard();
      if (e.target && e.target.closest && e.target.closest('.ttui')) { e.preventDefault(); closeContextMenu(); return; }
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e);
    }, true);
    document.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const menu = getMenu();
      if (!menu) return;
      const t = e.target;
      const btn = t && t.closest && t.closest('button');
      if (btn && menu.contains(btn) && btn._ttAct) {
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        if (!btn._ttConfirm || btn._ttArmed) {
          const eat = (ev) => { ev.preventDefault(); ev.stopPropagation(); document.removeEventListener('click', eat, true); };
          document.addEventListener('click', eat, true);
          setTimeout(() => document.removeEventListener('click', eat, true), 600);
        }
        activate(btn);
        return;
      }
      if (t && menu.contains(t)) { e.preventDefault(); e.stopPropagation(); return; }
      closeContextMenu();
    }, true);
    document.addEventListener('keydown', (e) => {
      const menu = getMenu();
      if (!menu) return;
      const list = buttons(menu);
      const act = document.activeElement;
      const onSide = !!(act && act._ttMainBtn && menu.contains(act));
      const at = list.indexOf(onSide ? act._ttMainBtn : act);
      if (e.key === 'Escape') {
        closeContextMenu(); refocus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const n = list.length, step = e.key === 'ArrowDown' ? 1 : -1;
        const next = at < 0 ? (step > 0 ? 0 : n - 1) : (at + step + n) % n;
        try { list[next].focus(); } catch (err) {}
      } else if (e.key === 'ArrowRight' && at >= 0 && list[at]._ttSideBtns) {
        const nx = list[at]._ttSideBtns[onSide ? act._ttSideIdx + 1 : 0];
        if (nx) try { nx.focus(); } catch (err) {}
      } else if (e.key === 'ArrowLeft' && onSide) {
        try { (act._ttSideIdx > 0 ? act._ttMainBtn._ttSideBtns[act._ttSideIdx - 1] : act._ttMainBtn).focus(); } catch (err) {}
      } else if ((e.key === 'Enter' || e.key === ' ') && onSide) {
        activate(act);
      } else if ((e.key === 'Enter' || e.key === ' ') && at >= 0) {
        activate(list[at]);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    const away = (e) => {
      const menu = getMenu();
      if (menu && !(e && e.target && menu.contains(e.target))) closeContextMenu();
    };
    document.addEventListener('wheel', away, { capture: true, passive: true });
    document.addEventListener('touchstart', away, { capture: true, passive: true });
    window.addEventListener('resize', closeContextMenu);
    window.addEventListener('blur', closeContextMenu);
  }
  hookContextMenu();

  const ENC = new TextEncoder();
  let _imeOwn = false;
  const send = (seq) => {
    try { if (_ro) return false; } catch (e) {}
    try { if (window.__ttTermHidden && window.__ttTermHidden()) return false; } catch (e) {}
    if (!_imeOwn && window.__ttIme) { try { window.__ttIme.external(seq); } catch (e) {} }
    const ws = window.__termtetherSock;
    if (!sendableSock(ws)) { noteSendFailed(); try { window.__ttRetry.drop('0' + seq); } catch (e) {} return false; }
    if (ws.send(ENC.encode('0' + seq)) === false) { noteSendFailed(); return false; }
    if (_barLocked !== false) refreshBarLock();
    return true;
  };
  const key = (s) => send(s);
  const inputSheetOpen = () => { try { const m = window.__ttInputSheet; return !!(m && m.isOpen && m.isOpen()); } catch (e) { return false; } };
  const refocus = () => { if (window.__ttConnecting || inputSheetOpen()) return; try { (document.querySelector('.xterm-helper-textarea') || document.querySelector('textarea') || {}).focus(); } catch (e) {} };
  (function hookRefocusGuard() {
    let armedUntil = 0;
    const arm = () => { armedUntil = Date.now() + 800; };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) arm(); });
    window.addEventListener('focus', arm);
    window.addEventListener('pageshow', arm);
    const guard = (e) => {
      if (Date.now() > armedUntil) return;
      const t = e.target;
      if (t && t.closest && t.closest(CHROME_SEL)) return;
      armedUntil = 0;
      e.preventDefault(); e.stopPropagation();
      refocus();
    };
    ['mousedown', 'click', 'touchend'].forEach((ev) => document.addEventListener(ev, guard, true));
  })();
  const exitCopyThen = (fn) => { try { fetch('/__termtether/exitcopy', { method: 'POST', cache: 'no-store' }).then(fn, fn); } catch (e) { fn(); } };
  const sendSubmit = (v, done) => { exitCopyThen(() => {
    const ok = key('\x1b[200~' + v + '\x1b[201~');
    if (ok) setTimeout(() => key('\r'), 200);
    if (done) done(ok);
  }); };
  try { window.__ttVoiceCall.s = sendSubmit; } catch (e) {}

  let _reserveBar = null;
  let _deskKeys = false, _toggleDeskKeys = null;
  let _shell = null;
  let _phone = null;
  let _linkSeq = 0;
  let _store = null;
  const deskOn = () => !!(_shell && _shell.desk());
  let _notifCount = 0, _gripBadge = null;
  const isMac = /Mac|iP(hone|ad|od)/.test((navigator.platform || navigator.userAgent || ''));
  let _ctrlVPaste = (() => { try { return localStorage.getItem('termtetherCtrlVPaste') === '1'; } catch (e) { return false; } })();
  let _confirmCloses = (() => { try { return localStorage.getItem('termtetherConfirmCloses') === '1'; } catch (e) { return false; } })();
  let _guestNoteOff = false;
  function confirmCloses() { return _confirmCloses; }
  function closeTap(btn, armedLabel, hint, doIt) {
    if (confirmCloses()) twoTap(btn, armedLabel, hint, doIt); else onTap(btn, doIt);
  }
  function pasteHint() { return isMac ? '⌘V to paste' : (_ctrlVPaste ? 'Ctrl+V to paste' : 'middle-click or Ctrl+Shift+V to paste'); }
  let lastClip = '';
  function writeClip(text) { try { if (text && navigator.clipboard) return navigator.clipboard.writeText(text).catch(() => {}); } catch (e) {} }
  function copySelection() {
    let s = ''; try { s = (window.term && window.term.getSelection && window.term.getSelection()) || ''; } catch (e) {}
    const text = s || lastClip;
    if (text) { writeClip(text); toast('Copied to clipboard'); } else { toast('Nothing selected'); }
  }
  function termPaste(text) {
    if (!text) return false;
    try { if (window.__ttTermHidden && window.__ttTermHidden()) return false; } catch (e) {}
    const t = window.term;
    if (t && t.paste) { try { t.paste(text); return true; } catch (e) {} }
    return key(text);
  }
  function pasteClipboard() { try { if (navigator.clipboard && navigator.clipboard.readText) navigator.clipboard.readText().then((t) => { termPaste(t); }).catch(() => {}); } catch (e) {} }
  let _selectMode = false, _selectBtn = null;
  function setSelectBtn(on) { if (_selectBtn) _selectBtn.classList.toggle('c7arm', !!on); }
  function endSelectMode() { _selectMode = false; setSelectBtn(false); }
  function toggleSelectMode(b) {
    if (b) _selectBtn = b;
    _selectMode = !_selectMode; setSelectBtn(_selectMode);
    toast(_selectMode ? 'Select: drag over text to copy' : 'Select off');
  }
  let _shiftArmed = false, _shiftBtn = null;
  function setShiftBtn(on) { if (_shiftBtn) _shiftBtn.classList.toggle('c7arm', !!on); }
  function toggleShift(b) { if (b) _shiftBtn = b; _shiftArmed = !_shiftArmed; setShiftBtn(_shiftArmed); toast(_shiftArmed ? 'Shift armed — next arrow/Tab is shifted' : 'Shift off'); }
  const skey = (normal, shifted) => { if (_shiftArmed) { key(shifted); _shiftArmed = false; setShiftBtn(false); } else key(normal); };
  let _ctrlArmed = false, _ctrlBtn = null, _altArmed = false, _altBtn = null;
  const setModBtn = (b, on) => { if (b) b.classList.toggle('c7arm', !!on); };
  function disarmMods() { _ctrlArmed = false; _altArmed = false; setModBtn(_ctrlBtn, false); setModBtn(_altBtn, false); }
  function toggleCtrl(b) {
    if (b) _ctrlBtn = b;
    _ctrlArmed = !_ctrlArmed; setModBtn(_ctrlBtn, _ctrlArmed);
    if (_ctrlArmed) raiseKeyboardForGesture();
    toast(_ctrlArmed ? 'Ctrl armed — next key you type is Ctrl+that' : 'Ctrl off');
  }
  function toggleAlt(b) {
    if (b) _altBtn = b;
    _altArmed = !_altArmed; setModBtn(_altBtn, _altArmed);
    if (_altArmed) raiseKeyboardForGesture();
    toast(_altArmed ? 'Alt armed — next key you type is Alt+that' : 'Alt off');
  }
  function modChar(e) {
    if (!e) return null;
    if (typeof e.data === 'string' && e.data.length === 1) return e.data;
    const k = e.key;
    return (typeof k === 'string' && k.length === 1) ? k : null;
  }
  function modBytes(e, ctrlArmed, altArmed) {
    if (!ctrlArmed && !altArmed) return null;
    const k = modChar(e);
    if (!k) return null;
    let out = k;
    if (ctrlArmed) {
      const c = k.toLowerCase().charCodeAt(0);
      if (c >= 97 && c <= 122) out = String.fromCharCode(c - 96);
      else if (c >= 63 && c <= 95) out = String.fromCharCode(c & 0x1f);
      else return null;
    }
    if (altArmed) out = '\x1b' + out;
    return out;
  }
  (function hookMiddlePaste() {
    const inTerm = (el) => el && el.closest && el.closest('#terminal-container,.xterm,.terminal');
    const eat = (e) => { if (e.button === 1 && inTerm(e.target)) { e.preventDefault(); e.stopPropagation(); } };
    const pasteOnce = (text) => { termPaste(text); };
    document.addEventListener('mousedown', eat, true);
    document.addEventListener('mouseup', eat, true);
    document.addEventListener('auxclick', (e) => {
      if (e.button !== 1 || !inTerm(e.target)) return;
      e.preventDefault(); e.stopPropagation();
      let sel = ''; try { sel = (window.term && window.term.getSelection && window.term.getSelection()) || ''; } catch (x) {}
      if (sel) { pasteOnce(sel); return; }
      try { if (navigator.clipboard && navigator.clipboard.readText) navigator.clipboard.readText().then(pasteOnce).catch(() => {}); } catch (x) {}
    }, true);
  })();

  (function hookCtrlVPaste() {
    if (isMac) return;
    let n = 0;
    const id = setInterval(() => {
      const t = window.term;
      if (t && t.attachCustomKeyEventHandler) {
        clearInterval(id);
        t.attachCustomKeyEventHandler((e) => {
          if (e.type === 'keydown' && _ctrlVPaste && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'v' || e.key === 'V')) {
            e.preventDefault();
            try { if (navigator.clipboard && navigator.clipboard.readText) navigator.clipboard.readText().then((txt) => { termPaste(txt); }).catch(() => {}); } catch (x) {}
            return false;
          }
          return true;
        });
      } else if (++n > 100) clearInterval(id);
    }, 100);
  })();
  function _awaitCtrlReady(ms) {
    if (!window.__TT_RTC) return Promise.resolve();
    const p = window.__ttCtrlReady || Promise.resolve();
    return Promise.race([p, new Promise((r) => setTimeout(r, ms || 8000))]);
  }
  const OWNER_ONLY_UI = ['share', 'signOutAll', 'boxSettings', 'updates', 'notifs', 'telemetry', 'feedback', 'aiModel', 'aiFix', 'aiRead', 'collab', 'agents', 'channels', 'boxMcp', 'agentUsage', 'loadStrip', 'partSettings'];
  function roleIsOwner(d) {
    return !!d && typeof d === 'object' && d.ok === true && d.isOwner === true;
  }
  let _role = 'standard', _ro = false;
  const MANAGER_UI = ['share', 'boxSettings', 'updates'], RO_HIDE = ['forwards'], ROLES = ['owner', 'co-owner', 'standard', 'read-only'];
  function uiRole(d) {
    if (roleIsOwner(d)) return 'owner';
    if (!d || typeof d !== 'object' || d.ok !== true) return 'read-only';
    return !('role' in d) ? 'standard' : ROLES.indexOf(d.role) > 0 ? d.role : 'read-only';
  }
  function ownerUiShows(key, isOwner) {
    if (_ro && RO_HIDE.indexOf(key) >= 0) return false;
    return OWNER_ONLY_UI.indexOf(key) < 0 || isOwner === true || (_role === 'co-owner' && MANAGER_UI.indexOf(key) >= 0);
  }
  let _isOwner = false, _mayNotify = false;
  const _roleSubs = new Set();
  function isOwnerUi() { return _isOwner === true; }
  function mayNotify() { return _mayNotify === true; }
  function onRoleChange(fn) { _roleSubs.add(fn); return () => { _roleSubs.delete(fn); }; }
  function ownerOnlyEl(el, key) {
    try { el.setAttribute('data-ttowner', key); el.style.display = ownerUiShows(key, _isOwner) ? '' : 'none'; } catch (e) {}
    return el;
  }
  function setRole(r) {
    r = r === true ? 'owner' : r === false ? 'standard' : ROLES.indexOf(r) >= 0 ? r : 'read-only';
    if (r === _role) return;
    const o = _isOwner = r === 'owner';
    _role = r; _ro = r === 'read-only';
    try { document.documentElement.classList.toggle('ttro', _ro); } catch (e) {}
    roStdin();
    try { document.querySelectorAll('[data-ttowner]').forEach((el) => { el.style.display = ownerUiShows(el.getAttribute('data-ttowner'), o) ? '' : 'none'; }); } catch (e) {}
    _roleSubs.forEach((fn) => { try { fn(o, r); } catch (e) {} });
  }
  function roStdin() {
    try { const t = window.term; if (t && t.options) { t.options.disableStdin = _ro; if (t.textarea) t.textarea.readOnly = _ro; } } catch (e) {}
  }
  let _rolePromise = null, _roleAnswered = false, _roleHeld = false;
  const _roleAnswerFns = [];
  const onRoleAnswer = (fn) => { _roleAnswerFns.push(fn); };
  const holdRole = () => { _roleHeld = true; };
  const roleHeld = () => _roleHeld;
  const _roleWait = [];
  function whenRole(fn) { loadRole().then((o) => { if (_roleAnswered) fn(o); else _roleWait.push(fn); }).catch(quiet); }
  function loadRole() {
    if (_rolePromise) return _rolePromise;
    telemetryInit();
    const tryOnce = (left) => _awaitCtrlReady(8000)
      .then(() => fetch('/__termtether/role', { cache: 'no-store' }))
      .then((r) => (r.ok ? r.json() : r.status >= 500 ? null : r.json().then((j) => (j && j.ok === false ? { ok: false, answered: true } : null))))
      .catch(() => null)
      .then((d) => {
        if (d && typeof d === 'object' && (d.ok === true || d.answered)) {
          if (typeof d.telemetryOff === 'boolean') telemetrySet(d.telemetryOff, true);
          else if (d.ok === true) telemetrySet(false, false);
          const owner = roleIsOwner(d);
          _mayNotify = owner || d.notifications === true;
          setRole(uiRole(d)); _roleAnswered = true;
          _roleHeld = false;
          _roleAnswerFns.forEach((fn) => { try { fn(_isOwner); } catch (e) {} });
          _roleWait.splice(0).forEach((fn) => { try { fn(_isOwner); } catch (e) {} });
          return _isOwner;
        }
        if (left > 0) return new Promise((r) => setTimeout(r, 3000)).then(() => tryOnce(left - 1));
        if (_roleHeld) { _rolePromise = null; return _isOwner; }
        setRole('read-only'); _mayNotify = false; _rolePromise = null; return false;
      });
    return (_rolePromise = tryOnce(3));
  }
  const askRoleAgain = () => { _rolePromise = null; return loadRole(); };
  try {
    window.addEventListener('tt-ctrl-owned', () => { if (!_rolePromise) loadRole(); });
    window.addEventListener('tt-term-open', () => setTimeout(roStdin, 0));
  } catch (e) {}
  function telemetryKey() { try { return 'tt.telemetryOff.' + (ttHandle() || '-'); } catch (e) { return 'tt.telemetryOff.-'; } }
  function telemetrySet(off, save) {
    if (save) { try { localStorage.setItem(telemetryKey(), off ? '1' : '0'); } catch (e) {} }
    try { const G = window.__ttLinkQ && window.__ttLinkQ.gate; if (G) G.setUser(off !== true); } catch (e) {}
  }
  function telemetryInit() {
    let c = null;
    try { c = localStorage.getItem(telemetryKey()); } catch (e) {}
    if (c === '0') telemetrySet(false, false);
  }
  function ownerOnlyToast() { toast('Only the owner can do that'); }
  function savePref(n) {
    try { localStorage.setItem('termtetherFont', String(n)); } catch (e) {}
  }
  function readLocalFont() { try { return parseInt(localStorage.getItem('termtetherFont') || '', 10) || 0; } catch (e) { return 0; } }
  const FONT_MIN = 8, FONT_MAX = 40;
  function setFont(n) {
    try {
      const t = window.term; if (!t) return;
      n = Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(n)));
      if (t.options) { try { t.options.fontSize = n; } catch (e) {} }
      if (typeof t.setOption === 'function') { try { t.setOption('fontSize', n); } catch (e) {} }
      savePref(n);
      if (typeof t.fit === 'function') t.fit();
    } catch (e) {}
  }
  function curFont() { return window.term ? ((window.term.options && window.term.options.fontSize) || 14) : 0; }
  function bumpFont(d) {
    try {
      const cur = curFont(); if (!cur) return 0;
      const n = Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(cur + d)));
      if (n === cur) { toast((d < 0 ? 'Smallest' : 'Largest') + ' text size (' + n + 'px)'); return n; }
      setFont(n);
      return n;
    } catch (e) { return 0; }
  }
  function initFont() {
    let n = 0;
    const id = setInterval(() => {
      const t = window.term;
      if (t && (t.options || typeof t.setOption === 'function')) {
        clearInterval(id);
        const saved = readLocalFont() || ((window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ? 18 : 14);
        setFont(saved);
      } else if (++n > 80) clearInterval(id);
    }, 100);
  }

  function readBufferText(maxLines) {
    const t = window.term; if (!t || !t.buffer || !t.buffer.active) return '';
    const buf = t.buffer.active, out = []; const start = Math.max(0, buf.length - (maxLines || 1500));
    for (let i = start; i < buf.length; i++) { const ln = buf.getLine(i); if (ln) out.push(ln.translateToString(true)); }
    return out.join('\n');
  }
  function extractLinks() {
    const re = /((?:https?:\/\/|www\.)[^\s"'`<>)\]}]+)/g; const text = readBufferText(1500);
    const seen = new Set(), urls = []; let m;
    while ((m = re.exec(text))) { const u = m[1].replace(/[.,;:!?]+$/, ''); if (!seen.has(u)) { seen.add(u); urls.push(u); } }
    return urls.reverse();
  }

  let _voicePref = ''; try { _voicePref = localStorage.getItem('termtetherVoice') || ''; } catch (e) {}
  function allVoices() { const s = window.__ttSpeak; return (s && s.allVoices) ? s.allVoices() : []; }
  function voiceScore(v) { const s = window.__ttSpeak; return (s && s.voiceScore) ? s.voiceScore(v) : 0; }
  function pickVoice() { const s = window.__ttSpeak; return (s && s.pickVoice) ? s.pickVoice() : null; }
  let _reading = false;
  function setReadBtn(state) {
    const b = document.getElementById('termtetherreadbtn'); if (!b) return;
    b.textContent = state === 'busy' ? '⏳ Reading…' : state === 'speak' ? '■ Stop' : 'Read';
    b.classList.toggle('c7busy', state === 'busy');
  }
  function speak(text, onDone) {
    const s = window.__ttSpeak;
    if (s && s.speak) { s.speak(text, onDone); return; }
    if (onDone) onDone();
  }
  function stopSpeak() { const s = window.__ttSpeak; try { if (s && s.stop) s.stop(); } catch (e) {} }
  function readClaude() {
    if (!ownerUiShows('aiRead', isOwnerUi())) return ownerOnlyToast();
    const synth = window.speechSynthesis;
    if (_reading || (synth && (synth.speaking || synth.pending))) {
      _reading = false; stopSpeak(); setReadBtn('idle'); toast('Stopped'); return;
    }
    _reading = true; setReadBtn('busy'); toast('Summarizing…');
    try { const s = window.__ttSpeak; if (s && s.prime) s.prime(); } catch (e) {}
    postJson('/__termtether/say?' + cidP()).then((d) => {
      if (!_reading) return;
      if (d && d.text) { setReadBtn('speak'); speak(d.text, () => { _reading = false; setReadBtn('idle'); }); }
      else { _reading = false; stopSpeak(); setReadBtn('idle'); toast((d && d.error) || 'Nothing to read'); }
    }).catch(() => { if (!_reading) return; _reading = false; stopSpeak(); setReadBtn('idle'); toast('Read failed'); });
  }

  let _showHidden = false; try { _showHidden = localStorage.getItem('termtetherShowHidden') === '1'; } catch (e) {}
  let _winSort = 'alerts'; try { const v = localStorage.getItem('termtetherWinSort'); if (v === 'index' || v === 'alpha') _winSort = v; } catch (e) {}

  const _tbShare = window.__ttTbParts.shareUpload(_tbApi);
  const {
    SpeechRec, apkDownloadUrl, browseFiles, dictate, dlUrl, fmtBytes, installedAppVer, pickFiles, sharePicker,
    stopRec, ttXferCap, verName, voiceKey,
  } = _tbShare;

  const TOOLS_ID = '⚒\uFE0E Tools';
  const NAV_ID = '≣ Nav';
  const TMUX = [
    ['⚙ Settings', () => showSettings(), 'settings', 'Settings', 'settings'],
    ['📎 File', () => browseFiles(''), 'files', 'Files', 'files'],
    [TOOLS_ID, () => (_phone ? _phone.sheet('tools') : showSnippets()), 'tools', 'Tools', 'tools'],
    ['◫ Pane', () => showPane(), 'pane', 'Pane', 'pane'],
    ['⌨ Type', () => showCompose(), 'type', 'Type', 'type'],
    [NAV_ID, () => showWindows(), 'sessions', 'Nav', 'sessions'],
  ];
  const ESS = [
    ['Esc', () => key('\x1b')],
    ['←', () => skey('\x1b[D', '\x1b[1;2D')],
    ['↑', () => skey('\x1b[A', '\x1b[1;2A')],
    ['↓', () => skey('\x1b[B', '\x1b[1;2B')],
    ['→', () => skey('\x1b[C', '\x1b[1;2C')],
    ['⌫', () => key('\x7f')],
    ['␣', () => key(' ')],
    ['⏎', () => key('\r')],
    ['⇧', (b) => toggleShift(b)],
    ['Ctrl', (b) => toggleCtrl(b)],
    ['Alt', (b) => toggleAlt(b)],
    ['Tab', () => skey('\t', '\x1b[Z')],
    ['Stop', () => key('\x03')],
    ['🎙', (b) => voiceKey(b)],
    ['⬚ Select', (b) => toggleSelectMode(b)],
  ];

  const _order = { tmux: null, ess: null };
  const migrateTmux = (a) => (a.includes(TOOLS_ID) ? a.filter((l) => l !== '★ Snippets') : a.map((l) => (l === '★ Snippets' ? TOOLS_ID : l))).map((l) => (l === '≣ List' ? NAV_ID : l));
  try { const l = JSON.parse(localStorage.getItem('termtetherOrder') || 'null'); if (l && typeof l === 'object') { if (Array.isArray(l.tmux)) _order.tmux = migrateTmux(l.tmux); if (Array.isArray(l.ess)) _order.ess = l.ess; } } catch (e) {}
  try { bootJson('/__termtether/prefs').then((d) => { if (d && d.order && typeof d.order === 'object') { if (Array.isArray(d.order.tmux)) _order.tmux = migrateTmux(d.order.tmux); if (Array.isArray(d.order.ess)) _order.ess = d.order.ess; try { localStorage.setItem('termtetherOrder', JSON.stringify(_order)); } catch (e) {} rebuildRows(); } }).catch(() => {}); } catch (e) {}
  function saveOrder() {
    try { localStorage.setItem('termtetherOrder', JSON.stringify(_order)); } catch (e) {}
    try { bootDrop('/__termtether/prefs'); fetch('/__termtether/prefs?order=' + encodeURIComponent(JSON.stringify(_order)), { method: 'POST', cache: 'no-store' }).catch(() => {}); } catch (e) {}
  }
  function applyOrder(items, order) {
    if (!order || !order.length) return items.slice();
    const by = new Map(items.map((it) => [it[0], it])); const out = [];
    for (const lbl of order) { const it = by.get(lbl); if (it) { out.push(it); by.delete(lbl); } }
    for (const it of items) if (by.has(it[0])) out.push(it);
    return out;
  }
  const orderedTmux = () => applyOrder(TMUX, _order.tmux).filter((t) => !_ro || t[0] === NAV_ID || t[2] === 'settings');
  const orderedEss = () => (_ro ? [] : applyOrder(ESS, _order.ess));
  function moveItem(kind, idx, dir) {
    if (_ro) return;
    const base = (kind === 'tmux' ? orderedTmux() : orderedEss()).map((it) => it[0]);
    const j = idx + dir; if (j < 0 || j >= base.length) return;
    const t = base[idx]; base[idx] = base[j]; base[j] = t;
    _order[kind] = base; saveOrder(); rebuildRows();
  }

  const CSS = `
html,body{background:var(--ttbg) !important;overscroll-behavior-y:contain}` +
  `
#terminal-container,#terminal-container .xterm,#terminal-container .xterm-screen,#terminal-container .xterm-viewport{touch-action:pan-x pan-down pinch-zoom}
.xterm,.xterm-screen,#terminal-container{background-color:var(--ttbg) !important}` +
  `
#terminal-container .terminal,#terminal-container .xterm{padding:0 !important;height:100% !important;margin:0 !important;border:0 !important}` +
  `
.xterm-viewport{background-color:var(--ttbg) !important;scrollbar-width:none;-ms-overflow-style:none}
.xterm-viewport::-webkit-scrollbar{display:none}` +
  `
html.tt-connecting #termtetherbar{display:none!important}` +
  `
html.tt-load-compact #termtethercard{display:none!important}
html.tt-load-compact .xterm div[style*="xx-large"]{visibility:hidden!important}
html.tt-load-compact .tt-load-host > :not(#ttloadcompact){visibility:hidden}
#ttloadcompact{display:none}
html.tt-load-compact #ttloadcompact{position:absolute;z-index:2;left:0;right:0;top:0;height:100%;box-sizing:border-box;
display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;overflow:hidden;pointer-events:none;
padding:2px 10px calc(6px + env(safe-area-inset-bottom)) 10px;background:#1b1b1b;color:#e3e3e3;
font:700 13px/1 system-ui,sans-serif}
html.tt-load-compact #termtetherbar.collapsed #ttloadcompact{height:var(--c7griph);padding:0 8px;flex-direction:row;gap:8px}
html.tt-load-compact #ttshell .ttstatus #ttloadcompact{height:100%;padding:0 8px;flex-direction:row;gap:8px}
#termtetherbar .c7row{transition:opacity .2s}
html.tt-load-compact.tt-full:not(.tt-desk) #termtetherbar.tt-load-host > :not(#ttloadcompact){visibility:visible}
html.tt-load-compact.tt-full:not(.tt-desk) #termtetherbar.tt-load-host .c7row{opacity:.55}
html.tt-load-compact.tt-full:not(.tt-desk) #termtetherbar #ttloadcompact{height:var(--c7griph);padding:0 8px;flex-direction:row;gap:8px;background:var(--ttbar)}
html.tt-load-compact.tt-full:not(.tt-desk) #termtetherbar .ttlcstat{flex:1 1 auto;min-width:0;max-width:none;text-align:right}
html.tt-load-compact #ttshell .ttstatus #ttloadcompact.ttlc-slim .ttlcstat{display:block;max-width:60%}
#ttloadcompact .ttlcopen{position:absolute;inset:0;margin:0;padding:0;border:0;background:transparent;cursor:pointer;pointer-events:auto;-webkit-tap-highlight-color:transparent}
#ttloadcompact .ttlcopen:focus-visible{outline:2px solid #a8c7fa;outline-offset:-2px}
#ttloadcompact .ttlcwm{letter-spacing:.4px;white-space:nowrap;font:700 13px/1 system-ui,sans-serif}
#ttloadcompact .ttlcwm b{color:#7fd76b;font-weight:700}
#ttloadcompact .ttlcsegs{display:flex;gap:2px;width:88px;height:6px;border-radius:3px;background:#282a2c;overflow:hidden;flex:none}
#ttloadcompact .ttlcsegs i{flex:1 1 0;min-width:2px;background:#a8c7fa}
html.tt-load-compact #ttloadcompact .ttlcsegs i.busy{background:linear-gradient(90deg,rgba(168,199,250,.35),#a8c7fa,rgba(168,199,250,.35));background-size:180px 100%;animation:c7shim 1.15s linear infinite}
#ttloadcompact .ttlcstat{color:#ababab;font:500 11px/1.2 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46%}
#ttloadcompact.ttlc-slim{flex-direction:row;gap:8px}
#ttloadcompact.ttlc-slim .ttlcstat{display:none}
@keyframes c7shim{0%{background-position:-180px 0}100%{background-position:180px 0}}` +
  `
#ttslow{position:fixed;z-index:2147483645;left:50%;top:calc(8px + env(safe-area-inset-top));transform:translateX(-50%);
pointer-events:auto;border:0;border-radius:999px;padding:4px 10px;background:rgba(32,33,36,.9);color:#fff;
font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 1px 6px rgba(0,0,0,.35)}
#ttslowpop{position:fixed;z-index:2147483645;left:50%;top:calc(36px + env(safe-area-inset-top));transform:translateX(-50%);
margin:0;padding:8px 10px;border-radius:8px;background:#fff;color:#202124;font:500 12px/1.4 ui-monospace,monospace;
white-space:pre;box-shadow:0 2px 10px rgba(0,0,0,.28);pointer-events:auto}
html.tt-connecting #ttslow,html.tt-connecting #ttslowpop,html.tt-load-compact #ttslow,html.tt-load-compact #ttslowpop{display:none!important}
html.ttro :is(.c7ess,#termtethercompose,[data-ttro],[data-view=files],[data-view=snippets],[data-view=ports],[data-sec=files],[data-sec=snippets],[data-sec=ports]){display:none!important}
html.ttro body::after{content:'Read-only';position:fixed;z-index:2147483645;right:8px;top:calc(6px + env(safe-area-inset-top));
pointer-events:none;padding:0 8px;border-radius:9px;background:var(--ttbar);color:var(--tttext);font:600 11px/18px sans-serif}` +
  `
#termtetherbar{position:fixed;left:0;right:0;bottom:0;z-index:2147483646;background:var(--ttbar);
border-top:1px solid var(--ttline);font:600 clamp(13px,3.4vw,15px)/1 system-ui,sans-serif;color:var(--tttext);
padding:2px 8px calc(6px + env(safe-area-inset-bottom)) 8px;box-shadow:0 -3px 12px rgba(0,0,0,.4);
transition:transform .15s ease;--c7griph:28px}
#termtetherbar.collapsed{transform:translateY(calc(100% - var(--c7griph)))}
#termtetherbar .c7grip{height:26px;display:flex;align-items:center;justify-content:center;gap:7px;color:var(--tttext);cursor:pointer;
touch-action:manipulation;user-select:none;font-size:13px}` +
  `
#termtetherbar .c7grip .c7wm{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:3px;font-weight:700;flex:none}
#termtetherbar .c7grip .c7wmst{font-family:ui-monospace,Menlo,monospace;display:inline-block;width:1.1em;text-align:center;flex:none}` +
  `
#termtetherbar .c7grip .c7wmw{display:contents}
#termtetherbar .c7grip .c7connst{color:var(--ttwarn);font-size:11px;font-weight:600;letter-spacing:0;
white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:0 1 auto}
#termtetherbar .c7grip.c7conning .c7wm{display:none}
#termtetherbar .c7grip.c7retry .c7connst{color:var(--ttretry,#c58af9)}` +
  `
#termtetherbar.c7locked{border-top:2px solid var(--ttwarn)}
#termtetherbar.c7locked .c7row button.c7b{filter:grayscale(1);opacity:.45;border-style:dashed}
#termtetherbar .c7lockst{display:flex;align-items:center;justify-content:center;gap:6px;
margin:5px 0 0;padding:8px 10px;border-radius:10px;text-align:center;
background:var(--ttwarnbg);border:1px solid rgba(224,178,77,.55);color:var(--ttwarn);
font:700 clamp(12px,3.3vw,14px)/1.25 system-ui,sans-serif}` +
  `
#termtetherbar.collapsed .c7lockst{display:none}` +
  `
#termtetherbar.collapsed .c7grip .c7wm,#termtetherbar.collapsed .c7grip .c7wmst,
#termtetherbar.collapsed .c7grip .c7connst{display:none}
#termtetherbar.collapsed .c7grip::after{content:'';width:40px;height:4px;border-radius:2px;
background:var(--c7conn,#5a6472);opacity:.85}` +
  `
#termtetherbar.collapsed .c7grip.c7conning::after{animation:c7connpulse 1.15s ease-in-out infinite}
@keyframes c7connpulse{0%,100%{opacity:.85}50%{opacity:.3}}` +
  `
@media (pointer: fine){ #termtetherbar{padding-top:0;--c7griph:18px}
#termtetherbar .c7grip{height:18px;font-size:12px}
#termtetherbar .c7row{padding:3px 0} }` +
  `
#termtetherbar .c7gripnotif{position:absolute;top:0;right:0;width:44px;height:var(--c7griph);z-index:6;
display:flex;align-items:center;justify-content:center;cursor:pointer;
touch-action:manipulation;user-select:none}
#termtetherbar .c7gripnotif::after{content:'';width:8px;height:8px;border-radius:50%;background:var(--ttbadge)}
#termtetherbar .c7row{display:flex;gap:9px;overflow-x:auto;-webkit-overflow-scrolling:touch;padding:6px 0;scrollbar-width:none}
#termtetherbar .c7row::-webkit-scrollbar{display:none}
#termtetherbar .c7ess{border-top:1px dashed var(--ttessline);margin-top:3px}` +
  `
@media (pointer: fine) { #termtetherbar .c7ess{display:none} }
#termtetherbar button.c7b{flex:0 0 auto;box-sizing:border-box;min-width:clamp(52px,14vw,68px);height:clamp(50px,13.5vw,62px);padding:0 14px;
border:1px solid var(--ttline2);border-radius:12px;background:var(--ttkey);color:var(--tttext);
font:600 clamp(15px,4.3vw,19px)/1 system-ui,sans-serif;touch-action:manipulation;white-space:nowrap}
#termtetherbar button.c7b:active{background:var(--ttkeyact)}` +
  `
#termtetherbar button.c7b.c7arm{background:var(--ttarm);color:var(--ttonarm)}` +
  `
@media (pointer: coarse) { #termtetherbar button.c7b{flex:1 0 auto} }` +
  `
#termtetherbar button.c7b.c7ico{min-width:clamp(48px,12.5vw,58px);padding:0 10px;font-size:clamp(19px,5.4vw,23px)}
#termtetherbar .c7ess button.c7b{height:clamp(44px,11vw,54px);padding:0 10px}` +
  `
#termtetherbar button.c7b.c7arrow{flex:0 0 auto;min-width:clamp(28px,7.5vw,38px);padding:0 6px;font-size:80%}
#termtetherbar button.c7b .c7ndot{position:absolute;top:-5px;right:-5px;min-width:19px;height:19px;padding:0 4px;box-sizing:border-box;
background:var(--ttbadge);color:var(--ttonbadge);border-radius:10px;font:700 12px/19px system-ui,sans-serif;text-align:center;
box-shadow:0 0 0 2px var(--ttbar);pointer-events:none}
#termtethersheet{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.5);display:flex;align-items:flex-end;justify-content:center}` +
  `
#termtethersheet .c7box{width:100%;max-width:720px;max-height:70%;overflow:auto;background:var(--ttside);border-top-left-radius:14px;
border-top-right-radius:14px;border:1px solid var(--ttline2);padding:10px calc(10px + env(safe-area-inset-right)) calc(14px + env(safe-area-inset-bottom)) calc(10px + env(safe-area-inset-left));
font:500 14px/1.3 system-ui,sans-serif;color:var(--tttext)}
#termtethersheet .c7hd{color:var(--tthd);font-size:12px;padding:4px 4px 8px}
#termtethersheet button.c7it{display:block;width:100%;text-align:left;word-break:break-all;background:var(--ttkey);color:var(--ttaccent);
border:1px solid var(--ttline2);border-radius:10px;padding:12px;margin:6px 0;font:inherit;touch-action:manipulation}
#termtethersheet button.c7it:active{background:var(--ttkeyact)}
#termtethersheet button.c7close{display:block;width:100%;background:var(--ttkey);color:var(--tttext);border:0;border-radius:10px;
padding:12px;margin-top:8px;font:600 14px system-ui}
#termtethersheet.c7center{align-items:center}
#termtethersheet.c7center .c7box{max-width:520px;margin:0 14px;border-radius:14px;max-height:76%}
#termtethersheet button.c7win{color:var(--tttext);font:600 15px/1.3 system-ui}` +
  `
#termtethersheet button.c7win.c7on{border-color:var(--ttcurline);background:var(--ttcur);color:var(--ttcurtext) !important}` +
  `
#termtethersheet .c7ag{display:inline-block;width:1.05em;height:1.05em;vertical-align:-0.18em;margin-right:0.12em}
#termtethersheet .c7ag svg{display:block;width:100%;height:100%}
#termtethersheet .c7ag.c7agt{width:auto;height:auto;vertical-align:baseline}
#termtethersheet[data-tmux].c7center .c7box{max-width:min(96vw,720px)}` +
  `
#termtethersheet .c7gh{color:var(--ttaccent);font:700 11px/1 system-ui,sans-serif;letter-spacing:.07em;text-transform:uppercase;padding:14px 6px 7px}
#termtethersheet .c7grp{background:var(--ttkey);border-radius:12px;overflow:hidden}
#termtethersheet .c7grp button.c7row{display:flex;align-items:center;gap:12px;width:100%;min-height:44px;box-sizing:border-box;padding:0 14px;margin:0;
background:transparent;border:0;border-top:1px solid var(--ttline);border-radius:0;color:var(--tttext);font:600 15px/1.2 system-ui,sans-serif;text-align:left;touch-action:manipulation}
#termtethersheet .c7grp button.c7row:first-child{border-top:0}
#termtethersheet .c7grp button.c7row:active{background:var(--ttkeyact)}
#termtethersheet .c7grp button.c7row:disabled{opacity:.4}
#termtethersheet .c7row .ttmic{flex:none;width:18px;height:18px;display:grid;place-items:center;color:var(--ttmute)}
#termtethersheet .c7row .ttmic svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
#termtethersheet .c7grp button.c7row.ttmdanger,#termtethersheet .c7grp button.c7row.ttmdanger .ttmic{color:var(--ttred)}
#termtethersheet .c7grp button.c7row.c7armed{background:var(--ttkeyact)}
#termtethersheet .c7grp.c7dz{margin-top:14px}
#termtethersheet .c7foot{position:sticky;bottom:0;background:var(--ttside);padding:22px 0 calc(14px + env(safe-area-inset-bottom))}
#termtethersheet .c7box.c7pin{padding-bottom:0}
#termtethersheet .c7foot button.c7close{margin-top:0}
#termtethersheet.c7center[data-pane] .c7box{max-height:92%}` +
  `
#termtethertoast{position:fixed;left:50%;bottom:96px;box-sizing:border-box;width:max-content;max-width:min(640px,100vw - 24px);transform:translateX(-50%);z-index:2147483647;background:var(--ttpri);color:var(--ttonpri);
padding:8px 14px;border-radius:20px;font:600 13px system-ui;opacity:0;transition:opacity .2s;pointer-events:none}
#termtethertoast.show{opacity:1;pointer-events:auto}
#termtethercompose{position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:var(--ttbar);border-top:1px solid var(--ttline2);
padding:8px calc(8px + env(safe-area-inset-right)) calc(8px + env(safe-area-inset-bottom)) calc(8px + env(safe-area-inset-left));
box-shadow:0 -3px 14px rgba(0,0,0,.5)}
#termtethercompose .c7cgrab{display:flex;flex-direction:column;align-items:center;gap:3px;padding:2px 0 6px;cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none}
#termtethercompose .c7cgrab .c7cgrabbar{width:40px;height:4px;border-radius:2px;background:var(--ttgrab)}
#termtethercompose .c7cgrab .c7cgrabhint{font:600 11px system-ui,sans-serif;color:var(--ttgrabtext);letter-spacing:.3px}
#termtethercompose .c7cgrab:active .c7cgrabbar{background:var(--ttgrabtext)}
#termtethercompose .c7ctop{display:flex;align-items:center;gap:8px;margin-bottom:8px}
#termtethercompose .c7cseg,#termtethersheet .c7cseg{display:flex;flex:1;gap:4px;background:var(--ttraise);border-radius:12px;padding:3px}
#termtethercompose .c7cseg button,#termtethersheet .c7cseg button{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;min-height:44px;min-width:44px;border:0;border-radius:10px;background:transparent;color:var(--tttext);font:600 15px/1 system-ui;touch-action:manipulation}
#termtethercompose .c7cseg button[aria-pressed=true],#termtethersheet .c7cseg button[aria-pressed=true]{background:var(--ttpri);color:var(--ttonpri)}
#termtethercompose .c7cseg button[data-voice=listening]::after{content:'';width:8px;height:8px;border-radius:50%;background:var(--ttred,#b3261e)}
#termtethercompose .c7cseg svg,#termtethercompose button.c7cico svg{width:18px;height:18px}
#termtethercompose button.c7cico{flex:0 0 auto;box-sizing:border-box;min-width:44px;min-height:44px;width:44px;height:44px;padding:0;border:0;border-radius:10px;background:transparent;color:var(--tttext);font:600 18px/1 system-ui}
#termtethercompose .c7cfield{position:relative;border:1px solid var(--ttline2);border-radius:10px;background:var(--ttinput)}
#termtethercompose.c7dict .c7cfield{border:2px solid #b3261e}
#termtethercompose .c7cfield .c7cta{border:0;background:transparent;padding:10px 56px 52px 10px}
#termtethercompose .c7cinterim{color:#8b909a;font:500 16px/1.4 system-ui;padding:0 56px 8px 10px}
#termtethercompose .c7cinterim:empty{display:none}
#termtethercompose .c7cfield .c7cmic{position:absolute;bottom:4px;right:4px}
#termtethercompose button.c7cclr.c7cundo{border-color:var(--ttpri);color:var(--ttpri)}
#termtethercompose .c7cstatus{font:600 13px/1.35 system-ui;padding:6px 2px}
#termtethercompose .c7cstatus:empty{display:none}
#termtethercompose .c7ctalkbox{display:flex;flex-direction:column;align-items:center;gap:6px;padding:8px 0 4px}
#termtethercompose .c7cagent{align-self:stretch;font:600 14px/1.3 system-ui}
#termtethercompose button.c7ctalk{width:44px;height:44px;border-radius:50%;border:0;background:var(--ttraise);color:var(--tttext)}
#termtethercompose button.c7ctalk[data-tone=rec]{background:#b3261e;color:#fff}
#termtethercompose button.c7ctalk[data-tone=wait]{background:#6b5300;color:#fff}
#termtethercompose button.c7ctalk[data-tone=say]{background:#1b5e20;color:#fff}
#termtethercompose button.c7ctalk svg{width:36px;height:36px}
#termtethercompose .c7cword{font:700 18px/1.2 system-ui}
#termtethercompose .c7csub{font:500 13px/1.35 system-ui;color:var(--ttsoft);text-align:center}
#termtethercompose .c7copts{align-self:stretch;display:flex;flex-direction:column;gap:8px;margin-top:8px}
#termtethercompose button.c7csw{display:flex;flex-direction:column;align-items:flex-start;gap:2px;text-align:left;width:100%;min-height:44px;padding:8px 12px}
#termtethercompose .c7csws{font:500 12px/1.3 system-ui;color:var(--ttsoft)}
#termtethercompose .c7cstep{display:flex;align-items:center;gap:8px}
#termtethercompose .c7cread{min-width:3.2em;text-align:center;font:600 15px/1 system-ui}
#termtethercompose .c7cnote,#termtethercompose .c7cnone{font:500 14px/1.4 system-ui;color:var(--tttext)}
#termtethercompose .c7cbar{display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;align-items:center}
#termtethercompose button.c7cbtn{flex:0 0 auto;min-height:44px;min-width:44px;border:1px solid var(--ttline2);border-radius:10px;background:var(--ttkey);
color:var(--tttext);font:600 15px/1 system-ui;touch-action:manipulation}
#termtethercompose button.c7cbtn:active{background:var(--ttkeyact)}` +
  `
#termtethercompose button.c7cbtn.c7busy{animation:c7pulse 1s ease-in-out infinite}
@keyframes c7pulse{0%,100%{opacity:.4}50%{opacity:1}}` +
  `
button.c7rec{background:#c0392b !important;color:#fff !important;border-color:#c0392b !important;animation:c7pulse .9s ease-in-out infinite}
#termtethercompose button.c7csend{background:var(--ttpri);border-color:var(--ttpri);color:var(--ttonpri);margin-left:auto}
#termtethercompose .c7cta{width:100%;box-sizing:border-box;min-height:92px;max-height:38vh;resize:none;
background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:10px;padding:10px;
font:500 16px/1.4 system-ui;-webkit-user-select:text;user-select:text}` +
  `
html.tt-compose:not(.tt-desk) #termtetherbar{visibility:hidden;pointer-events:none}
html:not(.tt-desk) #termtethercompose{display:flex;flex-direction:column;align-items:stretch;max-height:var(--tt-compose-cap,120px);overflow:hidden;
gap:0;box-sizing:border-box;padding:0 4px env(safe-area-inset-bottom)}
html:not(.tt-desk) #termtethercompose[data-mode=type]{max-height:none !important}
html:not(.tt-desk) #termtethercompose .c7cgrab{position:absolute;left:0;right:40px;top:0;height:0;margin:0;padding:0;overflow:hidden;gap:0}
html:not(.tt-desk) #termtethercompose .c7cgrab .c7cgrabbar{display:none}
html:not(.tt-desk) #termtethercompose .c7cgrab .c7cgrabhint{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
html:not(.tt-desk) #termtethercompose .c7ctop{margin:0;flex:0 0 auto;gap:2px}
html:not(.tt-desk) #termtethercompose .c7cseg{flex:1 1 auto;padding:0;gap:2px}
html:not(.tt-desk) #termtethercompose .c7cseg button{min-height:0 !important;height:32px;padding:0 8px;gap:4px}
html:not(.tt-desk) #termtethercompose .c7ctop>button.c7cico{min-width:0 !important;min-height:0 !important;width:32px;height:32px}
html:not(.tt-desk) #termtethercompose .c7ctype,html:not(.tt-desk) #termtethercompose .c7ctalkbox{flex:1 1 auto;min-width:0;min-height:0}
html:not(.tt-desk) #termtethercompose .c7ctype{display:flex;flex-direction:column;align-items:stretch;gap:2px}
html:not(.tt-desk) #termtethercompose .c7cfield{flex:0 0 auto;min-width:0;min-height:0}
html:not(.tt-desk) #termtethercompose .c7cstatus{flex:1 0 100%;padding:0;margin:0}
html:not(.tt-desk) #termtethercompose .c7ctype>.c7cstatus{flex:0 0 auto}
html:not(.tt-desk) #termtethercompose .c7cbar{flex:0 0 auto;justify-content:flex-end;gap:4px;margin:0;flex-wrap:nowrap;overflow:visible}
html:not(.tt-desk) #termtethercompose .c7cbar button.c7cbtn{flex:1 1 auto;min-width:44px;min-height:44px;height:44px;padding:0 6px;font-size:13px}
html:not(.tt-desk) #termtethercompose button.c7csend{margin-left:0}
html:not(.tt-desk) #termtethercompose.c7chas button.c7cprev{display:none}
html:not(.tt-desk) #termtethercompose .c7cfield .c7cta{min-height:0;height:calc(1.4em + 8px);max-height:calc(1.4em * 4 + 8px);padding:4px 40px 4px 8px;overflow-y:auto;line-height:1.4}
html:not(.tt-desk) #termtethercompose .c7cinterim{padding:0 40px 4px 8px}
html:not(.tt-desk) #termtethercompose .c7cfield .c7cmic{min-width:0 !important;min-height:0 !important;width:32px;height:30px;bottom:0;right:2px}
html:not(.tt-desk) #termtethercompose .c7ctalkbox{display:flex;flex-flow:row wrap;align-items:center;align-content:flex-start;gap:2px 4px;padding:0;margin:0;overflow:visible}
html:not(.tt-desk) #termtethercompose .c7cagent:empty,html:not(.tt-desk) #termtethercompose .c7cnote:empty{display:none}
html:not(.tt-desk) #termtethercompose .c7cagent,html:not(.tt-desk) #termtethercompose .c7cnote{flex:1 0 100%;margin:0;white-space:normal;font-size:12px;line-height:1.2}
html:not(.tt-desk) #termtethercompose .c7cnote{display:none}
html:not(.tt-desk) #termtethercompose .c7cnonewrap button{min-height:0 !important;height:32px;padding:0 8px}
html:not(.tt-desk) #termtethercompose .c7cword{flex:0 1 auto;margin:0;white-space:nowrap;font-size:14px;font-weight:700;line-height:1.2}
html:not(.tt-desk) #termtethercompose .c7csub{display:none}
html:not(.tt-desk) #termtethercompose .c7copts{display:contents}
html:not(.tt-desk) #termtethercompose button.c7csw{width:auto;max-width:100%;flex:0 0 auto;flex-direction:row;align-items:center;white-space:nowrap;overflow:visible;min-height:0 !important;height:auto;padding:2px 8px;font-size:13px;line-height:20px}
html:not(.tt-desk) #termtethercompose .c7csws{display:none}
html:not(.tt-desk) #termtethercompose .c7cstep{flex:0 0 auto;gap:2px}
html:not(.tt-desk) #termtethercompose .c7cstep button.c7cico{min-width:0 !important;min-height:0 !important;width:28px;height:24px}
html:not(.tt-desk) #termtethercompose button.c7ctalk{width:32px !important;height:32px !important;flex:0 0 auto}
html:not(.tt-desk) #termtethercompose button.c7ctalk svg{width:22px;height:22px}
html #ttfull .ttcompose{position:static;z-index:auto;max-height:none!important;box-shadow:none;padding-bottom:0}
html #ttfull .ttcompose[data-mode=talk] .c7cmic{display:none}
html #ttfull .ttcompose.c7idle .c7ctop,html #ttfull .ttcompose.c7idle .c7cbar button:not(.c7csend){display:none}
html #ttfull .ttcompose.c7idle .c7ctype{align-items:center;padding:4px 0}
html #ttfull .ttcompose.c7idle .c7cfield{flex:1}
html #ttfull .ttcompose.c7idle .c7cfield .c7cta{display:block}` +
  `
html #ttfull .ttcompose .c7cseg button.c7cmore{flex:0 0 40px;min-width:0!important;position:relative;margin-left:-2px}
html #ttfull .ttcompose[data-mode=type] .c7cseg button.c7cmore{background:var(--ttpri);color:var(--ttonpri);border-radius:0 10px 10px 0;box-shadow:inset 1px 0 0 var(--ttbg)}
html #ttfull .ttcompose[data-mode=type] .c7cseg button[aria-pressed=true]:has(+.c7cmore){border-radius:10px 0 0 10px}
html #ttfull .ttcompose[data-mode=talk] .c7cseg button.c7cmore{display:none}
html #ttfull .ttcompose{overflow:visible}
html #ttfull .ttcompose .c7cmore::before{content:'';position:absolute;left:0;right:0;top:-10px;bottom:-8px}
html #ttfull .ttcompose .c7cmore[aria-expanded=true] svg{transform:rotate(180deg)}
html #ttfull .ttcompose .c7ctype{flex-flow:row wrap;align-items:flex-end;gap:2px 4px}
html #ttfull .ttcompose .c7crow{position:relative;flex:1 1 0;min-width:0}
html #ttfull .ttcompose .c7ctype>.c7cstatus{order:1;flex:1 0 100%}
html #ttfull .ttcompose.c7tray .c7crow{min-height:104px}
html #ttfull .ttcompose .c7csendrow>button.c7csend{flex:0 0 auto;padding:0 12px}
html #ttfull .ttcompose .c7ctray{position:absolute;left:0;right:0;top:0;min-height:100%;box-sizing:border-box;z-index:2;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;margin:0;padding:4px;border:1px solid var(--ttline2);border-radius:10px;background:var(--ttraise);box-shadow:0 2px 10px rgba(0,0,0,.25)}
html #ttfull .ttcompose .c7ctray[hidden]{display:none}
html #ttfull .ttcompose .c7ctray>button.c7cbtn{min-width:0;width:auto;height:auto;min-height:44px;margin:0;padding:2px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font:600 12px/1.2 system-ui;white-space:nowrap;overflow:hidden}
html #ttfull .ttcompose .c7ctray>button svg{width:18px;height:18px}
html #ttfull .ttcompose .c7ctray>button.c7cfix,html #ttfull .ttcompose .c7ctray>button.c7crefresh{grid-column:span 2}
html #ttfull .ttcompose .c7ctray>button.ttacatt{border-radius:10px 0 0 10px;border-right:1px dashed var(--ttline2)}
html #ttfull .ttcompose .c7ctray>button.ttacatt+button.c7cfiles{border-radius:0 10px 10px 0;border-left:0;margin-left:-5px}
html #ttfull .ttcompose .c7ctray>button:disabled,html #ttfull .ttcompose .c7ctray>button[aria-disabled=true]{opacity:.45}` +
  `
#termtethermenu{position:absolute;z-index:2147483647;min-width:var(--tt-mmin,196px);max-width:var(--tt-mmax,280px);background:var(--ttmenu);
border:1px solid var(--ttmenuline);border-radius:10px;padding:4px;box-shadow:0 8px 28px rgba(0,0,0,.5);
font:600 14px/1.2 system-ui,sans-serif;user-select:none;
max-height:calc(100vh - 8px);max-height:calc(100dvh - 8px);overflow-y:auto;overscroll-behavior:contain}
#termtethermenu button{display:flex;align-items:center;gap:10px;width:100%;min-height:32px;box-sizing:border-box;text-align:left;background:transparent;color:var(--ttmenutext);
border:0;border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer;touch-action:manipulation}
#termtethermenu .ttmic{flex:none;width:16px;height:16px;display:grid;place-items:center;opacity:.72}
#termtethermenu .ttmic svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
#termtethermenu .ttmlb{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#termtethermenu .ttmsep{height:1px;margin:4px 8px;background:var(--ttmenuline)}
#termtethermenu button.ttmdanger{color:#f1857c}
#termtethermenu button.ttmdanger .ttmic{opacity:1}
#termtethermenu button.ttmarmed{background:rgba(241,133,124,.16)}
@media (pointer:coarse){#termtethermenu{--tt-mmin:224px;--tt-mmax:min(300px,calc(100vw - 16px));font-size:15px}#termtethermenu button{min-height:44px;padding:8px 12px}#termtethermenu .ttmsep{margin:3px 10px}}
#termtethermenu button:hover,#termtethermenu button:focus{background:var(--ttmenuhov)}
#termtethermenu:not(:has(.ttmic svg)) .ttmic{display:none}
#termtethermenu.ttmptr button:focus:not(:hover){background:transparent;outline:0}
#termtethermenu button:disabled{opacity:.4;cursor:default;background:transparent}
#termtethermenu .ttmrow{display:flex;align-items:stretch;gap:2px}
#termtethermenu .ttmrow>button.ttmmain{flex:1;min-width:0;width:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:flex}
#termtethermenu .ttmrow>button.ttmside{flex:none;width:34px;padding:0;display:grid;place-items:center;text-align:center;color:var(--ttmenutext);opacity:.75}
#termtethermenu .ttmrow>button.ttmside:hover,#termtethermenu .ttmrow>button.ttmside:focus{opacity:1}
#termtethermenu .ttmrow>button.ttmside svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
@media (pointer:coarse){#termtethermenu .ttmrow>button.ttmside{width:44px}}
#termtethermenu [data-d]:before{content:"●";margin-right:6px;color:#f1857c}#termtethermenu [data-d=connected]:before{color:#7fd76b}#termtethermenu [data-d=available]:before{color:#a8c7fa}
#termtethersheet button.c7it:disabled{opacity:.4;cursor:default}
`;

  function toast(msg, ms, act) {
    let t = document.getElementById('termtethertoast');
    if (!t) { t = document.createElement('div'); t.id = 'termtethertoast'; document.body.appendChild(t); }
    const at = Date.now();
    t.textContent = msg; t.onclick = act ? () => { if (Date.now() - at >= 700) act(); } : null;
    let over = 0;
    try {
      const c = document.querySelector('#ttfull .ttcompose'), r = c && !document.documentElement.classList.contains('tt-desk') ? c.getBoundingClientRect() : null;
      if (r && r.height) over = Math.round(window.innerHeight - r.top + 8);
    } catch (e) {}
    if (t.style) t.style.bottom = over > 96 ? over + 'px' : '';
    t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => { t.classList.remove('show'); t.onclick = null; }, ms || 1400);
  }
  setTimeout(function shareNotice() {
    try {
      const k = 'tt_share_notice:' + (ttHandle() || '?');
      const login = String(sessionStorage.getItem(k) || '');
      sessionStorage.removeItem(k);
      if (!/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/.test(login)) return;
      toast("You're connecting to " + login + "'s box — its key is in @" + login + "'s GitHub gist. Not who you expected? Close this tab.", 9000);
    } catch (e) {}
  }, 1200);
  setTimeout(function pinNotice() {
    try {
      const k = 'tt_pin_notice:' + (ttHandle() || '?');
      const v = sessionStorage.getItem(k);
      sessionStorage.removeItem(k);
      if (v !== '1') return;
      toast('Pinned from your box', 5000);
    } catch (e) {}
  }, 1600);

  function kbInset() {
    const vv = window.visualViewport;
    const own = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    const r = window.__TT_KB_INSET;
    return Math.max(own || 0, (typeof r === 'number' && Number.isFinite(r) && r > 0) ? r : 0);
  }
  function hookSheetKeyboard(ov) {
    const vv = window.visualViewport;
    if (!vv) return;
    let _pl = 0;
    const doPlace = () => {
      _pl = 0;
      ov.style.height = Math.max(0, window.innerHeight - kbInset()) + 'px';
    };
    const place = () => { if (!_pl) _pl = requestAnimationFrame(doPlace); };
    ov._place = place;
    vv.addEventListener('resize', place); vv.addEventListener('scroll', place);
    window.addEventListener('tt-kb', place);
    ov._focusin = place;
    ov._focusout = () => setTimeout(place, 250);
    window.addEventListener('focusin', ov._focusin); window.addEventListener('focusout', ov._focusout);
    place();
    [150, 350, 600].forEach((t) => setTimeout(place, t));
  }
  function sheetKeep(tag) {
    const s = document.getElementById('termtethersheet');
    let box = s && s.dataset && s.dataset.ttkeep === tag && s.querySelector ? s.querySelector('.c7box') : null;
    if (!box && document.querySelector) {
      const page = document.querySelector('.ttsetpage[data-ttkeep="' + tag + '"]');
      box = page && page.querySelector ? page.querySelector('.ttsetpb') : null;
    }
    const D = window.__ttShellDom;
    return box && D && D.keep ? D.keep(box) : () => {};
  }
  function closeSheet() {
    try { if (window.__ttInfoTip) window.__ttInfoTip.close(); } catch (e) {}
    const s = document.getElementById('termtethersheet');
    if (!s) return;
    const vv = window.visualViewport;
    if (vv && s._place) { vv.removeEventListener('resize', s._place); vv.removeEventListener('scroll', s._place); }
    if (s._place) window.removeEventListener('tt-kb', s._place);
    if (s._focusin) window.removeEventListener('focusin', s._focusin);
    if (s._focusout) window.removeEventListener('focusout', s._focusout);
    if (typeof s._teardown === 'function') { const t = s._teardown; s._teardown = null; try { t(); } catch (e) {} }
    if (typeof s.querySelector === 'function') {
      const page = s.querySelector('.ttsetpage');
      if (page && page !== s && typeof page._teardown === 'function') {
        const t = page._teardown; page._teardown = null; try { t(); } catch (e2) {}
      }
    }
    s.remove();
  }
  function hookBackStack() {
    const at = () => { try { const st = history.state; return (st && st.tt) || ''; } catch (e) { return ''; } };
    const depth = () => { try { const st = history.state; const d = st && st.d; return (typeof d === 'number' && d > 0 && d < 64) ? Math.floor(d) : 0; } catch (e) { return 0; } };
    let bg = false;
    try { const m = window.__ttMultibox; bg = !!(m && typeof m.isBg === 'function' && m.isBg()); } catch (e) {}
    let owed = bg;
    let href = '', bare;
    try { href = location.href; const u = new URL(href); ['win', 'k', 'n', 'play'].forEach((q) => u.searchParams.delete(q)); bare = u.pathname + (u.search || '') + u.hash; } catch (e) { bare = undefined; }
    try {
      const was = at();
      if (was === 'sheet') { const d0 = depth(); history.replaceState(d0 ? { tt: 'term', d: d0 } : { tt: 'term' }, ''); }
      else if (was !== 'term') {
        history.replaceState({ tt: 'term' }, '', bg ? undefined : bare);
        if (!bg) history.pushState({ tt: 'term', d: 1 }, '', href || undefined);
      }
    } catch (e) {}
    let ours = 0;
    let dropWait = null;
    let trav = false;
    let took = false;
    const ua = () => { try { return navigator.userActivation || null; } catch (e) { return null; } };
    const canPush = () => { const u = ua(); return !u || (!trav && !!u.isActive); };
    const reconcile = () => {
      if (ours > 0 || bg) return;
      const shown = !!document.getElementById('termtethersheet');
      const cur = at();
      if (shown && cur !== 'sheet') {
        const d = depth();
        if (d && !canPush()) { try { history.replaceState({ tt: 'sheet', d }, ''); took = true; } catch (e) {} }
        else { try { history.pushState({ tt: 'sheet', d: d + 1 }, ''); took = false; } catch (e) {} }
      } else if (!shown && cur === 'sheet') {
        if (took && canPush()) {
          took = false;
          const d = depth();
          try {
            history.replaceState(d ? { tt: 'term', d } : { tt: 'term' }, '');
            for (let n = depth(); n < 2; n++) history.pushState({ tt: 'term', d: n + 1 }, '');
          } catch (e) {}
        } else {
          took = false;
          ours++;
          try { history.back(); } catch (e) { ours--; }
        }
      }
    };
    const drop = () => {
      if (!bg || ours > 0) return;
      const n = depth();
      if (!n) return;
      ours++;
      try { history.go(-n); } catch (e) { ours--; return; }
      try { clearTimeout(dropWait); dropWait = setTimeout(() => { dropWait = null; if (ours > 0) ours--; }, 1500); } catch (e) {}
    };
    const establish = () => {
      if (bg || ours > 0 || !owed) return;
      owed = false;
      if (!depth()) { try { history.pushState({ tt: 'term', d: 1 }, ''); } catch (e) {} }
      reconcile();
    };
    let touchMoved = false;
    try { window.addEventListener('touchstart', () => { touchMoved = false; }, true); } catch (e) {}
    try { window.addEventListener('touchmove', () => { touchMoved = true; }, true); } catch (e) {}
    try { window.addEventListener('scroll', () => { touchMoved = true; }, true); } catch (e) {}
    const activationTrigger = (e) => {
      if (!e || !e.type) return false;
      if (e.type === 'keydown') return e.key !== 'Escape' && e.key !== 'Esc';
      if (e.type === 'mousedown') return true;
      if (e.type === 'pointerup') return e.pointerType !== 'mouse' && !touchMoved;
      if (e.type === 'touchend') return !touchMoved;
      return false;
    };
    const topUp = (e) => {
      if (!activationTrigger(e)) return;
      const u = ua();
      if (!u || !u.isActive) return;
      trav = false;
      if (bg || ours > 0 || owed || at() !== 'term' || document.getElementById('termtethersheet')) return;
      for (let d = depth(); d < 2; d++) { try { history.pushState({ tt: 'term', d: d + 1 }, ''); } catch (e) { return; } }
    };
    for (const t of ['keydown', 'mousedown', 'pointerup', 'touchend']) {
      try { window.addEventListener(t, topUp, true); } catch (e) {}
    }
    let armed = false;
    let obs = null;
    try { obs = new MutationObserver(reconcile); } catch (e) {}
    const arm = () => {
      if (armed || !obs || !document.body) return;
      try {
        obs.observe(document.body, { childList: true, subtree: true });
        armed = true;
      } catch (e) {}
    };
    arm();
    if (!armed) {
      try { document.addEventListener('DOMContentLoaded', arm); } catch (e) {}
    }
    if (bg) drop();
    window.addEventListener('tt-fg', (e) => {
      const d = e && e.detail;
      if (!d || typeof d.fg !== 'boolean' || d.fg === !bg) return;
      bg = !d.fg;
      if (bg) { owed = true; drop(); return; }
      try { setTimeout(establish, 0); } catch (er) { establish(); }
    });
    window.addEventListener('popstate', () => {
      trav = true;
      took = false;
      if (ours > 0) {
        ours--;
        try { clearTimeout(dropWait); dropWait = null; } catch (e) {}
        if (bg) drop(); else if (owed) establish(); else reconcile();
        return;
      }
      if (bg) return;
      let conn = null; try { conn = window.__termtetherConn; } catch (e) {}
      if (conn && conn.peeking && conn.peeking()) {
        try { conn.peek(false); } catch (e) {}
        if (!depth() || canPush()) { try { history.pushState({ tt: 'term', d: depth() + 1 }, ''); } catch (e) {} }
      } else if (document.getElementById('termtethersheet')) {
        if (typeof closeSheet === 'function') closeSheet();
        if (typeof refocus === 'function') refocus();
      } else if (at() === 'sheet') {
        reconcile();
      } else if (window.__ttShell && window.__ttShell.full && window.__ttShell.full.back && window.__ttShell.full.back()) {
        if (!depth() || canPush()) { try { history.pushState({ tt: 'term', d: depth() + 1 }, ''); } catch (e) {} }
      } else if (typeof deskOn === 'function' && deskOn()) {
        _shell.show('sessions');
        if (!depth() || canPush()) { try { history.pushState({ tt: 'term', d: depth() + 1 }, ''); } catch (e) {} }
      } else if (typeof showWindows === 'function') {
        showWindows();
      }
    });
  }

  function settingsFrame() {
    return (typeof window !== 'undefined' && window.__ttSettingsFrame) || null;
  }
  function settingsBox(spec) {
    const F = settingsFrame();
    if (F && typeof F.open === 'function') return F.open(spec);
    return window.__ttSettingsBox(spec);
  }
  function frameBack() {
    const F = settingsFrame();
    if (F && F.back) F.back();
  }
  function showSheet(urls) {
    const box = settingsBox({ title: 'Links on screen', category: 'TermTether' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = urls.length ? 'Tap a link to copy' : 'No links found on screen';
    box.appendChild(hd);
    urls.slice(0, 50).forEach((u) => {
      const it = document.createElement('button'); it.className = 'c7it'; it.textContent = u;
      onTap(it, () => { writeClip(u); frameBack(); toast('Link copied'); });
      box.appendChild(it);
    });
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back';
    onTap(cl, () => frameBack());
    box.appendChild(cl);
  }

  const {
    agentIconEl, breakPaneOut, fillGlyphLabel, noteSwitch, openWinNewWindow, switchWindow, switchWindowNow,
  } = window.__ttTbParts.windowPicker(_tbApi);

  const ridP = () => { try { return '&rid=' + crypto.randomUUID(); } catch (e) { return '&rid=' + Date.now().toString(36) + Math.random().toString(36).slice(2); } };
  function winReq(qs) { return fetch('/__termtether/win?' + qs, { method: 'POST', cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.json(); }); }
  function reqJson(path, opts) {
    return fetch(path, Object.assign({ cache: 'no-store' }, opts)).then((r) => {
      if (!r.ok) { const e = new Error('http ' + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  function getJson(path) { return reqJson(path); }
  function makeBootMemo(get, now, ttl) {
    const m = new Map();
    return {
      get(url, win) {
        const e = m.get(url);
        if (e && (!e.done || now() - e.at < (win == null ? ttl : win))) return e.p;
        const ent = { p: null, done: false, at: 0 };
        ent.p = get(url);
        ent.p.then(() => { ent.done = true; ent.at = now(); }, () => { if (m.get(url) === ent) m.delete(url); });
        m.set(url, ent);
        return ent.p;
      },
      drop(url) { m.delete(url); },
    };
  }
  const BOOT_MEMO_MS = 2000;
  const _bootMemo = makeBootMemo(getJson, () => Date.now(), BOOT_MEMO_MS);
  const bootJson = (path) => _bootMemo.get(path);
  const liveJson = (path) => _bootMemo.get(path, 0);
  const bootDrop = (path) => _bootMemo.drop(path);
  function postJson(path) { return reqJson(path, { method: 'POST' }); }
  function postBody(path, body) {
    return reqJson(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then((d) => {
        if (d && d.ok === false) { const e = new Error(d.error || 'refused'); e.refused = true; throw e; }
        return d;
      });
  }
  function fsPost(path, type, body) {
    return fetch(path, { method: 'POST', cache: 'no-store', headers: { 'content-type': type }, body })
      .then((r) => r.json().catch(() => ({})).then((d) => (r.ok && d && d.ok ? d : { ok: false, error: notReached(r, d) || (d && d.error) || 'http ' + r.status })), () => ({ ok: false, error: 'box unreachable' }));
  }
  function notReached(r, d) { return r.status === 503 && d && d.error === 'unreachable' ? 'this TermTether was not reached' : ''; }
  function winsReq(q) {
    return fetch('/__termtether/windows' + (q || ''), { cache: 'no-store' }).then((r) => {
      if (!r.ok) { const e = new Error('http ' + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  function winsLoad() {
    return winsReq().then((d) => {
      if (d && d.agentCost) loadRole().then(() => ownerUiShows('agentUsage', _isOwner) && loadPart('agent-usage.js', []).then(() => window.__ttAgentCost.start())).catch(quiet);
      const windows = (d && d.windows) || [];
      return {
        ok: true,
        windows: windows,
        sessions: (d && d.sessions && d.sessions.length) ? d.sessions : Array.from(new Set(windows.map((w) => w.session))),
        reportedSessions: (d && Array.isArray(d.sessions) && d.sessions.length) ? d.sessions : null,
        now: (d && d.now) || 0,
        current: (d && d.current) || '',
        sys: (d && typeof d.sys === 'string') ? d.sys : '',
      };
    }).catch((e) => ({ ok: false, status: (e && e.status) || 0, windows: [], sessions: [], reportedSessions: null, now: 0, current: '' }));
  }
  function winsErrText(res) {
    const st = res && res.status;
    if (st === 401 || st === 403) return 'Not signed in — could not ask this box for its windows';
    if (st === 502 || st === 503 || st === 504) return 'Box unreachable — the relay returned ' + st;
    if (st) return 'Could not load the window list (HTTP ' + st + ')';
    return 'Could not load the window list — connection down?';
  }
  function winsErrPanel(box, res, retry) {
    const e = document.createElement('div'); e.className = 'c7hd'; e.style.cssText = 'color:var(--ttwarn)'; e.textContent = winsErrText(res); box.appendChild(e);
    const rt = document.createElement('button'); rt.className = 'c7it'; rt.style.cssText = 'text-align:center'; rt.textContent = '↻ Retry'; onTap(rt, retry); box.appendChild(rt);
    return e;
  }
  function winAct(op, tgt, extra, retry) {
    const qs = 'op=' + op + (tgt ? '&t=' + encodeURIComponent(tgt) : '') + (extra || '') + (retry ? ridP() : '') + cidP();
    return winReq(qs).catch(() => retry
      ? new Promise((r) => setTimeout(r, 400)).then(() => winReq(qs)).catch(() => ({ ok: false }))
      : { ok: false });
  }
  const PANE_FAILED = { kill: 'Could not close the pane', 'split-v': 'Could not split the pane', 'split-h': 'Could not split the pane', zoom: 'Could not maximize the pane', next: 'Could not switch pane' };
  function paneAct(a) {
    const p = winAct('pane', '', '&a=' + a, true);
    refocus();
    return p.then((r) => {
      if (!r || r.ok !== true) toast(PANE_FAILED[a] + (r && r.retry ? ' (still connecting: try again)' : ''));
      return r;
    }, (e) => { quiet(e); toast(PANE_FAILED[a]); });
  }
  function moveWindow(tgt, idx, name, fromWs, sessions) {
    const others = (sessions || []).filter((s) => s !== fromWs);
    closeSheet();
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center';
    const box = document.createElement('div'); box.className = 'c7box';
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Move ' + idx + ' ' + (name || '') + ' → workspace'; box.appendChild(hd);
    if (!others.length) {
      const e = document.createElement('div'); e.style.cssText = 'padding:10px 4px;opacity:.8'; e.textContent = 'No other workspace yet — create one from Nav first (＋ New workspace).'; box.appendChild(e);
    }
    others.forEach((s) => {
      const b = document.createElement('button'); b.className = 'c7it c7win'; b.textContent = '📁 ' + s;
      onTap(b, () => winAct('movews', tgt, '&s=' + encodeURIComponent(s)).then((r) => { toast(r && r.ok ? ('Moved to ' + s) : 'Move failed'); showWindows(fromWs); }));
      box.appendChild(b);
    });
    const back = document.createElement('button'); back.className = 'c7it'; back.textContent = '← Back'; onTap(back, () => showWindows(fromWs));
    box.appendChild(back);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Close'; onTap(cl, () => { closeSheet(); refocus(); });
    box.appendChild(cl); ov.appendChild(box);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
    document.body.appendChild(ov);
  }
  function setWs(s) { try { if (s) localStorage.setItem('termtetherWs', s); } catch (e) {} }
  let _myWs = 'main';
  function getTabWs() { try { return sessionStorage.getItem('termtetherTabWs') || ''; } catch (e) { return ''; } }
  const WS_NAME_OK = /^(?! )[A-Za-z0-9 ._-]{1,60}(?<! )$/;
  function setTabWs(s) { try { if (s && WS_NAME_OK.test(s)) sessionStorage.setItem('termtetherTabWs', s); else if (s) sessionStorage.removeItem('termtetherTabWs'); } catch (e) {} }
  let _wsKnown = false;
  try {
    const _p = new URLSearchParams(location.search);
    const _sa = _p.getAll('arg').find((x) => x.indexOf('cid:') !== 0);
    const _known = _sa || _p.get('ws') || getTabWs();
    if (_known) { _myWs = _known; _wsKnown = true; }
  } catch (e) { const _t = getTabWs(); if (_t) { _myWs = _t; _wsKnown = true; } }
  const wsHint = (key) => (_wsKnown ? '&' + key + '=' + encodeURIComponent(_myWs) : '');
  function syncWsUrl(s, keepWin) {
    try {
      if (!s || !window.history || !history.replaceState) return;
      const u = new URL(location.href);
      const cids = u.searchParams.getAll('arg').filter((a) => a.indexOf('cid:') === 0);
      u.searchParams.delete('arg');
      if (WS_NAME_OK.test(s)) u.searchParams.append('arg', s);
      cids.forEach((a) => u.searchParams.append('arg', a));
      if (!keepWin) u.searchParams.delete('win');
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    } catch (e) {}
  }
  let _wsGen = 0, _wsConn = 0, _wsUrlOwed = false, _wsClient = false;
  function setMyWs(s) { if (s) { _myWs = s; _wsKnown = true; _wsGen++; setWs(s); setTabWs(s); syncWsUrl(s, false); } }
  window.addEventListener('popstate', () => syncWsUrl(getTabWs(), false), true);
  function adoptAttachWs(tries, conn = _wsConn, gen = _wsGen) {
    const c = cidP();
    if (!c || conn !== _wsConn) return;
    getJson('/__termtether/lastws' + c.replace('&', '?')).then((d) => {
      if (conn !== _wsConn || cidP() !== c) return;
      if (d && d.from === 'client') _wsClient = true;
      if (gen !== _wsGen) return;
      if (!d || d.from !== 'client' || typeof d.ws !== 'string' || !d.ws) {
        if (d && d.from && tries > 0 && _wsUp && window.__termtetherDown !== true) setTimeout(() => adoptAttachWs(tries - 1, conn, gen), tries > ADOPT_SLOW ? 600 : 3000);
        return;
      }
      if (d.ws === _myWs && _wsKnown) return;
      _myWs = d.ws; _wsKnown = true; setWs(d.ws); setTabWs(d.ws);
      if (window.__TT_FG === false) _wsUrlOwed = true; else syncWsUrl(d.ws, false);
    }).catch(() => {});
  }
  let _wsUp = false;
  const ADOPT_SLOW = 200;
  function onWsConnSnap(st) {
    const up = !!(st && st.connected);
    const was = _wsUp; _wsUp = up;
    if (up && !was) { _wsConn++; _wsClient = false; adoptAttachWs(ADOPT_SLOW + 5); }
  }
  try { window.addEventListener('tt-term-open', () => { _wsConn++; _wsClient = false; _wsUp = true; adoptAttachWs(ADOPT_SLOW + 5); }); } catch (e) {}
  try {
    window.addEventListener('tt-fg', (e) => {
      if (e && e.detail && e.detail.fg === true && _wsUrlOwed) { _wsUrlOwed = false; syncWsUrl(getTabWs(), false); }
    });
  } catch (e) {}
  (function hookWsResync() {
    let n = 0;
    const bind = () => { const c = window.__termtetherConn; if (c && c.subscribe) { c.subscribe(onWsConnSnap); return true; } return false; };
    if (bind()) return;
    const id = setInterval(() => { if (bind() || ++n > 100) clearInterval(id); }, 50);
  })();
  try {
    const _wp = new URLSearchParams(location.search).get('win');
    if (_wp && /^\d{1,4}$/.test(_wp)) {
      let _wt = 0;
      const _selWin = () => switchWindow(_myWs + ':' + _wp).then((r) => { if ((!r || !r.ok) && _wt++ < 15) setTimeout(_selWin, 500); });
      setTimeout(_selWin, 700);
    }
  } catch (e) {}
  function editSheet(title, fields, onSave, onCancel) {
    closeSheet();
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center';
    const box = document.createElement('div'); box.className = 'c7box';
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = title; box.appendChild(hd);
    const doSave = () => onSave(inputs.map((el) => el.value.trim()));
    const inputs = fields.map((f) => {
      const l = document.createElement('div'); l.style.cssText = 'color:var(--ttmute);font-size:12px;margin:6px 2px 3px'; l.textContent = f.label; box.appendChild(l);
      const el = document.createElement('input'); el.type = 'text'; el.value = (f.value == null ? '' : String(f.value)); el.spellcheck = false;
      el.setAttribute('autocapitalize', 'off'); el.setAttribute('autocorrect', 'off');
      if (f.numeric) { el.setAttribute('inputmode', 'numeric'); el.setAttribute('pattern', '[0-9]*'); }
      el.style.cssText = 'width:100%;box-sizing:border-box;font-size:16px;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:8px;padding:10px';
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(); } });
      box.appendChild(el); return el;
    });
    const save = document.createElement('button'); save.className = 'c7it'; save.style.cssText = 'width:100%;margin:12px 0 0;font-size:16px;text-align:center;color:var(--ttok)'; save.textContent = '✓ Save';
    onTap(save, doSave); box.appendChild(save);
    const cancel = () => { if (onCancel) onCancel(); else { closeSheet(); refocus(); } };
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Cancel'; onTap(cl, cancel); box.appendChild(cl);
    ov.appendChild(box); ov.addEventListener('mousedown', (e) => { if (e.target === ov) cancel(); });
    document.body.appendChild(ov);
    setTimeout(() => { try { inputs[0].focus(); } catch (e) {} }, 50);
  }
  const { showWindows } = window.__ttTbParts.boxSwitcher(_tbApi);

  const TH = () => window.__ttShellTheme;
  const _tbTheme = window.__ttTbParts.themePane(_tbApi);
  const {
    applyTheme, onThemeChange, paneLayoutItems, showPane, showPaneJoin, showPanePull, showPaneSwap, showThemes,
    showVoices, voiceLabel,
  } = _tbTheme;
  function initTheme() {
    let local = ''; try { local = localStorage.getItem('termtetherTheme') || ''; } catch (e) {}
    applyTheme(local || 'default', false);
    if (!local) {
      _awaitCtrlReady(8000).then(() => {
        try {
          bootJson('/__termtether/prefs').then((d) => {
            let cur = ''; try { cur = localStorage.getItem('termtetherTheme') || ''; } catch (e) {}
            if (cur) return;
            if (d && d.theme && d.theme !== _tbTheme.curTheme) applyTheme(d.theme, true);
          }).catch(() => {});
        } catch (e) {}
      });
    }
  }

  const _lazy = {};
  let _lazyWant = null;
  function lazyPartUrl(src, asset) {
    if (!src || /^blob:/.test(src)) return '';
    return /\/toolbar\.js(\?|$)/.test(src) ? src.replace(/toolbar\.js(\?.*)?$/, asset) : '/__termtether/' + asset;
  }
  const lazyErr = (kind, detail) => Object.assign(new Error(kind + (detail ? ' ' + detail : '')), { kind, detail: detail || '' });
  function sri256(buf) {
    return crypto.subtle.digest('SHA-256', buf).then((d) => {
      const u = new Uint8Array(d); let b = '';
      for (let i = 0; i < u.length; i++) b += String.fromCharCode(u[i]);
      return 'sha256-' + btoa(b);
    });
  }
  function lazyWhy(u, want) {
    return fetch(u, { cache: 'no-store' }).then((r) => {
      if (!r.ok) return lazyErr('http', String(r.status));
      return r.arrayBuffer().then(sri256).then((h) => lazyErr(h === want ? 'run' : 'changed'));
    }, (x) => lazyErr('offline', x && x.message));
  }
  function loadPart(asset, keys) {
    const L = _lazy[asset] || (_lazy[asset] = { load: null, done: null });
    if (L.done) return Promise.resolve(L.done);
    if (L.load) return L.load;
    L.load = new Promise((ok, no) => {
      const want = (window.__ttLazySri || {})[asset];
      if (!/^sha256-[A-Za-z0-9+/]{43}=$/.test(want || '')) return no(lazyErr('unpinned'));
      const attach = () => {
        const P = window.__ttTbParts || {}, out = {};
        const miss = keys.find((k) => typeof P[k] !== 'function');
        if (miss) return no(lazyErr('run', miss));
        try { for (const k of keys) out[k] = P[k](_tbApi); } catch (e) { return no(lazyErr('run', e && e.message)); }
        L.done = out; ok(out);
      };
      const run = (src, integrity, done, fail) => {
        const s = document.createElement('script');
        if (integrity) s.integrity = integrity;
        s.src = src;
        s.onload = () => { done(); attach(); };
        s.onerror = () => { done(); fail(); };
        document.head.appendChild(s);
      };
      const u = lazyPartUrl(_tbSrc, asset);
      if (u) return run(u, want, () => {}, () => lazyWhy(u, want).then(no));
      _awaitCtrlReady(8000).then(() => imeBoxFetch('/__termtether/' + asset, true, window)).then((r) => {
        if (!r.ok) throw lazyErr('http', String(r.status));
        if (!/javascript/.test(r.headers.get('content-type') || '')) throw lazyErr('http', 'not JavaScript');
        return r.arrayBuffer();
      }).then((buf) => sri256(buf).then((h) => {
        if (h !== want) throw lazyErr('changed');
        const b = URL.createObjectURL(new Blob([buf], { type: 'text/javascript' }));
        run(b, '', () => URL.revokeObjectURL(b), () => no(lazyErr('run')));
      })).catch((e) => no(e && e.kind ? e : lazyErr('offline', e && e.message)));
    }).catch((e) => { throw Object.assign(e && e.kind ? e : lazyErr('offline'), { asset }); });
    L.load.catch(() => { L.load = null; });
    return L.load;
  }
  const LAZY_WHY = {
    offline: 'This page could not load it from your box',
    http: 'This TermTether did not send this page',
    changed: 'TermTether changed after this page loaded. Reload to get the matching version',
    run: 'This page did not start. Reload to load it again',
    unpinned: 'This copy of TermTether cannot check the page, so it was not opened. Reload to get a current copy',
  };
  const SETTINGS_PAGE = {
    'Sessions & sync': 'TermTether', 'Send feedback': 'Privacy & feedback', 'Notifications': 'Notifications',
    'Share with': 'Collaboration', 'Agents': 'TermTether', 'Agent access': 'TermTether',
    'Channels': 'TermTether', 'collaboration': 'Security', 'People': 'Collaboration', 'Telemetry': 'Privacy & feedback',
    'Export and import': 'TermTether', 'tmux': 'TermTether', 'HTTP Forwarding': 'TermTether', 'Updates': 'TermTether',
  };
  function loadFail(label, e) {
    const kind = (e && e.kind) || 'offline', clip = (v) => String(v || '').replace(/[^ -~]/g, '').slice(0, 120);
    const d = clip(e && e.detail), part = e && e.asset ? ' (part ' + clip(e.asset) + ')' : '';
    const text = kind === 'offline' ? LAZY_WHY.offline + (d ? ' (' + d + ')' : '') + part + '. Check this device\'s connection to the box, then try again.'
      : kind === 'http' ? LAZY_WHY.http + ' (' + d + ')' + part + '. If TermTether was just updated, reload.'
        : (LAZY_WHY[kind] || LAZY_WHY.offline) + part + '.';
    if (!e || e.asset !== 'settings-ui.js') return { text, help: '', send: null };
    let cli = '';
    try { cli = localStorage.getItem('termtetherCli') || ''; } catch (x) {}
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(cli)) cli = '';
    const help = 'Social is in this part. To turn Social on without this page, run `' + (cli || 'termtether') + ' social on` in a terminal on the box'
      + (cli ? '' : ' (`termtether-dev social on` on a dev install)') + '.';
    const msg = 'Could not open ' + label + ': ' + text + '\n\nDetails: kind: ' + kind + '; detail: ' + d + '; part: ' + clip(e.asset)
      + '; page: ' + (window.__TT_SIGNAL_HOST ? 'hosted' : 'box') + '\n';
    const send = () => fetch('/__termtether/feedback', {
      method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: msg, page: location.hostname }),
    }).then((r) => r.json().then((j) => r.ok && j && j.ok, () => false), () => false).then((ok) => {
      if (ok) { toast('Thanks — feedback sent ✓'); return; }
      writeClip(msg);
      toast('Could not send it from here either. The details are copied: paste them into Send feedback later.', 6000);
    });
    return { text, help, send };
  }
  function lazyFailed(label, e, retry) {
    const kind = (e && e.kind) || 'offline';
    const cat = SETTINGS_PAGE[label];
    const F = settingsFrame();
    const R = window.__ttShellRetry;
    let p = null, drop = null;
    const link = R && (kind === 'offline' || (kind === 'http' && /^50[234]$/.test(e.detail))) ? R.watch(null, (k, was, text) => {
      if (!p) return;
      if (p.isConnected === false) { link.stop(); return; }
      if (k === was) { p.textContent = text; return; }
      if (k !== 'wait' && was !== 'wait') return;
      link.stop(); drop();
      if (k === 'up') retry(); else lazyFailed(label, e, retry);
    }) : null;
    const wait = link ? link.text : '';
    const f = loadFail(label, e);
    const why = wait || f.text;
    const title = (wait ? 'Opening ' : 'Could not open ') + label;
    const fill = (box, back, shut) => {
      const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = title; box.appendChild(hd);
      p = document.createElement('div'); p.style.cssText = 'font-size:13px;margin:4px 2px 10px;line-height:1.4';
      p.textContent = why; box.appendChild(p);
      const btn = (t, fn, cls) => { const b = document.createElement('button'); b.className = cls || 'c7it'; b.textContent = t; onTap(b, fn); box.appendChild(b); return b; };
      if (wait) p.setAttribute('role', 'status');
      else {
        if (f.help) { const h = document.createElement('div'); h.style.cssText = p.style.cssText; h.textContent = f.help; box.appendChild(h); btn('Send feedback', f.send).setAttribute('data-tt-part', 'load-feedback'); }
        btn('↻ Try again', () => { drop(); retry(); });
        if (kind !== 'offline') btn('⟳ Reload', () => { try { location.reload(); } catch (x) {} });
      }
      btn(back, shut, 'c7close');
    };
    const framed = !!(cat && F && typeof F.open === 'function');
    const soloFn = cat && !deskOn() && window.__ttSettingsBox;
    if (framed || typeof soloFn === 'function') {
      const spec = { title: title, category: cat };
      const box = framed ? F.open(spec) : soloFn(spec);
      drop = () => { if (framed && F.back) F.back(); else if (box._page) box._page.remove(); };
      fill(box, 'Back', () => drop());
      return;
    }
    closeSheet();
    drop = closeSheet;
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center';
    const box = document.createElement('div'); box.className = 'c7box';
    fill(box, 'Close', () => { closeSheet(); refocus(); });
    ov.appendChild(box);
    ov.addEventListener('mousedown', (ev) => { if (ev.target === ov) closeSheet(); });
    document.body.appendChild(ov);
  }
  function viaSettingsUi(label, fn) {
    const go = () => loadSettingsUi().then(fn, (e) => lazyFailed(label, e, go));
    return go;
  }
  function lazyEntry(asset, keys, key, name, label) {
    const entry = function () {
      const L = _lazy[asset];
      if (L && L.done) return L.done[key][name].apply(this, arguments);
      const args = Array.prototype.slice.call(arguments), want = _lazyWant = {};
      const slow = setTimeout(() => { if (_lazyWant === want) toast('Opening ' + label + '…'); }, 400);
      loadPart(asset, keys).then((out) => {
        clearTimeout(slow);
        if (_lazyWant === want) out[key][name].apply(null, args);
      }, (e) => {
        clearTimeout(slow);
        if (_lazyWant === want) lazyFailed(label, e, () => entry.apply(null, args));
      });
    };
    return entry;
  }

  const _SHEETS = ['toolbar-sheets.js', ['settingsSheets', 'telemetrySheets', 'backupSheet', 'tmuxSheet', 'quickstartSheet']];
  const sheetsEntry = (key, name, label) => lazyEntry(_SHEETS[0], _SHEETS[1], key, name, label);
  const showBoxSettings = sheetsEntry('settingsSheets', 'showBoxSettings', 'Sessions & sync');
  const showFeedback = sheetsEntry('settingsSheets', 'showFeedback', 'Send feedback');
  const showNotifications = sheetsEntry('settingsSheets', 'showNotifications', 'Notifications');
  const showShare = sheetsEntry('settingsSheets', 'showShare', 'Share with');
  const withInfo = sheetsEntry('settingsSheets', 'withInfo', 'Settings');
  const showAgents = sheetsEntry('telemetrySheets', 'showAgents', 'Agents');
  const showBoxMcp = sheetsEntry('telemetrySheets', 'showBoxMcp', 'Agent access');
  const showChannels = sheetsEntry('telemetrySheets', 'showChannels', 'Channels');
  const showCollab = sheetsEntry('telemetrySheets', 'showCollab', 'collaboration');
  const showPeople = sheetsEntry('telemetrySheets', 'showPeople', 'People');
  const showTelemetry = sheetsEntry('telemetrySheets', 'showTelemetry', 'Telemetry');
  const showBackup = sheetsEntry('backupSheet', 'showBackup', 'Export and import');
  const showTmux = sheetsEntry('tmuxSheet', 'showTmux', 'tmux');
  const setupWindow = sheetsEntry('telemetrySheets', 'setupWindow', 'collaboration');
  const showQuickstart = sheetsEntry('quickstartSheet', 'showQuickstart', 'Feature highlights');
  let _qs = null;
  onRoleChange((o) => { if (o) getJson('/__termtether/quickstart').then((d) => { _qs = d; if (d && d.show) setTimeout(() => loadPart(_SHEETS[0], _SHEETS[1]).then((x) => x.quickstartSheet.showQuickstart(1), quiet), 1500); }, quiet); });
  let _parts = null;
  const _partsRan = new Set();
  let _partResume = {};
  const readParts = () => getJson('/__termtether/parts').then((d) => {
    _parts = d && Array.isArray(d.parts) ? d.parts : []; _partsKept = false;
    if (d && Array.isArray(d.parts)) { dropPartStores(_parts.map((p) => String(p && p.name))); partsSeenSave(_parts); }
    const now = [];
    _parts.forEach((p) => { const n = String(p && p.name); if (!_partsRan.has(n)) { _partsRan.add(n); now.push(n); runBoxPart(p); } });
    return now;
  }, (e) => { quiet(e); return []; });
  onRoleChange((o) => { if (o && !_parts) readParts(); });
  let _partsKept = false;
  const PARTS_SEEN = 'termtetherPartsSeen', OWNER_SEEN = 'termtetherOwnerSeen', PARTS_CACHE = 'tt-parts-v1';
  const _whoNow = () => (_K().who ? _K().who() : '');
  const partCacheUrl = (sri) => 'https://tt.parts/v1/' + encodeURIComponent(String(sri));
  onRoleAnswer((owner) => {
    const who = _whoNow();
    if (!owner) dropPartStores(); else if (who) try { localStorage.setItem(OWNER_SEEN, who); } catch (e) {}
    if (!_partsKept) return;
    if (owner) { readParts(); return; }
    const was = _parts; _parts = null; _partsKept = false;
    was.forEach((p) => dropPart(String(p && p.name)));
  });
  function partsSeenSave(list) {
    try {
      const keep = list.map((p) => ({ name: String(p && p.name), pages: (p && Array.isArray(p.pages) ? p.pages : []).map((g) => ({ url: String(g && g.url), sri: String(g && g.sri) })) }));
      localStorage.setItem(PARTS_SEEN, JSON.stringify(keep));
      const sris = new Set(); keep.forEach((p) => p.pages.forEach((g) => sris.add(partCacheUrl(g.sri))));
      if (typeof caches !== 'undefined') caches.open(PARTS_CACHE).then((c) => c.keys().then((ks) => Promise.all(ks.filter((k) => !sris.has(k.url)).map((k) => c.delete(k))))).catch(quiet);
    } catch (e) { quiet(e); }
  }
  function partBytesKeep(sri, buf) {
    try { if (typeof caches !== 'undefined') caches.open(PARTS_CACHE).then((c) => c.put(partCacheUrl(sri), new Response(buf.slice(0)))).catch(quiet); } catch (e) { quiet(e); }
  }
  function partBytesRead(sri) {
    if (typeof caches === 'undefined') return Promise.reject(lazyErr('http'));
    return caches.open(PARTS_CACHE).then((c) => c.match(partCacheUrl(sri))).then((r) => { if (!r) throw lazyErr('http'); return r.arrayBuffer(); });
  }
  (function partsOffline() {
    let off = false, seen = null;
    try { const o = window.__ttOffline; off = !!(o && o.hash && o.who) && localStorage.getItem(OWNER_SEEN) === o.who; seen = off ? JSON.parse(localStorage.getItem(PARTS_SEEN) || 'null') : null; } catch (e) { off = false; }
    const list = Array.isArray(seen) ? seen : [];
    try {
      Object.defineProperty(window, '__ttOfflineParts', { value: Object.freeze(off ? list.flatMap((p) => p.pages.map((g) => Object.freeze({ name: p.name, sri: g.sri }))) : []), writable: false, configurable: false, enumerable: false });
    } catch (e) { return; }
    if (!off) return;
    holdRole();
    Promise.resolve().then(() => {
      if (!roleHeld()) return;
      _parts = list; _partsKept = true;
      setRole('owner');
      list.forEach((p) => { const n = String(p && p.name); if (!_partsRan.has(n)) { _partsRan.add(n); runBoxPart(p, true); } });
    });
  })();
  let _partRerun = null;
  function partSettingSaved(key, on) {
    if (!Array.isArray(_parts)) return Promise.resolve();
    const owns = (p) => p && Array.isArray(p.settings) && p.settings.some((s) => s && s.key === key);
    return readParts().then((now) => {
      const p = (_parts || []).find(owns);
      if (!p) return null;
      const name = String(p.name);
      if (!on) { dropPart(name); return null; }
      if (now.indexOf(name) >= 0 || _partViews.some((v) => v.name === name) || _partRerun === name) return null;
      _partRerun = name;
      return runBoxPart(p).then(() => { if (_partRerun === name) _partRerun = null; });
    });
  }
  const _partGen = {};
  function dropPartStores(keep) {
    if (!Array.isArray(keep)) Object.keys(_partGen).forEach(dropPart);
    return _K().dropKept ? _K().dropKept(keep) : Promise.resolve([]);
  }
  window.addEventListener('storage', (e) => {
    if (!e || e.key !== OWNER_SEEN || e.newValue !== null) return;
    dropPartStores();
    _parts = null; _partsRan.clear(); _partResume = {};
    askRoleAgain().then((o) => { if (o && !_parts && _whoNow()) readParts(); }).catch(quiet);
  });
  function runBoxPart(p, fromDevice) {
    const name = String(p && p.name), gen = _partGen[name] = (_partGen[name] || 0) + 1;
    const skip = (!fromDevice && _partResume[name]) || [], done = [];
    delete _partResume[name];
    return (p && Array.isArray(p.pages) ? p.pages : []).reduce((prev, g) => prev.then(() => skip.indexOf(String(g && g.sri)) >= 0 || Promise.resolve().then(() => {
      if (String(g && g.url).indexOf('/__termtether/p/' + name + '/')) throw lazyErr('http');
      return (_imeOffOrigin && !fromDevice ? _awaitCtrlReady(8000) : 0);
    }).then(() => (fromDevice ? partBytesRead(g.sri) : imeBoxFetch(g.url, _imeOffOrigin, window).then((r) => r.arrayBuffer()))).then((buf) => sri256(buf).then((h) => new Promise((ok, no) => {
      if (h !== g.sri) return no(lazyErr('changed'));
      if (!fromDevice) partBytesKeep(g.sri, buf);
      const b = URL.createObjectURL(new Blob([buf], { type: 'text/javascript' })), s = document.createElement('script');
      s.src = b;
      s.onload = () => { URL.revokeObjectURL(b); s.remove(); ok(); };
      s.onerror = () => { URL.revokeObjectURL(b); s.remove(); no(lazyErr('run')); };
      document.head.appendChild(s);
    }))).then(() => { done.push(String(g && g.sri)); })), Promise.resolve()).then(() => {
      const f = (window.__ttTbParts || {})['part:' + name];
      if (typeof f === 'function') f(partApi(name, gen));
    }).catch((e) => { if (fromDevice) { _partsRan.delete(name); _partResume[name] = done; } quiet(e); });
  }
  const partApi = (name, gen) => {
    const cur = () => _partGen[name] === gen;
    return Object.create(_tbApi, {
      partView: { value: (o) => cur() && partView(name, o) },
      onPartEvent: { value: (f) => (cur() ? onPartEvent(name, f) : () => {}) },
      onPartDrop: { value: (f) => { if (cur() && typeof f === 'function') (_partStop[name] = _partStop[name] || []).push(f); } },
      isCurrent: { value: cur },
      partSettingSaved: { value: undefined },
    });
  };
  const _partViews = [], _partViewSubs = [], _partHear = {}, _partStop = {};
  const partListed = (name) => Array.isArray(_parts) && _parts.some((p) => p && p.name === name);
  const inertOk = () => { try { const H = window.HTMLElement; return !!(H && H.prototype && 'inert' in H.prototype); } catch (e) { return false; } };
  const partIcon = (i) => { const n = (window.__ttShellIcons || {}).names; return Array.isArray(n) && n.indexOf(i) >= 0 ? i : 'more'; };
  function partView(name, o) {
    name = String(name); o = o || {};
    if (!partListed(name) || !Object.prototype.hasOwnProperty.call(window.__ttShellViews || {}, name) || _partViews.some((v) => v.name === name)) return false;
    _partViews.push({ name, title: String(o.title || name).slice(0, 40), icon: partIcon(o.icon), ...(o.full === true && inertOk() ? { full: true } : {}) });
    _partViewSubs.slice().forEach((f) => { try { f(_partViews.slice()); } catch (e) {} });
    return true;
  }
  function dropPart(name) {
    const stop = _partStop[name] || [];
    delete _partStop[name]; delete _partResume[name];
    _partGen[name] = (_partGen[name] || 0) + 1;
    stop.forEach((f) => { try { f(); } catch (e) {} });
    delete _partHear[name];
    try { if (window.__ttShellViews) delete window.__ttShellViews[name]; } catch (e) {}
    const i = _partViews.findIndex((v) => v.name === name);
    if (i < 0) return;
    _partViews.splice(i, 1);
    _partViewSubs.slice().forEach((f) => { try { f(_partViews.slice()); } catch (e) {} });
  }
  function onPartViews(f) {
    if (typeof f !== 'function') return;
    _partViewSubs.push(f);
    if (_partViews.length) try { f(_partViews.slice()); } catch (e) {}
  }
  function onPartEvent(name, f) {
    name = String(name);
    if (!partListed(name) || typeof f !== 'function') return () => {};
    const l = _partHear[name] = _partHear[name] || [];
    l.push(f);
    return () => { const i = l.indexOf(f); if (i >= 0) l.splice(i, 1); };
  }
  function partEvent(what, fields) {
    const l = typeof what === 'string' && Object.prototype.hasOwnProperty.call(_partHear, what) ? _partHear[what] : null;
    if (!l) return;
    const ev = {};
    for (const k of Object.keys(fields || {})) if (k !== 'type') ev[k] = fields[k];
    ev.what = what;
    l.slice().forEach((f) => { try { f(Object.assign({}, ev)); } catch (e) {} });
  }
  function loadFwdSheet() {
    if (window.__ttFwdSheet) return Promise.resolve(window.__ttFwdSheet);
    return loadPart(_SHEETS[0], _SHEETS[1]).then(() => {
      if (!window.__ttFwdSheet) throw lazyErr('run', 'fwdSheet');
      return window.__ttFwdSheet;
    });
  }
  function loadFilesTree() {
    return window.__ttFilesTree ? Promise.resolve(window.__ttFilesTree) : loadPart(_SHEETS[0], _SHEETS[1]).then(() => window.__ttFilesTree);
  }
  function loadPathPane() {
    if (window.__ttPathPane) return Promise.resolve(window.__ttPathPane);
    return loadPart(_SHEETS[0], _SHEETS[1]).then(() => {
      if (!window.__ttPathPane) throw lazyErr('run', 'pathPane');
      return window.__ttPathPane;
    });
  }
  function loadSettingsUi() {
    if (window.__ttSettingsView && window.__ttSettingsFrame) return Promise.resolve(window.__ttSettingsView);
    return loadPart('settings-ui.js', []).then(() => {
      if (!window.__ttSettingsView || !window.__ttSettingsFrame) throw lazyErr('run', 'settingsUi');
      const F = window.__ttSettingsFrame;
      if (F.setEnsure) F.setEnsure(() => showSettings());
      if (F.setWiden && typeof window.__ttSettingsWiden === 'function') F.setWiden(window.__ttSettingsWiden);
      return window.__ttSettingsView;
    });
  }
  if (window.__ttLinkMode === true) {
    let n = 0;
    const go = () => Promise.resolve(window.__ttCtrlReady).then(() => loadPart('link-mode.js', [])).then(() => {
      if (window.__ttLink) window.__ttLink.start();
    }, () => { if (++n < 5) setTimeout(go, 3000 * n); });
    go();
  }

  function showSettings() {
    if (deskOn()) { closeSheet(); _shell.show('settings', { refresh: true }); return; }
    if (_phone) { _phone.sheet('settings', { refresh: true }); return; }
    toast('Settings unavailable');
  }
  if (window.__ttSettingsFrame && window.__ttSettingsFrame.setEnsure) window.__ttSettingsFrame.setEnsure(() => showSettings());

  let _snipList = [];

  const {
    aiFix, aiModelShort, clearFix, editSnippet, showAIModel, showSnippets,
  } = window.__ttTbParts.snippets(_tbApi);

  const { create } = window.__ttTbParts.toggle(_tbApi);
  window.__ttToggle = { create };

  const {
    boxMcpView, runSnippet, settingsRows, showUpdates,
  } = window.__ttTbParts.settingsHub(_tbApi);
  const updatesUi = viaSettingsUi('Updates', () => showUpdates(false));
  const feedbackUi = viaSettingsUi('Send feedback', () => showFeedback());

  const {
    dockCompose, hintRestorableDraft, pruneStaleDrafts, saveDraft, showCompose, showTalk,
  } = window.__ttTbParts.compose(_tbApi);

  function onTap(el, fn) {
    let sx = 0, sy = 0, moved = false, touched = false;
    el.addEventListener('touchstart', (e) => {
      touched = true; moved = false; const t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      const t = e.touches[0];
      if (Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10) moved = true;
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (!moved) { e.preventDefault(); fn(); }
      setTimeout(() => { touched = false; }, 400);
    });
    el.addEventListener('click', (e) => { e.preventDefault(); if (touched) return; fn(); });
  }

  function twoTap(btn, armedLabel, hint, doIt) {
    const tgt = btn._ttLabel || btn;
    const orig = tgt.textContent; let armed = false, t = null;
    const arm = (on) => { armed = on; tgt.textContent = on ? armedLabel : orig; if (btn.classList) btn.classList.toggle('c7armed', on); };
    onTap(btn, () => {
      if (armed) { clearTimeout(t); arm(false); doIt(); return; }
      arm(true); if (hint) toast(hint);
      t = setTimeout(() => arm(false), 3000);
    });
  }

  const TMUX_ICON_ONLY = true;
  const _coarsePtr = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const TMUX_ICON_ONLY_EFF = TMUX_ICON_ONLY && _coarsePtr;
  function mkBtn(label, fn, iconOnly) {
    const b = document.createElement('button');
    b.className = 'c7b';
    if (iconOnly) {
      const glyph = label.split(/\s+/)[0];
      b.textContent = glyph; b.title = label; b.setAttribute('aria-label', label);
      b.classList.add('c7ico');
    } else {
      b.textContent = label;
    }
    onTap(b, () => { fn(b); refocus(); });
    return b;
  }

  function fitEssRow() {
    const row = document.querySelector('#termtetherbar .c7ess');
    if (!row) return;
    const btns = Array.prototype.slice.call(row.querySelectorAll('button.c7b'));
    if (!btns.length) return;
    const vis = row.clientWidth;
    if (!vis) return;
    const gap = parseFloat(getComputedStyle(row).columnGap || '0') || 0;
    btns.forEach((b) => { b.style.flex = '0 0 auto'; b.style.width = 'auto'; });
    const base = btns.map((b) => b.getBoundingClientRect().width);
    let k = 0, acc = 0;
    for (let i = 0; i < base.length; i++) {
      const add = base[i] + (i ? gap : 0);
      if (acc + add <= vis + 0.5) { acc += add; k = i + 1; } else break;
    }
    k = Math.max(1, k);
    const sumK = base.slice(0, k).reduce((a, b) => a + b, 0);
    const f = sumK > 0 ? (vis - (k - 1) * gap) / sumK : 1;
    btns.forEach((b, i) => { b.style.width = ''; b.style.flex = '0 0 ' + (base[i] * f) + 'px'; });
  }
  let _fitT = null;
  function refitEss() { clearTimeout(_fitT); _fitT = setTimeout(fitEssRow, 120); }

  function setNotifBadge(count) {
    _notifCount = count || 0;
    const b = document.getElementById('termtether-listbtn');
    if (b && b.classList.contains('tttab') && _phone && _phone.badge && _phone.badge(_notifCount)) { /* empty */ }
    else if (b) {
      let dot = b.querySelector('.c7ndot');
      if (!_notifCount) { if (dot) dot.remove(); }
      else { if (!dot) { dot = document.createElement('span'); dot.className = 'c7ndot'; b.appendChild(dot); } dot.textContent = _notifCount > 9 ? '9+' : String(_notifCount); }
    }
    updateGripBadge();
    if (_shell) _shell.badge(_notifCount);
  }
  function updateGripBadge() {
    const bar = document.getElementById('termtetherbar'); if (!bar || !_gripBadge) return;
    const show = _notifCount > 0 && bar.classList.contains('collapsed');
    _gripBadge.style.display = show ? '' : 'none';
    if (show) {
      const label = _notifCount + (_notifCount === 1 ? ' notification' : ' notifications') + ' — open the list';
      _gripBadge.title = label; _gripBadge.setAttribute('aria-label', label);
    }
  }
  const OPENFILES_DUP_MS = 3000;
  let _lastOpenFiles = { key: '', at: 0 };
  function onOpenFiles(path, session) {
    if (!path || (session && session !== _myWs)) return;
    const key = (session || '') + '\n' + path, at = Date.now();
    if (key === _lastOpenFiles.key && at - _lastOpenFiles.at < OPENFILES_DUP_MS) return;
    _lastOpenFiles = { key, at };
    browseFiles(path);
  }
  function hookNotifEvents() {
    if (!window.__TT_SIGNAL_HOST) try {
      const es = new EventSource('/__termtether/events');
      es.onmessage = (e) => {
        let d; try { d = JSON.parse(e.data); } catch (x) { return; }
        if (d.type === 'snapshot') setNotifBadge(d.notifCount || (d.notifs ? d.notifs.length : 0));
        else if (d.type === 'notifs') setNotifBadge(d.count || 0);
        else if (d.type === 'openfiles') onOpenFiles(d.path, d.session);
        else if ((d.type === 'chat' || d.type === 'social') && window.__ttChat) window.__ttChat.push(d);
        else if (d.type === 'part-event') partEvent(d.what, d);
        if ((d.type === 'event' || d.type === 'notifs') && _store && _store.wanted()) _store.soon();
      };
    } catch (e) {}
    try {
      const mb = window.__ttMultibox;
      if (mb && mb.listenEvents) mb.listenEvents((ev) => {
        if (ev.what === 'openfiles') onOpenFiles(ev.path, ev.session);
        else if (ev.what === 'event' && _store && _store.wanted()) _store.soon();
        else if (ev.part) partEvent(ev.what, ev.part);
      });
    } catch (e) {}
    try {
      const mb = window.__ttMultibox;
      if (mb && mb.listenAlerts) mb.listenAlerts((a) => { if (typeof a.total === 'number') setNotifBadge(a.total); if (_store && _store.wanted()) _store.soon(); });
    } catch (e) {}
    whenRole((o) => { if (o) liveJson('/__termtether/notifs').then((d) => setNotifBadge(d.count || 0)).catch(() => {}); });
    whenRole((o) => { if (o && window.__ttChatPresence) window.__ttChatPresence.start(); });
    loadRole().then(() => { applyLoadStrip(); onRoleChange(() => { applyLoadStrip(); }); }).catch(quiet);
  }

  const LOAD_STRIP_KEY = 'termtetherLoadStrip';
  function loadStripPref() {
    const ok = (v) => v === 'mid' || v === 'side' || v === 'off';
    try { const q = new URLSearchParams(location.search).get('loadstrip'); if (ok(q)) return q; } catch (e) {}
    let v = null; try { v = localStorage.getItem(LOAD_STRIP_KEY); } catch (e) {}
    if (v === 'off' || (!ok(v) && v !== 'on' && (window.innerWidth || 0) < 600)) return 'off';
    return loadStripAt();
  }
  function loadStripState() { const s = window.__ttLoadStrip; return s ? s.state() : 'unloaded'; }
  let _loadStripCb = null;
  function applyLoadStrip(onState) {
    if (onState) _loadStripCb = onState;
    const at = loadStripPref(), s = window.__ttLoadStrip;
    if (at === 'off' || !ownerUiShows('loadStrip', _isOwner)) { if (s) s.stop(); return Promise.resolve(false); }
    return loadPart('load-strip.js', []).then(() => {
      window.__ttLoadStrip.start({ at, settings: openLoadSettings, onState: (st) => { if (_loadStripCb) try { _loadStripCb(st); } catch (e) {} } });
      return true;
    }, (e) => { quiet(e); return false; });
  }
  function openLoadSettings(n) {
    if (!n) showSettings();
    const f = window.__ttOpenSettingsSection;
    if (typeof f !== 'function') { if ((n | 0) < 30) setTimeout(() => openLoadSettings((n | 0) + 1), 100); return; }
    f('box');
    const r = document.querySelector('[data-ttid="loadStrip"]');
    if (r && r.scrollIntoView) r.scrollIntoView({ block: 'center' });
  }
  function setLoadStrip(v, onState) {
    if (v) try { localStorage.setItem(LOAD_STRIP_KEY, v); } catch (e) {}
    return applyLoadStrip(onState);
  }
  function loadStripAt() { let v = null; try { v = localStorage.getItem(LOAD_STRIP_KEY + 'Placed'); } catch (e) {} return v === 'mid' ? 'mid' : 'side'; }
  function saveLoadStripAt(v) { try { localStorage.setItem(LOAD_STRIP_KEY + 'Placed', v === 'mid' ? 'mid' : 'side'); } catch (e) {} }

  function rebuildRows(barEl) {
    const bar = barEl || document.getElementById('termtetherbar'); if (!bar) return;
    let rowE = bar.querySelector('.c7row.c7ess');
    const rowT = bar.querySelector('.c7row:not(.c7ess)');
    if (!rowT) return;
    if (!rowE) { rowE = document.createElement('div'); rowE.className = 'c7row c7ess'; bar.insertBefore(rowE, rowT); }
    rowT.innerHTML = '';
    rowE.innerHTML = '';
    orderedEss().forEach(([l, f]) => {
      if (l === '🎙' && deskOn()) return;
      const b = mkBtn(l, f);
      if (['↑', '↓', '←', '→'].includes(l)) b.classList.add('c7arrow');
      if (l === '⇧') { _shiftBtn = b; setShiftBtn(_shiftArmed); }
      else if (l === 'Ctrl') { _ctrlBtn = b; setModBtn(b, _ctrlArmed); }
      else if (l === 'Alt') { _altBtn = b; setModBtn(b, _altArmed); }
      rowE.appendChild(b);
    });
    if (_phone) _phone.renderTabs(rowT, orderedTmux());
    else orderedTmux().forEach(([l, f]) => { const b = mkBtn(l, f, TMUX_ICON_ONLY_EFF); if (l === NAV_ID) { b.id = 'termtether-listbtn'; b.style.position = 'relative'; } rowT.appendChild(b); });
    setNotifBadge(_notifCount);
    requestAnimationFrame(fitEssRow); setTimeout(fitEssRow, 60);
  }

  onRoleChange(() => rebuildRows());

  function gripStripHeight(el) {
    try {
      const v = parseFloat(getComputedStyle(el).getPropertyValue('--c7griph'));
      if (v > 0) return v;
    } catch (e) {}
    return 28;
  }

  const _shellApi = {
    toast, refocus, closeSheet, editSheet, paneAct, onTap,
    fit: () => { try { window.term && window.term.fit && window.term.fit(); } catch (e) {} },
    menu: (x, y, items, opts) => { if (_openMenu) _openMenu(x, y, items, opts); },
    onConn: (fn) => { try { const c = window.__termtetherConn; if (c && c.subscribe) return c.subscribe(fn); } catch (e) {} return () => {}; },
    serverVersion: () => liveJson('/__termtether/server-version'),
    showUpdates: () => (ownerUiShows('updates', isOwnerUi()) ? updatesUi() : ownerOnlyToast()),
    showCompose: () => showCompose(),
    dockCompose: (o) => dockCompose(o),
    loadFwd: () => loadFwdSheet(),
    showTalk: showTalk,
    onVoice: (fn) => {
      try {
        const c = window.__ttVoiceCall;
        if (c && typeof c.subscribe === 'function') return c.subscribe(fn);
      } catch (e) {}
      try { fn({ st: 'idle' }); } catch (e2) {}
      return () => {};
    },
    showFeedback: () => (ownerUiShows('feedback', isOwnerUi()) ? feedbackUi() : ownerOnlyToast()),
    isOwner: () => isOwnerUi(),
    onPartViews: (fn) => onPartViews(fn),
    toggleKeys: () => _toggleDeskKeys && _toggleDeskKeys(),
    keysOn: () => !!_deskKeys,
    confirmCloses: () => confirmCloses(),
    restoreAlarm: () => getJson('/__termtether/restore-alarm'),
    ackRestoreAlarm: (key) => postBody('/__termtether/restore-alarm', { key }),
    saveGapRetry: () => postBody('/__termtether/restore-alarm', { action: 'save-gap-retry' }),
    dismissSaveGap: (key) => postBody('/__termtether/restore-alarm', { action: 'save-gap-dismiss', key }),
    reinstallHooks: () => postBody('/__termtether/server-update', {}),
    termNotice: () => getJson('/__termtether/term-notice'),
    loadWindows: () => winsLoad(),
    loadNames: () => winsReq('?names=1').then((d) => ({ ok: true, names: !!(d && d.names), windows: (d && d.windows) || [], sessions: (d && d.sessions) || [] }))
      .catch(() => ({ ok: false })),
    loadNotifs: () => liveJson('/__termtether/notifs').then((d) => ({ ok: true, notifs: (d && d.notifs) || [] })).catch(() => ({ ok: false, notifs: [] })),
    winsErrText: (res) => winsErrText(res),
    pruneDrafts: (reported) => pruneStaleDrafts(reported),
    setBadge: (n) => setNotifBadge(n),
    clearNotif: (win) => { bootDrop('/__termtether/notifs'); return fetch('/__termtether/notifs?op=clear&win=' + encodeURIComponent(win), { method: 'POST', cache: 'no-store' }).catch(() => {}); },
    myWs: () => _myWs,
    setMyWs: (s) => setMyWs(s),
    switchWin: (target, session, done, pane) => switchWindowNow(target, () => { setMyWs(session); if (done) done(); }, pane),
    winAct: (op, tgt, extra, retry) => winAct(op, tgt, extra, retry),
    hookSheetKeyboard: (ov) => hookSheetKeyboard(ov),
    newWindowChoices: () => winAct('choices', '', ''),
    moveWindow: (tgt, idx, name, fromWs, sessions) => moveWindow(tgt, idx, name, fromWs, sessions),
    openWinNewWindow: (s, i) => openWinNewWindow(s, i),
    openWsTab: (ws) => { const u = ttBoxUrl('?arg=' + encodeURIComponent(ws)); try { window.open(u, '_blank', 'noopener'); } catch (e) { location.href = u; } toast('Opening ' + ws + ' in a new tab'); },
    agentIconEl: (c) => agentIconEl(c),
    sortMode: () => _winSort,
    setSortMode: (m) => { _winSort = (m === 'index' || m === 'alpha') ? m : 'alerts'; try { localStorage.setItem('termtetherWinSort', _winSort); } catch (e) {} },
    boxes: {
      current: () => ttHandle(),
    },
    listDir: (path) => getJson('/__termtether/ls?path=' + encodeURIComponent(path || '')),
    pickFiles: (dir) => pickFiles(dir),
    loadFilesTree: () => loadFilesTree(),
    dlFile: (fp, name) => dlUrl('/__termtether/dl?path=' + encodeURIComponent(fp), 'Downloading ' + name + '…'),
    previewOf: (fp, ent) => {
      const st = _paths && window.__ttPathOpen.previewStat ? window.__ttPathOpen.previewStat(fp, ent) : null;
      return st && _paths.viewable(st) ? st : null;
    },
    preview: (st, sibs) => { if (_paths && st) _paths.open({ st, sibs }, 'view'); },
    dlZip: (dir) => {
      const name = String(dir).split('/').filter(Boolean).pop() || 'folder';
      if (_paths) return _paths.open({ st: { type: 'dir', path: String(dir), name } }, 'zip');
      return dlUrl('/__termtether/zip?path=' + encodeURIComponent(dir), 'Zipping ' + name + ' — downloading…');
    },
    copyText: (t) => { writeClip(t); toast('Copied'); },
    openPath: (fp, where) => fetch('/__termtether/open?path=' + encodeURIComponent(fp) + '&where=' + encodeURIComponent(where) + wsHint('ws') + cidP(), { method: 'POST', cache: 'no-store' })
      .then((r) => r.json().catch(() => ({})).then((d) => (r.ok && d && d.ok) ? d : { ok: false, error: notReached(r, d) || (d && d.error) || ('http ' + r.status) }))
      .catch(() => ({ ok: false, error: 'box unreachable' }))
      .then((d) => { if (d.ok) refocus(); else toast('Could not open: ' + d.error); return d; }),
    fsop: (b) => fsPost('/__termtether/fsop', 'application/json', JSON.stringify(b)),
    uploadTo: (f, dir) => fsPost('/__termtether/upload?name=' + encodeURIComponent(f.name) + '&dir=' + encodeURIComponent(dir) + '&keep=1', f.type || 'application/octet-stream', f),
    boxSetting: (k) => getJson('/__termtether/settings').then((d) => ((d && d.settings) || []).filter((x) => x.key === k).map((x) => x.value)[0]),
    showHidden: () => _showHidden,
    fmtBytes: (n) => fmtBytes(n),
    snippetsGet: () => getJson('/__termtether/snippets'),
    snippetsPost: (body) => postBody('/__termtether/snippets', body),
    setSnipList: (l) => { _snipList = l || []; },
    runSnippet: (t) => runSnippet(t),
    pasteText: (t) => exitCopyThen(() => { key('\x1b[200~' + t + '\x1b[201~'); refocus(); }),
    editSnippet: (title, label, text, onSave) => editSnippet(title, label, text, onSave),
    settingsRows: (item, onlyId) => settingsRows(item, onlyId),
    loadSettingsUi: () => loadSettingsUi(),
    loadFail: (label, e) => loadFail(label, e),
    onTheme: (fn) => onThemeChange(fn),
    onRole: (fn) => onRoleChange(fn),
    paneKill: () => paneAct('kill'),
    paneBreak: () => breakPaneOut(),
    paneJoin: () => showPaneJoin(),
    panePull: () => showPanePull(),
    paneSwap: () => showPaneSwap(),
    layoutItems: (x, y) => paneLayoutItems(x, y),
  };
  try {
    const V = window.__ttVoiceCall;
    V.w = winsLoad;
    V._o = V.open;
    V.open = function () {
      const a = arguments;
      loadPart(_SHEETS[0], _SHEETS[1]).then(() => V.go(a), () => V._o.apply(V, a));
    };
  } catch (e) {}

  function build() {
    if (document.getElementById('termtetherbar')) return;
    if (!document.getElementById('termtetherbarcss')) { const style = document.createElement('style'); style.id = 'termtetherbarcss'; style.textContent = CSS.replace(/#termtethercompose/g, ':is(#termtethercompose,.ttcompose)');
      document.head.appendChild(style); }
    const bar = document.createElement('div'); bar.id = 'termtetherbar';
    const grip = document.createElement('div'); grip.className = 'c7grip'; grip.innerHTML = '<span class="c7wm">termtether</span> <span class="c7wmst" style="color:var(--ttdim)">·</span>';
    const rowT = document.createElement('div'); rowT.className = 'c7row';
    const Mo = window.__ttShellModel;
    const wideMq = window.matchMedia ? window.matchMedia('(min-width: 760px)') : null;
    const isDesk = () => !!(Mo && Mo.deskMode(window) && _shell);
    bar.appendChild(grip); bar.appendChild(rowT);
    try {
      const S = window.__ttShell;
      if (S && S.createStore) {
        _store = S.createStore(_shellApi);
        const sw = _store.switched;
        _store.switched = function (t, o) { if (!(o && o.link)) _linkSeq++; return sw.apply(this, arguments); };
        try { if (S.mountFull) S.mountFull(_shellApi, _store); } catch (e) {}
        if (S.mountDesktop) _shell = S.mountDesktop(_shellApi, _store);
        if (S.mountPhone) _phone = S.mountPhone(_shellApi, _store);
      }
    } catch (e) { _shell = null; _phone = null; }
    try { const mbx = window.__ttMultibox; if (_store && mbx && mbx.followTitle) mbx.followTitle(_store, Mo, () => _myWs); } catch (e) {}
    try { if (window.__ttShell && window.__ttShell.mountRestore) window.__ttShell.mountRestore(_shellApi); } catch (e) {}
    rebuildRows(bar);
    _gripBadge = document.createElement('div'); _gripBadge.className = 'c7gripnotif'; _gripBadge.style.display = 'none';
    _gripBadge.setAttribute('role', 'button');
    onTap(_gripBadge, () => showWindows());
    bar.appendChild(_gripBadge);
    let _barPref = null; try { _barPref = localStorage.getItem('termtetherBarCollapsed'); } catch (e) {}
    const _collapseByDefault = !(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    if (window.__ttConnecting || _barPref === '1' || (_barPref == null && _collapseByDefault)) bar.classList.add('collapsed');
    document.body.appendChild(bar);
    let desk = isDesk();
    hookNotifEvents();
    updateGripBadge();
    refreshBarLock();
    try { _deskKeys = localStorage.getItem('termtetherDeskKeys') === '1'; } catch (e) { _deskKeys = false; }
    window.addEventListener('resize', () => { if (!desk || _deskKeys) refitEss(); });

    const fitTerm = () => { try { window.term && window.term.fit && window.term.fit(); } catch (e) {} };
    const kbOwnInset = () => {
      const ta = document.querySelector('.xterm-helper-textarea');
      if (!ta || document.activeElement !== ta) return 0;
      if (ta.getAttribute('inputmode') === 'none' && !ta.__termtetherKbOn) return 0;
      if (document.getElementById('termtethercompose') || document.getElementById('termtethersheet')) return 0;
      return Math.round(kbInset());
    };
    let _kbFold = null, _kbFoldH = 0;
    let _resKb = 0;
    function reserve(force) {
      const tc = document.getElementById('terminal-container'); if (!tc) return;
      if (desk) { measureKeys(); return; }
      const h = _kbFold !== null ? _kbFoldH : bar.classList.contains('collapsed') ? gripStripHeight(bar) : bar.offsetHeight;
      const sheet = document.getElementById('termtethercompose');
      const onDesk = document.documentElement.classList.contains('tt-desk');
      let kb = kbOwnInset();
      if (sheet && !onDesk) kb = sheet._kbHeld = Math.min(sheet._kbHeld == null ? _resKb : sheet._kbHeld, Math.round(kbInset()));
      _resKb = kb;
      const target = 'calc(100% - ' + (h + kb) + 'px)';
      if (tc.style.height === target && force !== true) return;
      tc.style.height = target;
      fitTerm();
      if (force !== 'sheet') setTimeout(fitTerm, 60);
    }
    function saveBarPref() { try { localStorage.setItem('termtetherBarCollapsed', bar.classList.contains('collapsed') ? '1' : '0'); } catch (e) {} }
    const kbFold = () => {
      const up = !desk && document.documentElement.classList.contains('tt-dockkb');
      if (up === (_kbFold !== null)) return;
      if (up) {
        _kbFoldH = bar.classList.contains('collapsed') ? gripStripHeight(bar) : bar.offsetHeight;
        _kbFold = bar.classList.contains('collapsed'); bar.classList.add('collapsed');
      } else { bar.classList.toggle('collapsed', _kbFold); _kbFold = null; }
      reserve(); updateGripBadge();
    };
    const foldHeld = (v) => { if (_kbFold === null) return false; _kbFold = !!v; return true; };
    bar._foldHeld = foldHeld;
    try { new MutationObserver(kbFold).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] }); } catch (e) {}
    onTap(grip, () => { bar.classList.toggle('collapsed'); foldHeld(bar.classList.contains('collapsed')); reserve(); updateGripBadge(); saveBarPref(); });
    _reserveBar = reserve;
    window.__ttSaveBarPref = saveBarPref;

    setTimeout(reserve, 120);
    let tries = 0;
    const relayout = () => { reserve(); if (desk && _shell) _shell.relayout(); };
    const ri = setInterval(() => { if ((window.term && window.term.fit) || ++tries > 60) { clearInterval(ri); relayout(); } }, 100);
    window.addEventListener('load', relayout);
    window.addEventListener('orientationchange', () => setTimeout(() => { reserve(); if (!desk || _deskKeys) fitEssRow(); fitTerm(); }, 250));

    const vv = window.visualViewport;
    let floatOn = () => {}, floatOff = () => {};
    if (vv) {
      let _pl = 0, floating = false, _fitT = 0;
      const KB_FIT_MS = 250;
      const doPlace = () => {
        _pl = 0;
        if (desk) { if (_deskKeys) bar.style.bottom = Math.max(24, kbInset()) + 'px'; return; }
        bar.style.bottom = kbInset() + 'px';
        clearTimeout(_fitT);
        _fitT = setTimeout(() => { _fitT = 0; if (!desk) reserve(); }, KB_FIT_MS);
      };
      const place = () => { if (!_pl) _pl = requestAnimationFrame(doPlace); };
      const onIn = () => { place(); setTimeout(place, 250); };
      const onOut = () => setTimeout(place, 250);
      floatOn = () => {
        if (!floating) {
          floating = true;
          vv.addEventListener('resize', place); vv.addEventListener('scroll', place);
          window.addEventListener('tt-kb', place);
          window.addEventListener('focusin', onIn); window.addEventListener('focusout', onOut);
        }
        place();
      };
      floatOff = () => {
        if (!floating) return; floating = false;
        vv.removeEventListener('resize', place); vv.removeEventListener('scroll', place);
        window.removeEventListener('tt-kb', place);
        window.removeEventListener('focusin', onIn); window.removeEventListener('focusout', onOut);
      };
    }

    const VIEW_OF_SHEET = { wins: 'sessions', file: 'files', snip: 'snippets', settings: 'settings', fwd: 'ports' };
    function applyMode() {
      if (desk) {
        floatOff();
        bar.style.bottom = '';
        if (_shell) _shell.setMode(true);
        const sh = document.getElementById('termtethersheet');
        const v = sh && sh.dataset && Object.keys(VIEW_OF_SHEET).find((k) => sh.dataset[k]);
        if (v && _shell) { closeSheet(); _shell.show(VIEW_OF_SHEET[v], { refresh: true }); }
      } else {
        if (_shell) _shell.setMode(false);
        floatOn();
        reserve(true);
        requestAnimationFrame(fitEssRow); setTimeout(fitEssRow, 200);
      }
      rebuildRows();
      applyKeys();
    }
    let _keysShown = false;
    function measureKeys(force) {
      if (!(desk && _deskKeys)) return;
      const h = bar.offsetHeight;
      if (!h) return;
      const v = h + 'px', root = document.documentElement;
      if (!force && root.style.getPropertyValue('--tt-keys-h') === v) return;
      try { root.style.setProperty('--tt-keys-h', v); } catch (e) {}
      if (_shell) _shell.relayout();
    }
    function applyKeys() {
      const on = !!(desk && _deskKeys), root = document.documentElement;
      try { root.classList.toggle('tt-keys', on); } catch (e) {}
      if (on) {
        floatOn();
        measureKeys(true);
        requestAnimationFrame(fitEssRow); setTimeout(fitEssRow, 200);
      } else {
        if (desk) { floatOff(); bar.style.bottom = ''; }
        try { root.style.removeProperty('--tt-keys-h'); } catch (e) {}
        if (_keysShown && desk && _shell) _shell.relayout();
      }
      _keysShown = on;
    }
    _toggleDeskKeys = () => {
      _deskKeys = !_deskKeys;
      try { localStorage.setItem('termtetherDeskKeys', _deskKeys ? '1' : '0'); } catch (e) {}
      applyKeys();
      refocus();
    };
    try { new window.ResizeObserver(() => { if (desk && _deskKeys) refitEss(); }).observe(bar); } catch (e) {}
    applyMode();
    const onWide = () => {
      const next = isDesk();
      if (next === desk) return;
      desk = next;
      applyMode();
    };
    if (wideMq) {
      try {
        if (wideMq.addEventListener) wideMq.addEventListener('change', onWide);
        else if (wideMq.addListener) wideMq.addListener(onWide);
      } catch (e) {}
    }
  }

  let _oscHover = null;
  let _oscGesture = null;

  const {
    _paths, cellAt, clipText, dropKeyboard, inUI, linkHitAt, navigateLink, openLinkHit, oscLinkTarget, oscRangeText,
    safeOpenUrl,
  } = window.__ttTbParts.links(_tbApi);
  try { if (window.__ttWheel) window.__ttWheel.install({ send, cellAt, cid: () => _cid, quiet }); } catch (e) { quiet(e); }

  function paneGapNeedsFocus(target, coarse) {
    if (coarse) return false;
    if (!target || typeof target.closest !== 'function') return false;
    if (!target.closest('#terminal-container')) return false;
    if (target.closest('.xterm-screen')) return false;
    return true;
  }
  function onDesktopPaneMouseDown(e) {
    if (!e || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (window.__ttConnecting) return;
    if (!paneGapNeedsFocus(e.target, false)) return;
    const ta = document.querySelector('.xterm-helper-textarea');
    if (!ta) return;
    try { e.preventDefault(); } catch (err) {}
    if (document.activeElement === ta) return;
    try { ta.focus(); } catch (err) {}
  }
  function hookDesktopPaneFocus() {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return;
    document.addEventListener('mousedown', onDesktopPaneMouseDown, true);
  }
  hookDesktopPaneFocus();

  (function hookDesktopLinks() {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return;
    let pending = null;
    const claim = _paths && window.__ttPathOpen.createClickClaim ? window.__ttPathOpen.createClickClaim(4) : null;
    document.addEventListener('mousedown', (e) => {
      pending = null;
      if (claim) claim.cancel();
      if (window.__termtetherDown) return;
      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (inUI(e.target)) return;
      const ph = _paths ? _paths.hitAt(e.clientX, e.clientY) : null;
      if (ph && claim) { claim.down(e.clientX, e.clientY, ph); return; }
      const hit = linkHitAt(e.clientX, e.clientY, true);
      if (!hit) return;
      pending = { x: e.clientX, y: e.clientY, hit: hit };
      if (hit.osc) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    document.addEventListener('mouseup', (e) => {
      const p = pending; pending = null;
      if (p && p.hit.osc) {
        _oscGesture = e;
        if (e.button !== 0 || Math.abs(e.clientX - p.x) > 4 || Math.abs(e.clientY - p.y) > 4) return;
        let sel = ''; try { sel = String((window.getSelection && window.getSelection()) || ''); } catch (err) {}
        if (!sel) openLinkHit(p.hit);
        return;
      }
      if (claim && claim.pending()) {
        const ph = e.button === 0 ? claim.up(e.clientX, e.clientY) : (claim.cancel(), null);
        let sel = ''; try { sel = String((window.getSelection && window.getSelection()) || ''); } catch (err) {}
        if (ph && !sel) _paths.open(ph);
        return;
      }
      if (!p || e.button !== 0) return;
      if (Math.abs(e.clientX - p.x) > 8 || Math.abs(e.clientY - p.y) > 8) return;
      e.preventDefault();
      e.stopPropagation();
      openLinkHit(p.hit);
    }, true);
    if (_paths) document.addEventListener('mousemove', (e) => {
      if (claim && e.buttons) claim.move(e.clientX, e.clientY);
      if (e.buttons || inUI(e.target)) { _paths.leave(); return; }
      try { _paths.prefetch(e.clientX, e.clientY); } catch (err) {}
    }, { capture: true, passive: true });
  })();

  function oscLinkHandler() {
    const tip = (v) => {
      const t = window.term, el = t && t.element;
      if (!el) return;
      try { if (v) el.setAttribute('title', v); else el.removeAttribute('title'); } catch (e) {}
    };
    return {
      __tt: true,
      activate(e, uri, range) {
        const g = _oscGesture; _oscGesture = null;
        if (e && g && (e === g || (e.timeStamp && e.timeStamp === g.timeStamp && e.type === g.type))) return;
        if (e && (e.shiftKey || e.altKey || (e.button || 0) !== 0)) return;
        const o = oscLinkTarget(uri);
        if (o) openLinkHit({ url: o.url, osc: true, label: oscRangeText(range) });
      },
      hover(e, uri, range) {
        _oscHover = { uri: uri, range: range };
        const o = oscLinkTarget(uri);
        tip(o ? clipText(o.url, 200) : 'Blocked link: ' + clipText(String(uri || ''), 200));
      },
      leave() { _oscHover = null; tip(''); },
    };
  }
  function webLinkActivate(e, uri) {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return;
    if (e && (e.shiftKey || e.altKey || (e.button || 0) !== 0)) return;
    const u = safeOpenUrl(uri);
    if (u) navigateLink(null, u);
  }
  function tameWebLinks(t) {
    let n = 0;
    try {
      const core = t && t._core;
      const list = (core && core.linkifier2 && core.linkifier2._linkProviders) ||
        (core && core._linkProviderService && core._linkProviderService.linkProviders) || [];
      for (const p of list) {
        if (!p || typeof p._handler !== 'function' || !(p._regex instanceof RegExp)) continue;
        if (p._handler !== webLinkActivate) p._handler = webLinkActivate;
        n++;
      }
    } catch (e) {}
    return n;
  }
  function tameWebLinksSoon(t) {
    if (!t || t.__ttTaming || tameWebLinks(t) > 0) return;
    let n = 0;
    t.__ttTaming = setInterval(() => {
      if (tameWebLinks(t) > 0 || ++n >= 50) { clearInterval(t.__ttTaming); t.__ttTaming = 0; }
    }, 200);
  }
  function installOscLinks() {
    const t = window.term;
    if (!t || !t.options) return false;
    try {
      const cur = t.options.linkHandler;
      if (!cur || !cur.__tt) t.options.linkHandler = oscLinkHandler();
    } catch (e) { return false; }
    tameWebLinksSoon(t);
    return true;
  }
  function watchOscLinks() {
    let cur = window.term;
    let hooked = false;
    try {
      const d = Object.getOwnPropertyDescriptor(window, 'term');
      if (!d || d.configurable) {
        const prev = d && d.get && d.set ? d : null;
        Object.defineProperty(window, 'term', {
          configurable: true,
          enumerable: true,
          get() { return prev ? prev.get.call(window) : cur; },
          set(v) {
            if (prev) prev.set.call(window, v); else cur = v;
            installOscLinks();
            try { roStdin(); } catch (e) {}
          },
        });
        hooked = true;
      }
    } catch (e) {}
    installOscLinks();
    if (!hooked) setInterval(installOscLinks, 1000);
  }
  watchOscLinks();

  function summonKeyboard() {
    if (window.__ttConnecting) return;
    const ta = document.querySelector('.xterm-helper-textarea');
    if (!ta) { toast('No terminal input'); return; }
    try { if (document.activeElement === ta && ta.getAttribute('inputmode') === 'none') ta.blur(); } catch (e) {}
    ta.__termtetherKbOn = true;
    try { ta.setAttribute('inputmode', 'text'); ta.focus(); } catch (e) {}
  }
  function tapWantsKeyboard(s) {
    if (!s || !s.touch) return false;
    if (s.connecting || s.composing || s.inZone === false) return false;
    const a = s.active;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)
      && !(a.classList && a.classList.contains('xterm-helper-textarea'))) return false;
    return true;
  }
  const KB_TAP_ZONE = 0.4;
  function inKeyboardZone(y, rect, frac) {
    if (!rect || !(rect.height > 0)) return true;
    return y >= rect.top + rect.height * (1 - frac);
  }
  function raiseKeyboardForGesture(y) {
    let inZone = true;
    if (typeof y === 'number') {
      const tc = document.getElementById('terminal-container');
      try { inZone = inKeyboardZone(y, tc && tc.getBoundingClientRect(), KB_TAP_ZONE); } catch (e) {}
    }
    const s = { touch: _ttTouch, connecting: !!window.__ttConnecting, inZone,
      composing: !!document.getElementById('termtethercompose'), active: document.activeElement };
    if (tapWantsKeyboard(s)) summonKeyboard();
  }
  function holdWhenKeyboardGone(prevInset, inset) {
    if (!(prevInset > 0) || inset !== 0) return false;
    if (document.getElementById('termtethercompose')) return false;
    const ta = document.querySelector('.xterm-helper-textarea');
    if (!ta || document.activeElement !== ta) return false;
    try { ta.setAttribute('inputmode', 'none'); } catch (e) {}
    ta.__termtetherKbOn = false;
    return true;
  }
  const _ttTouch = (() => {
    try {
      const d = navigator.userAgentData;
      if (d && typeof d.mobile === 'boolean') return d.mobile;
    } catch (e) {}
    try { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch (e) {}
    return false;
  })();
  function ttKbDownBurst() {
    if (!_ttTouch) return;
    [0, 120, 300, 600, 1000].forEach((d) => setTimeout(() => {
      try {
        if (document.getElementById('termtethercompose')) return;
        const ta = document.querySelector('.xterm-helper-textarea');
        if (!ta || ta.__termtetherKbOn) return;
        try { ta.setAttribute('inputmode', 'none'); } catch (e) {}
        if (document.activeElement === ta) { try { ta.blur(); } catch (e) {} }
      } catch (e) {}
    }, d));
  }
  (function holdKeyboardDownWhileConnecting() {
    if (!_ttTouch) return;
    const drop = (t) => {
      try {
        if (document.getElementById('termtethercompose')) return;
        if (t && t.closest && t.closest('#termtethercard')) return;
        if (t && t.__termtetherKbOn) return;
        if (t && t.matches && t.matches('[data-tt-part=compose]')) return;
        if (t && t.setAttribute) { try { t.setAttribute('inputmode', 'none'); } catch (e) {} }
        if (t && t.blur) t.blur();
      } catch (e) {}
    };
    try {
      document.addEventListener('focusin', (e) => { if (window.__ttConnecting) drop(e.target); }, true);
    } catch (e) {}
  })();

  (function hookSuppressKeyboard() {
    if (!_ttTouch) return;
    function suppress(ta) {
      if (!ta) return;
      try {
        if (!ta.__termtetherKbOn && ta.getAttribute('inputmode') !== 'none') ta.setAttribute('inputmode', 'none');
        if (!ta.__termtetherKbHooked) {
          ta.__termtetherKbHooked = true;
          ta.addEventListener('blur', () => { ta.__termtetherKbOn = false; try { ta.setAttribute('inputmode', 'none'); } catch (e) {} });
        }
      } catch (e) {}
    }
    let n = 0;
    const id = setInterval(() => {
      const ta = document.querySelector('.xterm-helper-textarea');
      if (ta) { clearInterval(id); suppress(ta);
        try {
          const mo = new MutationObserver(() => suppress(document.querySelector('.xterm-helper-textarea')));
          mo.observe(document.body, { childList: true, subtree: true });
        } catch (e) {}
      } else if (++n > 100) clearInterval(id);
    }, 100);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      const ta = document.querySelector('.xterm-helper-textarea');
      if (ta) ta.__termtetherKbOn = false;
      if (document.getElementById('termtethercompose')) return;
      ttKbDownBurst();
    });
    window.addEventListener('pageshow', ttKbDownBurst);
    let _kbPrev = 0, _kbPl = 0;
    const kbGone = () => { _kbPl = 0; const k = kbInset(); holdWhenKeyboardGone(_kbPrev, k); _kbPrev = k; };
    const kbQ = () => { if (!_kbPl) _kbPl = requestAnimationFrame(kbGone); };
    window.addEventListener('tt-kb', kbQ);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', kbQ);
  })();

  const _tbSrc = (() => { try { return (document.currentScript && document.currentScript.src) || ''; } catch (e) { return ''; } })();
  let _imeOn = (() => { try { return localStorage.getItem('termtetherIme') === '1'; } catch (e) { return false; } })();
  let _imeLoad = null;
  function imeShimUrl(src) {
    if (!src || /^blob:/.test(src)) return '';
    return /\/toolbar\.js(\?|$)/.test(src) ? src.replace(/toolbar\.js(\?.*)?$/, 'ime-shim.js') : '/__termtether/ime-shim.js';
  }
  function imeBoxFetch(path, offOrigin, w) {
    if (!offOrigin) return w.fetch(path, { cache: 'no-store' });
    const L = w.__ttBoxLink;
    return L && L.fetch ? L.fetch(path, { cache: 'no-store' }) : Promise.reject(new Error('ime: box link down'));
  }
  const _imeOffOrigin = !imeShimUrl(_tbSrc);
  function loadImeShim() {
    if (window.__ttImeShim) return Promise.resolve(window.__ttImeShim);
    if (_imeLoad) return _imeLoad;
    _imeLoad = new Promise((ok, no) => {
      const run = (src, done) => {
        const s = document.createElement('script'); s.src = src;
        s.onload = () => { done(); if (window.__ttImeShim) ok(window.__ttImeShim); else no(new Error('ime-shim')); };
        s.onerror = () => { done(); no(new Error('ime-shim')); };
        document.head.appendChild(s);
      };
      const u = imeShimUrl(_tbSrc);
      if (u) return run(u, () => {});
      imeBoxFetch('/__termtether/ime-shim.js', true, window).then((r) => { if (!r.ok || !/javascript/.test(r.headers.get('content-type') || '')) throw new Error('ime-shim ' + r.status); return r.text(); })
        .then((t) => { const b = URL.createObjectURL(new Blob([t], { type: 'text/javascript' })); run(b, () => URL.revokeObjectURL(b)); }, no);
    });
    _imeLoad.catch(() => { _imeLoad = null; });
    return _imeLoad;
  }
  function imeApply() {
    const m = window.__ttIme;
    if (!_imeOn || !_ttTouch) { if (m) m.uninstall(); return; }
    if (m) { m.install(); return; }
    loadImeShim().then((S) => {
      if (!window.__ttIme) {
        window.__ttIme = S.createImeShim({ doc: document,
          send: (b) => { _imeOwn = true; try { return key(b); } finally { _imeOwn = false; } },
          paste: (t) => termPaste(t),
          fetchState: () => imeBoxFetch('/__termtether/ime-state?cid=' + encodeURIComponent(_cid), _imeOffOrigin, window) });
      }
      imeApply();
    }, () => { if (!_imeToasted) toast('Type at cursor could not load: the Type box still works'); _imeToasted = true; });
  }
  let _imeToasted = false;
  if (_ttTouch) document.addEventListener('focusin', (e) => { if (_imeOn && !window.__ttIme && e.target && e.target.classList && e.target.classList.contains('xterm-helper-textarea')) imeApply(); }, true);

  let _inAt = 0;
  for (const e of ['keydown', 'pointerup']) document.addEventListener(e, (v) => { _inAt = v.isTrusted && Date.now(); }, true);
  function osc52(data) {
    try {
      const b64 = String(data).split(';')[1] || '';
      if (b64.length > 87384) return toast('Copy blocked: over 64 KB'), true;
      if (b64 && b64 !== '?') {
        const text = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
        const pv = JSON.stringify(text.replace(/\p{Cf}/gu, '').slice(0, 40));
        const go = () => { lastClip = text; writeClip(text); toast('Copied ' + pv + ' — ' + pasteHint()); };
        if (text) { if (Date.now() - _inAt < 5e3) go(); else toast('Copy ' + pv + '? Tap to allow', 8e3, go); }
      }
    } catch (e) {}
    return true;
  }
  (function hookOsc52() {
    let n = 0;
    const id = setInterval(() => {
      const t = window.term;
      if (t && t.parser && t.parser.registerOscHandler) {
        clearInterval(id);
        try {
          t.parser.registerOscHandler(52, osc52);
        } catch (e) {}
      } else if (++n > 100) clearInterval(id);
    }, 100);
  })();

  function deepLinkSelect(win, stale, play, d) {
    let tries = 0;
    const over = () => !!d.live && !d.live();
    const end = () => { if (d.done) d.done(); };
    const again = () => { if (over()) end(); else if (tries++ < (d.tries || 15)) d.setTimeout(attempt, 500); else { end(); d.toast('Could not open that window'); } };
    const attempt = () => (over() ? Promise.resolve(end()) : d.switchWindow(win).then((r) => {
      if (!r || !r.ok) return again();
      end();
      if (over()) return;
      if (d.linked) d.linked(win);
      d.refocus();
      if (stale) d.toast('Opened the window; nothing was sent');
      else if (play) d.setTimeout(() => d.readClaude(), 700);
    }, again)).catch(() => {});
    d.setTimeout(() => { attempt(); if (d.stripUrl) d.stripUrl(); }, d.wait == null ? 800 : d.wait);
  }
  function openLink(win, stale, play, o) {
    if (!win || !/^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/.test(win)) return false;
    const my = ++_linkSeq, U = window.__ttUiTerm;
    deepLinkSelect(win, stale, play, {
      switchWindow, setTimeout: (f, ms) => setTimeout(f, ms), refocus, readClaude, toast,
      live: () => my === _linkSeq, done: U && U.pause ? U.pause() : null,
      linked: (w) => { try { window.__ttDeepLink = { win: w, at: Date.now() }; window.dispatchEvent(new CustomEvent('tt-deep-link', { detail: { win: w } })); } catch (e) {} },
      ...o,
    });
    return true;
  }
  (function hookDeepLinkWindow() {
    try {
      navigator.serviceWorker.addEventListener('message', (e) => {
        const d = e && e.data;
        if (d && d.type === 'tt-win' && openLink(String(d.win || ''), false, d.play === true, { wait: 0, tries: 60 }) && e.ports && e.ports[0]) e.ports[0].postMessage({ type: 'tt-win-ok' });
      });
    } catch (e) {}
    let win = '', stale = false, play = false;
    try { const p = new URLSearchParams(location.search); win = p.get('win') || ''; stale = p.has('k') || p.has('n'); play = p.get('play') === '1'; } catch (e) {}
    openLink(win, stale, play, {
      stripUrl: () => { try { const u = new URL(location.href); ['win', 'k', 'n', 'play'].forEach((q) => u.searchParams.delete(q)); history.replaceState(history.state, '', u.pathname + (u.search || '') + u.hash); } catch (e) {} },
    });
  })();

  async function pickUpShare(key) {
    if (!key) return;
    try {
      const cache = await caches.open('tt-share-v1');
      const mr = await cache.match('/__tt_share__/' + key + '/meta');
      if (!mr) { toast('Shared file expired — share again'); return; }
      const meta = await mr.json();
      const files = [];
      for (const fi of (meta.files || [])) {
        const r = await cache.match(fi.path);
        if (r) { const blob = await r.blob(); files.push(new File([blob], fi.name, { type: fi.type || blob.type })); }
        try { await cache.delete(fi.path); } catch (e) {}
      }
      try { await cache.delete('/__tt_share__/' + key + '/meta'); } catch (e) {}
      if (!files.length) { toast('No file received from the share'); return; }
      try { await _awaitCtrlReady(12000); } catch (e) {}
      sharePicker(files);
    } catch (e) { toast('Could not open the shared file'); }
  }

  (function hookShareTarget() {
    let key0 = ''; try { key0 = new URLSearchParams(location.search).get('tt_share') || ''; } catch (e) {}
    try {
      navigator.serviceWorker.addEventListener('message', (e) => {
        const d = e && e.data;
        if (d && d.type === 'tt-share' && d.key) pickUpShare(String(d.key));
      });
    } catch (e) {}
    if (!key0) return;
    const strip = () => { try { const u = new URL(location.href); u.searchParams.delete('tt_share'); history.replaceState(history.state, '', u.pathname + (u.search || '') + u.hash); } catch (e) {} };
    if (key0 === 'error') { toast('Could not receive the shared file'); strip(); return; }
    if (!ttHandle()) {
      let stored = ''; try { stored = _ttValidHandle(localStorage.getItem('tt_handle') || ''); } catch (e) {}
      if (stored) {
        try {
          if (window.parent && window.parent !== window) {
            const base = String(window.__TT_SIGNAL_HOST || '').toLowerCase().replace(/^signal\./, '');
            if (!base) { toast('Open termtether once, then share again'); strip(); return; }
            (window.top || window).location.replace('https://sh.' + base + '/' + stored + location.search);
          } else {
            location.replace('/' + stored + location.search);
          }
        } catch (e) {}
      }
      else { toast('Open termtether once, then share again'); strip(); }
      return;
    }
    strip();
    pickUpShare(key0);
  })();

  const _tbKeys = window.__ttTbParts.shortcuts(_tbApi);
  const {
    isFieldTarget, showShortcuts,
  } = _tbKeys;

  (function hookWsInit() {
    let arg = '';
    try {
      const p = new URLSearchParams(location.search);
      arg = p.get('ws') || p.getAll('arg').find((x) => x.indexOf('cid:') !== 0) || '';
    } catch (e) {}
    if (arg) { _myWs = arg; setTabWs(arg); syncWsUrl(arg, true); return; }
    const seed = _myWs;
    getJson('/__termtether/lastws' + cidP().replace('&', '?')).then((d) => {
      if (d && d.ws && _myWs === seed) { _myWs = d.ws; setWs(d.ws); setTabWs(d.ws); syncWsUrl(d.ws, true); }
    }).catch(() => {});
  })();

  function requestPersistentStorage() { try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) {} }
  function mountCard() { try { const c = window.__termtetherConn; if (c && c.mount) c.mount(); } catch (e) {} }
  hookBackStack();
  function loadingTreatment(phase, useful) {
    if (phase === 'contended' || phase === 'signin' || phase === 'trust' || phase === 'blocked') return 'ask';
    if (phase === 'connecting' || phase === 'reconnecting') return useful ? 'compact' : 'full';
    return 'none';
  }
  function loadingView(st, snap) {
    const connected = !!(snap && snap.connected);
    const phase = (snap && snap.phase) || '';
    const seen = !!((st && st.seen) || connected);
    return { seen, treatment: loadingTreatment(phase, seen) };
  }
  function compactHostKind(desk, keys) { return desk && !keys ? 'status' : 'bar'; }
  function updateReloadPlan(st, inst, busy) {
    const next = { booted: st.booted || '', down: !!st.down, offered: st.offered || '', linkUp: !!st.linkUp, retried: !!st.retried };
    if (!inst) {
      if (next.linkUp && !next.retried) { next.retried = true; return { st: next, act: 'retry' }; }
      return { st: next, act: 'none' };
    }
    const wasDown = next.down;
    next.down = false;
    if (!next.booted) { next.booted = inst; return { st: next, act: 'none' }; }
    if (!(wasDown && inst !== next.booted) || next.offered === inst) return { st: next, act: 'none' };
    next.offered = inst;
    return { st: next, act: busy ? 'wait' : 'reload' };
  }
  function updateReloadSnap(st, connected) {
    const next = { booted: st.booted || '', down: !!st.down, offered: st.offered || '', linkUp: !!st.linkUp, retried: !!st.retried };
    if (connected) {
      if (next.linkUp) return { st: next, pull: false };
      next.linkUp = true;
      return { st: next, pull: !next.booted || next.down };
    }
    if (next.booted) next.down = true;
    next.linkUp = false;
    next.retried = false;
    return { st: next, pull: false };
  }
  let _reloadPhase = '';
  function updateReloadBusy() {
    try {
      if (document.hidden) return true;
      if (_tbKeys._capturingKey) return true;
      if ({ contended: 1, signin: 1, trust: 1, blocked: 1 }[_reloadPhase]) return true;
      if (document.getElementById('termtethercompose') || document.getElementById('termtethersheet')) return true;
      if (isFieldTarget(document.activeElement)) return true;
      return false;
    } catch (e) { return true; }
  }
  function watchUpdateReload() {
    let st = { booted: '', down: false, offered: '', linkUp: false, retried: false };
    let waiting = false;
    function pull() { liveJson('/__termtether/server-version').then(consider).catch(() => {}); }
    function go() {
      if (!updateReloadBusy()) {
        waiting = false;
        try { location.reload(); } catch (e) { st.offered = ''; }
        return;
      }
      setTimeout(go, 400);
    }
    function consider(v) {
      const inst = (v && typeof v.installed === 'string') ? v.installed : '';
      const plan = updateReloadPlan(st, inst, updateReloadBusy());
      st = plan.st;
      if (plan.act === 'retry') { setTimeout(() => { if (st.linkUp) pull(); }, 2000); return; }
      if (plan.act !== 'reload' && plan.act !== 'wait') return;
      if (waiting) return;
      waiting = true;
      go();
    }
    function onSnap(s) {
      _reloadPhase = (s && s.phase) || '';
      const snap = updateReloadSnap(st, !!(s && s.connected));
      st = snap.st;
      if (snap.pull) pull();
    }
    let tries = 0;
    const arm = () => {
      let c = null;
      try { c = window.__termtetherConn; } catch (e) {}
      if (c && c.subscribe) { c.subscribe(onSnap); return; }
      if (tries++ < 20) setTimeout(arm, 200);
    };
    arm();
  }
  function compactHost() {
    const root = document.documentElement;
    const desk = root.classList.contains('tt-desk');
    const keys = root.classList.contains('tt-keys');
    if (compactHostKind(desk, keys) === 'status') {
      const st = document.querySelector('#ttshell .ttstatus');
      if (st) return st;
    }
    return document.getElementById('termtetherbar');
  }
  function ensureCompact(doc) {
    let el = doc.getElementById('ttloadcompact');
    if (el) return el;
    el = doc.createElement('div');
    el.id = 'ttloadcompact';
    el.setAttribute('role', 'status');
    const wm = doc.createElement('div'); wm.className = 'ttlcwm';
    const mark = doc.createElement('span'); mark.textContent = '\u27E9_ ';
    const name = doc.createElement('b'); name.textContent = 'termtether';
    wm.appendChild(mark); wm.appendChild(name);
    const segs = doc.createElement('div'); segs.className = 'ttlcsegs'; segs.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 4; i++) { const s = doc.createElement('i'); if (i === 3) s.className = 'busy'; segs.appendChild(s); }
    const stat = doc.createElement('div'); stat.className = 'ttlcstat';
    const open = doc.createElement('button'); open.type = 'button'; open.className = 'ttlcopen';
    open.setAttribute('aria-label', 'Show the loading screen'); open.setAttribute('data-tt-part', 'load-details');
    open.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); try { const c = window.__termtetherConn; if (c && c.peek) c.peek(true); } catch (er) {} });
    el.appendChild(wm); el.appendChild(segs); el.appendChild(stat); el.appendChild(open);
    return el;
  }
  function clearCompact(doc) {
    const el = doc.getElementById('ttloadcompact');
    if (el && el.parentNode) el.parentNode.removeChild(el);
    const prev = doc.querySelector('.tt-load-host');
    if (prev) prev.classList.remove('tt-load-host');
  }
  function watchLoading() {
    let st = { seen: !!window.__ttOffline };
    function paint(treatment, title) {
      const root = document.documentElement;
      const compact = treatment === 'compact';
      try { root.classList.toggle('tt-load-compact', compact); } catch (e) {}
      if (compact) { try { root.classList.remove('tt-connecting'); } catch (e) {} }
      if (!compact) { clearCompact(document); return; }
      const host = compactHost();
      if (!host) return;
      const prev = document.querySelector('.tt-load-host');
      if (prev && prev !== host) prev.classList.remove('tt-load-host');
      host.classList.add('tt-load-host');
      const el = ensureCompact(document);
      const slim = host.classList.contains('collapsed') || host.classList.contains('ttstatus');
      el.classList.toggle('ttlc-slim', slim);
      const stat = el.querySelector('.ttlcstat');
      const text = /^not reached/i.test(title || '') ? "Can't reach your computer" : title || '';
      if (stat && stat.textContent !== text) stat.textContent = text;
      if (el.parentNode !== host) host.appendChild(el);
    }
    let relink = false, title = '';
    const show = () => paint(relink && st.treatment === 'none' ? 'compact' : st.treatment, title);
    function onSnap(s) {
      st = loadingView(st, s); title = (s && s.title) || '';
      show();
    }
    _relink = (on) => { if (on !== relink) { relink = on; show(); } };
    let tries = 0;
    const arm = () => {
      let c = null;
      try { c = window.__termtetherConn; } catch (e) {}
      if (c && c.subscribe) { c.subscribe(onSnap); return; }
      if (tries++ < 20) setTimeout(arm, 200);
    };
    arm();
  }
  function hookSlowLink() {
    let btn = null, pop = null, open = false, stale = null;
    const paint = () => {
      if (stale != null) { try { clearTimeout(stale); } catch (e) {} stale = null; }
      let view = null;
      let Q = null;
      try {
        Q = window.__ttLinkQ;
        if (Q && Q.slowView) view = Q.slowView((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(), typeof document === 'undefined' || !document.hidden);
      } catch (e) {}
      const show = !!(view && view.show && view.text);
      if (!show || typeof document === 'undefined' || !document.body) {
        if (btn) { try { btn.remove(); } catch (e) {} }
        if (pop) { try { pop.remove(); } catch (e) {} }
        btn = null; pop = null; open = false;
        return;
      }
      try { stale = setTimeout(paint, ((Q && Q.SLOW_STALE_MS) || 20000) + 250); } catch (e) {}
      if (!btn) {
        btn = document.createElement('button');
        btn.id = 'ttslow';
        btn.type = 'button';
        btn.setAttribute('aria-expanded', 'false');
        btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); open = !open; paint(); });
        document.body.appendChild(btn);
      }
      btn.textContent = view.text;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        if (!pop) {
          pop = document.createElement('pre');
          pop.id = 'ttslowpop';
          pop.setAttribute('role', 'region');
          pop.setAttribute('aria-label', 'Connection numbers');
          document.body.appendChild(pop);
        }
        btn.setAttribute('aria-controls', 'ttslowpop');
        pop.textContent = view.detail || '';
      } else if (pop) {
        try { btn.removeAttribute('aria-controls'); } catch (e) {}
        try { pop.remove(); } catch (e) {}
        pop = null;
      }
    };
    try { const Q = window.__ttLinkQ; if (Q && Q.onSlow) Q.onSlow(() => { try { paint(); } catch (e) {} }); } catch (e) {}
    try { if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', () => { try { paint(); } catch (e) {} }); } catch (e) {}
    try { paint(); } catch (e) {}
  }
  function hookTermWrite() {
    let n = 0, xt = null, orig = null, own = false, want = false, timer = null;
    const now = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    const unhook = () => {
      if (xt && orig) {
        try { if (own) xt.write = orig; else delete xt.write; } catch (e) {}
        try { delete xt.__ttWq; } catch (e) {}
      }
      xt = null; orig = null;
    };
    const hook = () => {
      timer = null;
      if (!want || orig) return;
      let t = null;
      try { t = window.term; } catch (e) {}
      if (t && typeof t.write === 'function' && !t.__ttWq) {
        const o = t.write;
        xt = t; orig = o; own = Object.prototype.hasOwnProperty.call(t, 'write');
        t.write = function (data, cb) {
          const t0 = now();
          return o.call(t, data, function () {
            try {
              const Q = window.__ttLinkQ;
              if (Q && Q.noteWrite) Q.noteWrite(now() - t0);
            } catch (e) {}
            if (typeof cb === 'function') return cb.apply(this, arguments);
          });
        };
        t.__ttWq = 1;
        return;
      }
      if (n++ < 30) { try { timer = setTimeout(hook, 500); } catch (e) {} }
    };
    const set = (on) => {
      want = on === true;
      if (want) { if (!orig && timer == null) { n = 0; hook(); } return; }
      if (timer != null) { try { clearTimeout(timer); } catch (e) {} timer = null; }
      unhook();
    };
    try { const G = window.__ttLinkQ && window.__ttLinkQ.gate; if (G && G.sub) G.sub(set); } catch (e) {}
  }
  function boot() { loadRole(); requestPersistentStorage(); mountCard(); watchUpdateReload(); watchLoading(); hookSlowLink(); hookTermWrite(); build(); initFont(); initTheme(); setTimeout(hintRestorableDraft, 1200); }
  window.__ttBoot = boot;
  if (window.__TT_DELAY_BOOT) { /* empty */ }
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

(function nerdFont() {
  const FAMILY = "'JetBrainsMono Nerd', 'JetBrains Mono', 'DejaVu Sans Mono', monospace";
  function nerdFontUrl(doc) {
    const FALLBACK = '/__termtether/fonts/JetBrainsMonoNerdFont-Regular.woff2';
    try {
      const l = doc.querySelector('link[data-tt-font]');
      const h = l && l.getAttribute('href');
      return h && /^\/__termtether\/fonts\/[\w.-]+\.woff2$/.test(h) ? h : FALLBACK;
    } catch (e) { return FALLBACK; }
  }
  const url = nerdFontUrl(document);
  const old = document.getElementById('termtether-nerd-font'); if (old) old.remove();
  const style = document.createElement('style');
  style.id = 'termtether-nerd-font';
  style.textContent = `
    @font-face{font-family:'JetBrainsMono Nerd';src:url('${url}') format('woff2');font-weight:normal;font-style:normal;font-display:swap}
    .xterm,.xterm-screen,.xterm-rows,.xterm-rows>div,.xterm-rows span{
      font-family:${FAMILY} !important;font-feature-settings:"liga" 0;
    }`;
  document.head.appendChild(style);

  const repaint = (t) => {
    try { t.clearTextureAtlas && t.clearTextureAtlas(); } catch (e) {}
    try { t.refresh && t.refresh(0, (t.rows || 1) - 1); } catch (e) {}
    try { t.fit && t.fit(); } catch (e) {}
  };
  const apply = () => {
    const t = window.term; if (!t) return false;
    try { if (t.options) t.options.fontFamily = FAMILY; else if (t.setOption) t.setOption('fontFamily', FAMILY); } catch (e) {}
    repaint(t);
    try { document.fonts.load("16px 'JetBrainsMono Nerd'").then(() => repaint(t)).catch(() => {}); } catch (e) {}
    try { document.fonts.ready.then(() => repaint(t)).catch(() => {}); } catch (e) {}
    return true;
  };
  if (!apply()) { let n = 0; const iv = setInterval(() => { if (apply() || ++n > 100) clearInterval(iv); }, 100); }
})();
