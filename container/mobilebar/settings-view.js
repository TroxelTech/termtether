(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__ttSettingsView) return;
  const D = () => window.__ttShellDom;
  const CATKEY = 'ttset:cat';
  const STACK_BELOW = 640;
  const NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    tt: ['M3 5h18v6H3z', 'M3 13h18v6H3z', 'M7 8h.01', 'M7 16h.01'],
    sec: ['M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z'],
    notify: ['M6 16V11a6 6 0 1 1 12 0v5l2 2H4z', 'M10 20a2 2 0 0 0 4 0'],
    look: ['M12 3a9 9 0 1 0 0 18V3z'],
    input: ['M3 6h18v12H3z', 'M7 10h.01', 'M12 10h.01', 'M17 10h.01', 'M8 14h8'],
    files: ['M3 7h6l2 2h10v8H3z'],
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

  function loadCat() {
    try { return localStorage.getItem(CATKEY) || ''; } catch (e) { return ''; }
  }
  function saveCat(id) {
    try {
      if (id) localStorage.setItem(CATKEY, id);
      else localStorage.removeItem(CATKEY);
    } catch (e) {}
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
      '.ttui .ttsetcard.ttdanger .ttset,.ttui .ttsetcard.ttdanger .ttsetl{color:var(--ttred)}',
      '.ttui .ttset.ttwarn{color:var(--ttred)}',
      '.ttui .ttsetsw{padding:10px 14px;border-top:1px solid var(--ttline)}',
      '.ttui .ttsetsw .ttsetd{margin:2px 0 0}',
      '.ttui .ttcheck{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border-top:1px solid var(--ttline)}',
      '.ttui .ttsetbody{flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-start}',
      '.ttui .ttsetact{flex:none;border:1px solid var(--ttline2);background:var(--ttkey);color:var(--tttext);border-radius:8px;padding:8px 12px;font:600 13px system-ui,sans-serif;cursor:pointer;min-height:36px}',
      '.ttui .ttsetact:disabled{opacity:.45;cursor:default}',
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

    let openCat = loadCat();
    if (phone && openCat === 'overview') openCat = '';
    let level = phone ? (openCat ? 'page' : 'home') : 'page';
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
      if (c.id === 'account') {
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
    function job(key, fn) { if (started[key]) return; started[key] = true; fn(); }
    function ensureLive() {
      const has = indexItems();
      if (has.confirmCloses && !Object.prototype.hasOwnProperty.call(live, 'confirmCloses') && api && typeof api.confirmCloses === 'function') {
        setLive('confirmCloses', !!api.confirmCloses());
      }
      if (!isOwner()) return;
      if (has.updates) job('version', () => {
        const p = api && typeof api.serverVersion === 'function' ? Promise.resolve().then(() => api.serverVersion()) : req('/__termtether/server-version');
        p.then((v) => { if (v && v.installed) { tileVal.version = String(v.installed); refreshChrome(); } }, () => {});
      });
      if (has.autoUpdate) job('updates', () => {
        req('/__termtether/autoupdate').then((d) => {
          if (!d || typeof d.on !== 'boolean') return;
          tileVal.updates = d.on ? 'Automatic' : 'Manual';
          refreshChrome();
        }, () => {});
      });
      if (has.share) job('guests', () => {
        req('/__termtether/share').then((d) => {
          if (!d || !Array.isArray(d.shares)) return;
          const n = d.shares.length;
          tileVal.guests = n === 1 ? '1 guest' : (n + ' guests');
          refreshChrome();
        }, () => {});
      });
      if (has.collab) job('collab', () => {
        req('/__termtether/collab/setup').then((d) => { if (d && typeof d.collab === 'boolean') setLive('collab', d.collab); }, () => {});
      });
      if (has.notifications) job('mute', () => {
        req('/__termtether/mute').then((d) => {
          if (!d || typeof d.muted !== 'boolean') return;
          tileVal.notifications = d.muted ? 'Off' : 'On';
          refreshChrome();
        }, () => {});
      });
      if (has.boxMcp) job('agents', () => {
        req('/__termtether/box-mcp').then((d) => {
          if (!d || !Array.isArray(d.registered)) return;
          tileVal.agents = d.registered.length + ' connected';
          refreshChrome();
        }, () => {});
      });
      if (has.deleteWarn) job('settings', () => {
        req('/__termtether/settings').then((d) => {
          const rows = d && d.settings;
          if (!rows || !rows.length) return;
          for (let i = 0; i < rows.length; i++) {
            if (rows[i] && rows[i].key === 'files.deleteWarn' && typeof rows[i].value === 'boolean') setLive('deleteWarn', rows[i].value);
          }
        }, () => {});
      });
      if (has.telemetryToggle) job('telemetry', () => {
        req('/__termtether/telemetry').then((d) => { if (d && typeof d.off === 'boolean') setLive('telemetryToggle', !d.off); }, () => {});
      });
      if (has.devBuilds) job('dev', () => {
        req('/__termtether/dev-usage').then((d) => {
          if (!d || d.available === false) { hideSecure.devBuilds = true; delete live.devBuilds; refreshChrome(); return; }
          if (typeof d.on === 'boolean') setLive('devBuilds', d.on);
        }, () => {});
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
    function select(id) {
      if (phone && (id === 'overview')) { goHome(); return; }
      query = '';
      search.value = '';
      openCat = id;
      if (phone) level = 'page';
      saveCat(id);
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
      saveCat(ovHome ? '' : sectionId);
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
      saveCat('');
      paint();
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
      if (api && typeof api.settingsRows === 'function') api.settingsRows(item);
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
    paint();
    const offTheme = typeof api.onTheme === 'function' ? api.onTheme(() => paint()) : null;
    const offRole = typeof api.onRole === 'function' ? api.onRole(() => paint()) : null;
    return {
      unmount() {
        dead = true;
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
