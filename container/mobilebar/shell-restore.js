(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const S = window.__ttShell = window.__ttShell || {};
  if (S.mountRestore) return;
  const D = () => window.__ttShellDom;
  const POLL_MS = 60000;

  const RESTORE_CSS = `
#ttrestore{position:fixed;top:0;left:0;right:0;z-index:2147483001;display:flex;align-items:center;gap:8px;box-sizing:border-box;
padding:6px 8px 6px 10px;background:#3a1512;border-bottom:1px solid var(--ttred);color:#ffb3aa;font:600 12.5px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif}
#ttrestore[hidden]{display:none!important}
#ttrestore .ttrsvg{display:flex;color:var(--ttred)}
#ttrestore .ttrsvg svg{width:15px;height:15px}
#ttrestore .ttrtxt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
html:not(.tt-desk) #ttrestore[data-cause=hooks] .ttrtxt{white-space:normal}
#ttrestore button.ttrack{flex:none;border:1px solid var(--ttred);border-radius:6px;padding:4px 10px;background:#5a1d18;color:#fff;font:600 12px/1.2 system-ui,sans-serif;cursor:pointer}
#ttrestore button.ttrack:disabled{opacity:.6;cursor:default}
#ttrestore button.ttrack[hidden]{display:none!important}
html.tt-desk #ttrestore{top:auto;bottom:0;left:50%;right:auto;transform:translateX(-50%);height:24px;max-width:calc(100vw - 560px);
padding:0 3px 0 8px;gap:6px;border:0;border-left:1px solid var(--ttred);border-right:1px solid var(--ttred);font-size:11.5px}
html.tt-desk #ttrestore .ttrsvg svg{width:13px;height:13px}
html.tt-desk #ttrestore button.ttrack{padding:1px 8px;font-size:11px;border-radius:4px}
`;

  function mountRestore(api) {
    const { h, icon } = D();
    if (!document.getElementById('ttrestorecss')) {
      const st = document.createElement('style'); st.id = 'ttrestorecss'; st.textContent = RESTORE_CSS; document.head.appendChild(st);
    }
    let alarm = null, notice = null, gap = null, busy = false;
    const txt = h('span', { class: 'ttrtxt' });
    const ack = h('button', { class: 'ttrack', type: 'button', text: 'Acknowledge' });
    api.onTap(ack, () => acknowledge());
    const retry = h('button', { class: 'ttrack', type: 'button', text: 'Save now', attrs: { hidden: '' } });
    const dismiss = h('button', { class: 'ttrack', type: 'button', text: 'Dismiss', attrs: { hidden: '' } });
    const fixHooks = h('button', { class: 'ttrack', type: 'button', text: 'Re-install hooks', attrs: { hidden: '' } });
    api.onTap(retry, () => saveNow());
    api.onTap(fixHooks, () => reinstallHooks());
    api.onTap(dismiss, () => dismissGap());
    const el = h('div', { class: 'ttui', attrs: { id: 'ttrestore', role: 'alert', hidden: '' } }, h('span', { class: 'ttrsvg' }, icon('warn')), txt, ack, retry, fixHooks, dismiss);
    document.body.appendChild(el);

    function show() {
      retry.setAttribute('hidden', ''); dismiss.setAttribute('hidden', ''); fixHooks.setAttribute('hidden', '');
      if (notice) {
        txt.textContent = notice.summary + (notice.fix ? ' — ' + notice.fix : '');
        el.title = notice.kind === 'tcp-exposed'
          ? 'ttyd authenticates nobody: on a TCP port any web page open on the box can reach your shell. Clears once the terminal is on its private socket.'
          : 'The terminal did not come back after an update. Clears once it is on its private socket.';
        el.dataset.kind = notice.kind;
        ack.setAttribute('hidden', '');
        el.removeAttribute('hidden');
        return;
      }
      ack.removeAttribute('hidden');
      delete el.dataset.kind; delete el.dataset.cause;
      if (!alarm && gap) {
        txt.textContent = gap.short && !document.documentElement.classList.contains('tt-desk') ? gap.short : gap.summary;
        el.title = (gap.short ? gap.summary + '. ' : '') + (gap.help || gap.summary) + ' Saved at ' + gap.at + '.';
        el.dataset.kind = 'save-gap';
        if (gap.cause) el.dataset.cause = gap.cause;
        ack.setAttribute('hidden', '');
        (gap.cause === 'hooks' ? fixHooks : retry).removeAttribute('hidden'); dismiss.removeAttribute('hidden');
        el.removeAttribute('hidden');
        return;
      }
      if (!alarm) { el.setAttribute('hidden', ''); return; }
      txt.textContent = alarm.summary || 'Restore lost panes';
      const when = alarm.runs > 1 ? 'Between ' + alarm.since + ' and ' + alarm.lastAt : 'At ' + alarm.lastAt;
      el.title = when + '. Stays until you acknowledge it, or a later restore brings every pane back.';
      ack.setAttribute('aria-label', 'Acknowledge: ' + txt.textContent);
      el.removeAttribute('hidden');
    }
    function setGap(g) { gap = g && g.summary && !g.dismissedAt ? g : null; }
    function paint(a, g) {
      alarm = a && a.key ? a : null;
      if (g !== undefined) setGap(g);
      show();
    }
    function gapBusy(on) { busy = on; retry.disabled = on; dismiss.disabled = on; fixHooks.disabled = on; }
    function reinstallHooks() {
      if (!gap || busy) return;
      gapBusy(true);
      Promise.resolve().then(() => api.reinstallHooks()).then(() => {
        api.toast('Re-installing the hooks (termtether update)…', 6000);
      }, () => api.toast('Could not start termtether update', 8000))
        .then(() => gapBusy(false));
    }
    function saveNow() {
      if (!gap || busy) return;
      gapBusy(true); retry.textContent = 'Saving…';
      Promise.resolve().then(() => api.saveGapRetry()).then((d) => {
        const left = d && d.saveGap;
        if (left !== undefined) { setGap(left); show(); }
        if (d && d.result === 'unconfirmed') api.toast('Save did not report back yet — the notice refreshes on the next check');
        else if (left) api.toast('Saved, except ' + (left.help || left.summary), 12000);
        else api.toast('Every Claude conversation is saved');
      }, () => api.toast('Could not save — try again'))
        .then(() => { retry.textContent = 'Save now'; gapBusy(false); });
    }
    function dismissGap() {
      if (!gap || busy) return;
      gapBusy(true);
      Promise.resolve().then(() => api.dismissSaveGap(gap.key)).then((d) => {
        if (d && d.saveGap !== undefined) { setGap(d.saveGap); show(); }
        if (d && d.dismissed) api.toast('Hidden until something changes — doctor still shows it');
        else if (gap) api.toast('A newer save changed this — dismiss again');
      }, () => api.toast('Could not dismiss — try again'))
        .then(() => gapBusy(false));
    }
    function paintNotice(n) { notice = n && n.summary ? n : null; show(); }
    function refresh() {
      const alarmRead = Promise.resolve().then(() => api.restoreAlarm()).then((d) => { if (d && d.ok !== false) paint(d.alarm, d.saveGap || null); }, () => {});
      const noticeRead = api.termNotice
        ? Promise.resolve().then(() => api.termNotice()).then((d) => { if (d && d.ok !== false) paintNotice(d.notice); }, () => {})
        : Promise.resolve();
      return Promise.all([alarmRead, noticeRead]);
    }
    function acknowledge() {
      if (!alarm || busy) return;
      busy = true; ack.disabled = true;
      Promise.resolve().then(() => api.ackRestoreAlarm(alarm.key)).then((d) => {
        paint(d && d.alarm);
        if (d && d.acked) api.toast('Restore loss acknowledged');
        else if (alarm) api.toast('Another restore lost panes since this was shown — check it and acknowledge again');
      }, () => { api.toast('Could not acknowledge — try again'); })
        .then(() => { busy = false; ack.disabled = false; });
    }

    let up = false;
    api.onConn((s) => { const was = up; up = !!(s && s.connected); if (up && !was) refresh(); });
    try { document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); }); } catch (e) {}
    setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
    refresh();
    return { refresh, el };
  }

  S.mountRestore = mountRestore;
})();
