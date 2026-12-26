import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MAC = readFileSync(join(HERE, 'setup-macos.sh'), 'utf8');

function extract(name) {
  const re = new RegExp(`^${name}\\(\\) \\{[^\\n]*\\n[\\s\\S]*?\\n\\}$`, 'm');
  const m = MAC.match(re);
  assert.ok(m, `could not find ${name}() in setup-macos.sh — update this extractor`);
  return m[0];
}

const FNS = [
  `. ${JSON.stringify(join(HERE, 'install-slot.sh'))}`,
  extract('plist_user'),
  extract('plist_args'),
  extract('plist_arg_after'),
  extract('term_plist_port'),
  extract('term_plist_socket'),
  extract('term_daemon_plan'),
].join('\n');

const PICK = 'tt_pick_listen_port macos "$LD_DIR"';
const USED = 'tt_used_ports_launchd "$LD_DIR"';

const sockOf = (user) => `/Users/${user}/.config/termtether/run/ttyd.sock`;

function termPlist({ label, user, port }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>UserName</key><string>${user}</string>
  <key>ProgramArguments</key><array>
    <string>/opt/homebrew/bin/ttyd</string>
    <string>--port</string><string>${port}</string>
    <string>--client-option</string><string>fontSize=14</string>
  </array>
</dict></plist>
`;
}

function socketPlist({ label, user, sock = sockOf(user) }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>UserName</key><string>${user}</string>
  <key>ProgramArguments</key><array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>s=; n=; for a in "$@"; do [ -S "$s" ] &amp;&amp; break; done</string>
    <string>/opt/homebrew/bin/ttyd</string>
    <string>--interface</string><string>${sock}</string>
    <string>--writable</string>
  </array>
</dict></plist>
`;
}

function prettyTermPlist({ label, user, port }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${label}</string>
\t<key>UserName</key>
\t<string>${user}</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/opt/homebrew/bin/ttyd</string>
\t\t<string>--port</string>
\t\t<string>${port}</string>
\t\t<string>--client-option</string>
\t\t<string>fontSize=14</string>
\t</array>
</dict>
</plist>
`;
}

function mobilebarPlist({ label, listen, ttyd }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>EnvironmentVariables</key><dict>
    <key>LISTEN_PORT</key><string>${listen}</string>
    <key>TTYD_PORT</key><string>${ttyd}</string>
  </dict>
</dict></plist>
`;
}

function withDir(files, run) {
  const dir = mkdtempSync(join(tmpdir(), 'tt-ld354-'));
  try {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sh(dir, script) {
  return execFileSync('bash', ['-c',
    `set -euo pipefail\nLD_DIR=${JSON.stringify(dir)}\n${FNS}\n${script}`,
  ], { encoding: 'utf8' });
}

function plan(dir, owner, user) {
  const out = sh(dir, `term_daemon_plan ${JSON.stringify(owner)} ${JSON.stringify(user)} ${JSON.stringify(sockOf(user))}`);
  const [label, action, port = ''] = out.replace(/\n$/, '').split('\t');
  return [label, action, port];
}

test('claim: macOS: a terminal daemon is reused only for the user it runs as — a fresh Mac gets the shared label, created on the socket', () => {
  withDir({}, (dir) => {
    assert.deepEqual(plan(dir, '', 'alice'), ['io.termtether.term', 'create', '']);
  });
});

test('a second base for the SAME user reuses a daemon already on the socket, and does not re-register it', () => {
  const files = { 'io.termtether.term.plist': socketPlist({ label: 'io.termtether.term', user: 'alice' }) };
  withDir(files, (dir) => {
    assert.deepEqual(plan(dir, 'alice', 'alice'), ['io.termtether.term', 'reuse', ''],
      'reuse means the installer leaves the daemon alone — no terminal blip');
  });
});

test('this user\'s own daemon still on TCP is MIGRATED, remembering the port it can fall back to', () => {
  const files = {
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'alice', port: 4021 }),
    'io.termtether.mobilebar.plist': mobilebarPlist({ label: 'io.termtether.mobilebar', listen: 4020, ttyd: 4021 }),
  };
  withDir(files, (dir) => {
    assert.deepEqual(plan(dir, 'alice', 'alice'), ['io.termtether.term', 'migrate', '4021'],
      'reusing a TCP daemon IS the vulnerability; the port is kept only to roll back to if the switch fails');
  });
  withDir({ 'io.termtether.term.plist': prettyTermPlist({ label: 'io.termtether.term', user: 'alice', port: 4021 }) },
    (dir) => assert.deepEqual(plan(dir, 'alice', 'alice'), ['io.termtether.term', 'migrate', '4021']));
});

