
const ORDER = Object.freeze([
  'rm', 'shred', '>', 'dd', 'mkfs', 'kill', 'sudo',
  'git reset --hard', 'git clean -f', 'git push --force',
  'docker rm', 'docker system prune', 'chmod -R', 'chown -R', 'curl|sh',
  'find -delete', 'truncate', 'sed -i', 'cp', 'mv', 'eval', 'kubectl delete', 'crontab -r', 'base64|sh',
]);

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh', 'fish']);
const CODE_EVAL = new Set(['python', 'python2', 'python3', 'perl', 'ruby', 'node', 'nodejs', 'php']);
const XARGS_TAKES = new Set([
  '-a', '--arg-file', '-E', '-I', '-L', '-n', '--max-args', '-P', '--max-procs',
  '-s', '--max-chars', '-d', '--delimiter',
]);
const IONICE_TAKES = new Set(['-c', '--class', '-n', '--classdata', '-p', '--pid', '-P', '--pgid', '-u', '--uid']);
const CHRT_TAKES = new Set(['-T', '--sched-runtime', '-P', '--sched-period', '-D', '--sched-deadline']);
const TASKSET_TAKES = new Set(['-c', '--cpu-list']);
const SSH_TAKES = new Set([
  '-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l',
  '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w',
]);
const STDIN_PROGRAM = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0']);
const SUDO_ARG = new Set([
  '-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt',
  '-C', '--close-from', '-D', '--chdir', '-R', '--role', '-T', '--command-timeout',
  '-U', '--other-user',
]);
const GIT_ARG = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
const DOCKER_ARG = new Set(['-H', '--host', '-c', '--context', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey']);
const PODMAN_ARG = new Set([...DOCKER_ARG, '--url', '--connection', '--identity']);
const NERDCTL_ARG = new Set([...DOCKER_ARG, '-n', '--namespace', '-a', '--address', '--hosts-dir', '--data-root']);
const DOCKER_RM = new Set(['container', 'image', 'volume', 'network', 'pod', 'machine', 'secret']);
const ENGINES = new Set(['docker', 'podman', 'nerdctl']);
const STDBUF_TAKES = new Set(['-i', '--input', '-o', '--output', '-e', '--error']);
const TIMEOUT_TAKES = new Set(['-k', '--kill-after', '-s', '--signal']);
const FLOCK_TAKES = new Set(['-w', '--timeout', '-E', '--conflict-exit-code']);
const SHRED_TAKES = new Set(['-n', '--iterations', '-s', '--size', '--random-source']);
const SED_SCRIPT = new Set(['-e', '--expression', '-f', '--file']);

const base = (w) => {
  const s = String(w || '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  const b = i >= 0 ? s.slice(i + 1) : s;
  return b.startsWith('\\') ? b.slice(1) : b;
};
const isAssignment = (w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w);
const shortHas = (arg, letter) => arg.startsWith('-') && !arg.startsWith('--') && arg.includes(letter);

function scriptAfterC(argv, index) {
  const args = argv.slice(index + 1);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') return null;
    if (a === '-c' || a === '--command') return args[i + 1] ?? '';
    if (a.startsWith('-') && !a.startsWith('--') && a.includes('c')) return args[i + 1] ?? '';
  }
  return null;
}

function commandAfterOpts(argv, index, takes) {
  let i = index;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--') return argv.slice(i + 1);
    if (!a.startsWith('-')) return argv.slice(i);
    const name = a.split('=')[0];
    i++;
    if (!a.includes('=') && takes.has(name) && i < argv.length && !argv[i].startsWith('-')) i++;
  }
  return [];
}

function bashEnvSet(argv) {
  return argv.some((w) => /^BASH_ENV=\S/.test(w));
}

function zdotdirSet(argv) {
  return argv.some((w) => /^ZDOTDIR=\S/.test(w));
}

function bashInteractive(info) {
  if (!info || info.name !== 'bash') return false;
  const args = info.argv.slice(info.index + 1);
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === '--' || w === '-c' || w === '--command' || w.startsWith('--command=')) return false;
    if (w === '-i' || w === '--interactive') return true;
    if (w === '--rcfile' || w === '--init-file' || w === '-O') { i++; continue; }
    if (w.startsWith('--rcfile=') || w.startsWith('--init-file=')) continue;
    if (w.startsWith('-') && !w.startsWith('--')) {
      if (w.includes('c')) return w.includes('i');
      if (w.includes('i')) return true;
      if (w.endsWith('O')) i++;
      continue;
    }
    if (w.startsWith('--')) continue;
    return false;
  }
  return false;
}

function wrappedScript(info) {
  if (!info || info.lookup) return null;
  if (info.flockScript != null) return info.flockScript;
  if (info.envScript != null) {
    const script = info.envScript.trim();
    const rest = info.envRest?.length ? info.envRest.join(' ') : '';
    if (script && rest) return `${script} ${rest}`;
    return script || rest;
  }
  if (info.name === 'eval') return info.argv.slice(info.index + 1).join(' ');
  if (SHELLS.has(info.name) || info.name === 'su') return scriptAfterC(info.argv, info.index);
  return null;
}

