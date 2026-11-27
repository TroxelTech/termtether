import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createPublicKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fpWords as sharedWords, wordList as sharedList } from './fp-shared.mjs';
import { TOOLBAR_SRC } from './ui-src.mjs';

const BOOT = readFileSync(fileURLToPath(new URL('./bootstrap.js', import.meta.url)), 'utf8');
const TB = TOOLBAR_SRC;
const WORDS_JS = readFileSync(fileURLToPath(new URL('./fp-words.js', import.meta.url)), 'utf8');

function fn(src, sig) {
  const a = src.indexOf(sig);
  assert.ok(a >= 0, 'missing ' + sig);
  const b = src.indexOf('\n  }\n', a);
  assert.ok(b > a, 'unterminated ' + sig);
  return src.slice(a, b + 4);
}
function evalConst(src, name) {
  const a = src.indexOf('const ' + name + ' =');
  assert.ok(a >= 0, name);
  const b = src.indexOf(';\n', a);
  return new Function(src.slice(a, b + 1) + '\nreturn ' + name + ';')();
}

const TTK = 'V4jjS2b4QnwzNG7adfVWiogGKrnVHXs-HeKWih5fPfs';
const KNOWN = 'SHA256:' + TTK;

test('the pinned bootstrap embeds the same BIP39 list fp-words.js ships', () => {
  const packedBoot = evalConst(BOOT, '_TT_WORD_PACK');
  const packedCard = evalConst(WORDS_JS, '_PACKED');
  assert.equal(packedBoot, packedCard);
  const start = BOOT.indexOf('  const _TT_WORD_PACK =');
  const end = BOOT.indexOf('  function showTrust(info) {');
  const api = new Function('document', BOOT.slice(start, end) + '\nreturn { fpWords, ttWordList };')({
    createElement: () => ({ style: {}, textContent: '' }),
  });
  const list = api.ttWordList();
  assert.equal(list.length, 2048);
  assert.deepEqual(list, sharedList());
  assert.equal(createHash('sha256').update(list.join('\n') + '\n').digest('hex'),
    '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
  assert.deepEqual(api.fpWords(KNOWN), sharedWords(KNOWN));
  assert.deepEqual(api.fpWords(KNOWN), 'fiscal either spot social loud dignity'.split(' '));
  assert.deepEqual(api.fpWords('SHA256:abc'), []);
  assert.deepEqual(api.fpWords('SHA256:' + 'A'.repeat(42)), []);
});

test('fragmentFields accepts #tto= and #ttk= in either order, and fail-closes otherwise', () => {
  const a = BOOT.indexOf('  function fragmentFields(');
  const b = BOOT.indexOf('\n  }\n', BOOT.indexOf('  function shareAnchor('));
  const { fragmentFields, shareAnchor } = new Function(BOOT.slice(a, b + 4) + '\nreturn { fragmentFields, shareAnchor };')();
  assert.equal(shareAnchor('#tto=OctoCat', null, null), 'octocat');
  assert.deepEqual(fragmentFields('#tto=OctoCat&ttk=' + TTK), { tto: 'octocat', ttk: TTK, ttv: false });
  assert.deepEqual(fragmentFields('#ttk=' + TTK + '&tto=octocat'), { tto: 'octocat', ttk: TTK, ttv: false });
  assert.deepEqual(fragmentFields('#ttv=1'), { tto: '', ttk: '', ttv: true });
  assert.equal(shareAnchor('#tto=alice&ttk=' + TTK, 'carol', null), '');
  assert.equal(shareAnchor('#ttk=' + TTK + '&tto=alice', null, '{"kty":"EC"}'), '');
  for (const h of ['#tto=a&x=1', '#x=1&tto=alice', '#tto=alice&ttk=' + TTK.slice(0, 42), '#ttv=1&ttk=' + TTK,
    '#tto=alice&tto=bob', '#ttk=' + TTK + '&ttk=' + TTK, '#tto=alice&ttk=' + TTK + '&z=1', '#ttv=2', '#TTK=' + TTK, '#ttv=1&tto=alice']) {
    assert.deepEqual(fragmentFields(h), { tto: '', ttk: '', ttv: false }, JSON.stringify(h));
  }
});

async function boxKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const pub = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  const der = createPublicKey({ key: pub, format: 'jwk' }).export({ type: 'spki', format: 'der' });
  const fp = 'SHA256:' + createHash('sha256').update(der).digest('base64url');
  return { pub, fp, keyId: JSON.stringify(pub) };
}

