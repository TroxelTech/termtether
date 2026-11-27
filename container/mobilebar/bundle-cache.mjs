
import { createHash } from 'node:crypto';

export const CACHE_NAME = 'tt-bundle-v1';
export const PARTS = ['toolbar', 'ttyd', 'card'];

export function isSha256Hex(s) {
  return /^[a-f0-9]{64}$/.test(String(s || ''));
}

export function pointerKey(handle) {
  return 'tt_bundle:' + String(handle || '?');
}

export function partUrl(hash, part) {
  return 'https://tt.bundle/v1/' + hash + '/' + part;
}

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function partHashes(parts) {
  return {
    toolbar: sha256Hex(parts.toolbar),
    ttyd: sha256Hex(parts.ttyd),
    card: sha256Hex(parts.card),
  };
}

export function combinedHash(hexes) {
  const t = String((hexes && hexes.toolbar) || '').toLowerCase();
  const d = String((hexes && hexes.ttyd) || '').toLowerCase();
  const c = String((hexes && hexes.card) || '').toLowerCase();
  if (![t, d, c].every(isSha256Hex)) return '';
  return sha256Hex(t + d + c);
}

export function attestFromParts(parts) {
  const hexes = partHashes(parts);
  return { hash: combinedHash(hexes), parts: hexes };
}

export function parseAttestation(raw) {
  let j;
  try { j = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return ''; }
  const h = String((j && j.hash) || '').toLowerCase();
  return isSha256Hex(h) ? h : '';
}

export function decideLoad({ attested, partHexes }) {
  const a = String(attested || '').toLowerCase();
  if (!isSha256Hex(a)) return 'fetch';
  if (combinedHash(partHexes || {}) !== a) return 'fetch';
  return 'use-cache';
}

export function shouldPaintCard({ pointer, selfHash, hasCard }) {
  if (!hasCard) return false;
  const p = String(pointer || '').toLowerCase();
  const s = String(selfHash || '').toLowerCase();
  if (!isSha256Hex(p) || !isSha256Hex(s)) return false;
  return p === s;
}

const PART_URL = /^https:\/\/tt\.bundle\/v1\/([a-f0-9]{64})\/([a-z]+)$/;

export function parsePartUrl(url) {
  const m = PART_URL.exec(String(url || ''));
  if (!m || !PARTS.includes(m[2])) return null;
  return { hash: m[1], part: m[2] };
}

export function stalePartUrls(urls, keepHash) {
  const keep = String(keepHash || '').toLowerCase();
  if (!isSha256Hex(keep)) return [];
  return (Array.isArray(urls) ? urls : []).filter((u) => {
    const p = parsePartUrl(u);
    return !p || p.hash !== keep;
  });
}