test('a socket plist for a DIFFERENT path is not "already done"', () => {
  const files = { 'io.termtether.term.plist': socketPlist({ label: 'io.termtether.term', user: 'alice', sock: '/tmp/elsewhere/ttyd.sock' }) };
  withDir(files, (dir) => {
    assert.deepEqual(plan(dir, 'alice', 'alice'), ['io.termtether.term', 'migrate', '']);
  });
});

test('a DIFFERENT macOS user never inherits the first user\'s ttyd', () => {
  const files = {
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
    'io.termtether.mobilebar.plist': mobilebarPlist({ label: 'io.termtether.mobilebar', listen: 4020, ttyd: 4021 }),
  };
  withDir(files, (dir) => {
    assert.deepEqual(plan(dir, 'claude', 'alice'), ['io.termtether.term-alice', 'create', ''],
      'own label, own socket — and no port of anyone\'s to fall back to');
  });
});

test('that user\'s own per-user daemon is migrated (TCP) or reused (socket) — never the shared one', () => {
  withDir({
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
    'io.termtether.term-alice.plist': termPlist({ label: 'io.termtether.term-alice', user: 'alice', port: 4023 }),
  }, (dir) => {
    assert.deepEqual(plan(dir, 'claude', 'alice'), ['io.termtether.term-alice', 'migrate', '4023']);
  });
  withDir({
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
    'io.termtether.term-alice.plist': socketPlist({ label: 'io.termtether.term-alice', user: 'alice' }),
  }, (dir) => {
    assert.deepEqual(plan(dir, 'claude', 'alice'), ['io.termtether.term-alice', 'reuse', '']);
  });
});

test('an unreadable per-user daemon is rewritten (it is ours by label) with nothing to fall back to', () => {
  const files = {
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
    'io.termtether.term-alice.plist': 'bplist00 garbage',
  };
  withDir(files, (dir) => {
    assert.deepEqual(plan(dir, 'claude', 'alice'), ['io.termtether.term-alice', 'migrate', '']);
  });
});

test('the proxy allocator sees a dev product\'s proxy port (the glob shape)', () => {
  const files = {
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
    'io.termtether.mobilebar.plist': mobilebarPlist({ label: 'io.termtether.mobilebar', listen: 4020, ttyd: 4021 }),
    'io.termtether-dev.mobilebar.plist': mobilebarPlist({ label: 'io.termtether-dev.mobilebar', listen: 4022, ttyd: 4021 }),
  };
  withDir(files, (dir) => {
    assert.equal(sh(dir, PICK).trim(), '4023', '4020 prod proxy, 4021 legacy ttyd, 4022 dev proxy');
  });
});

test('the proxy allocator still steps around every legacy TCP ttyd it can see', () => {
  const files = {
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
    'io.termtether.term-alice.plist': termPlist({ label: 'io.termtether.term-alice', user: 'alice', port: 4022 }),
  };
  withDir(files, (dir) => {
    assert.equal(sh(dir, PICK).trim(), '4020');
    assert.deepEqual(sh(dir, USED).trim().split('\n'), ['4021', '4022']);
  });
  const taken = {
    ...files,
    'io.termtether.mobilebar.plist': mobilebarPlist({ label: 'io.termtether.mobilebar', listen: 4020, ttyd: 4022 }),
  };
  withDir(taken, (dir) => {
    assert.equal(sh(dir, PICK).trim(), '4023', 'must skip 4020 (proxy), 4021 + 4022 (legacy ttyd)');
  });
  withDir({ 'io.termtether.term.plist': socketPlist({ label: 'io.termtether.term', user: 'alice' }) },
    (dir) => assert.equal(sh(dir, USED).trim(), ''));
});

test('the proxy allocator\'s "is this port used" check cannot lose a race to SIGPIPE', () => {
  const slowPrintf = `printf() {
  if [ "$#" -eq 2 ] && [ "$1" = '%s\\n' ] && [ "\${2#*$'\\n'}" != "$2" ]; then
    local l; while IFS= read -r l; do builtin printf '%s\\n' "$l" || return; sleep 0.05; done <<<"$2"
  else builtin printf "$@"; fi
}`;
  const taken = {
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
    'io.termtether.term-alice.plist': termPlist({ label: 'io.termtether.term-alice', user: 'alice', port: 4022 }),
    'io.termtether.mobilebar.plist': mobilebarPlist({ label: 'io.termtether.mobilebar', listen: 4020, ttyd: 4022 }),
  };
  withDir(taken, (dir) => {
    assert.equal(sh(dir, `${slowPrintf}\n${PICK}`).trim(), '4023', 'every used port is skipped, even with a slow writer');
  });
});

test('tt_used_ports_launchd matches on the KEY, not on any number in the plist', () => {
  withDir({
    'io.termtether.term.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
  }, (dir) => {
    assert.deepEqual(sh(dir, USED).trim().split('\n'), ['4021']);
  });
});

