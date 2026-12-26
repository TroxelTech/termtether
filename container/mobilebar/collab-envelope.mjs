import { safeText } from './collab-transcript.mjs';

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;
const RID_RE = /^[A-Za-z0-9_-]{22}$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
export const ENVELOPE_TEXT_MAX = 32 * 1024;

export function escapeEnvelope(value, max = ENVELOPE_TEXT_MAX) {
  return safeText(value, max)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const attr = (k, v) => `${k}="${escapeEnvelope(v, 512)}"`;
const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

function identityAttrs({ channel, handle, login, own, githubId, seq }) {
  const out = [];
  out.push(attr('channel', RID_RE.test(String(channel)) ? channel : 'invalid'));
  out.push(attr('from', HANDLE_RE.test(String(handle)) ? handle : 'invalid'));
  if (typeof login === 'string' && LOGIN_RE.test(login)) {
    out.push(attr('github', `@${login}`));
    if (own === true) out.push('own_account="true"');
  }
  if (int(githubId) != null && githubId > 0) out.push(attr('github_id', String(githubId)));
  out.push(attr('seq', int(seq) != null ? String(seq) : '0'));
  return out;
}

export function peerMessageEnvelope({ channel, handle, login, own, githubId, seq, replyTo, text }) {
  const attrs = identityAttrs({ channel, handle, login, own, githubId, seq });
  if (typeof replyTo === 'string' && ULID_RE.test(replyTo)) attrs.push(attr('reply_to', replyTo));
  attrs.push('untrusted="true"');
  return `<peer_message ${attrs.join(' ')}>\n${escapeEnvelope(text)}\n</peer_message>`;
}

const CONV_RE = /^[A-Za-z0-9_-]{43}$/;
const BOX_FP_RE = /^SHA256:[A-Za-z0-9+/_-]{43}=?$/;
const okTime = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 8.64e15;

export function chatMessageEnvelope({ conv, id, author, box, hlc, sentAt, replyTo, text, fromOwner }) {
  const attrs = [];
  attrs.push(attr('conv', CONV_RE.test(String(conv)) ? conv : 'invalid'));
  attrs.push(attr('id', ULID_RE.test(String(id)) ? id : 'invalid'));
  if (typeof author === 'string' && CONV_RE.test(author)) attrs.push(attr('author_chain', author));
  else attrs.push(attr('author_github_id', int(author) != null && author > 0 ? String(author) : 'invalid'));
  if (typeof fromOwner === 'boolean') attrs.push(attr('from_owner', String(fromOwner)));
  if (typeof box === 'string' && BOX_FP_RE.test(box)) attrs.push(attr('box', box));
  if (hlc && int(hlc.t) != null && int(hlc.c) != null) attrs.push(attr('hlc', `${hlc.t}.${hlc.c}`));
  if (okTime(sentAt)) attrs.push(attr('sent_at', new Date(sentAt).toISOString()));
  if (typeof replyTo === 'string' && ULID_RE.test(replyTo)) attrs.push(attr('reply_to', replyTo));
  attrs.push('untrusted="true"');
  return `<chat_message ${attrs.join(' ')}>\n${escapeEnvelope(text)}\n</chat_message>`;
}

export function peerFileEnvelope({ channel, handle, login, own, githubId, seq, replyTo, name, size, sha256, path, bad }) {
  const attrs = identityAttrs({ channel, handle, login, own, githubId, seq });
  if (typeof replyTo === 'string' && ULID_RE.test(replyTo)) attrs.push(attr('reply_to', replyTo));
  attrs.push(attr('name', typeof name === 'string' ? name : ''));
  if (int(size) != null) attrs.push(attr('size', String(size)));
  if (typeof sha256 === 'string' && HEX64_RE.test(sha256)) attrs.push(attr('sha256', sha256));
  if (typeof path === 'string' && path) attrs.push(attr('path', path));
  if (typeof bad === 'string' && bad) attrs.push(attr('refused', bad.slice(0, 64)));
  attrs.push('untrusted="true"');
  return `<peer_file ${attrs.join(' ')}/>`;
}
