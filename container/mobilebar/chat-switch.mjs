
import {
  SCOPE_PRODUCT, effectiveSettings, readStore, settingsFile,
} from './settings.mjs';
import { readState, socialDir, socialOn } from './social-store.mjs';

export const CHAT_ENABLED_KEY = 'chat.enabled';
export const CHAT_SHARE_AWAY_KEY = 'chat.shareAway';
export const CHAT_KEYS = Object.freeze([CHAT_ENABLED_KEY, CHAT_SHARE_AWAY_KEY]);
export const CHAT_AWAY_MS = 10 * 60_000;

function row(key, { configDir, env }) {
  const store = readStore(settingsFile(SCOPE_PRODUCT, { configDir, sharedDir: configDir }));
  return effectiveSettings({ stores: { [SCOPE_PRODUCT]: store }, env: env || {} }).find((r) => r.key === key) || null;
}

export function chatSwitchOn({ configDir, env = process.env, social = socialOn, state = readState } = {}) {
  try {
    if (!configDir || !social(configDir)) return false;
    const st = state(socialDir(configDir));
    if (st && st.hold) return false;
    const r = row(CHAT_ENABLED_KEY, { configDir, env });
    return !!r && r.value === true;
  } catch { return false; }
}

export function chatShareAway({ configDir, env = process.env } = {}) {
  try {
    const r = row(CHAT_SHARE_AWAY_KEY, { configDir, env });
    return r ? r.value !== false : true;
  } catch { return true; }
}

let applier = null;
export function onChatSwitch(fn) { applier = typeof fn === 'function' ? fn : null; }
export function chatSwitchChanged() {
  if (!applier) return false;
  try {
    const r = applier();
    if (r && typeof r.catch === 'function') r.catch(() => {});
  } catch { /* empty */ }
  return true;
}
