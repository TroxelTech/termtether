
import { codeLike } from './join-code.mjs';
import { showUntrusted } from './untrusted-text.mjs';

const FP_RE = /^SHA256:[A-Za-z0-9_-]{43}$/;
const HANDLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function plain(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
}

export async function deliverChainPush(msg, deps) {
  if (!msg || typeof msg !== 'object') return;
  const ops = deps.ops || null;
  if (msg.t === 'chain-updated') {
    let social = ops;
    if (!social && typeof deps.open === 'function') social = await deps.open();
    let write = false;
    if (social && typeof social.status === 'function') {
      try {
        const view = await social.status();
        write = !!(view && (view.state === 'on' || view.state === 'pending'));
      } catch { write = false; }
    }
    if (write && social && typeof social.refresh === 'function') await social.refresh();
    if (typeof deps.poke === 'function') {
      try { deps.poke(); } catch { /* empty */ }
    }
    return;
  }
  if (msg.t !== 'chain-join') return;
  const fp = typeof msg.fp === 'string' ? msg.fp : '';
  if (!FP_RE.test(fp)) return;
  const raw = plain(msg.handle, 64);
  const named = HANDLE_RE.test(raw) && !codeLike(raw);
  if (named) {
    try {
      const social = ops || (typeof deps.open === 'function' ? await deps.open() : null);
      if (social && typeof social.noteJoin === 'function') social.noteJoin(fp, raw);
    } catch { /* empty */ }
  }
  const words = typeof deps.words === 'function' ? deps.words(fp) : [];
  const text = Array.isArray(words) ? words.join(' ') : '';
  if (!text || typeof deps.notify !== 'function') return;
  const handle = named ? showUntrusted(raw) : 'a new box';
  deps.notify({
    tag: `tt-social-join:${fp}`,
    text: `New box ${handle} wants to join: ${text}. Approve or deny? Compare these words with the new box's screen before you approve.`,
  });
  if (typeof deps.poke === 'function') {
    try { deps.poke(); } catch { /* empty */ }
  }
}
