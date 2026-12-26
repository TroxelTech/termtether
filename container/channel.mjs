export function classifyChannel(raw, { srcEnv = '', defaultSrc = '' } = {}) {
  const ch = (raw || '').trim();
  if (ch.startsWith('local:')) return { kind: 'local', value: ch.slice('local:'.length) };
  if (/^https?:\/\//.test(ch)) return { kind: 'url', value: ch.replace(/\/+$/, '') };
  return { kind: 'installed', value: srcEnv || defaultSrc };
}

export function shippedSrcRoots({ srcEnv = '', installRoot = '', channel = '', channelCache = '' } = {}) {
  const { kind, value } = classifyChannel(channel, { srcEnv: '', defaultSrc: '' });
  const out = [
    srcEnv,
    kind === 'local' ? value : '',
    installRoot ? `${installRoot.replace(/\/+$/, '')}/src` : '',
    channelCache,
  ];
  return [...new Set(out.filter(Boolean))];
}

export function vendoredDepsContainer(roots, barDir, read) {
  const at = (...p) => p.join('/').replace(/\/+/g, '/');
  let want;
  try { want = String(read(at(barDir, 'package-lock.json'))); } catch { return null; }
  for (const r of roots || []) {
    const mb = at(r, 'container', 'mobilebar');
    try {
      read(at(mb, 'node_modules', '.tt-vendor.sha256'));
      if (String(read(at(mb, 'package-lock.json'))) === want) return at(r, 'container');
    } catch { /* empty */ }
  }
  return null;
}

export function cliFilesFrom(readSource, entry = 'termtether.mjs') {
  const out = [], seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push(name);
    let src; try { src = readSource(name); } catch { return; }
    if (!src) return;
    const dir = name.includes('/') ? name.slice(0, name.lastIndexOf('/') + 1) : '';
    for (const m of String(src).matchAll(/(?:from|import)\s*['"]\.\/((?:mobilebar\/)?[A-Za-z0-9._-]+\.mjs)['"]/g)) {
      const next = dir + m[1];
      if (/^(?:mobilebar\/)?[A-Za-z0-9._-]+\.mjs$/.test(next)) walk(next);
    }
  };
  walk(entry);
  return out;
}

export function linuxChannelNote({ channel = '', base = '', isMac = false, cliName = 'termtether' } = {}) {
  if (isMac) return '';
  const { kind, value } = classifyChannel(channel);
  if (kind !== 'url') return '';
  let u;
  try { u = new URL(value); } catch { return ''; }
  const shown = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  if (shown === `https://${base}/install`) return '';
  return `  - update channel: TT_CHANNEL=${shown} is not used for updates on Linux — \`${cliName} update\` fetches https://${base}/install with the installed (pinned) installer, and only a bundle signed for ${base} installs`;
}
