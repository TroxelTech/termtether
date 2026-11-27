(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttAgentCost) return;
  const POLL_MS = 60000;
  let byWin = {}, timer = 0, on = false, refused = false;

  function fmtTok(n) {
    if (!(n > 0)) return '0 tok';
    if (n < 1000) return n + ' tok';
    if (n < 1e6) return (n < 1e4 ? (n / 1e3).toFixed(1) : Math.round(n / 1e3)) + 'k tok';
    return (n < 1e7 ? (n / 1e6).toFixed(1) : Math.round(n / 1e6)) + 'M tok';
  }
  function fmtUsd(v) { return '$' + (v < 10 ? v.toFixed(2) : Math.round(v)); }
  const pos = (v) => (Number(v) > 0 ? Number(v) : 0);
  function fold(panes) {
    const m = {};
    (panes || []).forEach((p) => {
      if (!p || typeof p.win !== 'string') return;
      const w = m[p.win] || (m[p.win] = { tokens: 0, cacheRead: 0, usd: null, n: 0 });
      w.tokens += pos(p.tokens);
      w.cacheRead += pos(p.cacheRead);
      if (typeof p.usd === 'number' && p.usd >= 0) w.usd = (w.usd || 0) + p.usd;
      w.n++;
    });
    return m;
  }
  function text(key) {
    const w = byWin[key];
    if (!w) return '';
    return (w.usd != null ? fmtUsd(w.usd) + ' · ' : '') + fmtTok(w.tokens);
  }
  function tip(key) {
    const w = byWin[key];
    if (!w) return '';
    const t = (n) => fmtTok(n).replace(' tok', ' tokens');
    return 'Agent usage: ' + t(w.tokens)
      + (w.cacheRead > 0 ? ' (input, output, cache writes)\nCache reads, not counted: ' + t(w.cacheRead) : '')
      + (w.usd != null ? '\nCost recorded by the CLI: ' + fmtUsd(w.usd) : '');
  }
  function stop() { if (timer) clearTimeout(timer); timer = 0; on = false; }
  function start() { if (!on && !refused) { on = true; tick(); } }
  function tick() {
    if (timer) clearTimeout(timer);
    timer = 0;
    if (!on) return;
    if (document.visibilityState === 'hidden') { timer = setTimeout(tick, POLL_MS); return; }
    fetch('/__termtether/agent-cost', { cache: 'no-store' }).then((r) => {
      if (r.status === 403) refused = true;
      return r.ok ? r.json() : refused ? { enabled: false } : null;
    }).then((d) => {
      if (d && d.enabled === false) { byWin = {}; stop(); window.dispatchEvent(new Event('tt-agent-cost')); return; }
      if (d && Array.isArray(d.panes)) { byWin = fold(d.panes); window.dispatchEvent(new Event('tt-agent-cost')); }
      timer = setTimeout(tick, POLL_MS);
    }, () => { timer = setTimeout(tick, POLL_MS); });
  }

  window.__ttAgentCost = { text, tip, fold, fmtTok, fmtUsd, start, stop };
})();
