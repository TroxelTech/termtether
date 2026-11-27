(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__ttShellTheme) return;

  const PALETTES = Object.freeze({
    default: Object.freeze({
      pill: true,
      vars: Object.freeze({
        bg: '#0e0e0e', act: '#1b1b1b', side: '#1b1b1b', bar: '#1b1b1b',
        raise: '#282a2c', field: '#282a2c', key: '#282a2c', keyact: '#37393b',
        menu: '#282a2c', menuhov: '#37393b', menutext: '#e3e3e3', menuline: 'rgba(255,255,255,.12)',
        pop: '#282a2c', popfield: '#0e0e0e', input: '#282a2c', hd: '#8e918f', grab: '#8e918f', grabtext: '#8e918f',
        hover: '#37393b', sel: '#37393b', selline: 'transparent',
        text: '#e3e3e3', soft: '#e3e3e3', mute: '#ababab', dim: '#8e918f', dimon: '#ababab',
        line: 'rgba(255,255,255,.08)', line2: 'rgba(255,255,255,.12)', essline: 'rgba(255,255,255,.08)',
        accent: '#a8c7fa', mark: '#a8c7fa', tab: '#ababab', tabon: '#e3e3e3',
        arm: '#a8c7fa', onarm: '#062e6f', pri: '#a8c7fa', onpri: '#062e6f',
        cur: '#37393b', curtext: '#e3e3e3', curline: 'transparent',
        green: '#7fd76b', red: '#f1857c', badge: '#ee675c', onbadge: '#1b1b1b', amber: '#e0b24d',
        warn: '#e0b24d', ok: '#7fd76b', info: '#d9c89a', warnbg: 'rgba(224,178,77,.14)', retry: '#c58af9',
      }),
      term: Object.freeze({ fg: '#d2d2d2', cursor: '#adadad', sel: '#3a4a66' }),
    }),
    amoled: Object.freeze({
      vars: Object.freeze({
        bg: '#000000', act: '#000000', side: '#0a0a0a', bar: '#000000',
        raise: '#161616', field: '#000000', key: '#161616', keyact: '#3a4150',
        menu: '#13151b', menuhov: '#2a3140', menutext: '#e6e6e6', menuline: '#333333',
        pop: '#000000', popfield: '#0a0a0a', input: '#0a0a0a', hd: '#8a93a6', grab: '#4a515e', grabtext: '#6e7783',
        hover: '#161616', sel: '#1d2a3a', selline: '#2f4a68',
        text: '#e6e6e6', soft: '#cbd2e0', mute: '#8a93a6', dim: '#7a8190', dimon: '#8a93a6',
        line: '#262626', line2: '#262626', essline: '#2c2f38',
        accent: '#9ecbff', mark: '#7fd76b', tab: '#8a93a6', tabon: '#e6e6e6',
        arm: '#2f6fb0', onarm: '#ffffff', pri: '#0a7d28', onpri: '#ffffff',
        cur: '#332b16', curtext: '#f0d98a', curline: '#d8b23a',
        green: '#7fd76b', red: '#ff5648', badge: '#e0574c', onbadge: '#000000', amber: '#e0b24d',
        warn: '#e0b24d', ok: '#7fd76b', info: '#d9c89a', warnbg: 'rgba(224,178,77,.14)', retry: '#c58af9',
      }),
      term: Object.freeze({ fg: '#d0d0d0', cursor: '#9e9e9e', sel: '#3a4a66' }),
    }),
    light: Object.freeze({
      vars: Object.freeze({
        bg: '#f3f4f6', act: '#e8eaee', side: '#ffffff', bar: '#f3f4f6',
        raise: '#e3e6eb', field: '#f3f4f6', key: '#ffffff', keyact: '#e8eaee',
        menu: '#13151b', menuhov: '#2a3140', menutext: '#e6e6e6', menuline: '#333333',
        pop: '#f3f4f6', popfield: '#ffffff', input: '#ffffff', hd: '#5a6270', grab: '#4a515e', grabtext: '#5a6472',
        hover: '#e3e6eb', sel: '#d6e4f7', selline: '#2f4a68',
        text: '#1c1f24', soft: '#2b2f36', mute: '#5a6270', dim: '#5f6671', dimon: '#5a6270',
        line: '#c4c8d0', line2: '#c4c8d0', essline: '#2c2f38',
        accent: '#1a66c9', mark: '#1d7832', tab: '#5a6270', tabon: '#1c1f24',
        arm: '#2f6fb0', onarm: '#ffffff', pri: '#0a7d28', onpri: '#ffffff',
        cur: '#332b16', curtext: '#f0d98a', curline: '#d8b23a',
        green: '#1d7832', red: '#b3261e', badge: '#b3261e', onbadge: '#ffffff', amber: '#e0b24d',
        warn: '#8a5a00', ok: '#1d7832', info: '#7e7459', warnbg: 'rgba(138,90,0,.10)', retry: '#8430ce',
      }),
      term: Object.freeze({
        fg: '#1c1f24', cursor: '#1c1f24', sel: '#bcd3f5', selFg: '#1c1f24',
        ansi: Object.freeze({ black: '#2b2f36', red: '#c0392b', green: '#1d7832', yellow: '#9a6b00', blue: '#1a66c9', magenta: '#a3219e', cyan: '#0e7490', white: '#5c6370', brightBlack: '#7a828f', brightRed: '#d64535', brightGreen: '#28a745', brightYellow: '#b8860b', brightBlue: '#2b7de9', brightMagenta: '#be38b8', brightCyan: '#1098ad', brightWhite: '#1c1f24' }),
      }),
    }),
  });
  const NAMES = Object.freeze({ default: 'Default (dark)', amoled: 'AMOLED (black)', light: 'Light' });

  const resolve = (name) => (Object.prototype.hasOwnProperty.call(PALETTES, name) ? name : 'default');
  function css(name) {
    const v = PALETTES[resolve(name)].vars;
    return ':root{' + Object.keys(v).map((k) => '--tt' + k + ':' + v[k]).join(';') + '}';
  }
  function term(name) {
    const p = PALETTES[resolve(name)];
    const t = { background: p.vars.bg, foreground: p.term.fg, cursor: p.term.cursor, cursorAccent: p.vars.bg, selectionBackground: p.term.sel };
    if (p.term.selFg) t.selectionForeground = p.term.selFg;
    if (p.term.ansi) Object.assign(t, p.term.ansi);
    return t;
  }
  const pill = (name) => !!PALETTES[resolve(name)].pill;

  window.__ttShellTheme = Object.freeze({ PALETTES, NAMES, resolve, css, term, pill });
})();
