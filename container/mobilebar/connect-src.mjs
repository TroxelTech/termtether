
import { isTestTierBase, TEST_GITHUB } from './test-tier.mjs';

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function bareHost(v) {
  const h = String(v == null ? '' : v).trim().toLowerCase()
    .replace(/^(https?|wss?):\/\//, '').replace(/\/+$/, '');
  return HOST.test(h) ? h : '';
}

export function tierBase(signalHost) {
  const h = bareHost(signalHost);
  return h ? bareHost(h.replace(/^signal\./, '')) : '';
}

export function apkHost(base) {
  const b = bareHost(base);
  if (!b || b === 'termtether.io') return '';
  return b === 'termtether.dev' ? 'get.termtether.io' : 'get.' + b;
}

export const DEV_CHANNEL_HOST = 'dl.termtether.dev';
export function apkHosts(base) {
  const h = apkHost(base);
  if (!h) return [];
  return bareHost(base) === 'termtether.dev' ? [h, DEV_CHANNEL_HOST] : [h];
}

export const GITHUB_HOSTS = Object.freeze(['api.github.com', 'gist.githubusercontent.com']);
export const TEST_GITHUB_HOSTS = Object.freeze([TEST_GITHUB.api, TEST_GITHUB.raw].map((u) => u.replace(/^https:\/\//, '')));
export function githubHosts(base) {
  return isTestTierBase(base) ? TEST_GITHUB_HOSTS : GITHUB_HOSTS;
}

export function connectHosts({ signalHost, idHost } = {}) {
  const signal = bareHost(signalHost);
  if (!signal) throw new Error(`connect-src: signal host ${JSON.stringify(signalHost)} is not a hostname`);
  const base = tierBase(signal);
  const out = [signal, bareHost(idHost), base ? 'auth.' + base : '', ...apkHosts(base), ...githubHosts(base)].filter(Boolean);
  return [...new Set(out)];
}

export function connectSrc(opts) {
  return ["'self'", ...connectHosts(opts).map((h) => 'https://' + h)].join(' ');
}

export function boxConnectSrc(relayBase) {
  const out = [...apkHosts(relayBase), ...githubHosts(relayBase)].filter(Boolean);
  return ["'self'", ...new Set(out)].map((h) => (h === "'self'" ? h : 'https://' + h)).join(' ');
}
