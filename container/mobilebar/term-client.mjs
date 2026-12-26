import { encodeInit, encodeInput, encodeResize, decodeServer, createFlowControl } from './term-proto.mjs';

export const TERM_OPTIONS = Object.freeze({
  fontSize: 14,
  fontFamily: 'JetBrainsMono Nerd, monospace',
  allowProposedApi: true,
  theme: Object.freeze({
    foreground: '#d2d2d2', background: '#2b2b2b', cursor: '#adadad',
    black: '#000000', red: '#d81e00', green: '#5ea702', yellow: '#cfae00', blue: '#427ab3', magenta: '#89658e', cyan: '#00a7aa', white: '#dbded8',
    brightBlack: '#686a66', brightRed: '#f54235', brightGreen: '#99e343', brightYellow: '#fdeb61', brightBlue: '#84b0d8', brightMagenta: '#bc94b7', brightCyan: '#37e6e8', brightWhite: '#f1f1f0',
  }),
});

const OPEN = 1;

function need(cond, msg) { if (!cond) throw new TypeError('term-client: ' + msg); }

export function createTermClient({
  xterm, container, connect, url = '', termOptions = {}, title = 'termtether', focusOnOpen = true,
  onLink = null, onClose = null, flow = {},
} = {}) {
  need(xterm && typeof xterm.Terminal === 'function' && typeof xterm.FitAddon === 'function', 'xterm must carry Terminal and FitAddon');
  need(container && container.ownerDocument, 'container must be an element');
  need(typeof connect === 'function', 'connect must be a function');
  const doc = container.ownerDocument;
  const win = doc.defaultView;

  if (xterm.css && !doc.querySelector('style[data-tt-xterm]')) {
    const st = doc.createElement('style');
    st.setAttribute('data-tt-xterm', '');
    st.textContent = xterm.css;
    doc.head.appendChild(st);
  }
  if (title) doc.title = title;

  let hover = null;
  const linkHandler = {
    activate: (e, uri, range) => { if (onLink) onLink(e, uri, range); },
    hover: (e, uri, range) => { hover = { uri: String(uri), range }; },
    leave: () => { hover = null; },
  };
  const term = new xterm.Terminal({ ...TERM_OPTIONS, ...termOptions, linkHandler });
  const fitAddon = new xterm.FitAddon();
  term.loadAddon(fitAddon);
  if (xterm.WebLinksAddon) term.loadAddon(new xterm.WebLinksAddon((e, uri) => { if (onLink) onLink(e, uri, null); }));
  if (xterm.Unicode11Addon) { term.loadAddon(new xterm.Unicode11Addon()); term.unicode.activeVersion = '11'; }
  term.open(container);
  if (xterm.CanvasAddon) { try { term.loadAddon(new xterm.CanvasAddon()); } catch (e) { console.warn('[termtether/term] canvas renderer unavailable, using DOM:', e && e.message); } }

  let sock = null, gen = 0, opened = false, disposed = false;
  const subs = [];
  const live = () => !!sock && sock.readyState === OPEN;
  const raw = (bytes) => {
    if (!live()) return false;
    try { return sock.send(bytes) !== false; } catch (e) { return false; }
  };
  const flowCtl = createFlowControl({ ...flow, send: (f) => { raw(f); } });

  const fit = () => { if (disposed) return; try { fitAddon.fit(); } catch (e) { /* empty */ } };

  subs.push(term.onData((d) => { raw(encodeInput(d)); }));
  subs.push(term.onBinary((s) => { raw(encodeInput(Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 0xff))); }));
  subs.push(term.onResize(({ cols, rows }) => { raw(encodeResize(cols, rows)); }));
  subs.push(term.onSelectionChange(() => {
    if (!term.getSelection()) return;
    try { doc.execCommand('copy'); } catch (e) { /* empty */ }
  }));
  const onWinResize = () => fit();
  if (win) win.addEventListener('resize', onWinResize);

  function detach() {
    const s = sock;
    sock = null;
    if (!s) return;
    try { s.close(); } catch (e) { /* empty */ }
  }

  function open() {
    if (disposed) return false;
    detach();
    const mine = ++gen;
    const s = connect(url);
    need(s && typeof s.addEventListener === 'function' && typeof s.send === 'function', 'connect() must return a WebSocket-shaped transport');
    try { s.binaryType = 'arraybuffer'; } catch (e) { /* empty */ }
    sock = s;
    const current = () => mine === gen && !disposed;
    s.addEventListener('open', () => {
      if (!current()) return;
      flowCtl.reset();
      fit();
      raw(encodeInit({ columns: term.cols, rows: term.rows }));
      if (opened) term.reset();
      opened = true;
      if (focusOnOpen) term.focus();
    });
    s.addEventListener('message', (ev) => {
      if (!current()) return;
      const f = decodeServer(ev.data);
      if (f.type === 'output') flowCtl.write(f.data, (b, cb) => term.write(b, cb));
    });
    s.addEventListener('close', (ev) => {
      if (!current()) return;
      sock = null;
      if (onClose) { try { onClose({ code: ev && ev.code, reason: ev && ev.reason, wasClean: !!(ev && ev.wasClean) }, handle); } catch (e) { console.error('[termtether/term] onClose threw:', e); } }
    });
    return true;
  }

  function linkAt(col, row) {
    if (disposed || !term.element) return null;
    const screen = term.element.querySelector('.xterm-screen');
    if (!screen || col < 1 || row < 1 || col > term.cols || row > term.rows) return null;
    const r = screen.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const at = (c, rw) => [r.left + (c - 0.5) * (r.width / term.cols), r.top + (rw - 0.5) * (r.height / term.rows)];
    const fire = (type, [x, y]) => screen.dispatchEvent(new win.MouseEvent(type, { clientX: x, clientY: y, bubbles: false, cancelable: true, view: win }));
    const other = term.rows > 1 ? at(col, row === 1 ? 2 : row - 1) : at(col === 1 ? 2 : col - 1, row);
    fire('mouseleave', other);
    fire('mousemove', other);
    fire('mouseleave', other);
    hover = null;
    fire('mousemove', at(col, row));
    const got = hover;
    fire('mouseleave', at(col, row));
    hover = null;
    return got;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    gen++;
    detach();
    if (win) win.removeEventListener('resize', onWinResize);
    for (const d of subs.splice(0)) { try { d.dispose(); } catch (e) { /* empty */ } }
    term.dispose();
  }

  const handle = {
    term,
    fit,
    open,
    send: (data) => raw(encodeInput(data)),
    reinit: () => { fit(); return raw(encodeInit({ columns: term.cols, rows: term.rows })); },
    linkAt,
    dispose,
    get connected() { return live(); },
    get flow() { return flowCtl.state; },
  };
  fit();
  handle.ready = Promise.resolve(handle);
  return handle;
}
