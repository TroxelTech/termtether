
import { readEnvFile } from './envfile.mjs';

export function parseSiteEnv(text) {
  return readEnvFile(text);
}

export function layeredCfg(key, { env = {}, site = {}, relay = {}, fallback } = {}) {
  const e = env[key];
  const s = site[key];
  const r = relay[key];
  const has = (v) => v != null && v !== '';
  if (has(e) && e !== s && e !== r) return e;
  if (has(s)) return s;
  if (has(r)) return r;
  return has(e) ? e : fallback;
}


export function siteEnvCandidates({ explicit = '', configDir = '' } = {}) {
  return [explicit, configDir ? `${configDir}/site.env` : ''].filter(Boolean);
}

export function loadSiteEnv(candidates, read) {
  for (const p of candidates) {
    let text;
    try { text = read(p); } catch { continue; }
    const { env, skipped } = parseSiteEnv(text);
    return { path: p, env, skipped };
  }
  return { path: null, env: Object.create(null), skipped: [] };
}
