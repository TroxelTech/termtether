(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttChat) return;
  const V = window.__ttShellViews = window.__ttShellViews || {};
  const D = () => window.__ttShellDom, T = () => window.__ttChatThread;
  const NOTE_MS = 8000, SEEN_MAX = 200, SOON_MS = 250, SECTION_TRIES = 20, READ_MS = 20000;
  const CHAT_CSS = `
#ttchatnote{position:fixed;top:40px;right:12px;z-index:2147483001;max-width:min(360px,calc(100vw - 24px));padding:9px 12px;border-radius:8px;
background:var(--ttpop,#222);color:var(--tttext,#eee);border:1px solid var(--ttline2,#444);font:13px/1.35 system-ui,sans-serif;text-align:left;
cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.45)}
.ttui .ttchat button.ttrow{width:100%;text-align:left}
.ttui .ttchat [data-tt-unread]{color:var(--tttext);font-weight:600}
.ttui .ttchat .ttsocthread{padding:4px 0;border-top:1px solid var(--ttline)}
.ttui .ttchat .ttsocthread .ttnote{padding:3px 14px}
.ttui .ttchat .ttsocthread [data-tt-part=mine]{color:var(--ttsoft)}
.ttui .ttchat .ttchatinert{color:var(--ttmute);font-style:italic}
.ttui .ttchatin{display:block;box-sizing:border-box;width:calc(100% - 20px);margin:6px 10px;height:30px;padding:0 8px;border-radius:4px;
border:1px solid var(--ttline2);background:var(--ttfield);color:var(--tttext);font:13px system-ui,sans-serif}
.ttui .ttchat button.ttlink:disabled{opacity:.45;cursor:default;text-decoration:none}
.ttui .ttchat .ttchatorder{display:flex;gap:4px;margin:2px 10px 6px}
.ttui .ttchat .ttchatob{flex:1;height:28px;border:1px solid var(--ttline2);border-radius:4px;background:none;color:var(--ttsoft);font:12.5px system-ui,sans-serif;cursor:pointer}
.ttui .ttchat .ttchatob[aria-pressed=true]{background:var(--ttsel);color:var(--tttext);border-color:var(--ttaccent)}
.ttui .ttchat button.ttchatgrp{display:flex;align-items:center;gap:6px;width:100%;height:28px;padding:0 8px;border:0;background:none;color:var(--ttmute);
font:600 11.5px system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase;text-align:left;cursor:pointer}
.ttui .ttchat button.ttchatgrp:hover{background:var(--tthover)}
.ttui .ttchat .ttchatchev{width:12px;flex:none;text-align:center}
.ttui .ttchat .ttchatchev::before{content:"\\25B8"}
.ttui .ttchat [aria-expanded=true] .ttchatchev::before{content:"\\25BE"}
.ttui .ttchat button.ttchatp{display:flex;align-items:center;box-sizing:border-box;height:30px;padding:0 12px 0 14px;gap:8px;color:var(--tttext);text-decoration:none}
.ttui .ttchat .ttchatp .ttname,.ttui .ttchat .ttchatgrp .ttname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ttui .ttchat .ttchatgrpl button.ttchatp{padding-left:26px}
.ttui .ttchat button.ttchatp[aria-current=true]{background:var(--ttsel);color:var(--tttext)}
.ttui .ttchat .ttchatsep{display:none}
.ttui .ttchat .ttchatwhy{order:1;flex:none;font-size:12px;color:var(--ttsoft)}
.ttui .ttchat .ttchatnew{order:1;flex:none;font:600 11.5px system-ui,sans-serif;color:var(--tttext);text-transform:none;letter-spacing:0}
.ttui .ttchat .ttchatst{order:2;flex:none;display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:400;color:var(--cs)}
.ttui .ttchat .ttchatst[data-tt-state=active]{--cs:var(--ttok,#7fd76b)}
.ttui .ttchat .ttchatst[data-tt-state=away]{--cs:var(--ttwarn,#e0b24d)}
.ttui .ttchat .ttchatst[data-tt-state=offline]{--cs:var(--ttdim,#8e918f)}
.ttui .ttchat .ttchatdot{width:8px;height:8px;border-radius:50%;background:var(--cs)}
.ttui .ttchat button.ttchatp:hover .ttchatst,.ttui .ttchat button.ttchatp[aria-current=true] .ttchatst{color:var(--tttext)}
.ttui .ttchat button.ttchatp:hover .ttchatst[data-tt-state=offline],.ttui .ttchat button.ttchatp[aria-current=true] .ttchatst[data-tt-state=offline]{color:var(--ttdimon)}
#termtethersheet.c7tabsheet .ttchat button.ttchatp,#termtethersheet.c7tabsheet .ttchat button.ttchatgrp,#termtethersheet.c7tabsheet .ttchat .ttchatob{height:44px}`;

  let started = false, last = null, socialOff = false, picked = '', draft = '', note = null, noteT = null;
  let flight = null, again = false, soonT = null, actionNote = '';
  let missed = false, link = null;
  const unread = new Map(), seen = [], subs = [], views = new Set(), openers = {};
  const ORDER_KEY = 'ttChatOrder', CLOSED_KEY = 'ttChatClosed', GROUPS = ['active', 'away', 'offline'];
  const stored = (k) => { try { return window.localStorage.getItem(k); } catch (e) { return null; } };
  const store = (k, v) => { try { window.localStorage.setItem(k, v); } catch (e) {} };
  let order = stored(ORDER_KEY) === 'name' ? 'name' : 'status';
  const closed = new Set((() => {
    try { const a = JSON.parse(stored(CLOSED_KEY) || '[]'); return Array.isArray(a) ? a.filter((g) => GROUPS.indexOf(g) >= 0) : []; } catch (e) { return []; }
  })());
  const list = {
    get by() { return order; },
    closed: closed,
    onOrder(by) { order = by === 'name' ? 'name' : 'status'; store(ORDER_KEY, order); emit(); },
    onToggle(g) {
      if (closed.has(g)) closed.delete(g); else closed.add(g);
      store(CLOSED_KEY, JSON.stringify([...closed]));
      emit();
    },
  };

  const total = () => { let n = 0; unread.forEach((c) => { n += c; }); return n; };
  const state = () => ({ on: !!(started && last && last.enabled), unread: total() });
  function emit() {
    const s = state();
    subs.slice().forEach((f) => { try { f(s); } catch (e) {} });
    views.forEach((v) => v.paint());
  }
  function call(url, body) {
    const f = typeof window.fetch === 'function' ? window.fetch : fetch;
    const opts = body ? { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' };
    let t = 0;
    const late = new Promise((r) => { t = setTimeout(() => r(null), READ_MS); });
    return Promise.race([f(url, opts).then((r) => (r.status > 501 && r.status < 505 ? null : r.json())).catch(() => null).then((v) => { clearTimeout(t); return v; }), late]);
  }
  function read() {
    if (flight) { again = true; return flight; }
    const want = views.size ? picked : '';
    const url = '/__termtether/chat' + (want ? '?with=' + encodeURIComponent(want) : '');
    flight = call(url).then((v) => {
      missed = !v;
      if (!v) return null;
      last = v.ok === true ? Object.assign({}, v, { threadFor: want }) : { ok: false, enabled: !!(last && last.enabled) };
      if (last.ok && !last.enabled) return call('/__termtether/social').then((s) => { if (!s) missed = true; else if (s.state) socialOff = s.state !== 'on'; });
      socialOff = false;
      return null;
    }).then(() => {
      flight = null;
      emit();
      if (again) { again = false; read(); }
    });
    return flight;
  }
  function soon() {
    if (soonT) return;
    soonT = setTimeout(() => { soonT = null; read(); }, SOON_MS);
  }
  const loginOf = (id) => {
    const c = last && Array.isArray(last.contacts) ? last.contacts.find((x) => x && String(x.id) === id) : null;
    return c && c.login ? T().plain(c.login) : '';
  };
  function css() {
    if (document.getElementById('ttchatcss')) return;
    const st = document.createElement('style');
    st.id = 'ttchatcss';
    st.textContent = CHAT_CSS;
    document.head.appendChild(st);
  }
  function hideNote() {
    clearTimeout(noteT);
    noteT = null;
    if (note && note.parentNode) note.parentNode.removeChild(note);
  }
  function notice(from) {
    if (!document.body) return;
    css();
    if (!note) {
      note = document.createElement('button');
      note.type = 'button';
      note.id = 'ttchatnote';
      note.setAttribute('role', 'status');
      note.setAttribute('aria-live', 'polite');
      note.addEventListener('click', () => { const f = note.getAttribute('data-tt-from'); hideNote(); open(f); });
    }
    const who = loginOf(from);
    note.setAttribute('data-tt-from', from);
    note.textContent = (who ? 'New message from ' + who : 'New chat message') + '. Open';
    if (!note.parentNode) document.body.appendChild(note);
    clearTimeout(noteT);
    noteT = setTimeout(hideNote, NOTE_MS);
  }
  function push(d) {
    if (!started || !d) return;
    const kind = d.type === 'chat' ? d.what : d.what === 'chat' ? d.kind : d.type === 'social' ? 'switch' : '';
    if (kind !== 'message') { if (kind) soon(); return; }
    const id = typeof d.id === 'string' ? d.id : '', from = d.from > 0 ? String(d.from) : '';
    if (!id || !from || seen.indexOf(id) >= 0) return;
    seen.push(id);
    if (seen.length > SEEN_MAX) seen.shift();
    if (!(picked === from && [...views].some((v) => v.shown()))) {
      unread.set(from, (unread.get(from) || 0) + 1);
      notice(from);
      emit();
    }
    soon();
  }
  function pick(id) {
    if (id) picked = String(id);
    if (picked) unread.delete(picked);
  }
  function open(id) {
    if (id && String(id) !== picked) draft = '';
    pick(id);
    actionNote = '';
    const M = window.__ttShellModel;
    const o = (M && M.deskMode(window) ? openers.desk : openers.phone) || openers.desk || openers.phone;
    if (o && o.open) o.open();
    emit();
    read();
  }
  function openTrust() {
    const M = window.__ttShellModel;
    const o = (M && M.deskMode(window) ? openers.desk : openers.phone) || openers.desk || openers.phone;
    if (!o || !o.settings) return;
    o.settings();
    let n = 0;
    const tryOpen = () => {
      if (typeof window.__ttOpenSettingsSection === 'function') { window.__ttOpenSettingsSection('collaboration'); return; }
      if (++n < SECTION_TRIES) setTimeout(tryOpen, 100);
    };
    tryOpen();
  }
  function start() {
    if (started) return;
    started = true;
    try {
      const mb = window.__ttMultibox;
      if (mb && mb.listenEvents) mb.listenEvents((ev) => { if (ev && ev.what === 'chat') push(ev); });
    } catch (e) {}
    const R = window.__ttShellRetry;
    if (R) link = R.watch(null, (kind, was, text) => {
      if (kind === 'up') { if (was && (missed || flight)) read(); } else if (missed) views.forEach((v) => { if (!R.retext(v.body, text)) v.paint(); });
    });
    read();
  }
  function attach(api, where, how) {
    openers[where] = how;
    const go = () => { if (api && typeof api.isOwner === 'function' && api.isOwner()) start(); };
    if (api && typeof api.onRole === 'function') api.onRole(go);
    go();
  }
  function subscribe(f) {
    subs.push(f);
    try { f(state()); } catch (e) {}
    return () => { const i = subs.indexOf(f); if (i >= 0) subs.splice(i, 1); };
  }

  function turnOn() {
    call('/__termtether/settings', { key: 'chat.enabled', value: true }).then((r) => {
      const offSocial = r && r.ok === false && (r.error === 'social-off' || r.reason === 'social-off');
      if (offSocial) socialOff = true;
      actionNote = r && r.ok !== false ? '' : (offSocial ? '' : 'Could not turn on chat.');
      if (r && r.ok !== false && window.__ttChatPresence) window.__ttChatPresence.kick();
      read();
    });
  }
  function send(id, text) {
    call('/__termtether/chat', { op: 'send', to: id, text: text }).then((r) => {
      if (r && r.ok === true) { draft = ''; actionNote = ''; } else {
        actionNote = r && r.reason === 'identity-link' ? 'Not sent: an identity link never adds anyone from inside TermTether. Send it by text, Signal or email.'
          : 'Not sent' + (r && r.reason ? ' (' + T().plain(r.reason) + ')' : '') + '. Nothing is queued.';
      }
      read();
    });
  }

  function mount(host, ctx) {
    const { h, iconBtn, clear } = D();
    host.setTitle('Chat');
    css();
    const body = h('div', { class: 'ttscroll ttchat', attrs: { tabindex: '-1' } });
    host.body.appendChild(body);
    host.acts.appendChild(iconBtn('refresh', 'Refresh', () => read()));
    const say = (text, part) => body.appendChild(h('div', { class: 'ttnote', text: text, attrs: part ? { 'data-tt-part': part } : {} }));
    const act = (text, part, fn) => body.appendChild(h('button', { class: 'ttlink', type: 'button', text: text, attrs: { 'data-tt-part': part }, on: { click: fn } }));
    const v = {
      body: body,
      shown: () => !!body.isConnected && (typeof body.getClientRects !== 'function' || body.getClientRects().length > 0),
      paint() {
        const a = document.activeElement;
        const in_ = a && a !== body && body.contains(a), typing = in_ && a.getAttribute('data-tt-part') === 'compose';
        const at = in_ && !typing ? ['data-tt-group', 'data-tt-order', 'data-tt-contact', 'data-tt-part'].map((k) => [k, a.getAttribute(k)]).find((x) => x[1]) : null;
        clear(body);
        const L = last, wait = missed && link ? link.text : '';
        if (wait) {
          body.appendChild(window.__ttShellRetry.note(wait));
          if (!L || L.ok !== true) return;
        }
        if (!L && !missed) { say('Loading chat…'); return; }
        if ((missed && !wait) || L.ok !== true) { say('Chat could not be read on this box. Check the connection, then tap ↻.', 'chat-error'); return; }
        if (!L.enabled) {
          if (socialOff) {
            say('Chat needs Social, which is off on this box. Turn on Social first, in Settings → Collaboration.', 'chat-off');
            act('Open Social settings', 'social', openTrust);
          } else {
            say('Chat is off on this box. Live messages with people you trust, while both of you have TermTether open.', 'chat-off');
            act('Turn on chat', 'chat', turnOn);
          }
          if (actionNote) say(actionNote, 'note');
          return;
        }
        if (!L.on) { say('Chat is starting on this box.', 'chat-state'); return; }
        if (actionNote) say(actionNote, 'note');
        T().paint(body, L.threadFor === picked ? L : Object.assign({}, L, { thread: undefined }), {
          picked: picked, unread: unread, draft: draft, list: list,
          onDraft: (t) => { draft = t; },
          onPick: (id) => { if (id !== picked) draft = ''; actionNote = ''; pick(id); emit(); read(); },
          onSend: send, onTrust: openTrust,
          cls: { btn: 'ttrow ttlink', send: 'ttlink', line: 'ttnote', input: 'ttchatin' },
        });
        if (at) { const b = Array.prototype.find.call(body.querySelectorAll('button'), (x) => x.getAttribute(at[0]) === at[1]); if (b) b.focus(); }
        if (typing) {
          const c = body.querySelector('[data-tt-part="compose"]');
          if (c && !c.disabled) { try { c.focus(); c.setSelectionRange(c.value.length, c.value.length); } catch (e) {} }
        }
      },
    };
    views.add(v);
    if (picked) unread.delete(picked);
    emit();
    read();
    return {
      unmount() { views.delete(v); },
      focus() {
        if (picked && unread.has(picked)) { unread.delete(picked); emit(); }
        try { body.focus(); } catch (e) {}
      },
      reload: () => read(),
      repaint: () => v.paint(),
    };
  }

  V.chat = { title: 'Chat', icon: 'chat', mount: mount };
  window.__ttChat = { attach: attach, subscribe: subscribe, push: push, open: open, refresh: () => { if (started) read(); }, state: state };
})();