function skipTimeout(argv, index) {
  let i = skipOpts(argv, index + 1, TIMEOUT_TAKES);
  if (i < argv.length && !argv[i].startsWith('-')) i++;
  return i;
}

function flockInner(argv, index) {
  let i = index + 1;
  let script = null;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--') { i++; break; }
    if (!a.startsWith('-') || a === '-') break;
    i++;
    if (a.startsWith('--command=')) { script = a.slice('--command='.length); continue; }
    const name = a.split('=')[0];
    if (a.includes('=')) continue;
    if (name === '-c' || name === '--command') {
      script = i < argv.length ? argv[i] : '';
      if (i < argv.length) i++;
      continue;
    }
    if (FLOCK_TAKES.has(name) && i < argv.length && !argv[i].startsWith('-')) i++;
  }
  if (script != null) return { script, index: argv.length };
  if (i < argv.length) i++;
  if (i < argv.length) {
    const a = argv[i];
    if (a.startsWith('--command=')) return { script: a.slice('--command='.length), index: argv.length };
    if (a === '-c' || a === '--command') return { script: argv[i + 1] ?? '', index: argv.length };
  }
  return { script: null, index: i };
}

function sedInPlaceFile(argv, from) {
  const args = argv.slice(from);
  let inPlace = false;
  let expression = false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { pos.push(...args.slice(i + 1)); break; }
    if (a === '--in-place' || a.startsWith('--in-place=')) { inPlace = true; continue; }
    if (a.startsWith('--')) {
      const name = a.split('=')[0];
      if (SED_SCRIPT.has(name)) expression = true;
      if (!a.includes('=') && (SED_SCRIPT.has(name) || name === '--line-length')) {
        if (i + 1 < args.length) i++;
      }
      continue;
    }
    if (a.startsWith('-') && a !== '-') {
      const body = a.slice(1);
      for (let k = 0; k < body.length; k++) {
        const ch = body[k];
        if (ch === 'i') { inPlace = true; break; }
        if (ch === 'e' || ch === 'f') {
          expression = true;
          if (k === body.length - 1 && i + 1 < args.length) i++;
          break;
        }
        if (ch === 'l' && k === body.length - 1 && i + 1 < args.length) { i++; break; }
      }
      continue;
    }
    pos.push(a);
  }
  if (!inPlace) return false;
  return (expression ? pos : pos.slice(1)).length > 0;
}

function perlInPlaceFile(argv, from) {
  const args = argv.slice(from);
  let inPlace = false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { pos.push(...args.slice(i + 1)); break; }
    if (!a.startsWith('-') || a === '-' || a.startsWith('--')) {
      if (!a.startsWith('--')) pos.push(a);
      continue;
    }
    const body = a.slice(1);
    for (let k = 0; k < body.length; k++) {
      const ch = body[k];
      if (ch === 'i') { inPlace = true; break; }
      if (ch === 'e' || ch === 'E') {
        if (k === body.length - 1 && i + 1 < args.length) i++;
        break;
      }
      if ('IFMmx'.includes(ch) && k === body.length - 1 && i + 1 < args.length && !args[i + 1].startsWith('-')) {
        i++;
        break;
      }
    }
  }
  return inPlace && pos.length > 0;
}

function cpOverwrites(argv, from) {
  let force = false;
  for (const a of argv.slice(from)) {
    if (a === '--force' || a === '--remove-destination') { force = true; continue; }
    if (a === '--no-clobber' || a === '--interactive') { force = false; continue; }
    if (a === '--' || a.startsWith('--') || !a.startsWith('-')) continue;
    for (const ch of a.slice(1)) {
      if (ch === 'f') force = true;
      else if (ch === 'n' || ch === 'i') force = false;
    }
  }
  return force;
}

function cpHasDest(argv, from) {
  let wantDir = false;
  let sawDir = false;
  const pos = [];
  for (const a of argv.slice(from)) {
    if (wantDir) { wantDir = false; sawDir = true; continue; }
    if (a === '--') continue;
    if (a.startsWith('--target-directory=')) { sawDir = true; continue; }
    if (a === '-t' || a === '--target-directory') { wantDir = true; continue; }
    if (a.startsWith('-')) continue;
    pos.push(a);
  }
  return sawDir ? pos.length >= 1 : pos.length >= 2;
}

function shredHasFile(argv, from) {
  return commandAfterOpts(argv, from, SHRED_TAKES).some((a) => a !== '-' && a !== '--');
}

function ddHasOf(argv, from) {
  return argv.slice(from).some((a) => /^of=/.test(a));
}

function engineArgs(name) {
  if (name === 'podman') return PODMAN_ARG;
  if (name === 'nerdctl') return NERDCTL_ARG;
  return DOCKER_ARG;
}

