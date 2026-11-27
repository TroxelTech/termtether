export async function syncConfigWhenCurrent({ readRelay, ensureConfig, restart, log = console.log }) {
  log('==> already current: checking config (owner pin, OIDC, hdn-bind origin)');
  const before = safeRead(readRelay);
  try { await ensureConfig(); } catch (e) { log(`  config check skipped: ${e && e.message}`); return { changed: false, restarted: false }; }
  const after = safeRead(readRelay);
  if (before === after) return { changed: false, restarted: false };
  const why = await restart();
  if (why) log(`  ⚠ config changed but the proxy did not restart: ${why}`);
  return { changed: true, restarted: !why };
}

function safeRead(readRelay) {
  try { return String(readRelay() || ''); } catch { return ''; }
}
