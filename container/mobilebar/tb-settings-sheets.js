(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.settingsSheets) return;
  let configQuiet, disablePush, enablePush, fmtMin, getJson, isOwnerUi, kbInset, loadPart, onTap, ownerOnlyToast,
    ownerUiShows, postJson, pushBlockedHere, pushEnabled, quiet, toast, ttHandle, twoTap,
    viaNotify, writeClip;
  P.settingsSheets = (_tb) => {
    ({
      configQuiet, disablePush, enablePush, fmtMin, getJson, isOwnerUi, kbInset, loadPart, onTap, ownerOnlyToast,
      ownerUiShows, postJson, pushBlockedHere, pushEnabled, quiet, toast, ttHandle, twoTap,
      viaNotify, writeClip,
    } = _tb);
    return { showBoxSettings, showFeedback, showNotifications, showShare, withInfo };
  };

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
  function linkJson(r) {
    return r.json().catch(() => null).then((d) => {
      if (d && (d.code === 'owner-only' || (r.status < 400 && Array.isArray(d.shares)))) return d;
      throw Object.assign(new Error('http'), { status: r.status < 400 ? 0 : r.status });
    });
  }
  function firstRead(box, read, paint, say) {
    const gone = () => box.isConnected === false;
    const go = () => read().then((d) => { r.stop(); paint(d); }).catch((e) => { const f = r.failed(e); say(f.text); });
    const r = window.__ttShellRetry.make({
      attempt: () => (gone() ? r.stop() : go()),
      onLink: (f) => (gone() ? r.stop() : say(f.text)),
    });
    go();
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
    const draft = typeof window.__ttFeedbackDraft === 'string' ? window.__ttFeedbackDraft : '';
    window.__ttFeedbackDraft = '';
    if (draft) ta.value = draft.slice(0, 2000);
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
        .then((r) => r.json().catch(() => ({})).then((d) => ({ ok: r.ok && d && d.ok, status: d && d.error === 'unreachable' ? 0 : r.status, dropped: !!att && d && d.shot === false })))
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

  const MOVED_BOX_KEYS = { 'files.deleteWarn': 1, 'collab.readReceipts': 1, 'sync.enabled': 1, 'sync.people': 1, 'sync.forwards': 1, 'chat.enabled': 1, 'chat.shareAway': 1, 'metrics.netdataPort': 1, 'files.uploadDir': 1 };
  function visibleBoxSettings(rows) {
    if (!rows || !rows.length) return rows;
    const out = [];
    for (let i = 0; i < rows.length; i++) if (!rows[i] || (!MOVED_BOX_KEYS[rows[i].key] && !rows[i].part)) out.push(rows[i]);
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
    firstRead(box, () => getJson('/__termtether/settings'), (d) => paint(visibleBoxSettings(d && d.settings)), (wait) => {
      list.textContent = ''; loading.textContent = wait || 'Could not read settings from this TermTether.'; list.appendChild(loading);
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
    ['standard', 'Standard', 'Full access, including a shell.'],
    ['read-only', 'Read-only', 'Can watch every workspace on this TermTether, but cannot type. No file browsing or downloads, and no forwarded HTTP.'],
  ];
  function shareRoleLabel(role) { return role === 'co-owner' ? 'Co-owner' : role === 'standard' ? 'Standard' : 'Read-only'; }
  function shareRowFor(rows, input) {
    const t = shareIdentify(input);
    return (t.ok && (rows || []).find((e) => e.sub === t.sub)) || null;
  }
  function shareLinksText(e) {
    const l = (e && Array.isArray(e.links) && e.links) || [];
    if (!l.length) return '';
    const on = l.map((x) => x.name || x.port).filter((x, i, a) => a.indexOf(x) === i).join(', ');
    const n = l.filter((x) => x.unsaved).length;
    return l.length + (l.length === 1 ? ' shared link they made ' : ' shared links they made ') + (n ? (l.length === 1 ? 'is' : 'are') + ' not stopped for good' : l.length === 1 ? 'still works' : 'still work') + ' (' + on + ')';
  }
  function shareStopError(ok, d) {
    if (ok || (d && (d.error === 'no such shared link' || d.error === 'not forwarded'))) return '';
    return (d && d.unsaved && d.error) || 'Some links could not be stopped — check the list';
  }
  function shareRolesKnown(d) { return !!(d && Array.isArray(d.roles) && d.roles.indexOf('read-only') >= 0 && d.roles.indexOf('standard') >= 0); }
  function shareIdentify(input) {
    const raw = String(input == null ? '' : input).trim();
    const no = (why) => ({ ok: false, why: why });
    if (!raw) return no('');
    if (raw.length > 300 || /[^\x21-\x7e]/.test(raw)) return no('Not valid yet: plain letters, digits and signs only, with no spaces');
    const s = raw.replace(/[A-Z]+/g, (m) => m.toLowerCase());
    if (/^local:/.test(s)) return no('local: is this TermTether itself and cannot be shared with');
    const m = /^([a-z]+):(.*)$/.exec(s);
    if (m && m[1] !== 'email' && m[1] !== 'github') return no('Only email: or github: can go before the colon');
    const kind = m ? m[1] : s.indexOf('@') > 0 ? 'email' : 'github';
    const v = m ? m[2] : kind === 'github' ? s.replace(/^@/, '') : s;
    if (kind === 'email') {
      if (v.length > 254 || !/^[A-Za-z0-9.!#$%&*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(v)) return no('Not a full email address yet');
    } else if (!/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/.test(v)) return no('Not a GitHub username: letters, digits and single hyphens, at most 39');
    return { ok: true, sub: kind + ':' + v, kind: kind, name: v, bare: !m && kind === 'github' && s[0] !== '@' };
  }
  function shareReads(t) {
    if (!t.ok) return t.why;
    if (t.kind === 'email') return 'Email address';
    return 'GitHub user ' + t.name;
  }
  function shareName(sub) { return String(sub || '').replace(/^(email|github):/, ''); }
  const SHARE_SAYS = {
    full: 'They get full access: a shell as your Unix account, in your tmux sessions. Share only with someone you would hand your unlocked laptop to.',
    email: 'They get in only by signing in with this address. If they sign in with GitHub, it must be their primary, verified GitHub email.',
    github: 'If they rename or delete this GitHub account, whoever takes the name next gets in. An email is safer.',
    kick: 'This closes their sessions, but cannot undo anything they did or set up while they had a shell: an SSH key, a cron job, a running process, another share, a TT_ALLOWED_SUBS line. Check `share ls` and relay.env afterwards.',
  };
  const SHARE_ICON = {
    email: 'M3 3h10a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 13 13H3a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 3 3zM2 4.5l6 4.5 6-4.5',
    github: 'M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z',
  };
  function shareIcon(kind) {
    const N = 'http://www.w3.org/2000/svg', svg = document.createElementNS(N, 'svg'), p = document.createElementNS(N, 'path'), line = kind === 'email';
    for (const [k, v] of [['viewBox', '0 0 16 16'], ['width', '16'], ['height', '16'], ['aria-hidden', 'true']]) svg.setAttribute(k, v);
    p.setAttribute('d', SHARE_ICON[kind]); p.setAttribute('fill', line ? 'none' : 'currentColor');
    if (line) { p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '1.4'); }
    svg.appendChild(p);
    return svg;
  }
  const SHARE_CSS = '.ttshp{margin:0 0 14px;padding:10px 12px;border:1px solid var(--ttline2);border-radius:10px;background:var(--ttkey);overflow-wrap:anywhere;font-size:13px;line-height:1.45;color:var(--tttext)}'
    + '.ttshtop{display:flex;align-items:center;gap:8px;padding-bottom:8px}.ttshname{flex:1;min-width:0;font-weight:600;font-size:14.5px}'
    + '.ttshico{flex:none;display:inline-grid;color:var(--ttsoft)}.ttshbadge{flex:none;padding:1px 8px;border:1px solid var(--ttline2);border-radius:9px;font-size:12px;color:var(--ttsoft)}'
    + '.ttshrow{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:44px;padding:4px 0;border-top:1px solid var(--ttline)}'
    + '.ttshrow>span{flex:1 1 150px;min-width:0}.ttshhint{display:block;font-size:12.5px;font-weight:400;line-height:1.4;color:var(--ttmute)}'
    + '.ttshp select{flex:none;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:8px;padding:7px 8px;font-size:13px}'
    + '.ttshp button.c7tog{margin:0;padding:4px 0;border:0;border-top:1px solid var(--ttline);border-radius:0;background:transparent;font-weight:400;font-size:13px;line-height:1.45}'
    + '.ttshadd{padding:12px;border:1px solid var(--ttline2);border-radius:10px;margin:0 0 14px;font-size:13px;line-height:1.45}'
    + '.ttshadd label.ttshlab,.ttshadd legend{display:block;padding:0;font-weight:600;font-size:13px;color:var(--tttext)}'
    + '.ttshadd input[type=text]{width:100%;box-sizing:border-box;background:var(--ttinput);color:var(--tttext);border:1px solid var(--ttline2);border-radius:8px;padding:10px;margin:6px 0 4px;font-size:16px}'
    + '.ttshadd fieldset{border:0;margin:12px 0 0;padding:0;min-width:0}.ttshopt{display:flex;gap:10px;align-items:flex-start;padding:8px 0 0;cursor:pointer}.ttshopt input{margin:3px 0 0}'
    + '.ttshwarn{margin:8px 0;padding:8px 10px;border-left:3px solid var(--ttwarn);color:var(--tttext);background:var(--ttinput);border-radius:4px;font-size:12.5px;line-height:1.5}'
    + '.ttshact{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}'
    + 'button.ttshb{flex:none;min-height:40px;padding:8px 14px;border:1px solid var(--ttline2);border-radius:8px;background:transparent;color:var(--tttext);font-size:13px;font-weight:500;cursor:pointer}'
    + 'button.ttshb.ttshgo{color:var(--ttok);font-weight:600}button.ttshb.ttshbad{color:var(--ttred);font-weight:600}button.ttshb:disabled{opacity:.5;cursor:default}'
    + 'button.ttshb.ttshquiet{min-height:36px;padding:6px 0;border:0;color:var(--ttsoft);text-decoration:underline;text-underline-offset:3px}button.ttshb.ttshquiet:hover{color:var(--tttext)}'
    + 'button.ttshb:focus-visible,.ttshp select:focus-visible,.ttshadd input:focus-visible{outline:2px solid var(--ttaccent);outline-offset:2px}'
    + '@media (pointer:coarse){button.ttshb,button.ttshb.ttshquiet,.ttshp select{min-height:44px}}';
  function showShare() {
    if (!ownerUiShows('share', isOwnerUi())) return ownerOnlyToast();
    const box = settingsBox({ title: 'People with access', category: 'Collaboration' });
    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    const put = (p, ...kids) => { kids.forEach((k) => { if (k) p.appendChild(k); }); return p; };
    const btn = (text, cls, fn) => { const b = el('button', 'ttshb' + (cls ? ' ' + cls : ''), text); b.type = 'button'; if (fn) onTap(b, fn); return b; };
    const show = (n, on) => { n.style.display = on ? '' : 'none'; };
    const txt = (t, css) => { const d = document.createElement('div'); d.style.cssText = css || 'color:var(--ttsoft);font-size:12.5px;line-height:1.5;padding:0 4px 8px'; d.textContent = t; return d; };
    const list = el('div'), addBox = el('div'), linkBox = el('div');
    put(box, el('style', '', SHARE_CSS), el('div', 'c7hd', 'People with access'), list, addBox, linkBox);
    let canEdit = false, rolesOn = false, rowsNow = [];
    const post = (body) => fetch('/__termtether/share', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => r.json().catch(() => ({})).then((d) => Object.assign({ status: r.status }, d)));
    const refocus = (key) => { const n = [].find.call(list.querySelectorAll('button,select'), (x) => x.dataset.ttfk === key) || (form.style.display === 'none' ? openAdd : inp); if (n) n.focus(); };
    const keepFocus = (key) => { const a = document.activeElement; if (!a || a === document.body || a.isConnected === false) refocus(key); };
    let painted = 0, again = null;
    function paint(d) {
      painted++; if (again) { again.stop(); again = null; }
      const a = document.activeElement, had = a && a !== list && list.contains(a) ? a.dataset.ttfk : '';
      list.textContent = '';
      if (d && d.code === 'owner-only') {
        list.appendChild(txt('Only the owner can manage sharing.', 'color:var(--ttwarn);font-size:13px;padding:8px 4px'));
        canEdit = false; show(addBox, false); return;
      }
      canEdit = true; show(addBox, true);
      rolesOn = shareRolesKnown(d); paintForm();
      if (d && d.refused) list.appendChild(txt('The share list on this TermTether ' + d.refused.replace(/^shares\.json /, '') + ' — no guests are allowed until it is fixed on this TermTether.', 'color:var(--ttred);font-size:13px;padding:4px'));
      const rows = (d && d.shares) || []; rowsNow = rows;
      if (!rows.length) list.appendChild(txt('Not shared with anyone.', 'color:var(--ttsoft);font-size:13px;padding:8px 4px 14px'));
      else if (!rolesOn) list.appendChild(txt('Everyone here has full access, including a shell.'));
      rows.forEach((e) => list.appendChild(personCard(e)));
      if (d && d.linksUnknown) list.appendChild(txt('Shared links that do not say who made them: ' + d.linksUnknown + '. Check them under HTTP forwarding.'));
      if (had) refocus(had);
    }
    function personCard(e) {
      const name = shareName(e.sub), mail = e.kind === 'email', card = el('div', 'ttshp');
      card.setAttribute('role', 'group'); card.setAttribute('aria-label', name + ', ' + (mail ? 'Email' : 'GitHub'));
      const ic = put(el('span', 'ttshico'), shareIcon(mail ? 'email' : 'github'));
      put(card, put(el('div', 'ttshtop'), ic, el('span', 'ttshname', name), el('span', 'ttshbadge', mail ? 'Email' : 'GitHub')));
      if (rolesOn) card.appendChild(roleRow(e));
      card.appendChild(noteRow(e, name));
      if (shareLinksText(e)) card.appendChild(linksRow(e));
      card.appendChild(removeRow(e, name));
      return card;
    }
    function noteRow(e, name) {
      const on = !!(e.caps && e.caps.notifications), key = 'sharenote:' + e.sub, label = 'Notifications', says = name + ' gets this TermTether’s notifications';
      const Tog = window.__ttToggle, sw = !!(Tog && typeof Tog.create === 'function');
      const flip = (next, undo) => {
        const focused = document.activeElement === nb;
        post({ op: 'cap', target: e.sub, cap: 'notifications', on: !!next }).then((r) => {
          if (r && r.ok) { paint(r); if (focused) keepFocus(key); } else { toast((r && r.error) || 'Could not update'); undo(); }
        }).catch(() => { toast('Could not reach this TermTether'); undo(); });
      };
      const nb = sw ? Tog.create({
        label: label, ariaLabel: says, checked: on, secure: 'off',
        onToggle(next) { flip(next, () => nb.set({ pending: false, checked: !next })); nb.set({ pending: true }); },
      }) : btn(label + (on ? ': on' : ': off'), '', () => flip(!on, () => {}));
      const hint = el('span', 'ttshhint', on ? 'They get this TermTether’s alerts, which name your windows and what your agents are doing' : 'They don’t get alerts about your windows and agents');
      put((sw && nb.querySelector && nb.querySelector('.c7togl')) || nb, hint);
      nb.dataset.ttfk = key;
      return nb;
    }
    function removeRow(e, name) {
      const row = el('div'), key = 'share:' + e.sub;
      const ask = btn('Remove', 'ttshquiet', () => { show(ask, false); row.appendChild(sure); cancel.focus(); });
      ask.dataset.ttfk = key; ask.setAttribute('aria-label', 'Remove ' + name);
      const sure = el('div', 'ttshrow'); sure.style.display = 'block'; sure.setAttribute('role', 'group'); sure.setAttribute('aria-label', 'Remove ' + name + '?');
      const cancel = btn('Cancel', '', () => { sure.remove(); show(ask, true); ask.focus(); });
      const go = btn('Remove & disconnect', 'ttshbad', () => {
        if (go.disabled) return;
        go.disabled = cancel.disabled = true;
        const undo = (msg) => {
          go.disabled = cancel.disabled = false;
          if (document.activeElement === document.body) go.focus();
          toast(msg);
        };
        post({ op: 'rm', target: e.sub }).then((r) => {
          if (r && r.ok && r.stillAllowed) { paint(r); keepFocus(key); toast(r.warn, 8000); }
          else if (r && r.ok) { paint(r); keepFocus(key); toast('Removed ' + name + ' — sessions disconnected. This cannot undo what they did while connected.', 6000); }
          else undo((r && r.error) || 'Could not remove');
        }).catch(() => undo('Could not reach this TermTether'));
      });
      cancel.dataset.ttfk = go.dataset.ttfk = key;
      const why = el('div', 'ttshwarn', SHARE_SAYS.kick);
      why.setAttribute('role', 'alert');
      put(sure, el('b', '', 'Remove ' + name + ' and disconnect them now?'), why, put(el('div', 'ttshact'), cancel, go));
      return put(row, ask);
    }
    function linksRow(e) {
      const row = el('div', 'ttshrow'), b = el('button', 'ttshb', 'Stop'); b.type = 'button'; b.dataset.ttfk = 'sharelinks:' + e.sub;
      const stop = (l) => fetch('/__termtether/forwards', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'unshare', port: l.port, id: l.id }) })
        .then((r) => r.json().catch(() => null).then((d) => shareStopError(r.ok && !!d && d.ok === true, d)), () => 'Could not reach this TermTether — some links may still work');
      twoTap(b, 'Stop their links — Confirm? Yes', 'Whoever opened them loses access at once', () => {
        e.links.reduce((p, l) => p.then((bad) => stop(l).then((k) => bad || k)), Promise.resolve(''))
          .then((bad) => { toast(bad || 'Stopped the links ' + shareName(e.sub) + ' made', 6000); reread(); });
      });
      row.style.flexWrap = 'wrap';
      return put(row, el('span', '', shareLinksText(e)), b);
    }
    function reread() {
      if (again) again.stop();
      const R = window.__ttShellRetry;
      let me = null;
      const done = () => { if (me) me.stop(); if (again === me) again = null; };
      const go = () => {
        if (again !== me) return;
        if (box.isConnected === false) return done();
        const at = painted;
        fetch('/__termtether/share', { cache: 'no-store' }).then(linkJson).then((d) => {
          if (again !== me || at !== painted) return done();
          done(); paint(d);
        }, (err) => {
          if (again !== me || at !== painted) return done();
          list.textContent = '';
          list.appendChild(txt('Could not read the share list from this TermTether. Reading it again…', 'color:var(--ttwarn);font-size:13px;padding:8px 4px'));
          if (me) me.failed(err);
        });
      };
      me = R && typeof R.make === 'function' ? R.make({ attempt: go, onConn: (fn) => { const c = window.__termtetherConn; return c && c.subscribe ? c.subscribe(fn) : null; } }) : { stop() {}, failed() { setTimeout(go, 5000); } };
      again = me;
      go();
    }
    function roleRow(e) {
      const name = shareName(e.sub), key = 'sharerole:' + e.sub, wrap = el('div'), row = el('div', 'ttshrow');
      const cap = put(el('span', '', 'Access'), el('span', 'ttshhint', 'Changing it reconnects them'));
      const sel = document.createElement('select'); sel.setAttribute('aria-label', 'Access for ' + name); sel.dataset.ttfk = key;
      const opts = (e.role === 'co-owner' ? [['co-owner', 'Co-owner']] : []).concat(SHARE_ROLE_PICK);
      opts.forEach((o) => { const op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; sel.appendChild(op); });
      const cur = opts.some((o) => o[0] === e.role) ? e.role : 'read-only';
      sel.value = cur;
      let settle = 0, busy = false, asking = null;
      const unask = () => { if (asking) { asking.remove(); asking = null; } };
      const undo = (msg, focused) => { busy = false; unask(); sel.value = cur; sel.disabled = false; if (focused) sel.focus(); toast(msg, 6000); };
      const apply = (want, focused) => {
        busy = true; sel.disabled = true;
        post({ op: 'role', target: e.sub, role: want }).then((r) => {
          if (r && r.ok) { paint(r); if (focused) keepFocus(key); toast(r.changed ? name + ' is now ' + shareRoleLabel(r.role) + ' — their open sessions reconnect' : name + ' is already ' + shareRoleLabel(r.role)); }
          else undo((r && r.error) || 'Could not change the role', focused);
        }).catch(() => undo('Could not reach this TermTether', focused));
      };
      const send = () => {
        const want = sel.value;
        if (!canEdit || busy || want === cur) return;
        if (want === 'standard' && cur === 'read-only') { askFull(); return; }
        apply(want, document.activeElement === sel);
      };
      function askFull() {
        if (asking) return;
        sel.value = cur;
        const me = asking = el('div'); me.setAttribute('role', 'group'); me.setAttribute('aria-label', 'Give ' + name + ' full access?');
        const w = el('div', 'ttshwarn', SHARE_SAYS.full); w.setAttribute('role', 'alert');
        const no = btn('Keep read-only', '', () => { unask(); sel.focus(); });
        const yes = btn('Give full access', 'ttshbad', () => { if (busy || asking !== me) return; yes.disabled = no.disabled = true; apply('standard', true); });
        no.dataset.ttfk = yes.dataset.ttfk = key;
        const acts = put(el('div', 'ttshact'), no, yes); acts.style.margin = '0 0 10px';
        wrap.appendChild(put(me, el('b', '', 'Give ' + name + ' full access?'), w, acts));
      }
      sel.addEventListener('change', () => { unask(); clearTimeout(settle); settle = setTimeout(() => { settle = 0; send(); }, 700); });
      sel.addEventListener('blur', () => { if (settle) { clearTimeout(settle); settle = 0; send(); } });
      return put(wrap, put(row, cap, sel));
    }
    const intoView = () => { if (form.scrollIntoView) form.scrollIntoView({ block: form.offsetHeight > box.clientHeight ? 'start' : 'nearest' }); };
    const openAdd = btn('+ Add someone', 'ttshgo', () => { show(openAdd, false); show(form, true); show(linkBox, false); added(''); inp.focus(); intoView(); });
    openAdd.style.margin = '0 0 14px';
    const form = el('div', 'ttshadd'); form.setAttribute('role', 'group'); form.setAttribute('aria-label', 'Add someone'); show(form, false);
    const lab = el('label', 'ttshlab', 'Email or GitHub username'); lab.htmlFor = 'ttshwho';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.id = 'ttshwho'; inp.autocapitalize = 'off'; inp.autocomplete = 'off'; inp.spellcheck = false;
    inp.setAttribute('aria-describedby', 'ttshreads ttshkind');
    const reads = el('div', 'ttshhint'); reads.id = 'ttshreads'; reads.setAttribute('role', 'status'); reads.style.minHeight = '1.4em';
    const kindNote = el('div', 'ttshhint'); kindNote.id = 'ttshkind'; kindNote.style.cssText = 'margin-top:4px;white-space:pre-line';
    const rolePick = put(el('fieldset'), el('legend', '', 'Access'));
    SHARE_ROLE_PICK.forEach((o, i) => {
      const rb = document.createElement('input'); rb.type = 'radio'; rb.name = 'ttsharerole'; rb.value = o[0]; rb.checked = i === 0;
      rb.addEventListener('change', () => paintForm());
      rolePick.appendChild(put(el('label', 'ttshopt'), rb, put(el('span', '', o[1]), el('span', 'ttshhint', o[2]))));
    });
    const pickedRole = () => { const c = rolePick.querySelector('input[name="ttsharerole"]:checked'); return c ? c.value : 'standard'; };
    const warn = el('div', 'ttshwarn', SHARE_SAYS.full); warn.id = 'ttshfull';
    function paintForm() {
      const t = shareIdentify(inp.value), have = t.ok && shareRowFor(rowsNow, inp.value);
      const say = have ? shareName(have.sub) + ' already has access. Change it on their card.' : shareReads(t);
      if (reads.textContent !== say) reads.textContent = say;
      reads.style.color = t.ok ? 'var(--ttok)' : '';
      kindNote.textContent = t.ok && !have ? (t.bare ? 'For an email, type the whole address.\n' : '') + SHARE_SAYS[t.kind] : '';
      show(rolePick, rolesOn);
      const full = !rolesOn || pickedRole() === 'standard';
      show(warn, full);
      if (full) add.setAttribute('aria-describedby', 'ttshfull'); else add.removeAttribute('aria-describedby');
    }
    const closeForm = () => { inp.value = ''; const first = rolePick.querySelector('input'); if (first) first.checked = true; inp.removeAttribute('aria-invalid'); paintForm(); show(form, false); show(openAdd, true); show(linkBox, true); };
    const cancelAdd = btn('Cancel', '', () => { closeForm(); openAdd.focus(); });
    const add = btn('Share', 'ttshgo', () => {
      const target = (inp.value || '').trim(), t = shareIdentify(target);
      if (!canEdit || add.disabled) return;
      if (!t.ok) { inp.setAttribute('aria-invalid', 'true'); reads.textContent = t.why || 'Type an email or a GitHub username'; reads.style.color = 'var(--ttwarn)'; inp.focus(); return; }
      const busy = (on) => { add.disabled = cancelAdd.disabled = inp.disabled = on; add.textContent = on ? 'Sharing…' : 'Share'; };
      busy(true);
      const have = shareRowFor(rowsNow, target);
      const picked = rolesOn ? pickedRole() : '', role = have ? '' : picked;
      const done = (r, msg, ms) => { paint(r); closeForm(); toast(msg, ms); if (r.added) added(shareName(r.sub)); (r.added && copy ? copy : openAdd).focus(); };
      post(role ? { op: 'add', target: target, role: role } : { op: 'add', target: target }).then((r) => {
        busy(false);
        if (r && !r.ok && r.code === 'role-via-add') toast(r.error || 'Already shared — change their access on their card', 8000);
        else if (r && r.ok && !r.added && rolesOn) done(r, 'Already shared with ' + shareName(r.sub) + ' as ' + shareRoleLabel(r.role) + ' — change it on their card', 6000);
        else if (r && r.ok && picked && r.role !== picked) done(r, shareName(r.sub) + ' has ' + shareRoleLabel(r.role) + ' access, not ' + shareRoleLabel(picked) + ' — check the list', 8000);
        else if (r && r.ok) done(r, (r.added ? 'Shared with ' : 'Already shared with ') + shareName(r.sub) + (role ? ' as ' + shareRoleLabel(r.role) : ''));
        else toast((r && r.error) || 'Could not share', 6000);
      }).catch(() => { busy(false); toast('Could not reach this TermTether'); });
    });
    inp.addEventListener('input', () => { inp.removeAttribute('aria-invalid'); paintForm(); });
    put(form, lab, inp, reads, kindNote, rolePick, warn, put(el('div', 'ttshact'), add, cancelAdd));
    put(addBox, openAdd, form); show(addBox, false);
    keepAboveKeyboard();
    function keepAboveKeyboard() {
      const ov = box.closest && box.closest('.ttsetdlg'), card = ov && ov.querySelector('.ttsetbox'), vv = window.visualViewport;
      if (!card) return;
      let was = 0;
      const place = () => {
        if (!box.isConnected) { window.removeEventListener('tt-kb', place); if (vv) { vv.removeEventListener('resize', place); vv.removeEventListener('scroll', place); } ov.style.bottom = card.style.maxHeight = ''; return; }
        const kb = Math.round(kbInset());
        if (kb === was) return;
        was = kb; ov.style.bottom = kb ? kb + 'px' : ''; card.style.maxHeight = kb ? '100%' : '';
        if (kb && document.activeElement === inp) intoView();
      };
      window.addEventListener('tt-kb', place); if (vv) { vv.addEventListener('resize', place); vv.addEventListener('scroll', place); }
      place();
    }
    const link = shareLink(location.origin, location.pathname, ttHandle() || '', window.__TT_OWNER || '');
    const sendTo = el('div', 'ttshhint'); sendTo.style.marginBottom = '8px';
    let copy = null;
    function added(name) { sendTo.textContent = name ? 'Nobody is notified. Send ' + name + ' the link yourself:' : ''; if (copy) copy.className = 'ttshb ' + (name ? 'ttshgo' : 'ttshquiet'); }
    if (link) {
      copy = btn('Copy link', 'ttshquiet', () => { writeClip(link); toast('Link copied — send it to them yourself'); });
      put(linkBox, sendTo, copy);
      if (link.indexOf('#tto=') < 0) linkBox.appendChild(txt('This browser has not confirmed the owner on GitHub, so the link cannot vouch for this TermTether: your guest will be asked to trust its key.', 'color:var(--ttmute);font-size:12.5px;line-height:1.5;padding:8px 0'));
    }
    const loading = txt('Reading the share list…', 'color:var(--ttmute);font-size:13px;padding:8px 4px'); list.appendChild(loading);
    firstRead(box, () => fetch('/__termtether/share', { cache: 'no-store' }).then(linkJson), paint,
      (wait) => { loading.textContent = wait || 'Could not read the share list from this TermTether.'; });
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
  }
})();