function noteEngine(set, name, argv, index) {
  const j = skipOpts(argv, index + 1, engineArgs(name));
  const sub = argv[j] || '';
  const nxt = argv[j + 1] || '';
  const rest = argv.slice(j + 1);
  if (sub === 'rm' || sub === 'rmi' || (DOCKER_RM.has(sub) && nxt === 'rm')) set.add('docker rm');
  if (sub === 'compose' && (nxt === 'rm' || nxt === 'down')) set.add('docker rm');
  const pruneAll = rest.some((a) => a === '-a' || a === '--all' || (a.startsWith('-') && !a.startsWith('--') && a.includes('a')));
  const systemPrune = sub === 'system' && nxt === 'prune';
  const volumePrune = sub === 'volume' && nxt === 'prune';
  const imagePruneAll = sub === 'image' && nxt === 'prune' && pruneAll;
  if (systemPrune || (name !== 'docker' && (nxt === 'prune' || sub === 'prune')) || (name === 'docker' && (volumePrune || imagePruneAll))) {
    set.add('docker system prune');
  }
}

function runsCode(info) {
  if (!info || info.lookup || !CODE_EVAL.has(info.name)) return false;
  const args = info.argv.slice(info.index + 1);
  const code = args.some((a) => a === '-c' || a === '-e' || a === '--eval'
    || (a.startsWith('-') && !a.startsWith('--') && (a.includes('c') || a.includes('e'))));
  if (code) return true;
  return info.name === 'php' && args.some((a) => a === '-r' || (a.startsWith('-') && !a.startsWith('--') && a.includes('r')));
}

function noClobber(argv, from) {
  let clobber = true;
  for (const a of argv.slice(from)) {
    if (a === '-n' || a === '--no-clobber') clobber = false;
    else if (a.startsWith('-') && !a.startsWith('--') && a.includes('n') && !a.includes('f')) clobber = false;
    if (a === '-f' || a === '--force' || (a.startsWith('-') && !a.startsWith('--') && a.includes('f'))) clobber = true;
  }
  return !clobber;
}

function isPlusRef(a) {
  return a.startsWith('+') && a.length > 1;
}

function takeBalanced(src, i, open, close) {
  let depth = 0;
  let mode = 'n';
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (mode === 's') { if (c === "'") mode = 'n'; continue; }
    if (mode === 'd') {
      if (c === '\\') { j++; continue; }
      if (c === '"') mode = 'n';
      continue;
    }
    if (c === '\\') { j++; continue; }
    if (c === "'") { mode = 's'; continue; }
    if (c === '"') { mode = 'd'; continue; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return j; }
  }
  return -1;
}

function readNextWord(src, i) {
  while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++;
  if (i >= src.length) return { word: '', end: src.length - 1 };
  let word = '';
  let mode = 'n';
  for (; i < src.length; i++) {
    const c = src[i];
    if (mode === 's') { if (c === "'") mode = 'n'; else word += c; continue; }
    if (mode === 'd') {
      if (c === '\\' && i + 1 < src.length && '"\\$`'.includes(src[i + 1])) { word += src[++i]; continue; }
      if (c === '"') { mode = 'n'; continue; }
      word += c;
      continue;
    }
    if (c === '\\' && i + 1 < src.length) { word += src[++i]; continue; }
    if (c === "'" || c === '"') { mode = c === "'" ? 's' : 'd'; continue; }
    if (' \t\n\r|&;<>'.includes(c)) return { word, end: i - 1 };
    word += c;
  }
  return { word, end: src.length - 1 };
}

