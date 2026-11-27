
export const BACKGROUND = 'Background';

export function guiDomain(uid) { return `gui/${uid}`; }
export function userDomain(uid) { return `user/${uid}`; }

export function launchdDomains(uid) {
  return [guiDomain(uid), userDomain(uid)];
}

export function sessionTypeFor(domain) {
  return String(domain || '').startsWith('user/') ? BACKGROUND : '';
}

const STATUS_ONLY = Object.freeze({ stdio: ['ignore', 'ignore', 'pipe'] });

export function domainAvailable(run, domain) {
  return run('launchctl', ['print', domain], STATUS_ONLY).status === 0;
}

export function loadedDomain(run, uid, label) {
  for (const d of launchdDomains(uid)) {
    if (run('launchctl', ['print', `${d}/${label}`]).status === 0) return d;
  }
  return '';
}

export function chooseDomain({ run, uid, loaded = '' }) {
  if (loaded === userDomain(uid)) return { domain: loaded, reason: 'loaded' };
  if (loaded === guiDomain(uid) || domainAvailable(run, guiDomain(uid))) return { domain: guiDomain(uid), reason: 'gui' };
  if (domainAvailable(run, userDomain(uid))) return { domain: userDomain(uid), reason: 'no-gui' };
  return { domain: '', reason: 'none' };
}

export function bootstrapOrder(choice, uid) {
  if (!choice || !choice.domain) return [];
  return choice.domain === guiDomain(uid) ? [guiDomain(uid), userDomain(uid)] : [choice.domain];
}

export function parseServicePrint(text) {
  const s = String(text || '');
  const state = (/^\s*state = (.+)$/m.exec(s) || [])[1] || '';
  const pid = Number((/^\s*pid = (\d+)$/m.exec(s) || [])[1] || 0) || null;
  return { state: state.trim(), pid };
}

export function serviceState(run, uid, label) {
  for (const d of launchdDomains(uid)) {
    const r = run('launchctl', ['print', `${d}/${label}`]);
    if (r.status !== 0) continue;
    const { state, pid } = parseServicePrint(r.stdout);
    return { domain: d, running: state === '' || state === 'running', state, pid };
  }
  return { domain: '', running: false, state: '', pid: null };
}