test('4021 stays reserved for the proxy allocator even before any term plist exists', () => {
  withDir({
    'io.termtether.mobilebar.plist': mobilebarPlist({ label: 'io.termtether.mobilebar', listen: 4020, ttyd: 4021 }),
  }, (dir) => {
    assert.equal(sh(dir, PICK).trim(), '4022');
  });
});

test('this user\'s own per-user daemon is kept even if the shared label is gone', () => {
  withDir({
    'io.termtether.term-alice.plist': socketPlist({ label: 'io.termtether.term-alice', user: 'alice' }),
  }, (dir) => {
    assert.deepEqual(plan(dir, '', 'alice'), ['io.termtether.term-alice', 'reuse', '']);
  });
  withDir({
    'io.termtether.term-alice.plist': termPlist({ label: 'io.termtether.term-alice', user: 'alice', port: 4022 }),
  }, (dir) => {
    assert.deepEqual(plan(dir, '', 'alice'), ['io.termtether.term-alice', 'migrate', '4022']);
  });
});

test('tt_used_ports_launchd, term_plist_port and term_plist_socket read pretty-printed plists', () => {
  const files = {
    'io.termtether.term.plist': prettyTermPlist({ label: 'io.termtether.term', user: 'claude', port: 4021 }),
    'io.termtether.term-alice.plist': socketPlist({ label: 'io.termtether.term-alice', user: 'alice' })
      .replace(/<\/string><string>/g, '</string>\n\t\t<string>'),
  };
  withDir(files, (dir) => {
    assert.deepEqual(sh(dir, USED).trim().split('\n'), ['4021']);
    assert.equal(sh(dir, 'term_plist_port "$LD_DIR/io.termtether.term.plist"').trim(), '4021');
    assert.equal(sh(dir, 'plist_user "$LD_DIR/io.termtether.term.plist"').trim(), 'claude');
    assert.equal(sh(dir, 'term_plist_socket "$LD_DIR/io.termtether.term-alice.plist"').trim(), sockOf('alice'));
    assert.equal(sh(dir, 'term_plist_socket "$LD_DIR/io.termtether.term.plist"').trim(), '', 'a TCP daemon has no socket');
  });
});

const PLUTIL = `#!/bin/sh
[ -n "$PLUTIL_OLD" ] && { echo "plutil: unrecognized format raw" >&2; exit 1; }
[ "$1" = -extract ] || exit 2
node -e '
  const [key, file] = process.argv.slice(1);
  let a; try { a = JSON.parse(require("fs").readFileSync(file + ".args", "utf8")); } catch { process.exit(1); }
  if (key === "ProgramArguments") process.stdout.write(String(a.length));
  else { const i = Number(key.split(".")[1]); if (!(i in a)) process.exit(1); process.stdout.write(a[i]); }
' "$2" "$6"
`;
test('with plutil, the term daemon readers take ProgramArguments from it; a plutil too old falls back to the XML', () => {
  const bin = '\x00bplist00 not XML at all';
  withDir({
    'term-sock.plist': bin, 'term-sock.plist.args': JSON.stringify(['/opt/homebrew/bin/ttyd', '--interface', sockOf('alice'), '--writable']),
    'term-tcp.plist': bin, 'term-tcp.plist.args': JSON.stringify(['/opt/homebrew/bin/ttyd', '--port', '4021', 'tmux']),
    'term-xml.plist': termPlist({ label: 'io.termtether.term', user: 'claude', port: 4023 }),
  }, (dir) => {
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'plutil'), PLUTIL, { mode: 0o755 });
    const run = (script, env = {}) => execFileSync('bash', ['-c', `set -euo pipefail\nLD_DIR=${JSON.stringify(dir)}\n${FNS}\n${script}`],
      { encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, ...env } }).trim();
    assert.equal(run('term_plist_socket "$LD_DIR/term-sock.plist"'), sockOf('alice'), 'read through plutil, not the bytes');
    assert.equal(run('term_plist_port "$LD_DIR/term-sock.plist"'), '');
    assert.equal(run('term_plist_port "$LD_DIR/term-tcp.plist"'), '4021');
    assert.equal(run('term_plist_socket "$LD_DIR/term-tcp.plist"'), '', 'a TCP daemon has no socket');
    assert.equal(run('term_plist_port "$LD_DIR/term-xml.plist"'), '4023');
    assert.equal(run('term_plist_port "$LD_DIR/term-xml.plist"', { PLUTIL_OLD: '1' }), '4023', 'too old: the grep');
    assert.equal(run('term_plist_socket "$LD_DIR/term-sock.plist"', { PLUTIL_OLD: '1' }), '', 'and the grep cannot read a binary plist');
  });
});

