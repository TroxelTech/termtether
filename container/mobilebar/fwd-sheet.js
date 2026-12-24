(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttFwdSheet) return;

  function turnOnlyCap(cap) {
    return /^\d+\.[A-Za-z0-9_-]{43}$/.test(String(cap || '')) ? String(cap) : '';
  }
  function linkFor(open, handle, fp, relayCap) {
    if (!open || !/^https:\/\/[a-z2-7]{26}\.[a-z0-9.-]+$/.test(String(open.origin || '')) || !/^[A-Za-z0-9_-]{43}$/.test(String(open.code || '')) || !handle || !fp) return '';
    const e = encodeURIComponent;
    const path = /^\/(?!\/)/.test(String(open.path || '')) ? open.path : '/';
    const r = turnOnlyCap(relayCap);
    return open.origin + path + '#v=2&h=' + e(handle) + '&c=' + e(open.code) + '&k=' + e(fp) + (r ? '&r=' + e(r) : '');
  }

  function shareLinkFor(share, handle, fp) { return linkFor(share, handle, fp, ''); }
  function span(sec) {
    const n = Number(sec) || 0;
    if (n >= 3600 && n % 3600 === 0) return (n / 3600) + (n === 3600 ? ' hour' : ' hours');
    if (n >= 60 && n % 60 === 0) return (n / 60) + (n === 60 ? ' minute' : ' minutes');
    return n + (n === 1 ? ' second' : ' seconds');
  }
  function shareNote(what, ttlSec) {
    return 'Anyone with this link can open it once, within ' + span(ttlSec) + ', to sign in to ' + what
      + ' — this app only, never your terminal. That browser can then keep using ' + what
      + ' until you revoke this share, reset with ↻ New origin (which also signs your own tabs out of the app), or ✕ Stop. '
      + 'Signing out everywhere ends it too. Treat it like a password. It works once.';
  }
  function shareLine(s) {
    const when = (ms) => { try { return new Date(ms).toLocaleString(); } catch (e) { return String(ms); } };
    if (s.unsaved) return 'Shared link · stopped, but not saved: a restart brings it back. Revoke it again';
    if (!s.redeemed) return 'Shared link · not opened yet · works until ' + when(s.expires || 0);
    return 'Shared link · opened ' + when(s.redeemed) + (s.used && s.used !== s.redeemed ? ' · last used ' + when(s.used) : '');
  }

  function idHost() {
    return String((typeof window !== 'undefined' && window.__TT_ID_HOST) || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }
  function turnCap(d) {
    const host = idHost();
    const fetchFn = (d && d.fetch) || (typeof fetch === 'function' ? fetch : null);
    if (!/^[a-z0-9.-]+$/i.test(host) || !fetchFn) return Promise.resolve('');
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const later = typeof setTimeout === 'function' ? setTimeout : function () { return 0; };
    const cancel = typeof clearTimeout === 'function' ? clearTimeout : function () {};
    const timer = later(function () { try { ctl && ctl.abort(); } catch (e) {} }, 4000);
    return fetchFn('https://' + host + '/relay-turn', { credentials: 'include', redirect: 'error', cache: 'no-store', signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r && r.ok ? r.json() : null; })
      .then(function (j) { return turnOnlyCap(j && j.relayCap); }, function () { return ''; })
      .then(function (cap) { cancel(timer); return cap; }, function () { cancel(timer); return ''; });
  }
  function openTab(port, d) {
    const w = (d.win || window).open('about:blank', '_blank');
    if (!w) { d.toast('Your browser blocked the new tab — allow pop-ups for TermTether'); return Promise.resolve(false); }
    try { w.opener = null; } catch (e) { /* empty */ }
    return Promise.all([d.post({ op: 'open', port }), turnCap(d)]).then((pair) => {
      const st = pair[0];
      const href = st && st.ok && st.open ? linkFor(st.open, st.handle, st.fp, pair[1]) : '';
      if (!href) { try { w.close(); } catch (e) {} d.toast((st && st.error) || 'This TermTether could not open that port'); return false; }
      w.location.replace(href);
      return true;
    }, () => { try { w.close(); } catch (e) {} d.toast('Could not reach this TermTether'); return false; });
  }

  const routeGet = () => fetch('/__termtether/forwards', { cache: 'no-store' }).then((r) => {
    if (!r.ok) { const e = new Error('http ' + r.status); e.status = r.status; throw e; }
    return r.json();
  });
  const routePost = (body) => fetch('/__termtether/forwards', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json().catch(() => ({})).then((d) => (r.status === 503 && d && d.error === 'unreachable' ? { ok: false, error: 'Could not reach this TermTether' } : d)));

  const NOTE = 'Open a web app running on this TermTether (for example Netdata on port 19999) in its own browser tab. Only ports you add here are reachable, only by people this TermTether allows, and each opens on its own separate origin.';

  function css(doc) {
    if (!doc.head || doc.getElementById('ttfwdcss')) return;
    const st = doc.createElement('style'); st.id = 'ttfwdcss';
    st.textContent = '.ttfwdib{flex:0 0 auto;display:inline-grid!important;place-items:center;width:auto!important;min-width:28px;min-height:28px;padding:0 6px!important;text-align:center!important;font-size:15px!important;line-height:1}'
      + '.ttfwdib svg{width:14px;height:14px;stroke:currentColor;fill:none}'
      + '.ttsetpage,.ttsetpb{background:var(--ttside);color:var(--tttext)}'
      + '.ttsetpb button.c7it.ttfwdib{background:var(--ttkey);color:var(--ttaccent)}'
      + '.ttfwdib.ttfwdlock{color:var(--ttgreen,#3fb950)!important}.ttfwdib.ttfwdunlock{color:var(--ttwarn,#e0a040)!important}.ttfwdib.ttfwdlockq{color:var(--ttmute,inherit)!important}'
      + '.ttfwdib.ttfwdwarn{color:var(--ttwarn,#e0a040)!important}'
      + '.ttfwdib.ttfwdarmed,.ttfwdact.ttfwdarmed{color:var(--ttred,#e05050)!important;border-color:var(--ttred,#e05050)!important}'
      + '.ttfwdmodal .ttfwdib{background:transparent;border:0;border-radius:4px;color:inherit;cursor:pointer}.ttfwdmodal .ttfwdib:hover,.ttfwdmodal .ttfwdib:focus-visible{background:var(--tthover,rgba(255,255,255,.08))}'
      + '@media (pointer:coarse){.ttfwdib{min-width:32px;min-height:32px}.ttfwdib svg{width:18px;height:18px}}';
    doc.head.appendChild(st);
  }
  function glyph(btn, name, text) {
    const I = typeof window !== 'undefined' && window.__ttShellIcons;
    if (I && typeof I.icon === 'function') btn.appendChild(I.icon(name)); else btn.textContent = text;
  }
  function iconButton(doc, name, text, label, cls) {
    const b = doc.createElement('button');
    b.type = 'button'; b.className = (cls ? cls + ' ' : '') + 'ttfwdib'; b.title = label; b.setAttribute('aria-label', label);
    glyph(b, name, text);
    return b;
  }

  function about(doc, opener) {
    const prev = opener || doc.activeElement;
    const el = (tag, cls, text) => { const x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
    const ov = el('div', 'ttfwdmodal');
    ov.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:16px';
    const box = el('div', 'ttfwdabout');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'ttfwdabouth');
    box.style.cssText = 'max-width:420px;width:100%;background:var(--ttside,#1f1f1f);color:var(--tttext,#ddd);border:1px solid var(--ttline2,#444);border-radius:10px;padding:12px 14px 14px;box-shadow:0 8px 32px rgba(0,0,0,.4)';
    const hd = el('div'); hd.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px';
    const t = el('div', null, 'HTTP Forwarding'); t.id = 'ttfwdabouth'; t.style.cssText = 'flex:1;font-weight:600';
    const x = iconButton(doc, 'x', '×', 'Close', 'c7it');
    hd.appendChild(t); hd.appendChild(x); box.appendChild(hd);
    const p = el('p', 'ttfwdnote', NOTE); p.style.cssText = 'margin:0;font-size:13px;line-height:1.5;color:var(--ttsoft,inherit)';
    box.appendChild(p); ov.appendChild(box);
    let open = true;
    function onKey(e) {
      if (!ov.parentNode) { doc.removeEventListener('keydown', onKey, true); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Tab') {
        const f = box.querySelectorAll('button');
        if (!f.length) return;
        const i = Array.prototype.indexOf.call(f, doc.activeElement);
        const n = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i < 0 || i >= f.length - 1 ? 0 : i + 1);
        e.preventDefault(); e.stopPropagation(); f[n].focus();
      }
    }
    function close() {
      if (!open) return; open = false;
      doc.removeEventListener('keydown', onKey, true);
      if (ov.parentNode) ov.parentNode.removeChild(ov);
      if (prev && typeof prev.focus === 'function') { try { prev.focus(); } catch (e) {} }
    }
    x.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); close(); });
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) { e.preventDefault(); close(); } });
    doc.addEventListener('keydown', onKey, true);
    css(doc);
    doc.body.appendChild(ov);
    x.focus();
    return { close };
  }

  function panel(host, d) {
    const doc = host.ownerDocument || document;
    const el = (tag, cls, text) => { const x = doc.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
    const get = d.get || routeGet, post = d.post || routePost;
    css(doc);
    const root = el('div', 'ttfwd'); host.appendChild(root);
    const list = el('div'); root.appendChild(list);
    let last = null, formOpen = false, editing = null, sharing = null;
    let ordering = false, moved = '';
    const endShare = () => { if (sharing) { clearTimeout(sharing.timer); sharing = null; } };
    const repaint = () => { if (last) paint(last); };

    const after = (okMsg) => (st) => {
      if (st && st.ports) paint(st);
      if (typeof okMsg === 'function') okMsg = okMsg(st);
      if (st && st.ok) d.toast(st.entry && st.entry.warn ? okMsg + ' — ⚠ ' + st.entry.warn : okMsg);
      else d.toast((st && st.error) || 'Could not change forwarding');
    };

    function confirmIcon(btn, label, armedLabel, hint, fn) {
      let armed = false, t = null;
      const reset = () => { armed = false; clearTimeout(t); btn.classList.remove('ttfwdarmed'); btn.title = label; btn.setAttribute('aria-label', label); };
      d.onTap(btn, () => {
        if (armed) { reset(); fn(); return; }
        armed = true; btn.classList.add('ttfwdarmed');
        btn.title = armedLabel + ' ' + hint; btn.setAttribute('aria-label', armedLabel + ' ' + hint);
        d.toast(armedLabel + ' ' + hint);
        t = setTimeout(reset, 3000);
      });
    }

    function lockIcon(p, key, what) {
      if (p.scheme !== 'https') return null;
      const t = p.tls || null, st = t && t.state;
      const host = p.host === '127.0.0.1' ? 'localhost' : p.host;
      let b;
      if (st === 'changed' || st === 'untrusted' || (st === 'unreachable' && !p.pin)) {
        const why = st === 'changed' ? 'Certificate changed' : st === 'untrusted' ? 'Certificate not trusted (' + (t.why || 'unknown') + ')' : 'Could not reach the target to check its certificate';
        if (t.fp && st !== 'unreachable') {
          const lbl = st === 'changed' ? 'Trust the new certificate' : 'Trust this certificate';
          const label = why + ' · SHA-256 ' + t.fp + ' — ' + lbl;
          b = iconButton(doc, 'unlock', '🔓', label, 'c7it ttfwdunlock');
          confirmIcon(b, label, lbl + ' — Confirm?', 'Only a certificate with SHA-256 ' + t.fp + ' will be accepted',
            () => post({ op: 'trust', port: key, fp: t.fp }).then(after('Trusted the certificate of ' + what)));
        } else {
          b = iconButton(doc, 'unlock', '🔓', why + ' — Read certificate', 'c7it ttfwdunlock');
          d.onTap(b, () => post({ op: 'inspect', port: key }).then(after('Read the certificate of ' + what)));
        }
        return b;
      }
      const label = p.pin ? 'HTTPS · pinned certificate SHA-256 ' + p.pin
        : st === 'verified' ? 'HTTPS · certificate verified for ' + host
          : 'HTTPS · certificate not checked yet';
      b = iconButton(doc, 'lock', '🔒', label, 'c7it ' + (p.pin || st === 'verified' ? 'ttfwdlock' : 'ttfwdlockq'));
      d.onTap(b, () => d.toast(label));
      return b;
    }

    function cleartextNote(p) {
      return p.cleartext && p.scheme !== 'https' && p.suggest !== 'https'
        ? 'Plain HTTP · not encrypted between this TermTether and ' + (p.host || 'the target') + ' — add it as https:// if it serves HTTPS' : '';
    }
    function tlsLine(p, key, what) {
      const t = p.tls || null;
      let text = '', warn = false, act = null;
      if (p.scheme === 'https') {
        if (!(t && t.state === 'changed')) return null;
        warn = true; text = '⚠ HTTPS · certificate CHANGED — refused.' + (t.fp ? ' Now SHA-256 ' + t.fp : '') + (p.pin ? ' (trusted: ' + p.pin + ')' : '');
      } else if (p.suggest === 'https') { warn = true; text = '⚠ This port answered like an HTTPS server'; act = 'switch'; }
      else return null;
      const line = el('div', 'ttfwdtls'); line.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;padding:4px 4px 0;color:' + (warn ? 'var(--ttwarn,#e0a040)' : 'var(--ttmute,inherit)');
      const tx = el('span', null, text); tx.style.cssText = 'flex:1 1 200px;min-width:0;overflow-wrap:anywhere';
      line.appendChild(tx);
      if (act === 'switch') {
        const b = el('button', 'c7it ttfwdact', 'Switch to HTTPS'); b.type = 'button'; b.style.cssText = 'width:auto;flex:0 0 auto;padding:2px 8px;font-size:12px';
        d.onTap(b, () => post({ op: 'scheme', port: key, scheme: 'https' }).then(after(what + ' now forwarded over HTTPS')));
        line.appendChild(b);
      }
      return line;
    }

    const inp = (ph, w, type) => { const i = el('input'); i.placeholder = ph; i.type = type || 'text'; i.style.cssText = 'flex:1 1 ' + w + ';min-width:0;padding:8px;border-radius:6px;border:1px solid var(--ttdim);background:transparent;color:inherit'; return i; };
    const textBtn = (text, label) => { const b = el('button', 'c7it', text); b.type = 'button'; b.style.cssText = 'width:auto;flex:0 0 auto'; if (label) b.setAttribute('aria-label', label); return b; };

    function editForm(p, key, what) {
      const form = el('div', 'ttfwdedit'); form.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
      form.setAttribute('aria-label', 'Edit ' + what);
      const name = inp('Name (optional)', '120px'); name.value = p.name || ''; name.setAttribute('aria-label', 'Name');
      const path = inp('Open at (e.g. /v3/)', '120px'); path.value = p.path || '/'; path.setAttribute('aria-label', 'Open at');
      const save = textBtn('Save', 'Save ' + what), cancel = textBtn('Cancel', 'Cancel editing ' + what);
      const doSave = () => post({ op: 'edit', port: key, name: name.value, path: path.value }).then((st) => {
        if (st && st.ok) editing = null;
        after('Saved ' + what)(st);
      });
      const doCancel = () => { editing = null; repaint(); };
      d.onTap(save, doSave); d.onTap(cancel, doCancel);
      form.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); doCancel(); }
        else if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') { e.preventDefault(); doSave(); }
      });
      form.appendChild(name); form.appendChild(path); form.appendChild(save); form.appendChild(cancel);
      [p.warn ? '⚠ ' + p.warn : '', cleartextNote(p)].filter(Boolean).forEach((t) => {
        const n = el('div', 'ttfwdeditnote', t);
        n.style.cssText = 'flex:1 1 100%;font-size:12px;overflow-wrap:anywhere;color:' + (t.charAt(0) === '⚠' ? 'var(--ttwarn,#e0a040)' : 'var(--ttmute,inherit)');
        form.appendChild(n);
      });
      return { form, name };
    }

    function share(p, key, what) {
      return post({ op: 'share', port: key }).then((st) => {
        const href = st && st.ok && st.share ? shareLinkFor(st.share, st.handle, st.fp) : '';
        if (!href) { d.toast((st && st.error) || 'This TermTether could not make a share link'); return false; }
        endShare();
        const ttl = Number(st.share.ttlSec) || 3 * 3600;
        sharing = { key: String(key), label: p.label, id: st.share.id, href, note: shareNote(p.name || what, ttl), timer: setTimeout(() => {
          if (sharing && sharing.href === href) { sharing.expired = true; repaint(); }
        }, ttl * 1000) };
        if (st.ports) paint(st); else repaint();
        copy(href, 'Copied a one-time link to ' + what);
        return true;
      }, () => { d.toast('Could not reach this TermTether'); return false; });
    }
    function copy(text, okMsg) {
      const c = (d.win || window).navigator && (d.win || window).navigator.clipboard;
      if (!c || typeof c.writeText !== 'function') { d.toast('Copy the link below'); return; }
      Promise.resolve().then(() => c.writeText(text)).then(() => d.toast(okMsg), () => d.toast('Copy the link below'));
    }
    function shareBox(p, key, what) {
      const box = el('div', 'ttfwdshare');
      box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'One-time link to ' + what);
      box.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px;padding:8px;border:1px solid var(--ttline2,#444);border-radius:6px;font-size:12px';
      const done = textBtn('Done', 'Close the share link for ' + what);
      d.onTap(done, () => { endShare(); repaint(); });
      if (sharing.expired) {
        const n = el('div', 'ttfwdsharenote', 'That one-time link expired unopened, so it opens nothing. Make a new one with the share button.');
        n.style.cssText = 'flex:1 1 200px;min-width:0;color:var(--ttmute,inherit)';
        box.appendChild(n); box.appendChild(done);
        return box;
      }
      const link = el('div', 'ttfwdsharelink', sharing.href);
      link.style.cssText = 'flex:1 1 100%;min-width:0;font-family:monospace;overflow-wrap:anywhere;user-select:all;-webkit-user-select:all';
      const cp = textBtn('Copy link', 'Copy the one-time link to ' + what);
      const href = sharing.href;
      d.onTap(cp, () => copy(href, 'Copied a one-time link to ' + what));
      const rotLabel = 'New origin for ' + what + ' (ends shared access)';
      const rot = el('button', 'c7it ttfwdact', '↻ New origin'); rot.type = 'button'; rot.style.cssText = 'width:auto;flex:0 0 auto';
      rot.title = rotLabel; rot.setAttribute('aria-label', rotLabel);
      confirmIcon(rot, rotLabel, '↻ New origin — Confirm?', 'Ends every shared link and session for this app, and signs your own tabs out of it', () => post({ op: 'rotate', port: key }).then((st) => { if (st && st.ok) endShare(); after(what + ' moved to a new origin — shared access ended')(st); }));
      const rvl = 'Revoke this shared link to ' + what;
      const rv = el('button', 'c7it ttfwdact', 'Revoke'); rv.type = 'button'; rv.style.cssText = 'width:auto;flex:0 0 auto';
      rv.title = rvl; rv.setAttribute('aria-label', rvl);
      const sid = sharing.id;
      confirmIcon(rv, rvl, 'Revoke — Confirm?', 'This link and whoever opened it lose access; your own tabs are not affected', () => post({ op: 'unshare', port: key, id: sid }).then((st) => { if (st && st.ok) endShare(); after('Revoked a shared link to ' + what)(st); }));
      const note = el('div', 'ttfwdsharenote', sharing.note);
      note.style.cssText = 'flex:1 1 100%;min-width:0;line-height:1.4;color:var(--ttsoft,inherit)';
      box.appendChild(link); box.appendChild(cp); box.appendChild(rv); box.appendChild(rot); box.appendChild(done); box.appendChild(note);
      return box;
    }

    function syncLine(p, st, target) {
      if (!p.via && !p.nosync) return null;
      const ln = el('div', 'ttfwdsync'); ln.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;padding:4px 4px 0;color:var(--ttmute,inherit)';
      if (p.via) {
        const w = p.via.words || 'another of your boxes';
        const chip = el('span', 'ttfwdvia', 'From ' + w);
        chip.title = 'Added on your box ' + w + ' by box sync. On this box it forwards this box\'s own ' + target + '.';
        chip.style.cssText = 'padding:1px 6px;border:1px solid var(--ttline2,#444);border-radius:9px';
        ln.appendChild(chip);
      }
      if (p.nosync) {
        ln.appendChild(el('span', 'ttfwdlocal', 'This box only'));
        if (st.syncing) {
          const b = textBtn('Sync again', 'Sync ' + target + ' with your other boxes again');
          d.onTap(b, () => post({ op: 'resync', key: p.key }).then(after('Syncing ' + target + ' again')));
          ln.appendChild(b);
        }
      }
      return ln;
    }
    const AWAY_WHY = { denied: 'this box never forwards that port', unresolved: 'host not found here', full: 'list full here', unreadable: 'list unreadable here', held: 'waiting for you' };
    function awayList(rows) {
      const box = el('div', 'ttfwdaway'); box.style.cssText = 'font-size:12px;padding:4px;color:var(--ttmute,inherit)';
      box.appendChild(el('div', null, 'From your other boxes, not on this box:'));
      for (const r of rows) {
        const ln = el('div', 'ttfwdawayrow'); ln.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding-top:4px';
        ln.appendChild(el('span', null, (r.name ? r.name + ' — ' : '') + r.target + ' (' + (AWAY_WHY[r.why] || 'not applied') + ')'));
        if (r.why === 'held') {
          const yes = textBtn('Forward here', 'Forward ' + r.target + ' on this box');
          const no = textBtn('Not here', 'Keep ' + r.target + ' off this box');
          d.onTap(yes, () => post({ op: 'adopt', key: r.key }).then(after('Forwarding ' + r.target)));
          d.onTap(no, () => post({ op: 'dismiss', key: r.key }).then(after('Kept ' + r.target + ' off this box')));
          ln.appendChild(yes); ln.appendChild(no);
        }
        box.appendChild(ln);
      }
      return box;
    }

    function paint(st) {
      last = st;
      if (sharing && !(st && st.canShare && (st.ports || []).some((p) => String(!p.target || p.target === String(p.port) ? p.port : p.target) === sharing.key && p.label === sharing.label))) endShare();
      list.textContent = '';
      if (!st || !st.enabled) {
        list.appendChild(el('div', null, 'HTTP forwarding is not available on this TermTether’s tier yet.')).style.cssText = 'color:var(--ttmute);padding:4px';
        return;
      }
      if (ordering) { paintOrder(st); return; }
      let focusEl = null;
      for (const p of st.ports) {
        const wrap = el('div', 'ttfwdport'); wrap.style.cssText = 'margin:0 0 12px';
        const where = p.display || ('localhost:' + p.port);
        const local = !p.target || p.target === String(p.port);
        const key = local ? p.port : p.target;
        const what = local ? 'port ' + p.port : where;
        if (editing != null && String(editing) === String(key)) {
          const f = editForm(p, key, what);
          wrap.appendChild(f.form); list.appendChild(wrap); focusEl = f.name;
          continue;
        }
        const row = el('div', 'ttfwdrow'); row.style.cssText = 'display:flex;align-items:stretch;gap:4px';
        const label = (p.name || (local ? 'Port ' + p.port : where)) + (p.name || local ? ' — ' + where : '') + (p.path !== '/' ? p.path : '');
        const open = el('button', 'c7it c7win', '↗ ' + label);
        const note = cleartextNote(p);
        open.type = 'button'; open.title = 'Open ' + label + (note ? '\n' + note : ''); open.style.cssText = 'display:block;flex:1 1 auto;min-width:0;width:auto;text-align:left';
        d.onTap(open, () => { openTab(key, { post, toast: d.toast, win: d.win }); });
        const lock = lockIcon(p, key, what);
        const ed = iconButton(doc, 'pencil', '✎', 'Edit ' + what, 'c7it');
        d.onTap(ed, () => { editing = key; repaint(); });
        const rot = iconButton(doc, 'refresh', '↻', 'New origin for ' + what, 'c7it');
        confirmIcon(rot, 'New origin for ' + what, '↻ New origin — Confirm?', 'Signs the app out and clears what it stored in the browser', () => post({ op: 'rotate', port: key }).then(after((local ? 'Port ' + p.port : where) + ' moved to a new origin')));
        let sh = null;
        if (st.canShare) {
          sh = iconButton(doc, 'send', '🔗', 'Share a one-time link to ' + what, 'c7it ttfwdsharebtn');
          d.onTap(sh, () => share(p, key, what));
        }
        const rm = iconButton(doc, 'x', '×', 'Stop forwarding ' + what, 'c7it');
        rm.style.color = 'var(--ttmute)';
        const rmHint = st.syncing && !p.nosync
          ? 'Stop forwarding ' + (p.name || what) + ' on this box and on your other boxes that sync HTTP forwarding rules? Links and shared links to it stop working.'
          : 'Open tabs for this app stop working';
        confirmIcon(rm, 'Stop forwarding ' + what, '✕ Stop — Confirm?', rmHint, () => post({ op: 'remove', port: key }).then(after('Stopped forwarding ' + what)));
        if (p.unsaved) {
          const off = el('div', 'ttfwdunsaved', label + ': stopped, but not saved. A restart brings it back. Stop it again'); off.style.cssText = 'flex:1 1 auto;min-width:0;padding:4px;overflow-wrap:anywhere;color:var(--ttmute,inherit)';
          row.appendChild(off); row.appendChild(rm); wrap.appendChild(row); list.appendChild(wrap);
          continue;
        }
        let wb = null;
        if (p.warn) {
          const wt = '⚠ ' + p.warn;
          wb = iconButton(doc, 'warn', '⚠', wt, 'c7it ttfwdwarn');
          d.onTap(wb, () => d.toast(wt));
        }
        row.appendChild(open); if (wb) row.appendChild(wb); if (lock) row.appendChild(lock); row.appendChild(ed); if (sh) row.appendChild(sh); row.appendChild(rot); row.appendChild(rm); wrap.appendChild(row);
        if (sharing && sharing.key === String(key)) wrap.appendChild(shareBox(p, key, what));
        if (st.canShare && Array.isArray(p.shares)) {
          for (const s of p.shares) {
            const ln = el('div', 'ttfwdshareitem'); ln.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;padding:4px 4px 0;color:var(--ttmute,inherit)';
            const tx = el('span', null, shareLine(s)); tx.style.cssText = 'flex:1 1 200px;min-width:0;overflow-wrap:anywhere';
            const rl = 'Revoke this shared link to ' + what;
            const rv = el('button', 'c7it ttfwdact', 'Revoke'); rv.type = 'button'; rv.style.cssText = 'width:auto;flex:0 0 auto;padding:2px 8px;font-size:12px';
            rv.title = rl; rv.setAttribute('aria-label', rl);
            confirmIcon(rv, rl, 'Revoke — Confirm?', 'Whoever opened it loses access to ' + what + ' at once; your own tabs are not affected', () => post({ op: 'unshare', port: key, id: s.id }).then((r) => { if (r && r.ok && sharing && sharing.id === s.id) endShare(); after('Revoked a shared link to ' + what)(r); }));
            ln.appendChild(tx); ln.appendChild(rv); wrap.appendChild(ln);
          }
        }
        const tl = tlsLine(p, key, what);
        if (tl) wrap.appendChild(tl);
        const sl = syncLine(p, st, local ? 'port ' + p.port : where);
        if (sl) wrap.appendChild(sl);
        list.appendChild(wrap);
      }
      if (Array.isArray(st.synced) && st.synced.length) list.appendChild(awayList(st.synced));
      const empty = !st.ports.length;
      if (!formOpen && !empty) { if (focusEl) focusEl.focus(); return; }
      const form = el('div', 'ttfwdform'); form.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:4px';
      const port = inp('Port (e.g. 19999)', '110px'); port.autocapitalize = 'off'; port.spellcheck = false; port.setAttribute('autocomplete', 'off');
      const name = inp('Name (optional)', '120px');
      const path = inp('Open at (e.g. /v3/)', '120px');
      const add = el('button', 'c7it', '＋ Forward'); add.type = 'button';
      d.onTap(add, () => {
        const v = String(port.value || '').trim();
        return post({ op: 'add', port: /^\d{1,5}$/.test(v) ? Number(v) : v, name: name.value, path: path.value }).then((r) => {
          if (r && r.ok) formOpen = false;
          after((s) => (s && s.entry && ((s.entry.target && s.entry.target !== String(s.entry.port)) || s.entry.scheme === 'https') ? 'Forwarding ' + s.entry.display : 'Forwarding port ' + v))(r);
        });
      });
      form.appendChild(port); form.appendChild(name); form.appendChild(path); form.appendChild(add);
      if (!empty) {
        const cancel = textBtn('Cancel', 'Cancel adding a forward');
        d.onTap(cancel, () => { formOpen = false; repaint(); });
        form.appendChild(cancel);
      }
      list.appendChild(form);
      if (focusEl) focusEl.focus(); else if (formOpen) port.focus();
    }

    function paintOrder(st) {
      const n = st.ports.length;
      if (n < 2) list.appendChild(el('div', 'ttnote', n ? 'Only one forward, so there is nothing to reorder.' : 'Nothing is forwarded yet.'));
      let fx = null;
      st.ports.forEach((p, i) => {
        const where = p.display || ('localhost:' + p.port);
        const local = !p.target || p.target === String(p.port);
        const key = local ? p.port : p.target;
        const name = p.name || (local ? 'Port ' + p.port : where);
        const row = el('div', 'ttfwdord'); row.style.cssText = 'display:flex;gap:6px;align-items:center;margin:3px 0';
        const lab = el('div', null, name + (p.name ? ' — ' + where : '')); lab.style.cssText = 'flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
        row.appendChild(lab);
        const bs = [['▲', -1, ' up'], ['▼', 1, ' down']].map(([g, dir, w]) => {
          const b = el('button', 'c7it ttfwdmv', g), al = 'Move ' + name + w, off = i + dir < 0 || i + dir >= n;
          b.type = 'button'; b.title = al; b.setAttribute('aria-label', al); b.disabled = off;
          b.style.cssText = 'flex:0 0 auto;width:46px;min-width:46px;margin:0;text-align:center' + (off ? ';opacity:.3' : '');
          if (!off) d.onTap(b, () => { moved = String(key) + dir; return post({ op: 'move', port: key, to: i + dir }).then((r) => { if (r && r.ports) paint(r); if (!r || !r.ok) d.toast((r && r.error) || 'Could not move ' + name); }, () => d.toast('Could not reach this TermTether')); });
          row.appendChild(b);
          return b;
        });
        const hit = bs.findIndex((b) => moved === String(key) + (b.textContent === '▲' ? -1 : 1));
        if (hit >= 0) fx = bs[hit].disabled ? bs[1 - hit] : bs[hit];
        list.appendChild(row);
      });
      if (fx && fx.focus) fx.focus();
    }
    function orderToggle(on) {
      if (!last || !last.enabled) return false;
      ordering = on == null ? !ordering : !!on; moved = '';
      if (ordering) { editing = null; formOpen = false; }
      if (d.onOrder) d.onOrder(ordering);
      repaint();
      return ordering;
    }

    function addToggle() {
      if (!last || !last.enabled) return;
      if (ordering) orderToggle(false);
      formOpen = !formOpen;
      repaint();
    }

    const R = window.__ttShellRetry;
    let retry = null;
    const live = () => root.isConnected !== false;
    const stopRetry = () => { if (retry) { retry.stop(); retry = null; } };
    function failed(f) {
      list.textContent = '';
      if (f && f.wait) { list.appendChild(R.note(f.text)); return; }
      list.appendChild(el('div', 'ttnote ttwarn', 'Could not reach this TermTether' + (f ? ': ' + f.cause + ' — retrying in ' + f.secs + 's' : '.')));
      if (retry) { const b = textBtn('↻ Retry', 'Retry loading HTTP forwarding'); d.onTap(b, () => retry && retry.retryNow()); list.appendChild(b); }
    }
    function reload() {
      return Promise.resolve().then(get).then((st) => { stopRetry(); paint(st); }, (e) => {
        if (!live()) { stopRetry(); return; }
        const cause = R ? R.causeText(e) : '';
        if (last) { d.toast('Could not reach this TermTether' + (cause ? ': ' + cause : '')); return; }
        if (R && !retry) retry = R.make({ attempt: () => (live() ? reload() : stopRetry()), onConn: d.onConn, onLink: (f) => (live() ? failed(f) : stopRetry()) });
        failed(retry && retry.failed(e));
      });
    }
    reload();
    return { reload, info: (opener) => about(doc, opener), add: addToggle, reorder: orderToggle };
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
    try { if (spec.keep && page.dataset) page.dataset.ttkeep = spec.keep; } catch (e) {}
    try { if (spec.title && page.dataset) page.dataset.ttpage = spec.title; } catch (e1) {}
    const back = doc.createElement('button');
    back.type = 'button';
    back.className = 'ttsetback';
    try { back.setAttribute('aria-label', 'Back'); } catch (e2) {}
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
  function show(d) {
    const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; };
    const box = settingsBox({ title: 'HTTP Forwarding', category: 'TermTether', onBack: () => d.back() });
    const hd = el('div', 'c7hd'); hd.style.cssText = 'display:flex;align-items:center;gap:8px';
    const ht = el('span', null, 'HTTP Forwarding'); ht.style.cssText = 'flex:1;color:var(--tttext);font-size:14px;font-weight:600';
    const ab = iconButton(document, 'plus', '＋', 'Add a forward', 'c7it');
    const ib = iconButton(document, 'info', 'ⓘ', 'About HTTP forwarding', 'c7it');
    const ob = iconButton(document, 'sort', '⇅', 'Reorder', 'c7it');
    ob.setAttribute('aria-pressed', 'false');
    hd.appendChild(ht); hd.appendChild(ob); hd.appendChild(ab); hd.appendChild(ib); box.appendChild(hd);
    const p = panel(box, Object.assign({}, d, { onOrder: (on) => { ob.setAttribute('aria-pressed', String(on)); ob.title = on ? 'Done reordering' : 'Reorder'; ob.setAttribute('aria-label', ob.title); } }));
    d.onTap(ob, () => p.reorder());
    d.onTap(ab, () => p.add());
    d.onTap(ib, () => p.info(ib));
    const cl = el('button', 'c7close', 'Back'); cl.type = 'button'; d.onTap(cl, () => d.back()); box.appendChild(cl);
  }

  window.__ttFwdSheet = { linkFor, shareLinkFor, shareNote, openTab, panel, about, show };
})();