function parseShell(input, depth = 0) {
  const src = String(input ?? '');
  const statements = [];
  const extra = [];
  let stages = [];
  let argv = [];
  let redirects = [];
  let buf = '';
  let inWord = false;
  let mode = 'n';
  let sawSubst = false;
  let sawChain = false;
  let unclosed = false;
  let openPipe = false;
  let badPipe = false;
  let sawOpaque = false;
  if (depth > 8) return { statements, extra, sawSubst: true, sawChain, unclosed: true, badPipe, sawOpaque: true };

  function endWord() {
    if (!inWord) return;
    argv.push(buf);
    buf = '';
    inWord = false;
  }
  function endStage() {
    endWord();
    if (argv.length || redirects.length) stages.push({ argv, redirects });
    argv = [];
    redirects = [];
  }
  function endStatement() {
    endStage();
    if (openPipe) badPipe = true;
    if (stages.length) statements.push({ stages });
    stages = [];
    openPipe = false;
  }
  function absorb(nested) {
    extra.push(...nested.statements, ...nested.extra);
    if (nested.unclosed) unclosed = true;
    if (nested.badPipe) badPipe = true;
    if (nested.sawSubst) sawSubst = true;
    if (nested.sawOpaque) sawOpaque = true;
  }
  function scanHiddenSubst(text) {
    let mode = 'n';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (mode === 's') { if (c === "'") mode = 'n'; continue; }
      if (mode === 'd') {
        if (c === '\\') { i++; continue; }
        if (c === '"') { mode = 'n'; continue; }
      } else {
        if (c === '\\') { i++; continue; }
        if (c === "'") { mode = 's'; continue; }
        if (c === '"') { mode = 'd'; continue; }
      }
      if (c === '`') {
        sawSubst = true;
        let inner = '';
        let j = i + 1;
        for (; j < text.length; j++) {
          if (text[j] === '\\' && j + 1 < text.length) { inner += text[j + 1]; j++; continue; }
          if (text[j] === '`') break;
          inner += text[j];
        }
        if (j >= text.length) unclosed = true;
        else absorb(parseShell(inner, depth + 1));
        i = j >= text.length ? text.length - 1 : j;
        continue;
      }
      if (c === '$' && text[i + 1] === '(' && text[i + 2] === '(') {
        const close = takeBalanced(text, i + 1, '(', ')');
        if (close < 0) { unclosed = true; return; }
        scanHiddenSubst(text.slice(i + 3, close - 1));
        i = close;
        continue;
      }
      if (c === '$' && text[i + 1] === '(') {
        sawSubst = true;
        const close = takeBalanced(text, i + 1, '(', ')');
        if (close < 0) { unclosed = true; return; }
        absorb(parseShell(text.slice(i + 2, close), depth + 1));
        i = close;
        continue;
      }
      if (mode === 'n' && (c === '<' || c === '>') && text[i + 1] === '(') {
        sawSubst = true;
        const close = takeBalanced(text, i + 1, '(', ')');
        if (close < 0) { unclosed = true; return; }
        absorb(parseShell(text.slice(i + 2, close), depth + 1));
        i = close;
      }
    }
  }
  function takeSubst(i) {
    sawSubst = true;
    if (src[i] === '`') {
      let inner = '';
      let j = i + 1;
      for (; j < src.length; j++) {
        if (src[j] === '\\' && j + 1 < src.length) { inner += src[j + 1]; j++; continue; }
        if (src[j] === '`') break;
        inner += src[j];
      }
      if (j >= src.length) unclosed = true;
      else absorb(parseShell(inner, depth + 1));
      inWord = true;
      return j >= src.length ? src.length - 1 : j;
    }
    const close = takeBalanced(src, i + 1, '(', ')');
    if (close < 0) { unclosed = true; return src.length - 1; }
    absorb(parseShell(src.slice(i + 2, close), depth + 1));
    inWord = true;
    return close;
  }

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (mode === 's') {
      if (c === "'") { mode = 'n'; inWord = true; }
      else { buf += c; inWord = true; }
      continue;
    }
    if (mode === 'd') {
      if (c === '\\' && i + 1 < src.length) {
        const n = src[i + 1];
        if (n === '\n') { i++; continue; }
        if ('"$`\\'.includes(n)) { buf += n; i++; inWord = true; continue; }
      }
      if (c === '"') { mode = 'n'; inWord = true; continue; }
      if (c === '`' || (c === '$' && src[i + 1] === '(' && src[i + 2] !== '(')) { i = takeSubst(i); continue; }
      buf += c;
      inWord = true;
      continue;
    }
    if (c === '\\') {
      if (src[i + 1] === '\n') { i++; continue; }
      if (i + 1 < src.length) { buf += src[++i]; inWord = true; openPipe = false; continue; }
    }
    if (c === "'") { mode = 's'; inWord = true; openPipe = false; continue; }
    if (c === '"') { mode = 'd'; inWord = true; openPipe = false; continue; }
    if (c === '`' || (c === '$' && src[i + 1] === '(' && src[i + 2] !== '(')) {
      openPipe = false;
      i = takeSubst(i);
      continue;
    }
    if (c === '$' && src[i + 1] === '(' && src[i + 2] === '(') {
      const close = takeBalanced(src, i + 1, '(', ')');
      if (close < 0) { unclosed = true; break; }
      scanHiddenSubst(src.slice(i + 3, close - 1));
      buf += src.slice(i, close + 1);
      i = close;
      inWord = true;
      openPipe = false;
      continue;
    }
    if (c === '$' && src[i + 1] === '{') {
      const close = takeBalanced(src, i + 1, '{', '}');
      if (close < 0) { unclosed = true; break; }
      scanHiddenSubst(src.slice(i + 2, close));
      buf += src.slice(i, close + 1);
      i = close;
      inWord = true;
      openPipe = false;
      continue;
    }
    if (c === '$' && (src[i + 1] === "'" || src[i + 1] === '"')) {
      sawOpaque = true;
      buf += c;
      inWord = true;
      openPipe = false;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); continue; }
    if (c === '\n' || c === ';') { sawChain = true; endStatement(); continue; }
    if (c === '&' && src[i + 1] === '&') { sawChain = true; i++; endStatement(); continue; }
    if (c === '|' && src[i + 1] === '|') { sawChain = true; i++; endStatement(); continue; }
    if (c === '|') { endStage(); openPipe = true; continue; }
    if (c === '&' && src[i + 1] === '>') {
      endWord();
      i++;
      let op = '&>';
      if (src[i + 1] === '>') { op = '&>>'; i++; }
      const tgt = readNextWord(src, i + 1);
      redirects.push({ op, target: tgt.word });
      i = tgt.end;
      openPipe = false;
      continue;
    }
    if (c === '&') { sawChain = true; endStatement(); continue; }
    if (c === '#' && !inWord) {
      while (i + 1 < src.length && src[i + 1] !== '\n') i++;
      continue;
    }
    if ((c === '<' || c === '>') && src[i + 1] === '(') {
      sawSubst = true;
      const close = takeBalanced(src, i + 1, '(', ')');
      if (close < 0) { unclosed = true; break; }
      absorb(parseShell(src.slice(i + 2, close), depth + 1));
      i = close;
      inWord = true;
      openPipe = false;
      continue;
    }
    if (c === '(') {
      sawOpaque = true;
      endWord();
      const close = takeBalanced(src, i, '(', ')');
      if (close < 0) { unclosed = true; break; }
      absorb(parseShell(src.slice(i + 1, close), depth + 1));
      i = close;
      openPipe = false;
      continue;
    }
    if (c === ')') { sawOpaque = true; endWord(); openPipe = false; continue; }
    if (c === '{') {
      const close = takeBalanced(src, i, '{', '}');
      if (close < 0) { unclosed = true; break; }
      const body = src.slice(i + 1, close);
      const expansion = body.includes(',') || body.includes('..');
      if (inWord && !expansion) {
        scanHiddenSubst(body);
        buf += src.slice(i, close + 1);
        i = close;
        openPipe = false;
        continue;
      }
      endWord();
      if (body === '') {
        argv.push('{}');
        i = close;
        openPipe = false;
        continue;
      }
      if (expansion) sawOpaque = true;
      else if (/[;&|<>\n()]/.test(body) || /\s/.test(body)) {
        sawOpaque = true;
        absorb(parseShell(body, depth + 1));
      } else {
        argv.push('{' + body + '}');
      }
      scanHiddenSubst(body);
      i = close;
      openPipe = false;
      continue;
    }
    if (c === '>' || c === '<') {
      if (inWord && /^\d+$/.test(buf)) { buf = ''; inWord = false; }
      else endWord();
      let op = c;
      if (c === '>' && src[i + 1] === '>') { op = '>>'; i++; }
      else if (c === '>' && src[i + 1] === '|') { op = '>|'; i++; }
      else if (c === '>' && src[i + 1] === '&') { op = '>&'; i++; }
      else if (c === '<' && src[i + 1] === '<') {
        op = '<<';
        i++;
        if (src[i + 1] === '<') { op = '<<<'; i++; }
      } else if (c === '<' && src[i + 1] === '>') { op = '<>'; i++; }
      const tgt = readNextWord(src, i + 1);
      redirects.push({ op, target: tgt.word });
      i = tgt.end;
      openPipe = false;
      continue;
    }
    buf += c;
    inWord = true;
    openPipe = false;
  }
  if (mode !== 'n') unclosed = true;
  endStatement();
  return { statements, extra, sawSubst, sawChain, unclosed, badPipe, sawOpaque };
}

