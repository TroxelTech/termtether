
const ASSIGN = /(^|[^A-Za-z0-9_])([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)|(?:[A-Za-z0-9_.-]*[_.-])?(?:pass|pwd|auth|key|cred|creds|credential|conn|connstr|dsn))(["']?\s*[:=]\s*)(?:(["'])([^\n]*?)\4|([^\s"'\\]{4,}))/gi;

const URL_CREDS = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@:]*:[^/\s@]+)@/gi;

const TOKENS = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g,
  /\bpk_live_[A-Za-z0-9]{8,}\b/g,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /(?<=\bAuthorization\s*:\s*)Basic\s+[A-Za-z0-9+/]{8,}={0,2}/gi,
  /\bBearer\s+[A-Za-z0-9\-._~+/]{16,}={0,2}\b/gi,
];

const PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const STRONG_NAME = /(?:auth|pass|passwd|password|passphrase|pwd|secret|token|cred|creds|credentials?|conn|connstr|dsn|(?:^-+|[-_](?:api|access|private|secret|signing|encryption|enc|master|session|client|app|license|auth|hmac))[-_]?key)$/i;
const KEY_FILE = /^(?:[~.]|[^\s"']*\/|[^\s"']*\.(?:pem|key|crt|cer|p12|pfx|der|pub)$)/i;

const CAMEL = /(^|[^A-Za-z0-9_])((?:[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)*?)?(?:Pass|Passwd|Password|Passphrase|Pwd|Secret|Token|Cred|Creds|Credential|Credentials|(?:[Aa]pi|[Ss]ecret|[Pp]rivate|[Aa]ccess|[Ss]igning|[Ee]ncryption|[Mm]aster|[Ss]ession|[Cc]lient|[Aa]pp|[Ll]icense|[Aa]uth)Key))(["']?\s*[:=]\s*)(?!\[redacted\])(?:(["'])([^\n]*?)\4|([^\s"'\\,;}]{4,}))/g;

const FLAG_SPACE = /(^|\s)(--(?!(?:no|with|show|print|ask|prompt|read|use|skip)-)(?:[A-Za-z0-9]+[-_])*(?:password|passwd|passphrase|pass|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|credentials?))(\s+)(?:(["'])([^\n]*?)\4|([^\s"'\\<>|&;[-][^\s"'\\]{3,}))/gi;
const PLACEHOLDER = /^(?:[A-Z][A-Z_-]*|string|text|value|bool|file|path|flag|option|argument|with|must|will|when|from)$/;

const MYSQL_P = /(\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|mysqlsh|mariadb|mariadb-dump|mariadb-admin)\b[^\n]*?\s-p)(?:(["'])([^\n]*?)\2|([^\s"'\\-][^\s"'\\]*))/g;
const SSHPASS_P = /(\bsshpass\s+(?:-[A-Za-z]\S*\s+)*?-p\s*)(?:(["'])([^\n]*?)\2|([^\s"'\\-][^\s"'\\]*))/g;

export function redactPaneSecrets(text) {
  let n = 0;
  let s = String(text ?? '');
  s = s.replace(PEM, () => { n++; return '[redacted]'; });
  s = s.replace(ASSIGN, (full, pre, key, sep, q) => {
    if (key.startsWith('-') && !STRONG_NAME.test(key)) return full;
    if (/^-+key$/i.test(key) && !q && KEY_FILE.test(full.slice(pre.length + key.length + sep.length))) return full;
    n++;
    return q ? pre + key + sep + q + '[redacted]' + q : pre + key + sep + '[redacted]';
  });
  s = s.replace(CAMEL, (full, pre, key, sep, q) => {
    n++;
    return q ? pre + key + sep + q + '[redacted]' + q : pre + key + sep + '[redacted]';
  });
  s = s.replace(FLAG_SPACE, (full, pre, key, sp, q, qv, bare) => {
    if (!q && PLACEHOLDER.test(bare)) return full;
    n++;
    return q ? pre + key + sp + q + '[redacted]' + q : pre + key + sp + '[redacted]';
  });
  for (const re of [MYSQL_P, SSHPASS_P]) {
    s = s.replace(re, (full, head, q) => {
      n++;
      return q ? head + q + '[redacted]' + q : head + '[redacted]';
    });
  }
  s = s.replace(URL_CREDS, (full, scheme) => { n++; return scheme + '[redacted]@'; });
  for (const re of TOKENS) s = s.replace(re, () => { n++; return '[redacted]'; });
  return { text: s, stripped: n };
}
