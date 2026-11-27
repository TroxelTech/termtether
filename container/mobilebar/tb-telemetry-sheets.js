(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.telemetrySheets) return;
  let boxMcpView, cidP, closeSheet, getJson, hookSheetKeyboard, isOwnerUi, onTap, ownerOnlyToast, ownerUiShows,
    postBody, quiet, refocus, telemetrySet, toast, twoTap, withInfo, writeClip, wsHint;
  P.telemetrySheets = (_tb) => {
    ({
      boxMcpView, cidP, closeSheet, getJson, hookSheetKeyboard, isOwnerUi, onTap, ownerOnlyToast, ownerUiShows,
      postBody, quiet, refocus, telemetrySet, toast, twoTap, withInfo, writeClip, wsHint,
    } = _tb);
    return { showAgents, showBoxMcp, showChannels, showCollab, showPeople, showTelemetry, setupWindow };
  };

  function sharePreview(d) {
    if (!d || !d.payload || typeof d.payload !== 'object') return null;
    const every = Number(d.everyMin) > 0 ? 'Every ' + Number(d.everyMin) + ' minutes' : 'On each report';
    const dest = typeof d.url === 'string' && d.url ? d.url : '';
    return [(dest ? every + ', this TermTether sends this JSON to ' + dest + '.' : 'This TermTether has no report address set, so nothing is sent. If it had one, it would send this JSON.')
      + ' Its device credential goes in the x-tt-cred header and is not shown here. Spacing added for reading; nothing removed.',
    { pre: JSON.stringify(d.payload, null, 2) }];
  }
  function payloadRows(payload) {
    const rows = [];
    let more = 0;
    const put = (k, v) => { if (rows.length < 80) rows.push([k, v]); else more++; };
    const walk = (v, k) => {
      if (Array.isArray(v)) {
        if (v.every((x) => x === null || typeof x !== 'object')) {
          const j = v.map(String).join(', ');
          put(k, j.length > 60 ? j.slice(0, 59) + '…' : j);
        } else put(k, '[' + v.length + ' items]');
      } else if (v && typeof v === 'object') {
        const ks = Object.keys(v);
        if (!ks.length) put(k, '{}');
        for (const c of ks) walk(v[c], k ? k + '.' + c : c);
      } else put(k, v);
    };
    if (payload && typeof payload === 'object') walk(payload, '');
    if (more) rows.push(['+' + more + ' more', '']);
    return rows;
  }
  function pauseLine(p) {
    if (!p || typeof p.at !== 'number' || typeof p.until !== 'number') return '';
    const hm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const u = new Date(p.until);
    return 'Paused on this device after slow responses at ' + hm(new Date(p.at)) + '. Resumes '
      + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][u.getDay()] + ' ' + hm(u) + '.';
  }
  function shareButton(parent, title, url) {
    const b = document.createElement('button'); b.className = 'c7it'; b.style.display = 'none';
    b.textContent = '🔍 See exactly what\'s shared'; b.setAttribute('aria-haspopup', 'dialog'); parent.appendChild(b);
    onTap(b, () => getJson(url).then((d) => {
      const t = sharePreview(d);
      if (!t) { toast('Nothing is being sent'); return; }
      if (window.__ttInfoTip) window.__ttInfoTip.open(title, t, b);
    }).catch(() => toast('Could not read it from this TermTether')));
    return (d) => { b.style.display = sharePreview(d) && d.off !== true && d.on !== false ? '' : 'none'; };
  }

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
  function frameBackToList() {
    const F = settingsFrame();
    if (F && F.backToList) F.backToList();
  }
  function showTelemetry() {
    const box = settingsBox({ title: 'Telemetry', category: 'Privacy & feedback' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Telemetry'; box.appendChild(hd);
    const Tog = window.__ttToggle;
    function paintSw(node, n) { if (node && typeof node.set === 'function') node.set(n); }
    const toggle = (Tog && typeof Tog.create === 'function') ? Tog.create({
      label: 'Telemetry', checked: false, secure: 'off', pending: true,
      onToggle(next) {
        toggle.set({ pending: true });
        postBody('/__termtether/telemetry', { off: !next })
          .then((r) => {
            const off = r && typeof r.off === 'boolean' ? r.off : !next;
            telemetrySet(off, true);
            toast(off ? 'Telemetry off' : 'Telemetry on');
            refresh();
          }).catch(() => { toggle.set({ checked: !next, pending: false }); toast('Failed'); });
      },
    }) : Object.assign(document.createElement('button'), { className: 'c7it c7win', textContent: 'Telemetry', set() {} });
    box.appendChild(toggle);
    withInfo(toggle, 'Telemetry', ['An anonymous connection-quality tally — ', { b: 'no terminal content, no keystrokes, no IP addresses' },
      '. It tells us how often the direct path is failing to help us project relay requirements.']);
    const info = document.createElement('div'); info.style.cssText = 'color:var(--ttmute);font-size:12.5px;line-height:1.5;padding:8px 4px'; box.appendChild(info);
    const rows = document.createElement('div'); rows.style.cssText = 'font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;padding:0 4px;max-height:40vh;overflow:auto'; rows.style.display = 'none'; box.appendChild(rows);
    const upd = document.createElement('div'); upd.style.cssText = 'color:var(--ttdim);font-size:11.5px;padding:2px 4px 8px'; upd.style.display = 'none'; box.appendChild(upd);
    let liveT = null, liveBusy = false;
    const liveOk = () => box.isConnected && !document.hidden;
    const liveStop = () => { if (liveT != null) { clearTimeout(liveT); liveT = null; } };
    const liveArm = () => { liveStop(); if (liveOk()) liveT = setTimeout(() => { liveT = null; if (liveOk() && !liveBusy) refresh(); }, 5000); };
    function paintRows(d) {
      const list = d && d.off !== true && d.payload && typeof d.payload === 'object' ? payloadRows(d.payload) : null;
      rows.textContent = '';
      rows.style.display = list ? '' : 'none';
      upd.style.display = list ? '' : 'none';
      if (!list) return false;
      for (const [k, v] of list) {
        const r = document.createElement('div');
        const a = document.createElement('span'); a.style.color = 'var(--ttmute)'; a.textContent = k + (v === '' ? '' : ' ');
        const b = document.createElement('span'); b.textContent = String(v);
        r.appendChild(a); r.appendChild(b); rows.appendChild(r);
      }
      upd.textContent = 'Updated ' + new Date().toTimeString().slice(0, 8);
      return true;
    }
    const onVis = () => {
      if (!box.isConnected) { document.removeEventListener('visibilitychange', onVis); liveStop(); return; }
      if (document.hidden) liveStop();
      else if (rows.style.display !== 'none' && liveT == null && !liveBusy) refresh();
    };
    document.addEventListener('visibilitychange', onVis);
    const showShare = shareButton(box, 'What this TermTether sends', '/__termtether/telemetry');
    function paintPause() {
      const Q = window.__ttLinkQ;
      const t = pauseLine(Q && Q.brk && typeof Q.brk.paused === 'function' ? Q.brk.paused() : null);
      if (!t) return;
      const el = document.createElement('div'); el.textContent = t; info.appendChild(el);
    }
    function refresh() {
      liveBusy = true;
      getJson('/__termtether/telemetry').then((d) => {
        liveBusy = false;
        if (d && typeof d.off === 'boolean') telemetrySet(d.off, true);
        paintSw(toggle, {
          label: 'Telemetry' + (d.envForced ? ' (operator-set)' : ''),
          checked: !d.off, secure: 'off', disabled: !!d.envForced, pending: false,
        });
        const s = d.shares || {};
        const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
        const direct = num(s.direct), turn = num(s.turn), ws = num(s.ws);
        info.textContent = '';
        const bit = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; info.appendChild(n); return n; };
        bit('span', 'Shared from this TermTether:');
        bit('br');
        bit('span', 'build ');
        bit('b', s.ver || '—');
        bit('span', ' · connects: direct ' + direct + ' · proxy ' + turn + ' · fallback ' + ws + ' (n=' + (direct + turn + ws) + ')');
        if (d.off) { bit('br'); bit('br'); bit('i', 'Off — nothing is being sent.'); }
        paintPause();
        showShare(d);
        if (paintRows(d)) liveArm(); else liveStop();
      }).catch((e) => {
        liveBusy = false;
        if (rows.style.display !== 'none' && !(e && e.status === 403)) { liveArm(); return; }
        liveStop(); paintRows(null);
        paintSw(toggle, { label: 'Telemetry', pending: false }); info.textContent = 'Telemetry status unavailable.'; showShare(null);
        paintPause();
      });
    }
    refresh();
    const du = document.createElement('div'); du.style.display = 'none'; box.appendChild(du);
    const duHd = document.createElement('div'); duHd.className = 'c7hd'; duHd.textContent = 'Help test dev builds'; du.appendChild(duHd);
    const duToggle = (Tog && typeof Tog.create === 'function') ? Tog.create({
      label: 'Help test dev builds', checked: false, secure: 'off', pending: true,
      onToggle(next) {
        duToggle.set({ pending: true });
        postBody('/__termtether/dev-usage', { on: !!next })
          .then((d) => {
            toast(next ? 'Dev-build testing on' : 'Dev-build testing off — shared data is being deleted');
            paintDevUsage(d); refreshDevUsage();
          }).catch(() => { duToggle.set({ checked: !next, pending: false }); toast('Failed'); });
      },
    }) : Object.assign(document.createElement('button'), { className: 'c7it c7win', textContent: 'Help test dev builds', set() {} });
    du.appendChild(duToggle);
    const duInfo = document.createElement('div'); duInfo.style.cssText = 'color:var(--ttmute);font-size:12.5px;line-height:1.5;padding:8px 4px'; du.appendChild(duInfo);
    withInfo(duToggle, 'Help test dev builds', 'Opt-in, dev builds only. Counts how many hours a terminal on this TermTether is in active use (you typed in the last 10 minutes), per termtether version, so we can see how long a dev build has really been used before it ships. Never terminal content, keystrokes, commands or window names. Turning it off deletes what was sent.');
    const duShares = document.createElement('div'); duInfo.appendChild(duShares);
    const showDuShare = shareButton(du, 'What this TermTether sends for dev-build testing', '/__termtether/dev-usage');
    function paintDevUsage(d) {
      showDuShare(d);
      if (!d || !d.available) { du.style.display = 'none'; return; }
      du.style.display = '';
      paintSw(duToggle, {
        label: 'Help test dev builds' + (d.envForced ? ' (operator-set)' : ''),
        checked: !!d.on, secure: 'off', disabled: !!d.envForced, pending: false,
      });
      duShares.textContent = '';
      const vs = (d.shares && d.shares.versions) || [];
      const head = document.createElement('div'); head.textContent = 'Shared from this TermTether:'; duShares.appendChild(head);
      if (!d.on || !vs.length) {
        const none = document.createElement('div'); none.textContent = d.on ? 'Nothing yet.' : (d.forgetPending ? 'Deleting shared data…' : 'Off — nothing is being counted or sent.'); duShares.appendChild(none);
      }
      for (const v of vs) {
        const row = document.createElement('div');
        row.textContent = String(v.ver) + ' — ' + Number(v.hours || 0).toFixed(2) + ' h since ' + String(v.since || '').slice(0, 10);
        duShares.appendChild(row);
      }
    }
    function refreshDevUsage() { getJson('/__termtether/dev-usage').then(paintDevUsage).catch(() => { du.style.display = 'none'; }); }
    refreshDevUsage();
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
  }

  function showPeople() {
    if (!ownerUiShows('collab', isOwnerUi())) return ownerOnlyToast();
    closeSheet();
    const ov = document.createElement('div'); ov.id = 'termtethersheet'; hookSheetKeyboard(ov); ov.className = 'c7center';
    const box = document.createElement('div'); box.className = 'c7box';
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'People — loading…'; box.appendChild(hd);
    const body = document.createElement('div'); body.style.cssText = 'padding:4px 2px'; box.appendChild(body);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back';
    onTap(cl, () => showCollab());
    box.appendChild(cl); ov.appendChild(box);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
    document.body.appendChild(ov);
    const line = (t, css) => {
      const d = document.createElement('div');
      d.style.cssText = css || 'font-size:13px;margin:4px 0;line-height:1.35;word-break:break-word';
      d.textContent = t; body.appendChild(d); return d;
    };
    const url = '/__termtether/collab/roster?' + (wsHint('s') + cidP()).replace(/^&/, '');
    let sending = false;
    function fail(d) {
      const code = d && d.error;
      const msg = code === 'not-trusted' ? 'No trusted person with that id'
        : code === 'no-request' ? 'No request is waiting from that TermTether'
          : code === 'not-known' ? 'This TermTether has no record of that account'
            : code === 'cli-missing' ? 'The termtether command is not on this TermTether'
              : code === 'opening' ? 'Already opening a window'
                : code === 'tmux' ? 'Could not open the terminal window'
                  : 'Could not update people';
      toast(msg);
    }
    function send(payload) {
      if (sending) return;
      sending = true;
      postBody(url, payload).then((d) => {
        sending = false;
        if (!d || d.ok !== true) return fail(d);
        if (d.window) {
          closeSheet(); refocus();
          toast('Follow along in the new window. Type the login there to trust them; press Enter when it is done', 5000);
          return;
        }
        if (payload.op === 'untrust') toast('Removed. Live channels end within a few seconds.');
        else if (payload.op === 'refuse') toast('Refused. That GitHub account is blocked.');
        else toast('Could not update people');
        load();
      }).catch(() => { sending = false; toast('Could not update people'); });
    }
    function personLine(p) {
      const handles = Array.isArray(p.handles) && p.handles.length ? '  ·  TermTethers ' + p.handles.join(', ') : '';
      return '@' + (p.login || '') + '  ·  id ' + (p.github_id == null ? '' : p.github_id) + handles;
    }
    function paint(d) {
      body.textContent = '';
      hd.textContent = 'People';
      if (!d || d.ok !== true) { line('People unavailable.'); return; }
      const people = Array.isArray(d.people) ? d.people : [];
      const blocked = Array.isArray(d.blocked) ? d.blocked : [];
      const requests = Array.isArray(d.requests) ? d.requests : [];
      hd.textContent = 'People (' + people.length + ' trusted)';
      line('Trust is per GitHub account, on this TermTether. Remove and Refuse only take trust away. Trust, and re-trust, open a terminal window that asks you to type the login. Nothing is trusted until you do.');
      line('Trusted', 'font-size:12px;opacity:.8;margin:10px 0 4px');
      if (!people.length) line('No trusted people.');
      people.forEach((p) => {
        line(personLine(p) + (p.profile ? '  ·  ' + p.profile : ''));
        const b = document.createElement('button'); b.className = 'c7it'; b.textContent = 'Remove @' + (p.login || '');
        twoTap(b, 'Remove, confirm?', 'Live channels with their TermTethers end within a few seconds.', () => send({ op: 'untrust', id: String(p.github_id) }));
        body.appendChild(b);
      });
      line('Blocked', 'font-size:12px;opacity:.8;margin:10px 0 4px');
      if (!blocked.length) line('No blocked accounts.');
      blocked.forEach((p) => {
        line(personLine(p) + (p.profile ? '  ·  ' + p.profile : ''));
        const b = document.createElement('button'); b.className = 'c7it c7win'; b.textContent = 'Re-trust @' + (p.login || '');
        onTap(b, () => send({ op: 'trust', id: String(p.github_id) }));
        body.appendChild(b);
      });
      line('Waiting requests', 'font-size:12px;opacity:.8;margin:10px 0 4px');
      if (!requests.length) line('No requests waiting.');
      requests.forEach((r) => {
        line((r.handle || '') + '  ·  ' + personLine(r) + (r.expires_at ? '  ·  until ' + r.expires_at : ''));
        const trust = document.createElement('button'); trust.className = 'c7it c7win'; trust.textContent = 'Trust @' + (r.login || '');
        onTap(trust, () => send({ op: 'trust', id: String(r.github_id) }));
        body.appendChild(trust);
        const no = document.createElement('button'); no.className = 'c7it'; no.textContent = 'Refuse ' + (r.handle || '');
        twoTap(no, 'Refuse, confirm?', 'Blocks that GitHub account.', () => send({ op: 'refuse', handle: String(r.handle || '') }));
        body.appendChild(no);
      });
      line('Trust someone new', 'font-size:12px;opacity:.8;margin:10px 0 4px');
      const inp = document.createElement('input');
      inp.setAttribute('autocomplete', 'off');
      inp.setAttribute('spellcheck', 'false');
      inp.setAttribute('autocapitalize', 'off');
      body.appendChild(inp);
      const go = document.createElement('button'); go.className = 'c7it c7win'; go.textContent = 'Trust in a terminal';
      onTap(go, () => send({ op: 'trust', login: String(inp.value || '').trim() }));
      body.appendChild(go);
    }
    function load() {
      hd.textContent = 'People — loading…';
      getJson('/__termtether/collab/roster').then(paint).catch(() => { hd.textContent = 'People'; body.textContent = 'People unavailable.'; });
    }
    load();
  }

  function showCollab() {
    if (!ownerUiShows('collab', isOwnerUi())) return ownerOnlyToast();
    const box = settingsBox({ title: 'GitHub owner verification', category: 'Security & sharing' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'GitHub owner verification'; box.appendChild(hd);
    const body = document.createElement('div'); body.style.cssText = 'font-size:13px;line-height:1.5;padding:0 4px 8px'; box.appendChild(body);
    const add = (t) => { const d = document.createElement('div'); d.textContent = t; body.appendChild(d); };
    function btn(label, flow) {
      const b = document.createElement('button'); b.className = 'c7it c7win'; b.textContent = label; b.style.display = 'none';
      onTap(b, () => setupWindow(flow, showCollab));
      box.appendChild(b);
      return b;
    }
    const verifyOn = btn('Turn on GitHub verification', 'verify');
    const verifyOff = btn('Turn off GitHub verification', 'verify-off');
    const collabOn = btn('Turn on collaboration', 'collab');
    const collabOff = btn('Turn off collaboration', 'collab-off');
    const del = btn('Also delete the gist on GitHub? (one approval)', 'gist-delete');
    const people = document.createElement('button'); people.className = 'c7it c7win'; people.textContent = 'People you trust';
    onTap(people, () => showPeople());
    box.appendChild(people);
    function paint(d) {
      body.textContent = '';
      const verify = !!(d && d.verify);
      const collab = !!(d && d.collab);
      verifyOn.style.display = d && !verify ? '' : 'none';
      verifyOff.style.display = d && verify ? '' : 'none';
      collabOn.style.display = d && !collab ? '' : 'none';
      collabOff.style.display = d && collab ? '' : 'none';
      del.style.display = d && d.canDelete ? '' : 'none';
      if (!d) { add('Could not reach this TermTether'); return; }
      add('Lets your browsers recognize this TermTether by a public GitHub gist, instead of asking you to trust its key. Also lets you revoke a stolen key.');
      add('The gist is public and links this TermTether\'s handle to the GitHub login.');
      add('With verification on, a GitHub account takeover can impersonate this TermTether to browsers that have not pinned it yet.');
      add(verify ? 'GitHub verification is on.' : 'GitHub verification is off.');
      add(collab ? 'Collaboration is on. Another TermTether can ask to open a channel here, and you accept it once.' : 'Collaboration is off.');
      add('GitHub login: ' + (d.login || '—'));
      add('numeric id: ' + (d.github_id == null ? '—' : d.github_id));
      add('key fingerprint: ' + (d.fp || '—'));
      if (d.gist) add('gist published: ' + d.gist);
      if (d.error === 'github-account-mismatch') add('github-account-mismatch — the token was dropped and no gist was written.');
      else if (d.error) add(String(d.error));
      if (d.grantNote) add(d.grantNote);
    }
    getJson('/__termtether/collab/setup').then(paint).catch(() => paint(null));
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back';
    onTap(cl, () => frameBack());
    box.appendChild(cl);
  }
  const _setupWait = {};
  function setupWindow(flow, reopen) {
    postBody('/__termtether/setup-window?' + (wsHint('s') + cidP()).replace(/^&/, ''), { flow }).then((d) => {
      closeSheet(); refocus();
      const F = settingsFrame();
      if (F && F.backToList) F.backToList();
      toast(d && d.focused ? 'Already open — switched to it' : 'Follow along in the new window; press Enter there when it is done', 5000);
      if (_setupWait[flow]) return;
      const t0 = Date.now();
      _setupWait[flow] = 1;
      (function wait() {
        setTimeout(() => getJson('/__termtether/setup-window/status').then((s) => {
          if (s && s.open && s.open[flow] && Date.now() - t0 < 36e5) return wait();
          _setupWait[flow] = 0;
          if (!document.getElementById('termtethersheet') && !(F && F.pageOpen && F.pageOpen())) reopen();
        }).catch(() => { _setupWait[flow] = 0; }), 2000);
      })();
    }).catch((e) => toast('Could not open the setup window' + (e && e.message ? ' (' + e.message + ')' : '')));
  }

  function showAgents() {
    if (!ownerUiShows('agents', isOwnerUi())) return ownerOnlyToast();
    const box = settingsBox({ title: 'Installed agents', category: 'TermTether' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Installed agents — loading…'; box.appendChild(hd);
    const body = document.createElement('div'); body.style.cssText = 'padding:4px 2px'; box.appendChild(body);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
    getJson('/__termtether/mcp/audit?limit=100').then((d) => {
      hd.textContent = 'Installed agents';
      body.textContent = '';
      const head = document.createElement('div');
      head.style.cssText = 'font-size:12px;opacity:.8;margin:0 0 8px;word-break:break-all';
      const h = d && d.head && d.head.hash ? d.head.hash : 'none';
      const n = d && d.head ? d.head.lines : 0;
      head.textContent = 'head ' + h + '  lines ' + n
        + (d && d.chain === 'broken' ? '  chain broken' : '')
        + (d && d.truncated ? '  truncated' : '')
        + (d && d.mirror === 'mismatch' ? '  journal mismatch' : '')
        + '. A process running as you can still rewrite this log.';
      body.appendChild(head);
      const rows = d && Array.isArray(d.entries) ? d.entries : [];
      if (!rows.length) {
        const empty = document.createElement('div'); empty.textContent = 'No audit lines.'; body.appendChild(empty); return;
      }
      rows.forEach((e) => {
        const row = document.createElement('div');
        row.style.cssText = 'font-size:13px;margin:4px 0;line-height:1.35';
        const who = e.caller && e.caller.agent ? e.caller.agent : '';
        const prefix = e.args && e.args.text && e.args.text.prefix ? e.args.text.prefix : '';
        const count = e.kind === 'read' && e.count != null ? (' ×' + e.count) : '';
        row.textContent = (e.ts || '') + '  ' + (e.kind || '') + '  ' + (e.tool || '') + count
          + '  ' + (e.outcome || '') + '  ' + who + (prefix ? ('  ' + prefix) : '');
        body.appendChild(row);
      });
    }).catch(() => { hd.textContent = 'Installed agents'; body.textContent = 'Audit log unavailable.'; });
  }

  function boxMcpOffer(d) {
    if (!d || d.ok !== true || d.state === 'off' || d.state === 'unavailable') return false;
    const reg = Array.isArray(d.registered) ? d.registered : [], inst = Array.isArray(d.installed) ? d.installed : [];
    return d.state !== 'running' || inst.some((c) => reg.indexOf(c) < 0);
  }
  function showBoxMcp() {
    if (!ownerUiShows('boxMcp', isOwnerUi())) return ownerOnlyToast();
    const box = settingsBox({ title: 'Agent access', category: 'TermTether' });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Agent access — loading…'; box.appendChild(hd);
    const body = document.createElement('div'); body.style.cssText = 'padding:4px 2px'; box.appendChild(body);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => frameBack());
    box.appendChild(cl);
    const line = (t, css) => { const n = document.createElement('div'); n.style.cssText = css || 'font-size:13px;margin:4px 0;line-height:1.35'; n.textContent = t; body.appendChild(n); return n; };
    getJson('/__termtether/box-mcp').then((d) => {
      const v = boxMcpView(d);
      hd.textContent = 'Agent access';
      body.textContent = '';
      line(v.status);
      if (!d || d.ok !== true) return;
      line(v.registered);
      line(v.installed, 'font-size:12px;opacity:.8;margin:4px 0;line-height:1.35');
      if (boxMcpOffer(d)) {
        const go = document.createElement('button'); go.className = 'c7it c7win'; go.textContent = 'Add agent access to my agents';
        onTap(go, () => setupWindow('box-mcp', showBoxMcp)); body.appendChild(go);
      }
      if (!v.command) return;
      line(v.hint, 'font-size:13px;margin:10px 0 4px;line-height:1.35');
      line(v.command, 'font:13px ui-monospace,monospace;margin:4px 0;padding:6px 8px;border-radius:6px;background:var(--ttinput);user-select:all;word-break:break-all');
      const cp = document.createElement('button'); cp.className = 'c7close'; cp.textContent = 'Copy';
      onTap(cp, () => { writeClip(v.command); toast('Copied'); });
      body.appendChild(cp);
    }).catch(() => { hd.textContent = 'Agent access'; body.textContent = 'Agent access status unavailable.'; });
  }

  function channelWho(c) {
    const p = c && c.peer;
    if (p && p.pinned) return 'GitHub @' + p.login + ' (id ' + p.github_id + ')' + (p.held ? ' — held: ' + p.held : '');
    return p && p.pending ? 'not pinned (confirming)' : 'not pinned';
  }
  function channelRecordText(r) {
    const head = (r.ts || '') + '  ' + (r.dir || '') + (r.seq != null ? ' #' + r.seq : '');
    if (r.dir === 'sys' || r.event) return head + '  ' + (r.event || '') + (r.detail ? '  ' + r.detail : '');
    if (r.file) return head + '  file ' + (r.file.name || '') + ' (' + (r.file.size != null ? r.file.size : '?') + ' bytes)';
    const by = r.by ? '  [' + (r.by.agent || '?') + ' ' + (r.by.pane || '?') + ']' : '';
    return head + by + '\n' + (r.text || '');
  }
  function showChannels(rid) {
    if (!ownerUiShows('channels', isOwnerUi())) return ownerOnlyToast();
    const back = () => (rid ? showChannels() : frameBackToList());
    const box = settingsBox({ title: 'Agent channels', category: 'TermTether', onBack: back });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Agent channels — loading…'; box.appendChild(hd);
    const body = document.createElement('div'); body.style.cssText = 'padding:4px 2px'; box.appendChild(body);
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back';
    onTap(cl, back);
    box.appendChild(cl);
    const line = (t, css) => { const d = document.createElement('div'); d.style.cssText = css || 'font-size:13px;margin:4px 0;line-height:1.35'; d.textContent = t; body.appendChild(d); return d; };
    if (!rid) {
      getJson('/__termtether/collab/transcript').then((d) => {
        const rows = d && Array.isArray(d.channels) ? d.channels : [];
        hd.textContent = 'Agent channels (' + rows.length + ')';
        body.textContent = '';
        if (!rows.length) { line('No collaboration channels.'); return; }
        rows.slice().reverse().forEach((c) => {
          const counts = c.counts || {};
          const row = line((c.handle || '?') + '  ·  ' + channelWho(c) + '  ·  ' + (c.state || '?') + (c.reason ? ' (' + c.reason + ')' : '')
            + '  ·  in ' + (counts.in || 0) + ' / out ' + (counts.out || 0) + '  ·  ' + (c.opened || ''), 'font-size:13px;margin:6px 0;line-height:1.35;cursor:pointer;word-break:break-word');
          onTap(row, () => showChannels(c.rid));
        });
      }).catch(() => { hd.textContent = 'Agent channels'; body.textContent = 'Channels unavailable.'; });
      return;
    }
    getJson('/__termtether/collab/transcript?rid=' + encodeURIComponent(rid) + '&limit=200').then((d) => {
      const c = (d && d.channel) || {};
      hd.textContent = 'Channel ' + (c.handle || '?') + '  ·  ' + channelWho(c);
      body.textContent = '';
      line('Peer text is untrusted data, shown as plain text.' + (d && d.truncated ? ' Older records are not shown.' : ''), 'font-size:12px;opacity:.8;margin:0 0 8px');
      const recs = d && Array.isArray(d.records) ? d.records : [];
      if (!recs.length) { line('No records.'); return; }
      recs.forEach((r) => line(channelRecordText(r), 'font-size:13px;margin:6px 0;line-height:1.35;white-space:pre-wrap;word-break:break-word'));
    }).catch(() => { hd.textContent = 'Channel'; body.textContent = 'Transcript unavailable.'; });
  }
})();
