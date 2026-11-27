
export class DeviceFlowError extends Error {
  constructor(code, message) { super(message || code); this.code = code; }
}

const FATAL = {
  expired_token: 'the code expired before it was approved',
  access_denied: 'the request was denied on GitHub',
  device_flow_disabled: 'device flow is not enabled on the GitHub OAuth app',
  incorrect_client_credentials: 'GitHub does not recognise the OAuth app client id',
  incorrect_device_code: 'GitHub rejected the device code',
  unsupported_grant_type: 'GitHub rejected the grant type',
};

export const SLOW_DOWN_STEP_S = 5;
export const MAX_BLIPS = 12;

export function nextInterval(curS, answer) {
  if (answer && answer.error === 'slow_down') {
    const sent = Number(answer.interval) || 0;
    return Math.max(curS + SLOW_DOWN_STEP_S, sent);
  }
  return curS;
}

export async function runDeviceFlow({ api, clientId, scope, onCode, sleep, now = Date.now }) {
  const start = await api.deviceCode({ clientId, scope });
  if (start.kind !== 'ok' || !start.body || !start.body.device_code || !start.body.user_code) {
    const err = start.body && start.body.error;
    throw new DeviceFlowError(err && FATAL[err] ? err : 'start_failed', err && FATAL[err] ? FATAL[err] : `could not start the GitHub device flow (${start.kind}${start.status ? ' ' + start.status : ''})`);
  }
  const b = start.body;
  const expiresS = Number(b.expires_in) || 900;
  let intervalS = Math.max(1, Number(b.interval) || 5);
  if (onCode) onCode({ verification_uri: b.verification_uri || 'https://github.com/login/device', user_code: b.user_code, expires_in: expiresS });
  const deadline = now() + expiresS * 1000;
  let blips = 0;
  for (;;) {
    await sleep(intervalS * 1000);
    if (now() >= deadline) throw new DeviceFlowError('expired_token', FATAL.expired_token);
    const r = await api.deviceToken({ clientId, deviceCode: b.device_code });
    if (r.kind !== 'ok' || !r.body) {
      if (++blips >= MAX_BLIPS) throw new DeviceFlowError('network', `${MAX_BLIPS} failed polls in a row reaching github.com`);
      continue;
    }
    blips = 0;
    const a = r.body;
    if (a.access_token) return { token: String(a.access_token), scope: String(a.scope || '') };
    if (a.error === 'authorization_pending') continue;
    if (a.error === 'slow_down') { intervalS = nextInterval(intervalS, a); continue; }
    if (a.error && FATAL[a.error]) throw new DeviceFlowError(a.error, FATAL[a.error]);
    throw new DeviceFlowError('unexpected', `unexpected answer from GitHub${a.error ? ': ' + String(a.error).slice(0, 64) : ''}`);
  }
}