function screenHarness({ pin, ttk, verify } = {}) {
  const mem = new Map();
  if (pin) mem.set('ttbox:aidev', pin);
  const localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: (k) => { mem.delete(k); },
  };
  const shown = [];
  const ui = {
    raise() {},
    set(t) { shown.push([{ textContent: t }]); },
    btn(label, onClick) { return { textContent: label, _click: onClick, style: {} }; },
    actions(nodes) { shown.push(nodes); },
  };
  const start = BOOT.indexOf('  const _TT_WORD_PACK =');
  const end = BOOT.indexOf('  function showTrust(info) {');
  const screens = ['async function fpOfStoredKey(keyId) {', 'function showTtkMatch(handle, fp) {',
    'function showTtkMismatch(handle) {', 'function showTtkRefused(info) {', 'function showVerifyWords(handle, fp) {',
    'async function ttkBeforeConnect(handle) {'].map((sig) => fn(BOOT, '  ' + sig)).join('');
  const make = new Function('document', 'crypto', 'btoa', 'localStorage', 'ui', 'ttBoxKey', 'setTimeout', '_ttTtk', '_ttVerify',
    BOOT.slice(start, end) + screens + '\nreturn { ttkBeforeConnect, fpOfStoredKey, fpWords };');
  const api = make(
    { createElement: () => ({ style: {}, textContent: '' }) },
    crypto, btoa, localStorage, ui, (h) => 'ttbox:' + h,
    (f) => { if (typeof f === 'function') f(); return 1; },
    ttk || '', !!verify);
  const texts = () => shown.flat().map((n) => (n && n.textContent) || '').filter(Boolean);
  return { api, mem, shown, texts };
}

async function until(pred) {
  const deadline = Date.now() + 2000;
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 0));
  }
}

test('a pinned key that matches #ttk= shows the six words and does not rewrite the pin', async () => {
  const k = await boxKey();
  const h = screenHarness({ pin: k.keyId, ttk: k.fp.slice('SHA256:'.length) });
  assert.equal(await h.api.fpOfStoredKey(k.keyId), k.fp);
  assert.equal(await h.api.ttkBeforeConnect('aidev'), 'go');
  assert.ok(h.texts().includes('Matches aidev'));
  assert.ok(h.texts().includes(sharedWords(k.fp).join(' ')));
  assert.equal(h.mem.get('ttbox:aidev'), k.keyId);
});

test('a pinned key that does not match #ttk= stops, leaves the pin, and offers no replace', async () => {
  const k = await boxKey();
  const other = await boxKey();
  const h = screenHarness({ pin: k.keyId, ttk: other.fp.slice('SHA256:'.length) });
  assert.equal(await h.api.ttkBeforeConnect('aidev'), 'stop');
  assert.ok(h.texts().some((t) => t.startsWith('This app trusted a different key for aidev')));
  assert.ok(h.texts().some((t) => /Forget this box/.test(t)));
  assert.ok(!h.texts().some((t) => /Replace|Trust this/.test(t)));
  assert.equal(h.mem.get('ttbox:aidev'), k.keyId);
  const bad = screenHarness({ pin: 'not-a-key', ttk: 'A'.repeat(43) });
  assert.equal(await bad.api.ttkBeforeConnect('aidev'), 'stop');
  assert.equal(bad.mem.get('ttbox:aidev'), 'not-a-key');
});

