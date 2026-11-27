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

export function cliFilesFrom(readSource, entry = 'termtether.mjs') {
  const out = [], seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push(name);
    let src; try { src = readSource(name); } catch { return; }
    if (!src) return;
    for (const m of String(src).matchAll(/(?:from|import)\s*['"]\.\/([A-Za-z0-9._-]+\.mjs)['"]/g)) walk(m[1]);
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
