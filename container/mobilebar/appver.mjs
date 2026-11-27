
export function channelCdn(relayBase) {
  const base = String(relayBase || '').trim();
  if (!base) return { origin: '', prefix: '' };
  if (base === 'termtether.io') return { origin: 'https://get.termtether.io', prefix: '' };
  if (base === 'termtether.dev' || base.endsWith('.termtether.dev')) {
    return { origin: 'https://get.termtether.io', prefix: '/dev' };
  }
  if (base === 'qa.termtether.io' || base.endsWith('.qa.termtether.io')) {
    return { origin: 'https://get.termtether.io', prefix: '/qa' };
  }
  return { origin: `https://get.${base}`, prefix: '' };
}

export function isDevTier(relayBase) {
  return channelCdn(relayBase).prefix === '/dev';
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