test('#ttv=1 shows the pinned key\'s words and waits, and names no key when nothing is pinned', async () => {
  const k = await boxKey();
  const h = screenHarness({ pin: k.keyId, verify: true });
  const p = h.api.ttkBeforeConnect('aidev');
  const cont = await until(() => h.shown.flat().find((n) => n && n.textContent === 'Continue'));
  assert.ok(h.texts().includes('Verify aidev'));
  assert.ok(h.texts().includes(sharedWords(k.fp).join(' ')));
  assert.ok(h.texts().includes(k.fp));
  cont._click();
  assert.equal(await p, 'go');
  assert.equal(h.mem.get('ttbox:aidev'), k.keyId);
  const fresh = screenHarness({ verify: true });
  const q = fresh.api.ttkBeforeConnect('aidev');
  const go = await until(() => fresh.shown.flat().find((n) => n && n.textContent === 'Continue'));
  assert.ok(fresh.texts().some((t) => t.startsWith('No key is pinned for aidev')));
  go._click();
  assert.equal(await q, 'go');
  assert.equal(fresh.mem.has('ttbox:aidev'), false);
});

test('a refused pairing link is shown as a refusal, not as a Trust prompt', () => {
  const src = BOOT.slice(BOOT.indexOf("    if (v && v.reason === 'needs-trust')"), BOOT.indexOf('    if (!v.ok) throw'));
  const route = (reason) => {
    const calls = [];
    try {
      new Function('v', 'showTrust', 'showTtkRefused', 'showGistDown', 'Object', src)(
        { reason, fp: KNOWN },
        () => calls.push('trust'),
        (v) => calls.push('refused:' + v.fp),
        () => calls.push('gist'),
        Object);
    } catch (e) { calls.push('throw:' + e.message); }
    return calls;
  };
  assert.deepEqual(route('ttk-refused'), ['refused:' + KNOWN, 'throw:trust']);
  assert.deepEqual(route('needs-trust'), ['trust', 'throw:trust']);
  assert.deepEqual(route('key-changed'), ['trust', 'throw:trust']);
});

test('a ttk pin records a notice whose value is exactly 1, and nothing else does', () => {
  const src = BOOT.slice(BOOT.indexOf('    if (_ttShareAnchor && v.pinned'), BOOT.indexOf('    if (v.gistChecked === true'));
  const run = (v) => {
    const store = new Map();
    new Function('v', 'sessionStorage', 'ttHandle', '_ttShareAnchor', 'owner', src)(
      v, { setItem: (k, val) => store.set(k, val) }, () => 'aidev', '', '');
    return store;
  };
  assert.equal(run({ ttkPinned: true, pinned: true }).get('tt_pin_notice:aidev'), '1');
  assert.equal(run({ pinned: true }).has('tt_pin_notice:aidev'), false);
  assert.equal(run({ ttkPinned: false }).has('tt_pin_notice:aidev'), false);
});

