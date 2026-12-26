
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ALARM_FILE = 'pin-alarm.json';
export const PERSIST_MS = 5 * 60 * 1000;
export const REPEAT_MS = 6 * 60 * 60 * 1000;
export const MIN_GAP_MS = 60 * 60 * 1000;
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const KINDS = ['bootstrap', 'fwd'];
const HEX64 = /^[0-9a-f]{64}$/;

function rows(mismatches) {
  return [].concat(mismatches || []).map((m) => ({ path: String((m && m.path) || '').slice(0, 200), got: String((m && m.got) || '').toLowerCase() }))
    .filter((r) => r.path.startsWith('/') && HEX64.test(r.got))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
export function alarmKey(kind, mismatches) {
  return kind + '|' + rows(mismatches).map((r) => r.path + ':' + r.got).join(',');
}

function blank() { return { v: 1, active: {}, pushes: [], last: null }; }
export function parseAlarm(raw) {
  let j; try { j = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return blank(); }
  if (!j || j.v !== 1 || typeof j.active !== 'object' || !Array.isArray(j.pushes)) return blank();
  const act = {};
  for (const k of KINDS) if (j.active && j.active[k] && j.active[k].kind === k && Number.isFinite(j.active[k].first)) act[k] = j.active[k];
  return { v: 1, active: act, pushes: j.pushes.filter((p) => p && typeof p.key === 'string' && Number.isFinite(p.at)), last: j.last && typeof j.last === 'object' ? j.last : null };
}

export function createPinAlarm({ dir, handle = '', cli = 'termtether', note = '', send = () => {}, log = () => {}, now = () => Date.now(), read = readFileSync, write = writeFileSync } = {}) {
  const file = join(dir || '.', ALARM_FILE);
  let st;
  try { st = parseAlarm(read(file, 'utf8')); } catch { st = blank(); }
  const save = () => { try { write(file, JSON.stringify(st), { mode: 0o600 }); } catch (e) { log('could not write ' + file + ': ' + e.message); } };

  function observe(kind, mismatches) {
    if (!KINDS.includes(kind)) return 'ignored';
    const r = rows(mismatches);
    if (!r.length) return 'ignored';
    const t = now();
    const key = alarmKey(kind, r);
    let a = st.active[kind];
    if (!a || a.kind !== kind) { a = st.active[kind] = { kind, first: t, files: r }; save(); }
    a.files = r;
    if (t - a.first < PERSIST_MS) return 'pending';
    st.pushes = st.pushes.filter((p) => t - p.at < REPEAT_MS);
    // SAFETY: Rate limits: one push per distinct set of bytes per REPEAT_MS, and one of any kind per MIN_GAP_MS, so a hostile origin cannot turn the alarm into a flood.
    if (st.pushes.some((p) => p.key === key) || st.pushes.some((p) => t - p.at < MIN_GAP_MS)) return 'quiet';
    const what = r.map((x) => x.path).join(', ');
    send({
      urgent: true,
      tag: 'tt-pin-alarm',
      title: 'termtether: ' + (handle || 'your box') + ' is refusing the page infra serves',
      body: 'The ' + (kind === 'fwd' ? 'forwarding ' : '') + 'page infra serves (' + what + ') is not in the signed pin set this box holds, so ' + (kind === 'fwd' ? 'forwards are' : 'new connections are') + ' refused.' + (note && kind === 'bootstrap' ? ' ' + String(note) + '.' : '') + ' Run `' + cli + ' doctor` on the box.',
    });
    st.pushes.push({ key, at: t });
    st.last = { kind, first: a.first, pushedAt: t, files: r, resolvedAt: 0 };
    save();
    log(`${kind} bytes outside the signed pin set for ${Math.round((t - a.first) / 60000)} min — pushed the owner (${what})`);
    return 'sent';
  }

  function pass(kind) {
    let changed = false;
    for (const [k, a] of Object.entries(st.active)) if (k === kind || (a && a.kind === kind)) { delete st.active[k]; changed = true; }
    if (st.last && st.last.kind === kind && !st.last.resolvedAt) { st.last.resolvedAt = now(); changed = true; }
    if (changed) save();
  }

  function active(kind) { return !!st.active[kind]; }
  return { observe, pass, active, state: () => st };
}

export function describeAlarm(doc, now = Date.now(), { pinsOn = true } = {}) {
  const on = (k) => (typeof pinsOn === 'object' && pinsOn ? pinsOn[k] !== false : pinsOn !== false);
  const st = parseAlarm(doc);
  const out = [];
  for (const k of KINDS) {
    if (!on(k)) continue;
    const a = st.active[k];
    const pushed = st.last && st.last.kind === k && !st.last.resolvedAt;
    if (a && !pushed && now - a.first <= KEEP_MS) {
      const files = (Array.isArray(a.files) ? a.files : []).map((f) => `${f.path} live=${String(f.got || '').slice(0, 16)}`).join(', ');
      out.push({ red: true, text: `  ✗ pin alarm: the ${k === 'fwd' ? 'forwarding bootstrap' : 'bootstrap'} has served bytes outside the signed pin set since ${new Date(a.first).toISOString()} (${files})` + (k === 'bootstrap' ? '; push text is withheld until the box sees signed bytes again' : '') });
    }
  }
  const l = st.last;
  if (!l || !Number.isFinite(l.pushedAt) || now - l.pushedAt > KEEP_MS || !on(l.kind)) return out;
  const when = new Date(l.pushedAt).toISOString();
  const files = (Array.isArray(l.files) ? l.files : []).map((f) => `${f.path} live=${String(f.got || '').slice(0, 16)}`).join(', ');
  const kind = l.kind === 'fwd' ? 'forwarding bootstrap' : 'bootstrap';
  if (l.resolvedAt) out.push({ red: false, text: `  - pin alarm: the ${kind} served bytes outside the signed pin set (${files}); pushed ${when}, resolved ${new Date(l.resolvedAt).toISOString()}` });
  else out.push({ red: true, text: `  ✗ pin alarm: the ${kind} was serving bytes outside the signed pin set (${files}); the owner was pushed at ${when}. Unresolved until the box sees signed bytes again` });
  return out;
}
