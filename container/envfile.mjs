
const ASSIGN = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function lineValue(raw) {
  const v = raw.trim();
  const q = v[0];
  if (q !== '"' && q !== "'") return v;
  if (v.length >= 2 && v.endsWith(q)) return v.slice(1, -1);
  return undefined;
}

export function envLines(text) {
  const out = [];
  const lines = String(text == null ? '' : text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#')) continue;
    const m = ASSIGN.exec(t);
    const value = m ? lineValue(m[2]) : undefined;
    if (value === undefined) { out.push({ line: i + 1, bad: true }); continue; }
    const raw = lines[i].replace(/\r$/, '');
    out.push({ line: i + 1, key: m[1], value, bare: raw.startsWith(`${m[1]}=`) });
  }
  return out;
}

export function readEnvFile(text) {
  const env = Object.create(null);
  const skipped = [];
  for (const l of envLines(text)) {
    if (l.bad) skipped.push(l.line);
    else env[l.key] = l.value;
  }
  return { env, skipped };
}

export function parseEnvFile(text) {
  return readEnvFile(text).env;
}
