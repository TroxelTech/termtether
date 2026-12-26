(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const S = window.__ttShell = window.__ttShell || {};
  if (S.createStore) return;

  function away() {
    if (document.hidden) return true;
    try { const m = window.__ttMultibox; return !!(m && typeof m.isBg === 'function' && m.isBg()); } catch (e) { return false; }
  }

  function createStore(api) {
    let data = { ok: true, loading: true, windows: null, sessions: [], notifs: [], now: 0, current: '' };
    const subs = [];
    let pinned = '';
    const view = () => ((pinned && window.__ttShellModel.markActive(data, pinned)) || { data }).data;
    const emit = (info) => { const d = view(); subs.slice().forEach((f) => { try { f(d, info); } catch (e) {} }); };
    let inflight = false, again = false, soonT = null, retryT = null, retryMs = 2000, tick = null, wants = 0;
    let missed = false;
    let failed = null, good = null;
    const held = () => link.kind === 'wait' && window.__ttShellRetry.isLinkErr(failed);
    function showFailed() {
      clearTimeout(retryT);
      if (held()) { data = Object.assign({}, good || failed, { notifs: data.notifs, loading: false, wait: link.text }); return; }
      data = Object.assign({}, failed, { notifs: data.notifs, loading: false });
      retryT = setTimeout(reload, retryMs); retryMs = Math.min(retryMs * 2, 20000);
    }
    const link = window.__ttShellRetry.watch(api.onConn, (kind, was, text) => {
      if (kind === 'up') {
        if (!was || !(failed || missed || data.wait)) return;
        if (data.ok) data = Object.assign({}, data, { wait: '' });
        if (!wants || away()) { missed = true; emit(); return; }
        missed = false; retryMs = 2000;
        const busy = inflight;
        Promise.resolve().then(() => { if (busy || !inflight) reload(); });
        return;
      }
      if (!failed) data = Object.assign({}, data, { wait: text });
      else if (held() || data.wait) { showFailed(); if (!wants) clearTimeout(retryT); }
      else return;
      emit();
    });
    let gen = 0;
    function reload() {
      if (inflight) { again = true; return Promise.resolve(); }
      inflight = true;
      return Promise.all([api.loadWindows(), api.loadNotifs()]).then(([wl, nd]) => {
        const notifs = nd.ok ? nd.notifs : (data.notifs || []);
        if (wl.ok) {
          clearTimeout(retryT);
          data = Object.assign({}, wl, { notifs, loading: false });
          failed = good = null; retryMs = 2000;
        } else {
          if (data.ok && data.windows) good = data;
          data.notifs = notifs; failed = wl;
          showFailed();
        }
        if (nd.ok) api.setBadge(nd.notifs.length);
        if (wl.ok && api.pruneDrafts) api.pruneDrafts(wl.reportedSessions);
        gen++;
        emit();
      }).catch(() => {}).then(() => { inflight = false; if (again) { again = false; reload(); } });
    }
    const soon = () => { clearTimeout(soonT); soonT = setTimeout(reload, 250); };
    function want(on) {
      wants = Math.max(0, wants + (on ? 1 : -1));
      if (wants && !tick) tick = setInterval(() => { if (away() || link.kind === 'wait') missed = true; else reload(); }, 20000);
      else if (!wants && tick) { clearInterval(tick); tick = null; }
      if (!wants) { clearTimeout(retryT); retryT = null; }
    }
    const NAMES_MS = 3000;
    const watchers = [];
    let namesT = null, namesBusy = false, namesOff = false;
    const shownNow = () => watchers.some((f) => { try { return !!f(); } catch (e) { return false; } });
    function schedNames() {
      clearTimeout(namesT);
      namesT = (watchers.length && !namesOff) ? setTimeout(namesTick, NAMES_MS) : null;
    }
    function namesTick() {
      namesT = null;
      if (!watchers.length || namesOff) return;
      if (away() || inflight || namesBusy || !api.loadNames || !shownNow()) { schedNames(); return; }
      namesBusy = true;
      const at = gen;
      api.loadNames().then((got) => {
        if (!got || !got.ok || at !== gen || inflight) return;
        if (!got.names) namesOff = true;
        const r = window.__ttShellModel.applyNames(data, got);
        if (r.kind === 'names') {
          data = r.data;
          const info = {};
          if (r.changed.length) info.names = r.changed;
          if (r.active && r.active.length) info.active = r.active;
          emit(info);
        }
        else if (r.kind === 'structure' && data.ok && data.windows) soon();
      }).catch(() => {}).then(() => { namesBusy = false; schedNames(); });
    }
    function watchNames(shown) {
      const f = typeof shown === 'function' ? shown : () => true;
      watchers.push(f);
      if (!namesT) schedNames();
      return () => {
        const i = watchers.indexOf(f);
        if (i >= 0) watchers.splice(i, 1);
        if (!watchers.length) { clearTimeout(namesT); namesT = null; }
      };
    }
    const SWITCH_MS = 800;
    function switched(target) {
      gen++;
      if (inflight) again = true;
      const r = target ? window.__ttShellModel.markActive(data, target) : null;
      if (r) { data = r.data; emit({ active: r.active }); }
      else if (target && data.ok && data.windows) { if (wants) soon(); }
      else if (data.ok && data.windows) emit({ active: [] });
      if (watchers.length && !namesOff) { clearTimeout(namesT); namesT = setTimeout(namesTick, SWITCH_MS); }
    }
    window.addEventListener('tt-fg', (e) => {
      const d = e && e.detail;
      if (!d || d.fg !== true || document.hidden) return;
      if (missed) { missed = false; if (wants) reload(); }
      if (namesT && watchers.length && !namesOff) { clearTimeout(namesT); namesT = null; namesTick(); }
    });
    return {
      data: view,
      pin(t) { if (t !== pinned) { pinned = t; emit({ active: [] }); } },
      watchNames,
      switched,
      reload,
      soon,
      want,
      wanted: () => wants > 0,
      onData(f) { subs.push(f); return () => { const i = subs.indexOf(f); if (i >= 0) subs.splice(i, 1); }; },
    };
  }

  S.createStore = createStore;
})();
