import { settingSpec } from './settings.mjs';
import { MAX_SNIPPETS, MAX_LABEL, MAX_TEXT } from './snippet-store.mjs';
import { validTheme, cleanKeymap, cleanOrder } from './prefs-schema.mjs';
import { MAX_PORTS, validPort, validName, validPath } from './fwd-store.mjs';
import { parseTarget, literalAddr, targetAllowed, targetWarning, LOCAL_HOST } from './fwd-target.mjs';
import { debugPortWarning } from './fwd-deny.mjs';

export const BACKUP_FORMAT = 'termtether-backup';
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 1024 * 1024;

const TOP_FIELDS = ['format', 'v', 'exported', 'settings', 'prefs', 'snippets', 'forwards'];
const PREF_FIELDS = ['theme', 'keys', 'order'];
const SNIPPET_FIELDS = ['label', 'text'];
const FORWARD_FIELDS = ['target', 'scheme', 'name', 'path'];

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const onlyFields = (o, allowed) => Object.keys(o).every((k) => allowed.includes(k));
const canon = (v) => (Array.isArray(v) ? v.map(canon)
  : isObj(v) ? Object.keys(v).sort().reduce((a, k) => { a[k] = canon(v[k]); return a; }, {}) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const nonEmpty = (o) => isObj(o) && Object.keys(o).length > 0;
const HIDDEN = '\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\u034f\\ufe00-\\ufe0f\\u{e0100}-\\u{e01ef}';
const HIDDEN_LABEL = new RegExp(`[${HIDDEN}]`, 'u');
const HIDDEN_TEXT = new RegExp(`(?![\\t\\n])[${HIDDEN}]`, 'u');

const fwdTarget = (t) => (t.local ? String(t.port) : `${t.host}:${t.port}`);

export function buildBundle({ settingsRows = [], prefs = {}, snippets = [], forwards = [], now = Date.now } = {}) {
  const settings = {};
  for (const r of Array.isArray(settingsRows) ? settingsRows : []) {
    const spec = r && settingSpec(r.key);
    if (spec && r.source === 'user' && typeof r.value === 'boolean') settings[spec.key] = r.value;
  }
  const p = {};
  if (isObj(prefs)) {
    if (validTheme(prefs.theme)) p.theme = prefs.theme;
    const keys = cleanKeymap(prefs.keys); if (nonEmpty(keys)) p.keys = keys;
    const order = cleanOrder(prefs.order); if (nonEmpty(order)) p.order = order;
  }
  return {
    format: BACKUP_FORMAT,
    v: BACKUP_VERSION,
    exported: new Date(now()).toISOString(),
    settings,
    prefs: p,
    snippets: (Array.isArray(snippets) ? snippets : [])
      .filter((s) => s && typeof s.label === 'string' && typeof s.text === 'string')
      .map((s) => ({ label: s.label, text: s.text })),
    forwards: (Array.isArray(forwards) ? forwards : [])
      .filter((e) => e && typeof e.target === 'string')
      .map((e) => ({ target: e.target, scheme: e.scheme === 'https' ? 'https' : 'http', name: e.name || '', path: e.path || '/' })),
  };
}

export function parseBundle(o) {
  const no = (error) => ({ ok: false, error });
  if (!isObj(o) || o.format !== BACKUP_FORMAT) return no('not a TermTether export file');
  if (typeof o.v !== 'number' || !Number.isInteger(o.v)) return no('not a TermTether export file');
  if (o.v > BACKUP_VERSION) return no('made by a newer TermTether — update this box first');
  if (o.v !== BACKUP_VERSION) return no('not a TermTether export file');
  if (!onlyFields(o, TOP_FIELDS)) return no('the file has fields this box does not know');
  if (own(o, 'exported') && (typeof o.exported !== 'string' || o.exported.length > 40)) return no('bad export time');
  if (own(o, 'settings') && (!isObj(o.settings) || Object.keys(o.settings).length > 64)) return no('bad settings');
  if (own(o, 'prefs') && (!isObj(o.prefs) || !onlyFields(o.prefs, PREF_FIELDS))) return no('bad prefs');
  if (own(o, 'snippets')) {
    if (!Array.isArray(o.snippets)) return no('bad snippets');
    if (o.snippets.length > MAX_SNIPPETS) return no(`more than ${MAX_SNIPPETS} snippets`);
    if (!o.snippets.every((s) => isObj(s) && onlyFields(s, SNIPPET_FIELDS))) return no('bad snippets');
  }
  if (own(o, 'forwards')) {
    if (!Array.isArray(o.forwards)) return no('bad forwards');
    if (o.forwards.length > MAX_PORTS) return no(`more than ${MAX_PORTS} forwards`);
    if (!o.forwards.every((f) => isObj(f) && onlyFields(f, FORWARD_FIELDS))) return no('bad forwards');
  }
  return {
    ok: true,
    bundle: {
      exported: o.exported || '',
      settings: o.settings || {},
      prefs: o.prefs || {},
      snippets: o.snippets || [],
      forwards: o.forwards || [],
    },
  };
}

const onOff = (v) => (v ? 'on' : 'off');
const showPref = (k, v) => (k === 'theme' ? String(v)
  : k === 'keys' ? `${Object.keys(v).filter((x) => x !== 'kmv').length} shortcuts`
    : `${(v.tmux || []).length + (v.ess || []).length} buttons`);
const PREF_LABEL = { theme: 'Default theme', keys: 'Keyboard shortcuts', order: 'Bar layout' };

function planSettings(b, cur) {
  const rows = Array.isArray(cur.settingsRows) ? cur.settingsRows : [];
  const prefs = isObj(cur.prefs) ? cur.prefs : {};
  const out = [];
  for (const key of Object.keys(b.settings)) {
    const spec = settingSpec(key);
    const v = b.settings[key];
    if (!spec) { out.push({ kind: 'setting', key, label: key, status: 'skip', why: 'not a setting on this box' }); continue; }
    const item = { kind: 'setting', key: spec.key, label: spec.label };
    if (spec.type !== 'boolean' || typeof v !== 'boolean') { out.push({ ...item, status: 'skip', why: 'expected on or off' }); continue; }
    const r = rows.find((x) => x.key === spec.key);
    item.value = v; item.show = onOff(v);
    if (r && r.locked) { out.push({ ...item, status: 'skip', why: 'set by the operator on this box' }); continue; }
    const here = r ? r.value : spec.default;
    if (here === v) out.push({ ...item, status: 'same' });
    else out.push({ ...item, status: r && r.source === 'user' ? 'conflict' : 'new', current: onOff(here) });
  }
  for (const k of PREF_FIELDS) {
    if (!own(b.prefs, k)) continue;
    const v = b.prefs[k];
    const item = { kind: 'pref', key: k, label: PREF_LABEL[k] };
    const clean = k === 'theme' ? (validTheme(v) ? v : null) : k === 'keys' ? cleanKeymap(v) : cleanOrder(v);
    if (clean == null || !same(clean, v)) { out.push({ ...item, status: 'skip', why: k === 'theme' ? 'not a theme this box has' : 'not in the form this box stores' }); continue; }
    item.value = clean; item.show = showPref(k, clean);
    const here = prefs[k];
    if (here !== undefined && same(here, clean)) out.push({ ...item, status: 'same' });
    else if (here !== undefined) out.push({ ...item, status: 'conflict', current: (k === 'theme' ? validTheme(here) : isObj(here)) ? showPref(k, here) : 'set' });
    else out.push({ ...item, status: 'new' });
  }
  return out;
}

function planSnippets(b, cur) {
  const box = Array.isArray(cur.snippets) ? cur.snippets : [];
  const claimed = new Set();
  let room = MAX_SNIPPETS - box.length;
  const seen = [];
  return b.snippets.map((s) => {
    const label = s.label, text = s.text;
    if (typeof label !== 'string' || typeof text !== 'string') return { kind: 'snippet', label: '', text: '', status: 'skip', why: 'label and text must be text' };
    const item = { kind: 'snippet', label, text };
    if (!label.trim() || label.length > MAX_LABEL) return { ...item, status: 'skip', why: `label must be 1–${MAX_LABEL} characters` };
    if (!text || text.length > MAX_TEXT) return { ...item, status: 'skip', why: `text must be 1–${MAX_TEXT} characters` };
    if (HIDDEN_LABEL.test(label) || HIDDEN_TEXT.test(text)) return { ...item, status: 'skip', why: 'contains hidden or control characters' };
    if (seen.some((x) => x.label === label && x.text === text)) return { ...item, status: 'same' };
    seen.push(item);
    if (box.some((x) => x && x.label === label && x.text === text)) return { ...item, status: 'same' };
    const i = box.findIndex((x, j) => x && x.label === label && !claimed.has(j));
    if (i >= 0) { claimed.add(i); return { ...item, status: 'conflict', i, current: String(box[i].text) }; }
    if (room <= 0) return { ...item, status: 'skip', why: `snippet limit reached (${MAX_SNIPPETS})` };
    room--;
    return { ...item, status: 'new' };
  });
}

function planForwards(b, cur) {
  const box = Array.isArray(cur.forwards) ? cur.forwards : [];
  const deny = typeof cur.deny === 'function' ? cur.deny() : (cur.deny || []);
  let room = MAX_PORTS - box.length;
  const seen = new Set();
  return b.forwards.map((f) => {
    const raw = { kind: 'forward', target: typeof f.target === 'string' ? f.target.slice(0, 300) : '', scheme: f.scheme, name: f.name, path: f.path };
    if (!cur.forwardsEnabled) return { ...raw, status: 'skip', why: 'HTTP forwarding is not available on this box' };
    const t = typeof f.target === 'string' && !/^https?:/i.test(f.target) ? parseTarget(f.target) : null;
    if (!t) return { ...raw, status: 'skip', why: 'not a port or host:port' };
    if (!validPort(t.port, deny)) return { ...raw, status: 'skip', why: 'not a port this box will forward' };
    const lit = t.local ? LOCAL_HOST : literalAddr(t.host);
    if (lit && !targetAllowed(t.host, lit)) return { ...raw, status: 'skip', why: 'not a host this box will forward to' };
    const scheme = f.scheme === undefined ? 'http' : f.scheme;
    if (scheme !== 'http' && scheme !== 'https') return { ...raw, status: 'skip', why: 'scheme must be http or https' };
    const name = validName(f.name);
    if (name == null) return { ...raw, status: 'skip', why: 'bad name' };
    const path = validPath(f.path);
    if (path == null) return { ...raw, status: 'skip', why: 'bad path' };
    const target = fwdTarget(t);
    const item = { kind: 'forward', target, host: t.host, port: t.port, scheme, name, path };
    const warn = [debugPortWarning(t.port), lit ? targetWarning(lit) : ''].filter(Boolean).join(' · ');
    if (warn) item.warn = warn;
    if (seen.has(target)) return { ...item, status: 'skip', why: 'listed twice in the file' };
    seen.add(target);
    const e = box.find((x) => x && x.host === t.host && x.port === t.port);
    if (e) {
      if (e.scheme === scheme && (e.name || '') === name && (e.path || '/') === path) return { ...item, status: 'same' };
      return { ...item, status: 'conflict', current: { scheme: e.scheme, name: e.name || '', path: e.path || '/' } };
    }
    if (room <= 0) return { ...item, status: 'skip', why: `too many HTTP forwards (${MAX_PORTS})` };
    room--;
    return { ...item, status: 'new' };
  });
}

function enc(s) {
  const t = typeof s === 'string' ? s : '';
  try { return encodeURIComponent(t); } catch (e) { return 'bad-' + t.length; }
}
function stampIds(items, idFor) {
  const seen = new Map();
  for (const it of items) {
    const base = idFor(it);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    it.id = n === 1 ? base : base + '#' + n;
  }
  return items;
}

export function planImport(bundle, cur = {}) {
  return {
    settings: stampIds(planSettings(bundle, cur), (it) => (it.kind === 'pref' ? 'pref:' : 'setting:') + enc(it.key)),
    snippets: stampIds(planSnippets(bundle, cur), (it) => 'snippet:' + enc(it.label)),
    forwards: stampIds(planForwards(bundle, cur), (it) => 'forward:' + enc(it.target) + '/' + enc(it.name)),
  };
}

