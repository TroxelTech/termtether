(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.shareUpload) return;
  const _nsLink = (window.ttShare && typeof window.ttShare.postMessage === 'function' && window.parent !== window) ? window.ttShare : null;
  const _nsUrlNonce = _nsLink ? (((/(?:^\?|&)ttshare=([0-9a-f]{32})(?:&|$)/.exec(String(location.search)) || [])[1]) || '') : '';
  let _tb, closeSheet, deskOn, exitCopyThen, hookSheetKeyboard, key, onTap, quiet, refocus, toast, winsErrPanel,
    winsLoad;
  P.shareUpload = (api) => {
    _tb = api;
    ({
      closeSheet, deskOn, exitCopyThen, hookSheetKeyboard, key, onTap, quiet, refocus, toast, winsErrPanel, winsLoad,
    } = api);
    (function captureAppVer() { try { let v = new URLSearchParams(location.search).get('ttapp'); if (!(v && /^\d+$/.test(v))) { const a = window.__TT_APP; v = a && typeof a.ttapp === 'string' ? a.ttapp : ''; } if (v && /^\d+$/.test(v)) localStorage.setItem('termtetherAppVer', v); } catch (e) { quiet(e); } })();
    (function captureLna() { try { let v = new URLSearchParams(location.search).get('ttlna'); if (!(v && /^(0|1|na)$/.test(v))) { const a = window.__TT_APP; v = a && typeof a.ttlna === 'string' ? a.ttlna : ''; } if (v && /^(0|1|na)$/.test(v)) { sessionStorage.setItem('termtether.ttlna', v); if (v === '1') localStorage.removeItem('termtether.lanHintDismissedAt'); } } catch (e) { quiet(e); } })();
    (function hookUploadDropPaste() {
      const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
      ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { if (e.dataTransfer) { try { e.dataTransfer.dropEffect = 'copy'; } catch (e2) { quiet(e2); } stop(e); } }));
      const full = () => document.documentElement.classList.contains('tt-full');
      document.addEventListener('drop', (e) => {
        if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
        stop(e); if (!full()) uploadFiles(e.dataTransfer.files);
      });
      document.addEventListener('paste', (e) => {
        if (full()) return;
        const items = e.clipboardData && e.clipboardData.items; if (!items) return;
        const files = [];
        for (let i = 0; i < items.length; i++) { if (items[i].kind === 'file') { const f = items[i].getAsFile(); if (f) files.push(f); } }
        if (files.length) { e.preventDefault(); uploadFiles(files); }
      });
    })();
    startNativeShare();
    return {
      SpeechRec, browseFiles, dictate, dlUrl, fmtBytes, pickFiles, sharePicker, stopRec, ttXferCap, voiceKey,
      get _recing() { return _recing; },
    };
  };

  const TT_TURN_CAP = 50 * 1024 * 1024;
  function ttXferCap() { const t = window.__ttTransport; return (t === 'turn' || t === 'ws') ? TT_TURN_CAP : Infinity; }
  function shq(p) {
    p = String(p);
    return /^[A-Za-z0-9_/.~:@%+=,-]+$/.test(p) ? p : "'" + p.replace(/'/g, "'\\''") + "'";
  }
  function uploadFile(file, dir) {
    if (!file) return;
    const nm = file.name || ((file.type && file.type.split('/')[1]) ? 'pasted.' + file.type.split('/')[1] : 'upload');
    const szMB = file.size ? (file.size / 1e6).toFixed(1) : '?';
    const cap = ttXferCap();
    if (file.size && cap !== Infinity && file.size > cap) { toast('Too big: ' + nm + ' is ' + szMB + ' MB — over the TURN relay the limit is ' + Math.round(cap / 1e6) + ' MB (a direct connection has no limit).'); return; }
    toast('Uploading ' + nm + (file.size ? ' (' + szMB + ' MB)' : '') + '…');
    fetch('/__termtether/upload?name=' + encodeURIComponent(nm) + (dir ? '&dir=' + encodeURIComponent(dir) + '&keep=1' : ''), {
      method: 'POST', cache: 'no-store',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    }).then((r) => r.json()).then((d) => {
      if (d && d.ok && d.path) {
        if (dir) { toast('✓ Uploaded ' + d.name + ' to ' + dir); }
        else {
          const isImg = /^image\//.test(file.type || '') || /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif)$/i.test(d.path);
          const txt = (isImg ? 'Take a look at this image: ' : 'Take a look at this file: ') + shq(d.path) + ' ';
          exitCopyThen(() => key(txt));
          toast('Added ' + d.name + ' — review, then ⏎'); refocus();
        }
      } else { toast('Upload failed' + (d && d.error ? ': ' + d.error : '')); }
    }).catch(() => toast('Upload failed — connection down?'));
  }
  function roNoUpload() {
    try { if (document.documentElement.classList.contains('ttro')) { toast('Read-only: no uploads'); return true; } } catch (e) { quiet(e); }
    return false;
  }
  function uploadFiles(list, dir) {
    if (roNoUpload()) return;
    if (list) for (let i = 0; i < list.length; i++) uploadFile(list[i], dir);
  }

  function shareSend(file, dest) {
    if (!file || roNoUpload()) return;
    try {
      if (dest && dest.win === '@current' && window.__ttTermHidden && window.__ttTermHidden(true)) {
        toast('Not added: the terminal is hidden. Tap Terminal, then share again.');
        return 'the terminal is hidden';
      }
    } catch (e) { quiet(e); }
    const nm = file.name || 'upload';
    const szMB = file.size ? (file.size / 1e6).toFixed(1) : '?';
    const cap = ttXferCap();
    if (file.size && cap !== Infinity && file.size > cap) { toast('Too big: ' + nm + ' is ' + szMB + ' MB — over the TURN relay the limit is ' + Math.round(cap / 1e6) + ' MB (a direct connection has no limit).'); return 'over ' + Math.round(cap / 1e6) + ' MB without a direct connection'; }
    toast('Uploading ' + nm + (file.size ? ' (' + szMB + ' MB)' : '') + '…');
    return fetch('/__termtether/upload?name=' + encodeURIComponent(nm), {
      method: 'POST', cache: 'no-store',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    }).then((r) => r.json()).then((d) => {
      if (!(d && d.ok && d.path)) { toast('Upload failed' + (d && d.error ? ': ' + d.error : '')); return 'upload failed' + (d && d.error ? ': ' + d.error : ''); }
      const isImg = /^image\//.test(file.type || '') || /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif)$/i.test(d.path);
      const txt = (isImg ? 'Take a look at this image: ' : 'Take a look at this file: ') + shq(d.path) + ' ';
      if (dest && dest.win === '@current') { exitCopyThen(() => key(txt)); toast('Added ' + d.name + ' — review, then ⏎'); refocus(); }
      else if (dest && dest.win) {
        fetch('/__termtether/send', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ win: dest.win, text: txt, enter: false }) })
          .then((r) => r.json()).then((s) => toast(s && s.ok ? '✓ ' + d.name + ' staged in ' + dest.win + ' — ⏎ there to send' : 'Staged upload failed'))
          .catch(() => toast('Send failed — connection down?'));
      } else { toast('✓ Uploaded ' + d.name + ' → ' + d.path); }
      return '';
    }).catch(() => { toast('Upload failed — connection down?'); return 'upload failed'; });
  }
  function sharePicker(files) {
    if (!files || !files.length) { toast('No file received from the share'); return; }
    closeSheet();
    winsLoad().then((wl) => {
      const allWins = wl.windows;
      const sessions = wl.sessions;
      const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center'; ov.dataset.share = '1';
      if (!wl.ok) ov.dataset.winsErr = '1';
      const box = document.createElement('div'); box.className = 'c7box';
      const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Share ' + files.length + ' file' + (files.length > 1 ? 's' : '') + ' to…'; box.appendChild(hd);
      const sub = document.createElement('div'); sub.style.cssText = 'color:var(--ttwarn,#e0a040);font-size:12px;margin:2px 2px 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis'; sub.textContent = '⚠ From outside termtether: ' + files.map((f) => f.name).join(', '); box.appendChild(sub);
      const go = (dest) => { closeSheet(); files.forEach((f) => shareSend(f, dest)); };
      const item = (label, fn, color) => { const b = document.createElement('button'); b.className = 'c7it'; b.style.cssText = 'text-align:left;font-size:15px;margin:3px 0' + (color ? ';color:' + color : ''); b.textContent = label; onTap(b, fn); box.appendChild(b); };
      item('▸ Current window', () => go({ win: '@current' }), 'var(--ttok)');
      item('📤 Upload only (no window)', () => go({ win: null }));
      if (!wl.ok) winsErrPanel(box, wl, () => { closeSheet(); sharePicker(files); });
      sessions.forEach((s) => {
        const wins = allWins.filter((w) => w.session === s).sort((a, b) => a.index - b.index);
        if (!wins.length) return;
        const sh = document.createElement('div'); sh.style.cssText = 'color:var(--ttdim);font-size:11px;margin:10px 2px 2px;text-transform:uppercase;letter-spacing:.05em'; sh.textContent = '◈ ' + s; box.appendChild(sh);
        wins.forEach((w) => {
          const tgt = w.session + ':' + w.index;
          const b = document.createElement('button'); b.className = 'c7it'; b.style.cssText = 'text-align:left;font-size:15px;margin:3px 0';
          _tb.fillGlyphLabel(b, w.agent || w.cmd, ' ' + w.index + ' ' + (w.name || '(unnamed)'), '    ');
          onTap(b, () => go({ win: tgt })); box.appendChild(b);
        });
      });
      const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Cancel'; onTap(cl, () => { closeSheet(); refocus(); }); box.appendChild(cl);
      ov.appendChild(box); ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
      document.body.appendChild(ov);
    });
  }
  const NS = { MAX_MSG: 512 * 1024, MAX_FILES: 20, MAX_FILE: 100 * 1024 * 1024, MAX_TOTAL: 200 * 1024 * 1024, MAX_NAME: 120, MAX_SKIPPED_NAMES: 20, READY_EVERY: 5000, READY_FOR: 270000, PULL_MS: 30000, SAY_MS: 8000 };
  const NS_KEY = 'termtether.ttshare';
  function startNativeShare() {
    if (!_nsLink) return;
    let nonce = _nsUrlNonce;
    try { if (nonce) sessionStorage.setItem(NS_KEY, nonce); else nonce = sessionStorage.getItem(NS_KEY) || ''; } catch (e) { quiet(e); }
    if (!/^[0-9a-f]{32}$/.test(nonce)) return;
    nativeShare({
      link: _nsLink, nonce, toast,
      ready: () => (window.__TT_RTC ? Promise.resolve(window.__ttCtrlReady) : Promise.resolve()),
      upload: (f) => shareSend(f, { win: null }),
      forget: () => { try { sessionStorage.removeItem(NS_KEY); } catch (e) { quiet(e); } },
    });
  }
  function nativeShare(o) {
    const send = (ev) => { try { o.link.postMessage(JSON.stringify({ ev, n: o.nonce })); } catch (e) { quiet(e); } };
    let state = 'wait', files = [], cur = 0, parts = [], got = 0, total = 0, timer = null, waiting = false;
    const missed = [], ups = [];
    let more = 0;
    const missedText = () => { const n = missed.length + more; return n ? 'Not shared: ' + missed.slice(0, 3).join(', ') + (n > 3 ? ', and ' + (n - 3) + ' more' : '') : ''; };
    const t0 = Date.now();
    const finish = (why) => {
      if (state === 'done') return;
      if (state === 'files') for (const f of files.slice(cur)) missed.push(f.name + ' (not received)');
      state = 'done'; waiting = false;
      clearTimeout(timer); timer = null;
      try { o.link.onmessage = null; } catch (e) { quiet(e); }
      send('done'); o.forget();
      const say = () => { const m = [why, missedText()].filter(Boolean).join('. '); if (m) o.toast(m, NS.SAY_MS); };
      if (ups.length) Promise.all(ups).then(say); else say();
    };
    const pull = () => {
      waiting = true; send('pull');
      clearTimeout(timer);
      timer = setTimeout(() => finish('The shared files stopped arriving: share them again'), NS.PULL_MS);
    };
    const sayReady = () => {
      if (state !== 'wait') return;
      if (Date.now() - t0 > NS.READY_FOR) { state = 'done'; o.forget(); return; }
      send('ready');
      timer = setTimeout(sayReady, NS.READY_EVERY);
    };
    const nsName = (v) => typeof v === 'string' && v && v.length <= NS.MAX_NAME && !/[\u0000-\u001f\u007f/\\\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(v);
    const nsType = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(v);
    const nsSize = (v) => Number.isInteger(v) && v >= -1 && v <= NS.MAX_FILE;
    const WHY = { count: 'more than ' + NS.MAX_FILES + ' files', size: 'over ' + Math.round(NS.MAX_FILE / 1048576) + ' MB', total: 'over ' + Math.round(NS.MAX_TOTAL / 1048576) + ' MB in all' };
    function onOffer(m) {
      if (!Array.isArray(m.files) || m.files.length > NS.MAX_FILES || !Array.isArray(m.skipped)) return false;
      if (!m.files.every((f) => f && nsName(f.name) && nsType(f.type) && nsSize(f.size))) return false;
      if (m.files.length && roNoUpload()) { finish(); return true; }
      m.skipped.forEach((s, i) => {
        if (!(s && nsName(s.name) && WHY[s.why])) return;
        const k = i === NS.MAX_SKIPPED_NAMES - 1 && /^([1-9]\d{0,6}) more files$/.exec(s.name);
        if (k) more += Number(k[1]); else missed.push(s.name + ' (' + WHY[s.why] + ')');
      });
      files = m.files;
      if (!files.length) { finish(); return true; }
      const t = missedText();
      o.toast('Receiving ' + files.length + ' shared file' + (files.length > 1 ? 's' : '') + '…' + (t ? ' ' + t : ''), t ? NS.SAY_MS : 0);
      state = 'files';
      pull();
      return true;
    }
    function onChunk(m) {
      if (typeof m.d !== 'string' || !m.d || !/^[A-Za-z0-9+/]+={0,2}$/.test(m.d)) return false;
      let bin;
      try { bin = atob(m.d); } catch (e) { quiet(e); return false; }
      got += bin.length; total += bin.length;
      if (got > NS.MAX_FILE || total > NS.MAX_TOTAL) { missed.push(files[cur].name + ' (too big)'); cur++; finish(); return true; }
      const u = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) u[k] = bin.charCodeAt(k);
      parts.push(u);
      pull();
      return true;
    }
    function next() {
      cur++; parts = []; got = 0;
      pull();
    }
    function onMsg(raw) {
      if (!waiting || state === 'done' || typeof raw !== 'string' || raw.length > NS.MAX_MSG) return;
      let m;
      try { m = JSON.parse(raw); } catch (e) { quiet(e); return; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;
      if (state === 'wait') {
        if (m.op !== 'offer') return;
        clearTimeout(timer); timer = null;
        waiting = false;
        if (!onOffer(m)) finish('Not shared: the app sent a list this page could not read');
        return;
      }
      if (m.op === 'fin') { if (cur >= files.length) finish(); return; }
      if (m.i !== cur || cur >= files.length) return;
      const step = { chunk: 1, end: 1, fail: 1 }[m.op] ? m.op : '';
      if (!step) return;
      waiting = false; clearTimeout(timer); timer = null;
      if (step === 'chunk') { if (!onChunk(m)) finish(); return; }
      const f = files[cur];
      if (step === 'end') ups.push(Promise.resolve(o.upload(new File(parts, f.name, { type: f.type }))).then((no) => { if (no !== '') missed.push(f.name + ' (' + (no || 'read-only') + ')'); }));
      else missed.push(f.name + ' (' + (m.why === 'size' ? WHY.size : 'could not be read') + ')');
      next();
    }
    o.link.onmessage = (ev) => onMsg(ev && ev.data);
    waiting = true;
    Promise.race([Promise.resolve(o.ready ? o.ready(NS.READY_FOR) : null), new Promise((r) => setTimeout(r, NS.READY_FOR))])
      .then(sayReady, (e) => { quiet(e); sayReady(); });
  }
  function pickFiles(dir) {
    const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true;
    inp.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
    inp.addEventListener('change', () => {
      if (!inp.files || !inp.files.length) toast('No file received from the picker');
      uploadFiles(inp.files, dir);
      setTimeout(() => { try { inp.remove(); } catch (e) { quiet(e); } }, 0);
    });
    document.body.appendChild(inp); inp.click();
  }
  function fmtBytes(n) { return n >= 1e9 ? (n / 1e9).toFixed(1) + 'G' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n + 'B'; }
  async function dlUrl(u, label) {
    toast(label);
    try {
      const r = await fetch(u, { cache: 'no-store' });
      if (!r.ok) { toast(r.status === 413 ? 'Too big for the TURN relay (50 MB max; a direct connection has no limit)' : 'Download failed (' + r.status + ')'); return; }
      const blob = await r.blob();
      let name = '';
      try { const cd = r.headers.get('content-disposition') || ''; const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(cd); if (m) name = decodeURIComponent(m[1].replace(/"/g, '')); } catch (e) { quiet(e); }
      if (!name) { try { name = decodeURIComponent((new URL(u, location.href).searchParams.get('path') || '').split('/').pop() || ''); } catch (e) { quiet(e); } }
      if (!name) name = /\/zip\b/.test(u) ? 'download.zip' : 'download';
      const safe = blob.type && /^(image\/svg\+xml|text\/html|application\/(xhtml\+xml|xml|javascript)|text\/(html|xml|javascript))/i.test(blob.type)
        ? new Blob([blob], { type: 'application/octet-stream' }) : blob;
      const burl = URL.createObjectURL(safe);
      const a = document.createElement('a'); a.href = burl; a.download = name; a.rel = 'noopener'; a.style.display = 'none';
      document.body.appendChild(a); a.click();
      setTimeout(function () { try { a.remove(); URL.revokeObjectURL(burl); } catch (e) { quiet(e); } }, 4000);
    } catch (e) { toast('Download failed — connection down?'); }
  }
  function browseFiles(path) {
    if (deskOn()) { _tb._shell.openFiles(path); return; }
    if (_tb._phone) { _tb._phone.sheet('files', { path: path || '' }); return; }
    toast('Files unavailable');
  }

  let _rec = null, _recing = false, _recStop = false;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  function stopRec() { _recStop = true; try { _rec && _rec.stop(); } catch (e) { quiet(e); } }
  function setRec(btn, on) {
    if (!btn) return;
    if (on) { if (btn._rl == null) btn._rl = btn.textContent; btn.textContent = '🔴'; btn.classList.add('c7rec'); }
    else { if (btn._rl != null) { btn.textContent = btn._rl; btn._rl = null; } btn.classList.remove('c7rec'); }
  }
  function dictate(onUpdate, onFinal, btn, onStatus) {
    const note = (m) => { toast(m); if (onStatus) { try { onStatus(m); } catch (e) { quiet(e); } } };
    if (!SpeechRec) { note('Voice not supported in this browser'); return; }
    if (_recing) { stopRec(); return; }
    _recStop = false;
    let accum = '';
    let emptyRuns = 0;
    const startSeg = () => {
      try {
        _rec = new SpeechRec(); _rec.lang = navigator.language || 'en-US';
        _rec.interimResults = true; _rec.continuous = false;
        let last = '';
        _rec.onresult = (ev) => {
          const r = ev.results[ev.results.length - 1];
          last = (r && r[0] && r[0].transcript) || last;
          onUpdate((accum + ' ' + last).trim(), { interim: (r && r.isFinal) ? '' : last, finalized: accum });
        };
        _rec.onerror = (ev) => {
          const e = (ev && ev.error) || 'failed';
          if (e === 'no-speech' || e === 'aborted') return;
          _recStop = true;
          if (e === 'not-allowed' || e === 'service-not-allowed') note('Mic blocked — allow microphone for this site');
          else if (e === 'network') note('Speech service unreachable (WARP?)');
          else note('Voice error: ' + e);
        };
        _rec.onend = () => {
          if (last.trim()) { accum = (accum + ' ' + last.trim()).trim(); emptyRuns = 0; } else { emptyRuns++; }
          onUpdate(accum, { interim: '', finalized: accum });
          const end = () => { _recing = false; setRec(btn, false); onFinal(accum.trim()); };
          if (!_recStop && emptyRuns < 2) { setTimeout(() => { if (_recStop) end(); else startSeg(); }, 120); return; }
          end();
        };
        _rec.start(); _recing = true; setRec(btn, true);
      } catch (e) { _recing = false; setRec(btn, false); onFinal(accum.trim()); }
    };
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true })
        .then((s) => { try { s.getTracks().forEach((t) => t.stop()); } catch (e) { quiet(e); } if (_recStop) onFinal(''); else startSeg(); })
        .catch((err) => note('Mic permission needed: ' + ((err && err.name) || 'denied')));
    } else { startSeg(); }
  }
  function voiceKey() { _tb.showTalk(); }
})();
