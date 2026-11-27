export const UNATTENDED_ENV_DENY = Object.freeze([
  'TERMTETHER_YES',
  'TT_ALLOW_UNSIGNED',
  'TT_ALLOW_DOWNGRADE',
  'TERMTETHER_SRC',
  'TERMTETHER_REPO',
  'TT_INSTALL_LOG',
  'TT_RELEASE_MANIFEST',
  'TT_ALLOWED',
  'TT_PIN_KEYS',
  'TT_PIN_FROM_AUTHZ',
]);

export function isUnattended(env) {
  return Boolean(env && env.TT_AUTO_UPDATE);
}

export function scrubUnattendedEnv(env) {
  if (!isUnattended(env)) return [];
  const dropped = [];
  for (const k of UNATTENDED_ENV_DENY) {
    if (Object.prototype.hasOwnProperty.call(env, k)) { delete env[k]; dropped.push(k); }
  }
  return dropped;
}

export function scrubbedLine(dropped, cliName = 'termtether') {
  if (!dropped || !dropped.length) return '';
  return `  (unattended update: ignoring ${dropped.join(', ')} from the environment; run \`${cliName} update\` yourself to use ${dropped.length === 1 ? 'it' : 'them'})`;
}
