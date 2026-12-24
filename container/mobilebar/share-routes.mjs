import { addShare, removeShare, setShareCap, setShareRole, parseShareRole, readShares, SHARE_ROLES, parseShareTarget, MAX_SHARES, SHARE_EMAIL_NOTE, SHARE_ACCESS_NOTE, SHARE_LOGIN_NOTE, SHARE_KICK_NOTE, SHARE_CAP_NOTIFICATIONS } from './share-store.mjs';
import { JSON_HEADERS } from './http-util.mjs';
import { isMcpRequest, MCP_SHARE_UI_ONLY_MSG } from './mcp-token.mjs';
import { CO_OWNER_GRANTS_CO_OWNER, ROLE_CO_OWNER, ROLE_READ_ONLY } from './share-role-gate.mjs';

const kindOf = (sub) => (String(sub).startsWith('email:') ? 'email' : 'github');
const capsOf = (e) => (e.caps && e.caps[SHARE_CAP_NOTIFICATIONS] ? { notifications: true } : {});
const view = (shares) => shares.map((e) => ({ sub: e.sub, kind: kindOf(e.sub), added: e.added || '', role: e.role, caps: capsOf(e) }));

export function createShareRoutes({ file, sync, owners = () => new Set(), allowedNow = () => new Set(), readJsonBody, log = console, now, callerRole = null, linksBy = null, coOwnerGrantsCoOwner = CO_OWNER_GRANTS_CO_OWNER }) {
  const reply = (res, status, body) => { res.writeHead(status, { ...JSON_HEADERS }); res.end(JSON.stringify(body)); };
  const state = () => {
    const cur = readShares(file);
    const rows = view(cur.shares);
    let unknown = 0;
    for (const row of rows) {
      if (row.role !== ROLE_READ_ONLY || typeof linksBy !== 'function') continue;
      let by = null;
      try { by = linksBy(row.sub); } catch { by = null; }
      if (by && by.links.length) row.links = by.links;
      if (by) unknown = by.unknown;
    }
    return {
      ok: true, shares: rows, ...(unknown ? { linksUnknown: unknown } : {}), max: MAX_SHARES, roles: SHARE_ROLES,
      ...(cur.refused ? { refused: `shares.json ${cur.refused}` } : {}),
      notes: { access: SHARE_ACCESS_NOTE, email: SHARE_EMAIL_NOTE, login: SHARE_LOGIN_NOTE, kick: SHARE_KICK_NOTE },
    };
  };
  return function serveShare(req, res) {
    if (req.method === 'GET') return reply(res, 200, state());
    if (req.method !== 'POST') { res.writeHead(405, { ...JSON_HEADERS, allow: 'GET, POST' }); return res.end('{"ok":false,"error":"method"}'); }
    return readJsonBody(req, res, (m) => {
      const op = m && m.op;
      if (op !== 'add' && op !== 'rm' && op !== 'cap' && op !== 'role') return reply(res, 400, { ok: false, error: 'op must be add, rm, cap or role' });
      if (isMcpRequest(req) && op !== 'rm') return reply(res, 403, { ok: false, code: 'ui-only', error: MCP_SHARE_UI_ONLY_MSG });
      let who = 'owner';
      if (typeof callerRole === 'function') { try { who = callerRole(req) || 'unknown'; } catch { who = 'unknown'; } }
      if (who === ROLE_CO_OWNER && !coOwnerGrantsCoOwner) {
        const asks = typeof m.role === 'string' && m.role.trim().toLowerCase() === ROLE_CO_OWNER;
        const t = parseShareTarget(m.target);
        let targetsCoOwner = false;
        if (t.ok) { try { targetsCoOwner = readShares(file).shares.some((e) => e.sub === t.sub && e.role === ROLE_CO_OWNER); } catch { targetsCoOwner = true; } }
        if (((op === 'add' || op === 'role') && asks) || targetsCoOwner) return reply(res, 403, { ok: false, code: 'owner-only', error: 'only the box owner can grant or change co-owner access' });
      }
      if (op === 'add' && m.role != null) {
        const t = parseShareTarget(m.target), want = parseShareRole(m.role);
        if (t.ok && want.ok) {
          let have = null;
          try { have = readShares(file).shares.find((e) => e.sub === t.sub) || null; } catch { have = null; }
          if (have && have.role !== want.role) {
            return reply(res, 409, { ok: false, code: 'role-via-add', role: have.role, error: `${t.sub} is already shared as ${have.role}. Change their role on their row (op:'role'), not with Share.` });
          }
        }
      }
      let r;
      try {
        if (op === 'cap') {
          if (m.cap !== SHARE_CAP_NOTIFICATIONS) return reply(res, 400, { ok: false, error: 'unknown share capability' });
          if (m.on !== true && m.on !== false) return reply(res, 400, { ok: false, error: 'a capability is on or off' });
          r = setShareCap(file, m.target, m.cap, m.on);
        } else if (op === 'role') r = setShareRole(file, m.target, m.role);
        else if (op === 'add') r = addShare(file, m.target, { owners: owners(), ...(now ? { now } : {}), ...(m.role != null ? { role: m.role } : {}) });
        else r = removeShare(file, m.target);
      } catch (e) {
        log.error(`[termtether/share] could not save the share list: ${e && e.code ? e.code : 'error'}`);
        return reply(res, 500, { ok: false, error: 'could not save the share list' });
      }
      if (!r.ok) return reply(res, 400, { ok: false, error: r.why });
      if (r.added || r.removed || r.changed) {
        try { sync.reload(); } catch { /* empty */ }
        const what = op === 'cap' ? `notifications ${r.on ? 'on' : 'off'} for a`
          : op === 'role' ? `role ${r.from} -> ${r.role} for a`
          : op === 'add' ? (r.added ? `added (${r.role}) a` : `updated (${r.role}) a`) : 'removed a';
        log.log(`[termtether/share] ${what} ${kindOf(r.sub)} share (now ${r.shares.length}) — from the ${who}'s client`);
      }
      let still = false;
      if (op === 'rm') { try { still = allowedNow().has(r.sub); } catch { still = false; } }
      const warn = op === 'add'
        ? (kindOf(r.sub) === 'email' ? SHARE_EMAIL_NOTE : SHARE_LOGIN_NOTE)
        : (op === 'rm' ? (still ? `${r.sub} is STILL allowed by TT_ALLOWED_SUBS in relay.env — remove it there to cut them off.` : SHARE_KICK_NOTE) : '');
      const extra = op === 'add' ? { added: !!r.added, role: r.role, changed: !!r.changed }
        : op === 'rm' ? { removed: !!r.removed, stillAllowed: still }
        : op === 'role' ? { role: r.role, from: r.from, changed: !!r.changed }
        : { cap: r.cap, on: !!r.on, changed: !!r.changed };
      return reply(res, 200, { ...state(), sub: r.sub, ...extra, ...(warn ? { warn } : {}) });
    }, 4096);
  };
}

export { parseShareTarget };
