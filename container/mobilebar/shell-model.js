(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttShellModel) return;

  function deskMode(win) {
    return !!(win && win.matchMedia && win.matchMedia('(min-width: 760px)').matches);
  }

  const ACT_W = 44;
  const SIDE_MIN = 200, SIDE_MAX = 520, SIDE_DEFAULT = 280;
  const HIDE_BELOW = 140;
  const MIN_TERM = 360;

  function clampSide(n) {
    n = Math.round(Number(n));
    if (!Number.isFinite(n) || n <= 0) return SIDE_DEFAULT;
    return Math.max(SIDE_MIN, Math.min(SIDE_MAX, n));
  }
  function sideWidth(saved, vw) {
    const w = clampSide(saved);
    if (!(vw > 0)) return w;
    return Math.max(SIDE_MIN, Math.min(w, vw - ACT_W - MIN_TERM));
  }
  function termLeft(open, width, vw) {
    return ACT_W + (open ? sideWidth(width, vw) : 0);
  }
  function dragOutcome(startW, dx) {
    const raw = Number(startW) + Number(dx);
    if (!(raw >= HIDE_BELOW)) return { hide: true, width: clampSide(startW) };
    return { hide: false, width: clampSide(raw) };
  }
  const sideRange = (vw) => [SIDE_MIN, sideWidth(SIDE_MAX, vw)];

  const KEY_STEP = 10, KEY_BIG = 50;
  function keyDelta(e, axis) {
    if (!e || e.ctrlKey || e.altKey || e.metaKey) return null;
    if (e.key === 'Home') return -Infinity;
    if (e.key === 'End') return Infinity;
    const back = axis === 'y' ? 'ArrowUp' : 'ArrowLeft', fwd = axis === 'y' ? 'ArrowDown' : 'ArrowRight';
    const step = e.shiftKey ? KEY_BIG : KEY_STEP;
    return e.key === back ? -step : e.key === fwd ? step : null;
  }
  function keyWidth(drawn, d, vw) {
    const r = sideRange(vw), n = Number(drawn) + Number(d);
    if (Number.isNaN(n)) return r[0];
    return Math.max(r[0], Math.min(r[1], Math.round(n)));
  }

  const KIND_TEXT = { permission: 'needs approval', waiting: 'waiting', stop: 'done, unread' };
  const RANK = { alert: 0, wait: 1, work: 2, idle: 3 };
  function sortRank(x) { return x.notif ? 0 : (x.bell || x.silence) ? 1 : x.dot === 'work' ? 2 : 3; }

  const SORTS = ['alerts', 'index', 'alpha'];
  const SORT_TEXT = { alerts: 'alerts first', index: 'window number', alpha: 'A–Z' };
  const sortMode = (v) => (SORTS.indexOf(v) >= 0 ? v : 'alerts');
  let _coll = null;
  function nameCmp(a, b) {
    if (!_coll) {
      try { _coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); } catch (e) { _coll = { compare: (x, y) => (x.toLowerCase() < y.toLowerCase() ? -1 : x.toLowerCase() > y.toLowerCase() ? 1 : 0) }; }
    }
    return _coll.compare(String(a || ''), String(b || ''));
  }

  function recency(s) {
    if (!(s >= 0)) return '';
    if (s < 45) return 'now';
    if (s < 3600) return Math.round(s / 60) + 'm';
    if (s < 86400) return Math.round(s / 3600) + 'h';
    return Math.round(s / 86400) + 'd';
  }
  function cmdName(c) { return String(c || '').split(/[/\\]/).pop().split(/\s+/)[0] || ''; }
  const prog = (w) => (w && w.agent) || cmdName(w && w.cmd);

  const MSG_MAX = 200, ALERT_MSGS_MAX = 5;
  function noteMsg(nt) {
    const m = (nt && typeof nt.msg === 'string') ? nt.msg.trim() : '';
    return m.length > MSG_MAX ? m.slice(0, MSG_MAX - 1).trimEnd() + '…' : m;
  }
  function alertLines(notifs, s) {
    const all = notifs.filter((n) => n && n.win && n.win.split(':')[0] === s && noteMsg(n))
      .map((n) => n.win.split(':').slice(1).join(':') + ': ' + noteMsg(n));
    return all.length > ALERT_MSGS_MAX ? all.slice(0, ALERT_MSGS_MAX).concat('+' + (all.length - ALERT_MSGS_MAX) + ' more') : all;
  }

  function limitText(at, now) {
    const o = { hour: 'numeric', minute: '2-digit' };
    if (at - now >= 518400) { o.month = 'short'; o.day = 'numeric'; } else if (at - now > 72000) o.weekday = 'short';
    return 'limited until ' + new Date(at * 1000).toLocaleString([], o);
  }
  function winView(w, nt, now) {
    w = w || {};
    const age = (w.activityTs && now) ? recency(now - w.activityTs) : '';
    if (nt && (nt.kind === 'permission' || nt.kind === 'waiting')) return { dot: 'alert', text: KIND_TEXT[nt.kind], age };
    if (w.limitedUntil > now && w.state === 'idle') return { dot: 'wait', text: limitText(w.limitedUntil, now), age: '' };
    if (nt) return { dot: 'wait', text: KIND_TEXT[nt.kind] || String(nt.kind || 'notification'), age };
    if (w.bell) return { dot: 'wait', text: 'bell', age };
    if (w.silence) return { dot: 'wait', text: 'quiet', age };
    if (w.state === 'needs-you') return { dot: 'alert', text: 'needs you', age };
    if (w.state === 'working') return { dot: 'work', text: 'working', age };
    if (w.state === 'unknown') return { dot: 'idle', text: 'state unknown', age };
    return { dot: 'idle', text: prog(w) || 'idle', age };
  }

  const SYM_RANK = { input: 0, working: 1, unknown: 2, exit: 3, done: 4 };
  const UNKNOWN_TEXT = 'State unknown: TermTether\'s hooks for this agent aren\'t reporting. `termtether update` re-installs them (`termtether doctor` checks)';
  const INPUT_TEXT = { permission: 'Needs your approval', waiting: 'Waiting for your answer' };
  function winSym(w, nt) {
    w = w || {};
    const msg = noteMsg(nt);
    const say = (t) => (msg ? t + ': ' + msg : t);
    if (nt && nt.kind !== 'stop') return { sym: 'input', label: say(INPUT_TEXT[nt.kind] || 'Notification') };
    if (w.state === 'needs-you') return { sym: 'input', label: 'Needs you' };
    if (w.state === 'working') return { sym: 'working', label: 'Working' };
    if (w.state === 'unknown') return { sym: 'unknown', label: UNKNOWN_TEXT };
    if (w.run === 'proc') return { sym: 'working', label: 'Running ' + (prog(w) || 'a command') };
    if (w.run === 'shell' && w.exit > 0) return { sym: 'exit', code: w.exit, label: 'Last command exited with ' + w.exit };
    if (w.limitedUntil) return null;
    if (w.done || (nt && nt.kind === 'stop')) return { sym: 'done', label: say('Finished, not opened yet') };
    return null;
  }
  function rollup(syms) {
    let best = null, n = 0;
    (syms || []).forEach((x) => {
      if (!x || !(x.sym in SYM_RANK)) return;
      if (!best || SYM_RANK[x.sym] < SYM_RANK[best.sym]) { best = x; n = 1; } else if (x.sym === best.sym) n++;
    });
    if (!best) return null;
    const many = n > 1;
    const label = best.sym === 'input' ? (many ? n + ' windows need you' : 'A window needs you')
      : best.sym === 'working' ? (many ? n + ' windows working' : 'A window is working')
        : best.sym === 'unknown' ? (many ? n + ' windows: state unknown' : 'A window: state unknown')
        : best.sym === 'exit' ? (many ? n + ' commands failed' : 'A command failed (exit ' + best.code + ')')
          : (many ? n + ' windows finished, not opened yet' : 'A window finished, not opened yet');
    return { sym: best.sym, code: best.code, n, label };
  }

  function curSession(sessions, myWs, current) {
    return (sessions || []).indexOf(myWs) >= 0 ? myWs : (current || '');
  }
  function selection(d, myWs) {
    d = d || {};
    const windows = d.windows || [];
    const sessions = (d.sessions && d.sessions.length) ? d.sessions : Array.from(new Set(windows.map((w) => w.session)));
    const cur = curSession(sessions, myWs, d.current);
    return { cur, here: windows.filter((w) => w.active && w.session === cur).map((w) => w.session + ':' + w.index) };
  }
  function markActive(data, target) {
    const have = (data && data.ok !== false && data.windows) || null;
    const t = String(target || '');
    const at = t.lastIndexOf(':');
    if (!have || at <= 0) return null;
    const s = t.slice(0, at), idx = Number(t.slice(at + 1));
    if (!have.some((w) => w.session === s && w.index === idx)) return null;
    const active = [];
    const windows = have.map((w) => {
      if (w.session !== s) return w;
      const on = w.index === idx;
      if (!!w.active === on) return w;
      active.push(w.session + ':' + w.index);
      return Object.assign({}, w, { active: on });
    });
    return { data: active.length ? Object.assign({}, data, { windows }) : data, active };
  }
  function buildTree(d, opts) {
    d = d || {}; opts = opts || {};
    const sort = sortMode(opts.sort);
    const windows = d.windows || [], notifs = d.notifs || [];
    const sessions = (d.sessions && d.sessions.length) ? d.sessions : Array.from(new Set(windows.map((w) => w.session)));
    const byWin = {};
    notifs.forEach((n) => { if (n && n.win) byWin[n.win] = n; });
    const f = String(opts.filter || '').trim().toLowerCase();
    const curWs = curSession(sessions, opts.myWs, d.current);
    const sys = typeof d.sys === 'string' ? d.sys : '';
    const out = [];
    sessions.forEach((s) => {
      const all = windows.filter((w) => w.session === s).map((w) => {
        const key = s + ':' + w.index, nt = byWin[key] || null, v = winView(w, nt, d.now);
        return {
          key, session: s, index: w.index, name: w.name || '', cmd: w.cmd || '', agent: w.agent || '', panes: w.panes || 1,
          preview: w.preview || '', active: !!w.active, here: !!w.active && s === curWs,
          bell: !!w.bell, silence: !!w.silence, notif: nt, dot: v.dot, text: v.text, age: v.age,
          msg: noteMsg(nt), sym: winSym(w, nt), pinned: !!w.pinned,
        };
      });
      const hit = (x) => !f || s.toLowerCase().indexOf(f) >= 0 || x.name.toLowerCase().indexOf(f) >= 0
        || String(x.index) === f || x.cmd.toLowerCase().indexOf(f) >= 0 || x.agent.indexOf(f) >= 0;
      const wins = all.filter(hit);
      const alerts = notifs.filter((n) => n && n.win && n.win.split(':')[0] === s).length;
      if (f && !wins.length && !alerts) return;
      const by = sort === 'alerts' ? (a, b) => (sortRank(a) - sortRank(b)) || (a.index - b.index)
        : sort === 'alpha' ? (a, b) => nameCmp(a.name, b.name) || (a.index - b.index)
          : (a, b) => a.index - b.index;
      wins.sort((a, b) => (b.pinned - a.pinned) || (a.pinned ? a.index - b.index : by(a, b)));
      out.push({
        name: s, cur: s === curWs, wins, count: all.length,
        alerts,
        alertMsgs: alertLines(notifs, s),
        roll: rollup(all.map((x) => x.sym)),
        open: f ? wins.length > 0 : (s === sys ? !!opts.closed && opts.closed[s] === false : !(opts.closed && opts.closed[s])),
        sys: s === sys,
      });
    });
    if (sort === 'alpha') {
      const at = {};
      sessions.forEach((s, i) => { at[s] = i; });
      out.sort((a, b) => nameCmp(a.name, b.name) || (at[a.name] - at[b.name]));
    }
    return out.filter((x) => !x.sys).concat(out.filter((x) => x.sys));
  }
  const treeKeys = (t) => (t || []).reduce((acc, s) => acc.concat([s.name + '/'], s.open ? s.wins.map((w) => w.key) : []), []);

  const alertId = (n) => n.win + '@' + (n.ts || 0);
  function ackIds(notifs, s) {
    return (notifs || []).filter((n) => n && n.win && n.win.split(':')[0] === s).map(alertId).sort();
  }
  function reopened(closed, notifs) {
    const out = [];
    Object.keys(closed || {}).forEach((s) => {
      if (!closed[s]) return;
      const seen = Array.isArray(closed[s]) ? closed[s] : [];
      if (ackIds(notifs, s).some((id) => seen.indexOf(id) < 0)) out.push(s);
    });
    return out;
  }

  function currentWin(tree) {
    for (const s of tree || []) for (const w of s.wins) if (w.here) return w;
    return null;
  }

  function nextAlert(notifs, currentKey) {
    const list = (notifs || []).filter((n) => n && n.win).slice().sort((a, b) => (a.ts || 0) - (b.ts || 0));
    if (!list.length) return null;
    const at = list.findIndex((n) => n.win === currentKey);
    return list[(at + 1) % list.length];
  }

  const wkey = (w) => w.session + ':' + w.index;
  function applyNames(data, got) {
    const have = (data && data.ok !== false && data.windows) || null;
    const next = (got && got.windows) || null;
    if (!have || !next) return { kind: 'structure' };
    const hs = (data.sessions && data.sessions.length) ? data.sessions : Array.from(new Set(have.map((w) => w.session)));
    const ns = (got.sessions && got.sessions.length) ? got.sessions : Array.from(new Set(next.map((w) => w.session)));
    if (hs.join('\n') !== ns.join('\n') || have.map(wkey).join('\n') !== next.map(wkey).join('\n')) return { kind: 'structure' };
    const changed = [], active = [];
    const windows = have.map((w, i) => {
      const nm = String(next[i].name || '');
      const a = typeof next[i].active === 'boolean' ? next[i].active : !!w.active;
      const nmCh = nm !== String(w.name || ''), aCh = a !== !!w.active;
      if (!nmCh && !aCh) return w;
      if (nmCh) changed.push(wkey(w));
      if (aCh) active.push(wkey(w));
      return Object.assign({}, w, nmCh ? { name: nm } : {}, aCh ? { active: a } : {});
    });
    if (!changed.length && !active.length) return { kind: 'same' };
    return { kind: 'names', data: Object.assign({}, data, { windows }), changed, active };
  }
  function sessionRenames(prev, next) {
    prev = prev || []; next = next || [];
    const out = {};
    if (!prev.length || prev.length !== next.length) return out;
    for (let i = 0; i < prev.length; i++) {
      if (prev[i] === next[i]) continue;
      if (next.indexOf(prev[i]) >= 0 || prev.indexOf(next[i]) >= 0) return {};
      out[prev[i]] = next[i];
    }
    return out;
  }

  const TRANSPORT = { direct: 'direct · WebRTC', turn: 'relay · TURN', ws: 'fallback · WebSocket' };
  function transportText(s) {
    if (!s) return '';
    if (s.connected) return TRANSPORT[s.cls] || String(s.cls || 'connected');
    if (s.connecting) return s.title || 'connecting…';
    return s.phase === 'signin' ? 'sign-in needed' : 'offline';
  }
  function connDot(s) {
    if (s && s.connected) return s.cls === 'direct' ? 'ok' : 'warn';
    if (s && (s.phase === 'reconnecting' || s.phase === 'stalled')) return 'retry';
    return (s && s.connecting) ? 'warn' : 'off';
  }

  window.__ttShellModel = {
    deskMode, ACT_W, SIDE_MIN, SIDE_MAX, SIDE_DEFAULT, HIDE_BELOW, MIN_TERM,
    clampSide, sideWidth, termLeft, dragOutcome, sideRange, KEY_STEP, KEY_BIG, keyDelta, keyWidth,
    KIND_TEXT, RANK, sortRank, SORTS, SORT_TEXT, sortMode, nameCmp, treeKeys, recency, MSG_MAX, ALERT_MSGS_MAX, noteMsg, winView, SYM_RANK, winSym, rollup, buildTree, ackIds, reopened, currentWin, nextAlert, transportText, connDot,
    applyNames, sessionRenames, curSession, selection, markActive,
  };
})();