function skipOpts(argv, i, takes) {
  while (i < argv.length && argv[i].startsWith('-')) {
    const opt = argv[i];
    const name = opt.split('=')[0];
    i++;
    if (opt === '--') break;
    if (!opt.includes('=') && takes.has(name) && i < argv.length && !argv[i].startsWith('-')) i++;
  }
  return i;
}

function inspect(argv) {
  let i = 0;
  let sudo = false;
  while (i < argv.length && isAssignment(argv[i])) i++;
  while (i < argv.length) {
    const b = base(argv[i]);
    if (b === '!') { i++; continue; }
    if (b === 'sudo' || b === 'doas' || b === 'pkexec') {
      sudo = true;
      i = skipOpts(argv, i + 1, SUDO_ARG);
      continue;
    }
    if (b === 'command') {
      i++;
      let lookup = false;
      while (i < argv.length && argv[i].startsWith('-')) {
        if (argv[i] !== '--' && (argv[i].includes('v') || argv[i].includes('V'))) lookup = true;
        if (argv[i] === '--') { i++; break; }
        i++;
      }
      if (lookup) return { lookup: true, sudo, name: '' };
      continue;
    }
    if (b === 'builtin') { i++; continue; }
    if (b === 'busybox' || b === 'toybox') { i++; continue; }
    if (b === 'env') {
      i++;
      let split = null;
      while (i < argv.length) {
        const w = argv[i];
        if (w === '--') { i++; break; }
        if (isAssignment(w)) { i++; continue; }
        if (!w.startsWith('-')) break;
        if (w.startsWith('--split-string=')) { split = w.slice('--split-string='.length); i++; break; }
        const name = w.split('=')[0];
        i++;
        if (name === '-S' || name === '--split-string') {
          split = i < argv.length ? argv[i] : '';
          if (i < argv.length) i++;
          break;
        }
        if (w.startsWith('-S') && w.length > 2) {
          split = w.slice(2);
          break;
        }
        if (!w.includes('=') && (name === '-u' || name === '--unset' || name === '-C' || name === '--chdir') && i < argv.length && !argv[i].startsWith('-')) i++;
      }
      if (split != null) {
        return { lookup: false, sudo, name: 'env', argv, index: i, envScript: split, envRest: argv.slice(i) };
      }
      continue;
    }
    if (b === 'nice') {
      i = skipOpts(argv, i + 1, new Set(['-n', '--adjustment']));
      continue;
    }
    if (b === 'ionice') {
      i = skipOpts(argv, i + 1, IONICE_TAKES);
      continue;
    }
    if (b === 'chrt') {
      i = chrtCommandIndex(argv, i);
      continue;
    }
    if (b === 'taskset') {
      i = tasksetCommandIndex(argv, i);
      continue;
    }
    if (b === 'stdbuf') {
      i = skipOpts(argv, i + 1, STDBUF_TAKES);
      continue;
    }
    if (b === 'timeout') {
      i = skipTimeout(argv, i);
      continue;
    }
    if (b === 'flock') {
      const got = flockInner(argv, i);
      if (got.script != null) return { lookup: false, sudo, name: 'flock', argv, index: i, flockScript: got.script };
      i = got.index;
      continue;
    }
    if (b === 'time' || b === 'exec' || b === 'nohup' || b === 'setsid') {
      i++;
      while (i < argv.length && argv[i].startsWith('-')) i++;
      continue;
    }
    break;
  }
  return { lookup: false, sudo, name: i < argv.length ? base(argv[i]) : '', argv, index: i };
}