test('tt-forget drops only the asking frame\'s kernel anchor', () => {
  const store = new Map([
    ['tt_anchor:alice', '{"keyId":"a","owner":"alice"}'],
    ['tt_anchor:bob', '{"keyId":"b","owner":"bob"}'],
  ]);
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    removeItem: (k) => { store.delete(k); },
  };
  const listeners = [];
  const alice = {};
  const bob = {};
  const hex = (c) => c.repeat(32);
  const origin = (c) => 'https://sec-' + hex(c) + '.termtether.test';
  const frames = new Map([
    ['alice', { handle: 'alice', rec: { origin: origin('a') }, el: { contentWindow: alice } }],
    ['bob', { handle: 'bob', rec: { origin: origin('b') }, el: { contentWindow: bob } }],
  ]);
  const mgr = {
    byWindow: (w) => [...frames.values()].find((f) => f.el.contentWindow === w) || null,
    setState() {}, teardown() {}, front: () => 'bob',
    drop(handle) { frames.delete(handle); },
  };
  const reloads = [];
  const src = [
    '  const _TT_SEC_LABEL = /^sec-[0-9a-f]{32}$/;\n',
    fn(BOOT, '  function isSecBoxOrigin(origin, base) {'),
    fn(BOOT, '  function armKernelBridge(mgr, openBox) {'),
  ].join('');
  const preamble = `
    const _TT_FRAME_STATES = { live: 1, 'needs-signin': 1, 'needs-trust': 1, down: 1 };
    const _ttOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const _ttValidHandle = (h) => /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/.test(String(h || '')) ? String(h) : '';
    const ttBase = () => String(window.__TT_SIGNAL_HOST || '').toLowerCase().replace(/^signal\\./, '');
    const ttOnBoxOrigin = () => false;
    const ttAnchorKey = (h) => 'tt_anchor:' + h;
    function kernelAnchorWrite() {}
    function ttAnchorShape() { return null; }
  `;
  new Function('window', 'location', 'URL', 'Object', 'mgr', 'openBox', 'localStorage', preamble + src + '\narmKernelBridge(mgr, openBox);')(
    { __TT_SIGNAL_HOST: 'signal.termtether.test', addEventListener: (t, f) => listeners.push(f) },
    { hostname: 'sh.termtether.test', reload: () => reloads.push(1) },
    URL, Object, mgr, () => {}, localStorage);
  const send = (win, from, data) => { for (const f of listeners) f({ source: win, origin: from, data }); };
  send(alice, origin('a'), { type: 'tt-forget', handle: 'bob' });
  assert.equal(store.has('tt_anchor:alice'), true, 'extra key ignored');
  send(alice, origin('b'), { type: 'tt-forget' });
  assert.equal(store.has('tt_anchor:alice'), true, 'not from another frame\'s origin');
  send(alice, origin('a'), { type: 'tt-forget' });
  assert.equal(store.has('tt_anchor:alice'), false);
  assert.equal(store.get('tt_anchor:bob'), '{"keyId":"b","owner":"bob"}');
  assert.equal(frames.has('alice'), false, 'the forgotten background frame is torn down');
  assert.equal(frames.has('bob'), true);
  assert.deepEqual(reloads, []);
});

function grab(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('unbalanced ' + name);
}

function settingsHarness({ owner, parent } = {}) {
  const mem = new Map([['ttbox:aidev', 'PIN'], ['tt_owner:aidev', 'alice'], ['tt_gistid:aidev', '{"keyId":"PIN","gistId":"abc"}'], ['tt_at:tok', 'secret'], ['tt_ownerok:aidev', '{}'], ['tt_ownergrace:aidev', '{}']]);
  const sess = new Map([['tt_gist_owner:aidev', 'alice']]);
  const localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: (k) => { mem.delete(k); },
  };
  const sessionStorage = {
    getItem: (k) => (sess.has(k) ? sess.get(k) : null),
    removeItem: (k) => { sess.delete(k); },
  };
  const replaced = [];
  const reloads = [];
  const posted = [];
  const toasts = [];
  const timers = [];
  const location = {
    pathname: '/aidev', search: '?win=1',
    replace: (u) => replaced.push(u),
    reload: () => reloads.push(1),
  };
  const win = {
    __TT_SIGNAL_HOST: 'signal.termtether.test',
    parent: parent === undefined ? null : parent,
  };
  if (parent === undefined) {
    const p = { postMessage: (msg, origin) => posted.push([msg, origin]) };
    win.parent = p;
  }
  const rows = [];
  const item = (text, fn) => { const el = { textContent: text, style: {}, fn }; rows.push(el); return el; };
  item.group = () => {};
  item.fontRow = () => {};
  const over = {
    localStorage, sessionStorage, location, window: win, ttHandle: () => 'aidev',
    toast: (m) => toasts.push(m),
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; },
    clearTimeout: () => {},
    onTap: (btn, fn) => { btn._click = fn; },
    twoTap: null,
    isOwnerUi: () => owner === true,
    ownerUiShows: (key, isOwner) => isOwner === true || ['share', 'signOutAll', 'boxSettings', 'updates', 'notifs', 'usage', 'telemetry', 'feedback', 'aiModel', 'aiFix', 'aiRead', 'collab', 'agents', 'channels', 'boxMcp'].indexOf(key) < 0,
  };
  over.twoTap = new Function('onTap', 'toast', 'setTimeout', 'clearTimeout', grab(TB, 'twoTap') + '\nreturn twoTap;')(
    over.onTap, over.toast, over.setTimeout, over.clearTimeout);
  const inert = new Proxy(function () {}, {
    get: (t, k) => (k === Symbol.toPrimitive ? () => '' : inert),
    apply: () => inert,
  });
  const scope = new Proxy({}, {
    has: (t, k) => typeof k === 'string' && k !== 'arguments' && (k in over || !(k in globalThis)),
    get: (t, k) => (typeof k === 'symbol' ? undefined : (k in over ? over[k] : inert)),
  });
  const settingsRows = new Function('scope', 'with (scope) { return (' + grab(TB, 'settingsRows') + '); }')(scope);
  settingsRows(item);
  return { rows, mem, sess, replaced, reloads, posted, toasts, timers, location };
}

