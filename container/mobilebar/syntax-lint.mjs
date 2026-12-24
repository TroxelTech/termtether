import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import nodePath from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { HOME } from './config.mjs';
import { JSON_HEADERS, readBody, replyBodyError } from './http-util.mjs';
import { registerRoutes } from './route-registry.mjs';

const LINT_DIR = `${HOME}/.cache/termtether-lint`;
let lintSeq = 0;
export function detectLang(s) {
  const t = s.trim();
  if (/^#!\s*\S*\b(bash|sh|zsh|dash|ksh)\b/.test(t)) return 'sh';
  if (/^#!\s*\S*python/.test(t)) return 'py';
  if (/^#!\s*\S*node\b/.test(t)) return 'js';
  if (/^[[{][\s\S]*[\]}]\s*$/.test(t) && /["[\]{}:,]/.test(t)) return 'json';
  const codey = /[;{}]|\$\(|\$\{|=>|&&|\|\||\bfunction\s|\bconst\s|\blet\s|console\.|\brequire\(|^\s*\w[\w-]*\s*=\S|^\s*(sudo|grep|awk|sed|chmod|mkdir|export|git|npm|curl|docker|kubectl|tmux)\b|^\s*\.?\//m.test(t);
  if (codey) {
    if (/\bdef\s+\w+\s*\(|^\s*(from\s+\S+\s+)?import\s+\w|\belif\b|\bprint\(/m.test(t)) return 'py';
    if (/\bfunction\b|\bconst\b|\blet\b|=>|console\.|\brequire\(|document\./.test(t)) return 'js';
    return 'sh';
  }
  return 'en';
}
export function parseLines(re, s, map) { const out = []; let m; const r = new RegExp(re, 'gm'); while ((m = r.exec(s))) out.push(map(m)); return out; }
export function runLint(lang, text, cb) {
  try { mkdirSync(LINT_DIR, { recursive: true }); } catch (e) {}
  if (lang === 'en') {
    const p = spawn('aspell', ['list', '--lang=en'], { timeout: 8000 });
    let out = '';
    p.on('error', () => cb([{ msg: 'aspell not installed' }]));
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => { const seen = new Set(), issues = []; out.split('\n').forEach((wd) => { wd = wd.trim(); if (wd && !seen.has(wd)) { seen.add(wd); issues.push({ msg: 'Misspelled: ' + wd }); } }); cb(issues.slice(0, 60)); });
    try { p.stdin.write(text); p.stdin.end(); } catch (e) { cb([]); }
    return;
  }
  const ext = { sh: '.sh', js: '.js', py: '.py', json: '.json' }[lang] || '.txt';
  const file = nodePath.join(LINT_DIR, 'l' + Date.now() + (lintSeq = (lintSeq + 1) % 1000) + ext);
  try { writeFileSync(file, text); } catch (e) { return cb([]); }
  const fin = (issues) => { try { unlinkSync(file); } catch (e) {} cb(issues.slice(0, 60)); };
  const run = (bin, args, parse, fallback) => execFile(bin, args, { timeout: 8000, maxBuffer: 1 << 20 }, (e, out, err) => {
    if (e && e.code === 'ENOENT' && fallback) return fallback();
    if (!e) return fin([]);
    const s = (err || '') + '\n' + (out || '');
    let issues = parse(s);
    if (!issues.length) issues = [{ msg: (s.trim().split('\n').find(Boolean) || 'error').slice(0, 200) }];
    fin(issues);
  });
  if (lang === 'sh') return run('shellcheck', ['-f', 'gcc', '-s', 'bash', '-e', 'SC2148', file],
    (s) => parseLines('^[^:\\n]*:(\\d+):(\\d+):\\s*(\\w+):\\s*(.*)$', s, (m) => ({ line: +m[1], col: +m[2], sev: m[3], msg: m[4] })),
    () => run('bash', ['-n', file], (s) => parseLines('line (\\d+):\\s*(.*)$', s, (m) => ({ line: +m[1], msg: m[2] }))));
  if (lang === 'js') return run('node', ['--check', file], (s) => { const ln = (s.match(/:(\d+)\n/) || [])[1]; const msg = (s.match(/^\w*Error:.*/m) || [])[0]; return msg ? [{ line: ln ? +ln : 0, msg }] : []; });
  if (lang === 'py') return run('python3', ['-m', 'py_compile', file], (s) => { const ln = (s.match(/line (\d+)/) || [])[1]; const msg = (s.match(/^\s*\w*Error:.*/m) || [])[0]; return msg ? [{ line: ln ? +ln : 0, msg: msg.trim() }] : []; }, () => fin([]));
  if (lang === 'json') return run('jq', ['.', file], (s) => parseLines('line (\\d+), column (\\d+)', s, (m) => ({ line: +m[1], col: +m[2], msg: (s.match(/parse error: (.*?) at/) || [null, 'parse error'])[1] })));
  fin([]);
}
export const LINT_BODY_MAX = 200000;

export function serveLint(req, res) {
  const done = (o) => { res.writeHead(200, { ...JSON_HEADERS }); res.end(JSON.stringify(o)); };
  let lang = 'auto'; try { lang = new URL(req.url, 'http://x').searchParams.get('lang') || 'auto'; } catch (e) {}
  return readBody(req, { max: LINT_BODY_MAX }).then((body) => {
    if (!body.trim()) return done({ ok: true, lang: '', issues: [] });
    if (lang === 'auto') lang = detectLang(body);
    if (!['sh', 'js', 'py', 'json', 'en'].includes(lang)) lang = 'sh';
    runLint(lang, body, (issues) => done({ ok: true, lang, issues }));
  }, (e) => (e.status === 413 ? replyBodyError(res, e) : done({ ok: false, issues: [] })));
}

registerRoutes('syntax-lint.mjs', [
  { path: '/__termtether/lint', handler: serveLint, async: true },
]);
