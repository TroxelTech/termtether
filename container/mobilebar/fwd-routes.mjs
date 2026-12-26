import { debugPortWarning } from './fwd-deny.mjs';
import { parseTarget, resolveTarget, targetWarning, targetDisplay, literalAddr, crossesNetworkInClear, LOCAL_HOST } from './fwd-target.mjs';
import { createFwdHints, probeTarget, probeTls, normalizeFp, certName, tlsVerdict } from './fwd-tls.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { isMcpRequest, mcpBodyOpAllowed, MCP_OP_MSG } from './mcp-token.mjs';
import { SHARE_CODE_TTL_MS } from './fwd-shares.mjs';
import { fwdRuleKey } from './fwd-store.mjs';

const SYNCED_MAX = 64;

export function createFwdRoutes({ store, codes, base, handle, fingerprint = () => '', ownerOf = (req) => req._ttOwner || '', isOwner = () => false, isBoxOwner = () => false, wordsOf = () => '', syncOn = () => false, shareTtlMs = SHARE_CODE_TTL_MS, checkPin = async () => {}, resolve = resolveTarget, readJsonBody, log = console, hints = createFwdHints(), probe = probeTarget, handshake = probeTls, tlsCa, jars = null }) {
  const enabled = () => !!base && !!handle && store.ok();
  const synced = new Map();
  const boxOwner = (req) => { try { return !!req && isBoxOwner(req) === true; } catch { return false; } };
  const actorOf = (req) => (isMcpRequest(req) ? 'mcp' : boxOwner(req) ? 'owner' : 'guest');
  const words = (fp) => { try { const w = wordsOf(fp); return typeof w === 'string' ? w : ''; } catch { return ''; } };
  const dropLabel = (label) => { codes.forget(label); hints.clear(label); if (jars) jars.dropLabel(label); };
  const withWarn = (e) => {
    const w = [debugPortWarning(e.port), targetWarning(e.addr)].filter(Boolean).join(' · ');
    const display = targetDisplay(e) + (e.addr && e.host !== LOCAL_HOST && !literalAddr(e.host) ? ` (${e.addr})` : '');
    const h = hints.get(e.label) || {};
    const extra = {};
    if (e.scheme === 'https') {
      if (h.tls) extra.tls = h.tls;
      else if (!e.pin && !certName(e.host)) extra.tls = { state: 'untrusted', fp: '', why: 'IP address' };
    } else if (h.suggest === 'https') extra.suggest = 'https';
    if (crossesNetworkInClear(e)) extra.cleartext = true;
    if (e.via) extra.via = { ...e.via, words: words(e.via.fp) };
    return { ...e, display, key: fwdRuleKey(e.host, e.port), ...(w ? { warn: w } : {}), ...extra };
  };
  const look = async (entry) => {
    if (!entry) return;
    hints.clear(entry.label);
    try {
      const r = await probe(entry, { ca: tlsCa });
      if (r && (r.tls || r.suggest)) hints.set(entry.label, r);
    } catch (e) { log.warn(`[termtether/fwd] probe failed: ${(e && e.message) || e}`); }
  };
  const owns = (req) => { try { return !!req && isOwner(req) === true; } catch { return false; } };
  const state = (req) => {
    const on = enabled();
    const mine = on && owns(req);
    const local = new Set((on && store.nosync()) || []);
    const ports = !on ? [] : store.list({ stopped: !isMcpRequest(req) }).map((e) => withWarn({ ...e, origin: `https://${e.label}.${base}`, ...(mine ? { shares: store.shares(e.target, { live: codes.shareLive }) } : {}), ...(local.has(fwdRuleKey(e.host, e.port)) ? { nosync: true } : {}) }));
    const away = on && boxOwner(req) ? [...synced.values()].map((x) => ({ key: x.key, target: x.target, name: x.rule.name, from: x.from ? words(x.from) : '', why: x.why })) : [];
    let syncing = false;
    try { syncing = on && boxOwner(req) && syncOn() === true; } catch { syncing = false; }
    return { ok: true, enabled: on, base: base || null, handle: handle || null, fp: on ? (fingerprint() || null) : null, canShare: mine, ports, ...(syncing ? { syncing: true } : {}), ...(away.length ? { synced: away } : {}) };
  };
  const reply = (res, code, obj) => {
    res.writeHead(code, { ...JSON_HEADERS });
    res.end(JSON.stringify(obj));
  };
  const refuse = (req, res, r) => reply(res, r.unsaved ? 500 : 400, { ...state(req), ok: false, error: r.error, ...(r.unsaved ? { unsaved: true } : {}) });
  const warm = (entry) => { if (entry && entry.label) Promise.resolve().then(() => checkPin(entry.label, entry.path)).catch((e) => log.warn(`[termtether/fwd] pin check for a new label failed: ${(e && e.message) || e}`)); };

  const open = async (req, res, port, share = false) => {
    const owner = ownerOf(req);
    if (share && !owns(req)) return reply(res, 403, { ...state(req), ok: false, code: 'owner-only', error: 'only the box owner can share a forward' });
    const e = store.byTarget(port);
    if (!e) return reply(res, 400, { ...state(req), ok: false, error: 'not forwarded' });
    if (!owner) return reply(res, 403, { ...state(req), ok: false, error: 'this box could not tell who you are' });
    try { await checkPin(e.label, e.path); } catch (err) {
      return reply(res, 502, { ...state(req), ok: false, error: 'The forwarding page infra serves is not the one this box trusts — update TermTether on the box, then try again.' });
    }
    const link = { origin: `https://${e.label}.${base}`, path: e.path };
    if (!share) return reply(res, 200, { ...state(req), open: { ...link, code: codes.issue({ label: e.label, port: e.port, owner }) } });
    const sh = store.addShare(e.label, { live: codes.shareLive, by: owner });
    if (sh.error) return reply(res, 400, { ...state(req), ok: false, error: sh.error });
    const code = codes.issue({ label: e.label, port: e.port, owner, share: true, sid: sh.id, ttlMs: shareTtlMs });
    if (typeof log.log === 'function') log.log(`[termtether/fwd] share link minted port=${e.port}${e.host !== '127.0.0.1' ? ` host=${e.host}` : ''} label=${e.label.slice(0, 6)}… share=${sh.id} (single use, ${Math.round(shareTtlMs / 60000)} min)`);
    return reply(res, 200, { ...state(req), share: { ...link, code, id: sh.id, ttlSec: Math.round(shareTtlMs / 1000) } });
  };

  const targetOf = (rule) => (rule.scheme === 'https' ? `https://${rule.host}:${rule.port}` : rule.host === LOCAL_HOST ? String(rule.port) : `${rule.host}:${rule.port}`);
  const shownTarget = (rule) => (rule.host === LOCAL_HOST ? String(rule.port) : `${rule.host}:${rule.port}`);
  const noteAway = (key, rule, from, why) => {
    synced.delete(key);
    synced.set(key, { key, rule: { ...rule }, target: shownTarget(rule), from: from || '', why });
    while (synced.size > SYNCED_MAX) synced.delete(synced.keys().next().value);
  };
  const WHY = { 'store unreadable': 'unreadable', 'too many HTTP forwards': 'full' };

  async function addSynced(key, rule, from) {
    let addr;
    if (rule.host !== LOCAL_HOST && !literalAddr(rule.host)) {
      try { addr = await resolve(rule.host); } catch { noteAway(key, rule, from, 'unresolved'); return { did: 'failed', why: 'unresolved', rule }; }
    }
    const r = store.add({ port: targetOf(rule), name: rule.name, path: rule.path, addr }, { actor: 'sync', ...(from ? { via: { fp: from, at: Date.now() } } : {}) });
    if (r.error) {
      const why = WHY[r.error] || 'denied';
      noteAway(key, rule, from, why);
      return { did: 'failed', why, rule };
    }
    synced.delete(key);
    return { did: 'added', rule, entry: r.entry };
  }

  async function applySynced({ key, rule, del = false, from = null, held = false } = {}) {
    const keep = store.nosync();
    if (keep == null) {
      if (!del && rule) noteAway(key, rule, from, 'unreadable');
      return del ? { did: 'none' } : { did: 'failed', why: 'unreadable', rule };
    }
    if (keep.includes(key)) return { did: 'none' };
    const cur = store.byKey(key);
    if (del) {
      synced.delete(key);
      if (!cur) return { did: 'none' };
      const r = store.remove(cur.target, { actor: 'sync' });
      if (r.error && !r.unsaved) return { did: 'none' };
      dropLabel(cur.label);
      return { did: 'removed', ...(r.unsaved ? { unsaved: true } : {}), rule: { host: cur.host, port: cur.port, scheme: cur.scheme, name: cur.name, path: cur.path } };
    }
    if (!cur) {
      if (store.stoppedHere(key)) return { did: 'none' };
      if (held) { noteAway(key, rule, from, 'held'); return { did: 'held', rule }; }
      return addSynced(key, rule, from);
    }
    let changed = false;
    if (cur.name !== rule.name || cur.path !== rule.path) {
      const r = store.edit(cur.target, { name: rule.name, path: rule.path }, { actor: 'sync' });
      if (!r.error) changed = true;
    }
    if ((cur.scheme || 'http') !== rule.scheme) {
      const r = store.setScheme(cur.target, rule.scheme, { actor: 'sync' });
      if (!r.error) { changed = true; hints.clear(cur.label); }
    }
    synced.delete(key);
    return changed ? { did: 'changed', rule } : { did: 'none' };
  }

  async function syncOp(req, res, body) {
    if (!boxOwner(req) || isMcpRequest(req)) return reply(res, 403, { ...state(req), ok: false, code: 'owner-only', error: 'only the box owner can change what box sync does here' });
    const key = String(body.key || '');
    if (body.op === 'resync') {
      const r = store.resync(key);
      if (r.error) return reply(res, 400, { ...state(req), ok: false, error: r.error });
      return reply(res, 200, state(req));
    }
    const held = synced.get(key);
    if (!held || held.why !== 'held') return reply(res, 400, { ...state(req), ok: false, error: 'no such rule waiting here' });
    if (body.op === 'dismiss') {
      const r = store.keepLocal(key);
      if (r.error) return reply(res, 400, { ...state(req), ok: false, error: r.error });
      synced.delete(key);
      return reply(res, 200, state(req));
    }
    const r = await addSynced(key, held.rule, held.from || null);
    if (r.did !== 'added') return reply(res, 400, { ...state(req), ok: false, error: `not forwarded here: ${r.why}` });
    warm(r.entry);
    return reply(res, 200, { ...state(req), entry: withWarn(r.entry) });
  }

  function serveForwards(req, res) {
    if (req.method === 'GET') return reply(res, 200, state(req));
    if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method not allowed' });
    readJsonBody(req, res, (body) => {
      if (!body || typeof body !== 'object') return reply(res, 400, { ok: false, error: 'bad json' });
      if (isMcpRequest(req) && !mcpBodyOpAllowed('/__termtether/forwards', body)) return reply(res, 403, { ok: false, code: 'mcp-op', error: MCP_OP_MSG });
      if (!enabled()) return reply(res, 409, { ok: false, error: 'HTTP forwarding is not available on this tier' });
      if (body.op === 'open') return open(req, res, body.port).catch(() => reply(res, 500, { ok: false, error: 'could not open' }));
      if (body.op === 'share') return open(req, res, body.port, true).catch(() => reply(res, 500, { ok: false, error: 'could not share' }));
      if (body.op === 'unshare') {
        if (!owns(req)) return reply(res, 403, { ...state(req), ok: false, code: 'owner-only', error: 'only the box owner can revoke a shared link' });
        const r = store.revokeShare(body.port, body.id);
        if (!r.error || r.unsaved) codes.forgetShare(String(body.id));
        if (r.error) return refuse(req, res, r);
        if (typeof log.log === 'function') log.log(`[termtether/fwd] share revoked share=${String(body.id)}`);
        return reply(res, 200, state(req));
      }
      if (body.op === 'trust') return trust(req, res, body).catch(() => reply(res, 500, { ...state(req), ok: false, error: 'could not trust that certificate' }));
      if (body.op === 'resync' || body.op === 'adopt' || body.op === 'dismiss') return syncOp(req, res, body).catch(() => reply(res, 500, { ...state(req), ok: false, error: 'could not change that rule' }));
      const before = store.byTarget(body.port);
      const by = { actor: actorOf(req) };
      if (body.op === 'add') {
        const t = parseTarget(body.port);
        if (t && !t.local) {
          return resolve(t.host).then((addr) => finishOp(req, res, body, before, store.add({ port: body.port, name: body.name, path: body.path, addr }, by)),
            () => reply(res, 400, { ...state(req), ok: false, error: `could not resolve ${t.host}` }));
        }
        return finishOp(req, res, body, before, store.add({ port: body.port, name: body.name, path: body.path }, by));
      }
      let r;
      if (body.op === 'remove') r = store.remove(body.port, by);
      else if (body.op === 'rotate') r = store.rotate(body.port);
      else if (body.op === 'scheme') r = store.setScheme(body.port, body.scheme, by);
      else if (body.op === 'edit') r = store.edit(body.port, { name: body.name, path: body.path }, by);
      else if (body.op === 'untrust') r = store.pin(body.port, '');
      else if (body.op === 'move') r = store.move(body.port, body.to);
      else if (body.op === 'inspect') {
        const e = store.byTarget(body.port);
        if (!e) return reply(res, 400, { ...state(req), ok: false, error: 'not forwarded' });
        if (e.scheme !== 'https') return reply(res, 400, { ...state(req), ok: false, error: 'only an HTTPS forward has a certificate to trust' });
        r = { entry: e };
      }
      else return reply(res, 400, { ok: false, error: 'unknown op' });
      return finishOp(req, res, body, before, r);
    }, 4096);
  }
  serveForwards.applySynced = applySynced;
  return serveForwards;

  async function trust(req, res, body) {
    const e = store.byTarget(body.port);
    if (!e) return reply(res, 400, { ...state(req), ok: false, error: 'not forwarded' });
    if (e.scheme !== 'https') return reply(res, 400, { ...state(req), ok: false, error: 'only an HTTPS forward has a certificate to trust' });
    const shown = body.fp == null || body.fp === '' ? '' : normalizeFp(body.fp);
    if (body.fp && !shown) return reply(res, 400, { ...state(req), ok: false, error: 'bad fingerprint' });
    const r = await handshake(e, { ca: tlsCa });
    const seen = r && r.tls ? normalizeFp(r.seen && r.seen.fp) : '';
    if (!seen) return reply(res, 502, { ...state(req), ok: false, error: 'could not reach the target to read its certificate' });
    if (shown !== seen) {
      const v = tlsVerdict(r.seen, e);
      hints.set(e.label, { tls: shown
        ? { state: e.pin ? 'changed' : 'untrusted', fp: seen, why: 'certificate changed' }
        : { state: v.state, fp: seen, ...(v.why ? { why: v.why } : {}) } });
      return reply(res, 409, { ...state(req), ok: false, fp: seen, error: shown
        ? 'the target presented a different certificate than the one shown — check the new fingerprint before trusting it'
        : 'check the certificate\'s fingerprint before trusting it' });
    }
    const p = store.pin(body.port, seen);
    if (p.error) return reply(res, 400, { ...state(req), ok: false, error: p.error });
    hints.set(e.label, { tls: { state: 'pinned', fp: seen } });
    return reply(res, 200, { ...state(req), entry: withWarn(p.entry) });
  }

  async function finishOp(req, res, body, before, r) {
    if (r && r.error && !r.unsaved) return refuse(req, res, r);
    if (before && (body.op === 'remove' || body.op === 'rotate')) dropLabel(before.label);
    if (r && r.unsaved) { warm(r.entry); return refuse(req, res, r); }
    if (r && r.entry && body.op !== 'inspect') warm(r.entry);
    if (r && r.entry && (body.op === 'add' || body.op === 'scheme' || body.op === 'untrust' || body.op === 'inspect')) await look(r.entry);
    return reply(res, 200, { ...state(req), ...(r && r.entry ? { entry: withWarn(r.entry) } : {}) });
  }
}
