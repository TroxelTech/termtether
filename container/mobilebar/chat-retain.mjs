
import { canonicalJson, parseCanonical } from './chain-core.mjs';

export const CHAT_RETENTION_DEFAULT_DAYS = 90;
export const CHAT_RETENTION_MIN_DAYS = 1;
export const CHAT_RETENTION_MAX_DAYS = 3650;
export const CHAT_DAY_MS = 24 * 60 * 60 * 1000;

function plain(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function retentionDaysOk(days) {
  return Number.isSafeInteger(days)
    && days >= CHAT_RETENTION_MIN_DAYS
    && days <= CHAT_RETENTION_MAX_DAYS;
}

export function retentionCutoff(now, days) {
  if (!Number.isSafeInteger(now) || now < 0 || !retentionDaysOk(days)) return null;
  const span = days * CHAT_DAY_MS;
  return now > span ? now - span : 0;
}

export function retentionSettings(days) {
  if (!retentionDaysOk(days)) return null;
  return canonicalJson({ retention_days: days, v: 1 });
}

export function retentionDaysFrom(text) {
  if (text == null) return { ok: true, days: CHAT_RETENTION_DEFAULT_DAYS, source: 'default' };
  if (typeof text !== 'string') return { ok: false, rule: 'settings' };
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  const parsed = parseCanonical(body);
  if (!plain(parsed)) return { ok: false, rule: 'settings' };
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || !Object.hasOwn(parsed, 'v') || !Object.hasOwn(parsed, 'retention_days')) {
    return { ok: false, rule: 'settings' };
  }
  if (parsed.v !== 1 || !retentionDaysOk(parsed.retention_days)) return { ok: false, rule: 'settings' };
  return { ok: true, days: parsed.retention_days, source: 'file' };
}

export function acceptsStoredAt(at, now, days, prunedBefore) {
  if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(now) || at > now) return 'at';
  if (!Number.isSafeInteger(prunedBefore) || prunedBefore < 0) return 'index';
  const cutoff = retentionCutoff(now, days);
  if (cutoff == null) return 'settings';
  if (at < prunedBefore || at < cutoff) return 'pruned';
  return null;
}
