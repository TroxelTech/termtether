
const KEY_RE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function unquote(raw) {
  const v = raw.trim();
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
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

export function parseSiteEnv(text) {
  const env = Object.create(null);
  const skipped = [];
  const lines = String(text == null ? '' : text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const m = KEY_RE.exec(line);
    if (!m) { skipped.push(i + 1); continue; }
    env[m[1]] = unquote(m[2]);
  }
  return { env, skipped };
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
