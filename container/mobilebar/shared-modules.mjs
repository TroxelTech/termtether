import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SHARED_DIRS = Object.freeze(['../connector/', '../']);
export const SHARED_MODULES = Object.freeze(['product.mjs', 'box-mcp-audit.mjs', 'box-mcp-path.mjs']);
export const LAZY_SHARED_MODULES = Object.freeze(['box-mcp-install.mjs', 'box-mcp-register.mjs']);

export function sharedModuleUrl(name, base = import.meta.url, exists = existsSync) {
  for (const dir of SHARED_DIRS) {
    const url = new URL(dir + name, base);
    if (exists(fileURLToPath(url))) return url;
  }
  return null;
}

async function load(name) {
  const url = sharedModuleUrl(name);
  if (!url) {
    throw new Error(`${name} is not installed beside the proxy (looked in ${SHARED_DIRS.map((d) => d + name).join(', ')}) — re-run the installer`);
  }
  return import(url.href);
}

const lazy = new Map();
export function loadLazyShared(name) {
  if (!LAZY_SHARED_MODULES.includes(name)) return Promise.reject(new Error(`${name} is not a lazy shared module`));
  if (!lazy.has(name)) {
    const p = Promise.resolve().then(() => load(name));
    p.catch(() => lazy.delete(name));
    lazy.set(name, p);
  }
  return lazy.get(name);
}

export const { productFromBase } = await load('product.mjs');
export const { createAudit, MAX_LIMIT } = await load('box-mcp-audit.mjs');
export const { proxySocketPaths, ensureProxySocketDir } = await load('box-mcp-path.mjs');
