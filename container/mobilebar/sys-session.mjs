
export const SYS_SESSION = 'termtether_sys';
export const SYS_MARK = '@tt_sys';
export const SYS_JOB_OPTION = '@tt_sys_job';
export const SYS_SOCKET = 'tt-sys';
export const SYS_ATTACH = 'tmux -L ' + SYS_SOCKET + ' attach';
const WIN_ID = /^@\d+$/;

export const tmuxSessionName = (name) => String(name == null ? '' : name).replace(/[.:]/g, '_');
export const isSysName = (name) => tmuxSessionName(name) === SYS_SESSION;

export const sysMarkArgs = () => ['show-options', '-qv', '-t', '=' + SYS_SESSION + ':', SYS_MARK];
export const sysFromMark = (out) => (String(out == null ? '' : out).trim() === '1' ? SYS_SESSION : '');
export function readSys(tmux) {
  const r = tmux(sysMarkArgs());
  return r && r.ok ? sysFromMark(r.out) : '';
}
export async function readSysAsync(run) {
  return sysFromMark(await Promise.resolve().then(() => run(sysMarkArgs())).catch(() => ''));
}
export function readSysCb(tmux, cb) {
  tmux(sysMarkArgs(), (e, out) => cb(e ? '' : sysFromMark(out)));
}

export const isSysSession = (name, sys) => !!sys && sys === SYS_SESSION && name === sys;

export function sysLast(names, sys) {
  const list = Array.isArray(names) ? names : [];
  const is = (n) => isSysSession(n, sys);
  return list.filter((n) => !is(n)).concat(list.filter(is));
}

const SESSION_ID = /^\$\d+$/;
export const sysMarkArgsFor = (sid) => ['show-options', '-qv', '-t', sid, SYS_MARK];

export const JOB_WINDOWS_FMT = '#{window_id}\t#{' + SYS_JOB_OPTION + '}\t#{pane_dead}\t#{pane_dead_status}\t#{session_id}';
export function parseJobWindows(out) {
  const rows = [];
  for (const line of String(out || '').split('\n')) {
    const [id, job, dead, status, sid] = line.split('\t');
    if (!WIN_ID.test(id || '') || !job || !SESSION_ID.test(sid || '')) continue;
    rows.push({ id, job, dead: dead === '1', status: status || '', sid });
  }
  return rows;
}

export function listJobWindows({ tmux, tmuxPrivate }, cb) {
  const list = (run, where, next) => run(['list-windows', '-a', '-F', JOB_WINDOWS_FMT], (e, out) => {
    const rows = e ? [] : parseJobWindows(out);
    const sids = [...new Set(rows.map((w) => w.sid))];
    const marked = new Set();
    const step = (i) => {
      if (i >= sids.length) {
        return next(rows.filter((w) => marked.has(w.sid)).map(({ sid, ...w }) => (where ? { ...w, where } : w)));
      }
      run(sysMarkArgsFor(sids[i]), (me, mo) => { if (!me && sysFromMark(mo)) marked.add(sids[i]); step(i + 1); });
    };
    step(0);
  });
  list(tmux, '', (main) => {
    if (!tmuxPrivate) return cb(main);
    list(tmuxPrivate, 'private', (priv) => cb(main.concat(priv)));
  });
}

export function openSysWindow({ tmux, tmuxPrivate, job, name, cwd, command }, cb, retried = false) {
  const open = (run, where, first) => {
    const made = first
      ? ['new-session', '-d', '-s', SYS_SESSION, '-P', '-F', '#{window_id}', '-n', name, '-c', cwd, 'bash', '-lc', command,
        ';', 'set-option', '-t', '=' + SYS_SESSION + ':', SYS_MARK, '1']
      : ['new-window', '-d', '-t', '=' + SYS_SESSION + ':', '-P', '-F', '#{window_id}', '-n', name, '-c', cwd, 'bash', '-lc', command];
    run(made, (e, o) => {
      const id = String(o || '').trim().split('\n')[0];
      if (e && first && /duplicate session/i.test(String(e.message || e))) {
        if (where) return open(run, where, false);
        return retried ? cb({ ok: false, error: 'tmux' }) : openSysWindow({ tmux, tmuxPrivate, job, name, cwd, command }, cb, true);
      }
      if (e || !WIN_ID.test(id)) return cb({ ok: false, error: 'tmux' });
      run(['set-option', '-w', '-t', id, 'remain-on-exit', 'off'], () => {
        run(['set-option', '-w', '-t', id, SYS_JOB_OPTION, job], () => cb(where ? { ok: true, window: id, where } : { ok: true, window: id }));
      });
    });
  };
  tmux(['list-sessions', '-F', '#{session_name}'], (err, out) => {
    if (err) return cb({ ok: false, error: 'no-server' });
    if (!String(out || '').split('\n').includes(SYS_SESSION)) return open(tmux, '', true);
    readSysCb(tmux, (sys) => {
      if (sys) return open(tmux, '', false);
      if (!tmuxPrivate) return cb({ ok: false, error: 'name-taken' });
      tmuxPrivate(['has-session', '-t', '=' + SYS_SESSION], (e) => open(tmuxPrivate, 'private', !!e));
    });
  });
}
