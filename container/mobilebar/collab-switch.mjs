
import {
  SCOPE_PRODUCT, effectiveSettings, readStore, settingsFile, writeStoreValue,
} from './settings.mjs';
import { readState, socialDir, socialOn } from './social-store.mjs';
import { readFeatureState, writeFeatureState } from './github-identity.mjs';
import { boxIdentity } from './identity.mjs';

export const COLLAB_ENABLED_KEY = 'collab.enabled';

function storeFile(configDir) {
  return settingsFile(SCOPE_PRODUCT, { configDir, sharedDir: configDir });
}

export function collabSwitchOn({ configDir, env = process.env, social = socialOn, state = readState } = {}) {
  try {
    if (!configDir || !social(configDir)) return false;
    const st = state(socialDir(configDir));
    if (st && st.hold) return false;
    const store = readStore(storeFile(configDir));
    const r = effectiveSettings({ stores: { [SCOPE_PRODUCT]: store }, env: env || {} }).find((x) => x.key === COLLAB_ENABLED_KEY);
    return !!r && r.value === true;
  } catch { return false; }
}

export function setCollabSwitch({ configDir, on }) {
  try {
    const file = storeFile(configDir);
    if (readStore(file)[COLLAB_ENABLED_KEY] === !!on) return { ok: true, changed: false };
    const wrote = writeStoreValue(file, COLLAB_ENABLED_KEY, !!on);
    return wrote && wrote.ok ? { ok: true, changed: true } : { ok: false, reason: 'write' };
  } catch { return { ok: false, reason: 'write' }; }
}

export function migrateCollabSwitch({ configDir, boxGist, features = readFeatureState } = {}) {
  try {
    if (Object.hasOwn(readStore(storeFile(configDir)), COLLAB_ENABLED_KEY)) return { migrated: false };
    const st = features({ configDir, boxGist: boxGist != null ? boxGist : boxGistNow() });
    if (!st || !Array.isArray(st.users) || !st.users.includes('collab')) return { migrated: false };
    return { migrated: setCollabSwitch({ configDir, on: true }).ok === true };
  } catch { return { migrated: false }; }
}

function boxGistNow() {
  try {
    const id = boxIdentity();
    return id && id.gist && id.gist.id ? String(id.gist.id) : '';
  } catch { return ''; }
}

export function turnCollabOff({ configDir, boxGist } = {}) {
  const sw = setCollabSwitch({ configDir, on: false });
  if (!sw.ok) return sw;
  const gist = boxGist != null ? boxGist : boxGistNow();
  const state = readFeatureState({ configDir, boxGist: gist || '' });
  if (!state.users.includes('collab')) return { ok: true, changed: sw.changed };
  if (!state.file || !state.gistId) return { ok: true, changed: sw.changed };
  try {
    writeFeatureState(state.file, {
      login: state.login || '',
      githubId: state.githubId,
      gistId: state.gistId,
      at: state.at,
      fp: state.fp,
      users: state.users.filter((name) => name !== 'collab'),
    });
  } catch { return { ok: false, reason: 'write' }; }
  return { ok: true, changed: true };
}
