(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.shareUpload) return;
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
      document.addEventListener('drop', (e) => {
        if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
        stop(e); uploadFiles(e.dataTransfer.files);
      });
      document.addEventListener('paste', (e) => {
        const items = e.clipboardData && e.clipboardData.items; if (!items) return;
        const files = [];
        for (let i = 0; i < items.length; i++) { if (items[i].kind === 'file') { const f = items[i].getAsFile(); if (f) files.push(f); } }
        if (files.length) { e.preventDefault(); uploadFiles(files); }
      });
    })();
    return {
      SpeechRec, browseFiles, dictate, dlUrl, fmtBytes, pickFiles, sharePicker, stopRec, ttXferCap, voiceKey,
      get _recing() { return _recing; },
    };
  };

  const TT_TURN_CAP = 50 * 1024 * 1024;
  function ttXferCap() { const t = window.__ttTransport; return (t === 'turn' || t === 'ws') ? TT_TURN_CAP : Infinity; }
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
          const txt = (isImg ? 'Take a look at this image: ' : 'Take a look at this file: ') + d.path + ' ';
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
    const nm = file.name || 'upload';
    const szMB = file.size ? (file.size / 1e6).toFixed(1) : '?';
    const cap = ttXferCap();
    if (file.size && cap !== Infinity && file.size > cap) { toast('Too big: ' + nm + ' is ' + szMB + ' MB — over the TURN relay the limit is ' + Math.round(cap / 1e6) + ' MB (a direct connection has no limit).'); return; }
    toast('Uploading ' + nm + (file.size ? ' (' + szMB + ' MB)' : '') + '…');
    fetch('/__termtether/upload?name=' + encodeURIComponent(nm), {
      method: 'POST', cache: 'no-store',
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    }).then((r) => r.json()).then((d) => {
      if (!(d && d.ok && d.path)) { toast('Upload failed' + (d && d.error ? ': ' + d.error : '')); return; }
      const isImg = /^image\//.test(file.type || '') || /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif)$/i.test(d.path);
      const txt = (isImg ? 'Take a look at this image: ' : 'Take a look at this file: ') + d.path + ' ';
      if (dest && dest.win === '@current') { exitCopyThen(() => key(txt)); toast('Added ' + d.name + ' — review, then ⏎'); refocus(); }
      else if (dest && dest.win) {
        fetch('/__termtether/send', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ win: dest.win, text: txt, enter: false }) })
          .then((r) => r.json()).then((s) => toast(s && s.ok ? '✓ ' + d.name + ' staged in ' + dest.win + ' — ⏎ there to send' : 'Staged upload failed'))
          .catch(() => toast('Send failed — connection down?'));
      } else { toast('✓ Uploaded ' + d.name + ' → ' + d.path); }
    }).catch(() => toast('Upload failed — connection down?'));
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
          _tb.fillGlyphLabel(b, w.cmd, ' ' + w.index + ' ' + (w.name || '(unnamed)'), '    ');
          onTap(b, () => go({ win: tgt })); box.appendChild(b);
        });
      });
      const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Cancel'; onTap(cl, () => { closeSheet(); refocus(); }); box.appendChild(cl);
      ov.appendChild(box); ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
      document.body.appendChild(ov);
    });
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
          if (!_recStop && emptyRuns < 2) { setTimeout(() => { if (!_recStop) startSeg(); }, 120); return; }
          _recing = false; setRec(btn, false); onFinal(accum.trim());
        };
        _rec.start(); _recing = true; setRec(btn, true);
      } catch (e) { _recing = false; setRec(btn, false); onFinal(accum.trim()); }
    };
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true })
        .then((s) => { try { s.getTracks().forEach((t) => t.stop()); } catch (e) { quiet(e); } startSeg(); })
        .catch((err) => note('Mic permission needed: ' + ((err && err.name) || 'denied')));
    } else { startSeg(); }
  }
  function _micToTerminal(btn) {
    if (_recing) { stopRec(); return; }
    toast('🎤 Listening… tap 🎤 again to stop');
    dictate(
      (t) => toast('🎤 ' + (t.trim().slice(-60) || '…')),
      (text) => { if (text) { exitCopyThen(() => key('\x1b[200~' + text + '\x1b[201~')); toast('Inserted — tap ⏎ to send'); } refocus(); },
      btn
    );
  }

  function voiceKey() { _tb.showTalk(); }
})();