test('a missing plist reads as empty with NO stderr noise (`< f 2>/dev/null` order)', () => {
  withDir({}, (dir) => {
    for (const fn of ['plist_user', 'term_plist_port', 'term_plist_socket']) {
      const r = spawnSync('bash', ['-c', `LD_DIR=${JSON.stringify(dir)}\n${FNS}\n${fn} "$LD_DIR/nope.plist"`],
        { encoding: 'utf8' });
      assert.equal(r.stdout, '', `${fn} stdout`);
      assert.equal(r.stderr, '', `${fn} stderr`);
    }
  });
});

test('there is no TT_TTYD_PORT pin — the socket is derived, not allocated', () => {
  for (const gone of ['apply_ttyd_pin', 'pick_ttyd_port', 'TTYD_PINNED']) {
    assert.ok(!MAC.includes(gone), `${gone} should be gone with the ports`);
  }
  assert.ok(!/tt_relay_set "\$RELAY_ENV" TT_TTYD_PORT/.test(MAC));
  assert.match(MAC, /tt_relay_unset "\$RELAY_ENV" TT_TTYD_PORT/);
});

test('an unreadable shared UserName refuses instead of overwriting io.termtether.term', () => {
  const files = {
    'io.termtether.term.plist': 'bplist00\u0000garbage',
  };
  withDir(files, (dir) => {
    assert.deepEqual(plan(dir, '', 'alice'), ['io.termtether.term', 'refuse', ''],
      'do not create the shared label on top of a file we could not attribute');
  });
});

test('term_daemon_plan is keyed on the unix user alone — a handle is not an input to it', () => {
  const src = MAC.match(/^term_daemon_plan\(\) \{[\s\S]*?\n\}$/m)[0];
  const locals = /^\s*local ([^\n;]*)/m.exec(src)[1];
  assert.equal(locals.trim(), 'owner="$1" user="$2" sock="$3" label file',
    'the plan takes an owner, a unix user and THAT USER\'s socket, and nothing else');
  assert.ok(!/handle/i.test(src), 'no handle reaches the daemon plan — it rides sock: per connection');
  assert.ok(/label="io\.termtether\.term-\$user"/.test(src));
  assert.match(MAC, /^TTYD_SOCK="\$\(tt_ttyd_socket_mac "\$TT_HOME"\)"$/m);
  assert.match(MAC, /term_daemon_plan "\$TERM_OWNER" "\$TT_USER" "\$TTYD_SOCK"/);
});

test('every handle of one user reuses that one ttyd — adding a handle registers no daemon', () => {
  const files = {
    'io.termtether.term.plist': socketPlist({ label: 'io.termtether.term', user: 'alice' }),
  };
  withDir(files, (dir) => {
    const first = plan(dir, 'alice', 'alice');
    assert.deepEqual(first, ['io.termtether.term', 'reuse', '']);
    for (const _handle of ['alexbox', 'teamalex', 'work']) {
      assert.deepEqual(plan(dir, 'alice', 'alice'), first,
        'the plan is a function of (owner, user); handles do not enter it');
    }
    const otherUser = plan(dir, 'alice', 'claude');
    assert.equal(otherUser[0], 'io.termtether.term-claude');
    assert.equal(otherUser[1], 'create');
  });
});

function shFails(dir, script) {
  try {
    execFileSync('bash', ['-c', `set -euo pipefail\nLD_DIR=${JSON.stringify(dir)}\n${FNS}\n${script}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    return { status: e.status, stdout: e.stdout, stderr: e.stderr };
  }
  assert.fail('expected the script to exit non-zero');
}

test('term_daemon_plan fails closed on an unreadable LaunchDaemons dir', () => {
  const r = shFails('/no/such/launchdaemons', `term_daemon_plan alice bob ${JSON.stringify(sockOf('bob'))}`);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /term_daemon_plan: LD_DIR/);
  assert.doesNotMatch(r.stdout, /\tcreate/, `must not plan a create it cannot see around: ${JSON.stringify(r.stdout)}`);
  withDir({}, (dir) => assert.deepEqual(plan(dir, 'alice', 'bob'), ['io.termtether.term-bob', 'create', '']));
  const u = shFails('/no/such/launchdaemons', PICK);
  assert.match(u.stderr, /tt_used_ports_launchd: LaunchDaemons dir missing or unreadable/);
});

test('the script captures term_daemon_plan before read so its exit is not swallowed', () => {
  assert.doesNotMatch(MAC, /<<<"\$\(term_daemon_plan/, 'here-string substitution swallows the fail-closed exit');
  assert.match(MAC, /TERM_PLAN="\$\(term_daemon_plan [^\n]*\)" \|\| \{/);
});
