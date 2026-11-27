(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.settingsSheets) return;
  let configQuiet, disablePush, enablePush, fmtMin, getJson, isOwnerUi, loadPart, onTap, ownerOnlyToast,
    ownerUiShows, postJson, pushBlockedHere, pushEnabled, quiet, toast, ttHandle, twoTap,
    viaNotify, writeClip;
  P.settingsSheets = (_tb) => {
    ({
      configQuiet, disablePush, enablePush, fmtMin, getJson, isOwnerUi, loadPart, onTap, ownerOnlyToast,
      ownerUiShows, postJson, pushBlockedHere, pushEnabled, quiet, toast, ttHandle, twoTap,
      viaNotify, writeClip,
    } = _tb);
    return { showBoxSettings, showFeedback, showNotifications, showShare, showUsage, withInfo };
  };

  function fmtTok(n) { return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : '' + (n || 0); }
  function fmtDur(min) { if (!min) return '0m'; const h = Math.floor(min / 60), m = min % 60; return h ? (h + 'h' + (m ? ' ' + m + 'm' : '')) : (m + 'm'); }

  function settingsFrame() {
    return (typeof window !== 'undefined' && window.__ttSettingsFrame) || null;
  }
  function settingsBox(spec) {
    spec = spec || {};
    const F = settingsFrame();
    if (F && typeof F.open === 'function') return F.open(spec);
    const doc = document;
    const page = doc.createElement('div');
    page.className = 'ttsetpage';
    try { if (spec.keep && page.dataset) page.dataset.ttkeep = spec.keep; } catch (e) { quiet(e); }
    try { if (spec.title && page.dataset) page.dataset.ttpage = spec.title; } catch (e1) { quiet(e1); }
    const back = doc.createElement('button');
    back.type = 'button';
    back.className = 'ttsetback';
    try { back.setAttribute('aria-label', 'Back'); } catch (e2) { quiet(e2); }
    back.textContent = '‹ ' + (spec.category || 'Settings') + (spec.title ? ' / ' + spec.title : '');
    const body = doc.createElement('div');
    body.className = 'ttsetpb';
    page.appendChild(back);
    page.appendChild(body);
    back.addEventListener('click', () => {
      if (typeof spec.onBack === 'function') spec.onBack();
      else if (page.remove) page.remove();
    });
    if (doc.body && doc.body.appendChild) doc.body.appendChild(page);
    body._page = page;
    return body;
  }
  function frameBack() {
    const F = settingsFrame();
    if (F && F.back) F.back();
  }
  function showUsage() {
    const box = settingsBox({ title: 'Usage', category: 'Privacy & feedback' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Usage — loading…'; box.appendChild(hd);
    const body = document.createElement('div'); body.style.cssText = 'padding:4px 2px'; box.appendChild(body);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
    const stamp = document.createElement('div');
    stamp.style.cssText = 'opacity:.6;font-size:11.5px;margin:2px 0 6px';
    box.insertBefore(stamp, body);
    const asOf = (ts) => { try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (e) { return ''; } };
    let _pollsLeft = 10;
    const paint = (d) => {
      hd.textContent = 'Usage';
      stamp.textContent = d.cachedAt
        ? ('as of ' + asOf(d.cachedAt) + (d.updating ? '  ·  updating…' : ''))
        : '';
      const D = window.__ttShellDom; const back = D && D.keep ? D.keep(box) : () => {};
      body.textContent = '';
      render(d);
      back();
      if (d.updating && _pollsLeft-- > 0 && box.isConnected) {
        setTimeout(() => {
          getJson('/__termtether/usage').then(paint).catch(quiet);
        }, 2000);
      }
    };
    getJson('/__termtether/usage').then(paint).catch(() => { hd.textContent = 'Usage'; body.textContent = 'Usage unavailable.'; });

    function render(d) {
      const P = d.periods || {};
      const section = (title, p) => {
        if (!p) return;
        const h = document.createElement('div'); h.style.cssText = 'font-weight:700;font-size:12px;color:var(--ttaccent);text-transform:uppercase;letter-spacing:.06em;margin:12px 0 4px'; h.textContent = title; body.appendChild(h);
        (p.tools || []).forEach((t) => {
          const row = document.createElement('div'); row.style.cssText = 'display:flex;justify-content:space-between;gap:10px;font-size:14px;margin:2px 0';
          const nm = document.createElement('span'); nm.textContent = t.name; nm.style.fontWeight = '600';
          const det = document.createElement('span'); det.style.opacity = '.85';
          det.textContent = t.total ? ('out ' + fmtTok(t.output) + ' · total ' + fmtTok(t.total)) : '—';
          row.appendChild(nm); row.appendChild(det); body.appendChild(row);
        });
        const lev = document.createElement('div'); lev.style.cssText = 'font-size:12.5px;opacity:.8;margin:4px 0 2px';
        lev.textContent = (p.leverage != null && p.wallMin) ? ('⏱ ' + fmtDur(p.aiMin) + ' agent time in ' + fmtDur(p.wallMin) + ' wall — ' + p.leverage + '× parallel') : '⏱ no agent activity';
        body.appendChild(lev);
      };
      section('Today' + (d.day ? ' (' + d.day + ')' : ''), P.today);
      section('This week', P.week);
      section('This month', P.month);
      const foot = document.createElement('div'); foot.style.cssText = 'opacity:.6;font-size:11.5px;margin-top:8px;line-height:1.4'; foot.textContent = '“total” includes cached/context reads. Leverage = agent working-time ÷ your wall time (parallel agents count more).'; body.appendChild(foot);
    }
  }

  function withInfo(ctl, title, text) {
    const IT = window.__ttInfoTip, at = ctl.parentNode, next = ctl.nextSibling;
    if (!IT) return ctl;
    const w = IT.row(ctl, title, text);
    if (at) at.insertBefore(w, next);
    return w;
  }
  function showNotifications() {
    const box = settingsBox({ title: 'Notifications', category: 'Notifications' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Notifications'; box.appendChild(hd);
    const item = (label, fn) => { const b = document.createElement('button'); b.className = 'c7it c7win'; b.textContent = label; onTap(b, fn); box.appendChild(b); return b; };
    const Tog = window.__ttToggle;
    const muteItem = (Tog && typeof Tog.create === 'function') ? Tog.create({
      label: 'Notifications',
      checked: false,
      onToggle() {
        if (!pushEnabled()) { enablePush(true).then(refreshMute); return; }
        muteItem.set({ pending: true });
        postJson('/__termtether/mute').then((d) => {
          toast((d && d.muted) ? 'Notifications muted' : 'Notifications on');
          refreshMute();
        }).catch(() => { toast('Mute failed'); muteItem.set({ pending: false }); refreshMute(); });
      },
    }) : item('Notifications', () => {
      if (!pushEnabled()) { enablePush(true).then(refreshMute); return; }
      postJson('/__termtether/mute').then((d) => {
        toast((d && d.muted) ? 'Notifications muted' : 'Notifications on'); refreshMute();
      }).catch(() => toast('Mute failed'));
    });
    if (Tog && typeof Tog.create === 'function') box.appendChild(muteItem);
    function paintMute(n) { if (muteItem.set) muteItem.set(n); else if (n && n.label) muteItem.textContent = n.label; }
    function refreshMute() {
      if (!pushEnabled()) {
        paintMute({
          label: pushBlockedHere() ? 'Notifications unavailable here' : 'Notifications',
          checked: false, secure: undefined, disabled: false, pending: false, flip: !pushBlockedHere(),
        });
        return;
      }
      getJson('/__termtether/mute').then((d) => {
        paintMute({ label: 'Mute', checked: !!(d && d.muted), secure: 'on', disabled: false, pending: false, flip: true });
      }).catch(() => { paintMute({ label: 'Mute', checked: false, secure: 'on', disabled: false, pending: false, flip: true }); });
    }
    refreshMute();
    if (viaNotify() && pushEnabled()) item('\u{1F515} Turn off on this device', () => { disablePush(); frameBack(); });
    const quietItem = item('🌙 Quiet hours', () => configQuiet(quietItem));
    try { getJson('/__termtether/quiet').then((c) => { quietItem.textContent = (c && c.enabled) ? ('🌙 Quiet: daily ' + fmtMin(c.start) + '–' + fmtMin(c.end)) : '🌙 Quiet hours: off'; }).catch(quiet); } catch (e) { quiet(e); }
    const NOTIF_HELP = 'Mute silences everything; Quiet hours only silences routine pings on a daily schedule.';
    withInfo(muteItem, 'Mute', NOTIF_HELP); withInfo(quietItem, 'Quiet hours', NOTIF_HELP);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
  }

  function showFeedback() {
    const box = settingsBox({ title: 'Send feedback', category: 'Privacy & feedback', standalone: true });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Send feedback'; box.appendChild(hd);
    const ta = document.createElement('textarea');
    ta.placeholder = 'What’s working, what’s broken, what you’d like…';
    ta.style.cssText = 'width:100%;box-sizing:border-box;min-height:120px;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:10px;padding:10px;margin:2px 0;font:inherit;resize:vertical';
    box.appendChild(ta);
    const note = document.createElement('div'); note.style.cssText = 'color:var(--ttdim);font-size:12px;padding:4px 2px 6px'; note.textContent = 'Goes straight to the developers. Mention what you were doing.'; box.appendChild(note);
    const shot = feedbackShot(box);
    const close = () => { shot.done(); if (settingsFrame()) frameBack(); else if (box._page && box._page.remove) box._page.remove(); };
    if (box._page) box._page._teardown = shot.done;
    const send = document.createElement('button'); send.className = 'c7it'; send.style.cssText = 'color:var(--ttok);text-align:center'; send.textContent = 'Send';
    onTap(send, () => {
      const message = (ta.value || '').trim();
      if (!message) { toast('Type something first'); return; }
      if (shot.busy()) { toast('Wait for the screenshot preview, or untick it'); return; }
      const att = shot.payload();
      send.textContent = 'Sending…';
      const body = { message: message, page: location.hostname };
      if (att) body.shot = att;
      fetch('/__termtether/feedback', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        .then((r) => r.json().catch(() => ({})).then((d) => ({ ok: r.ok && d && d.ok, status: r.status, dropped: !!att && d && d.shot === false })))
        .then((o) => {
          if (o.ok) { close(); toast(o.dropped ? 'Feedback sent (without the screenshot)' : 'Thanks — feedback sent ✓'); }
          else if (o.status === 401) { toast('Sign in to send feedback'); send.textContent = 'Send'; }
          else if (o.status === 403) { toast('Only the owner can send feedback from this TermTether'); send.textContent = 'Send'; }
          else if (o.status === 503) { toast('Feedback isn’t set up yet'); send.textContent = 'Send'; }
          else if (o.status === 429) { toast('That’s a lot of feedback at once — try again later'); send.textContent = 'Send'; }
          else { toast('Could not send — try again'); send.textContent = 'Send'; }
        })
        .catch(() => { toast('Could not send — try again'); send.textContent = 'Send'; });
    });
    box.appendChild(send);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, close);
    box.appendChild(cl);
    setTimeout(() => { try { ta.focus(); } catch (e) { quiet(e); } }, 50);
  }

  function feedbackShot(box) {
    const page = (box.closest && box.closest('.ttsetpage')) || box;
    const wrap = document.createElement('div'); wrap.style.cssText = 'padding:2px 2px 8px;font-size:13px';
    const row = document.createElement('label'); row.style.cssText = 'display:flex;gap:8px;align-items:flex-start;cursor:pointer';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = false;
    const txt = document.createElement('span');
    const t1 = document.createElement('div'); t1.textContent = 'Attach a screenshot of this window';
    const t2 = document.createElement('div'); t2.style.cssText = 'color:var(--ttdim);font-size:12px';
    t2.textContent = 'It shows whatever is on screen, including your terminal. Only TermTether admins can see it. Deleted after 30 days.';
    txt.appendChild(t1); txt.appendChild(t2);
    row.appendChild(cb); row.appendChild(txt); wrap.appendChild(row);
    const msg = document.createElement('div'); msg.style.cssText = 'color:var(--ttdim);font-size:12px;padding:4px 0'; wrap.appendChild(msg);
    const pv = document.createElement('div'); pv.style.cssText = 'display:none;padding-top:4px'; wrap.appendChild(pv);
    box.appendChild(wrap);
    let cap = null, cur = null, url = '', busy = false, gen = 0, hide = false;
    const setUrl = (u) => { if (url) { try { URL.revokeObjectURL(url); } catch (e) { quiet(e); } } url = u; };
    const clear = () => { gen++; busy = false; cap = null; cur = null; hide = false; setUrl(''); pv.style.display = 'none'; pv.textContent = ''; };
    const fail = () => { clear(); cb.checked = false; msg.textContent = 'Couldn’t capture the screen. Your feedback will be sent without it.'; };
    const btn = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'c7it'; b.style.cssText = 'display:inline-block;width:auto;padding:4px 10px;margin:0 6px 0 0;font-size:12px'; b.textContent = label; onTap(b, fn); return b; };
    function paint() {
      pv.textContent = '';
      const img = document.createElement('img'); img.alt = 'Screenshot preview'; img.src = url;
      img.style.cssText = 'display:block;max-width:100%;max-height:120px;border:1px solid var(--ttline2);border-radius:6px;margin-bottom:6px';
      pv.appendChild(img);
      pv.appendChild(btn('Retake', take));
      pv.appendChild(btn('Remove', () => { clear(); cb.checked = false; msg.textContent = ''; }));
      if (cap && cap.hasTerm) {
        const hl = document.createElement('label'); hl.style.cssText = 'display:inline-flex;gap:6px;align-items:center;font-size:12px;cursor:pointer';
        const hc = document.createElement('input'); hc.type = 'checkbox'; hc.checked = hide;
        hc.addEventListener('change', () => { hide = hc.checked; rerender(); });
        hl.appendChild(hc); hl.appendChild(document.createTextNode('Hide terminal text')); pv.appendChild(hl);
      }
      pv.style.display = '';
    }
    function rerender() {
      const g = ++gen; busy = true; msg.textContent = 'Preparing the screenshot…';
      cap.render({ hideTerm: hide }).then((r) => {
        if (g !== gen) return;
        cur = r; busy = false; msg.textContent = ''; setUrl(URL.createObjectURL(r.blob)); paint();
      }, () => { if (g === gen) fail(); });
    }
    function take() {
      const g = ++gen; busy = true; hide = false; msg.textContent = 'Capturing…'; pv.style.display = 'none';
      loadPart('feedback-capture.js', [])
        .then(() => {
          const C = window.__ttShotCapture;
          if (!C || typeof C.capture !== 'function') throw new Error('run');
          return C.capture({ exclude: page });
        })
        .then((c) => { if (g !== gen) return; cap = c; rerender(); }, () => { if (g === gen) fail(); });
    }
    cb.addEventListener('change', () => { if (cb.checked) { msg.textContent = ''; take(); } else { clear(); msg.textContent = ''; } });
    return {
      busy: () => cb.checked && (busy || !cur),
      payload: () => (cb.checked && cur ? { b64: cur.b64, w: cur.w, h: cur.h } : null),
      done: clear,
    };
  }

  const MOVED_BOX_KEYS = { 'files.deleteWarn': 1, 'collab.readReceipts': 1, 'sync.enabled': 1 };
  function visibleBoxSettings(rows) {
    if (!rows || !rows.length) return rows;
    const out = [];
    for (let i = 0; i < rows.length; i++) if (!rows[i] || !MOVED_BOX_KEYS[rows[i].key]) out.push(rows[i]);
    return out;
  }
  function showBoxSettings() {
    const box = settingsBox({ title: 'Sessions & sync', category: 'TermTether' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Sessions & sync'; box.appendChild(hd);
    const hdi = withInfo(hd, 'Sessions & sync', 'Stored on this TermTether, so they are the same from every device. Each row shows the value in effect and where it came from.');
    hdi.style.justifyContent = 'space-between';
    const list = document.createElement('div'); box.appendChild(list);

    const SRC = { default: 'the built-in default', user: 'you', operator: 'the operator' };
    const write = (body, okMsg) => {
      return fetch('/__termtether/settings', {
        method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }).then((r) => r.json().catch(() => ({}))).then((d) => {
        const painted = !!(d && d.settings);
        if (painted) paint(visibleBoxSettings(d.settings));
        if (d && d.ok) toast(d.error || okMsg);
        else toast((d && d.error) || 'Could not save', d && d.locked ? 6000 : undefined);
        return painted;
      }).catch(() => { toast('Could not save'); return false; });
    };

    function row(s) {
      const wrap = document.createElement('div'); wrap.style.cssText = 'margin:0 0 12px'; wrap.dataset.ttkey = s.key;
      const label = s.label + (s.locked ? ' (operator-set)' : '');
      const Tog = window.__ttToggle;
      let b;
      if (Tog && typeof Tog.create === 'function') {
        b = Tog.create({
          label,
          checked: !!s.value,
          secure: s.secure,
          flip: !s.locked,
          onToggle(next) {
            if (s.locked) { toast('Set on this TermTether by the operator (' + s.env + ') — change it in site.env', 6000); return; }
            b.set({ pending: true });
            write({ key: s.key, value: !!next }, s.label + ' ' + (next ? 'on' : 'off')).then((painted) => {
              if (!painted) b.set({ pending: false, checked: !!s.value });
            });
          },
        });
      } else {
        b = document.createElement('button');
        b.className = 'c7it c7win';
        b.textContent = label;
        onTap(b, () => {
          if (s.locked) { toast('Set on this TermTether by the operator (' + s.env + ') — change it in site.env', 6000); return; }
          write({ key: s.key, value: !s.value }, s.label + ' ' + (s.value ? 'off' : 'on'));
        });
      }
      b.dataset.ttfk = 'box:' + s.key;
      wrap.appendChild(b);
      if (s.help) withInfo(b, s.label, s.help);
      const src = document.createElement('div');
      src.style.cssText = 'color:var(--ttdim);font-size:12px;padding:4px 4px 0';
      src.textContent = 'Set by ' + (SRC[s.source] || s.source)
        + (s.source === 'operator' ? ' in ' + s.env + ' (site.env)' : '')
        + ' · default ' + (s.default ? 'on' : 'off');
      wrap.appendChild(src);
      if (s.source === 'user') {
        const rst = document.createElement('button');
        rst.className = 'c7it'; rst.style.cssText = 'margin-top:6px;font-size:13px;color:var(--ttmute)'; rst.dataset.ttfk = 'boxrst:' + s.key;
        rst.textContent = '↩ Reset to default (' + (s.default ? 'on' : 'off') + ')';
        onTap(rst, () => write({ key: s.key, reset: true }, s.label + ' reset to default'));
        wrap.appendChild(rst);
      }
      return wrap;
    }

    function paint(rows) {
      const D = window.__ttShellDom;
      const ae = document.activeElement;
      const fk = (ae && box.contains(ae) && ae.dataset && ae.dataset.ttfk) || '';
      const back = D && D.keep ? D.keep(box) : () => {};
      const have = Array.prototype.slice.call(list.children);
      const same = rows && rows.length && have.length === rows.length
        && rows.every((s, i) => have[i].dataset && have[i].dataset.ttkey === s.key);
      if (same) {
        rows.forEach((s, i) => { const old = have[i]; list.insertBefore(row(s), old); list.removeChild(old); });
      } else {
        list.textContent = '';
        if (!rows || !rows.length) {
          const e = document.createElement('div');
          e.style.cssText = 'color:var(--ttmute);font-size:13px;padding:8px 4px';
          e.textContent = 'This TermTether reported no settings.';
          list.appendChild(e);
        } else rows.forEach((s) => list.appendChild(row(s)));
      }
      back();
      if (fk.indexOf('boxrst:') === 0 && !box.contains(document.activeElement)) {
        const k = 'box:' + fk.slice(7);
        const t = Array.prototype.find.call(list.querySelectorAll('[data-ttfk]'), (x) => x.dataset && x.dataset.ttfk === k);
        if (t && t.focus) { try { t.focus({ preventScroll: true }); } catch (e) { t.focus(); } }
      }
    }

    const loading = document.createElement('div');
    loading.style.cssText = 'color:var(--ttmute);font-size:13px;padding:8px 4px'; loading.textContent = 'Reading settings…';
    list.appendChild(loading);
    getJson('/__termtether/settings').then((d) => paint(visibleBoxSettings(d && d.settings))).catch(() => {
      list.textContent = ''; loading.textContent = 'Could not read settings from this TermTether.'; list.appendChild(loading);
    });

    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
  }

  function shareLink(origin, pathname, handle, owner) {
    const o = String(origin || ''), h = String(handle || ''), w = String(owner || '').trim().toLowerCase();
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/.test(o)) return '';
    const seg = String(pathname || '').split('/')[1] || '';
    const base = o + (h && seg === h && /^[a-z0-9][a-z0-9-]{0,62}$/.test(h) ? '/' + h : '/');
    return base + (/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/.test(w) ? '#tto=' + w : '');
  }
  const SHARE_ROLE_PICK = [
    ['standard', 'Standard', 'Full access: a shell as your Unix account, in your tmux sessions.'],
    ['read-only', 'Read-only', 'Can watch every workspace on this TermTether, but cannot type. No file browsing or downloads, and no forwarded HTTP.'],
  ];
  function shareRoleLabel(role) { return role === 'co-owner' ? 'Co-owner' : role === 'standard' ? 'Standard' : 'Read-only'; }
  function shareRowFor(rows, input) {
    let v = String(input || '').trim().toLowerCase();
    if (!/^(email|github):/.test(v)) v = v.indexOf('@') > 0 ? 'email:' + v : 'github:' + v.replace(/^@/, '');
    return (rows || []).find((e) => String(e.sub || '').toLowerCase() === v) || null;
  }
  function shareRolesKnown(d) { return !!(d && Array.isArray(d.roles) && d.roles.indexOf('read-only') >= 0 && d.roles.indexOf('standard') >= 0); }
  function showShare() {
    if (!ownerUiShows('share', isOwnerUi())) return ownerOnlyToast();
    const box = settingsBox({ title: 'People with access', category: 'Security & sharing' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'People with access'; box.appendChild(hd);
    const txt = (t, css) => { const d = document.createElement('div'); d.style.cssText = css || 'color:var(--ttmute);font-size:12.5px;line-height:1.5;padding:0 4px 8px'; d.textContent = t; return d; };
    const warn = txt('', 'color:var(--ttwarn);font-size:12.5px;line-height:1.5;padding:0 4px 8px'); box.appendChild(warn);
    const list = document.createElement('div'); box.appendChild(list);
    const inp = document.createElement('input');
    inp.type = 'text'; inp.placeholder = 'github:login or email:address'; inp.autocapitalize = 'off'; inp.spellcheck = false;
    inp.style.cssText = 'width:100%;box-sizing:border-box;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:10px;padding:10px;margin:8px 0 4px;font:inherit';
    const add = document.createElement('button'); add.className = 'c7it'; add.style.cssText = 'color:var(--ttok);text-align:center'; add.textContent = 'Share';
    const emailNote = txt(''); const kickNote = txt(''); const linkBox = document.createElement('div');
    const rolePick = document.createElement('fieldset');
    rolePick.style.cssText = 'display:none;border:1px solid var(--ttline2);border-radius:10px;margin:4px 0;padding:4px 10px 6px';
    const rlg = document.createElement('legend'); rlg.textContent = 'Their role'; rlg.style.cssText = 'color:var(--ttmute);font-size:12.5px;padding:0 4px';
    rolePick.appendChild(rlg);
    SHARE_ROLE_PICK.forEach((o, i) => {
      const lab = document.createElement('label'); lab.style.cssText = 'display:flex;gap:10px;align-items:flex-start;padding:6px 0;cursor:pointer';
      const rb = document.createElement('input'); rb.type = 'radio'; rb.name = 'ttsharerole'; rb.value = o[0]; rb.checked = i === 0; rb.style.cssText = 'margin:3px 0 0';
      const t = document.createElement('span'); t.style.cssText = 'color:var(--tttext);font-size:14px'; t.textContent = o[1];
      const ds = document.createElement('span'); ds.style.cssText = 'display:block;color:var(--ttmute);font-size:12.5px;line-height:1.4'; ds.textContent = o[2];
      t.appendChild(ds); lab.appendChild(rb); lab.appendChild(t); rolePick.appendChild(lab);
    });
    const pickedRole = () => { const c = rolePick.querySelector('input[name="ttsharerole"]:checked'); return c ? c.value : 'standard'; };
    let canEdit = false, rolesOn = false, rowsNow = [];
    const post = (body) => fetch('/__termtether/share', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => r.json().catch(() => ({})).then((d) => Object.assign({ status: r.status }, d)));
    function paint(d) {
      list.textContent = '';
      if (d && d.code === 'owner-only') {
        warn.textContent = 'Only the owner can manage sharing.';
        inp.style.display = add.style.display = 'none'; canEdit = false; return;
      }
      canEdit = true;
      rolesOn = shareRolesKnown(d); rolePick.style.display = rolesOn ? '' : 'none';
      warn.textContent = (d && d.notes && d.notes.access) || '';
      emailNote.textContent = [d && d.notes && d.notes.email, d && d.notes && d.notes.login].filter(Boolean).join(' ');
      kickNote.textContent = (d && d.notes && d.notes.kick) || '';
      if (d && d.refused) list.appendChild(txt('The share list on this TermTether ' + d.refused.replace(/^shares\.json /, '') + ' — no guests are allowed until it is fixed on this TermTether.', 'color:var(--ttred);font-size:13px;padding:4px'));
      const rows = (d && d.shares) || []; rowsNow = rows;
      if (!rows.length) list.appendChild(txt('Not shared with anyone.', 'color:var(--ttmute);font-size:13px;padding:8px 4px'));
      rows.forEach((e) => {
        const b = document.createElement('button'); b.className = 'c7it c7win'; b.dataset.ttfk = 'share:' + e.sub;
        b.textContent = (e.kind === 'email' ? '✉ ' : '🐙 ') + e.sub + ' — Remove & disconnect';
        twoTap(b, '✕ Remove ' + e.sub + ' and disconnect them now — Confirm? Yes', 'Stops sharing and closes their open sessions immediately', () => {
          post({ op: 'rm', target: e.sub }).then((r) => {
            if (r && r.ok && r.stillAllowed) { paint(r); toast(r.warn, 8000); }
            else if (r && r.ok) { paint(r); toast('Removed ' + e.sub + ' — sessions disconnected. This cannot undo what they did while connected.', 6000); }
            else toast((r && r.error) || 'Could not remove');
          }).catch(() => toast('Could not reach this TermTether'));
        });
        list.appendChild(b);
        if (rolesOn) list.appendChild(roleRow(e));
        const noteOn = !!(e.caps && e.caps.notifications);
        const Tog = window.__ttToggle;
        const nb = (Tog && typeof Tog.create === 'function') ? Tog.create({
          label: '🔔 Share notifications',
          checked: noteOn,
          secure: 'off',
          onToggle(next) {
            nb.set({ pending: true });
            post({ op: 'cap', target: e.sub, cap: 'notifications', on: !!next }).then((r) => {
              if (r && r.ok) paint(r);
              else { toast((r && r.error) || 'Could not update'); nb.set({ pending: false, checked: !next }); }
            }).catch(() => { toast('Could not reach this TermTether'); nb.set({ pending: false, checked: !next }); });
          },
        }) : document.createElement('button');
        if (!(Tog && typeof Tog.create === 'function')) {
          nb.className = 'c7it';
          nb.textContent = '🔔 Share notifications';
          onTap(nb, () => post({ op: 'cap', target: e.sub, cap: 'notifications', on: !noteOn }).then((r) => { if (r && r.ok) paint(r); else toast((r && r.error) || 'Could not update'); }).catch(() => toast('Could not reach this TermTether')));
        }
        list.appendChild(nb);
      });
    }
    function roleRow(e) {
      const row = document.createElement('div'); row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 4px 8px;font-size:12.5px;color:var(--ttmute)';
      const cap = document.createElement('span'); cap.textContent = 'Role · changing it reconnects them';
      const sel = document.createElement('select'); sel.setAttribute('aria-label', 'Role for ' + e.sub); sel.dataset.ttrole = e.sub;
      sel.style.cssText = 'background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:8px;padding:6px 8px;font:inherit;font-size:13px';
      const opts = (e.role === 'co-owner' ? [['co-owner', 'Co-owner']] : []).concat(SHARE_ROLE_PICK);
      opts.forEach((o) => { const op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; sel.appendChild(op); });
      const cur = opts.some((o) => o[0] === e.role) ? e.role : 'read-only';
      sel.value = cur;
      let settle = 0, busy = false;
      const refocus = () => { const n = [].find.call(list.querySelectorAll('select'), (x) => x.dataset.ttrole === e.sub); if (n) n.focus(); };
      const undo = (msg, focused) => { busy = false; sel.value = cur; sel.disabled = false; if (focused) sel.focus(); toast(msg, 6000); };
      const send = () => {
        const want = sel.value;
        if (!canEdit || busy || want === cur) return;
        const focused = document.activeElement === sel;
        busy = true; sel.disabled = true;
        post({ op: 'role', target: e.sub, role: want }).then((r) => {
          if (r && r.ok) { paint(r); if (focused) refocus(); toast(r.changed ? e.sub + ' is now ' + shareRoleLabel(r.role) + ' — their open sessions reconnect' : e.sub + ' is already ' + shareRoleLabel(r.role)); }
          else undo((r && r.error) || 'Could not change the role', focused);
        }).catch(() => undo('Could not reach this TermTether', focused));
      };
      sel.addEventListener('change', () => { clearTimeout(settle); settle = setTimeout(() => { settle = 0; send(); }, 700); });
      sel.addEventListener('blur', () => { if (settle) { clearTimeout(settle); settle = 0; send(); } });
      row.appendChild(cap); row.appendChild(sel);
      return row;
    }
    onTap(add, () => {
      const target = (inp.value || '').trim();
      if (!canEdit) return;
      if (!target) { toast('Type a GitHub login or an email'); return; }
      add.textContent = 'Sharing…';
      const have = shareRowFor(rowsNow, target);
      const picked = rolesOn ? pickedRole() : '', role = have ? '' : picked;
      post(role ? { op: 'add', target: target, role: role } : { op: 'add', target: target }).then((r) => {
        add.textContent = 'Share';
        if (r && !r.ok && r.code === 'role-via-add') toast(r.error || 'Already shared — change their role on their row', 8000);
        else if (r && r.ok && !r.added && rolesOn) { paint(r); inp.value = ''; toast('Already shared with ' + r.sub + ' as ' + shareRoleLabel(r.role) + ' — change their role on their row', 6000); }
        else if (r && r.ok && picked && r.role !== picked) { paint(r); inp.value = ''; toast(r.sub + ' has ' + shareRoleLabel(r.role) + ' access, not ' + shareRoleLabel(picked) + ' — check the list', 8000); }
        else if (r && r.ok) { paint(r); inp.value = ''; toast((r.added ? 'Shared with ' : 'Already shared with ') + r.sub + (role ? ' as ' + shareRoleLabel(r.role) : '') + (r.added ? ' — send them the link' : ''), r.warn ? 6000 : undefined); }
        else toast((r && r.error) || 'Could not share', 6000);
      }).catch(() => { add.textContent = 'Share'; toast('Could not reach this TermTether'); });
    });
    box.appendChild(inp); box.appendChild(rolePick); box.appendChild(add); box.appendChild(emailNote); box.appendChild(kickNote);
    const link = shareLink(location.origin, location.pathname, ttHandle() || '', window.__TT_OWNER || '');
    if (link) {
      const lb = document.createElement('button'); lb.className = 'c7it'; lb.style.cssText = 'font-size:13px;word-break:break-all';
      lb.textContent = '🔗 Copy link: ' + link;
      onTap(lb, () => { writeClip(link); toast('Link copied — send it to them yourself'); });
      linkBox.appendChild(lb);
      if (link.indexOf('#tto=') < 0) linkBox.appendChild(txt('This browser has not confirmed the owner on GitHub, so the link cannot vouch for this TermTether: your guest will be asked to trust its key.'));
    }
    box.appendChild(linkBox);
    const loading = txt('Reading the share list…', 'color:var(--ttmute);font-size:13px;padding:8px 4px'); list.appendChild(loading);
    fetch('/__termtether/share', { cache: 'no-store' }).then((r) => r.json().catch(() => ({}))).then(paint)
      .catch(() => { loading.textContent = 'Could not read the share list from this TermTether.'; });
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
  }
})();
