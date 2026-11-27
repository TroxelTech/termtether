/*! Third-party credit: several icon shapes here are identical or near-identical to icons in Feather
 * (MIT, (c) Cole Bemis), Lucide (ISC, (c) Lucide Icons and Contributors), Tabler Icons (MIT, (c) Paweł Kuna)
 * and Heroicons (MIT, (c) Tailwind Labs, Inc.), and are credited to them. THIRD_PARTY_NOTICES.md has the
 * per-icon comparison and the full licence texts. */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.__ttShellIcons) return;
  const P = (d) => ['path', { d }];
  const R = (x, y, w, h, rx) => ['rect', { x, y, width: w, height: h, rx: rx || 0 }];
  const C = (cx, cy, r) => ['circle', { cx, cy, r }];
  const SHAPES = {
    sessions: [R(3, 4, 18, 16, 2), P('M7 9l3 3-3 3M12 15h5')],
    files: [P('M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z')],
    snippets: [P('M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z')],
    ports: [P('M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5')],
    tools: [R(3, 8, 18, 12, 2), P('M9 8V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 13h7M14 13h7M10 12h4v3h-4z')],
    settings: [P('M10.66 5.13L10.83 2.47A9.6 9.6 0 0 1 13.17 2.47L13.34 5.13A7 7 0 0 1 15.91 6.2L17.91 4.44A9.6 9.6 0 0 1 19.56 6.09L17.8 8.09A7 7 0 0 1 18.87 10.66L21.53 10.83A9.6 9.6 0 0 1 21.53 13.17L18.87 13.34A7 7 0 0 1 17.8 15.91L19.56 17.91A9.6 9.6 0 0 1 17.91 19.56L15.91 17.8A7 7 0 0 1 13.34 18.87L13.17 21.53A9.6 9.6 0 0 1 10.83 21.53L10.66 18.87A7 7 0 0 1 8.09 17.8L6.09 19.56A9.6 9.6 0 0 1 4.44 17.91L6.2 15.91A7 7 0 0 1 5.13 13.34L2.47 13.17A9.6 9.6 0 0 1 2.47 10.83L5.13 10.66A7 7 0 0 1 6.2 8.09L4.44 6.09A9.6 9.6 0 0 1 6.09 4.44L8.09 6.2A7 7 0 0 1 10.66 5.13z'), C(12, 12, 3)],
    hide: [R(3, 4, 18, 16, 2), P('M9 4v16M16 10l-2 2 2 2')],
    show: [R(3, 4, 18, 16, 2), P('M9 4v16M14 10l2 2-2 2')],
    chev: [P('M9 6l6 6-6 6')],
    down: [P('M7 10l5 5 5-5')],
    bell: [P('M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21a2 2 0 0 0 4 0')],
    check: [P('M5 12.5l4.5 4.5L19 7.5')],
    hourglass: [P('M6 3h12M6 21h12'), P('M8 3v3l4 6 4-6V3M8 21v-3l4-6 4 6v3')],
    plus: [P('M12 5v14M5 12h14')],
    sort: [P('M7 4v16M4 17l3 3 3-3M14 6h7M14 12h5M14 18h3')],
    collapse: [P('M5 9h14M5 15h14')],
    search: [C(11, 11, 6), P('M20 20l-4.5-4.5')],
    pencil: [P('M4 20h4L19 9l-4-4L4 16z')],
    x: [P('M6 6l12 12M18 6L6 18')],
    upload: [P('M12 16V4M7 9l5-5 5 5M4 20h16')],
    download: [P('M12 4v12M7 11l5 5 5-5M4 20h16')],
    info: [C(12, 12, 9), P('M12 11v6M12 7.5v.01')],
    refresh: [P('M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7')],
    folder: [P('M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z')],
    file: [P('M6 3h8l4 4v14H6z'), P('M14 3v4h4')],
    up: [P('M12 19V5M6 11l6-6 6 6')],
    send: [P('M4 12l16-8-6 16-2-7z')],
    splitv: [R(3, 4, 18, 16, 2), P('M12 4v16')],
    splith: [R(3, 4, 18, 16, 2), P('M3 12h18')],
    max: [P('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5')],
    more: [C(5, 12, 1), C(12, 12, 1), C(19, 12, 1)],
    type: [R(2, 6, 20, 12, 2), P('M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10')],
    keys: [R(3, 6, 18, 12, 3), P('M8.5 13.5L12 10l3.5 3.5')],
    keyboard: [R(2, 4, 20, 16, 2), P('M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 16h8')],
    mic: [P('M12 3.5a2.2 2.2 0 0 0-2.2 2.2v5.6a2.2 2.2 0 0 0 4.4 0V5.7A2.2 2.2 0 0 0 12 3.5z'), P('M6.5 11a5.5 5.5 0 0 0 11 0'), P('M12 16.5V20.5')],
    wave: [P('M3 7c1.6 0 1.6 2.2 3.2 2.2S7.8 7 9.4 7s1.6 2.2 3.2 2.2S14.2 7 15.8 7s1.6 2.2 3.2 2.2 1.6-2.2 3.2-2.2'), P('M3 12c1.6 0 1.6 2.2 3.2 2.2S7.8 12 9.4 12s1.6 2.2 3.2 2.2 1.6-2.2 3.2-2.2 1.6 2.2 3.2 2.2 1.6-2.2 3.2-2.2'), P('M3 17c1.6 0 1.6 2.2 3.2 2.2S7.8 17 9.4 17s1.6 2.2 3.2 2.2 1.6-2.2 3.2-2.2 1.6 2.2 3.2 2.2 1.6-2.2 3.2-2.2')],
    pane: [R(3, 4, 18, 16, 2), P('M12 4v16')],
    warn: [P('M12 3l10 18H2z'), P('M12 10v5M12 18h.01')],
    box: [R(3, 5, 18, 6, 1.5), R(3, 13, 18, 6, 1.5), P('M7 8h.01M7 16h.01')],
    lock: [R(5, 11, 14, 10, 2), P('M8 11V7a4 4 0 0 1 8 0v4')],
    unlock: [R(5, 11, 14, 10, 2), P('M8 11V7a4 4 0 0 1 7.75-1.4')],
    newwin: [P('M11 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6'), P('M14 4h6v6M20 4l-9 9')],
    newtab: [P('M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z'), P('M10 4v5h11'), P('M12 12v5M9.5 14.5h5')],
    fingerprint: [P('M5 18v-6a7 7 0 0 1 12.6-4.2M19 11v5'), P('M8.5 20v-8a3.5 3.5 0 0 1 7 0v8'), P('M12 12v9')],
  };
  const NS = 'http://www.w3.org/2000/svg';
  function icon(name) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    [['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', 1.6], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']].forEach(([k, v]) => svg.setAttribute(k, v));
    (SHAPES[name] || []).forEach(([tag, attrs]) => {
      const el = document.createElementNS(NS, tag);
      Object.keys(attrs).forEach((k) => el.setAttribute(k, String(attrs[k])));
      svg.appendChild(el);
    });
    return svg;
  }
  window.__ttShellIcons = { icon, names: Object.keys(SHAPES) };
})();
