
export function channelCdn(relayBase) {
  const base = String(relayBase || '').trim();
  if (!base) return { origin: '', prefix: '' };
  if (base === 'termtether.io') return { origin: 'https://get.termtether.io', prefix: '' };
  if (base === 'termtether.dev' || base.endsWith('.termtether.dev')) {
    return { origin: 'https://get.termtether.dev', prefix: '' };
  }
  if (base === 'qa.termtether.io' || base.endsWith('.qa.termtether.io')) {
    return { origin: 'https://get.termtether.io', prefix: '/qa' };
  }
  return { origin: `https://get.${base}`, prefix: '' };
}

const DEV_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*termtether\.dev\.?$/i;
export function isDevTier(relayBase) {
  if (typeof relayBase !== 'string') return false;
  const host = relayBase.trim();
  return host.length <= 254 && DEV_HOST_RE.test(host);
}


export function installVersionUrl(override, relayBase) {
  const o = String(override || '').trim();
  if (o) return o;
  const { origin, prefix } = channelCdn(relayBase);
  return origin ? `${origin}${prefix}/install/version` : '';
}

export function installManifestUrl(override, relayBase) {
  const o = String(override || '').trim();
  if (o) return o;
  const { origin, prefix } = channelCdn(relayBase);
  return origin ? `${origin}${prefix}/install/source.manifest.json` : '';
}

