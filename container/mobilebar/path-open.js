(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttPathOpen) return;

  const PDF_INLINE = true;
  const VIEWABLE_IMAGE = /^image\/(png|jpeg|gif|webp|avif|bmp|x-icon)$/;
  const VIEWABLE_MEDIA = /^(?:video\/(?:mp4|webm)|audio\/(?:mpeg|ogg|wav|mp4))$/;

  const PATH_CH = /[\p{L}\p{N}_.~/+@%=,-]/u;

  function looksLikePath(t) {
    const s = String(t || '');
    if (!s || s.length > 1024) return false;
    if (/^~\/*$/.test(s)) return false;
    if (s.startsWith('~/')) return true;
    if (s[0] === '~') return false;
    if (!/\p{L}|\p{N}/u.test(s)) return false;
    if (s[0] === '/') return s.length > 1 && s[1] !== '/';
    if (/^\.\.?\//.test(s)) return s.length > 2;
    if (s.includes('/')) return /\p{L}/u.test(s) && !s.includes('//');
    if (/^\.[\p{L}_-][\p{L}\p{N}_.-]*$/u.test(s)) return true;
    return /^[\p{L}\p{N}_+@-][\p{L}\p{N}_.+@-]*\.[A-Za-z0-9]{1,10}$/u.test(s) && /\p{L}/u.test(s) && !s.includes('..');
  }

  function pathTokenAt(line, col) {
    const raw = String(line || '');
    const s = raw.replace(/\s+$/, '');
    const i = col > 0 ? col - 1 : 0;
    if (!s || i >= s.length || !PATH_CH.test(s[i])) return null;
    let a = i, b = i;
    while (a > 0 && PATH_CH.test(s[a - 1])) a--;
    while (b < s.length - 1 && PATH_CH.test(s[b + 1])) b++;
    let wa = a, wb = b;
    while (wa > 0 && !/\s/.test(s[wa - 1])) wa--;
    while (wb < s.length - 1 && !/\s/.test(s[wb + 1])) wb++;
    if (/:\/\/|(^|[^\p{L}\p{N}])www\./iu.test(s.slice(wa, wb + 1))) return null;
    const touchesEnd = b === s.length - 1;
    const lead = s.length - s.replace(/^\s+/, '').length;
    const atRowStart = a === lead;
    for (let k = a; k <= b; k++) {
      if (s[k] === '=' || s[k] === ',') { if (k < i) a = k + 1; else if (k > i) { b = k - 1; break; } else return null; }
    }
    let token = s.slice(a, b + 1);
    if (!/(^|\/)\.{1,2}$/.test(token)) token = token.replace(/[.,]+$/, '');
    token = token.replace(/-+$/, '');
    if (!token) return null;
    return { token, start: a, end: a + token.length - 1, touchesEnd: touchesEnd && b === s.length - 1, atRowStart };
  }

  function pathCandidates(rows, R, col, cols, extents) {
    if (!Array.isArray(rows) || R < 0 || R >= rows.length) return [];
    const hit = pathTokenAt(rows[R], col);
    if (!hit) return [];
    const trim = (r) => String(r || '').replace(/\s+$/, '');
    const extent = (i) => {
      const e = extents && extents[i];
      return typeof e === 'number' && e >= 0 ? e : trim(rows[i]).length;
    };
    const width = cols > 0 ? cols : Math.max(0, ...rows.map((_, i) => extent(i)));
    const full = (i) => extent(i) >= width - 1;
    let text = hit.token;
    let rr = R, g = 0, ends = hit.touchesEnd;
    while (ends && g++ < 8 && rr + 1 < rows.length && full(rr)) {
      const nx = trim(rows[rr + 1]);
      let w = 0; while (w < nx.length && /\s/.test(nx[w])) w++;
      let e = w; while (e < nx.length && PATH_CH.test(nx[e])) e++;
      if (e === w) break;
      text += nx.slice(w, e);
      rr++;
      ends = e === nx.length;
    }
    let rl = R, g2 = 0;
    while (hit.atRowStart && g2++ < 8 && rl - 1 >= 0 && !/^[~/]/.test(text) && full(rl - 1)) {
      const pv = trim(rows[rl - 1]);
      let s0 = pv.length; while (s0 > 0 && PATH_CH.test(pv[s0 - 1])) s0--;
      if (s0 === pv.length) break;
      text = pv.slice(s0) + text;
      rl--;
      if (s0 > 0) break;
    }
    if (!/(^|\/)\.{1,2}$/.test(text)) text = text.replace(/[.,]+$/, '');
    const out = [];
    for (const c of [text, hit.token]) if (looksLikePath(c) && !out.includes(c)) out.push(c);
    return out;
  }

  function createPathStatCache(opts) {
    const o = opts || {};
    const hitMs = o.hitMs || 10000, missMs = o.missMs || 3000, max = o.max || 200;
    const m = new Map();
    return {
      get(key, now) {
        const e = m.get(key);
        if (!e) return undefined;
        if (now - e.at > (e.val ? hitMs : missMs)) { m.delete(key); return undefined; }
        return e.val;
      },
      put(key, val, now) {
        m.delete(key);
        m.set(key, { val: val || null, at: now });
        while (m.size > max) m.delete(m.keys().next().value);
      },
      size() { return m.size; },
    };
  }

  function pdfInline(nav) {
    if (!PDF_INLINE) return false;
    const d = nav && nav.userAgentData;
    if (!d || d.mobile !== false || !Array.isArray(d.brands)) return false;
    if (/android|ios/i.test(String(d.platform || ''))) return false;
    return d.brands.some((b) => b && /^(Google Chrome|Microsoft Edge|Chromium)$/.test(String(b.brand || '')));
  }

  function createClickClaim(slop) {
    const lim = slop == null ? 4 : slop;
    let p = null;
    return {
      down(x, y, hit) { p = hit ? { x, y, hit } : null; },
      move(x, y) { if (p && (Math.abs(x - p.x) > lim || Math.abs(y - p.y) > lim)) p = null; },
      up(x, y) {
        const q = p; p = null;
        if (!q || Math.abs(x - q.x) > lim || Math.abs(y - q.y) > lim) return null;
        return q.hit;
      },
      cancel() { p = null; },
      pending() { return !!p; },
    };
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const mb = (n) => (n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

  function zipPrompt(info) {
    const n = Number(info && info.files) || 0;
    return 'Zip and download ' + String((info && (info.path || info.name)) || 'this folder') + ' (' + n + (n === 1 ? ' file, ' : ' files, ') + mb(Number(info && info.bytes) || 0) + ')?';
  }

  function zipFailMsg(name, status, error, cap) {
    const relay = typeof cap === 'number' && cap !== Infinity;
    if (error) return 'Zip failed: ' + error;
    if (status === 413 && relay) return name + ' is too big for the TURN relay (' + mb(cap) + ' max; a direct connection has no limit)';
    if (relay && (status === 502 || !status)) return 'Zip of ' + name + ' stopped: over the TURN relay the limit is ' + mb(cap) + ' (a direct connection has no limit), or the connection dropped';
    return status ? 'Zip failed (' + status + ')' : 'Zip failed — connection down?';
  }

  function zipOptionsBar(info, ms) {
    return new Promise((resolve) => {
      let el = null, done = false, t = 0, box = null;
      const jailed = !!(info && info.jailed);
      const finish = (v) => {
        if (done) return; done = true; clearTimeout(t);
        try { document.removeEventListener('keydown', onKey, true); } catch (e) {}
        try { if (el) el.remove(); } catch (e) {}
        resolve(v);
      };
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(null); } };
      const mk = (tag, css, text) => { const n = document.createElement(tag); n.style.cssText = css; if (text) n.textContent = text; return n; };
      try {
        const old = document.getElementById('tt-path-confirm'); if (old) old.remove();
        el = mk('div', 'position:fixed;left:50%;bottom:72px;transform:translateX(-50%);z-index:2147483647;box-sizing:border-box;width:min(92vw,460px);display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:10px;background:#1d2029;color:#e6e6e6;border:1px solid #333a47;box-shadow:0 6px 24px rgba(0,0,0,.45);font:14px/1.35 system-ui,sans-serif');
        el.id = 'tt-path-confirm'; el.className = 'tt-bar'; el.setAttribute('role', 'alertdialog');
        const row = mk('label', 'display:flex;gap:8px;align-items:center' + (jailed ? ';opacity:.6' : ''));
        box = mk('input', 'margin:0;width:16px;height:16px'); box.type = 'checkbox'; box.checked = false; box.disabled = jailed;
        const hint = mk('div', 'font-size:12px;opacity:.75;margin-top:-6px', jailed ? 'This box\'s file jail never follows links.' : 'Unticked, links are not followed.');
        row.append(box, mk('span', '', 'Follow symlinks'));
        const btns = mk('div', 'display:flex;gap:10px;justify-content:flex-end');
        const btn = (label, primary, v) => {
          const b = mk('button', 'border:0;border-radius:6px;padding:7px 14px;font:inherit;font-weight:600;cursor:pointer;' + (primary ? 'background:#2f6fde;color:#fff' : 'background:#2a2f3a;color:#e6e6e6'), label); b.type = 'button';
          b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); finish(v()); });
          return b;
        };
        const cancel = btn('Cancel', false, () => null);
        btns.append(btn('Download', true, () => ({ followLinks: !jailed && box.checked === true })), cancel);
        el.append(mk('div', 'overflow-wrap:anywhere', zipPrompt(info)), row, hint, btns);
        (document.body || document.documentElement).appendChild(el);
        document.addEventListener('keydown', onKey, true);
        try { cancel.focus({ preventScroll: true }); } catch (e) {}
      } catch (e) { finish(null); return; }
      t = setTimeout(() => finish(null), ms || 60000);
    });
  }

  function blobType(kind, contentType) {
    const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
    if (kind === 'text' || kind === 'markdown') return ct === 'text/html' ? 'text/html' : '';
    if (kind === 'image') return VIEWABLE_IMAGE.test(ct) ? ct : '';
    if (kind === 'media') return VIEWABLE_MEDIA.test(ct) ? ct : '';
    if (kind === 'pdf') return ct === 'application/pdf' ? ct : '';
    return '';
  }

  function viewerHtml(st, contentUrl, dlHref) {
    const name = esc(st.name || 'file');
    let body;
    if (st.kind === 'image') body = `<img src="${esc(contentUrl)}" alt="${name}">`;
    else if (st.kind === 'media') body = /^video\//.test(st.mime || '') ? `<video controls playsinline preload="metadata" src="${esc(contentUrl)}" title="${name}"></video>` : `<audio controls preload="metadata" src="${esc(contentUrl)}" title="${name}"></audio>`;
    else if (st.kind === 'pdf') body = `<iframe src="${esc(contentUrl)}" title="${name}"></iframe>`;
    else body = `<iframe sandbox="allow-popups" src="${esc(contentUrl)}" title="${name}"></iframe>`;
    const csp = "default-src 'none'; img-src blob:; media-src blob:; frame-src blob:; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'";
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      + `<meta http-equiv="Content-Security-Policy" content="${csp}"><title>${name}</title><style>`
      + 'html,body{margin:0;height:100%;background:#14161c;color:#e6e6e6;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}'
      + 'body{display:flex;flex-direction:column}header{display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:1px solid #262a33;flex:none}'
      + 'header .n{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}header .m{color:#8a93a6;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}'
      + 'header a{flex:none;color:#fff;background:#2f6fde;border-radius:6px;padding:6px 12px;text-decoration:none;font-weight:600}'
      + 'main{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:auto}'
      + 'main img,main video{max-width:100%;max-height:100%;object-fit:contain}main audio{width:min(560px,92%)}main iframe{border:0;width:100%;height:100%;background:#fff}'
      + '</style></head><body><header>'
      + `<span class="n">${name}</span><span class="m">${esc((st.size != null ? mb(st.size) + ' \u00b7 ' : '') + (st.path || ''))}</span>`
      + `<a href="${esc(dlHref)}" download="${name}">Download</a></header><main>${body}</main></body></html>`;
  }

  function init(api) {
    const cache = createPathStatCache({ hitMs: 10000, missMs: 3000, max: 200 });
    const inflight = new Set();
    const late = new Map();
    const live = [];
    const hold = (u) => { live.push(u); while (live.length > 12) { try { URL.revokeObjectURL(live.shift()); } catch (e) {} } };
    let timer = 0, hoverKey = '';

    function cellIndex(ln, col) {
      let c = Math.max(0, col - 1);
      try {
        if (!ln.getCell) return col;
        const cell = c > 0 ? ln.getCell(c) : null;
        if (cell && cell.getWidth && cell.getWidth() === 0) c--;
        return ln.translateToString(false, 0, c).length + 1;
      } catch (e) { return col; }
    }
    function probe(x, y) {
      const t = window.term;
      if (!t || !t.buffer || !t.buffer.active) return null;
      const parts = String(api.cellAt(x, y)).split(';'); const col = +parts[0], row = +parts[1];
      const b = t.buffer.active, rows = [], extents = [];
      const n = t.rows || 24;
      for (let i = 0; i < n; i++) {
        const ln = b.getLine(b.viewportY + i);
        rows.push(ln ? ln.translateToString(true) : '');
        let ext = -1;
        try { if (ln && ln.getTrimmedLength) ext = ln.getTrimmedLength(); } catch (e) { ext = -1; }
        extents.push(ext);
      }
      const R = row - 1;
      const ln = b.getLine(b.viewportY + R);
      const at = ln ? cellIndex(ln, col) : col;
      const cands = pathCandidates(rows, R, at, t.cols || 0, extents);
      if (!cands.length) return null;
      const tok = pathTokenAt(rows[R], at);
      const cid = (api.cid && api.cid()) || '';
      return { cands, x: col - 1, y: row - 1, cid, key: cid + '\n' + R + ':' + (tok ? tok.start : 0) + '\n' + cands.join('\n') };
    }
    function ask(p) {
      if (inflight.has(p.key)) return;
      inflight.add(p.key);
      fetch('/__termtether/pathstat', {
        method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ c: p.cands, cid: p.cid, x: p.x, y: p.y }),
      }).then((r) => { if (r.status === 503) throw new Error('http 503'); return r.json(); }).then((d) => {
        cache.put(p.key, d && d.ok ? d : null, Date.now());
        if (p.key === hoverKey) setHover(!!(d && d.ok));
        const w = late.get(p.key); late.delete(p.key);
        if (w && d && d.ok && Date.now() <= w.until) {
          let go = true;
          try { if (w.cb && w.cb(d) === false) go = false; } catch (e) {}
          if (go) open({ st: d });
        }
      }).catch(() => { late.delete(p.key); }).then(() => inflight.delete(p.key));
    }
    function setHover(on) { try { document.documentElement.classList.toggle('tt-pathhover', on); } catch (e) {} }

    function prefetch(x, y, now) {
      let p = null; try { p = probe(x, y); } catch (e) { p = null; }
      hoverKey = p ? p.key : '';
      if (!p) { setHover(false); return; }
      const v = cache.get(p.key, Date.now());
      if (v !== undefined) { setHover(!!v); return; }
      setHover(false);
      clearTimeout(timer);
      if (now) ask(p); else timer = setTimeout(() => ask(p), 60);
    }
    function hitAt(x, y) {
      let p = null; try { p = probe(x, y); } catch (e) { p = null; }
      if (!p) return null;
      const v = cache.get(p.key, Date.now());
      if (v === undefined) { ask(p); return null; }
      return v ? { st: v } : null;
    }
    function openLate(x, y, cb, ms) {
      let p = null; try { p = probe(x, y); } catch (e) { p = null; }
      if (!p) return false;
      if (cache.get(p.key, Date.now()) !== undefined) return false;
      late.set(p.key, { cb, until: Date.now() + (ms || 4000) });
      ask(p);
      return true;
    }

    function download(st) {
      api.dlUrl('/__termtether/dl?path=' + encodeURIComponent(st.path), 'Downloading ' + st.name + '…');
    }
    async function zipFolder(st) {
      api.toast('Checking ' + st.name + '…', 3000);
      let info = null;
      try { info = await (await fetch('/__termtether/pzip?check=1&path=' + encodeURIComponent(st.path), { cache: 'no-store' })).json(); } catch (e) { info = null; }
      if (!info || !info.ok) { api.toast((info && info.error) || 'Could not zip ' + st.name, 5000); return; }
      const cap = api.xferCap ? api.xferCap() : Infinity;
      if (cap !== Infinity && info.bytes > cap) { api.toast(st.name + ' is ' + mb(info.bytes) + ' — over the TURN relay the limit is ' + mb(cap) + ' (a direct connection has no limit).', 6000); return; }
      const ask = api.zipOptions || zipOptionsBar;
      let choice = null; try { choice = await ask({ ...info, path: st.path }); } catch (e) { choice = null; }
      if (!choice) return;
      const links = choice.followLinks === true ? 'follow' : 'keep';
      api.toast('Zipping ' + st.name + ' — ' + info.files + ' files, ' + mb(info.bytes) + '…', 4000);
      try {
        const r = await fetch('/__termtether/pzip?path=' + encodeURIComponent(st.path) + '&links=' + links, { cache: 'no-store' });
        if (!r.ok) { let err = ''; try { const j = await r.json(); err = (j && j.error) || ''; } catch (e) {} api.toast(zipFailMsg(st.name, r.status, err, cap), 6000); return; }
        const chunks = []; let got = 0, last = 0;
        if (r.body && r.body.getReader) {
          const rd = r.body.getReader();
          for (;;) {
            const c = await rd.read();
            if (c.done) break;
            chunks.push(c.value); got += c.value.length;
            const now = Date.now();
            if (now - last > 500) { last = now; api.toast('Zipping ' + st.name + '… ' + mb(got), 1500); }
          }
        } else chunks.push(new Uint8Array(await r.arrayBuffer()));
        const cd = r.headers.get('content-disposition') || '';
        const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
        let fname = st.name + '.zip'; try { if (m) fname = decodeURIComponent(m[1]); } catch (e) {}
        const blob = new Blob(chunks, { type: 'application/octet-stream' });
        const u = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = u; a.download = fname; a.rel = 'noopener'; a.style.display = 'none';
        document.body.appendChild(a); a.click();
        setTimeout(() => { try { a.remove(); URL.revokeObjectURL(u); } catch (e) {} }, 4000);
        api.toast('Downloaded ' + fname + ' (' + mb(got) + ')');
      } catch (e) { api.toast(zipFailMsg(st.name, 0, '', cap), 6000); }
    }
    function fetchView(st, fail, alive, quiet) {
      const live = typeof alive === 'function' ? alive : () => true;
      const q = encodeURIComponent(st.path);
      const textual = st.kind === 'text' || st.kind === 'markdown';
      const get = (u) => fetch(u, { cache: 'no-store' });
      return Promise.all([get('/__termtether/pview?path=' + q + (textual ? '&fmt=html' : '')), textual ? get('/__termtether/pview?path=' + q) : null])
        .then(async ([r, raw]) => {
          if (!live()) return null;
          if (!r.ok) {
            if (quiet) { fail(r.status === 413 ? st.name + ' is too large to preview' : r.status === 415 ? st.name + ' cannot be previewed' : 'Could not open ' + st.name + ' (' + r.status + ')'); return null; }
            fail();
            if (r.status === 413 || r.status === 415) { api.toast(r.status === 413 ? st.name + ' is too large to preview — downloading' : 'Downloading ' + st.name); download(st); }
            else api.toast('Could not open ' + st.name + ' (' + r.status + ')');
            return null;
          }
          const type = blobType(st.kind, r.headers && r.headers.get ? r.headers.get('content-type') : '');
          if (!type) { fail(st.name + ' cannot be previewed'); if (!quiet) download(st); return null; }
          const bytes = await r.blob();
          const dlBlob = raw && raw.ok ? await raw.blob() : bytes;
          if (!live()) return null;
          const contentUrl = URL.createObjectURL(new Blob([bytes], { type }));
          const dlHref = URL.createObjectURL(new Blob([dlBlob], { type: 'application/octet-stream' }));
          const shown = st.kind === 'media' ? { ...st, mime: type } : st;
          return { type, contentUrl, dlHref, shown };
        })
        .catch(() => { if (!live()) return null; const t = 'Could not open ' + st.name + ' — connection down?'; fail(t); if (!quiet) api.toast(t); return null; });
    }
    function viewTab(st) {
      let win = null;
      try { win = window.open('', '_blank'); } catch (e) { win = null; }
      if (!win) { api.toast('Pop-up blocked — downloading instead'); download(st); return; }
      try { win.opener = null; } catch (e) {}
      try { win.document.title = 'Loading ' + st.name + '…'; } catch (e) {}
      fetchView(st, () => { try { win.close(); } catch (e) {} }).then((v) => {
        if (!v) return;
        const pageUrl = URL.createObjectURL(new Blob([viewerHtml(v.shown, v.contentUrl, v.dlHref)], { type: 'text/html;charset=utf-8' }));
        hold(v.contentUrl); hold(v.dlHref); hold(pageUrl);
        try { win.location.replace(pageUrl); } catch (e) { try { win.close(); } catch (e2) {} }
      }).catch(() => {});
    }
    const mkPane = (P) => P.create({ refocus: api.refocus, closeSheet: api.closeSheet });
    let pane = api.pane === false ? null
      : (api.pane && typeof api.pane.open === 'function') ? api.pane
        : (window.__ttPathPane ? mkPane(window.__ttPathPane) : null);
    const paneLazy = api.pane == null && typeof api.loadPane === 'function';
    let paneWant = null;
    function listSibs(st) {
      const dir = st.path.replace(/\/[^/]*$/, '') || '/';
      const hid = api.showHidden ? api.showHidden() : false;
      return fetch('/__termtether/ls?path=' + encodeURIComponent(dir), { cache: 'no-store' }).then((r) => r.json()).then((d) => {
        const at = String(d.path || dir).replace(/\/$/, '') + '/';
        return d.entries.filter((e) => hid || e.name[0] !== '.' || at + e.name === st.path).map((e) => previewStat(at + e.name, e)).filter((x) => x && viewable(x));
      });
    }
    function viewPane(st, sibs) {
      let list = null, i = -1, gen = 0, ask = null;
      const step = (d) => {
        if (list) return go(i + d);
        if (!sibs && !ask) ask = listSibs(st).then(place, () => null).then(() => { if (list) go(i + d); else h.nav(null); });
      };
      const h = pane.open(st, { popOut: viewTab, step });
      function place(all) {
        list = (all || []).filter((x) => x.kind !== 'pdf'); i = list.findIndex((x) => x.path === st.path);
        if (i < 0 || list.length < 2) list = null;
        h.nav(list ? { i, n: list.length } : null);
      }
      function load(s, quiet) {
        const my = ++gen, alive = () => !h.closed() && my === gen;
        fetchView(s, quiet ? (t) => h.note(t) : () => { h.close(); if (api.refocus) { try { api.refocus(); } catch (e) {} } }, alive, quiet).then((v) => {
          if (!v) return;
          if (alive()) h.fill(v);
          else { try { URL.revokeObjectURL(v.contentUrl); URL.revokeObjectURL(v.dlHref); } catch (e) {} }
        });
      }
      function go(j) {
        if (h.closed() || !list || j < 0 || j >= list.length) return;
        i = j; h.show(list[j]); h.nav({ i, n: list.length }); load(list[j], true);
      }
      if (sibs) place(sibs); else h.nav({});
      load(st, false);
    }
    function view(st, sibs) {
      if (st.kind === 'pdf' || !(pane || paneLazy)) return viewTab(st);
      if (pane) return viewPane(st, sibs);
      const want = paneWant = {};
      const slow = setTimeout(() => { if (paneWant === want) api.toast('Opening ' + st.name + '…'); }, 400);
      api.loadPane().then((P) => {
        clearTimeout(slow);
        if (!pane) pane = mkPane(P);
        if (paneWant === want) viewPane(st, sibs);
      }, (e) => {
        clearTimeout(slow);
        if (paneWant !== want) return;
        if (api.paneFailed) api.paneFailed(e, () => view(st, sibs)); else api.toast('Could not open ' + st.name);
      });
    }
    const nav = api.navigator || (typeof navigator !== 'undefined' ? navigator : null);
    function viewable(st) { return st.type === 'file' && (st.kind === 'image' || st.kind === 'media' || st.kind === 'text' || st.kind === 'markdown' || (st.kind === 'pdf' && pdfInline(nav))); }
    function open(hit, how) {
      const st = hit && hit.st;
      if (!st) return;
      if (st.type === 'dir') return zipFolder(st);
      if (how !== 'download' && viewable(st)) return view(st, hit.sibs);
      download(st);
    }
    function menuItems(hit) {
      const st = hit && hit.st;
      if (!st) return [];
      if (st.type === 'dir') return [['Download folder (zip)', () => open(hit, 'zip')]];
      const out = [];
      if (viewable(st)) out.push(['Open ' + st.name, () => open(hit, 'view')]);
      out.push(['Download ' + st.name, () => open(hit, 'download')]);
      return out;
    }
    try {
      const css = document.createElement('style');
      css.textContent = 'html.tt-pathhover .xterm-screen,html.tt-pathhover .xterm-screen canvas{cursor:pointer!important}';
      (document.head || document.documentElement).appendChild(css);
    } catch (e) {}
    const leave = () => { hoverKey = ''; clearTimeout(timer); setHover(false); };
    return { prefetch, hitAt, openLate, open, menuItems, leave, viewable };
  }

  const PREVIEW_KINDS = { image: 1, media: 1, pdf: 1, markdown: 1, text: 1 };
  function previewStat(path, ent) {
    const p = String(path || '');
    if (!p || p[0] !== '/' || !ent || ent.dir || !PREVIEW_KINDS[ent.view]) return null;
    const name = ent.name || p.split('/').pop() || p;
    return { type: 'file', path: p, name, size: ent.size || 0, kind: ent.view, mime: ent.view === 'image' || ent.view === 'media' ? (ent.mime || null) : null };
  }

  window.__ttPathOpen = { init, viewerHtml, blobType, pdfInline, createClickClaim, zipPrompt, zipFailMsg, zipOptionsBar, previewStat };
})();