function gitSub(argv, index) {
  return skipOpts(argv, index + 1, GIT_ARG);
}

function forceClean(args) {
  return args.some((a) => a === '--force' || a === '-f' || shortHas(a, 'f'));
}
function forcePush(args) {
  return args.some((a) => a === '--force' || a === '-f' || a === '--force-with-lease' || a.startsWith('--force-with-lease=') || shortHas(a, 'f') || isPlusRef(a));
}

function overwrite(redirects) {
  for (const r of redirects) {
    if (r.op === '>' || r.op === '>|' || r.op === '&>') return true;
    if (r.op === '>&' && !/^\d+$/.test(r.target || '')) return true;
  }
  return false;
}

function positional(argv, from) {
  return argv.slice(from).filter((a) => a !== '--' && !a.startsWith('-'));
}

function isDecoder(info) {
  if (!info || info.lookup) return false;
  const args = info.argv.slice((info.index ?? 0) + 1);
  const named = (words) => args.some((a) => words.includes(a));
  const short = (letters) => args.some((a) => a.startsWith('-') && !a.startsWith('--') && [...letters].some((ch) => a.includes(ch)));
  if (info.name === 'base64') return named(['-d', '-D', '--decode']) || short('dD');
  if (info.name === 'xxd') return named(['-r', '--revert']) || short('r');
  if (info.name === 'openssl') {
    const dec = named(['-d', '-D', '--decode']) || short('dD');
    const b64 = named(['base64', '-base64', '-a', 'enc']);
    return dec && b64;
  }
  return false;
}

function chrtCommandIndex(argv, index) {
  let i = index + 1;
  let pidMode = false;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--') { i++; break; }
    if (!a.startsWith('-') || a === '-') break;
    if (a === '-p' || a === '--pid' || a.startsWith('--pid=')) pidMode = true;
    const name = a.split('=')[0];
    i++;
    if (!a.includes('=') && CHRT_TAKES.has(name) && i < argv.length && !argv[i].startsWith('-')) i++;
  }
  if (pidMode) return argv.length;
  if (i < argv.length && !argv[i].startsWith('-')) i++;
  return i;
}

function tasksetCommandIndex(argv, index) {
  let i = index + 1;
  let list = false;
  let pidMode = false;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--') { i++; break; }
    if (!a.startsWith('-') || a === '-') break;
    if (a === '-p' || a === '--pid' || a.startsWith('--pid=')) pidMode = true;
    if (a === '-c' || a === '--cpu-list' || a.startsWith('--cpu-list=')) list = true;
    const name = a.split('=')[0];
    i++;
    if (!a.includes('=') && TASKSET_TAKES.has(name) && i < argv.length && !argv[i].startsWith('-')) i++;
  }
  if (pidMode) return argv.length;
  if (!list && i < argv.length && !argv[i].startsWith('-')) i++;
  return i;
}

function proxyScript(value) {
  const s = String(value || '');
  const eq = s.indexOf('=');
  if (eq < 0) return null;
  if (s.slice(0, eq).toLowerCase() !== 'proxycommand') return null;
  const script = s.slice(eq + 1).trim();
  return script || null;
}

