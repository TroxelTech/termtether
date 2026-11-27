
export const VOICE_CMDS = Object.freeze(['pactl', 'paplay', 'parec', 'arecord']);
export const ALSA_PULSE_DIRS = Object.freeze(['/usr/lib/x86_64-linux-gnu/alsa-lib', '/usr/lib/aarch64-linux-gnu/alsa-lib', '/usr/lib/arm-linux-gnueabihf/alsa-lib', '/usr/lib64/alsa-lib', '/usr/lib/alsa-lib']);

export function voiceProbe({ output, has, exists, tmuxEnv }) {
  const cmds = Object.fromEntries(VOICE_CMDS.map((c) => [c, !!has(c)]));
  const plugin = ALSA_PULSE_DIRS.some((d) => exists(`${d}/libasound_module_pcm_pulse.so`));
  const server = has('pipewire-pulse') ? 'pipewire-pulse' : (has('pulseaudio') ? 'pulseaudio' : '');
  const autostart = server === 'pulseaudio' ? String(output('systemctl', ['--global', 'is-enabled', 'pulseaudio.socket']) || '').trim() : '';
  const env = tmuxEnv();
  const tmuxRt = env == null ? null : /^XDG_RUNTIME_DIR=\S+/m.test(env) || /^PULSE_SERVER=\S+/m.test(env);
  const unit = socketUnit(server);
  const socket = unit ? String(output('systemctl', ['--user', 'is-enabled', unit]) || '').trim().split('\n')[0] : '';
  let mic = '';
  if (server && cmds.pactl) {
    const names = String(output('pactl', ['list', 'short', 'sources']) || '').split('\n')
      .map((l) => l.split('\t')).filter((f) => f.length >= 2 && /^\d+$/.test(f[0])).map((f) => f[1]);
    const def = String(output('pactl', ['get-default-source']) || '').trim();
    mic = names.includes(def) ? def : (names[0] || '');
  }
  return { cmds, plugin, server, autostart, tmuxRt, unit, socket, mic };
}

export const socketUnit = (server) => (server === 'pipewire-pulse' ? 'pipewire-pulse.socket' : (server === 'pulseaudio' ? 'pulseaudio.socket' : ''));
const SOCKET_ON = new Set(['enabled', 'enabled-runtime', 'static', 'indirect', 'alias', 'linked', 'linked-runtime']);
const safeName = (n) => String(n || '').replace(/[^A-Za-z0-9._:@-]/g, '?').slice(0, 80);

export function voiceDoctorReport(p, { cliName = 'termtether', voiceOff = false } = {}) {
  const lines = [];
  if (voiceOff) return { lines: ['  voice: off on this box (TT_VOICE=off)'], degraded: false };
  const miss = [];
  for (const [c, ok] of Object.entries(p.cmds || {})) if (!ok) miss.push(c);
  if (!p.plugin) miss.push('ALSA pulse plugin');
  if (!p.server) miss.push('audio server');
  if (miss.length) {
    const pkgs = p.server === 'pipewire-pulse' ? 'pulseaudio-utils alsa-utils libasound2-plugins' : 'pulseaudio pulseaudio-utils alsa-utils libasound2-plugins';
    lines.push(`  voice: not available — missing ${miss.join(', ')}`);
    lines.push(`    install (Debian/Ubuntu): sudo apt-get install ${pkgs}`);
    if (!p.server || p.server === 'pulseaudio') lines.push('    then: sudo systemctl --global disable pulseaudio.service pulseaudio.socket   (termtether enables it for your user only)');
    lines.push(`    or re-run the installer and answer y: TERMTETHER_YES=1 ${cliName} update`);
  } else if (p.unit && !SOCKET_ON.has(p.socket)) {
    lines.push(`  voice: not ready — the audio server starts only during a phone voice session, so Claude's /voice tap finds no microphone (${p.unit} is ${safeName(p.socket) || 'not available'})`);
    lines.push(`    fix: systemctl --user enable --now ${p.unit}`);
    lines.push(`    or re-run the installer: ${cliName} update`);
  } else if (!p.mic) {
    lines.push('  voice: not ready — the audio server answered with no capture device, so Claude\'s /voice tap finds no microphone');
    lines.push(`    check: systemctl --user status ${p.unit || 'pulseaudio.socket'}; pactl list short sources`);
  } else {
    lines.push(`  voice: ready (${p.server}, ALSA pulse plugin, arecord, mic ${safeName(p.mic)})`);
  }
  if (p.autostart === 'enabled') lines.push('  voice: ! the pulseaudio package starts a daemon for every login — turn it off: sudo systemctl --global disable pulseaudio.service pulseaudio.socket');
  if (p.tmuxRt === false) lines.push('  voice: ! the tmux server has no XDG_RUNTIME_DIR or PULSE_SERVER, so agents in its panes cannot reach the audio server — restart tmux from the terminal service, or: tmux set-environment -g XDG_RUNTIME_DIR /run/user/$(id -u) (new panes)');
  return { lines, degraded: false };
}
