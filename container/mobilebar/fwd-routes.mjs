import { debugPortWarning } from './fwd-deny.mjs';
import { parseTarget, resolveTarget, targetWarning, targetDisplay, literalAddr, crossesNetworkInClear, LOCAL_HOST } from './fwd-target.mjs';
import { createFwdHints, probeTarget, probeTls, normalizeFp, certName, tlsVerdict } from './fwd-tls.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { isMcpRequest, mcpBodyOpAllowed, MCP_OP_MSG } from './mcp-token.mjs';
import { SHARE_CODE_TTL_MS } from './fwd-shares.mjs';

export function createFwdRoutes({ store, codes, base, handle, fingerprint = () => '', ownerOf = (req) => req._ttOwner || '', isOwner = () => false, shareTtlMs = SHARE_CODE_TTL_MS, checkPin = async () => {}, resolve = resolveTarget, readJsonBody, log = console, hints = createFwdHints(), probe = probeTarget, handshake = probeTls, tlsCa, jars = null }) {
  const enabled = () => !!base && !!handle && store.ok();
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
    return { ...e, display, ...(w ? { warn: w } : {}), ...extra };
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
    const ports = !on ? [] : store.list().map((e) => withWarn({ ...e, origin: `https://${e.label}.${base}`, ...(mine ? { shares: store.shares(e.target, { live: codes.shareLive }) } : {}) }));
    return { ok: true, enabled: on, base: base || null, handle: handle || null, fp: on ? (fingerprint() || null) : null, canShare: mine, ports };
  };
  const reply = (res, code, obj) => {
    res.writeHead(code, { ...JSON_HEADERS });
    res.end(JSON.stringify(obj));
  };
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
    const sh = store.addShare(e.label, { live: codes.shareLive });
    if (sh.error) return reply(res, 400, { ...state(req), ok: false, error: sh.error });
    const code = codes.issue({ label: e.label, port: e.port, owner, share: true, sid: sh.id, ttlMs: shareTtlMs });
    if (typeof log.log === 'function') log.log(`[termtether/fwd] share link minted port=${e.port}${e.host !== '127.0.0.1' ? ` host=${e.host}` : ''} label=${e.label.slice(0, 6)}… share=${sh.id} (single use, ${Math.round(shareTtlMs / 60000)} min)`);
    return reply(res, 200, { ...state(req), share: { ...link, code, id: sh.id, ttlSec: Math.round(shareTtlMs / 1000) } });
  };

  return function serveForwards(req, res) {
    if (req.method === 'GET') return reply(res, 200, state(req));
    if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method not allowed' });
    readJsonBody(req, (body) => {
      if (!body || typeof body !== 'object') return reply(res, 400, { ok: false, error: 'bad json' });
      if (isMcpRequest(req) && !mcpBodyOpAllowed('/__termtether/forwards', body)) return reply(res, 403, { ok: false, code: 'mcp-op', error: MCP_OP_MSG });
      if (!enabled()) return reply(res, 409, { ok: false, error: 'HTTP forwarding is not available on this tier' });
      if (body.op === 'open') return open(req, res, body.port).catch(() => reply(res, 500, { ok: false, error: 'could not open' }));
      if (body.op === 'share') return open(req, res, body.port, true).catch(() => reply(res, 500, { ok: false, error: 'could not share' }));
      if (body.op === 'unshare') {
        if (!owns(req)) return reply(res, 403, { ...state(req), ok: false, code: 'owner-only', error: 'only the box owner can revoke a shared link' });
        const r = store.revokeShare(body.port, body.id);
        if (r.error) return reply(res, 400, { ...state(req), ok: false, error: r.error });
        codes.forgetShare(String(body.id));
        if (typeof log.log === 'function') log.log(`[termtether/fwd] share revoked share=${String(body.id)}`);
        return reply(res, 200, state(req));
      }
      if (body.op === 'trust') return trust(req, res, body).catch(() => reply(res, 500, { ...state(req), ok: false, error: 'could not trust that certificate' }));
      const before = store.byTarget(body.port);
      if (body.op === 'add') {
        const t = parseTarget(body.port);
        if (t && !t.local) {
          return resolve(t.host).then((addr) => finishOp(req, res, body, before, store.add({ port: body.port, name: body.name, path: body.path, addr })),
            () => reply(res, 400, { ...state(req), ok: false, error: `could not resolve ${t.host}` }));
        }
        return finishOp(req, res, body, before, store.add({ port: body.port, name: body.name, path: body.path }));
      }
      let r;
      if (body.op === 'remove') r = store.remove(body.port);
      else if (body.op === 'rotate') r = store.rotate(body.port);
      else if (body.op === 'scheme') r = store.setScheme(body.port, body.scheme);
      else if (body.op === 'edit') r = store.edit(body.port, { name: body.name, path: body.path });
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
  };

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
    if (r && r.error) return reply(res, 400, { ...state(req), ok: false, error: r.error });
    if (before && (body.op === 'remove' || body.op === 'rotate')) { codes.forget(before.label); hints.clear(before.label); if (jars) jars.dropLabel(before.label); }
    if (r && r.entry && body.op !== 'inspect') warm(r.entry);
    if (r && r.entry && (body.op === 'add' || body.op === 'scheme' || body.op === 'untrust' || body.op === 'inspect')) await look(r.entry);
    return reply(res, 200, { ...state(req), ...(r && r.entry ? { entry: withWarn(r.entry) } : {}) });
  }
}
