(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.windowPicker) return;
  let _tb, cidP, getJson, quiet, refocus, setMyWs, toast, ttBoxUrl, winAct;
  P.windowPicker = (api) => {
    _tb = api;
    ({
      cidP, getJson, quiet, refocus, setMyWs, toast, ttBoxUrl, winAct,
    } = api);
    return { agentIconEl, breakPaneOut, fillGlyphLabel, noteSwitch, openWinNewWindow, switchWindow, switchWindowNow };
  };

  function switchReq(target, at) {
    return fetch('/__termtether/select?t=' + encodeURIComponent(target) + (at ? '&pane=' + encodeURIComponent(at.pane) + '&srv=' + encodeURIComponent(at.server) : '') + cidP(), { method: 'POST', cache: 'no-store' })
      .then((r) => r.json());
  }
  function switchWindow(target) { return switchReq(target).then((r) => { if (r && r.ok) noteSwitch(target, true); return r; }, () => ({ ok: false })); }
  let swSeq = 0, pend = null;
  function noteSwitch(target, link) { if (target && !link) swSeq++; try { if (_tb._store && _tb._store.switched) _tb._store.switched(target || '', link ? { link: true } : undefined); } catch (e) { quiet(e); } }
  function breakPaneOut() {
    const p = winAct('break', '', '', true);
    refocus();
    p.then((r) => {
      if (r && r.ok === false) toast('Could not break pane (only pane in this window?)');
      else if (r && r.target) { const s = String(r.target).split(':')[0]; if (s) setMyWs(s); noteSwitch(r.target); }
    }, quiet);
  }
  const RETRY_MS = 500, RETRIES = 15, ASK_MS = 4000, SWITCH_MS = 12000;
  const after = (ms) => new Promise((ok) => setTimeout(() => ok(null), ms));
  const within = (p, also) => Promise.race([p, after(ASK_MS)].concat(also || []).filter(Boolean));
  function hereKey() {
    try { const Mo = window.__ttShellModel; return Mo.currentWin(Mo.buildTree(_tb._store.data(), { myWs: _tb._myWs })).key; } catch (e) { return ''; }
  }
  function showReal(was, mine, stop) {
    if (was) { setMyWs(was.slice(0, was.lastIndexOf(':'))); noteSwitch(was, true); }
    return within(Promise.resolve().then(() => getJson('/__termtether/lastws' + cidP().replace('&', '?'))).then((d) => {
      if (!mine()) return null;
      if (d && d.from === 'client' && d.ws && d.ws !== _tb._myWs) { setMyWs(d.ws); noteSwitch('', true); }
      return _tb._store.reload();
    }).catch(quiet), stop);
  }
  function switchWindowNow(target, done, pane) {
    const F = window.__ttShell && window.__ttShell.full;
    if (F && F.follow && F.follow(target)) {
      swSeq++;
      try { if (done) done(); } catch (e) { quiet(e); }
      noteSwitch('', true);
      const q = switchReq(target, pane);
      q.catch(quiet);
      return q;
    }
    const free = F && F.hold ? F.hold() : null;
    const at = { was: pend ? pend.was : hereKey() };
    if (free) pend = at;
    const first = switchReq(target, pane);
    try { if (done) done(); } catch (e) { quiet(e); }
    noteSwitch(target);
    const my = swSeq, mine = () => my === swSeq;
    let n = 0, gave = false, heard;
    const end = (r) => { gave = true; if (pend === at) pend = null; if (free) free(); return r; };
    const stop = free ? after(SWITCH_MS) : null;
    let timeUp = false;
    if (stop) stop.then(() => { timeUp = true; });
    const land = new Promise((ok) => { heard = ok; });
    const ask = (p) => {
      if (free) p.then((r) => { if (r && r.ok && mine()) (gave ? late(r) : heard(r)); }, quiet);
      return within(p, [stop, land]).catch(() => null);
    };
    const late = (r) => { const to = r.target || target; setMyWs(to.slice(0, to.lastIndexOf(':'))); noteSwitch(to, true); };
    const step = (r) => {
      if (!mine()) return end(r);
      if (r && r.ok) {
        const to = r.target || target;
        if (to !== target) setMyWs(to.slice(0, to.lastIndexOf(':')));
        if (n || to !== target) noteSwitch(to, true);
        return end(r);
      }
      if ((r ? r.retry : free) && !timeUp && n++ < RETRIES) {
        return within(after(RETRY_MS), [stop, land]).then((v) => v || (mine() && !timeUp ? ask(switchReq(target, pane)) : r)).then(step);
      }
      if (!r && !free) return end(r);
      gave = true;
      toast(r && r.gone ? 'That window is closed' : 'Could not switch window');
      return showReal(at.was, mine, stop).then(() => end(r || { ok: false }));
    };
    const q = free ? ask(first).then(step) : first.then(step);
    q.catch(quiet);
    return q;
  }
  function openWinNewWindow(session, index) {
    const sw = String(session) + ':' + String(index);
    const u = ttBoxUrl('?arg=' + encodeURIComponent(session) + '&win=' + encodeURIComponent(
      /^[A-Za-z0-9 ._-]{1,60}:\d{1,4}$/.test(sw) ? sw : index));
    try { window.open(u, '_blank', 'noopener,width=1200,height=800'); } catch (e) { location.href = u; }
    toast('Opening ' + session + ':' + index + ' in a new window');
  }
  function agentKind(c) {
    return window.__ttAgentKind(c);
  }
  const AGENT_MARK = {
    claude: { label: 'Claude', fill: '#D97757', d: 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z' },
    grok: { label: 'Grok', evenodd: true, d: 'M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815' },
    codex: { label: 'Codex', evenodd: true, clip: true, d: 'M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z' },
    hermes: { label: 'Hermes', fill: '#E8B84A', glyph: '⚕' },
    openclaw: { label: 'OpenClaw', viewBox: '0 0 16 16', rects: [[1,5,1,3,'#3a0a0d'],[2,4,1,1,'#3a0a0d'],[2,8,1,1,'#3a0a0d'],[3,3,1,1,'#3a0a0d'],[3,9,1,1,'#3a0a0d'],[4,2,1,1,'#3a0a0d'],[4,10,1,1,'#3a0a0d'],[5,2,6,1,'#3a0a0d'],[11,2,1,1,'#3a0a0d'],[12,3,1,1,'#3a0a0d'],[12,9,1,1,'#3a0a0d'],[13,4,1,1,'#3a0a0d'],[13,8,1,1,'#3a0a0d'],[14,5,1,3,'#3a0a0d'],[5,11,6,1,'#3a0a0d'],[4,12,1,1,'#3a0a0d'],[11,12,1,1,'#3a0a0d'],[3,13,1,1,'#3a0a0d'],[12,13,1,1,'#3a0a0d'],[5,14,6,1,'#3a0a0d'],[5,3,6,1,'#ff4f40'],[4,4,8,1,'#ff4f40'],[3,5,10,1,'#ff4f40'],[3,6,10,1,'#ff4f40'],[3,7,10,1,'#ff4f40'],[4,8,8,1,'#ff4f40'],[5,9,6,1,'#ff4f40'],[5,12,6,1,'#ff4f40'],[6,13,4,1,'#ff4f40'],[1,6,2,1,'#ff775f'],[2,5,1,1,'#ff775f'],[2,7,1,1,'#ff775f'],[13,6,2,1,'#ff775f'],[13,5,1,1,'#ff775f'],[13,7,1,1,'#ff775f'],[6,5,1,1,'#081016'],[9,5,1,1,'#081016'],[6,4,1,1,'#f5fbff'],[9,4,1,1,'#f5fbff']] },
    gemini: { label: 'Gemini', fill: '#8E75B2', d: 'M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81' },
    copilot: { label: 'Copilot', d: 'M23.922 16.997C23.061 18.492 18.063 22.02 12 22.02 5.937 22.02.939 18.492.078 16.997A.641.641 0 0 1 0 16.741v-2.869a.883.883 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.098 10.098 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952C7.255 2.937 9.248 1.98 11.978 1.98c2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.841.841 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256Zm-11.75-5.992h-.344a4.359 4.359 0 0 1-.355.508c-.77.947-1.918 1.492-3.508 1.492-1.725 0-2.989-.359-3.782-1.259a2.137 2.137 0 0 1-.085-.104L4 11.746v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.359 4.359 0 0 1-.355-.508Zm2.328 3.25c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm-5 0c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm3.313-6.185c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.15.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z' },
    cursor: { label: 'Cursor', d: 'M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23' },
    opencode: { label: 'OpenCode', evenodd: true, d: 'M16 6H8v12h8V6zm4 16H4V2h16v20z' },
    goose: { label: 'Goose', viewBox: '0 0 2048 2048', bg: true, d: 'M455.145 485.687C473.786 481.639 493.559 470.622 493.559 470.622L458.952 442.115C441.844 428.034 427.282 411.116 415.898 392.108C400.167 365.845 378.431 343.683 352.485 327.445L339.813 320.066C335.471 317.048 332.444 312.344 332.013 307.037C331.737 303.615 332.557 300.556 334.47 297.864C341.068 288.564 375.172 248.097 381.422 242.926C389.471 236.273 398.44 230.739 406.761 224.403C407.944 223.501 409.131 222.604 410.3 221.689C410.341 221.648 410.4 221.616 410.436 221.58C413.106 219.472 415.626 217.233 417.629 214.578C424.862 206.202 426.62 198.797 427.051 195.52C426.072 192.366 423.153 185.314 415.018 177.179C420.117 177.492 426.29 181.525 431.887 186.27C435.644 180.265 439.578 173.92 443.507 167.562C446.131 163.315 442.238 160.138 442.129 160.039L442.107 160.034C442.107 160.034 442.107 160.016 442.102 160.012C442.002 159.903 438.825 156.01 434.588 158.634C425.528 164.24 416.473 169.851 408.42 174.949C408.42 174.949 398.875 174.75 387.572 184.512C384.912 186.52 382.673 189.039 380.57 191.704C380.529 191.745 380.493 191.799 380.461 191.84C379.541 193.005 378.644 194.192 377.747 195.38C371.406 203.705 365.877 212.67 359.224 220.719C354.057 226.973 313.586 261.072 304.286 267.671C301.594 269.584 298.539 270.408 295.113 270.127C289.811 269.701 285.102 266.669 282.083 262.328L274.705 249.656C258.467 223.701 236.305 201.974 210.042 186.243C191.034 174.859 174.12 160.292 160.035 143.188L131.519 108.581C131.519 108.581 120.497 128.35 116.454 146.995C122.078 153.834 136.749 170.807 153.826 183.769C135.466 175.135 121.893 168.459 111.188 162.876C109.538 175.085 110.182 193.549 111.881 207.848C123.47 212.919 143.202 220.732 163.289 224.884C147.222 228.641 129.597 229.325 115.987 229.058C118.385 237.909 121.72 246.937 126.207 256.019C128.115 260.22 130.204 264.322 132.461 268.337C139.663 270.318 167.939 274.437 182.985 271.056C168.016 276.4 142.885 285.378 142.885 285.378C162.187 309.393 183.52 328.931 183.52 328.931C215.969 311.483 223.366 309.099 247.703 293.182C208.292 325.251 198.063 338.344 187 351.8L179.291 362.618C175.285 368.238 171.809 374.207 168.904 380.465C159.183 401.381 145.423 445.949 145.423 445.949C142.967 453.717 148.659 459.41 156.2 456.727C156.2 456.727 200.76 442.967 221.684 433.246C227.939 430.336 233.917 426.86 239.532 422.858L250.35 415.149C253.98 412.163 257.588 409.235 261.549 405.782C261.549 405.782 288.782 438.045 316.776 459.269C316.776 459.269 325.755 434.139 331.098 419.169C327.712 434.22 331.832 462.496 333.817 469.693C337.823 471.95 341.934 474.039 346.135 475.947C355.222 480.438 364.245 483.77 373.097 486.167C372.834 472.553 373.514 454.932 377.271 438.866C381.422 458.952 389.231 478.689 394.307 490.273C408.605 491.973 427.069 492.616 439.279 490.966C433.695 480.262 427.019 466.679 418.386 448.329C431.347 465.406 448.32 480.076 455.159 485.7L455.145 485.687Z', transform: 'translate(128, 94) scale(3)' },
  };
  function agentGlyph(c) {
    if (agentKind(c)) return '🤖';
    c = String(c || '').toLowerCase();
    if (/python|ipython|uv/.test(c)) return '🐍';
    if (/vim|nvim|emacs|nano|helix|hx/.test(c)) return '✎';
    if (/bash|zsh|fish|login|tmux|sh/.test(c)) return '$';
    return '▸';
  }
  function agentIconEl(c) {
    const spec = AGENT_MARK[agentKind(c)];
    if (!spec) {
      const t = document.createElement('span'); t.className = 'c7ag c7agt'; t.textContent = agentGlyph(c); return t;
    }
    const wrap = document.createElement('span'); wrap.className = 'c7ag'; wrap.title = spec.label; wrap.setAttribute('aria-label', spec.label);
    if (spec.glyph) {
      wrap.className = 'c7ag c7agt'; wrap.style.color = spec.fill || 'currentColor'; wrap.textContent = spec.glyph; return wrap;
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', spec.viewBox || '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    if (spec.bg) {
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      r.setAttribute('x', '200'); r.setAttribute('y', '200'); r.setAttribute('width', '1648'); r.setAttribute('height', '1648');
      r.setAttribute('rx', '400'); r.setAttribute('fill', '#ffffff'); svg.appendChild(r);
    }
    if (spec.d) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', spec.d);
      if (spec.evenodd) path.setAttribute('fill-rule', 'evenodd');
      if (spec.clip) path.setAttribute('clip-rule', 'evenodd');
      if (spec.transform) path.setAttribute('transform', spec.transform);
      path.setAttribute('fill', spec.fill || (spec.bg ? '#000000' : 'currentColor'));
      svg.appendChild(path);
    }
    (spec.rects || []).forEach((r) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      el.setAttribute('x', r[0]); el.setAttribute('y', r[1]); el.setAttribute('width', r[2]); el.setAttribute('height', r[3]);
      el.setAttribute('fill', r[4]); svg.appendChild(el);
    });
    wrap.appendChild(svg); return wrap;
  }
  function fillGlyphLabel(el, cmd, rest, pre) {
    el.textContent = '';
    if (pre) el.append(pre);
    el.appendChild(agentIconEl(cmd)); el.append(rest);
  }
})();
