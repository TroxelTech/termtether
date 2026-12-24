
import { canonicalJson, parseCanonical } from './chain-core.mjs';
import {
  CHAT_RETENTION_DEFAULT_DAYS, retentionDaysOk,
} from './chat-retain.mjs';

export const CHAT_SETTINGS_V = 1;

function plain(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function fail() {
  return { ok: false, rule: 'settings' };
}

export function chatSyncActive(opts = {}) {
  return opts.switchOn === true && opts.opt_out !== true;
}

export function chatSettingsText({ retention_days, opt_out } = {}) {
  if (!retentionDaysOk(retention_days) || typeof opt_out !== 'boolean') return null;
  return canonicalJson({ opt_out, retention_days, v: CHAT_SETTINGS_V });
}

export function parseChatSettings(text) {
  if (text == null) {
    return {
      ok: true,
      days: CHAT_RETENTION_DEFAULT_DAYS,
      opt_out: false,
      source: 'default',
    };
  }
  if (typeof text !== 'string') return fail();
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  const parsed = parseCanonical(body);
  if (!plain(parsed) || parsed.v !== CHAT_SETTINGS_V) return fail();
  if (!retentionDaysOk(parsed.retention_days)) return fail();
  const keys = Object.keys(parsed);
  const phase1 = keys.length === 2 && Object.hasOwn(parsed, 'retention_days') && Object.hasOwn(parsed, 'v');
  const full = keys.length === 3
    && Object.hasOwn(parsed, 'opt_out')
    && Object.hasOwn(parsed, 'retention_days')
    && Object.hasOwn(parsed, 'v')
    && typeof parsed.opt_out === 'boolean';
  if (!phase1 && !full) return fail();
  return {
    ok: true,
    days: parsed.retention_days,
    opt_out: full ? parsed.opt_out : false,
    source: 'file',
  };
}