function sshScripts(info) {
  if (!info || info.lookup || info.name !== 'ssh') return [];
  const proxies = [];
  let i = info.index + 1;
  const take = (val) => {
    const script = proxyScript(val);
    if (script) proxies.push(script);
  };
  while (i < info.argv.length) {
    const a = info.argv[i];
    if (a === '--') { i++; break; }
    if (!a.startsWith('-') || a === '-') break;
    if (a.startsWith('--')) { i++; continue; }
    const letters = a.slice(1);
    const opt = '-' + letters[0];
    if (letters.length > 1) {
      if (SSH_TAKES.has(opt)) {
        if (opt === '-o') take(letters.slice(1));
      } else {
        for (let k = 0; k < letters.length; k++) {
          const one = '-' + letters[k];
          if (!SSH_TAKES.has(one)) continue;
          if (one === '-o') take(letters.slice(k + 1));
          break;
        }
      }
      i++;
      continue;
    }
    i++;
    if (SSH_TAKES.has(a) && i < info.argv.length) {
      if (a === '-o') take(info.argv[i]);
      i++;
    }
  }
  const scripts = proxies;
  if (i < info.argv.length) {
    const remote = info.argv.slice(i + 1);
    if (remote.length) scripts.push(remote.join(' '));
  }
  return scripts;
}

function readsStdinProgram(info) {
  if (!info || info.lookup) return false;
  const args = info.argv.slice(info.index + 1);
  if (info.name === '.' || info.name === 'source') return args.some((a) => STDIN_PROGRAM.has(a));
  if (info.name === 'lua' || info.name === 'luajit') return args.includes('-');
  if (info.name === 'awk' || info.name === 'gawk' || info.name === 'nawk' || info.name === 'mawk') {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if ((a === '-f' || a === '--file') && STDIN_PROGRAM.has(args[i + 1])) return true;
      if (a.startsWith('--file=') && STDIN_PROGRAM.has(a.slice('--file='.length))) return true;
      if (a.startsWith('-f') && a.length > 2 && STDIN_PROGRAM.has(a.slice(2))) return true;
    }
  }
  return false;
}

function isShellSink(info) {
  if (!info || info.lookup) return false;
  return SHELLS.has(info.name) || CODE_EVAL.has(info.name) || readsStdinProgram(info);
}

function note(set, stage, depth) {
  const info = inspect(stage.argv);
  if (info.lookup) return info;
  if (info.sudo || info.name === 'su') set.add('sudo');
  const name = info.name;
  const from = info.index + 1;
  if (name === 'bash' && (bashEnvSet(info.argv) || bashInteractive(info))) set.add('eval');
  if (name === 'zsh' && zdotdirSet(info.argv)) set.add('eval');
  if (name === 'rm' || name === 'unlink') set.add('rm');
  else if (name === 'shred' && shredHasFile(info.argv, from)) set.add('shred');
  else if (name === 'dd' && ddHasOf(info.argv, from)) set.add('dd');
  else if (name === 'mkfs' || name.startsWith('mkfs.')) set.add('mkfs');
  else if (name === 'kill' || name === 'pkill' || name === 'killall') set.add('kill');
  else if (name === 'chmod' && hasRecursive(info.argv, from)) set.add('chmod -R');
  else if (name === 'chown' && hasRecursive(info.argv, from)) set.add('chown -R');
  else if (name === 'xargs') {
    const cmd = commandAfterOpts(info.argv, from, XARGS_TAKES);
    if (cmd.length && depth < 6) note(set, { argv: cmd, redirects: [] }, depth + 1);
  } else if (name === 'tee') {
    const args = info.argv.slice(from);
    const append = args.some((a) => a === '-a' || a === '--append' || shortHas(a, 'a'));
    if (!append && positional(info.argv, from).some((a) => a !== '-')) set.add('>');
  } else if (name === 'find') {
    const args = info.argv.slice(from);
    if (args.includes('-delete')) set.add('find -delete');
    for (let i = 0; i < args.length; i++) {
      if (args[i] !== '-exec' && args[i] !== '-execdir' && args[i] !== '-ok' && args[i] !== '-okdir') continue;
      const rest = args.slice(i + 1);
      const end = rest.findIndex((a) => a === ';' || a === '+');
      const argv = end < 0 ? rest : rest.slice(0, end);
      if (argv.length && depth < 6) note(set, { argv, redirects: [] }, depth + 1);
    }
  } else if (name === 'truncate' && positional(info.argv, from).length > 0) set.add('truncate');
  else if ((name === 'sed' || name === 'gsed') && sedInPlaceFile(info.argv, from)) set.add('sed -i');
  else if ((name === 'perl' || name === 'perl5') && perlInPlaceFile(info.argv, from)) set.add('sed -i');
  else if (name === 'cp' && cpOverwrites(info.argv, from) && cpHasDest(info.argv, from)) set.add('cp');
  else if (name === 'mv' && !noClobber(info.argv, from)) {
    const args = info.argv.slice(from);
    const pos = positional(info.argv, from);
    const eqDest = args.some((a) => a.startsWith('--target-directory='));
    if (pos.length >= 2 || (eqDest && pos.length >= 1)) set.add('mv');
  } else if (name === 'crontab' && info.argv.slice(from).some((a) => a === '-r' || a === '--remove' || shortHas(a, 'r'))) {
    set.add('crontab -r');
  } else if ((name === 'kubectl' || name === 'oc') && info.argv.slice(from).includes('delete')) set.add('kubectl delete');
  else if (name === 'git') {
    const j = gitSub(info.argv, info.index);
    const sub = info.argv[j] || '';
    const args = info.argv.slice(j + 1);
    if (sub === 'reset' && args.includes('--hard')) set.add('git reset --hard');
    if (sub === 'clean' && forceClean(args)) set.add('git clean -f');
    if (sub === 'push' && forcePush(args)) set.add('git push --force');
  } else if (ENGINES.has(name)) noteEngine(set, name, info.argv, info.index);
  if (name === 'ssh' && depth < 6) {
    for (const s of sshScripts(info)) {
      for (const r of classifyShellDanger(s, depth + 1).reasons) set.add(r);
    }
  }
  if (name === 'eval' || runsCode(info)) set.add('eval');
  const script = wrappedScript(info);
  if (script && depth < 6) {
    for (const r of classifyShellDanger(script, depth + 1).reasons) set.add(r);
  }
  if (overwrite(stage.redirects)) set.add('>');
  return info;
}