test('Check the fingerprint reloads into #ttv=1, for a guest and for the owner', () => {
  for (const owner of [false, true]) {
    const h = settingsHarness({ owner });
    const row = h.rows.find((r) => r.textContent === 'Check the fingerprint');
    assert.ok(row, 'missing for owner=' + owner);
    row.fn();
    assert.deepEqual(h.replaced, ['/aidev?win=1#ttv=1']);
    assert.deepEqual(h.reloads, [1]);
    assert.equal(h.mem.get('ttbox:aidev'), 'PIN', 'verify does not drop the pin');
  }
});

test('Forget this TermTether clears the pin and that handle\'s kernel anchor, and keeps the session', () => {
  const h = settingsHarness({ owner: false });
  const row = h.rows.find((r) => r.textContent === 'Forget this TermTether');
  assert.ok(row && row._click, 'two-tap is wired');
  row._click();
  assert.equal(h.mem.get('ttbox:aidev'), 'PIN', 'the first tap does not forget');
  assert.deepEqual(h.posted, []);
  row._click();
  assert.equal(h.mem.has('ttbox:aidev'), false);
  assert.equal(h.mem.has('tt_owner:aidev'), false);
  assert.equal(h.mem.has('tt_gistid:aidev'), false, 'the remembered gist id goes with the pin');
  assert.equal(h.sess.has('tt_gist_owner:aidev'), false);
  assert.equal(h.mem.has('tt_ownerok:aidev'), false, 'the live-check record goes with the pin');
  assert.equal(h.mem.has('tt_ownergrace:aidev'), false);
  assert.equal(h.mem.get('tt_at:tok'), 'secret', 'the sign-in stays');
  assert.deepEqual(h.posted, [[{ type: 'tt-forget' }, 'https://sh.termtether.test']]);
  assert.deepEqual(h.toasts, ['Stops trusting the pinned key. Sign-in stays.', 'Forgot the pinned key']);
  const reload = h.timers.find((t) => t.ms === 600);
  assert.ok(reload);
  reload.f();
  assert.deepEqual(h.reloads, [1]);
  const top = settingsHarness({ owner: true, parent: null });
  const again = top.rows.find((r) => r.textContent === 'Forget this TermTether');
  again._click(); again._click();
  assert.equal(top.mem.has('ttbox:aidev'), false);
  assert.equal(top.mem.has('tt_gistid:aidev'), false);
  assert.deepEqual(top.posted, [], 'no kernel, no postMessage');
});

test('the pin notice is shown once, and only for the exact value 1', () => {
  const a = TB.indexOf('setTimeout(function pinNotice() {');
  const src = TB.slice(a, TB.indexOf('}, 1600);', a) + 9);
  const run = (stored) => {
    const store = new Map(stored == null ? [] : [['tt_pin_notice:h', stored]]);
    const toasts = [];
    new Function('setTimeout', 'sessionStorage', 'ttHandle', 'toast', src)(
      (f) => f(),
      { getItem: (k) => (store.has(k) ? store.get(k) : null), removeItem: (k) => store.delete(k) },
      () => 'h', (m) => toasts.push(m));
    return { toasts, left: store.size };
  };
  const ok = run('1');
  assert.deepEqual(ok.toasts, ['Pinned from your box']);
  assert.equal(ok.left, 0);
  assert.deepEqual(run('true').toasts, []);
  assert.deepEqual(run('1<script>').toasts, []);
  assert.deepEqual(run(null).toasts, []);
});
