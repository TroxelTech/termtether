(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttChatThread) return;
  const PLAIN = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
  const HIDDEN = '[identity link hidden]';
  const INERT = 'Not a link here: identity links don\'t work inside TermTether. Ask them to send it another way, or scan their code.';
  function plain(value) {
    const s = String(value == null ? '' : value);
    if (PLAIN.test(s)) return s;
    let out = '"';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i], c = s.charCodeAt(i);
      if (ch === '"' || ch === '\\') out += '\\' + ch;
      else if (c >= 0x20 && c <= 0x7e) out += ch;
      else out += '\\u' + c.toString(16).padStart(4, '0');
    }
    return out + '"';
  }
  const OFFLINE = 'They are offline: they need TermTether open with Chat on, and to trust you back. Chat is live only, so nothing is queued.';
  const stateOf = (c) => (c.state === 'active' || c.state === 'away' ? c.state : 'offline');
  const GROUPS = ['active', 'away', 'offline'];
  const WORD = { active: 'online', away: 'away', offline: 'offline' };
  const SECTION = { active: 'Online', away: 'Away', offline: 'Offline' };
  let seq = 0;
  function stateLine(v) {
    if (!v || !v.presence) return '';
    if (v.presence === 'offline') return 'You show offline: no open page of yours has reported to this box yet.';
    const you = 'You show ' + (v.shared === 'away' ? 'away' : 'online') + '.', n = Number(v.waiting) || 0;
    if (Array.isArray(v.contacts) && !v.contacts.length) return you;
    return you + ' Relay: ' + (n ? 'waiting for ' + n + (n === 1 ? ' contact' : ' contacts') + (v.slots === 'single' ? ' (single slots).' : '.') : 'not connected yet.');
  }
  const WHY = { relay: 'relay', slot: 'relay', webrtc: 'connection', hello: 'handshake', chain: 'identity check', frame: 'message check' };

  function paint(box, v, o) {
    const cls = o.cls || {};
    const el = (tag, c, text, part, parent) => {
      const e = document.createElement(tag);
      if (c) e.className = c;
      if (text != null) e.textContent = text;
      if (part) e.setAttribute('data-tt-part', part);
      (parent || box).appendChild(e);
      return e;
    };
    const line = (text, part, parent) => el('p', cls.line, text, part, parent);
    const btn = (text, part, fn, why, c) => {
      const b = el('button', c || cls.btn, text, part);
      b.type = 'button';
      b.disabled = !!why;
      if (why) b.title = why;
      else b.addEventListener('click', fn);
      return b;
    };
    if (v.relay && v.relay !== 'ok') line('The relay does not carry chat yet (' + plain(v.relay) + '). Messages cannot be sent.', 'chat-relay');
    else { const st = stateLine(v); if (st) line(st, 'chat-state'); }
    const contacts = Array.isArray(v.contacts) ? v.contacts : [];
    if (!contacts.length) {
      line('No one to chat with yet. Chat is with people you trust who also trust you.', 'chat-empty');
      if (o.onTrust) btn('Trust someone', 'trust', o.onTrust);
      return null;
    }
    let picked = null;
    const unreadOf = (c) => (o.unread && o.unread.get(String((c || {}).id))) || 0;
    const span = (c, text, parent) => el('span', c, text, '', parent);
    const row = (c0, parent) => {
      const c = c0 || {};
      const id = String(c.id), state = stateOf(c), n = unreadOf(c), name = plain(c.login || id);
      if (id === o.picked) picked = { id: id, state: state, login: c.login };
      const b = el('button', (cls.btn ? cls.btn + ' ' : '') + 'ttchatp', null, '', parent);
      b.type = 'button';
      b.addEventListener('click', () => o.onPick(id));
      span('ttname', name, b);
      span('ttchatsep', ' · ', b);
      const st = span('ttchatst', null, b);
      st.setAttribute('data-tt-state', state);
      span('ttchatdot', null, st).setAttribute('aria-hidden', 'true');
      span('', WORD[state], st);
      const why = state === 'offline' && WHY[c.why] ? 'last try failed: ' + WHY[c.why] : '';
      if (why) { span('ttchatsep', ' · ', b); span('ttchatwhy', why, b); }
      if (n) { span('ttchatsep', ' · ', b); span('ttchatnew', n + ' new', b); }
      b.setAttribute('aria-label', name + ', ' + WORD[state] + (why ? ', ' + why : '') + (n ? ', ' + n + ' new' : ''));
      b.setAttribute('data-tt-contact', id);
      b.setAttribute('data-tt-presence', state);
      if (id === o.picked) b.setAttribute('aria-current', 'true');
      if (n) b.setAttribute('data-tt-unread', String(n));
    };
    const L = o.list;
    if (!L) contacts.forEach((c) => row(c));
    else {
      const key = (c) => String((c && (c.login || c.id)) || '').toLowerCase();
      const sorted = contacts.slice().sort((a, b) => key(a).localeCompare(key(b)) || String((a || {}).id).localeCompare(String((b || {}).id)));
      const by = L.by === 'name' ? 'name' : 'status';
      const bar = el('div', 'ttchatorder', null, 'chat-order');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Sort people');
      [['status', 'By status'], ['name', 'A–Z']].forEach(([k, label]) => {
        const b = el('button', 'ttchatob', label, '', bar);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(by === k));
        b.setAttribute('data-tt-order', k);
        b.addEventListener('click', () => { if (by !== k && L.onOrder) L.onOrder(k); });
      });
      if (by === 'name') sorted.forEach((c) => row(c));
      else {
        GROUPS.forEach((g) => {
          const people = sorted.filter((c) => stateOf(c || {}) === g);
          if (!people.length) return;
          const open = !(L.closed && L.closed.has(g));
          const head = el('button', 'ttchatgrp', null, 'chat-group');
          head.type = 'button';
          head.setAttribute('data-tt-group', g);
          head.setAttribute('aria-expanded', String(open));
          span('ttchatchev', null, head).setAttribute('aria-hidden', 'true');
          span('ttname', SECTION[g] + ' (' + people.length + ')', head);
          const n = people.reduce((t, c) => t + unreadOf(c), 0);
          const late = n && !open;
          if (late) { span('ttchatsep', ' · ', head); span('ttchatnew', n + ' new', head); }
          head.setAttribute('aria-label', SECTION[g] + ' (' + people.length + ')' + (late ? ', ' + n + ' new' : ''));
          head.addEventListener('click', () => { if (L.onToggle) L.onToggle(g); });
          const list = el('div', 'ttchatgrpl');
          list.id = 'ttchatg' + (++seq);
          list.setAttribute('role', 'group');
          list.setAttribute('aria-label', SECTION[g]);
          list.hidden = !open;
          head.setAttribute('aria-controls', list.id);
          people.forEach((c) => row(c, list));
        });
      }
    }
    if (!picked) return null;
    const thread = el('div', 'ttsocthread');
    thread.setAttribute('data-tt-thread', picked.id);
    const t = v.thread;
    const msgs = t && t.ok && Array.isArray(t.messages) ? t.messages : [];
    if (!t) line('Loading…', 'loading', thread);
    else if (t.ok === false) line('This conversation could not be read (' + plain(t.reason) + ').', '', thread);
    else if (!msgs.length) line('No messages yet.', '', thread);
    msgs.forEach((m0) => {
      const m = m0 || {};
      const who = m.mine ? 'You' : plain(picked.login || picked.id);
      const mark = m.mine ? (m.state === 'delivered' ? ' (delivered)' : ' (sent)') : '';
      const p = line(null, m.mine ? 'mine' : 'theirs', thread);
      (who + ': ' + String(m.text == null ? '' : m.text) + mark).split(HIDDEN).forEach((s, i) => {
        if (i) {
          const n = el('span', 'ttchatinert', null, 'link-hidden', p);
          el('s', '', 'identity link', '', n);
          n.appendChild(document.createTextNode(' ' + INERT));
        }
        p.appendChild(document.createTextNode(s));
      });
    });
    const offline = picked.state === 'offline';
    const input = el('input', cls.input, null, 'compose');
    input.setAttribute('aria-label', 'Message to ' + plain(picked.login || picked.id));
    input.autocomplete = 'off';
    input.value = o.draft || '';
    input.disabled = offline;
    if (offline) input.title = OFFLINE;
    if (o.onDraft) input.addEventListener('input', () => o.onDraft(input.value));
    const send = () => {
      const text = String(input.value || '');
      if (text.trim()) o.onSend(picked.id, text);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } });
    btn('Send', 'send', send, offline ? OFFLINE : '', cls.send);
    if (offline) {
      line(OFFLINE, 'why');
      if (o.onTrust) btn('Check who you trust', 'trust', o.onTrust);
    }
    return picked;
  }

  window.__ttChatThread = { paint: paint, plain: plain, OFFLINE: OFFLINE, WORD: WORD };
})();
