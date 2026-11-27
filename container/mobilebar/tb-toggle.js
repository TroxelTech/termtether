(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  const P = window.__ttTbParts = window.__ttTbParts || {};
  if (P.toggle) return;
  let quiet;
  P.toggle = (_tb) => {
    ({ quiet } = _tb);
    window.__ttToggle = { create };
    return { create };
  };

  const CSS = 'button.c7tog{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;min-height:44px;padding:10px 12px;margin:0 0 6px;border:1px solid var(--ttline2);border-radius:10px;background:var(--ttkey);color:var(--tttext);font:500 14px/1.3 system-ui,sans-serif;text-align:left;cursor:pointer}'
    + 'button.c7tog .c7togl{flex:1;min-width:0}button.c7tog .c7togtop{display:flex;align-items:center;gap:8px;flex-wrap:wrap}'
    + 'button.c7tog .c7togchip{display:inline-block;padding:1px 7px;border-radius:10px;font:600 11px/1.4 system-ui,sans-serif;color:var(--ttsoft);background:transparent;border:1px solid var(--ttline)}'
    + 'button.c7tog .c7togchip:empty{display:none}'
    + 'button.c7tog .c7togtr{flex:0 0 auto;width:40px;height:22px;border-radius:999px;position:relative;background:var(--ttdim)}'
    + 'button.c7tog .c7togk{position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:var(--ttbg)}'
    + 'button.c7tog[aria-checked="true"] .c7togk{left:20px}'
    + 'button.c7tog.c7tog-secure .c7togtr,button.c7tog.c7tog-on .c7togtr{background:var(--ttok)}'
    + 'button.c7tog.c7tog-insecure .c7togtr{background:var(--ttred)}button.c7tog.c7tog-neutral .c7togtr{background:var(--ttdim)}'
    + 'button.c7tog:focus-visible{outline:2px solid var(--ttaccent);outline-offset:2px}'
    + 'button.c7tog[aria-disabled="true"],button.c7tog.c7tog-pending{opacity:.55;cursor:default}'
    + '.ttui button.c7tog.ttset{min-height:30px;margin:0;border:0;border-radius:0;background:transparent;padding:0 12px}'
    + '#termtethersheet button.c7tog.ttset{min-height:44px;padding:10px 12px}';

  function css() {
    try {
      if (!document.head || typeof document.getElementById !== 'function') return;
      if (document.getElementById('tt-toggle-css')) return;
      const s = document.createElement('style');
      s.id = 'tt-toggle-css';
      s.textContent = CSS;
      document.head.appendChild(s);
    } catch (e) { quiet(e); }
  }

  function tone(checked, secure) {
    if (secure === 'on') return checked ? 'secure' : 'insecure';
    if (secure === 'off') return checked ? 'insecure' : 'secure';
    return checked ? 'on' : 'neutral';
  }

  function create(opts) {
    css();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'c7tog';
    const lab = document.createElement('span');
    lab.className = 'c7togl';
    const top = document.createElement('span');
    top.className = 'c7togtop';
    const name = document.createElement('span');
    name.className = 'c7togn';
    const chip = document.createElement('span');
    chip.className = 'c7togchip';
    top.appendChild(name);
    top.appendChild(chip);
    lab.appendChild(top);
    const tr = document.createElement('span');
    tr.className = 'c7togtr';
    tr.setAttribute('aria-hidden', 'true');
    const kn = document.createElement('span');
    kn.className = 'c7togk';
    tr.appendChild(kn);
    btn.appendChild(lab);
    btn.appendChild(tr);
    const st = {
      checked: false, secure: undefined, disabled: false, pending: false, flip: true,
      label: '', ariaLabel: '', onToggle: null,
    };
    function paint() {
      btn.setAttribute('role', 'switch');
      btn.setAttribute('aria-checked', st.checked ? 'true' : 'false');
      const busy = !!(st.disabled || st.pending);
      btn.setAttribute('aria-disabled', busy ? 'true' : 'false');
      if (st.pending) btn.setAttribute('aria-busy', 'true');
      else if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-busy');
      if (busy) btn.setAttribute('disabled', '');
      else if (typeof btn.removeAttribute === 'function') btn.removeAttribute('disabled');
      name.textContent = st.label;
      chip.textContent = tone(st.checked, st.secure) === 'insecure' ? 'Less secure' : '';
      if (st.ariaLabel) btn.setAttribute('aria-label', st.ariaLabel);
      const keep = String(btn.className || '').split(/\s+/).filter((c) => c && c !== 'c7tog' && c.indexOf('c7tog-') !== 0);
      const cls = ['c7tog', 'c7tog-' + tone(st.checked, st.secure)];
      if (st.pending) cls.push('c7tog-pending');
      btn.className = cls.concat(keep).join(' ');
    }
    function set(n) {
      if (!n || typeof n !== 'object') return;
      if ('checked' in n) st.checked = !!n.checked;
      if ('disabled' in n) st.disabled = !!n.disabled;
      if ('pending' in n) st.pending = !!n.pending;
      if ('label' in n) st.label = n.label == null ? '' : String(n.label);
      if ('ariaLabel' in n) st.ariaLabel = n.ariaLabel == null ? '' : String(n.ariaLabel);
      if ('secure' in n) st.secure = n.secure === 'on' || n.secure === 'off' ? n.secure : undefined;
      if ('flip' in n) st.flip = n.flip !== false;
      if ('onToggle' in n) st.onToggle = typeof n.onToggle === 'function' ? n.onToggle : null;
      paint();
    }
    function activate() {
      if (st.disabled || st.pending) return;
      if (st.flip) st.checked = !st.checked;
      paint();
      if (typeof st.onToggle === 'function') st.onToggle(st.checked);
    }
    let fromKey = false;
    btn.addEventListener('keydown', (e) => {
      const k = e && e.key;
      if (k !== ' ' && k !== 'Enter') return;
      if (e.preventDefault) e.preventDefault();
      fromKey = true;
      activate();
      if (typeof setTimeout === 'function') setTimeout(() => { fromKey = false; }, 0);
    });
    btn.addEventListener('click', (e) => {
      if (e && e.preventDefault) e.preventDefault();
      if (fromKey) { fromKey = false; return; }
      activate();
    });
    set(opts || {});
    let root = btn;
    const tip = opts && opts.tip;
    if (tip && window.__ttInfoTip && typeof window.__ttInfoTip.row === 'function') {
      root = window.__ttInfoTip.row(btn, tip.title, tip.text) || btn;
    }
    btn.set = set;
    btn.control = btn;
    root.set = set;
    root.control = btn;
    return root;
  }
})();
