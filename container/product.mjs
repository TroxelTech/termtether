import { homedir } from 'node:os';
import { join } from 'node:path';

export function productFromBase(base) {
  const b = String(base || 'termtether.io').trim().toLowerCase().replace(/\.$/, '');
  if (!b || b === 'termtether.io') return 'termtether';
  if (b === 'termtether.dev') return 'termtether-dev';
  if (b.endsWith('.termtether.io')) {
    const sub = b.slice(0, -'.termtether.io'.length);
    if (sub && /^[a-z0-9-]+$/.test(sub)) return `termtether-${sub}`;
  }
  const slug = b.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? `termtether-${slug}` : 'termtether';
}

export function productPaths(product, home) {
  const h = home || homedir();
  const name = product || 'termtether';
  return {
    product: name,
    shareDir: join(h, '.local', 'share', name),
    configDir: join(h, '.config', name),
    cliName: name,
    cliPath: join(h, '.local', 'bin', name),
    proxyUnit: name === 'termtether' ? 'termtether-mobilebar' : `${name}-mobilebar`,
    macLabel: name === 'termtether' ? 'io.termtether.mobilebar' : `io.${name}.mobilebar`,
    termUnit: name === 'termtether' ? 'termtether-term' : `${name}-term`,
    termRunDir: name,
  };
}
