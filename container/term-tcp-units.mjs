import { readdirSync, readFileSync, lstatSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const PRODUCT_TERM_UNIT = /^termtether(-.*)?-term\.service$/;

export function isProductTermUnit(name) { return PRODUCT_TERM_UNIT.test(String(name ?? '')); }

export function unitTcpPort(text) {
  const m = /(?:--port|-p)[ =](\d+)/.exec(String(text ?? '').replace(/\n/g, ' '));
  return m ? Number(m[1]) : null;
}

export function unitProduct(name) { return String(name).replace(/-term\.service$/, ''); }

export function termTcpUnits(units, { isOwned = () => false } = {}) {
  const out = [];
  for (const u of units || []) {
    if (!u || u.symlink || !isProductTermUnit(u.name)) continue;
    const port = unitTcpPort(u.text);
    if (port == null) continue;
    const product = unitProduct(u.name);
    out.push({ unit: u.name, port, product, owned: Boolean(isOwned(product)) });
  }
  return out.sort((a, b) => a.unit.localeCompare(b.unit));
}

export function termTcpUnitsReport(found, { cliName = 'termtether' } = {}) {
  const lines = [];
  if (!found || !found.length) {
    lines.push('  ✓ terminal units: none listens on TCP (every termtether terminal unit serves a socket)');
    return { lines, degraded: false };
  }
  for (const f of found) {
    lines.push(`  ✗ terminal units: ${f.unit} listens on TCP 127.0.0.1:${f.port} — an unauthenticated shell any web page on this machine can open.`);
    lines.push(f.owned
      ? `      It is ${f.product}'s terminal. Fix: run \`${f.product} update\` (it moves onto a private socket).`
      : `      No installed product owns it. Fix: run \`${cliName} update\` (it stops and parks it), or: systemctl --user disable --now ${f.unit}`);
  }
  return { lines, degraded: true };
}

export function readTermUnits({ unitDir, home, fs = { readdirSync, readFileSync, lstatSync, statSync, existsSync } }) {
  let names = [];
  try { names = fs.readdirSync(unitDir); } catch { return { units: [], isOwned: () => false }; }
  const units = [];
  for (const name of names) {
    if (!isProductTermUnit(name)) continue;
    const p = join(unitDir, name);
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    const symlink = st.isSymbolicLink();
    if (!symlink && !st.isFile()) continue;
    let text = '';
    if (!symlink) { try { text = fs.readFileSync(p, 'utf8'); } catch { continue; } }
    units.push({ name, text, symlink });
  }
  const is = (p, kind) => { try { return fs.statSync(p)[kind](); } catch { return false; } };
  const isOwned = (product) => is(join(unitDir, `${product}-mobilebar.service`), 'isFile')
    || is(join(home, '.local', 'share', product), 'isDirectory')
    || fs.existsSync(join(home, '.local', 'bin', product));
  return { units, isOwned };
}
