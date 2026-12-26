(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__ttSettingsView) return;
  const SOCIAL_RESET = 'This box cannot reset your identity. Use Recover my identity on the web dashboard.';
  const SOCIAL_RECOVER_URL = /^https:\/\/[a-z0-9.-]+\/dashboard\/identity$/;
  const showSocialText = (value) => window.__ttChatThread.plain(value);
  function socialFetch(url, opts) {
    const f = (typeof window.fetch === 'function') ? window.fetch : fetch;
    return f(url, opts);
  }
  function socialPost(body) {
    return socialPostPath('/__termtether/social', body);
  }
  function socialPostPath(url, body) {
    return socialFetch(url, {
      method: 'POST', cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => r.json().then((d) => {
      if (r.status === 503 && d && d.error === 'unreachable') return { ok: false, miss: 'link' };
      if (!d || typeof d !== 'object') return { ok: false, miss: 'reply', http: r.status };
      return r.status >= 400 ? Object.assign({}, d, { ok: false, http: r.status }) : d;
    }, () => ({ ok: false, miss: 'reply', http: r.status })), (e) => ({ ok: false, miss: 'no-answer', detail: e && e.message }));
  }
  const socialClip = (v) => String(v == null ? '' : v).replace(/[^ -~]/g, '').slice(0, 120);
  function socialMissText(r) {
    if (r.miss === 'link') return 'Could not reach this box: this page has no working link to it right now, so the box did not get the request.';
    if (r.miss === 'no-answer') {
      const d = socialClip(r.detail);
      return /timeout|timed out/i.test(d)
        ? 'This box did not answer in time (' + d + '). Open Social again to see whether it changed.'
        : 'Could not reach this box' + (d ? ' (' + d + ')' : '') + '. Open Social again to see whether it changed.';
    }
    if (r.http === 404) return 'This box\'s TermTether has no Social yet. Update it, then try again.';
    const err = typeof r.error === 'string' && r.error && r.error !== 'unreachable' ? ': ' + socialClip(r.error) : '';
    if (r.miss === 'reply') return 'This box sent back something that is not a Social answer' + (r.http ? ' (HTTP ' + r.http + ')' : '') + '.';
    return 'This box refused that (HTTP ' + r.http + err + ').';
  }
  let link = null;
  let socialMiss = false, chatMiss = false, chatAgain = null, chatDraft = '', chatGen = 0;
  const waitText = () => (link ? link.text : '');
  const boxJson = (r) => {
    if (r.status >= 400) return r.json().catch(() => null).then((d) => { throw Object.assign(new Error('http'), { http: r.status, body: d }); });
    return r.json();
  };
  let socialReadWhy = '';
  function socialReadText(e) {
    if (e && e.http) {
      const d = e.body && typeof e.body === 'object' ? e.body : {};
      if (e.http === 503 && d.error === 'unreachable') return 'Could not reach this box.';
      if (e.http === 404) return socialMissText({ http: 404 });
      const err = typeof d.error === 'string' && d.error ? ': ' + socialClip(d.error) : '';
      return 'This box did not give its Social state (HTTP ' + e.http + err + ').';
    }
    if (e instanceof SyntaxError) return 'This box sent back something that is not a Social answer.';
    return socialMissText({ miss: 'no-answer', detail: e && e.message });
  }
  let socialCache = null;
  let chatWith = '';
  let chatCache = null;
  let socialFlight = null;
  let socialGen = 0;
  let socialShown = false;
  let socialFill = null;
  let socialEs = null;
  let socialBusy = false;
  const socialInFlight = new Set();
  function postOnce(key, url, body) {
    socialInFlight.add(key);
    return socialPostPath(url, body).then((r) => { socialInFlight.delete(key); return r; });
  }
  let socialActionNote = '';
  let settingsApi = null;
  const socialOpen = new Set();
  let trustDraft = '';
  let trustPreview = null;
  let trustNote = '';
  let addTab = 'link';
  let myCode = null;
  let myLink = null;
  let linkDraft = '';
  let linkCard = null;
  let linkNote = null;
  const TRUST_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
  function trustLoginProblem(login) {
    if (!login) return 'Type a GitHub login first.';
    if (login.indexOf('@') >= 0) return 'Trust works by GitHub login, not email. Type their GitHub login, the name in github.com/<login>.';
    if (!TRUST_LOGIN_RE.test(login)) return 'That is not a GitHub login. A login has only letters, numbers and dashes.';
    return '';
  }
  let socialCli = 'termtether';
  let socialSw = null;
  let socialToggle = null;
  const SOCIAL_WAIT = 'Waiting for approval from any of your boxes that already have Social on. Approve it on any one of them, and check that box shows these words.';
  const SOCIAL_CODE = 'After you approve, that box shows a 6-digit code on this box\'s card. Type it here. Type only a code shown in Social on one of your own boxes, never one from a notification, an email or a website.';
  let socialCodeDraft = '';
  const CODE_RE = /^[0-9]{3} [0-9]{3}$/;
  const SYNC_DESC = 'Links this box to your other boxes that have box sync on. It carries only the items you turn on below.';
  const SYNC_ITEMS = [
    {
      key: 'sync.people', field: 'syncPeople', label: 'Trusted people',
      desc: 'Off: trusts and untrusts made on your other boxes don\'t reach this one.',
      tip: 'Syncs the people you trust and block. On: they are kept the same on this box and your other boxes '
        + 'that have Trusted people on. Off: trusts and untrusts made on your other boxes don\'t reach this one, '
        + 'and this box\'s own stay here.',
    },
    {
      key: 'sync.forwards', field: 'syncForwards', label: 'HTTP forwarding rules',
      desc: 'Off: forwarding rules added on your other boxes don\'t reach this one.',
      tip: 'Syncs which HTTP forwards exist: the target (a port on the box, or host:port), its name, its path and '
        + 'HTTP or HTTPS. Each box forwards its OWN port, or reaches the host itself, and makes its own links. '
        + 'Links, shared links, sign-ins and trusted certificates are never synced. On: rules added or removed on '
        + 'your other boxes that have this on are added or removed here too, and you get a notice. Off: nothing '
        + 'is sent or taken, and this box\'s rules stay as they are.',
    },
  ];
  function socialFailureText(result, cliName) {
    const r = result && typeof result === 'object' ? result : {};
    const reason = typeof r.reason === 'string' ? r.reason : '';
    const cli = typeof cliName === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(cliName) ? cliName : 'termtether';
    if (typeof r.error === 'string' && /\s/.test(r.error)) return r.error;
    const http = Number.isInteger(r.status) && r.status > 0 ? ' (HTTP ' + r.status + ')' : '';
    const rule = typeof r.rule === 'string' && r.rule ? ' (' + r.rule + ')' : '';
    if (reason.indexOf('invalid:') === 0) {
      const name = reason.slice('invalid:'.length) || 'rejected';
      return name === 'github-id'
        ? 'The GitHub account linked on this box is not the owner of this handle.'
        : 'The signal host rejected the chain (' + name + ').';
    }
    switch (reason) {
      case 'github-id':
        return 'Link this box to GitHub first: `' + cli + ' owner link`.';
      case 'no-key':
        return 'This box has no identity key yet, so Social cannot sign.';
      case 'untrusted':
        return 'This box will not read its Social files. They must be owned by you and not writable by anyone else.';
      case 'verify':
        return 'This box could not check the chain' + rule + '.';
      case 'empty':
        return 'The account has no chain, and this box is holding its old copy. If you reset your identity from the dashboard, choose Start the new identity on this box on the box you picked there, then join it from your other boxes.';
      case 'chain-reset':
        return 'Your identity was reset on another box. Leave the old identity and join the new one.';
      case 'chain-rollback':
        return 'The copy is shorter than the sequence you pinned.';
      case 'chain-fork':
        return 'The copy diverges from the entry you pinned.';
      case 'sign':
        return 'This box could not sign that Social action.';
      case 'append':
        return 'Could not write the chain entry' + http + '.';
      case 'exists':
        return 'This account already has a chain. Open Social again.';
      case 'reserved':
        return 'Your new identity is reserved for another of your boxes. Start it there, then join it from here, or recover again from the dashboard.';
      case 'backup':
        return 'This box could not back up its old Social copy, so it did not start a new identity.';
      case 'join':
        return 'Could not send the join request' + http + '.';
      case 'in-chain':
        return 'This box is already in the identity.';
      case 'code': {
        const left = Number.isInteger(r.left) && r.left > 0 ? r.left : 0;
        return 'That code does not match. ' + (left === 1 ? '1 try' : left + ' tries') + ' left. Type the code your other box shows on this box\'s card.';
      }
      case 'code-format':
        return 'Type the 6-digit code your other box shows.';
      case 'code-start-over':
        return 'The code did not match 3 times, so this box cancelled its request. If one of your boxes showed that code, turn Social on again to start over. If none of your boxes shows this box, the identity this box was given may not be yours.';
      case 'other-identity':
        return 'That request is for a different identity. Don\'t approve it, and don\'t type any code from it.';
      case 'no-join':
        return 'This box is not waiting for a join code.';
      case 'join-code':
        return 'This box could not find its join request in the identity. Turn Social off and on again.';
      case 'too-many':
        return 'Too many boxes are waiting to join. Deny one, then try again.';
      case 'not-extension':
        return 'The chain entry did not extend the account chain.';
      case 'no-request':
        return 'There is no pending request for that box.';
      case 'fp':
        return 'That fingerprint is not valid.';
      case 'signer':
        return 'This box is not a signer on the identity, so it cannot do that.';
      case 'deny':
        return 'Could not cancel that request' + http + '.';
      case 'no-reset':
        return 'This box is not holding a reset identity.';
      case 'network':
        return 'Could not reach the signal host.';
      case 'http':
        return 'The signal host refused the call' + http + '.';
      case 'no-host':
        return 'This box has no signal host configured.';
      case 'no-cred':
        return 'This box has no device credential.';
      case 'no-handle':
        return 'This box has no handle configured.';
      case 'owner-login':
        return SOCIAL_RESET;
      case 'revoked':
        return 'This box was removed from the identity.';
      case 'replaced':
        return 'This box is no longer in the identity.';
      case 'not-active':
        return 'That box is not in the identity.';
      case 'not-yours':
        return 'This identity isn\'t verified as yours.';
      case 'github-wait':
        return 'Can\'t reach GitHub to confirm this identity is yours.';
      case 'no-store':
        return 'This box could not update its trust store.';
      case 'not-flagged':
        return 'That trust is not waiting for review.';
      case 'partial':
        return 'Removed on this box, but the tombstone did not land. The trust stays flagged. Remove again to finish.';
      case 'handle':
        return 'No pending request for that handle. Pass the box fingerprint to remove a box already on the chain.';
      case 'social':
        return 'Social could not complete that action.';
      case 'social-off':
        return 'Turn on Social first.';
      case 'not-a-link':
        return 'That isn\'t an identity link. Paste the whole link the person sent you.';
      case 'link-malformed':
        return 'That link is cut off or changed. Ask them to send it again.';
      case 'link-own':
        return 'That is your own link. Send it to the person you want to add.';
      case 'link-already':
        return 'Already in People.';
      case 'link-blocked':
        return 'You blocked this person. Unblock them first if you want to add them.';
      case 'link-changed':
        return 'That is not the link you checked. Paste it again.';
      case 'link-kind':
        return 'Ask for a code or a link.';
      case 'link-name':
        return 'That name can\'t go in a link. Use up to 64 letters, numbers, spaces or punctuation.';
      case 'no-site':
        return 'This box doesn\'t know its TermTether site, so it can\'t make a link.';
      case 'not-confirmed':
        return 'Confirm that GitHub login before trusting the account.';
      case 'login':
        return 'That is not a GitHub login. Trust works by GitHub login, not email.';
      case 'not-trusted':
        return 'That account is not trusted on this box.';
      case 'not-person':
        return 'That GitHub account is not a person.';
      case 'own':
        return 'That is this box\'s own GitHub account.';
      case 'not-found':
        return 'GitHub has no account with that login.';
      case 'rate-limited':
        return 'GitHub is rate-limiting this box. Try again in a few minutes.';
      case 'unreachable':
        return 'GitHub could not be reached.';
      case 'malformed':
        return 'GitHub returned an answer this box cannot use.';
      case 'trust':
        return 'Social could not update that trust.';
      default:
        if (reason) return 'Social could not do that (' + reason + ')' + http + '.';
        return http ? 'Social could not do that' + http + '.' : 'Social could not do that.';
    }
  }
  function socialFailText(result, fallback) {
    if (!result) return fallback || 'Could not reach this box.';
    if (result.miss) return socialMissText(result);
    const sentence = typeof result.error === 'string' && /\s/.test(result.error);
    if (result.http && (result.http === 404 || (!result.reason && !sentence))) return socialMissText(result);
    return socialFailureText(result, socialCli);
  }
  let socialHelp = null;
  function enableHelp(result, note) {
    const r = result || {};
    if (!r.miss && typeof r.reason === 'string' && r.reason && r.reason !== 'social') return null;
    const bits = ['action: turn Social on', 'page: ' + (window.__TT_SIGNAL_HOST ? 'hosted' : 'box')];
    if (r.miss) bits.push('failed: ' + socialClip(r.miss));
    for (const k of ['http', 'code', 'reason', 'error', 'detail', 'status']) {
      if (r[k] != null && r[k] !== '') bits.push(k + ': ' + socialClip(r[k]));
    }
    if (waitText()) bits.push('link: ' + socialClip(waitText()));
    return {
      note,
      details: 'Turning on Social from Settings failed: ' + note + '\n\nDetails: ' + bits.join('; ') + '\n',
    };
  }
  function watchSocialPush() {
    if (socialEs || !window.EventSource || window.__TT_SIGNAL_HOST) return;
    try {
      socialEs = new window.EventSource('/__termtether/events');
      socialEs.onmessage = function (e) {
        var d;
        try { d = JSON.parse(e.data); } catch (err) { return; }
        if (!d || d.type !== 'social' || socialBusy || !socialFill) return;
        socialFill(true);
      };
    } catch (err) { socialEs = null; }
  }
  function loadSocial(force) {
    if (!force && socialCache && (!socialMiss || waitText())) return Promise.resolve(socialCache);
    if (!force && socialFlight) return socialFlight;
    const gen = ++socialGen;
    const run = socialFetch('/__termtether/social', { cache: 'no-store' }).then(boxJson).then((view) => {
      if (view && (view.state === 'on' || view.state === 'pending')) {
        return socialFetch('/__termtether/social?refresh=1', { cache: 'no-store' }).then(boxJson);
      }
      return view;
    }).then((view) => {
      if (gen === socialGen) { socialCache = view || null; socialMiss = false; socialReadWhy = ''; }
      if (socialFlight === run) socialFlight = null;
      return gen === socialGen ? socialCache : (view || null);
    }).catch((e) => {
      if (socialFlight === run) socialFlight = null;
      if (gen === socialGen) { socialMiss = true; socialReadWhy = socialReadText(e); }
      return waitText() ? socialCache : null;
    });
    socialFlight = run;
    return run;
  }
  function holdText(hold) {
    if (hold === 'chain-rollback') return 'The copy is shorter than the sequence you pinned.';
    if (hold === 'chain-fork') return 'The copy diverges from the entry you pinned.';
    if (hold === 'empty') return 'The account has no chain, and this box is holding its old copy. If you reset your identity from the dashboard, start the new identity on the box you picked there. Your other boxes join it once it has started.';
    if (hold === 'verify') return 'This box\'s copy of the chain could not be checked.';
    return 'This box is holding its copy of the chain.';
  }
  function socialPane(row) {
    if (!row || !row.parentNode) return;
    const opening = !socialShown;
    socialShown = true;
    if (opening) {
      socialOpen.clear(); socialActionNote = ''; trustDraft = ''; trustPreview = null; trustNote = '';
      myCode = null; myLink = null; linkDraft = ''; linkCard = null; linkNote = null;
    }
    const host = document.createElement('div');
    host.className = 'ttsocial';
    row.parentNode.appendChild(host);
    const add = (text) => {
      const p = document.createElement('p');
      p.className = 'ttsetd';
      p.textContent = text;
      host.appendChild(p);
    };
    const button = (text, fn, why, parent) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ttsetact';
      b.textContent = text;
      if (why) { b.disabled = true; b.title = why; }
      else b.addEventListener('click', fn);
      (parent || host).appendChild(b);
      return b;
    };
    const expired = (view) => {
      const mine = (view.pending || []).find((p) => p && p.fp === view.self);
      if (!mine) return true;
      const n = typeof mine.expires === 'number' ? mine.expires : Date.parse(mine.expires);
      return Number.isFinite(n) && n <= Date.now();
    };
    const heading = (text) => {
      const p = document.createElement('p');
      p.className = 'ttsoch';
      p.textContent = text;
      host.appendChild(p);
    };
    const reasonLine = (off) => {
      if (!off) return;
      const p = document.createElement('p');
      p.className = 'ttsetd';
      p.setAttribute('data-tt-reason', 'social');
      p.textContent = 'Turn on Social first';
      host.appendChild(p);
    };
    const gateButton = (text, fn, off, part, opts) => {
      const extra = opts || {};
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ttsetact';
      b.textContent = text;
      if (part) b.setAttribute('data-tt-part', part);
      if (extra.perm) b.setAttribute('data-tt-perm', extra.perm);
      const why = extra.why || (off ? 'Turn on Social first' : '');
      b.disabled = !!why;
      if (why) b.title = why;
      else b.addEventListener('click', fn);
      (extra.parent || host).appendChild(b);
      return b;
    };
    const recoverLink = (view, parent) => {
      const url = view && view.reset && typeof view.reset.url === 'string' ? view.reset.url : '';
      if (!SOCIAL_RECOVER_URL.test(url)) return;
      const a = document.createElement('a');
      a.setAttribute('href', url);
      a.setAttribute('rel', 'noopener noreferrer');
      a.setAttribute('target', '_blank');
      a.setAttribute('data-tt-part', 'recover');
      a.textContent = 'Recover my identity';
      (parent || host).appendChild(a);
    };
    const profileLink = (url, parent) => {
      if (!/^https:\/\/github\.com\/[A-Za-z0-9-]+$/.test(url)) return;
      const a = document.createElement('a');
      a.setAttribute('href', url);
      a.setAttribute('rel', 'noopener noreferrer');
      a.setAttribute('target', '_blank');
      a.textContent = url;
      (parent || host).appendChild(a);
    };
    function repaintSocial(force) {
      if (socialFill) socialFill(force);
    }
    function paintPreview(result) {
      const box = document.createElement('div');
      box.className = 'ttsocprev';
      const login = result && typeof result.login === 'string' ? result.login : '';
      const profile = result && typeof result.profile === 'string' ? result.profile : '';
      const who = document.createElement('div');
      who.className = 'ttsocprevwho';
      const whoLine = (text) => {
        const el = document.createElement('div');
        el.textContent = text;
        return who.appendChild(el);
      };
      whoLine('GitHub: @' + showSocialText(login));
      whoLine('ID: ' + showSocialText(result && result.id != null ? result.id : ''));
      if (result && typeof result.name === 'string' && result.name) whoLine('Name: ' + showSocialText(result.name));
      if (/^https:\/\/github\.com\/[A-Za-z0-9-]+$/.test(profile)) {
        const a = document.createElement('a');
        a.setAttribute('href', profile);
        a.setAttribute('rel', 'noopener noreferrer');
        a.setAttribute('target', '_blank');
        a.textContent = profile;
        whoLine('').appendChild(a);
      }
      box.appendChild(who);
      const advice = result && Array.isArray(result.advice) ? result.advice : [];
      for (let i = 0; i < advice.length; i++) {
        const p = document.createElement('p');
        p.className = 'ttsetd';
        p.textContent = String(advice[i]);
        box.appendChild(p);
      }
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'ttsetact';
      confirm.setAttribute('data-tt-part', 'confirm');
      confirm.textContent = 'Confirm';
      if (socialInFlight.has('trust-confirm')) { confirm.disabled = true; confirm.title = 'Trusting…'; }
      else confirm.addEventListener('click', () => {
        if (socialInFlight.has('trust-confirm')) return;
        trustNote = '';
        postOnce('trust-confirm', '/__termtether/social', { op: 'person-trust', login: login, confirm: login }).then((r) => {
          if (!r || r.ok !== true) {
            trustNote = socialFailText(r, 'Could not update that trust.');
            repaintSocial(false);
            return;
          }
          trustPreview = null;
          trustDraft = '';
          socialActionNote = '';
          repaintSocial(true);
        });
        repaintSocial(false);
      });
      box.appendChild(confirm);
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'ttsetact';
      dismiss.setAttribute('data-tt-part', 'dismiss');
      dismiss.textContent = 'Dismiss';
      dismiss.addEventListener('click', () => { trustPreview = null; trustNote = ''; repaintSocial(false); });
      box.appendChild(dismiss);
      host.appendChild(box);
    }
    function paintPeople(view, off, part) {
      const people = view && Array.isArray(view.people) ? view.people : [];
      const confirmPost = (msg, body) => {
        const ask = (typeof window.__ttSocialConfirm === 'function') ? window.__ttSocialConfirm : window.confirm;
        socialBusy = true;
        var allow = false;
        try { allow = typeof ask === 'function' && ask(msg); }
        finally { socialBusy = false; }
        if (!allow) return;
        socialPost(body).then(showActionResult);
      };
      const byLink = view && Array.isArray(view.chainPeople) ? view.chainPeople : [];
      if (part !== 'add' && !people.length && !byLink.length) add('No people yet.');
      for (let i = 0; part !== 'add' && i < people.length; i++) {
        const person = people[i] || {};
        const login = typeof person.login === 'string' ? person.login : '';
        const id = person.id != null ? String(person.id) : '';
        const row = node('div', 'ttsocperson', '', host);
        if (id) row.setAttribute('data-tt-person', id);
        const top = node('div', 'ttsocboxtop', '', row);
        node('span', 'ttsocname', showSocialText(login), top);
        if (id) node('span', 'ttsocid', 'id ' + showSocialText(id), top);
        if (typeof person.profile === 'string') profileLink(person.profile, node('div', 'ttsoclink', '', row));
        node('p', 'ttsetd', person.connected ? 'Identity checked. Any of their boxes can answer.'
          : 'Not connected yet. TermTether checks their identity the first time one of their boxes connects.', row);
        const perm = node('div', 'ttsocperm', '', row);
        const collabWhy = off ? 'Turn on Social first' : ((view && view.collab) ? '' : 'Turn collaboration on first');
        const who = showSocialText(login || id);
        const collab = gateButton('Collaborate: on', () => {
          confirmPost('Turn collaboration off for ' + who + '? This removes the trust.', { op: 'person-untrust', person: id, confirm: true });
        }, !!collabWhy, 'person-collab', { why: collabWhy, parent: perm, perm: 'collab' });
        collab.setAttribute('aria-label', 'Collaborate with ' + who);
        collab.setAttribute('aria-pressed', 'true');
        gateButton('Untrust', () => {
          confirmPost('Untrust ' + who + '? Their boxes stop being trusted on this box.', { op: 'person-untrust', person: id, confirm: true });
        }, off, 'untrust', { parent: perm }).setAttribute('aria-label', 'Untrust ' + who);
      }
      if (part !== 'add') return;
      const input = document.createElement('input');
      input.className = 'ttsetq';
      input.setAttribute('aria-label', 'GitHub login');
      input.setAttribute('placeholder', 'GitHub login (e.g. octocat)');
      input.autocomplete = 'off';
      input.disabled = !!off;
      if (off) input.title = 'Turn on Social first';
      input.value = trustDraft;
      input.addEventListener('input', () => { trustDraft = String(input.value || ''); });
      host.appendChild(input);
      const looking = socialInFlight.has('trust');
      const trustBtn = gateButton(looking ? 'Looking up…' : 'Trust someone', () => {
        if (socialInFlight.has('trust')) return;
        trustDraft = String(input.value || '');
        const login = trustDraft.trim().replace(/^@/, '');
        const problem = trustLoginProblem(login);
        trustPreview = null;
        trustNote = problem;
        if (problem) { repaintSocial(false); return; }
        trustBtn.disabled = true;
        trustBtn.textContent = 'Looking up…';
        postOnce('trust', '/__termtether/social', { op: 'person-lookup', login: login }).then((result) => {
          if (!result || result.ok === false) trustNote = socialFailText(result, 'Could not reach this box.');
          else trustPreview = result;
          repaintSocial(false);
        });
        repaintSocial(false);
      }, off, 'trust', { why: off ? '' : (looking ? 'Looking up…' : '') });
      input.addEventListener('keydown', (e) => {
        if (!e || e.key !== 'Enter') return;
        if (e.preventDefault) e.preventDefault();
        if (!trustBtn.disabled) trustBtn.click();
      });
      if (off) { trustPreview = null; return; }
      if (trustNote) {
        const p = document.createElement('p');
        p.className = 'ttsetd';
        p.setAttribute('data-tt-part', 'trust-note');
        p.setAttribute('role', 'status');
        p.textContent = trustNote;
        host.appendChild(p);
      }
      if (trustPreview) paintPreview(trustPreview);
    }
    function flipCollab(view) {
      flipSetting('collab', 'collab.enabled', !(view && view.collab), 'Could not change collaboration.');
    }
    function flipSync(view) {
      flipSetting('sync', 'sync.enabled', !(view && view.sync), 'Could not change box sync.');
    }
    function flipSetting(flight, key, value, fail) {
      postOnce(flight, '/__termtether/settings', { key: key, value: value }).then((result) => {
        let shown = result;
        if (result && result.ok === false && result.error === 'social-off') shown = { ok: false, reason: 'social-off' };
        socialActionNote = (!shown || shown.ok === false) ? socialFailText(shown, fail) : '';
        reload(true);
      });
    }
    function askFirst(msg) {
      const ask = (typeof window.__ttSocialConfirm === 'function') ? window.__ttSocialConfirm : window.confirm;
      socialBusy = true;
      var allow = false;
      try { allow = typeof ask === 'function' && ask(msg); }
      finally { socialBusy = false; }
      return !!allow;
    }
    function removeText(who, self) {
      return 'Remove ' + who + ' from your identity? This can\'t be undone. Your boxes and your contacts stop trusting its key. '
        + 'Afterwards, sign out that handle\'s devices, revoke its device credential, and delete its GitHub key gist. This box shows you how.'
        + (self ? ' This box leaves the identity, and Sync and Collaboration turn off.' : '');
    }
    function removeBox(fp, who, self) {
      if (!askFirst(removeText(who, self))) return false;
      postOnce(self ? 'switch' : 'remove:' + fp, '/__termtether/social', { op: 'remove', fp: fp }).then((result) => {
        const review = result && result.ok !== false && Array.isArray(result.review) ? result.review : [];
        if (review.length) {
          socialActionNote = '';
          host.textContent = '';
          add(who + ' had written these trusts');
          review.forEach((person) => {
            const rawId = String(person.key != null ? person.key : person.githubId);
            add(showSocialText(person.login) + (person.githubId != null ? '  ' + showSocialText(String(person.githubId)) : '') + ' ');
            button('Keep', () => { socialPost({ op: 'trust-keep', fp: fp, githubId: rawId }).then(showTrustResult); });
            button('Remove', () => { socialPost({ op: 'trust-remove', fp: fp, githubId: rawId }).then(showTrustResult); });
          });
          button('Keep all', () => { socialPost({ op: 'trust-keep-all', fp: fp }).then(showTrustResult); });
          button('Remove all', () => { socialPost({ op: 'trust-remove-all', fp: fp }).then(showTrustResult); });
          if (result.infra) add(result.infra);
          return;
        }
        if (!result || result.ok === false) socialActionNote = socialFailText(result, 'Could not remove that box.');
        else socialActionNote = result.infra || '';
        reload(true);
      });
      return true;
    }
    const ONLY_BOX = 'This is the only box in your identity. To start over, use Recover my identity on the web dashboard';
    function onlyBoxText(view) {
      const url = view && view.reset && typeof view.reset.url === 'string' ? view.reset.url : '';
      return ONLY_BOX + (SOCIAL_RECOVER_URL.test(url) ? ': ' + url : '.');
    }
    function onlyBox(view) {
      const boxes = view && Array.isArray(view.boxes) ? view.boxes : [];
      return !boxes.some((box) => box && box.fp && !box.self && box.fp !== view.self);
    }
    function socialOff(view) {
      const who = 'this box' + (view.words ? ' (' + String(view.words) + ')' : '');
      return removeBox(view.self, who, true);
    }
    function paintSwitch(view) {
      const sw = socialSw;
      socialToggle = null;
      if (!sw || typeof sw.set !== 'function') return;
      const btn = sw.control || sw;
      const state = view && view.state;
      const hold = view && view.hold;
      let why = '';
      let chip = '';
      if (!view) why = waitText() || socialReadWhy || 'Could not reach this box.';
      else if (hold) { why = 'Social is on hold on this box. See below.'; chip = 'On hold'; }
      else if (state === 'pending') chip = 'Waiting for approval';
      else if (state === 'on' && !view.self) why = 'This box\'s key could not be read.';
      else if (state === 'on' && onlyBox(view)) why = onlyBoxText(view);
      const put = (n) => {
        sw.set(n);
        const c = btn.querySelector && btn.querySelector('.c7togchip');
        if (c) c.textContent = chip;
      };
      const run = (fn) => {
        put({ pending: true });
        if (!fn()) put({ pending: false });
      };
      if (!why) {
        if (state === 'on') socialToggle = () => run(() => socialOff(view));
        else if (state === 'pending') {
          socialToggle = () => run(() => {
            if (!askFirst('Cancel this box\'s request to join?')) return false;
            postOnce('switch', '/__termtether/social', { op: 'cancel' }).then(showActionResult);
            return true;
          });
        } else socialToggle = () => run(() => { postOnce('switch', '/__termtether/social', { op: 'enable' }).then((r) => showActionResult(r, true)); return true; });
      }
      const flying = socialInFlight.has('switch');
      if (flying) socialToggle = null;
      put({ checked: state === 'on' || state === 'pending', disabled: !!why, pending: flying });
      btn.title = why;
    }
    const node = (tag, cls, text, parent) => {
      const el = document.createElement(tag);
      el.className = cls;
      if (text) el.textContent = text;
      parent.appendChild(el);
      return el;
    };
    const details = (cls, label, key, parent, dflt) => {
      const d = node('details', cls, '', parent);
      d.open = dflt !== undefined && !socialOpen.has(key + ':set') ? !!dflt : socialOpen.has(key);
      d.addEventListener('toggle', () => {
        socialOpen.add(key + ':set');
        if (d.open) socialOpen.add(key); else socialOpen.delete(key);
      });
      node('summary', '', label, d);
      return d;
    };
    function verifyBlock(parent, words, fp, opts) {
      const into = opts.open ? parent : details('ttsocverify', 'Verify', fp, parent);
      if (!opts.open && opts.label) into.querySelector('summary').setAttribute('aria-label', 'Verify ' + opts.label);
      const tip = 'These six words are a fingerprint of the box\'s key. A box shows the same words for itself, in Settings → Social and in `' + socialCli + ' identity`, and they never change.';
      if (opts.words !== false) node('p', 'ttfpwords', words || '', into).title = tip;
      node('p', 'ttfpsmall', fp ? showSocialText(fp) : '', into).title = tip;
      node('p', 'ttsetd', opts.lead, into);
    }
    const wordsOrFp = (box) => box.words || (box.fp ? showSocialText(box.fp) : '');
    function paintBox(box, view, open, parent) {
      const card = node('div', 'ttsocbox', '', parent || host);
      card.setAttribute('data-tt-box', box.fp ? String(box.fp) : '');
      const top = node('div', 'ttsocboxtop', '', card);
      const label = box.name ? showSocialText(box.name) : wordsOrFp(box);
      const nameEl = node('span', 'ttsocname', box.name ? label : 'Name not known yet', top);
      if (!box.name) nameEl.title = 'This box learns a box\'s name when the two say hello (both online, with Social on), when it syncs with it, or from its join request.';
      else if (box.nameFrom === 'infra') {
        node('span', 'ttsetd ttsocnamefrom', '(name from its join request, not checked)', top).title = 'The relay reported this name with the box\'s join request. No box has confirmed it. The words below are what identify the box.';
      } else if (box.nameFrom === 'hello') {
        node('span', 'ttsetd ttsocnamefrom', '(name from its signed hello)', top).title = 'That box signed this name with its key when the two boxes said hello. It is a label and changes nothing about trust. The words below are what identify the box.';
      }
      if (box.self) node('span', 'ttsocbadge', 'This box', top);
      else {
        button('Remove', () => {
          const words = wordsOrFp(box) || 'that box';
          removeBox(box.fp, box.name ? showSocialText(box.name) + ' (' + words + ')' : words, false);
        }, socialInFlight.has('remove:' + box.fp) ? 'Removing…' : '', top).setAttribute('aria-label', 'Remove ' + label);
      }
      node('p', 'ttfpwords', box.words || '', card).title = 'These six words are a fingerprint of the box\'s key. Open Verify to compare them.';
      if (box.self && view.self && view.state === 'on' && view.hold !== 'chain-reset') {
        const last = onlyBox(view);
        if (last || !view.hold) node('p', 'ttsetd', last ? onlyBoxText(view) : 'To remove this box, turn off Social above.', card);
        if (last) recoverLink(view, card);
      }
      if (!box.self && CODE_RE.test(String(box.code || ''))) {
        node('p', 'ttsetd', 'Join code: ' + box.code, card).setAttribute('data-tt-part', 'box-code');
      }
      verifyBlock(card, box.words, box.fp, {
        open: open, label: label, words: false, lead: 'These words fingerprint this box\'s key. ' + (box.self ? 'Your other boxes show the same words for it.' : 'That box shows the same words for itself.'),
      });
    }
    function paintIdentity(view) {
      if (!view.chain) return;
      const d = details('ttsocadv', 'Identity details', 'identity', host);
      node('p', 'ttfpsmall', 'Identity ID: ' + showSocialText(view.chain), d);
      node('p', 'ttsetd', 'All your boxes show this same ID. It changes only if you recover your identity on the web dashboard, and then your contacts must trust you again.', d);
    }
    function paintRequest(p, parent) {
      const card = document.createElement('div');
      card.className = 'ttsocreq';
      card.setAttribute('data-tt-request', p && p.fp ? String(p.fp) : '');
      if (p.other) {
        card.setAttribute('data-tt-part', 'req-other');
        node('p', 'ttsetd', 'A box asked to join a different identity. Don\'t approve it, and don\'t type any code from it. It may be an attempt to take over that box.', card);
        const deny = document.createElement('button');
        deny.type = 'button';
        deny.className = 'ttsetact ttbad';
        deny.textContent = 'Deny';
        deny.addEventListener('click', () => {
          if (deny.disabled) return;
          deny.disabled = true;
          postOnce('req:' + p.fp, '/__termtether/social', { op: 'deny', fp: p.fp }).then(showActionResult);
        });
        if (socialInFlight.has('req:' + p.fp)) deny.disabled = true;
        card.appendChild(deny);
        parent.appendChild(card);
        return;
      }
      node('p', 'ttsetd', p.handle ? 'New box ' + showSocialText(p.handle) : 'New box', card);
      verifyBlock(card, p.words, p.fp, { open: true, lead: 'Check these words match the ones shown on the new box' });
      if (CODE_RE.test(String(p.code || ''))) {
        node('p', 'ttsetd', 'Then type this code on the new box: ' + p.code, card).setAttribute('data-tt-part', 'req-code');
      }
      const acts = document.createElement('div');
      acts.className = 'ttsocreqact';
      const both = [];
      const act = (text, cls, op) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ttsetact ' + cls;
        b.textContent = text;
        b.addEventListener('click', () => {
          if (b.disabled) return;
          both.forEach((x) => { x.disabled = true; });
          postOnce('req:' + p.fp, '/__termtether/social', { op: op, fp: p.fp }).then(showActionResult);
        });
        if (socialInFlight.has('req:' + p.fp)) b.disabled = true;
        both.push(b);
        acts.appendChild(b);
      };
      act('Approve', 'ttok', 'approve');
      act('Deny', 'ttbad', 'deny');
      card.appendChild(acts);
      parent.appendChild(card);
    }
    function paintSyncSwitch(view, off) {
      const on = !!(view && view.sync);
      const step = !off && !on;
      const T = window.__ttToggle;
      const desc = document.createElement('span');
      desc.className = 'ttsetd';
      desc.textContent = SYNC_DESC;
      if (step) {
        const hint = document.createElement('span');
        hint.setAttribute('data-tt-part', 'sync-step');
        hint.textContent = ' Social is on. Box sync is still off: turning it on is a second step.';
        desc.appendChild(hint);
      }
      if (!T || typeof T.create !== 'function') {
        add('Box sync');
        reasonLine(off);
        const p = document.createElement('p');
        p.className = 'ttsetd';
        p.appendChild(desc);
        host.appendChild(p);
        gateButton(on ? 'Turn off box sync' : 'Turn on box sync', () => flipSync(view), off, 'sync',
          { why: !off && socialInFlight.has('sync') ? 'Saving…' : '' });
        if (on && !off) paintSyncItems(view);
        return;
      }
      const sw = T.create({ label: 'Box sync', checked: on, disabled: off, flip: false });
      const btn = sw.control || sw;
      btn.setAttribute('data-tt-part', 'sync');
      btn.title = off ? 'Turn on Social first' : SYNC_DESC;
      const lab = btn.querySelector && btn.querySelector('.c7togl');
      (lab || btn).appendChild(desc);
      if (socialInFlight.has('sync')) sw.set({ pending: true });
      else sw.set({ onToggle: () => { sw.set({ pending: true }); flipSync(view); } });
      host.appendChild(sw);
      reasonLine(off);
      if (on && !off) paintSyncItems(view);
    }
    function paintSyncItems(view) {
      const T = window.__ttToggle;
      const wrap = document.createElement('div');
      wrap.className = 'ttsocitems';
      wrap.setAttribute('data-tt-part', 'sync-items');
      SYNC_ITEMS.forEach((it) => {
        const on = !!(view && view[it.field]);
        const flight = 'item:' + it.key;
        const flip = () => flipSetting(flight, it.key, !on, 'Could not change what box sync carries.');
        if (!T || typeof T.create !== 'function') {
          const p = document.createElement('p');
          p.className = 'ttsetd';
          p.textContent = it.label + ': ' + (on ? 'on' : 'off') + '. ' + it.tip;
          wrap.appendChild(p);
          gateButton((on ? 'Turn off ' : 'Turn on ') + it.label.toLowerCase(), flip, false, 'sync-item',
            { parent: wrap, why: socialInFlight.has(flight) ? 'Saving…' : '' }).setAttribute('data-tt-item', it.key);
          return;
        }
        const sw = T.create({ label: it.label, checked: on, flip: false });
        const btn = sw.control || sw;
        btn.setAttribute('data-tt-part', 'sync-item');
        btn.setAttribute('data-tt-item', it.key);
        btn.title = it.tip;
        const d = document.createElement('span');
        d.className = 'ttsetd';
        d.textContent = it.desc;
        const lab = btn.querySelector && btn.querySelector('.c7togl');
        (lab || btn).appendChild(d);
        if (socialInFlight.has(flight)) sw.set({ pending: true });
        else sw.set({ onToggle: () => { sw.set({ pending: true }); flip(); } });
        wrap.appendChild(sw);
      });
      host.appendChild(wrap);
    }
    function fill(view) {
      host.textContent = '';
      paintSwitch(view);
      if (view && typeof view.cli === 'string' && view.cli) {
        socialCli = view.cli;
        try { localStorage.setItem('termtetherCli', view.cli); } catch (e) { /* empty */ }
      }
      const wait = socialMiss && waitText();
      if (wait) host.appendChild(window.__ttShellRetry.note(wait));
      else if (!view) add(socialReadWhy || 'Could not reach this box.');
      if (socialActionNote) add(socialActionNote);
      if (socialActionNote && socialHelp && socialHelp.note === socialActionNote) {
        add('To turn Social on from the box itself, run `' + socialCli + ' social on` in a terminal on it.');
        const help = socialHelp;
        const api = settingsApi;
        if (api && typeof api.showFeedback === 'function') {
          button('Send feedback', () => { window.__ttFeedbackDraft = help.details; api.showFeedback(); })
            .setAttribute('data-tt-part', 'social-feedback');
        }
      }
      if (!view) return;
      if (view && view.notice) add(view.notice);
      const state = view && view.state;
      const off = state !== 'on';
      const selfCard = (open) => {
        if (view.self || view.words) paintBox({ fp: view.self, words: view.words, name: view.name, self: true }, view, open);
      };
      const codeEntry = () => {
        const j = view.join;
        if (!j) return;
        if (j.confirmed) { add('Code confirmed. Waiting for the approval to arrive.'); return; }
        add(SOCIAL_CODE);
        const input = document.createElement('input');
        input.className = 'ttsetq';
        input.type = 'text';
        input.inputMode = 'numeric';
        input.autocomplete = 'one-time-code';
        input.maxLength = 7;
        input.setAttribute('aria-label', 'Join code');
        input.setAttribute('placeholder', '6-digit code');
        input.setAttribute('data-tt-part', 'join-code');
        input.value = socialCodeDraft;
        input.addEventListener('input', () => { socialCodeDraft = String(input.value || ''); });
        host.appendChild(input);
        const busy = socialInFlight.has('code');
        button(busy ? 'Checking…' : 'Confirm code', () => {
          if (socialInFlight.has('code')) return;
          socialCodeDraft = String(input.value || '');
          postOnce('code', '/__termtether/social', { op: 'code', code: socialCodeDraft }).then((r) => {
            if (r && r.ok) socialCodeDraft = '';
            showActionResult(r);
          });
        }, busy ? 'Checking the code' : '').setAttribute('data-tt-part', 'join-code-go');
      };
      if (view && view.hold === 'chain-reset') {
        add('Your identity was reset on another box');
        if (view.state === 'pending') {
          add(SOCIAL_WAIT);
          selfCard(true);
          codeEntry();
          button('Cancel request', () => { socialPost({ op: 'cancel' }).then(showActionResult); });
        } else {
          button('Leave the old identity and join the new one', () => {
            socialPost({ op: 'rejoin' }).then(showActionResult);
          });
          selfCard(false);
        }
        paintIdentity(view);
      } else if (view && view.hold === 'empty') {
        add(holdText('empty'));
        button('Start the new identity on this box', () => {
          if (!askFirst('Start your new identity on this box? Your other boxes and your contacts must trust it again. The old copy is kept as a dated backup.')) return;
          socialPost({ op: 'fresh' }).then(showActionResult);
        });
        add('Picked another box, or none? Recover again from the web dashboard.');
        recoverLink(view);
      } else if (view && view.hold) {
        add(holdText(view.hold));
      }
      if (!(view && view.hold === 'chain-reset') && state === 'pending') {
        add(SOCIAL_WAIT);
        selfCard(true);
        codeEntry();
        if (expired(view)) {
          button('Request again', () => { socialPost({ op: 'again' }).then((r) => showActionResult(r, true)); });
          const why = view.reset && typeof view.reset.reason === 'string' && view.reset.reason ? view.reset.reason : SOCIAL_RESET;
          button('Start a new identity', null, why);
          add('To start over, use Recover my identity on the web dashboard. It clears your identity and picks the box that starts the new one.');
          recoverLink(view);
        }
      } else if (!(view && view.hold === 'chain-reset') && state === 'on') {
        const boxes = (Array.isArray(view.boxes) ? view.boxes : []).filter((box) => box && typeof box === 'object');
        heading('Your boxes');
        const listed = boxes.filter((box) => box.self).concat(boxes.filter((box) => !box.self));
        if (!listed.some((box) => box.self) && (view.self || view.words)) listed.unshift({ fp: view.self, words: view.words, name: view.name, self: true });
        if (listed.length) {
          const fold = details('ttsocboxes', listed.length === 1 ? '1 box' : listed.length + ' boxes', 'boxes', host, listed.length <= 2);
          listed.forEach((box) => paintBox(box, view, false, fold));
        }
        paintIdentity(view);
        (view.reviews || []).forEach((group) => {
          const label = group.handle
            ? showSocialText(group.handle)
            : (group.words ? showSocialText(group.words) : (group.fp ? showSocialText(group.fp) : 'a revoked box'));
          const phrase = group.why === 'reset' ? '(not in your new identity)' : '(revoked)';
          add('Review trusts from ' + label + ' ' + phrase);
          (group.people || []).forEach((person) => {
            const rawId = String(person.key != null ? person.key : person.githubId);
            add(showSocialText(person.login) + (person.githubId != null ? '  ' + showSocialText(String(person.githubId)) : '') + ' ');
            button('Keep', () => { socialPost({ op: 'trust-keep', fp: group.fp, githubId: rawId }).then(showTrustResult); });
            button('Remove', () => { socialPost({ op: 'trust-remove', fp: group.fp, githubId: rawId }).then(showTrustResult); });
          });
          button('Keep all', () => { socialPost({ op: 'trust-keep-all', fp: group.fp }).then(showTrustResult); });
          button('Remove all', () => { socialPost({ op: 'trust-remove-all', fp: group.fp }).then(showTrustResult); });
        });
        const waiting = (view.pending || []).filter((p) => p && typeof p === 'object');
        if (waiting.length) {
          heading('Boxes waiting to join');
          const list = document.createElement('div');
          list.className = 'ttsocreqs';
          host.appendChild(list);
          waiting.forEach((p) => paintRequest(p, list));
        }
      } else if (!(view && view.hold === 'chain-reset')) {
        if (view && view.hold) { selfCard(false); paintIdentity(view); }
        add('Social links this box to your other boxes so they share one identity.');
        add('Turning on Social does not turn on box sync. That is a second step, under Box sync below.');
      }
      paintSyncSwitch(view, off);
      heading('Collaboration');
      reasonLine(off);
      gateButton(view && view.collab ? 'Turn off collaboration' : 'Turn on collaboration', () => flipCollab(view), off, 'collab');
      heading('Chat');
      reasonLine(off);
      paintChat(off);
      heading('Add a person');
      reasonLine(off);
      paintAddPerson(view, off);
      heading('People');
      paintLinkPeople(view, off);
      paintPeople(view, off, 'list');
    }
    function paintAddPerson(view, off) {
      const tabs = node('div', 'ttsoctabs', '', host);
      tabs.setAttribute('role', 'tablist');
      [['code', 'My code'], ['link', 'Link'], ['github', 'GitHub']].forEach((t) => {
        const b = node('button', 'ttsoctab', t[1], tabs);
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.setAttribute('data-tt-tab', t[0]);
        b.setAttribute('aria-selected', addTab === t[0] ? 'true' : 'false');
        if (off) { b.disabled = true; b.title = 'Turn on Social first'; }
        else b.addEventListener('click', () => { addTab = t[0]; linkNote = null; if (socialCache) fill(socialCache); else repaintSocial(false); });
      });
      if (off || addTab === 'github') { paintPeople(view, off, 'add'); return; }
      if (addTab === 'code') { paintMyCode(); return; }
      paintMyLink();
      paintPaste();
    }
    function makeLink(kind) {
      postOnce('link-' + kind, '/__termtether/social', { op: 'link-make', kind: kind }).then((r) => {
        if (!r || r.ok !== true) { linkNote = { bad: true, text: socialFailText(r, 'Could not make a link.') }; }
        else if (kind === 'code') myCode = r;
        else myLink = r;
        repaintSocial(false);
      });
    }
    function qrNode(rows, parent) {
      if (!Array.isArray(rows) || !rows.length) return;
      const n = rows.length, q = 4, size = n + 2 * q;
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
      svg.setAttribute('class', 'ttsocqr');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Your code');
      const bg = document.createElementNS(ns, 'rect');
      bg.setAttribute('width', String(size)); bg.setAttribute('height', String(size)); bg.style.fill = '#fff';
      svg.appendChild(bg);
      let d = '';
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (rows[y][x]) d += 'M' + (x + q) + ' ' + (y + q) + 'h1v1h-1z';
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d); path.style.fill = 'black';
      svg.appendChild(path);
      parent.appendChild(svg);
    }
    function noteLine(parent) {
      if (!linkNote) return;
      const p = node('p', linkNote.bad ? 'ttsocwarn ttsocbad' : 'ttsocwarn', linkNote.text, parent || host);
      p.setAttribute('role', 'status');
      p.setAttribute('data-tt-part', 'link-note');
    }
    function paintMyCode() {
      const box = node('div', 'ttsocsec', '', host);
      node('p', 'ttsocsech', 'My code', box);
      if (!myCode && !socialInFlight.has('link-code')) makeLink('code');
      if (!myCode) { node('p', 'ttsetd', 'Making your code…', box); noteLine(box); return; }
      node('p', '', 'For adding someone in person. Scanning it needs the TermTether phone app, which can\'t scan codes yet: use Link for now.', box);
      qrNode(myCode.qr, box);
      if (myCode.words) node('p', 'ttsocwords', 'Your identity words: ' + linkName(myCode.words), box).setAttribute('data-tt-part', 'my-words');
      node('p', 'ttsetd', 'A photo or a screenshot of a code someone sent you does not count: scan it from their screen.', box);
      noteLine(box);
    }
    function paintMyLink() {
      const box = node('div', 'ttsocsec', '', host);
      node('p', 'ttsocsech', 'Share my link', box);
      node('p', '', 'Send this link to the person you want to add, the way you usually talk to them: a text, Signal, email.', box);
      const row = node('div', 'ttsocrow', '', box);
      const field = node('input', 'ttsetq ttsoclinkq', '', row);
      field.readOnly = true;
      field.setAttribute('aria-label', 'Your link');
      field.value = myLink ? String(myLink.link) : '';
      field.setAttribute('placeholder', 'Make a link to share');
      if (!myLink) {
        const busy = socialInFlight.has('link-link');
        gateButton(busy ? 'Making…' : 'Make my link', () => makeLink('link'), false, 'make-link', { parent: row, why: busy ? 'Making…' : '' });
      } else {
        const copy = gateButton('Copy link', () => {
          try {
            if (navigator.clipboard) navigator.clipboard.writeText(String(myLink.link));
            copy.textContent = 'Copied';
          } catch (e) { field.select(); }
        }, false, 'copy-link', { parent: row });
        copy.classList.add('ttok');
      }
      node('p', '', 'They add you with it. To add them too, paste the link they send you below.', box);
      node('p', 'ttsocaside', 'Send it by text, Signal or email. Links that arrive inside TermTether never add anyone: chat hides them.', box);
    }
    function paintPaste() {
      const box = node('div', 'ttsocsec', '', host);
      node('p', 'ttsocsech', 'Someone sent you a link?', box);
      const row = node('div', 'ttsocrow', '', box);
      const input = node('input', 'ttsetq', '', row);
      input.setAttribute('aria-label', 'Their link');
      input.setAttribute('placeholder', 'Paste their link here');
      input.autocomplete = 'off';
      input.value = linkDraft;
      input.addEventListener('input', () => { linkDraft = String(input.value || ''); });
      const busy = socialInFlight.has('link-peek');
      const go = gateButton(busy ? 'Checking…' : 'Add', () => {
        linkDraft = String(input.value || '').trim();
        linkCard = null;
        linkNote = linkDraft ? null : { bad: false, text: 'Paste the link they sent you first.' };
        if (!linkDraft) { repaintSocial(false); return; }
        postOnce('link-peek', '/__termtether/social', { op: 'link-peek', link: linkDraft }).then((r) => {
          if (r && r.ok === true) linkCard = Object.assign({}, r, { link: linkDraft });
          else linkNote = { bad: !!(r && (r.reason === 'link-malformed' || r.reason === 'link-blocked')), text: socialFailText(r, 'Could not check that link.') };
          repaintSocial(false);
        });
        repaintSocial(false);
      }, false, 'link-add', { parent: row, why: busy ? 'Checking…' : '' });
      input.addEventListener('keydown', (e) => {
        if (!e || e.key !== 'Enter') return;
        if (e.preventDefault) e.preventDefault();
        if (!go.disabled) go.click();
      });
      node('p', 'ttsetd', 'Paste a link the person sent you through a text, Signal or email.', box);
      noteLine(box);
      if (linkCard) paintLinkCard(linkCard, box);
    }
    function paintLinkCard(card, parent) {
      const box = node('div', 'ttsoccard', '', parent);
      box.setAttribute('data-tt-part', 'link-card');
      const name = card.name ? linkName(card.name) : '';
      node('p', 'ttsoccardh', name ? 'Add \u201c' + name + '\u201d?' : 'Add this person?', box);
      node('p', 'ttsetd', name ? 'From the link you pasted. The name is the one they put in their link.' : 'From the link you pasted. Their link has no name.', box);
      node('p', 'ttsocchips', '', box).appendChild(chip('Not connected yet'));
      node('p', 'ttsocwords', 'Identity words: ' + linkName(card.words || ''), box).setAttribute('data-tt-part', 'link-words');
      node('p', 'ttsetd', 'TermTether checks their identity the first time one of their boxes connects to yours.', box);
      const acts = node('div', 'ttsocreqact', '', box);
      const busy = socialInFlight.has('link-confirm');
      const yes = gateButton(busy ? 'Adding…' : (name ? 'Add ' + firstName(name) : 'Add'), () => {
        postOnce('link-confirm', '/__termtether/social', { op: 'link-add', link: card.link, chain: card.chain }).then((r) => {
          if (r && r.ok === true) {
            linkCard = null; linkDraft = '';
            linkNote = { bad: false, text: (r.name ? linkName(r.name) + ' is' : 'They are') + ' in your people. They show as connected once one of their boxes reaches yours.' };
            repaintSocial(true);
            return;
          }
          linkCard = null;
          linkNote = { bad: true, text: socialFailText(r, 'Could not add them.') };
          repaintSocial(false);
        });
        repaintSocial(false);
      }, false, 'link-confirm', { parent: acts, why: busy ? 'Adding…' : '' });
      yes.classList.add('ttok');
      gateButton('Not now', () => { linkCard = null; linkDraft = ''; linkNote = null; repaintSocial(false); }, false, 'link-dismiss', { parent: acts });
      node('p', 'ttsocaside', 'Didn\'t expect a link from ' + (name ? firstName(name) : 'them') + '? Choose Not now and ask them.', box);
    }
    function linkName(value) {
      return String(value == null ? '' : value).replace(/[\u{0}-\u{1f}\u{7f}-\u{9f}\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{feff}\u{e0000}-\u{e007f}]/gu, '').slice(0, 64);
    }
    function firstName(name) {
      const first = String(name).split(' ')[0];
      return first || String(name);
    }
    function chip(text) {
      const c = document.createElement('span');
      c.className = 'ttsocbadge';
      c.textContent = text;
      return c;
    }
    function paintLinkPeople(view, off) {
      const list = view && Array.isArray(view.chainPeople) ? view.chainPeople : [];
      list.forEach((p) => {
        if (!p || typeof p.chain !== 'string') return;
        const row = node('div', 'ttsocperson', '', host);
        row.setAttribute('data-tt-chain', p.chain);
        const top = node('div', 'ttsocboxtop', '', row);
        node('span', 'ttsocname', p.name ? linkName(p.name) : 'No name given', top);
        const how = p.via === 'code' ? 'Added in person' : 'Added by link';
        const when = typeof p.added === 'string' ? shortDate(p.added) : '';
        const line = node('p', 'ttsetd', how + (when ? ' \u00b7 ' + when : '') + ' \u00b7 ', row);
        line.appendChild(chip('no GitHub'));
        if (!p.connected) node('p', 'ttsetd', 'Not connected yet. TermTether checks their identity the first time one of their boxes connects.', row);
        else {
          const bits = [];
          if (typeof p.since === 'string') bits.push('identity since ' + monthYear(p.since));
          node('p', 'ttsetd', bits.length ? bits.join(' \u00b7 ') : 'Connected', row);
        }
        if (p.words) node('p', 'ttsocwords', 'Identity words: ' + linkName(p.words), row);
        const who = p.name ? linkName(p.name) : 'this person';
        const acts = node('div', 'ttsocperm', '', row);
        gateButton('Remove', () => {
          if (!askFirst('Remove ' + who + ' from your people? Their boxes stop being trusted on this box.')) return;
          socialPost({ op: 'person-untrust', person: p.chain, confirm: true }).then(showActionResult);
        }, off, 'chain-remove', { parent: acts }).setAttribute('aria-label', 'Remove ' + who);
      });
    }
    function shortDate(iso) {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getDate();
    }
    function monthYear(iso) {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getFullYear();
    }
    function paintChat(off) {
      const box = document.createElement('div');
      box.className = 'ttsocchat';
      host.appendChild(box);
      const line = (text, parent, part) => {
        const p = document.createElement('p');
        p.className = 'ttsetd';
        if (part) p.setAttribute('data-tt-part', part);
        p.textContent = text;
        (parent || box).appendChild(p);
        return p;
      };
      const flip = (key, value) => {
        socialPostPath('/__termtether/settings', { key: key, value: value }).then((result) => {
          let shown = result;
          if (result && result.ok === false && result.error === 'social-off') shown = { ok: false, reason: 'social-off' };
          socialActionNote = (!shown || shown.ok === false) ? socialFailText(shown, 'Could not change chat.') : '';
          if (key === 'chat.enabled' && value === true && window.__ttChatPresence) window.__ttChatPresence.kick();
          if (window.__ttChat) window.__ttChat.refresh();
          reload(true);
        });
      };
      chatAgain = null;
      if (off) { gateButton('Turn on chat', null, true, 'chat', { parent: box }); return; }
      chatAgain = (words) => { if (!words || !window.__ttShellRetry.retext(box, words)) show(); };
      const show = () => {
        const gen = ++chatGen;
        const read = chatCache ? Promise.resolve(chatCache)
          : socialFetch('/__termtether/chat' + (chatWith ? ('?with=' + encodeURIComponent(chatWith)) : ''), { cache: 'no-store' }).then(boxJson).catch(() => null);
        read.then((v) => {
          if (gen !== chatGen) return;
          chatMiss = !v;
          chatCache = v && v.ok === true ? v : null;
          box.textContent = '';
          if (!v && waitText()) { if (!socialMiss) box.appendChild(window.__ttShellRetry.note(waitText())); return; }
          if (!v || v.ok !== true) { line('Chat could not be read on this box.'); return; }
          line('Live messages with people you trust, while both of you have TermTether open. Nothing is queued for later.');
          gateButton(v.enabled ? 'Turn off chat' : 'Turn on chat', () => flip('chat.enabled', !v.enabled), false, 'chat', { parent: box });
          if (!v.enabled) return;
          gateButton(v.shareAway ? 'Share away status: on' : 'Share away status: off', () => flip('chat.shareAway', !v.shareAway), false, 'share-away', { parent: box });
          if (!v.on) { line('Chat is starting on this box.', null, 'chat-state'); return; }
          if (window.__ttChat) gateButton('Open chat', () => window.__ttChat.open(chatWith), false, 'open-chat', { parent: box });
          window.__ttChatThread.paint(box, v, {
            picked: chatWith,
            draft: chatDraft, onDraft: (t) => { chatDraft = t; },
            onPick: (id) => { if (id !== chatWith) chatDraft = ''; chatWith = id; chatCache = null; reload(false); },
            onSend: (id, text) => {
              socialPostPath('/__termtether/chat', { op: 'send', to: id, text: text }).then((result) => {
                socialActionNote = (!result || result.ok !== true)
                  ? ('Not sent' + (result && result.reason ? ' (' + showSocialText(result.reason) + ')' : '') + '. Nothing is queued.')
                  : '';
                if (result && result.ok === true && chatDraft === text) chatDraft = '';
                reload(true);
              });
            },
            cls: { btn: 'ttsetact', line: 'ttsetd', input: 'ttsetq' },
          });
        });
      };
      show();
    }
    function showActionResult(result, enabling) {
      const failed = !result || result.ok === false;
      socialActionNote = failed ? socialFailText(result) : '';
      socialHelp = failed && enabling ? enableHelp(result, socialActionNote) : null;
      reload(true);
    }
    function showTrustResult(result) {
      if (!result || result.ok !== true) {
        socialActionNote = socialFailText(result, 'Could not update that trust.');
        reload(true);
        return;
      }
      socialActionNote = '';
      reload(true);
    }
    function reload(force, words) {
      if (words && window.__ttShellRetry.retext(host, words)) { paintSwitch(socialCache); return; }
      if (force) chatCache = null;
      const read = loadSocial(!!force), gen = socialGen;
      read.then((view) => { if (gen === socialGen) fill(view); }).catch(() => fill(null));
    }
    socialFill = reload;
    reload(opening);
  }
  const D = () => window.__ttShellDom;
  const STACK_BELOW = 640;
  const NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    tt: ['M3 5h18v6H3z', 'M3 13h18v6H3z', 'M7 8h.01', 'M7 16h.01'],
    sec: ['M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z'],
    people: ['M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6', 'M16 5a3 3 0 0 1 0 6', 'M17 14c2.4.5 4 2.9 4 6'],
    notify: ['M6 16V11a6 6 0 1 1 12 0v5l2 2H4z', 'M10 20a2 2 0 0 0 4 0'],
    look: ['M12 3a9 9 0 1 0 0 18V3z'],
    input: ['M3 6h18v12H3z', 'M7 10h.01', 'M12 10h.01', 'M17 10h.01', 'M8 14h8'],
    privacy: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
    overview: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M3 14h7v7H3z', 'M14 14h7v7h-7z'],
  };

  function splitRow(text) {
    let t = String(text == null ? '' : text).trim();
    const sp = t.indexOf(' ');
    if (sp > 0 && /[^\x20-\x7e]/.test(t.slice(0, sp)) && !/[A-Za-z0-9]/.test(t.slice(0, sp))) t = t.slice(sp + 1);
    const m = /^(.*?)(?::\s+|\s+·\s+)(.+)$/.exec(t);
    return m ? { label: m[1], value: m[2] } : { label: t, value: '' };
  }

  function svgIcon(id) {
    const paths = ICONS[id];
    if (!paths || typeof document.createElementNS !== 'function') return null;
    try {
      const s = document.createElementNS(NS, 'svg');
      s.setAttribute('viewBox', '0 0 24 24');
      s.setAttribute('width', '18');
      s.setAttribute('height', '18');
      s.setAttribute('aria-hidden', 'true');
      s.setAttribute('fill', 'none');
      s.setAttribute('stroke', 'currentColor');
      s.setAttribute('stroke-width', '1.8');
      for (let i = 0; i < paths.length; i++) {
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', paths[i]);
        s.appendChild(p);
      }
      return s;
    } catch (e) { return null; }
  }

  function ensureCss() {
    if (document.getElementById('ttsetcss')) return;
    const st = document.createElement('style');
    st.id = 'ttsetcss';
    st.textContent = [
      '.ttui .ttsetwrap{display:flex;flex:1;min-height:0;min-width:0}',
      '.ttui .ttsetnav{flex:0 0 200px;display:flex;flex-direction:column;gap:2px;padding:8px;border-right:1px solid var(--ttline);overflow:auto}',
      '.ttui .ttsetwrap.ttsetstack{flex-direction:column}',
      '.ttui .ttsetwrap.ttsetstack .ttsetnav{flex:0 0 auto;border-right:0;border-bottom:1px solid var(--ttline)}',
      '.ttui .ttsetnavb{display:flex;align-items:center;gap:8px;width:100%;min-height:40px;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:var(--tttext);font:500 14px/1.2 system-ui,sans-serif;text-align:left;cursor:pointer}',
      '.ttui .ttsetnavb[aria-current="page"]{background:var(--ttsel);box-shadow:inset 3px 0 0 var(--ttaccent)}',
      '.ttui .ttsetnavl{flex:1;min-width:0}',
      '.ttui .ttsetmain{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}',
      '.ttui .ttsethead{padding:14px 16px 4px}',
      '.ttui .ttsettitle{margin:0;font:700 22px/1.2 system-ui,sans-serif;color:var(--tttext)}',
      '.ttui .ttsetblurb{margin:6px 0 0;font:400 13px/1.45 system-ui,sans-serif;color:var(--ttsoft)}',
      '.ttui .ttscroll{flex:1;min-height:0;overflow:auto;padding:4px 12px 16px}',
      '.ttui .ttsetgrp{margin:16px 2px 0;font:700 12px/1.2 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--ttaccent)}',
      '.ttui .ttsetgrp.ttdanger{color:var(--ttred)}',
      '.ttui .ttsetgd{margin:4px 2px 0;font:400 13px/1.4 system-ui,sans-serif;color:var(--ttsoft)}',
      '.ttui .ttsetcard{margin-top:8px;background:var(--ttraise);border:1px solid var(--ttline);border-radius:12px;overflow:hidden}',
      '.ttui .ttsetcard.ttdanger{border-color:var(--ttred)}',
      '.ttui .ttset{display:flex;align-items:flex-start;gap:10px;width:100%;box-sizing:border-box;padding:12px 14px;border:0;border-top:1px solid var(--ttline);background:transparent;color:var(--tttext);font:inherit;text-align:left;cursor:pointer}',
      '.ttui .ttsetcard>.ttset:first-child,.ttui .ttsetcard>.ttsetsw:first-child,.ttui .ttsetcard>.ttcheck:first-child{border-top:0}',
      '.ttui .ttsetl{display:block;font:600 14px/1.3 system-ui,sans-serif;color:var(--tttext)}',
      '.ttui .ttsetd{display:block;margin-top:3px;font:400 13px/1.4 system-ui,sans-serif;color:var(--ttsoft)}',
      '.ttui .ttsetv{margin-left:auto;font:500 13px/1.3 system-ui,sans-serif;color:var(--ttmute);white-space:nowrap}',
      '.ttui .ttfpwords{display:block;margin-top:6px;max-width:none;overflow:visible;white-space:normal;font:500 14px/1.45 ui-monospace,Menlo,monospace;color:var(--tttext);user-select:text}',
      '.ttui .ttfpsmall{display:block;margin-top:2px;font:400 11px/1.35 ui-monospace,Menlo,monospace;color:var(--ttmute);word-break:break-all;user-select:text}',
      '.ttui .ttsetcard.ttdanger .ttset,.ttui .ttsetcard.ttdanger .ttsetl{color:var(--ttred)}',
      '.ttui .ttset.ttwarn{color:var(--ttred)}',
      '.ttui .ttsetsw{padding:10px 14px;border-top:1px solid var(--ttline)}',
      '.ttui .ttsetsw .ttsetd{margin:2px 0 0}',
      '.ttui .ttcheck{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border-top:1px solid var(--ttline)}',
      '.ttui .ttsetbody{flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-start}',
      '.ttui .ttsetact{flex:none;border:1px solid var(--ttline2);background:var(--ttkey);color:var(--tttext);border-radius:8px;padding:8px 12px;font:600 13px system-ui,sans-serif;cursor:pointer;min-height:36px}',
      '.ttui .ttsetact:disabled{opacity:.45;cursor:default}',
      '.ttui .ttfield2{padding:12px 14px;border-top:1px solid var(--ttline)}.ttui .ttsetcard>.ttfield2:first-child{border-top:0}',
      '.ttui .ttfieldh,.ttui .ttfieldr{display:flex;align-items:center;gap:8px}.ttui .ttfieldr{margin-top:6px}',
      '.ttui .ttfieldi{flex:1;min-width:0;max-width:420px;height:36px;box-sizing:border-box;padding:0 10px;border:1px solid var(--ttline2);border-radius:8px;background:var(--ttfield);color:var(--tttext);font:13px ui-monospace,monospace}',
      'html:not(.tt-desk) .ttui .ttfieldi{font-size:16px;height:44px}.ttui .ttfieldi:disabled{opacity:.6}.ttui .ttfieldi[aria-invalid=true]{border-color:var(--ttred)}',
      '.ttui .ttfieldr [hidden],.ttui .ttfieldn[hidden]{display:none}.ttui .ttfieldn{display:block;margin:6px 0 0}.ttui .ttfieldn.ttbad{color:var(--ttred)}',
      '.ttui .ttsetcardbtn{display:flex;align-items:center;gap:10px;width:100%;min-height:64px;padding:12px 4px;border:0;border-bottom:1px solid var(--ttline);background:transparent;color:var(--tttext);text-align:left;cursor:pointer}',
      '.ttui .ttsetcardtx{flex:1;min-width:0}',
      '.ttui .ttsetsum{display:block;margin-top:2px;font:400 13px/1.3 system-ui,sans-serif;color:var(--ttsoft)}',
      '.ttui .ttsetchev{color:var(--ttdim);font:400 18px/1 system-ui,sans-serif}',
      '.ttui .ttsetpage{display:flex;flex-direction:column;min-height:0;flex:1}',
      '.ttui .ttsetback{display:flex;align-items:center;gap:6px;width:100%;min-height:36px;padding:0 10px;border:0;border-bottom:1px solid var(--ttline2);background:transparent;color:var(--tttext);font:600 13px/1.2 system-ui,sans-serif;text-align:left;cursor:pointer}',
      '.ttui .ttsetpb{flex:1;min-height:0;overflow:auto;padding:8px 4px 12px}',
      '.ttui .ttsetpb .c7hd{color:var(--tthd);font-size:12px;padding:4px 4px 8px}',
      '.ttui .ttsetpb button.c7it{display:block;width:100%;text-align:left;word-break:break-all;background:var(--ttkey);color:var(--ttaccent);border:1px solid var(--ttline2);border-radius:10px;padding:12px;margin:6px 0;font:inherit}',
      '.ttui .ttsetpb button.c7close{display:block;width:100%;background:var(--ttkey);color:var(--tttext);border:0;border-radius:10px;padding:12px;margin-top:8px;font:600 14px system-ui}',
      '.ttui .ttsetpb button.c7win.c7on{border-color:var(--ttcurline);background:var(--ttcur);color:var(--ttcurtext)}',
      '#termtethersheet.c7tabsheet[data-settings] .c7box.ttsheet{height:100%}',
      '#termtethersheet.c7tabsheet .ttsetback{min-height:44px;font-size:15px}',
      '.ttui .ttsetcalm{display:block;width:100%;box-sizing:border-box;margin:2px 0 8px;padding:6px 2px;border:0;background:transparent;color:var(--ttsoft);font:400 13px/1.4 system-ui,sans-serif;text-align:left;cursor:pointer}',
      '.ttui .ttsetlist{margin:0 0 8px;border:1px solid var(--ttline);border-radius:12px;background:var(--ttraise);overflow:hidden}',
      '.ttui .ttsetlistrow{display:flex;align-items:center;gap:12px;padding:12px 14px;border-top:1px solid var(--ttline)}',
      '.ttui .ttsetlist>.ttsetlistrow:first-child{border-top:0}',
      '.ttui .ttsetwhy{display:block;margin:0 14px 8px;font:400 12px/1.35 system-ui,sans-serif;color:var(--ttsoft)}',
      '.ttui .ttsetwhy[hidden]{display:none}',
      '.ttui .c7togchip{cursor:pointer}',
      '.ttui .ttglance{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin:12px 0}',
      '.ttui .ttgl{background:var(--ttraise);border:1px solid var(--ttline);border-radius:12px;padding:14px}',
      '.ttui .ttglk{margin:0;font:500 12px/1.3 system-ui,sans-serif;color:var(--ttsoft)}',
      '.ttui .ttglv{margin:4px 0 0;font:600 15px/1.3 system-ui,sans-serif;color:var(--tttext)}',
      '.ttui .ttsetovr{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:14px 16px;border:0;border-top:1px solid var(--ttline);background:transparent;color:var(--tttext);text-align:left;cursor:pointer}',
      '.ttui .ttsetcard>.ttsetovr:first-child{border-top:0}',
      '.ttui .ttsetq{display:block;width:100%;box-sizing:border-box;margin:0 0 8px;padding:10px 12px;border-radius:8px;border:1px solid var(--ttline);background:transparent;color:var(--tttext);font:400 14px/1.3 system-ui,sans-serif;min-height:40px}',
      '.ttui .ttsocial{margin:0 14px 12px;color:var(--tttext);font:400 13px/1.45 system-ui,sans-serif}',
      '.ttui .ttsocial .ttsoch{margin:10px 0 4px;font:600 13px/1.3 system-ui,sans-serif;color:var(--tttext)}',
      '.ttui .ttsocial .ttsetd{color:var(--ttsoft)}',
      '.ttui .ttsocial a{color:var(--ttaccent)}',
      '.ttui .ttsocial .ttsetact{margin:0 8px 8px 0}',
      '.ttui .ttsocial .ttsocperson{margin:0 0 8px;padding:8px 10px;border:1px solid var(--ttline2);border-radius:10px;overflow-wrap:anywhere}',
      '.ttui .ttsocial .ttsocperson p{margin:4px 0 0}',
      '.ttui .ttsocial .ttsocid{margin-left:auto;color:var(--ttsoft)}',
      '.ttui .ttsocial .ttsoclink{margin-top:2px}',
      '.ttui .ttsocial .ttsocbox,.ttui .ttsocial .ttsocreq{margin:0 0 8px;padding:10px;border:1px solid var(--ttline2);border-radius:10px;overflow-wrap:anywhere}',
      '.ttui .ttsocial .ttsocboxtop{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
      '.ttui .ttsocial .ttsocboxtop .ttsetact{margin:0 0 0 auto}',
      '.ttui .ttsocial .ttsocname{margin:0;min-width:0;font-weight:600}',
      '.ttui .ttsocial .ttsocnamefrom{margin:0;font-size:12px}',
      '.ttui .ttsocial .ttsocbadge{padding:1px 8px;border:1px solid var(--ttline2);border-radius:9px;font-size:12px;color:var(--ttsoft)}',
      '.ttui .ttsocial .ttsocbox p{margin:6px 0 0}',
      '.ttui .ttsocial .ttsocbox details{margin-top:4px}',
      '.ttui .ttsocial .ttsocadv,.ttui .ttsocial .ttsocboxes{margin:0 0 8px}',
      '.ttui .ttsocial summary{padding:10px 0;cursor:pointer;color:var(--ttsoft)}',
      '.ttui .ttsocial .ttsocreqact{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}',
      '.ttui .ttsocial .ttsocreqact .ttsetact{margin:0}',
      '.ttui .ttsocial .ttsocitems{margin:0 0 8px 20px;padding-left:10px;border-left:2px solid var(--ttline2)}',
      '.ttui .ttsocial .ttsetact.ttok{background:var(--ttok);border-color:var(--ttok);color:#10151b}',
      '.ttui .ttsocial .ttsoctabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}',
      '.ttui .ttsocial .ttsoctab{padding:6px 12px;border:1px solid var(--ttline2);border-radius:16px;background:transparent;color:var(--tttext);font:600 13px/1.2 system-ui,sans-serif;cursor:pointer}',
      '.ttui .ttsocial .ttsoctab[aria-selected=true]{background:var(--ttaccent);border-color:var(--ttaccent);color:#10151b}',
      '.ttui .ttsocial .ttsocsec,.ttui .ttsocial .ttsoccard{margin:0 0 8px;padding:10px;border:1px solid var(--ttline2);border-radius:10px;overflow-wrap:anywhere}',
      '.ttui .ttsocial .ttsoccard{border-color:var(--ttaccent)}',
      '.ttui .ttsocial .ttsocsec p,.ttui .ttsocial .ttsoccard p{margin:4px 0 6px}',
      '.ttui .ttsocial .ttsocsech{font:600 11px/1.3 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--ttsoft)}',
      '.ttui .ttsocial .ttsoccardh{font:600 16px/1.3 system-ui,sans-serif}',
      '.ttui .ttsocial .ttsocrow{display:flex;gap:8px;align-items:flex-start}',
      '.ttui .ttsocial .ttsocrow .ttsetq{flex:1;min-width:0;margin:0}',
      '.ttui .ttsocial .ttsocrow .ttsetact{margin:0;min-height:40px}',
      '.ttui .ttsocial .ttsoclinkq{font:400 12px/1.3 ui-monospace,monospace;text-overflow:ellipsis}',
      '.ttui .ttsocial .ttsocaside{padding-left:10px;border-left:2px solid var(--ttline2);color:var(--ttsoft)}',
      '.ttui .ttsocial .ttsocwarn{padding:8px 10px;border:1px solid var(--ttline2);border-radius:8px}',
      '.ttui .ttsocial .ttsocbad{border-color:#e5806b;color:#e5806b}',
      '.ttui .ttsocial .ttsocqr{display:block;width:200px;height:200px;margin:8px 0;border-radius:6px;stroke:none}',
      '.ttui .ttsocial .ttsocqr *{stroke:none}',
      '.ttui .ttsocial .ttsocwords{color:var(--ttsoft);font-family:ui-monospace,monospace}',
      '.ttui .ttsocial .ttsetact.ttbad{background:var(--ttred);border-color:var(--ttred);color:#fff}',
      '.ttui .ttsocial button.c7tog{margin:4px 0 8px;border:1px solid var(--ttline2);border-radius:10px}',
      '.ttui .ttsocial .ttsocperm{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:8px}',
      '.ttui .ttsocial .ttsocperm .ttsetact{margin:0}',
      '.ttui .ttsethit{background:var(--ttsel)}',
      '.ttui .ttsetflash{box-shadow:inset 0 0 0 2px var(--ttaccent)}',
      '#termtethersheet .ttsetcalm{min-height:44px;padding:10px 4px;font-size:15px}',
      '.ttui .ttsetsw{padding:0}',
      '.ttui .ttsetsw button.c7tog.ttset{padding:12px 14px;min-height:0}',
      '.ttui .ttsetsw .c7togl{display:flex;flex-direction:column;align-items:flex-start;flex:1;min-width:0}',
      '.ttui .ttsetsw .c7togn.ttsetl{font:600 14px/1.3 system-ui,sans-serif;color:var(--tttext)}',
      '#termtethersheet .ttsetsw button.c7tog.ttset{padding:12px 14px;min-height:44px}',
      '#termtethersheet .ttsetq{min-height:44px;font-size:15px}',
    ].join('');
    (document.head || document.body).appendChild(st);
  }

  function fieldTarget(t) {
    return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable));
  }

  function mount(host, ctx) {
    ensureCss();
    const { h, clear } = D();
    const api = ctx.api;
    settingsApi = api;
    const phone = ctx.mode === 'sheet';
    host.setTitle('Settings');
    const wrap = h('div', { class: 'ttsetwrap' });
    const nav = h('nav', { class: 'ttsetnav', attrs: { 'aria-label': 'Settings sections' } });
    const main = h('div', { class: 'ttsetmain' });
    const head = h('div', { class: 'ttsethead' });
    const titleEl = h('h2', { class: 'ttsettitle' });
    const blurbEl = h('p', { class: 'ttsetblurb' });
    head.appendChild(titleEl);
    head.appendChild(blurbEl);
    const list = h('div', { class: 'ttscroll' });
    main.appendChild(head);
    main.appendChild(list);
    wrap.appendChild(nav);
    wrap.appendChild(main);
    host.body.appendChild(wrap);

    try { localStorage.removeItem('ttset:cat'); } catch (e) {}
    let openCat = '';
    let level = phone ? 'home' : 'page';
    let sectionBack = null;
    let sink = list;
    let curSection = '';
    let noteOpen = false;
    let repair = false;
    let dead = false;
    let painting = false;
    let query = '';
    let hit = 0;
    let lastHits = [];
    let stampQ = [];
    let order = [];
    let meta = {};
    const live = {};
    const tileVal = { version: null, updates: null, guests: null, collab: null, notifications: null, agents: null };
    const hideSecure = {};
    const started = {};
    const search = h('input', {
      class: 'ttsetq', type: 'search', attrs: { placeholder: 'Search settings', 'aria-label': 'Search settings', autocomplete: 'off' },
    });
    search.addEventListener('input', () => { query = String(search.value || ''); hit = 0; paint(); });

    function showList() { main.style.display = ''; }

    function paneWidth() {
      const b = host.body;
      if (b && b.dataset && b.dataset.ttsetw) {
        const n = parseInt(b.dataset.ttsetw, 10);
        if (n) return n;
      }
      if (b && b.offsetWidth) return b.offsetWidth;
      try {
        const raw = getComputedStyle(document.documentElement).getPropertyValue('--tt-sw');
        return parseInt(raw, 10) || 0;
      } catch (e) { return 0; }
    }
    function applyWidth() {
      if (phone) { wrap.classList.remove('ttsetstack'); return; }
      const w = paneWidth();
      wrap.classList.toggle('ttsetstack', w > 0 && w < STACK_BELOW);
    }
    function onMeasure() { applyWidth(); }
    if (host.body && host.body.addEventListener) host.body.addEventListener('tt-settings-measure', onMeasure);

    const frameHost = {
      back() { frameHost.backToList(); },
      backToList() {
        const F = window.__ttSettingsFrame;
        if (F && F.widen) F.widen(typeof F.base === 'function' ? F.base() : 0);
        showList();
        paint();
      },
      pageOpen() { return false; },
    };

    const F0 = window.__ttSettingsFrame;
    if (F0 && F0.bind) F0.bind(frameHost);
    if (!phone && F0 && F0.setBase) F0.setBase(720);

    function add(el) { (sink || list).appendChild(el); }
    function paintWhy(btn) {
      if (!btn) return;
      const chip = btn.querySelector && btn.querySelector('.c7togchip');
      const why = btn.parentNode && btn.parentNode.querySelector && btn.parentNode.querySelector('.ttsetwhy');
      if (chip && String(chip.textContent || '').trim()) return;
      if (why) why.setAttribute('hidden', '');
      if (chip && chip.removeAttribute) chip.removeAttribute('aria-expanded');
      if (btn.removeAttribute) btn.removeAttribute('aria-describedby');
    }
    function watch(sw) {
      const btn = (sw && sw.control) || sw;
      if (!btn) return;
      let ready = false;
      const note = () => {
        const id = btn.dataset && btn.dataset.ttid;
        if (ready && id && btn.getAttribute && btn.getAttribute('aria-busy') !== 'true') {
          const aria = btn.getAttribute('aria-checked');
          if (aria === 'true' || aria === 'false') {
            live[id] = aria === 'true';
            if (id === 'collab') tileVal.collab = live[id] ? 'On' : 'Off';
          }
        }
        ready = true;
        paintWhy(btn);
        refreshChrome();
      };
      const orig = sw.set;
      if (typeof orig === 'function') {
        const wrapped = (n) => { orig(n); note(); };
        sw.set = wrapped;
        if (btn.set) btn.set = wrapped;
      }
      if (btn.addEventListener) btn.addEventListener('click', () => note());
      note();
    }
    function takeId() { return stampQ.length ? stampQ.shift() : ''; }
    function tag(el, id) { if (id && el && el.dataset) el.dataset.ttid = id; }
    function isOv(c) { return !!(c && (c.id === 'overview' || c.kind === 'overview' || c.overview)); }
    function isOwner() { return !!(api && typeof api.isOwner === 'function' && api.isOwner() === true); }
    function catsInOrder() {
      const out = [];
      for (let i = 0; i < order.length; i++) if (meta[order[i]]) out.push(meta[order[i]]);
      return out;
    }
    function indexItems() {
      const map = {};
      const cats = catsInOrder();
      for (let i = 0; i < cats.length; i++) {
        const items = cats[i].items || [];
        for (let j = 0; j < items.length; j++) if (items[j] && items[j].id) map[items[j].id] = cats[i].id;
      }
      return map;
    }
    function secureList() {
      const out = [];
      const cats = catsInOrder();
      for (let i = 0; i < cats.length; i++) {
        if (isOv(cats[i])) continue;
        const items = cats[i].items || [];
        for (let j = 0; j < items.length; j++) {
          const it = items[j];
          if (!it || (it.secure !== 'on' && it.secure !== 'off') || hideSecure[it.id]) continue;
          out.push(it);
        }
      }
      return out;
    }
    function knownIssues() {
      const IA = window.__ttSettingsIa;
      if (!IA || typeof IA.reviewIssues !== 'function') return [];
      return IA.reviewIssues(catsInOrder(), live);
    }
    function rowWhy(opts) {
      if (opts && opts.why) return String(opts.why);
      const id = stampQ.length ? stampQ[0] : '';
      if (!id) return '';
      const items = (meta[curSection] && meta[curSection].items) || [];
      for (let i = 0; i < items.length; i++) {
        if (items[i] && items[i].id === id) return items[i].why || '';
      }
      return '';
    }
    function armWhy(sw, whyText) {
      const btn = (sw && sw.control) || sw;
      if (!btn || !whyText) return;
      const chip = btn.querySelector && btn.querySelector('.c7togchip');
      if (!chip) return;
      const id = (btn.dataset && btn.dataset.ttid) || '';
      const whyId = 'ttw' + id;
      const why = h('span', { class: 'ttsetwhy', attrs: { id: whyId, hidden: '' }, text: whyText });
      if (btn.parentNode) btn.parentNode.appendChild(why);
      if (chip.setAttribute) chip.setAttribute('title', whyText);
      chip.title = whyText;
      chip.addEventListener('click', (e) => {
        if (!String(chip.textContent || '').trim()) return;
        if (e && e.stopPropagation) e.stopPropagation();
        if (e && e.preventDefault) e.preventDefault();
        const closed = why.hasAttribute ? why.hasAttribute('hidden') : true;
        if (closed) {
          if (why.removeAttribute) why.removeAttribute('hidden');
          chip.setAttribute('aria-expanded', 'true');
          btn.setAttribute('aria-describedby', whyId);
        } else {
          why.setAttribute('hidden', '');
          chip.setAttribute('aria-expanded', 'false');
          if (btn.removeAttribute) btn.removeAttribute('aria-describedby');
        }
      });
    }
    function joinParts(parts) {
      if (!parts.length) return '';
      if (parts.every((p) => p == null)) return '…';
      const bits = [];
      for (let i = 0; i < parts.length; i++) bits.push(parts[i] == null ? '…' : parts[i]);
      return bits.join(' · ');
    }
    function summaryText(c) {
      if (!c) return '';
      if (!isOwner()) return c.summary || '';
      const has = indexItems();
      if (c.id === 'box') {
        const parts = [];
        if (has.updates) parts.push(tileVal.version);
        if (has.autoUpdate) parts.push(tileVal.updates);
        if (has.boxMcp) parts.push(tileVal.agents);
        return parts.length ? joinParts(parts) : (c.summary || '');
      }
      if (c.id === 'collaboration') {
        const parts = [];
        if (has.share) parts.push(tileVal.guests);
        if (has.collab) parts.push(tileVal.collab ? ('Collaboration ' + tileVal.collab.toLowerCase()) : null);
        return parts.length ? joinParts(parts) : (c.summary || '');
      }
      if (c.id === 'notify' && has.notifications) return tileVal.notifications == null ? '…' : tileVal.notifications;
      return c.summary || '';
    }
    function tileSpecs() {
      if (!isOwner()) return [];
      const has = indexItems();
      const out = [];
      if (has.updates) out.push({ key: 'version', label: 'Version' });
      if (has.autoUpdate) out.push({ key: 'updates', label: 'Updates' });
      if (has.share) out.push({ key: 'guests', label: 'Guests' });
      if (has.collab) out.push({ key: 'collab', label: 'Collaboration' });
      if (has.notifications) out.push({ key: 'notifications', label: 'Notifications' });
      if (has.boxMcp) out.push({ key: 'agents', label: 'AI agents' });
      return out;
    }
    function paintTiles() {
      if (!host.body || !host.body.querySelectorAll) return;
      const nodes = host.body.querySelectorAll('[data-tile]');
      for (let i = 0; i < nodes.length; i++) {
        const k = nodes[i].dataset.tile;
        nodes[i].textContent = tileVal[k] == null ? '…' : tileVal[k];
      }
      const sums = host.body.querySelectorAll('[data-sum]');
      for (let i = 0; i < sums.length; i++) {
        const c = meta[sums[i].dataset.sum];
        if (c) sums[i].textContent = summaryText(c);
      }
    }
    function calmTitle(n) {
      return (n === 1 ? '1 setting favors' : (n + ' settings favor')) + ' convenience over security · Review';
    }
    function buildNote() {
      if (!secureList().length) { noteOpen = false; return null; }
      const issues = knownIssues();
      if (!issues.length) { noteOpen = false; return null; }
      const btn = h('button', {
        class: 'ttsetcalm', type: 'button',
        attrs: { 'aria-expanded': noteOpen ? 'true' : 'false' },
        text: calmTitle(issues.length),
        on: { click: () => { noteOpen = !noteOpen; refreshChrome(); } },
      });
      const box = h('div', { class: 'ttsetnote' }, btn);
      if (!noteOpen) return box;
      const rows = h('div', { class: 'ttsetlist' });
      for (let i = 0; i < issues.length; i++) {
        const it = issues[i];
        rows.appendChild(h('div', { class: 'ttsetlistrow' },
          h('span', { class: 'ttsetbody' },
            h('span', { class: 'ttsetl', text: it.label }),
            it.why ? h('span', { class: 'ttsetd', text: it.why }) : null),
          h('button', {
            class: 'ttsetact', type: 'button', text: 'Review',
            on: { click: () => { noteOpen = false; reveal(it.sectionId, it.id); } },
          })));
      }
      box.appendChild(rows);
      return box;
    }
    function swap(old, node) {
      if (old && old.parentNode) old.parentNode.insertBefore(node, old);
      if (old && old.remove) old.remove();
    }
    function noteHost() {
      if (query) return false;
      if (phone) return level === 'home';
      return isOv(meta[openCat]);
    }
    function syncNote() {
      if (!noteHost()) return;
      const old = list.querySelector('.ttsetnote');
      const node = buildNote();
      if (old && node) swap(old, node);
      else if (old && old.remove) old.remove();
      else if (node) list.insertBefore(node, list.firstChild);
    }
    function refreshChrome() {
      if (dead || painting) return;
      paintTiles();
      syncNote();
    }
    function setLive(id, on) { live[id] = !!on; if (id === 'collab') tileVal.collab = live[id] ? 'On' : 'Off'; refreshChrome(); }
    function req(url) {
      const f = window.fetch;
      if (typeof f !== 'function') return Promise.reject(new Error('no fetch'));
      return Promise.resolve().then(() => f.call(window, url, { cache: 'no-store' })).then((r) => {
        if (!r || r.ok === false || (typeof r.status === 'number' && r.status >= 400)) throw new Error('http');
        return typeof r.json === 'function' ? r.json() : r;
      });
    }
    let unread = [];
    function job(key, get, use) {
      if (started[key]) return;
      started[key] = true;
      get().then(use, () => { unread.push(key); });
    }
    function ensureLive() {
      const has = indexItems();
      if (has.confirmCloses && !Object.prototype.hasOwnProperty.call(live, 'confirmCloses') && api && typeof api.confirmCloses === 'function') {
        setLive('confirmCloses', !!api.confirmCloses());
      }
      if (!isOwner()) return;
      if (has.updates) job('version', () => (api && typeof api.serverVersion === 'function' ? Promise.resolve().then(() => api.serverVersion()) : req('/__termtether/server-version')),
        (v) => { if (v && v.installed) { tileVal.version = String(v.installed); refreshChrome(); } });
      if (has.autoUpdate) job('updates', () => req('/__termtether/autoupdate'), (d) => {
        if (!d || typeof d.on !== 'boolean') return;
        tileVal.updates = d.on ? 'Automatic' : 'Manual';
        refreshChrome();
      });
      if (has.share) job('guests', () => req('/__termtether/share'), (d) => {
        if (!d || !Array.isArray(d.shares)) return;
        const n = d.shares.length;
        tileVal.guests = n === 1 ? '1 guest' : (n + ' guests');
        refreshChrome();
      });
      if (has.collab) job('collab', () => req('/__termtether/collab/setup'), (d) => { if (d && typeof d.collab === 'boolean') setLive('collab', d.collab); });
      if (has.notifications) job('mute', () => req('/__termtether/mute'), (d) => {
        if (!d || typeof d.muted !== 'boolean') return;
        tileVal.notifications = d.muted ? 'Off' : 'On';
        refreshChrome();
      });
      if (has.boxMcp) job('agents', () => req('/__termtether/box-mcp'), (d) => {
        if (!d || !Array.isArray(d.registered)) return;
        tileVal.agents = d.registered.length + ' connected';
        refreshChrome();
      });
      if (has.deleteWarn) job('settings', () => req('/__termtether/settings'), (d) => {
        const rows = d && d.settings;
        if (!rows || !rows.length) return;
        for (let i = 0; i < rows.length; i++) {
          if (rows[i] && rows[i].key === 'files.deleteWarn' && typeof rows[i].value === 'boolean') setLive('deleteWarn', rows[i].value);
        }
      });
      if (has.telemetryToggle) job('telemetry', () => req('/__termtether/telemetry'), (d) => { if (d && typeof d.off === 'boolean') setLive('telemetryToggle', !d.off); });
      if (has.devBuilds) job('dev', () => req('/__termtether/dev-usage'), (d) => {
        if (!d || d.available === false) { hideSecure.devBuilds = true; delete live.devBuilds; refreshChrome(); return; }
        if (typeof d.on === 'boolean') setLive('devBuilds', d.on);
      });
    }

    function item(text, fn, opts) {
      const l = h('span', { class: 'ttsetl' }), v = h('span', { class: 'ttsetv' });
      const d = h('span', { class: 'ttsetd' });
      if (opts && opts.desc) d.textContent = opts.desc;
      const b = h('button', { class: 'ttset', type: 'button', data: { ttfk: 'row:' + splitRow(text).label } }, h('span', { class: 'ttsetbody' }, l, (opts && opts.desc) ? d : null), v);
      if (opts && opts.warn) b.classList.add('ttwarn');
      let raw = '';
      Object.defineProperty(b, 'textContent', {
        configurable: true,
        get() { return raw; },
        set(x) { raw = String(x == null ? '' : x); const p = splitRow(raw); l.textContent = p.label; v.textContent = p.value; b.title = raw; },
      });
      b.textContent = text;
      b.addEventListener('click', (e) => { e.preventDefault(); fn(b); });
      tag(b, takeId());
      add(b);
      return b;
    }
    item.group = (spec) => {
      const title = typeof spec === 'string' ? spec : (spec && spec.title) || '';
      const desc = spec && typeof spec === 'object' ? (spec.desc || '') : '';
      const danger = !!(spec && spec.danger);
      const sec = h('section', { class: 'ttsetsec' });
      sec.appendChild(h('div', { class: 'ttsetgrp' + (danger ? ' ttdanger' : ''), text: title }));
      if (desc) sec.appendChild(h('p', { class: 'ttsetgd', text: desc }));
      const card = h('div', { class: 'ttsetcard' + (danger ? ' ttdanger' : '') });
      sec.appendChild(card);
      list.appendChild(sec);
      sink = card;
    };
    item.fontRow = (curFont, bumpFont, desc) => {
      const n = h('span', { class: 'ttfsn', text: String(curFont() || '') });
      const step = (d) => { const v = bumpFont(d); if (v) n.textContent = String(v); };
      const row = h('div', { class: 'ttset ttfs' },
        h('span', { class: 'ttsetbody' },
          h('span', { class: 'ttsetl', text: 'Terminal text size' }),
          desc ? h('span', { class: 'ttsetd', text: desc }) : null),
        h('button', { class: 'ttfsb', type: 'button', text: 'A−', title: 'Smaller text', attrs: { 'aria-label': 'Smaller text' }, data: { ttfk: 'font:-1' }, on: { click: () => step(-1) } }),
        n,
        h('button', { class: 'ttfsb', type: 'button', text: 'A+', title: 'Larger text', attrs: { 'aria-label': 'Larger text' }, data: { ttfk: 'font:1' }, on: { click: () => step(1) } }));
      tag(row, takeId());
      add(row);
    };
    item.switch = (opts) => {
      const T = window.__ttToggle;
      if (!T || typeof T.create !== 'function') {
        const b = item(opts.label || '', () => {
          if (typeof opts.onToggle === 'function') opts.onToggle(opts.flip === false ? !!opts.checked : !opts.checked);
        }, opts);
        if (typeof b.set !== 'function') b.set = () => {};
        b.control = b;
        return b;
      }
      const sw = T.create(opts);
      const b = sw.control || sw;
      if (b.classList) b.classList.add('ttset');
      else b.className = (b.className ? b.className + ' ' : '') + 'ttset';
      if (opts && opts.warn && b.classList) b.classList.add('ttwarn');
      b.dataset.ttfk = 'row:' + splitRow(String(opts.label || '')).label;
      const name = b.querySelector && b.querySelector('.c7togn');
      if (name && name.classList) name.classList.add('ttsetl');
      const lab = b.querySelector && b.querySelector('.c7togl');
      const wrap = h('div', { class: 'ttsetsw' });
      wrap.appendChild(sw);
      if (opts && opts.desc && lab) lab.appendChild(h('span', { class: 'ttsetd', text: opts.desc }));
      else if (opts && opts.desc) wrap.appendChild(h('p', { class: 'ttsetd', text: opts.desc }));
      const whyText = rowWhy(opts);
      const id = takeId();
      tag(wrap, id);
      tag(b, id);
      armWhy(sw, whyText);
      watch(sw);
      add(wrap);
      return sw;
    };
    item.copyRow = (label, copyTitle) => {
      let val = '';
      const v = h('b', { class: 'ttcopyv', text: '…' });
      const c = h('button', {
        class: 'ttfsb', type: 'button', text: 'Copy', title: copyTitle, attrs: { 'aria-label': copyTitle }, data: { ttfk: 'copy:' + label },
        on: { click: () => { if (val && api.copyText) api.copyText(val); } },
      });
      c.disabled = true;
      const row = h('div', { class: 'ttset ttfs' }, h('span', { class: 'ttsetl ttcopyl' }, label + ' ', v), c);
      tag(row, takeId());
      add(row);
      return (text, copyable) => { v.textContent = String(text || ''); val = copyable ? v.textContent : ''; c.disabled = !val; };
    };
    item.fieldRow = (opts) => {
      let kept = '';
      const IT = window.__ttInfoTip;
      const name = h('span', { class: 'ttsetl', text: opts.label });
      const note = h('span', { class: 'ttsetd ttfieldn', attrs: { role: 'status' } });
      const input = h('input', { class: 'ttfieldi', type: 'text', attrs: { 'aria-label': opts.label, autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', spellcheck: 'false' }, data: { ttfk: 'field:' + opts.label } });
      const save = h('button', { class: 'ttsetact', type: 'button', text: 'Save' });
      const say = (text, bad) => { note.textContent = text || ''; note.hidden = !text; note.classList.toggle('ttbad', !!bad); input.setAttribute('aria-invalid', String(!!bad)); };
      const edited = () => { save.hidden = input.disabled || input.value.trim() === kept; };
      const go = () => {
        const v = input.value.trim();
        if (save.hidden || save.disabled) return;
        save.disabled = true; say('Checking…');
        opts.save(v).then((r) => { if (!r || !r.ok) say((r && r.error) || 'Could not save', true); }, () => say('Could not save. Check the connection.', true))
          .then(() => { save.disabled = false; edited(); });
      };
      save.addEventListener('click', go);
      input.addEventListener('input', () => { say(''); edited(); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); } });
      const row = h('div', { class: 'ttfield2' },
        h('div', { class: 'ttfieldh' }, name, IT && opts.help ? IT.button(opts.label, opts.help) : null),
        h('div', { class: 'ttfieldr' }, input, save), note);
      tag(row, takeId());
      add(row); edited(); say('');
      return (s) => {
        if (typeof s.value === 'string') { kept = s.value; input.value = kept; }
        input.disabled = !!s.locked;
        say(s.note, s.bad); edited();
      };
    };
    item.checkRow = (opts) => {
      opts = opts || {};
      let val = '';
      const words = h('span', { class: 'ttfpwords' });
      const copy = h('button', {
        class: 'ttsetact', type: 'button', text: 'Copy', attrs: { 'aria-label': opts.copyTitle || 'Copy' },
        on: { click: () => { if (val && api.copyText) api.copyText(val); } },
      });
      copy.disabled = true;
      const check = h('button', {
        class: 'ttsetact', type: 'button', text: 'Check',
        on: { click: () => { if (typeof opts.onCheck === 'function') opts.onCheck(); } },
      });
      const row = h('div', { class: 'ttcheck' },
        h('span', { class: 'ttsetbody' },
          h('span', { class: 'ttsetl', text: opts.label || 'Check the fingerprint' }),
          opts.desc ? h('span', { class: 'ttsetd', text: opts.desc }) : null,
          words),
        check, copy);
      tag(row, takeId());
      add(row);
      return (text, copyable) => { words.textContent = String(text || ''); val = copyable ? words.textContent : ''; copy.disabled = !val; };
    };
    window.__ttOpenSettingsSection = (id) => { if (!dead) select(id); };
    function select(id) {
      const IA = window.__ttSettingsIa;
      const moved = IA && typeof IA.resolveSection === 'function' ? IA.resolveSection(id) : null;
      if (moved && moved.rowId) { reveal(moved.sectionId, moved.rowId); return; }
      if (moved && moved.sectionId) id = moved.sectionId;
      if (phone && (id === 'overview')) { goHome(); return; }
      query = '';
      search.value = '';
      openCat = id;
      if (phone) level = 'page';
      paint();
    }
    function reveal(sectionId, rowId) {
      query = '';
      search.value = '';
      hit = 0;
      lastHits = [];
      const ovHome = phone && sectionId === 'overview';
      openCat = ovHome ? '' : sectionId;
      if (phone) level = ovHome ? 'home' : 'page';
      paint();
      const row = host.body && host.body.querySelector ? host.body.querySelector('[data-ttid="' + rowId + '"]') : null;
      if (!row || !row.classList) return;
      row.classList.add('ttsetflash');
      if (typeof row.scrollIntoView === 'function') { try { row.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
      let focusEl = row;
      if (row.tagName !== 'BUTTON' && row.getAttribute && row.getAttribute('role') !== 'switch' && row.querySelector) {
        focusEl = row.querySelector('[role="switch"],button') || row;
      }
      if (focusEl && focusEl.focus) { try { focusEl.focus({ preventScroll: true }); } catch (e) { try { focusEl.focus(); } catch (e2) {} } }
      if (typeof setTimeout === 'function') setTimeout(() => { if (row.classList) row.classList.remove('ttsetflash'); }, 1500);
    }
    function drawNav(c) {
      const on = c.id === openCat;
      const b = h('button', {
        class: 'ttsetnavb', type: 'button', data: { cat: c.id },
        attrs: on ? { 'aria-current': 'page' } : {},
        on: { click: () => select(c.id) },
      }, svgIcon(c.icon), h('span', { class: 'ttsetnavl', text: c.title }));
      nav.appendChild(b);
    }
    function drawCard(c) {
      const b = h('button', {
        class: 'ttsetcardbtn', type: 'button', data: { cat: c.id },
        on: { click: () => select(c.id) },
      }, svgIcon(c.icon), h('span', { class: 'ttsetcardtx' },
        h('span', { class: 'ttsetl', text: c.title }),
        h('span', { class: 'ttsetsum', data: { sum: c.id }, text: summaryText(c) })),
      h('span', { class: 'ttsetchev', attrs: { 'aria-hidden': 'true' }, text: '›' }));
      list.appendChild(b);
    }
    function placeSearch() {
      if (search.parentNode) search.parentNode.removeChild(search);
      if (phone && level === 'page') return;
      if (phone) main.insertBefore(search, head);
      else nav.appendChild(search);
    }
    function drawSearch() {
      const IA = window.__ttSettingsIa;
      const hits = IA && typeof IA.searchRows === 'function' ? IA.searchRows(catsInOrder(), query) : [];
      lastHits = hits;
      if (hit >= hits.length) hit = 0;
      if (!hits.length) {
        list.appendChild(h('p', { class: 'ttsetd', text: 'No matching settings' }));
        return;
      }
      let sec = '';
      let card = null;
      for (let i = 0; i < hits.length; i++) {
        const it = hits[i];
        if (it.sectionId !== sec) {
          sec = it.sectionId;
          list.appendChild(h('div', { class: 'ttsetgrp', text: it.sectionTitle || '' }));
          card = h('div', { class: 'ttsetcard' });
          list.appendChild(card);
        }
        const on = !phone && i === hit;
        card.appendChild(h('button', {
          class: 'ttset' + (on ? ' ttsethit' : ''), type: 'button',
          attrs: on ? { 'aria-selected': 'true' } : {},
          on: { click: () => reveal(it.sectionId, it.id) },
        }, h('span', { class: 'ttsetbody' },
          h('span', { class: 'ttsetl', text: it.label }),
          it.desc ? h('span', { class: 'ttsetd', text: it.desc }) : null)));
      }
    }
    let hlHost = null;
    function highlight() {
      if (!hlHost) hlHost = h('div', {});
      if (typeof api.loadFwd === 'function') job('highlight', () => req('/__termtether/quickstart').then((d) => {
        if (!d || !d.highlights || !d.highlights.on) return null;
        return api.loadFwd().then(() => {
          const V = window.__ttShellViews && window.__ttShellViews.quickstart;
          return V && V.card ? V.card(hlHost, d) : null;
        });
      }), () => {});
      return hlHost;
    }
    function drawOverview() {
      const note = buildNote();
      if (note) list.appendChild(note);
      const specs = tileSpecs();
      if (specs.length) {
        list.appendChild(h('div', { class: 'ttsetgrp', text: 'At a glance' }));
        const grid = h('div', { class: 'ttglance' });
        for (let i = 0; i < specs.length; i++) {
          const s = specs[i];
          grid.appendChild(h('div', { class: 'ttgl' },
            h('p', { class: 'ttglk', text: s.label }),
            h('p', { class: 'ttglv', data: { tile: s.key }, text: tileVal[s.key] == null ? '…' : tileVal[s.key] })));
        }
        list.appendChild(grid);
      }
      const others = [];
      const cats = catsInOrder();
      for (let i = 0; i < cats.length; i++) if (!isOv(cats[i])) others.push(cats[i]);
      if (!others.length) return;
      list.appendChild(h('div', { class: 'ttsetgrp', text: 'All settings' }));
      const card = h('div', { class: 'ttsetcard' });
      for (let i = 0; i < others.length; i++) {
        const c = others[i];
        card.appendChild(h('button', {
          class: 'ttsetovr', type: 'button', data: { cat: c.id },
          on: { click: () => select(c.id) },
        }, svgIcon(c.icon), h('span', { class: 'ttsetbody' },
          h('span', { class: 'ttsetl', text: c.title }),
          c.blurb ? h('span', { class: 'ttsetd', text: c.blurb }) : null),
          h('span', { class: 'ttsetchev', attrs: { 'aria-hidden': 'true' }, text: '›' })));
      }
      list.appendChild(card);
    }
    function goHome() {
      level = 'home';
      openCat = '';
      query = '';
      search.value = '';
      hit = 0;
      paint();
    }
    let socialOn = false;
    let socialAsked = false;
    function dimSocial() {
      if (!list.querySelectorAll) return;
      const nodes = list.querySelectorAll('[data-tt-gate="social"]');
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if ('disabled' in el) el.disabled = !socialOn;
        if (el.setAttribute) {
          el.setAttribute('aria-disabled', socialOn ? 'false' : 'true');
          if (!socialOn) el.setAttribute('title', 'Turn Social on to use this');
        }
      }
    }
    function askSocial() {
      dimSocial();
      const apply = (d) => {
        socialOn = !!(d && d.state === 'on');
        dimSocial();
      };
      if (socialCache) { apply(socialCache); return; }
      if (socialFlight) { socialFlight.then(apply).catch(() => {}); return; }
      if (socialAsked || typeof fetch !== 'function') return;
      socialAsked = true;
      fetch('/__termtether/social', { cache: 'no-store' }).then((r) => r.json()).then(apply).catch(() => {});
    }
    function paint() {
      const backKeep = D().keep(list);
      const searchOn = document.activeElement === search;
      const caret = searchOn && typeof search.selectionStart === 'number' ? search.selectionStart : null;
      clear(nav);
      clear(list);
      sink = list;
      curSection = '';
      order = [];
      meta = {};
      stampQ = [];
      showList();
      const ids = [];
      const home = phone && level === 'home';
      const phoneCards = [];
      if (sectionBack && sectionBack.remove) sectionBack.remove();
      sectionBack = null;
      if (phone && level === 'page') {
        sectionBack = h('button', {
          class: 'ttsetback', type: 'button', text: '‹ Settings', attrs: { 'aria-label': 'Back' },
          on: { click: () => goHome() },
        });
        main.insertBefore(sectionBack, head);
      }
      placeSearch();
      item.category = (c) => {
        if (!c || item.skipCategories) return;
        ids.push(c.id);
        order.push(c.id);
        meta[c.id] = c;
        if (!openCat && !home) openCat = c.id;
        if (phone) { if (home && !isOv(c)) phoneCards.push(c); return; }
        drawNav(c);
      };
      item.skipCategories = false;
      item.wantsItems = (id) => {
        curSection = id;
        if (query) return false;
        const show = isOv(meta[id]) ? (phone ? home : id === openCat)
          : phone ? (level === 'page' && id === openCat) : id === openCat;
        if (!show) return false;
        const items = (meta[id] && meta[id].items) || [];
        stampQ = [];
        for (let i = 0; i < items.length; i++) if (items[i] && items[i].id) stampQ.push(items[i].id);
        return true;
      };
      painting = true;
      item.paintKind = (it) => {
        if (!it || it.kind !== 'social') return false;
        const sw = item.switch({
          label: it.label, desc: it.desc, checked: false, pending: true, flip: false,
          onToggle: () => { if (socialToggle) socialToggle(); },
        });
        socialSw = sw;
        const wrap = sw && sw.parentNode && /\bttsetsw\b/.test(String(sw.parentNode.className || '')) ? sw.parentNode : sw;
        if (wrap && wrap.setAttribute) wrap.setAttribute('data-tt-id', 'social');
        return true;
      };
      if (api && typeof api.settingsRows === 'function') api.settingsRows(item);
      if (!query && list.querySelector && list.querySelector('[data-ttid="quickStart"]')) list.appendChild(highlight());
      if (list.querySelector) {
        const socialRow = list.querySelector('[data-tt-id="social"]');
        if (socialRow) socialPane(socialRow);
        else { socialShown = false; socialFill = null; socialSw = null; socialToggle = null; }
      }
      askSocial();
      if (openCat && ids.indexOf(openCat) < 0 && !repair) {
        painting = false;
        repair = true;
        openCat = phone ? '' : (ids[0] || '');
        level = phone ? 'home' : 'page';
        paint();
        repair = false;
        return;
      }
      ensureLive();
      const cur = meta[openCat];
      if (query) {
        titleEl.textContent = phone ? '' : 'Search';
        blurbEl.textContent = '';
        head.style.display = phone ? 'none' : '';
        drawSearch();
      } else if (home) {
        titleEl.textContent = '';
        blurbEl.textContent = '';
        head.style.display = 'none';
        const note = buildNote();
        if (note) list.appendChild(note);
        for (let i = 0; i < phoneCards.length; i++) drawCard(phoneCards[i]);
      } else if (cur) {
        titleEl.textContent = cur.title || '';
        blurbEl.textContent = cur.blurb || '';
        head.style.display = '';
        if (isOv(cur)) drawOverview();
      } else {
        titleEl.textContent = '';
        blurbEl.textContent = '';
        head.style.display = 'none';
      }
      painting = false;
      nav.style.display = phone ? 'none' : '';
      if (searchOn && search.focus) {
        try { search.focus(); } catch (e) {}
        if (caret != null && search.setSelectionRange) { try { search.setSelectionRange(caret, caret); } catch (e) {} }
      }
      backKeep();
      applyWidth();
    }
    function onKey(e) {
      if (!e || e.defaultPrevented) return;
      const onSearch = e.target === search;
      const inView = onSearch || (host.body && (host.body === e.target || (host.body.contains && host.body.contains(e.target))));
      if (!inView) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter') {
        if (phone || !onSearch || !query || !lastHits.length) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Enter') {
          const it = lastHits[Math.min(hit, lastHits.length - 1)];
          if (it) reveal(it.sectionId, it.id);
          return;
        }
        const n = lastHits.length;
        hit = e.key === 'ArrowDown' ? (hit + 1) % n : (hit + n - 1) % n;
        paint();
        return;
      }
      if (e.key !== 'Escape') return;
      if (fieldTarget(e.target) && !onSearch) return;
      if (query) { e.preventDefault(); e.stopPropagation(); query = ''; search.value = ''; hit = 0; paint(); return; }
      if (phone && level === 'page') { e.preventDefault(); e.stopPropagation(); goHome(); }
    }
    document.addEventListener('keydown', onKey);
    watchSocialPush();
    const R = window.__ttShellRetry;
    link = R && api ? R.watch(api.onConn, (kind, was, text) => {
      if (dead || (kind === 'up' && !was)) return;
      if (socialFill && socialMiss) socialFill(kind === 'up', text);
      else if (socialFill && chatMiss && chatAgain) chatAgain(text);
      if (kind !== 'up') return;
      unread.forEach((k) => { delete started[k]; });
      unread = [];
      if (hlHost && hlHost.parentNode) highlight();
      ensureLive();
    }) : null;
    const myLink = link;
    paint();
    const offTheme = typeof api.onTheme === 'function' ? api.onTheme(() => paint()) : null;
    const offRole = typeof api.onRole === 'function' ? api.onRole(() => paint()) : null;
    return {
      unmount() {
        dead = true;
        if (myLink) myLink.stop();
        if (link === myLink) link = null;
        socialMiss = chatMiss = false; chatAgain = null; chatDraft = ''; chatGen++;
        if (window.__ttOpenSettingsSection) window.__ttOpenSettingsSection = null;
        socialShown = false;
        trustDraft = '';
        trustPreview = null;
        trustNote = '';
        socialCache = null;
        socialFill = null;
        socialSw = null;
        socialToggle = null;
        socialGen++;
        if (socialEs) { try { socialEs.close(); } catch (e) {} socialEs = null; }
        if (offTheme) offTheme();
        if (offRole) offRole();
        document.removeEventListener('keydown', onKey);
        if (host.body && host.body.removeEventListener) host.body.removeEventListener('tt-settings-measure', onMeasure);
        const F = window.__ttSettingsFrame;
        if (F && F.unbind) F.unbind(frameHost);
        if (F && F.setBase) F.setBase(0);
        else if (F && F.widen) F.widen(0);
      },
      focus() {},
      repaint: paint,
    };
  }

  window.__ttSettingsView = { title: 'Settings', icon: 'settings', mount, splitRow };
})();
