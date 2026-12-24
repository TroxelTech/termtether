import { existsSync } from 'node:fs';
import { isTerminal } from './collab-peers.mjs';
import { socialOn, socialDir, readChain, readState } from './social-store.mjs';
import { verifyChain } from './chain-core.mjs';
import { effectiveSettings, readStore, settingsFile, writeStoreValue, SCOPE_PRODUCT } from './settings.mjs';
import { syncPath } from './sync-store.mjs';
import {
  SYNC_ENABLED_KEY, openOwnerSyncStore, readAdmitted,
} from './sync-wire.mjs';
import { showUntrusted } from './untrusted-text.mjs';

const u = (v) => showUntrusted(v);
export const SYNC_SUBCOMMANDS = Object.freeze(['status', 'requests', 'confirm', 'remove', 'admit', 'on', 'off']);
const ago = (ms) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};
const short = (fp) => String(fp).slice(0, 19);

export async function syncCommand(argv, opts = {}) {
  const out = opts.out || console;
  const cliName = opts.cliName || 'termtether';
  const configDir = opts.configDir;
  const env = opts.env || process.env;
  const now = opts.now != null ? opts.now : Date.now();
  const sub = argv && argv[0];
  const usage = () => {
    out.error([
      `usage: ${cliName} sync status`,
      `       ${cliName} sync requests`,
      `       ${cliName} sync confirm <handle|fingerprint>`,
      `       ${cliName} sync remove <handle|fingerprint>`,
      `       ${cliName} sync admit <handle|fingerprint>`,
      `       ${cliName} sync on|off`,
    ].join('\n'));
    return 2;
  };
  if (!SYNC_SUBCOMMANDS.includes(sub)) return usage();
  const takesArg = sub === 'confirm' || sub === 'remove' || sub === 'admit';
  if (takesArg ? argv.length !== 2 : argv.length !== 1) return usage();
  if (sub === 'confirm' || sub === 'remove' || sub === 'admit' || sub === 'requests') {
    out.error(`replaced by Social: use \`${cliName} social approve|remove\``);
    return 1;
  }
  if (sub !== 'off' && sub !== 'status' && !socialOn(configDir)) {
    out.error(`sync ${sub}: turn Social on first.`);
    return 1;
  }
  const settings = settingsFile(SCOPE_PRODUCT, { configDir });
  const setting = () => effectiveSettings({ stores: { [SCOPE_PRODUCT]: readStore(settings) }, env }).find((r) => r.key === SYNC_ENABLED_KEY);

  if (sub === 'on' || sub === 'off') {
    if (sub === 'on' && !isTerminal(opts)) {
      out.error('sync on: refused, this is not a terminal. Turning on box sync is a human step: run it yourself in a terminal on this box.');
      return 1;
    }
    const w = writeStoreValue(settings, SYNC_ENABLED_KEY, sub === 'on');
    if (!w.ok) { out.error(`sync ${sub}: ${w.error}`); return 1; }
    const r = setting();
    if (r.source === 'operator') out.log(`box sync: ${r.value ? 'on' : 'off'} (set by ${r.env}, which overrides this box's setting)`);
    else out.log(`box sync: ${r.value ? 'on' : 'off'}. The running box picks it up within a minute.`);
    if (r.value) out.log('A box syncs when its key is active on your chain.');
    return 0;
  }

  if (sub === 'status') {
    const r = setting();
    let social = false;
    let hold = null;
    try {
      social = socialOn(configDir);
      hold = readState(socialDir(configDir)).hold;
    } catch { social = false; hold = null; }
    if (!social && r && r.value === true) {
      out.log('box sync: off: Social is off');
      return 0;
    }
    if (!social) {
      out.error('sync status: turn Social on first.');
      return 1;
    }
    if (hold) out.log(`box sync: paused: Social hold ${hold}`);
    else out.log(`box sync: ${r.value ? 'on' : 'off'}${r.source === 'operator' ? ` (set by ${r.env})` : r.source === 'default' ? ' (default)' : ''}`);
    const { boxIdentity } = opts.identity || await import('./identity.mjs');
    const id = boxIdentity();
    if (id && id.fp) out.log(`this box: ${id.fp}`);
    let active = [];
    try {
      const dir = socialDir(configDir);
      const got = verifyChain(readChain(dir));
      const st = readState(dir);
      if (got.ok && st.chain && got.chain === st.chain && Array.isArray(got.active)) active = got.active;
    } catch { active = []; }
    let doc = null;
    if (id && id.fp && existsSync(syncPath(configDir))) {
      try {
        doc = openOwnerSyncStore({ configDir, self: id.fp }).store.read();
      } catch (e) { out.error(`sync status: the sync store cannot be read (${u((e && e.code) || 'error')})`); }
    }
    const names = readAdmitted(configDir);
    for (const fp of active) {
      if (id && fp === id.fp) continue;
      const name = names.get(fp);
      const at = doc && doc.peers && doc.peers[fp] && doc.peers[fp].at;
      const seen = at ? `, last synced ${ago(now - at)}` : '';
      out.log(`  ${name ? u(name) + '  ' : ''}${short(fp)}…  in${seen}`);
    }
    return 0;
  }

  return usage();
}
