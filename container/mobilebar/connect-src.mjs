
import { tierPolicy, PUBLIC_GITHUB, TEST_GITHUB } from './tier-policy.mjs';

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
  return !b || b === 'termtether.io' ? '' : 'get.' + b;
}

export function apkHosts(base) {
  const h = apkHost(base);
  return h ? [h] : [];
}

const gistHosts = (gh) => Object.freeze([gh.api, gh.raw].map((u) => u.replace(/^https:\/\//, '')));
export const GITHUB_HOSTS = gistHosts(PUBLIC_GITHUB);
export const TEST_GITHUB_HOSTS = gistHosts(TEST_GITHUB);
export function githubHosts(base) {
  return gistHosts(tierPolicy(base).github);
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
