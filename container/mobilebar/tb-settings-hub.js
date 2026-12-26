(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.settingsHub) return;
  let _tb, TH, _tbTheme, aiModelShort, bumpFont, checkNotifySub, cidP, closeSheet, curFont, disablePush,
    enablePush, extractLinks, getJson, hookSheetKeyboard, imeApply, isMac, isOwnerUi, liveJson,
    mayNotify, onTap, ownerUiShows, postJson, pushBlockedHere, pushEnabled, quiet, refocus, sendSubmit, showAIModel,
    showAgents, showBackup, showBoxMcp, showBoxSettings, showChannels, showCollab, showFeedback, showNotifications,
    showShare, showSheet, showTelemetry, showThemes, showTmux, showVoices, toast, ttHandle, twoTap,
    viaNotify, voiceLabel, wsHint;
  P.settingsHub = (api) => {
    _tb = api;
    ({
      TH, _tbTheme, aiModelShort, bumpFont, checkNotifySub, cidP, closeSheet, curFont, disablePush,
      enablePush, extractLinks, getJson, hookSheetKeyboard, imeApply, isMac, isOwnerUi, liveJson,
      mayNotify, onTap, ownerUiShows, postJson, pushBlockedHere, pushEnabled, quiet, refocus, sendSubmit, showAIModel,
      showAgents, showBackup, showBoxMcp, showBoxSettings, showChannels, showCollab, showFeedback, showNotifications,
      showShare, showSheet, showTelemetry, showThemes, showTmux, showVoices, toast, ttHandle, twoTap,
      viaNotify, voiceLabel, wsHint,
    } = api);
    try { if (sessionStorage.getItem(UPDATE_JOB_KEY)) setTimeout(watchUpdateJob, 2000); } catch (e) { /* empty */ }
    return { boxMcpView, runSnippet, settingsRows, showUpdates };
  };

  function boxMcpView(d) {
    const ok = !!d && d.ok === true;
    const st = ok ? d.state : '';
    const list = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []);
    const cmd = ok && typeof d.register === 'string' ? d.register : '';
    const enable = ok && typeof d.enable === 'string' ? d.enable : '';
    const label = st === 'running' ? 'Box MCP: running' : st === 'stopped' ? 'Box MCP: on, not running'
      : st === 'not-installed' ? 'Box MCP: on, not installed yet' : st === 'off' ? 'Box MCP: off'
        : st === 'unavailable' ? 'Box MCP: not available' : 'Box MCP';
    let status;
    if (st === 'running') status = 'On and running.';
    else if (st === 'stopped') status = 'On, but not running. Check: ' + (d.cli || '') + ' doctor';
    else if (st === 'not-installed') status = 'On, not installed yet. The next install or update enables it.';
    else if (st === 'off') status = 'Off (' + (d.off === 'flag' ? 'box-mcp disable' : 'TT_BOX_MCP=0 in site.env') + ').' + (enable ? ' Turn it on: ' + enable : '');
    else if (st === 'unavailable') status = 'Not available on this TermTether.';
    else status = 'Agent access status unavailable.';
    const reg = list(ok && d.registered);
    const inst = list(ok && d.installed);
    const unk = list(ok && d.unknown);
    return {
      label, status, command: cmd, hint: ok && typeof d.hint === 'string' ? d.hint : '',
      registered: 'Registered with: ' + (reg.length ? reg.join(', ') : 'no agent CLI') + (unk.length ? ' (unknown: ' + unk.join(', ') + ')' : ''),
      installed: 'Agent CLIs on this machine: ' + (inst.length ? inst.join(', ') : 'none found'),
    };
  }
  function agentHooksView(d) {
    const rows = d && d.ok === true && Array.isArray(d.hooks) ? d.hooks.filter((r) => r && HOOKS[r.harness]) : [];
    if (!rows.length) return null;
    const bad = rows.find((r) => r.state !== 'ok');
    if (!bad) return { value: 'OK', line: 'In place for ' + rows.map((r) => HOOKS[r.harness][0]).join(', ') + '.', fix: false };
    const [name, file] = HOOKS[bad.harness], ours = 'TermTether\'s ' + name + ' hooks ';
    if (bad.state === 'unreadable') return { value: 'Unknown', line: file + ' could not be read as JSON, so ' + name + '\'s hooks cannot be checked.', fix: false };
    const line = bad.changed ? ours + 'were in ' + file + ' at install and are not now: another program may have changed your ' + (bad.harness === 'claude' ? 'Claude' : name) + ' settings.'
      : bad.state === 'replaced' ? ours + 'in ' + file + ' run another command, not this box\'s.' : ours + 'are missing from ' + file + '.';
    return { value: bad.changed ? 'Changed' : bad.state === 'replaced' ? 'Not this box\'s' : 'Missing', line: line + ' Tap to re-install.', fix: true };
  }
  const HOOKS = { claude: ['Claude Code', '~/.claude/settings.json'], codex: ['Codex', '~/.codex/hooks.json'], grok: ['Grok', '~/.grok/hooks/termtether-agent.json'] };
  function settingsRows(item) {
    const ia = (typeof globalThis !== 'undefined' && globalThis.__ttSettingsIa) || (typeof window !== 'undefined' && window.__ttSettingsIa);
    const onlyId = arguments.length > 1 ? arguments[1] : undefined;
    function verifyThisBox() {
      try { location.replace(location.pathname + location.search + '#ttv=1'); } catch (e) { quiet(e); }
      try { location.reload(); } catch (e) { quiet(e); }
    }
    function forgetThisBox() {
      const h = ttHandle() || '';
      try { localStorage.removeItem('ttbox:' + h); } catch (e) { quiet(e); }
      try { localStorage.removeItem('tt_owner:' + h); } catch (e) { quiet(e); }
      try { localStorage.removeItem('tt_gistid:' + h); } catch (e) { quiet(e); }
      try { sessionStorage.removeItem('tt_gist_owner:' + h); } catch (e) { quiet(e); }
      try { localStorage.removeItem('tt_ownerok:' + h); localStorage.removeItem('tt_ownergrace:' + h); } catch (e) { quiet(e); }
      const base = String(window.__TT_SIGNAL_HOST || '').toLowerCase().replace(/^signal\./, '');
      if (base && window.parent && window.parent !== window) {
        try { window.parent.postMessage({ type: 'tt-forget' }, 'https://sh.' + base); } catch (e) { quiet(e); }
      }
      try { _tb.dropPartStores(); } catch (e) { quiet(e); }
      try { toast('Forgot the pinned key'); } catch (e) { quiet(e); }
      try { setTimeout(() => location.reload(), 600); } catch (e) { quiet(e); }
    }
    const own = (key) => ownerUiShows(key, isOwnerUi());
    function rowSwitch(opts) {
      if (typeof item.switch === 'function') return item.switch(opts);
      const el = item(opts.label, () => {
        if (typeof opts.onToggle === 'function') opts.onToggle(opts.flip === false ? !!opts.checked : !opts.checked);
      });
      if (el && typeof el.set !== 'function') el.set = () => {};
      return el;
    }
    function boxSettingSwitch(label, key, secure, desc, saved) {
      const sw = rowSwitch({
        label: label, desc: desc, checked: false, pending: true, secure: secure,
        onToggle(next) {
          sw.set({ pending: true });
          fetch('/__termtether/settings', {
            method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key: key, value: !!next }),
          }).then((r) => r.json()).then((d) => {
            if (d && d.locked) {
              toast('Set on this TermTether by the operator (' + (d.env || key) + ') — change it in site.env', 6000);
              sw.set({ pending: false, checked: !next });
              return;
            }
            const rows = d && d.settings;
            let on = !!next;
            if (rows && rows.length) for (let i = 0; i < rows.length; i++) if (rows[i].key === key) on = !!rows[i].value;
            sw.set({ pending: false, checked: on });
            if (!(d && d.ok)) { sw.set({ pending: false, checked: !next }); toast((d && d.error) || 'Could not save'); return; }
            if (saved) saved(on);
          }).catch(() => { sw.set({ pending: false, checked: !next }); toast('Could not save'); });
        },
      });
      getJson('/__termtether/settings').then((d) => {
        const rows = d && d.settings;
        let on = false;
        if (rows && rows.length) for (let i = 0; i < rows.length; i++) if (rows[i].key === key) on = !!rows[i].value;
        if (sw.set) sw.set({ pending: false, checked: on });
      }).catch((e) => { if (sw.set) sw.set({ pending: false }); quiet(e); });
    }
    function folderRow(it) {
      if (!own('boxSettings')) return;
      const url = '/__termtether/settings';
      let set = () => {}, row = null;
      const show = (rows, saved) => {
        row = (rows || []).find((r) => r.key === it.key) || row;
        if (row) set({ value: String(row.value), locked: !!row.locked, bad: !!row.problem,
          note: row.problem || (row.locked ? 'Set by ' + row.env + ' on this TermTether. Change it there.' : saved ? 'Saved. New uploads go here.' : '') });
      };
      const save = (v) => postOk(url, v ? { key: it.key, value: v } : { key: it.key, reset: true }).then((d) => { show(d.settings, true); return d; }, (e) => ({ ok: false, error: e.message }));
      const started = (d) => show(d && d.settings);
      if (typeof item.fieldRow === 'function') {
        set = item.fieldRow({ label: it.label, save: save, help: it.desc + ' A full path, or one that starts with ~/ for your home folder. A folder that is not there yet is created. Leave it empty for ~/uploads. Files you already uploaded stay where they are.' });
      } else {
        const b = item(it.label, () => {
          if (row && row.locked) { toast('Set by ' + row.env + ' on this TermTether.'); return; }
          const v = window.prompt(it.label, row ? row.value : '~/uploads');
          if (v !== null) save(v.trim()).then((r) => { if (!r.ok) toast(r.error); });
        }, { desc: it.desc });
        set = (s) => { b.textContent = it.label + ': ' + s.value; };
      }
      getJson(url).then(started).catch(quiet);
    }
    function autoUpdateSwitch(it) {
      const sw = rowSwitch({
        label: it.label, desc: it.desc, checked: false, pending: true,
        onToggle(next) {
          sw.set({ pending: true });
          postJson('/__termtether/autoupdate').then((d) => {
            const on = !!(d && d.on);
            sw.set({ pending: false, checked: on });
            toast(on ? 'Auto-update on — updates install while nobody is connected' : 'Auto-update off');
          }).catch(() => { sw.set({ pending: false, checked: !next }); toast('Could not change auto-update'); });
        },
      });
      getJson('/__termtether/autoupdate').then((d) => {
        if (sw.set) sw.set({ pending: false, checked: !!(d && d.on) });
      }).catch((e) => { if (sw.set) sw.set({ pending: false }); quiet(e); });
    }
    function postOk(url, body) {
      return fetch(url, {
        method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }).then((r) => r.json().catch(() => ({})).then((d) => {
        if (!r.ok || (d && d.ok === false)) throw new Error((d && d.error) || ('http ' + r.status));
        return d;
      }));
    }
    let collabP = null;
    function collabState() {
      if (!collabP) collabP = getJson('/__termtether/collab/setup').catch(() => null);
      return collabP;
    }
    function hideSwitch(sw) {
      const parent = sw && sw.parentElement;
      const node = parent && parent.classList && parent.classList.contains('ttsetsw') ? parent : sw;
      if (node && node.style) node.style.display = 'none';
    }
    function loadStripRows(it) {
      if (!own('loadStrip')) return;
      const P = () => _tb.loadStripPref(), at = () => (side ? 'side' : 'mid');
      let side = (P() === 'off' ? _tb.loadStripAt() : P()) === 'side', stRow = null, nd = '';
      const ndText = (v) => (typeof v === 'number' ? '127.0.0.1:' + v : String(v));
      const paint = (s) => { const L = window.__ttLoadStrip; if (stRow) stRow.textContent = 'Netdata' + (nd ? ' at ' + nd : '') + ': ' + (L && L.statusLine ? L.statusLine(s) : 'not checked'); };
      const apply = (v) => _tb.setLoadStrip(v, paint).then(() => paint(_tb.loadStripState()));
      const sw = rowSwitch({ label: it.label, desc: it.desc, checked: P() !== 'off', onToggle: (on) => apply(on ? 'on' : 'off') });
      const pl = item('Placement: ' + (side ? 'Side' : 'Middle'), () => {
        side = !side; pl.textContent = 'Placement: ' + (side ? 'Side' : 'Middle');
        _tb.saveLoadStripAt(at());
        if (P() !== 'off') apply();
      }, { desc: 'Middle, or to one side. ?loadstrip=mid|side|off tries one on this page.' });
      const show = (rows) => (rows || []).forEach((r) => { if (r.key === 'metrics.netdataPort') { nd = ndText(r.value); addr.textContent = 'Netdata address: ' + nd; paint(_tb.loadStripState()); } });
      const addr = item('Netdata address: 127.0.0.1:19999', () => {
        const v = window.prompt('Netdata address: ip:port, a port (on 127.0.0.1) or an ip (port 19999). IPv6 in brackets: [::1]:19999', nd || '127.0.0.1:19999');
        if (v && v.trim()) postOk('/__termtether/settings', { key: 'metrics.netdataPort', value: v.trim() }).then((d) => {
          show(d && d.settings); if (sw && sw.set) sw.set({ checked: true }); apply('on');
        }, (e) => toast(e.message));
      }, { desc: 'Where TermTether reads Netdata: 127.0.0.1 or [::1] is this machine. Any other address is another machine, read over plain, unencrypted HTTP on your network. Setting one turns the strip on for this device. Nothing installs Netdata.' });
      getJson('/__termtether/settings').then((d) => show(d.settings), quiet);
      stRow = item('Netdata', () => { if (P() !== 'off') apply(); });
      paint(_tb.loadStripState());
    }
    function paintItem(it) {
      const kind = it.kind;
      const desc = it.desc;
      const label = it.label;
      if (kind === 'slot') {
        if (it.slot !== 'quick-start') return;
        const qs = _tb._qs;
        if (qs && qs.enabled) item(label + (qs.dot ? ' · ●' : ''), () => _tb.showQuickstart(), { desc: desc });
        return;
      }
      if (kind === 'theme') item('Theme: ' + (TH().NAMES[_tbTheme.curTheme] || 'Default'), () => showThemes(), { desc: desc });
      else if (kind === 'font') item.fontRow(curFont, bumpFont, desc);
      else if (kind === 'voice') item('Voice: ' + voiceLabel(), () => showVoices(), { desc: desc });
      else if (kind === 'fixModel') { if (own('aiModel')) item('Fix-up model: ' + aiModelShort(), () => showAIModel(), { desc: desc }); }
      else if (kind === 'shortcuts') item(label, () => _tb.showShortcuts(), { desc: desc });
      else if (kind === 'ime') {
        rowSwitch({
          label: label, desc: desc, checked: !!_tb._imeOn,
          onToggle(next) {
            _tb._imeOn = next;
            try { localStorage.setItem('termtetherIme', next ? '1' : '0'); } catch (e) { quiet(e); }
            imeApply();
            toast(next ? 'Keyboard suggestions, swipe and voice type at the cursor' : 'Type at cursor off: the terminal takes keys as before');
          },
        });
      } else if (kind === 'ctrlV') {
        rowSwitch({
          label: label, desc: desc, checked: !!_tb._ctrlVPaste,
          onToggle(next) {
            _tb._ctrlVPaste = next;
            try { localStorage.setItem('termtetherCtrlVPaste', next ? '1' : '0'); } catch (e) { quiet(e); }
            toast(next ? 'Ctrl+V pastes (Ctrl+Shift+V still works)' : 'Ctrl+V sends ^V — use Ctrl+Shift+V to paste');
          },
        });
      } else if (kind === 'confirmCloses') {
        rowSwitch({
          label: label, desc: desc, checked: !!_tb._confirmCloses, secure: 'on',
          onToggle(next) {
            _tb._confirmCloses = next;
            try { localStorage.setItem('termtetherConfirmCloses', next ? '1' : '0'); } catch (e) { quiet(e); }
            toast(next ? 'Closing a pane or window now takes a second press' : 'Panes and windows close on one press');
          },
        });
      } else if (kind === 'showHidden') {
        rowSwitch({
          label: label, desc: desc, checked: !!_tb._showHidden,
          onToggle(next) {
            _tb._showHidden = next;
            try { localStorage.setItem('termtetherShowHidden', next ? '1' : '0'); } catch (e) { quiet(e); }
            toast('Hidden files ' + (next ? 'shown' : 'hidden'));
          },
        });
      } else if (kind === 'loadStrip') loadStripRows(it);
      else if (kind === 'boxKey') boxSettingSwitch(label, it.key, it.secure, desc);
      else if (kind === 'folderKey') folderRow(it);
      else if (kind === 'partSettings') {
        const ps = ia && ia.partSettings ? ia.partSettings(_tb._parts) : [];
        const saved = (key) => (on) => { try { _tb.partSettingSaved(key, on); } catch (e) { quiet(e); } };
        for (let k = 0; k < ps.length; k++) boxSettingSwitch(ps[k].label, ps[k].key, undefined, ps[k].help, saved(ps[k].key));
      }
      else if (kind === 'notifications') {
        if (!own('notifs') && mayNotify()) {
          const note = rowSwitch({
            label: label, desc: desc, checked: !!pushEnabled() && !_tb._guestNoteOff,
            onToggle(next) {
              note.set({ pending: true });
              Promise.resolve(next ? enablePush(true) : disablePush()).then(() => {
                _tb._guestNoteOff = !next || !pushEnabled();
                note.set({ pending: false, checked: !!pushEnabled() && !_tb._guestNoteOff });
              });
            },
          });
          if (viaNotify() && pushEnabled() && !_tb._guestNoteOff) checkNotifySub().then((on) => {
            if (!on) _tb._guestNoteOff = true;
            note.set({ checked: !!on && !!pushEnabled() && !_tb._guestNoteOff });
          });
        }
        if (own('notifs')) {
          const notifItem = item(label, () => showNotifications(), { desc: desc });
          (function refreshNotifSummary() {
            if (!pushEnabled()) { notifItem.textContent = pushBlockedHere() ? 'Notifications unavailable here' : label; return; }
            getJson('/__termtether/mute').then((d) => {
              notifItem.textContent = (d && d.muted) ? 'Notifications · muted' : label;
            }).catch(() => { notifItem.textContent = label; });
          })();
        }
      } else if (kind === 'telemetryToggle') {
        if (!own('telemetry')) return;
        const sw = rowSwitch({
          label: label, desc: desc, checked: false, pending: true, secure: 'off',
          onToggle(next) {
            sw.set({ pending: true });
            postOk('/__termtether/telemetry', { off: !next }).then((r) => {
              const off = r && typeof r.off === 'boolean' ? r.off : !next;
              if (typeof _tb.telemetrySet === 'function') _tb.telemetrySet(off, true);
              sw.set({ pending: false, checked: !off });
              toast(off ? 'Telemetry off' : 'Telemetry on');
            }).catch(() => { sw.set({ pending: false, checked: !next }); toast('Failed'); });
          },
        });
        getJson('/__termtether/telemetry').then((d) => {
          if (d && typeof d.off === 'boolean' && typeof _tb.telemetrySet === 'function') _tb.telemetrySet(d.off, true);
          if (sw.set) sw.set({
            pending: false, checked: !(d && d.off), disabled: !!(d && d.envForced),
            label: label + (d && d.envForced ? ' (operator-set)' : ''),
          });
        }).catch(() => { if (sw.set) sw.set({ pending: false }); });
      } else if (kind === 'telemetry') { if (own('telemetry')) item(label, () => showTelemetry(), { desc: desc }); }
      else if (kind === 'devBuilds') {
        if (!own('telemetry')) return;
        const sw = rowSwitch({
          label: label, desc: desc, checked: false, pending: true, secure: 'off',
          onToggle(next) {
            sw.set({ pending: true });
            postOk('/__termtether/dev-usage', { on: !!next }).then((d) => {
              toast(next ? 'Dev-build testing on' : 'Dev-build testing off — shared data is being deleted');
              if (!d || !d.available) { hideSwitch(sw); return; }
              if (sw.set) sw.set({
                pending: false, checked: !!d.on, secure: 'off', disabled: !!d.envForced,
                label: label + (d.envForced ? ' (operator-set)' : ''),
              });
            }).catch(() => { sw.set({ checked: !next, pending: false }); toast('Failed'); });
          },
        });
        getJson('/__termtether/dev-usage').then((d) => {
          if (!d || !d.available) { hideSwitch(sw); return; }
          if (sw.set) sw.set({
            pending: false, checked: !!d.on, secure: 'off', disabled: !!d.envForced,
            label: label + (d.envForced ? ' (operator-set)' : ''),
          });
        }).catch(() => hideSwitch(sw));
      } else if (kind === 'feedback') { if (own('feedback')) item(label, () => showFeedback(), { desc: desc }); }
      else if (kind === 'tmux') { if (own('boxSettings')) item(label, () => showTmux(), { desc: desc }); }
      else if (kind === 'boxSettings') { if (own('boxSettings')) item(label, () => showBoxSettings(), { desc: desc }); }
      else if (kind === 'agents') { if (own('agents')) item(label, () => showAgents(), { desc: desc }); }
      else if (kind === 'channels') { if (own('channels')) item(label, () => showChannels(), { desc: desc }); }
      else if (kind === 'agentHooks') {
        if (own('boxMcp')) {
          let v = null, t = 0;
          const show = (x) => { hk.textContent = label + ' · ' + x; };
          const hk = item(label, () => {
            if (!v) return;
            if (!v.fix) return toast(v.line, 6000);
            if (!t) { show('Tap again to re-install'); toast(v.line, 3000); t = setTimeout(() => { t = 0; show(v.value); }, 3000); return; }
            clearTimeout(t); t = 0; show('Re-installing…');
            startUpdateJob();
          }, { desc: desc });
          getJson('/__termtether/box-mcp').then((d) => {
            v = agentHooksView(d);
            const dl = v && hk.querySelector && hk.querySelector('.ttsetd');
            if (v) show(v.value);
            if (dl) dl.textContent = v.line;
          }).catch(quiet);
        }
      }
      else if (kind === 'boxMcp') {
        if (own('boxMcp')) {
          const mcpItem = item(label, () => showBoxMcp(), { desc: desc });
          getJson('/__termtether/box-mcp').then((d) => {
            const tail = String(boxMcpView(d).label || '').replace(/^Box MCP:?\s*/, '');
            mcpItem.textContent = tail ? label + ' · ' + tail : label;
          }).catch(quiet);
        }
      } else if (kind === 'forwards') item(label, () => showForwards(), { desc: desc });
      else if (kind === 'updates') {
        if (!own('updates')) return;
        const upItem = item(label, () => showUpdates(true), { desc: desc });
        (function flagUpdate() {
          let base = label, depWarn = '';
          const paint = (text, color) => {
            if (text != null) base = text;
            upItem.textContent = base + depWarn;
            if (color) upItem.style.color = color;
          };
          liveJson('/__termtether/server-version').then((v) => {
            const inst = v && v.installed, lat = v && v.latest;
            if (inst && lat && inst !== lat) paint(label + ' · ' + inst + ' → ' + lat, 'var(--ttok)');
            else if (inst) paint(label + ' · ' + inst);
          }).catch(quiet);
          fetch('/__termtether/dep-versions', { cache: 'no-store' }).then((r) => r.json()).then((d) => {
            const s = d && d.summary;
            if (!s || s.worst !== 'below-floor' || !(s.below || []).length) return;
            depWarn = ' · ⓘ ' + s.below.join(', ');
            paint(null);
          }).catch(quiet);
        })();
      } else if (kind === 'autoUpdate') { if (own('updates')) autoUpdateSwitch(it); }
      else if (kind === 'backup') { if (own('boxSettings')) item(label, () => showBackup(), { desc: desc }); }
      else if (kind === 'verify') {
        if (typeof item.checkRow === 'function') {
          const setWords = item.checkRow({
            label: label, desc: desc, onCheck: verifyThisBox, copyTitle: 'Copy the fingerprint words',
          });
          const fp = window.__ttFpView;
          if (fp && typeof fp.key === 'function' && typeof setWords === 'function') {
            fp.key().then((k) => setWords(k && k.words ? k.words.join(' ') : 'no key pinned in this browser', !!(k && k.words)), quiet);
          }
        } else item(label, verifyThisBox, { desc: desc });
      } else if (kind === 'github') {
        if (!own('collab')) return;
        const row = item(label, () => showCollab(), { desc: desc });
        collabState().then((d) => { if (d && d.verify && row) row.textContent = label + ' · Verified'; });
      } else if (kind === 'socialLink') {
        if (it.gate && !own(it.gate)) return;
        item(label, () => {
          if (typeof window.__ttOpenSettingsSection === 'function') window.__ttOpenSettingsSection('collaboration');
        }, { desc: desc });
      } else if (typeof item.paintKind === 'function' && item.paintKind(it)) {
        /* empty */
      } else if (kind === 'share') { if (own('share')) item(label, () => showShare(), { desc: desc }); }
      else if (kind === 'links') item(label, () => showSheet(extractLinks()), { desc: desc });
      else if (kind === 'guestNote') {
        if (!own('share')) item(label, () => toast('You are a guest on this TermTether. The owner manages its settings, sharing and updates.'), { desc: desc });
      } else if (kind === 'signOutAll') {
        const soItem = own('signOutAll') ? item(label, () => {}, { warn: true, desc: desc }) : null;
        if (soItem) twoTap(soItem, 'Sign out everywhere — Confirm? Yes', 'Re-login required on every device, including this one', () => {
          soItem.textContent = 'Signing out…';
          fetch('/__termtether/revoke-all', { method: 'POST', cache: 'no-store' }).then((r) => r.json()).then((d) => {
            if (d && d.ok) { toast('Signed out all devices — re-login required'); const gone = _tb.dropPartStores(); if (!(window.__ttMultibox && window.__ttMultibox.signedOut())) setTimeout(() => gone.then(() => location.reload()), 900); }
            else {
              const code = d && d.code;
              if ((code === 'superseded' || code === 'throttled') && d.error) toast(d.error.charAt(0).toUpperCase() + d.error.slice(1), 6000);
              else toast((d && d.error) === 'login required' ? 'Sign in first' : 'Could not sign out');
              soItem.textContent = label;
            }
          }).catch(() => { toast('Could not sign out'); soItem.textContent = label; });
        });
      } else if (kind === 'forget') {
        const forgetItem = item(label, () => {}, { warn: true, desc: desc });
        twoTap(forgetItem, 'Forget this TermTether — Confirm? Yes', 'Stops trusting the pinned key. Sign-in stays.', forgetThisBox);
      }
    }
    const ctx = { touch: !!_tb._ttTouch, mac: !!isMac, owner: isOwnerUi() === true, mayNotify: !!mayNotify(), own: own, qs: _tb._qs, parts: _tb._parts };
    const cats = ia && ia.catalog ? ia.catalog(ctx) : [];
    for (let c = 0; c < cats.length; c++) {
      const cat = cats[c];
      if (onlyId && cat.id !== onlyId) continue;
      if (typeof item.category === 'function') item.category(cat);
      const want = typeof item.wantsItems === 'function' ? item.wantsItems(cat.id) : true;
      if (!want) continue;
      const groups = cat.groups && cat.groups.length ? cat.groups : [{ items: cat.items }];
      for (let g = 0; g < groups.length; g++) {
        const grp = groups[g];
        if (grp.title && typeof item.group === 'function') item.group({ title: grp.title, desc: grp.desc, danger: grp.danger });
        const rows = grp.items || [];
        for (let i = 0; i < rows.length; i++) paintItem(rows[i]);
      }
    }
  }
  function showForwards() {
    const paint = (api) => {
      const F = (typeof globalThis !== 'undefined' && globalThis.__ttSettingsFrame) || (typeof window !== 'undefined' && window.__ttSettingsFrame);
      if (!F || !api || typeof api.panel !== 'function') return;
      const box = F.open({ title: 'HTTP Forwarding', category: 'TermTether' });
      const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'HTTP Forwarding'; box.appendChild(hd);
      let ord = null;
      const onOrder = (on) => { if (ord) { ord.textContent = on ? '✓ Done' : '⇅ Reorder'; ord.setAttribute('aria-pressed', String(on)); } };
      const p = api.panel(box, { onTap: onTap, toast: toast, closeSheet: closeSheet, hookSheetKeyboard: hookSheetKeyboard, back: () => F.back(), onOrder: onOrder });
      if (p && p.add) {
        const bar = document.createElement('div');
        bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px';
        const add = document.createElement('button'); add.className = 'c7it'; add.type = 'button'; add.textContent = '＋ Add a forward';
        onTap(add, () => p.add());
        const info = document.createElement('button'); info.className = 'c7it'; info.type = 'button'; info.textContent = 'ⓘ About';
        onTap(info, () => { if (p.info) p.info(info); });
        bar.appendChild(add);
        if (p.reorder) {
          ord = document.createElement('button'); ord.className = 'c7it'; ord.type = 'button'; onOrder(false);
          onTap(ord, () => p.reorder());
          bar.appendChild(ord);
        }
        bar.appendChild(info);
        box.appendChild(bar);
      }
    };
    const ready = window.__ttFwdSheet;
    if (ready && typeof ready.panel === 'function') { paint(ready); return; }
    _tb.loadFwdSheet().then(paint, (e) => _tb.lazyFailed('HTTP Forwarding', e, showForwards));
  }

  const KNOWN_ISSUES_URL = '';
  function openKnownIssues() { if (KNOWN_ISSUES_URL) window.open(KNOWN_ISSUES_URL, '_blank', 'noopener'); }

  function settingsFrame() {
    return (typeof window !== 'undefined' && window.__ttSettingsFrame) || null;
  }
  function settingsBox(spec) {
    const F = settingsFrame();
    if (F && typeof F.open === 'function') return F.open(spec);
    return window.__ttSettingsBox(spec);
  }
  function frameBackToList() {
    const F = settingsFrame();
    if (F && F.backToList) F.backToList();
  }
  function showDepDetail(r) {
    const box = settingsBox({ title: r.label, category: 'TermTether', standalone: !_updatesBackToSettings, onBack: () => showUpdates() });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = r.label; box.appendChild(hd);

    const verdict = document.createElement('div');
    verdict.style.cssText = 'font:700 15px/1.35 system-ui,sans-serif;padding:2px 4px 8px';
    if (r.state === 'below-floor') { verdict.textContent = 'ⓘ ' + r.running + ' — older than ' + r.floor; verdict.style.color = 'var(--ttinfo)'; }
    else if (r.state === 'scope-fallback') { verdict.textContent = 'ⓘ Started inside the TermTether service'; verdict.style.color = 'var(--ttinfo)'; }
    else if (r.state === 'ok') { verdict.textContent = '✓ ' + r.running + ' — at or above the ' + r.floor + ' floor'; verdict.style.color = 'var(--ttok)'; }
    else { verdict.textContent = '? Version unknown'; verdict.style.color = 'var(--ttsoft)'; }
    box.appendChild(verdict);

    const section = (title, body) => {
      if (!body) return;
      const l = document.createElement('div'); l.style.cssText = 'color:var(--ttmute);font-size:12px;margin:8px 4px 3px'; l.textContent = title; box.appendChild(l);
      const p = document.createElement('div');
      p.style.cssText = 'font:400 14px/1.45 system-ui,sans-serif;color:var(--tttext);background:var(--ttkey);border:1px solid var(--ttline2);'
        + 'border-radius:10px;padding:10px;white-space:pre-wrap;overflow-wrap:anywhere';
      p.textContent = body; box.appendChild(p);
    };
    if (r.state === 'scope-fallback') {
      section('What this means', r.why);
    } else if (r.state === 'unknown') {
      section('Why unknown', 'Could not read the ' + r.label + ' version — reporting unknown rather than assuming it is fine.');
    } else {
      section('Why this floor', r.reason);
      if (r.state === 'below-floor') section('What you can do', r.guidance);
    }
    if (r.state !== 'scope-fallback') section('Measured', r.path || 'path not reported');

    if (KNOWN_ISSUES_URL) {
      const known = document.createElement('button'); known.className = 'c7it';
      known.textContent = r.state === 'below-floor' ? 'Why? — read about this issue' : 'Known issues';
      onTap(known, () => openKnownIssues()); box.appendChild(known);
    }
    const cl = document.createElement('button'); cl.className = 'c7close'; cl.textContent = 'Back'; onTap(cl, () => showUpdates());
    box.appendChild(cl);
  }

  const UPDATE_JOB_KEY = 'tt_sysjob_update';
  const UPDATE_JOB_POLL_MS = 3000;
  const UPDATE_JOB_MAX_MS = 20 * 60 * 1000;
  let _updateWatch = null;
  const jobUrl = (op) => '/__termtether/sys-job?job=update' + (op ? '&op=' + op + cidP() : '');
  function openUpdateJob() {
    fetch(jobUrl('open'), { method: 'POST', cache: 'no-store' }).then((r) => r.json()).then((d) => {
      if (!(d && d.ok)) toast(d && d.attach ? 'Its window is on its own tmux server: ' + d.attach : d && d.error === 'no-client' ? 'Its window is in the termtether_sys workspace' : 'Could not open the update window', 6000);
    }).catch(() => toast('Could not open the update window', 4000));
  }
  function startUpdateJob() {
    fetch('/__termtether/server-update', { method: 'POST', cache: 'no-store' })
      .then((r) => r.json()).then((d) => {
        if (d && d.ok) { toast(d.already ? 'A server update is already running' : d.where === 'private' ? 'Updating the server on its own tmux server: a workspace of yours is named termtether_sys' : 'Updating the server in the background…', d.where ? 6000 : 3000); watchUpdateJob(); }
        else toast('Server update could not start' + (d && d.error ? ' (' + d.error + ')' : ''), 5000);
      })
      .catch(() => { toast('Server update could not start', 5000); });
  }
  function updateJobOutcome(d) {
    const st = d && d.state;
    if (st === 'ok') return { done: true, ok: true, text: 'Server updated' };
    if (st === 'failed') return { done: true, ok: false, text: 'Server update failed — tap to open its window' };
    if (st === 'idle') return { done: true, ok: null, text: '' };
    return null;
  }
  function watchUpdateJob() {
    if (_updateWatch) return;
    const started = Date.now();
    const w = _updateWatch = { t: 0 };
    try { sessionStorage.setItem(UPDATE_JOB_KEY, String(started)); } catch (e) { /* empty */ }
    const stop = () => { clearTimeout(w.t); if (_updateWatch === w) _updateWatch = null; try { sessionStorage.removeItem(UPDATE_JOB_KEY); } catch (e) { /* empty */ } };
    const tick = () => {
      if (_updateWatch !== w) return;
      if (Date.now() - started > UPDATE_JOB_MAX_MS) return stop();
      fetch(jobUrl(''), { cache: 'no-store' }).then((r) => r.json()).then((d) => {
        const out = updateJobOutcome(d);
        if (!out) return;
        stop();
        if (out.ok === true) {
          toast(out.text, 4000);
          fetch(jobUrl('dismiss'), { method: 'POST', cache: 'no-store' }).catch(quiet);
        } else if (out.ok === false) toast(out.text, 15000, openUpdateJob);
      }).catch(quiet).then(() => { if (_updateWatch === w) w.t = setTimeout(tick, UPDATE_JOB_POLL_MS); });
    };
    w.t = setTimeout(tick, UPDATE_JOB_POLL_MS);
  }

  let _updatesBackToSettings = false;
  function showUpdates(backToSettings) {
    if (backToSettings === true || backToSettings === false) _updatesBackToSettings = !!backToSettings;
    const box = settingsBox({ title: 'Updates', category: 'TermTether', standalone: !_updatesBackToSettings, onBack: () => frameBackToList() });
    const hd = document.createElement('div'); hd.className = 'c7hd'; hd.textContent = 'Updates'; box.appendChild(hd);
    const item = (label, fn) => { const b = document.createElement('button'); b.className = 'c7it'; b.textContent = label; onTap(b, fn); box.appendChild(b); return b; };
    const note = (text, parent) => {
      const d = document.createElement('div'); d.className = 'ttupnote'; d.textContent = text;
      d.style.cssText = 'display:block;color:var(--ttsoft);font:400 13px/1.4 system-ui,sans-serif;padding:8px 4px';
      (parent || box).appendChild(d); return d;
    };


    const srvSlot = document.createElement('div'); box.appendChild(srvSlot);
    const srvRow = () => {
      const b = document.createElement('button'); b.className = 'c7it'; b.textContent = 'Update server'; srvSlot.appendChild(b);
      twoTap(b, 'Update server in the background — Confirm? Yes', 'Tap “Confirm? Yes” to update the server', () => {
        srvSlot.textContent = '';
        startUpdateJob();
      });
      liveJson('/__termtether/server-version').then((v) => {
        const inst = v && v.installed, lat = v && v.latest;
        if (inst && lat && inst !== lat) { b.textContent = 'Update server — ' + inst + ' → ' + lat; b.style.color = 'var(--ttok)'; }
        else if (inst && lat && inst === lat) { b.textContent = '✓ Server up to date (' + inst + ')'; }
        else if (inst) { b.textContent = 'Update server (' + inst + ')'; }
      }).catch(quiet);
    };
    if (_updateWatch) note('Updating the server in the background…', srvSlot);
    else srvRow();
    const depBox = document.createElement('div'); box.appendChild(depBox);
    const depItem = (label, fn) => {
      const b = document.createElement('button'); b.className = 'c7it'; b.textContent = label;
      onTap(b, fn); depBox.appendChild(b); return b;
    };
    depItem('⋯ Checking dependencies…', () => {});
    fetch('/__termtether/dep-versions', { cache: 'no-store' }).then((r) => { if (r.status === 503) throw new Error('http 503'); return r.json(); }).then((d) => {
      const rows = (d && d.deps) || [];
      depBox.textContent = '';
      for (const r of rows) {
        const where = r.path ? ' [' + r.path + ']' : '';
        let label, color = '';
        if (r.state === 'below-floor') {
          label = 'ⓘ ' + r.label + ' ' + r.running + ' — older than ' + r.floor + ' · why?' + where;
          color = 'var(--ttinfo)';
        } else if (r.state === 'ok') {
          label = '✓ ' + r.label + ' ' + r.running + where;
        } else {
          label = '? ' + r.label + ' — version unknown' + where;
        }
        const b = depItem(label, () => showDepDetail(r));
        if (color) b.style.color = color;
      }
      const sc = d && d.tmuxScope;
      if (sc && sc.fallback) {
        const b = depItem('ⓘ tmux runs inside the proxy service — the next restart or update will stop it · why?', () => showDepDetail({
          label: 'tmux scope', state: 'scope-fallback', path: '',
          why: 'systemd-run could not create a scope for the tmux server (' + (sc.reason || 'unknown error') + '), so it was started directly, inside the TermTether service. Restarting that service will end tmux and its sessions. Check `systemctl --user status` works for this user.',
        }));
        b.style.color = 'var(--ttinfo)';
      }
    }).catch(() => { depBox.textContent = ''; depItem('? Dependencies — could not be checked', () => {}); });

    if (KNOWN_ISSUES_URL) item('Known issues', () => openKnownIssues());
    const cl = document.createElement('button'); cl.className = 'c7close';
    cl.textContent = 'Back';
    onTap(cl, () => frameBackToList());
    box.appendChild(cl);
  }

  function runSnippet(text) {
    text = text || '';
    let m = /^@@new\b\s*([\s\S]*)$/.exec(text);
    if (m) {
      const cmd = (m[1] || '').trim() || 'claude';
      fetch('/__termtether/win?op=new' + wsHint('s') + cidP(), { method: 'POST', cache: 'no-store' }).then((r) => r.json()).then((d) => {
        if (d && d.ok && d.target) {
          const F = window.__ttShell && window.__ttShell.full;
          if (F && F.on()) F.hide({ focus: true });
          _tb.switchWindowNow(d.target);
          toast('New window — launching ' + cmd);
          setTimeout(() => {
            try { const F = window.__ttShell && window.__ttShell.full; if (F && F.on()) { toast('Not launched: the terminal is hidden'); return; } } catch (e) { quiet(e); }
            fetch('/__termtether/send', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ win: d.target, text: cmd, enter: true }) }).catch(quiet);
          }, 700);
        } else toast(d && d.error === 'no-such-workspace' ? 'That workspace was closed' : d && d.retry ? 'Still connecting: try again' : 'New window failed');
      }).catch(() => toast('New window failed'));
      refocus();
      return;
    }
    m = /^@@split\s+([\s\S]+)/.exec(text);
    if (m) {
      try { if (window.__ttTermHidden && window.__ttTermHidden()) return; } catch (e) { quiet(e); }
      fetch('/__termtether/win?op=split' + wsHint('ws') + '&cmd=' + encodeURIComponent(m[1].trim()) + cidP(), { method: 'POST', cache: 'no-store' })
        .then((r) => r.json()).then((d) => toast(d && d.ok ? 'Split — running' : 'Split failed')).catch(() => toast('Split failed'));
      refocus();
      return;
    }
    refocus(); sendSubmit(text);
  }
})();