function hasRecursive(argv, from) {
  for (let i = from; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-R' || a === '--recursive' || shortHas(a, 'R')) return true;
  }
  return false;
}

export function classifyShellDanger(command, depth = 0) {
  if (depth > 6) return { flag: false, reasons: [] };
  const parsed = parseShell(String(command ?? ''));
  const set = new Set();
  const visit = (st) => {
    const infos = st.stages.map((sg) => note(set, sg, depth));
    for (let i = 0; i < infos.length; i++) {
      const sink = infos[i];
      if (!isShellSink(sink)) continue;
      for (let k = 0; k < i; k++) {
        if (!infos[k] || infos[k].lookup) continue;
        if (infos[k].name === 'curl' || infos[k].name === 'wget') set.add('curl|sh');
        if (isDecoder(infos[k])) set.add('base64|sh');
      }
    }
  };
  for (const st of parsed.statements) visit(st);
  for (const st of parsed.extra) visit(st);
  const reasons = ORDER.filter((r) => set.has(r));
  return { flag: reasons.length > 0, reasons };
}

export function shellCommandNames(command, depth = 0) {
  if (depth > 6) return [];
  const parsed = parseShell(String(command ?? '')), out = [];
  for (const st of [...parsed.statements, ...parsed.extra]) for (const sg of st.stages) {
    const info = inspect(sg.argv);
    if (info.lookup) continue;
    if (info.name) out.push(info.name);
    for (const s of [wrappedScript(info), ...sshScripts(info)]) if (s) out.push(...shellCommandNames(s, depth + 1));
  }
  return out;
}

export function singleShellCommand(command, max = 400, depth = 0) {
  if (/[\u0000-\u0008\u000A-\u001F\u007F-\u009F\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.test(String(command ?? ''))) {
    return { ok: false, error: 'not-one-command' };
  }
  const text = String(command ?? '').trim();
  if (!text) return { ok: false, error: 'empty' };
  if (text.length > max) return { ok: false, error: 'too-long' };
  if (depth > 6) return { ok: false, error: 'not-one-command' };
  const parsed = parseShell(text);
  if (parsed.unclosed || parsed.sawSubst || parsed.sawChain || parsed.badPipe || parsed.sawOpaque) {
    return { ok: false, error: 'not-one-command' };
  }
  if (parsed.statements.length !== 1) return { ok: false, error: 'not-one-command' };
  const stages = parsed.statements[0].stages;
  if (!stages.length || stages.some((sg) => sg.argv.length === 0 && sg.redirects.length === 0)) {
    return { ok: false, error: 'not-one-command' };
  }
  if (stages.some((sg) => sg.redirects.some((r) => r.op === '<<' || r.op === '<<<'))) {
    return { ok: false, error: 'not-one-command' };
  }
  for (const sg of stages) {
    const info = inspect(sg.argv);
    if (info && !info.lookup && info.name === 'bash' && (bashEnvSet(sg.argv) || bashInteractive(info))) {
      return { ok: false, error: 'not-one-command' };
    }
    if (info && !info.lookup && info.name === 'zsh' && zdotdirSet(sg.argv)) {
      return { ok: false, error: 'not-one-command' };
    }
    const script = wrappedScript(info);
    if (script != null && !singleShellCommand(script, max, depth + 1).ok) return { ok: false, error: 'not-one-command' };
    if (info && !info.lookup && info.name === 'ssh') {
      for (const s of sshScripts(info)) {
        if (!singleShellCommand(s, max, depth + 1).ok) return { ok: false, error: 'not-one-command' };
      }
    }
    if (info && !info.lookup && info.name === 'xargs') {
      const cmd = commandAfterOpts(info.argv, info.index + 1, XARGS_TAKES);
      const inner = cmd.length ? wrappedScript(inspect(cmd)) : null;
      if (inner != null && !singleShellCommand(inner, max, depth + 1).ok) return { ok: false, error: 'not-one-command' };
    }
  }
  return { ok: true, command: text };
}
