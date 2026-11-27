
export const SOCKET_ENV_KEY = 'TT_TMUX_SOCKET';

export const SOCKET_NAME_RE = /^[A-Za-z0-9._-]{1,32}$/;

const RESERVED = new Set(['default', '.', '..']);

export function normaliseSocket(socket) {
  const s = String(socket == null ? '' : socket).trim();
  if (!s || !SOCKET_NAME_RE.test(s) || RESERVED.has(s)) return '';
  return s;
}

export function resolveTmuxSocket({ socket = '', home = '' } = {}) {
  const h = String(home || '').replace(/\/+$/, '');
  const raw = String(socket == null ? '' : socket).trim();
  const name = normaliseSocket(raw);
  const prod = `${h}/.config/termtether`;
  const resurrectBase = `${h}/.local/share/tmux/resurrect`;

  if (!name) {
    return {
      mode: 'shared',
      socket: '',
      args: [],
      invalid: raw && raw !== 'default' ? raw : '',
      termDir: prod,
      clientsDir: `${prod}/clients`,
      lastWsFile: `${prod}/last-ws`,
      resurrectDir: resurrectBase,
      lockFileName: 'attach.lock',
      haltFile: `${h}/tmux_no_auto_restore`,
    };
  }

  const termDir = `${prod}/sockets/${name}`;
  return {
    mode: 'own',
    socket: name,
    args: ['-L', name],
    invalid: '',
    termDir,
    clientsDir: `${termDir}/clients`,
    lastWsFile: `${termDir}/last-ws`,
    resurrectDir: `${resurrectBase}/by-socket/${name}`,
    lockFileName: `attach.${name}.lock`,
    haltFile: `${h}/tmux_no_auto_restore.${name}`,
  };
}

export function withSocketArg(url, socket) {
  const s = String(url || '');
  const q = s.indexOf('?');
  const base = q < 0 ? s : s.slice(0, q);
  const parts = (q < 0 ? '' : s.slice(q + 1)).split('&').filter((p) => p && !/^arg=sock(?::|%3a)/i.test(p));
  const name = normaliseSocket(socket);
  if (name) parts.push('arg=sock:' + name);
  return parts.length ? `${base}?${parts.join('&')}` : base;
}

export function resurrectDirFormat(home) {
  const h = String(home || '').replace(/\/+$/, '');
  const base = `${h}/.local/share/tmux/resurrect`;
  const sockName = '#{s|.*/||:socket_path}';
  return `#{?#{==:${sockName},default},${base},${base}/by-socket/${sockName}}`;
}
