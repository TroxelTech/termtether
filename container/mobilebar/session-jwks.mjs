#!/usr/bin/env node
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PRIVATE_JWK_MEMBERS, parseSessionJwks } from './pinset.mjs';

export function captureSessionJwks(text) {
  let doc;
  try { doc = JSON.parse(String(text == null ? '' : text)); } catch {
    return { ok: false, reason: 'not JSON' };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.keys) || !doc.keys.length) {
    return { ok: false, reason: 'not a JWKS with at least one key' };
  }
  for (const [i, k] of doc.keys.entries()) {
    if (!k || typeof k !== 'object' || Array.isArray(k)) return { ok: false, reason: `key ${i} is not an object` };
    const priv = PRIVATE_JWK_MEMBERS.filter((m) => Object.prototype.hasOwnProperty.call(k, m));
    // SAFETY: A JWKS carrying private key material is not the auth tier's public key set; pinning it would also copy a secret into relay.env.
    if (priv.length) return { ok: false, reason: `key ${i} carries private key material (${priv.join(', ')})` };
    if (k.kty !== 'EC' || k.crv !== 'P-256') return { ok: false, reason: `key ${i} is not an EC P-256 (ES256) key` };
    if (typeof k.x !== 'string' || typeof k.y !== 'string') return { ok: false, reason: `key ${i} has no x/y coordinates` };
    try {
      createPublicKey({ key: { kty: k.kty, crv: k.crv, x: k.x, y: k.y }, format: 'jwk' });
    } catch {
      return { ok: false, reason: `key ${i} is not a usable P-256 public key` };
    }
  }
  const jwks = parseSessionJwks(doc);
  if (!jwks) return { ok: false, reason: 'the key list breaks the pin set rules (a missing, malformed or repeated kid)' };
  return { ok: true, jwks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = captureSessionJwks(readFileSync(0, 'utf8'));
  process.stdout.write(`${r.ok ? r.jwks : r.reason}\n`);
  process.exit(r.ok ? 0 : 1);
}
