import { parseRtp, createRtpSender, audioSection, createOggOpusWriter, createPcmuFramer, parseVoiceFrame } from './voice-rtp.mjs';
import {
  deviceNames, loadPlan, idlePlan, parseShortModules, paneModules, hasDevices, hasIdle, IDLE_SINK,
  parseStat, findAgent, parseStreams, routeMoves, streamEvent, pulseEnv,
  parseShortDevices, parkMoves, idleModules, boxOwnedServer, idleInUse,
  SUSPEND_MODULE, suspendModuleIndexes, suspendStillArms, keepAwakePlan, keepAwakeChunk, KEEP_AWAKE_MS,
  unsuspendPlan, CODEX_WATCH_MS, CODEX_RESTART_MS, CODEX_DEVICE_HINT, CODEX_DEVICE_AGAIN,
} from './voice-pane.mjs';
import {
  triggerPlan, endPlan, claudeVoiceHint, voiceShowing, codexVoiceFailed, codexVoiceTyped, CODEX_ENTER_GAP_MS,
  loadKnownGood, versionCheck, agentName, createVersionReader,
} from './agent-voice-adapter.mjs';
import { paneIdOk } from './pane-target.mjs';
import { clientOutWith } from './client-format.mjs';
import { createVad, clampPauseMs, VAD_RATE } from './voice-vad.mjs';
import { parseSessionFile, claudeDir, createTurnTracker, createLineSplitter, speakable } from './voice-reply.mjs';
import * as fs from 'node:fs';

export const VOICE_CONNECT_MS = 15000;
export const VOICE_MAX_SESSIONS = 4;
const STOP_GRACE_MS = { claude: 1200, codex: 600 };
const FEED_HIGH = 256 * 1024;
const GATHER_MS = 3000;
const IDLE_RELEASE_RETRY_MS = 5000;
const IDLE_RELEASE_TRIES = 12;
export const VOICE_DISCONNECT_MS = 5000;
export const VOICE_SUBMIT_MS = 20000;
export const VOICE_REPLY_MS = 15 * 60 * 1000;
const REPLY_POLL_MS = 400;
const REC_CONFIRM_MS = 2500;
const CODEX_ECHO_MS = 1500;
const CODEX_SUBMIT_MS = 1500;
export const VOICE_IDLE_LISTEN_MS = 60000;
const REPLY_LOG_MS = 30000;
const TAIL_MAX = 4 * 1024 * 1024;

function defaultReadTail(path, from) {
  const fd = fs.openSync(path, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= from) return { size, text: '' };
    const n = Math.min(size - from, TAIL_MAX);
    const b = Buffer.alloc(n);
    const got = fs.readSync(fd, b, 0, n, from);
    const nl = b.subarray(0, got).lastIndexOf(0x0a);
    if (nl < 0) return { size: got === TAIL_MAX ? from + got : from, text: '' };
    return { size: from + nl + 1, text: b.subarray(0, nl + 1).toString('utf8') };
  } finally { fs.closeSync(fd); }
}

export function voiceEnabled(env = {}, platform = process.platform) {
  if (platform !== 'linux') return false;
  return !/^(0|off|false|no)$/i.test(String(env.TT_VOICE || '').trim());
}

const errFrame = (why, hint) => ({ type: 'voice', op: 'error', why, ...(hint ? { hint } : {}) });
const paneGone = (e) => Boolean(e && e.code === 'pane-gone');
const PANE_GONE_HINT = 'The pane this call was in has closed';
const notStarted = () => Object.assign(new Error('voice-not-started'), { code: 'voice-not-started' });
const NOT_STARTED_WHAT = {
  claude: 'Space went in but no \u25cf REC came up. Is voice on, in tap mode?',
  codex: '/voice went in but its voice strip never came up.',
};

export function createVoiceHub(deps) {
  const {
    ndc, iceStrings, tmuxOut, clientTty, ownerTag, spawn, execFile,
    readFileSync, readdirSync, env = process.env, uid = (process.getuid ? process.getuid() : null),
    home = env.HOME || '', selfPid = process.pid, log = console,
    setTimer = setTimeout, clearTimer = clearTimeout, maxSessions = VOICE_MAX_SESSIONS, connectMs = VOICE_CONNECT_MS,
    rand = Math.random,
    statSize = (p) => fs.statSync(p).size, readTail = defaultReadTail, now = Date.now, replyPollMs = REPLY_POLL_MS,
    readlinkSync = fs.readlinkSync, idleListenMs = VOICE_IDLE_LISTEN_MS,
    agentVersion = createVersionReader({ execFile, statSync: fs.statSync, readlinkSync, env }),
    knownGood = loadKnownGood(),
  } = deps;
  const penv = pulseEnv(env, uid);
  const say = (...a) => { try { log.log('[termtether/voice]', ...a); } catch {} };
  const guard = (fn) => (...a) => { try { return fn(...a); } catch (e) { say('error:', e && e.message); } };

  const pactl = (args) => new Promise((res) => {
    try {
      execFile('pactl', args, { env: penv, timeout: 5000 }, (e, out, err) => res({ ok: !e, out: String(out || ''), err: String(err || (e && e.message) || '') }));
    } catch (e) { res({ ok: false, out: '', err: e.message }); }
  });
  const sleep = (ms) => new Promise((r) => setTimer(r, ms));

  async function ensureServer() {
    if ((await pactl(['info'])).ok) return { ok: true, started: false };
    await new Promise((res) => {
      try { execFile('pulseaudio', ['--daemonize=yes', '--exit-idle-time=30', '--log-target=journal'], { env: penv, timeout: 8000 }, () => res()); }
      catch { res(); }
    });
    for (let i = 0; i < 20; i++) { if ((await pactl(['info'])).ok) return { ok: true, started: true }; await sleep(150); }
    return { ok: false };
  }

  let suspendDisarmed = false;
  let suspendGate = Promise.resolve();
  function disarmSuspend() {
    const run = suspendGate.then(async () => {
      const mods = parseShortModules((await pactl(['list', 'short', 'modules'])).out);
      if (!suspendStillArms(mods)) return;
      for (const idx of suspendModuleIndexes(mods)) await pactl(['unload-module', String(idx)]);
      const left = parseShortModules((await pactl(['list', 'short', 'modules'])).out);
      if (!suspendStillArms(left)) suspendDisarmed = true;
    });
    suspendGate = run.then(() => {}, () => {});
    return run;
  }
  function rearmSuspend() {
    const run = suspendGate.then(async () => {
      if (!suspendDisarmed || sessions || busyPanes.size || live.size) return;
      const mods = parseShortModules((await pactl(['list', 'short', 'modules'])).out);
      for (const idx of suspendModuleIndexes(mods)) {
        if (sessions || busyPanes.size || live.size) return;
        await pactl(['unload-module', String(idx)]);
      }
      if (sessions || busyPanes.size || live.size) return;
      const r = await pactl(['load-module', SUSPEND_MODULE]);
      if (r.ok) suspendDisarmed = false;
    });
    suspendGate = run.then(() => {}, () => {});
    return run;
  }

  function stopKeep(me) {
    if (!me) return;
    if (me.keepTimer) { clearTimer(me.keepTimer); me.keepTimer = null; }
    for (const p of me.keep || []) {
      try { p.kill(); } catch {}
      try { if (p.stdin && !p.stdin.destroyed) p.stdin.end(); } catch {}
    }
    me.keep = [];
  }
  function startKeep(me) {
    stopKeep(me);
    const arm = (spec) => {
      let p = null;
      try { p = spawn('pacat', spec.args, { env: penv, stdio: ['pipe', 'ignore', 'ignore'] }); } catch { return null; }
      if (!p) return null;
      p.sink = spec.sink;
      p.on('error', () => {});
      p.on('exit', (code) => { p.exitCode = code == null ? 0 : code; });
      if (p.stdin) p.stdin.on('error', () => {});
      return p;
    };
    const tick = () => {
      if (!me || me.ended) return;
      const want = keepAwakePlan(me.names, { idle: !!me.boxOwned });
      me.keep = (me.keep || []).filter((p) => p && !p.killed && p.exitCode == null);
      const have = new Set(me.keep.map((p) => p.sink));
      for (const spec of want) {
        if (have.has(spec.sink)) continue;
        const p = arm(spec);
        if (p) me.keep.push(p);
      }
      const chunk = keepAwakeChunk();
      for (const p of me.keep) {
        const w = p.stdin;
        if (!w || w.destroyed || w.writableLength >= 32000) continue;
        try { w.write(chunk); } catch { /* empty */ }
      }
      me.keepTimer = setTimer(tick, KEEP_AWAKE_MS);
      if (me.keepTimer && typeof me.keepTimer.unref === 'function') me.keepTimer.unref();
    };
    tick();
  }

  const live = new Map();
  const moved = new Set();
  let sub = null, sweepTimer = null, sweepSoon = null, sweeping = false;
  const ppidOf = (pid) => { try { const s = parseStat(readFileSync(`/proc/${pid}/stat`, 'utf8')); return s ? s.ppid : NaN; } catch { return NaN; } };
  async function sweep() {
    if (sweeping || !live.size) return;
    sweeping = true;
    try {
      const so = await pactl(['list', 'source-outputs']);
      const si = await pactl(['list', 'sink-inputs']);
      const streams = [...parseStreams(so.out), ...parseStreams(si.out)];
      for (const mv of routeMoves(streams, [...live.values()], ppidOf, moved, selfPid)) {
        const r = await pactl(mv.argv);
        moved.add(mv.key);
        if (r.ok) say('routed', mv.argv.join(' '));
      }
    } finally { sweeping = false; }
  }
  function startRouter() {
    if (!sweepTimer) sweepTimer = setInterval(() => { sweep().catch(() => {}); }, 1000);
    if (sub) return;
    try {
      sub = spawn('pactl', ['subscribe'], { env: penv, stdio: ['ignore', 'pipe', 'ignore'] });
      let buf = '';
      sub.stdout.on('data', (d) => {
        buf += d.toString();
        const lines = buf.split('\n'); buf = lines.pop();
        if (lines.some(streamEvent) && !sweepSoon) sweepSoon = setTimer(() => { sweepSoon = null; sweep().catch(() => {}); }, 30);
      });
      sub.on('exit', () => { sub = null; });
      sub.on('error', () => { sub = null; });
    } catch { sub = null; }
  }
  function stopRouter() {
    if (live.size) return;
    if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
    if (sweepSoon) { clearTimer(sweepSoon); sweepSoon = null; }
    if (sub) { try { sub.kill(); } catch {} sub = null; }
    moved.clear();
  }

  function readProcs() {
    const procs = new Map();
    let ents = [];
    try { ents = readdirSync('/proc'); } catch { return procs; }
    for (const e of ents) {
      if (!/^\d+$/.test(e)) continue;
      try {
        const st = parseStat(readFileSync(`/proc/${e}/stat`, 'utf8'));
        if (!st) continue;
        let argv = [];
        try { argv = readFileSync(`/proc/${e}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch {}
        procs.set(Number(e), { ppid: st.ppid, argv });
      } catch {}
    }
    return procs;
  }

  let sessions = 0;
  const busyPanes = new Set();

  async function pressPlan(paneId, plan, inMode) {
    if (inMode) await tmuxOut(['send-keys', '-t', paneId, '-X', 'cancel']);
    for (const step of plan) {
      if (step.waitMs) await sleep(step.waitMs);
      await tmuxOut(['send-keys', '-t', paneId, ...step.keys]);
    }
  }
  const capture = (paneId) => tmuxOut(['capture-pane', '-p', '-t', paneId]);
  async function waitScreen(paneId, ms, ok) {
    let screen = '';
    for (let t = 0; ; t += 100) {
      try { screen = await capture(paneId); } catch (e) {
        if (paneGone(e)) throw e;
        screen = '';
      }
      if (ok(screen)) return { screen, ok: true };
      if (t >= ms) return { screen, ok: false };
      await sleep(100);
    }
  }
  async function pressCodex(paneId, want, inMode) {
    if (inMode) await tmuxOut(['send-keys', '-t', paneId, '-X', 'cancel']);
    let typed = 'typed';
    if (codexVoiceTyped(await capture(paneId))) typed = 'already typed';
    else {
      await tmuxOut(['send-keys', '-t', paneId, '-l', '/voice']);
      await waitScreen(paneId, CODEX_ECHO_MS, codexVoiceTyped);
    }
    const done = (screen) => voiceShowing('codex', screen) !== want || !codexVoiceTyped(screen);
    for (const outcome of ['submitted', 'submitted on a second Enter']) {
      await sleep(CODEX_ENTER_GAP_MS);
      await tmuxOut(['send-keys', '-t', paneId, 'Enter']);
      if ((await waitScreen(paneId, CODEX_SUBMIT_MS, done)).ok) return `${typed}, ${outcome}`;
    }
    say('keys codex', want ? 'stop' : 'start', 'in', paneId + ':', `${typed}, NOT submitted`);
    throw notStarted();
  }
  const paneKeys = new Map();
  function onPane(paneId, fn) {
    const run = (paneKeys.get(paneId) || Promise.resolve()).then(fn);
    const tail = run.catch(() => {});
    paneKeys.set(paneId, tail);
    tail.then(() => { if (paneKeys.get(paneId) === tail) paneKeys.delete(paneId); });
    return run;
  }
  function toggleIfShowing(paneId, agent, want, plan, inMode = false) {
    return onPane(paneId, async () => {
      const screen = await capture(paneId);
      if (voiceShowing(agent, screen) !== want) { say(want ? 'voice already off in' : 'voice already on in', paneId, '- no keys'); return false; }
      if (agent === 'codex') { say('keys', agent, want ? 'stop' : 'start', 'in', paneId + ':', await pressCodex(paneId, want, inMode)); return true; }
      await pressPlan(paneId, plan, inMode);
      return true;
    });
  }

  async function parkPane(names) {
    if (!names) return;
    const [srcs, sinks, so, si] = await Promise.all([
      pactl(['list', 'short', 'sources']), pactl(['list', 'short', 'sinks']), pactl(['list', 'source-outputs']), pactl(['list', 'sink-inputs']),
    ]);
    const streams = [...parseStreams(so.out), ...parseStreams(si.out)];
    const moves = parkMoves(streams, names, parseShortDevices(srcs.out), parseShortDevices(sinks.out), selfPid);
    if (moves.length && !hasIdle(parseShortModules((await pactl(['list', 'short', 'modules'])).out))) for (const argv of idlePlan()) await pactl(argv);
    for (const argv of moves) {
      const r = await pactl(argv);
      if (r.ok) say('parked', argv.join(' '));
    }
  }

  const listDevices = async () => {
    const [srcs, sinks] = await Promise.all([pactl(['list', 'short', 'sources']), pactl(['list', 'short', 'sinks'])]);
    return [parseShortDevices(srcs.out), parseShortDevices(sinks.out)];
  };

  let desktop = false;
  async function releaseIdle(tries = IDLE_RELEASE_TRIES) {
    if (!desktop || sessions || busyPanes.size || live.size) return;
    const [[sources, sinks], so, si] = await Promise.all([listDevices(), pactl(['list', 'source-outputs']), pactl(['list', 'sink-inputs'])]);
    if (sessions || busyPanes.size || live.size) return;
    if (idleInUse([...parseStreams(so.out), ...parseStreams(si.out)], sources, sinks, selfPid)) {
      if (tries > 1) setTimer(() => { releaseIdle(tries - 1).catch(() => {}); }, IDLE_RELEASE_RETRY_MS);
      return;
    }
    for (const idx of idleModules(parseShortModules((await pactl(['list', 'short', 'modules'])).out))) {
      if (sessions || busyPanes.size) return;
      const r = await pactl(['unload-module', String(idx)]);
      if (r.ok) say('unloaded the idle sink (desktop audio server)');
    }
  }

  function forPeer({ sub: currentSub = () => '', ice: peerIce = null } = {}) {
    let s = null;
    let closed = false;

    async function start(f, send) {
      if (s) { send(errFrame('busy', 'Voice is already on for this window')); return; }
      if (sessions >= maxSessions) { send(errFrame('box-busy', 'Too many voice sessions on this box')); return; }
      sessions++;
      s = { state: 'starting', send, paneId: '', agent: '', names: null, timers: [], vpc: null, track: null, feed: null, back: null, ogg: null, opened: false, ended: false, dropTimer: null,
        menu: f.menu === true, rec: f.rec !== false, opts: { say: !!f.say, auto: !!f.auto, pauseMs: clampPauseMs(f.pauseMs) },
        q: Promise.resolve(), agentPid: 0, vad: null, reply: null };
      const me = s;
      const fail = (why, hint) => { send(errFrame(why, hint)); teardown(me, why, { quiet: true }); };
      try {
        const tty = clientTty(f.cid, ownerTag(currentSub()));
        if (!tty) return fail('no-pane', 'Could not find the pane this window is showing');
        let head;
        try { head = await clientOutWith(tmuxOut, tty, '#{pane_id}\t#{pane_pid}\t#{pane_in_mode}'); }
        catch (e) { say('no pane for', tty + ':', e.message); return fail('no-pane', 'Could not find the pane this window is showing'); }
        const [paneId, panePidS, inModeS] = String(head).trim().split('\t');
        if (me.ended) return;
        const panePid = Number(panePidS);
        if (!paneIdOk(paneId) || !Number.isInteger(panePid) || panePid <= 1) return fail('no-pane', 'Could not find the pane this window is showing');
        if (busyPanes.has(paneId)) return fail('pane-busy', 'Voice is already on in this pane from another window');
        me.paneId = paneId; busyPanes.add(paneId);
        const procs = readProcs();
        const found = findAgent(panePid, procs);
        if (!found) return fail('no-agent', 'Start claude or codex in this pane first');
        me.agent = found.agent; me.agentPid = found.pid;
        me.version = await agentVersion(found.pid, (procs.get(found.pid) || {}).argv || []).catch(() => '');
        if (me.ended) return;
        const vc = versionCheck(me.agent, me.version, knownGood.table);
        me.versionWarn = vc.warn;
        if (vc.warn) say(vc.warn, knownGood.problem ? `(known-good table: ${knownGood.problem})` : '');
        const sec = audioSection(f.sdp);
        if (!sec || sec.pcmuPt < 0) return fail('bad-offer', 'The phone offered no usable audio');
        const srv = await ensureServer();
        if (!srv.ok) return fail('no-audio', 'This box has no audio server: run `termtether doctor` for the voice packages');
        if (me.ended) return;
        const names = deviceNames(paneId);
        me.names = names;
        let mods = parseShortModules((await pactl(['list', 'short', 'modules'])).out);
        if (!hasDevices(mods, names)) {
          for (const argv of loadPlan(names, paneId)) {
            const r = await pactl(argv);
            if (!r.ok) return fail('no-audio', 'Could not create the pane\'s virtual mic: ' + r.err.trim().slice(0, 120));
          }
        }
        if (!hasIdle(mods)) for (const argv of idlePlan()) await pactl(argv);
        const owned = srv.started || boxOwnedServer(...await listDevices());
        desktop = !owned;
        if (owned) {
          await pactl(['set-default-sink', IDLE_SINK]);
          await pactl(['set-default-source', `${IDLE_SINK}.monitor`]);
          try { await disarmSuspend(); } catch { /* empty */ }
        }
        me.boxOwned = owned;
        for (const argv of unsuspendPlan(names, { idle: owned })) await pactl(argv);
        if (me.ended) return;
        startKeep(me);
        mods = null;
        const ice = Array.isArray(peerIce) ? peerIce : await iceStrings();
        if (me.ended) return;

        me.ogg = createOggOpusWriter();
        me.feed = spawn('paplay', ['-d', names.feed, '--latency-msec=60', '--client-name=termtether-voice', '--stream-name=phone-mic'], { env: penv, stdio: ['pipe', 'ignore', 'ignore'] });
        me.feed.on('error', () => {});
        me.feed.on('exit', () => abnormal(me, 'audio-ended', 'The box stopped playing the phone audio'));
        me.feed.stdin.on('error', () => {});
        me.feed.stdin.write(me.ogg.header());

        const ssrc = (Math.floor(rand() * 0xfffffffe) + 1) >>> 0;
        const vpc = new ndc.PeerConnection('voice', { iceServers: ice });
        me.vpc = vpc;
        vpc.onDataChannel(guard((dc) => { try { dc.close(); } catch {} }));
        vpc.onStateChange(guard((st) => {
          if (st === 'connected') { clearTimer(me.dropTimer); me.dropTimer = null; return; }
          if (st === 'disconnected' && !me.dropTimer) { me.dropTimer = setTimer(() => abnormal(me, 'transport', 'The audio connection dropped'), VOICE_DISCONNECT_MS); me.timers.push(me.dropTimer); return; }
          if (st === 'failed' || st === 'closed') abnormal(me, 'transport', 'The audio connection dropped');
        }));
        const a = new ndc.Audio(sec.mid, 'SendRecv');
        a.addOpusCodec(sec.opusPt);
        a.addAudioCodec(sec.pcmuPt, 'PCMU/8000');
        a.addSSRC(ssrc, 'termtether', 'tt-voice', 'tt-voice-speaker');
        const track = vpc.addTrack(a);
        me.track = track;
        let lastSeq = -1;
        track.onMessage(guard((buf) => {
          const p = parseRtp(buf);
          if (!p || p.pt !== sec.opusPt || me.ended) return;
          if (lastSeq >= 0 && ((p.seq - lastSeq) & 0xffff) >= 0x8000) return;
          lastSeq = p.seq;
          if (!me.opened) onMedia(me, inModeS === '1');
          const page = me.ogg.packet(p.payload);
          const w = me.feed && me.feed.stdin;
          if (page && w && !w.destroyed && w.writableLength < FEED_HIGH) w.write(page);
        }));
        track.onOpen(guard(() => onMedia(me, inModeS === '1')));

        if (me.agent === 'codex') {
          const rtp = createRtpSender({ pt: sec.pcmuPt, ssrc, samples: 160, rand });
          const framer = createPcmuFramer();
          me.back = spawn('parec', ['-d', `${names.spk}.monitor`, '--raw', '--format=s16le', '--rate=8000', '--channels=1', '--latency-msec=40', '--client-name=termtether-voice', '--stream-name=pane-speaker'], { env: penv, stdio: ['ignore', 'pipe', 'ignore'] });
          me.back.on('error', () => {});
          me.back.on('exit', () => abnormal(me, 'audio-ended', 'The box stopped reading the pane\'s speaker'));
          me.back.stdout.on('data', guard((chunk) => {
            if (!me.opened || me.ended) return;
            for (const fr of framer.push(chunk)) { try { track.sendMessageBinary(rtp.packet(fr)); } catch { return; } }
          }));
        }

        const cands = [];
        let answer = null;
        const gathered = new Promise((res) => {
          const t = setTimer(res, GATHER_MS); me.timers.push(t);
          vpc.onGatheringStateChange(guard((g) => { if (g === 'complete') res(); }));
        });
        vpc.onLocalDescription(guard((sdp, type) => { if (type === 'answer') answer = sdp; }));
        vpc.onLocalCandidate(guard((c, mid) => cands.push({ candidate: c, mid })));
        vpc.setRemoteDescription(f.sdp, 'offer');
        for (const c of f.candidates) { try { vpc.addRemoteCandidate(c.candidate, c.mid || sec.mid); } catch {} }
        await gathered;
        if (me.ended) return;
        if (!answer) { try { const d = vpc.localDescription(); if (d && d.type === 'answer' && d.sdp) answer = d.sdp; } catch {} }
        if (!answer) return fail('bad-offer', 'The box could not answer the phone\'s audio offer');
        me.timers.push(setTimer(() => { if (!me.opened) { send(errFrame('connect-timeout', 'The audio connection did not come up')); teardown(me, 'connect-timeout', { quiet: true }); } }, connectMs));
        send({ type: 'voice', op: 'answer', sdp: answer, candidates: cands });
      } catch (e) {
        say('start failed:', e && e.message);
        fail('error', 'Voice could not start on the box');
      }
    }

    function onMedia(me, inMode) {
      if (me.opened || me.ended) return;
      me.opened = true; me.state = 'live';
      live.set(me.paneId, { panePid: 0, names: me.names });
      tmuxOut(['display-message', '-t', me.paneId, '-p', '#{pane_pid}']).then((o) => {
        const pid = Number(String(o).trim());
        if (live.has(me.paneId) && Number.isInteger(pid) && pid > 1) live.get(me.paneId).panePid = pid;
        startRouter();
        return sweep();
      }).catch(() => {}).then(() => {
        if (me.ended) return null;
        if (me.menu && me.agent === 'claude') return inMode ? tmuxOut(['send-keys', '-t', me.paneId, '-X', 'cancel']) : null;
        return toggleIfShowing(me.paneId, me.agent, false, triggerPlan(me.agent), inMode).then(async () => {
          if (me.agent === 'claude' && !(await waitShowing(me, true, REC_CONFIRM_MS)) && !me.ended) throw notStarted();
        });
      }).then(() => {
        if (me.ended) return;
        let hint = '';
        if (me.agent === 'claude') { try { hint = claudeVoiceHint(readFileSync(`${home}/.claude/settings.json`, 'utf8')); } catch { hint = claudeVoiceHint(''); } }
        hint = [hint, me.versionWarn].filter(Boolean).join(' ');
        me.send({ type: 'voice', op: 'live', agent: me.agent, ...(me.version ? { version: me.version } : {}), ...(me.menu ? { menu: true } : {}), ...(hint ? { hint } : {}) });
        say('live', me.agent, me.paneId);
        if (me.agent === 'codex') { me.codexUp = true; watchCodex(me); }
        if (me.menu && me.agent === 'claude' && me.rec) queueRec(me, { on: true });
      }).catch((e) => {
        say('start keys failed in', me.paneId + ':', e && e.message);
        if (e && e.code === 'voice-not-started') {
          const hint = `${agentName(me.agent, me.version)}: voice did not start. ${NOT_STARTED_WHAT[me.agent] || ''}`.trim();
          say(hint);
          abnormal(me, 'voice-not-started', hint);
          return;
        }
        abnormal(me, paneGone(e) ? 'pane-gone' : 'tmux', paneGone(e) ? PANE_GONE_HINT : 'Voice could not press the agent\'s voice key');
      });
    }

    async function stop(send) {
      const me = s;
      if (!me) { send({ type: 'voice', op: 'ended', why: 'idle' }); return; }
      if (me.state === 'stopping' || me.ended) return;
      const wasLive = me.opened;
      me.state = 'stopping';
      stopVad(me); stopReply(me);
      const how = me.menu && me.agent === 'claude' ? 'cancel' : 'stop';
      if (wasLive) { try { await me.q; await toggleIfShowing(me.paneId, me.agent, true, endPlan(me.agent, how)); } catch (e) { say('stop keys failed in', me.paneId + ':', e && e.message); } }
      me.timers.push(setTimer(() => teardown(me, 'stopped'), wasLive ? (STOP_GRACE_MS[me.agent] || 800) : 0));
    }

    function abnormal(me, why, hint) {
      if (!me || me.ended) return;
      if (!closed && hint) { try { me.send(errFrame(why, hint)); } catch {} }
      const wasLive = me.opened, paneId = me.paneId, agent = me.agent, arming = me.arming;
      teardown(me, why, { quiet: true });
      if (!wasLive) return;
      if (arming) cancelWhenShowing(paneId, agent).catch((e) => say('cancel failed in', paneId + ':', e && e.message));
      else toggleIfShowing(paneId, agent, true, endPlan(agent, 'cancel')).catch((e) => say('cancel failed in', paneId + ':', e && e.message));
    }
    async function cancelWhenShowing(paneId, agent) {
      for (let t = 0; t <= REC_CONFIRM_MS; t += 100) {
        if (voiceShowing(agent, await capture(paneId))) { await toggleIfShowing(paneId, agent, true, endPlan(agent, 'cancel')); return; }
        await sleep(100);
      }
    }


    function rec(f, send) {
      const me = s;
      if (!me || !me.opened || me.ended || me.state !== 'live') { send({ type: 'voice', op: 'rec', on: false, why: 'not-live' }); return; }
      me.opts = { say: f.say, auto: f.auto, pauseMs: clampPauseMs(f.pauseMs == null ? me.opts.pauseMs : f.pauseMs) };
      queueRec(me, { on: f.on });
    }
    function queueRec(me, job) {
      me.q = me.q.then(() => doRec(me, job)).catch((e) => {
        say('rec failed:', e && e.message);
        me.arming = false;
        if (paneGone(e)) abnormal(me, 'pane-gone', PANE_GONE_HINT);
        else if (!me.ended) me.send({ type: 'voice', op: 'rec', on: false, why: 'tmux' });
      });
    }
    async function waitShowing(me, want, ms) {
      for (let t = 0; t <= ms; t += 100) {
        if (me.ended) return false;
        if (voiceShowing(me.agent, await capture(me.paneId)) === want) return true;
        await sleep(100);
      }
      return false;
    }
    async function doRec(me, { on, auto = false, idle = false }) {
      if (me.ended || me.state !== 'live') return;
      if (me.agent !== 'claude') { me.send({ type: 'voice', op: 'rec', on }); return; }
      if (idle) {
        stopVad(me);
        await toggleIfShowing(me.paneId, 'claude', true, endPlan('claude', 'cancel'));
        if (!me.ended) me.send({ type: 'voice', op: 'rec', on: false, why: 'idle' });
        return;
      }
      if (on) {
        stopReply(me);
        me.arming = true;
        me.arming = await toggleIfShowing(me.paneId, 'claude', false, triggerPlan('claude'));
        const ok = await waitShowing(me, true, REC_CONFIRM_MS);
        me.arming = false;
        if (me.ended || me.state !== 'live') return;
        me.send({ type: 'voice', op: 'rec', on: ok, ...(ok ? {} : { why: 'not-listening' }) });
        if (ok && me.opts.auto) startVad(me);
        return;
      }
      stopVad(me);
      const mark = me.opts.say ? locateTranscript(me) : null;
      const sent = await toggleIfShowing(me.paneId, 'claude', true, endPlan('claude', 'stop'));
      if (me.ended) return;
      me.send({ type: 'voice', op: 'rec', on: false, sent, ...(auto ? { auto: true } : {}) });
      if (sent && mark) startReply(me, mark);
      else if (sent && me.opts.say) me.send({ type: 'voice', op: 'reply', ok: false, why: 'no-transcript' });
    }

    function startVad(me) {
      stopVad(me);
      if (!me.names) return;
      const vad = createVad({ pauseMs: me.opts.pauseMs });
      let p = null;
      try {
        p = spawn('parec', ['-d', `${me.names.feed}.monitor`, '--raw', '--format=s16le', `--rate=${VAD_RATE}`, '--channels=1', '--latency-msec=40', '--client-name=termtether-voice', '--stream-name=pause-detector'], { env: penv, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch { return; }
      me.vad = p;
      const idleT = setTimer(() => { if (me.vad === p && !vad.heard()) { stopVad(me); queueRec(me, { idle: true }); say('auto-send: nothing heard, stopped listening'); } }, idleListenMs);
      me.timers.push(idleT);
      p.on('error', () => {});
      p.on('exit', () => { if (me.vad === p) me.vad = null; });
      p.stdout.on('data', guard((chunk) => {
        if (me.vad !== p || me.ended) return;
        for (const ev of vad.push(chunk)) {
          if (ev === 'speech') me.send({ type: 'voice', op: 'heard' });
          if (ev === 'pause') { stopVad(me); queueRec(me, { on: false, auto: true }); say('auto-send after', vad.pauseMs, 'ms pause'); }
        }
      }));
    }
    function stopVad(me) {
      const p = me.vad;
      me.vad = null;
      if (p) { try { p.kill(); } catch {} }
    }

    function locateTranscript(me) {
      let env = '';
      try { env = readFileSync(`/proc/${me.agentPid}/environ`, 'utf8'); } catch {}
      let cwd = '';
      try { cwd = String(readlinkSync(`/proc/${me.agentPid}/cwd`)); } catch {}
      const dir = claudeDir(env, home, cwd);
      const pids = [me.agentPid];
      for (const [pid, p] of readProcs()) if (p.ppid === me.agentPid) pids.push(pid);
      for (const pid of pids) {
        let sess = null;
        try { sess = parseSessionFile(readFileSync(`${dir}/sessions/${pid}.json`, 'utf8')); } catch {}
        if (!sess) continue;
        const mark = { dir, sessPath: `${dir}/sessions/${pid}.json`, sessionId: sess.sessionId, path: '', size: 0 };
        findTranscript(mark);
        return mark;
      }
      return null;
    }
    function findTranscript(mark) {
      let projs = [];
      try { projs = readdirSync(`${mark.dir}/projects`); } catch { return; }
      for (const d of projs) {
        const p = `${mark.dir}/projects/${d}/${mark.sessionId}.jsonl`;
        try { mark.size = statSize(p); mark.path = p; return; } catch {}
      }
    }

    function startReply(me, mark) {
      stopReply(me);
      const r = { mark, off: mark.size, t0: now(), tracker: createTurnTracker(), split: createLineSplitter(), timer: null, done: false, logged: -Infinity };
      me.reply = r;
      const finish = (f) => { if (r.done) return; r.done = true; stopReply(me); if (!me.ended) me.send({ type: 'voice', op: 'reply', ...f }); };
      const poll = () => {
        if (!mark.path) { findTranscript(mark); r.off = 0; }
        if (mark.path) {
          const t = readTail(mark.path, r.off);
          if (t.size < r.off) return { ok: false, why: 'rewritten' };
          r.off = t.size; r.tracker.feed(r.split(t.text));
        }
        const st = r.tracker.state();
        let status = '';
        if (st.submitted && st.endTurn && !st.ended) { try { status = (parseSessionFile(readFileSync(mark.sessPath, 'utf8')) || {}).status || ''; } catch {} }
        if (st.ended || (st.endTurn && status === 'idle')) {
          const text = me.opts.say ? speakable(st.text) : '';
          return { ok: true, ...(text ? { text } : {}) };
        }
        r.submitted = st.submitted;
        return null;
      };
      const tick = () => {
        if (r.done || me.ended || me.reply !== r) return;
        let out = null;
        try { out = poll(); } catch (e) {
          const t = now();
          if (t - r.logged >= REPLY_LOG_MS) { r.logged = t; say('reply watch:', e && e.message); }
        }
        if (out) { finish(out); return; }
        const age = now() - r.t0;
        if (!r.submitted && age > VOICE_SUBMIT_MS) { finish({ ok: false, why: 'not-sent' }); return; }
        if (age > VOICE_REPLY_MS) { finish({ ok: false, why: 'timeout' }); return; }
        r.timer = setTimer(tick, replyPollMs);
      };
      r.timer = setTimer(tick, replyPollMs);
    }
    function stopReply(me) {
      const r = me.reply;
      me.reply = null;
      if (r) { r.done = true; clearTimer(r.timer); }
    }

    function watchCodex(me) {
      const tick = async () => {
        if (!me || me.ended || me.state !== 'live') return;
        let screen = '';
        try { screen = await capture(me.paneId); } catch (e) {
          if (paneGone(e)) { abnormal(me, 'pane-gone', PANE_GONE_HINT); return; }
          screen = '';
        }
        if (!me || me.ended || me.state !== 'live') return;
        if (voiceShowing('codex', screen)) {
          me.codexUp = true; me.codexRearm = false;
          me.codexTimer = setTimer(tick, CODEX_WATCH_MS);
          if (me.codexTimer && typeof me.codexTimer.unref === 'function') me.codexTimer.unref();
          return;
        }
        if (me.codexRearm) {
          if (now() - me.codexRearmAt > CODEX_RESTART_MS) { abnormal(me, 'device-closed', CODEX_DEVICE_AGAIN); return; }
          me.codexTimer = setTimer(tick, CODEX_WATCH_MS);
          if (me.codexTimer && typeof me.codexTimer.unref === 'function') me.codexTimer.unref();
          return;
        }
        if (me.codexUp && codexVoiceFailed(screen)) {
          if (!me.codexRevived) {
            me.codexRevived = true; me.codexUp = false; me.codexRearm = true; me.codexRearmAt = now();
            for (const argv of unsuspendPlan(me.names, { idle: !!me.boxOwned })) await pactl(argv);
            if (me.ended || me.state !== 'live') return;
            try { await toggleIfShowing(me.paneId, 'codex', false, triggerPlan('codex')); } catch { /* empty */ }
            if (!me.ended && me.state === 'live') { try { me.send({ type: 'voice', op: 'live', agent: 'codex', hint: CODEX_DEVICE_HINT }); } catch {} }
          } else {
            abnormal(me, 'device-closed', CODEX_DEVICE_AGAIN);
            return;
          }
        }
        if (!me.ended && me.state === 'live') {
          me.codexTimer = setTimer(tick, CODEX_WATCH_MS);
          if (me.codexTimer && typeof me.codexTimer.unref === 'function') me.codexTimer.unref();
        }
      };
      me.codexTimer = setTimer(tick, CODEX_WATCH_MS);
      if (me.codexTimer && typeof me.codexTimer.unref === 'function') me.codexTimer.unref();
    }
    function stopWatch(me) {
      if (me && me.codexTimer) { clearTimer(me.codexTimer); me.codexTimer = null; }
    }

    function teardown(me, why, { quiet = false } = {}) {
      if (!me || me.ended) return;
      me.ended = true; me.state = 'ended';
      stopKeep(me); stopWatch(me);
      if (s === me) s = null;
      sessions = Math.max(0, sessions - 1);
      for (const t of me.timers) clearTimer(t);
      stopVad(me); stopReply(me);
      if (me.paneId) { busyPanes.delete(me.paneId); live.delete(me.paneId); stopRouter(); }
      try { if (me.track) me.track.close(); } catch {}
      try { if (me.vpc) me.vpc.close(); } catch {}
      try { if (me.feed) { const tail = me.ogg && me.ogg.end(); if (tail) me.feed.stdin.end(tail); else me.feed.stdin.end(); } } catch {}
      try { if (me.back) me.back.kill(); } catch {}
      const names = me.names, paneId = me.paneId;
      if (names) {
        parkPane(names).catch(() => {});
        setTimer(() => {
          const finish = () => {
            if (sessions || busyPanes.size || live.size) return;
            return rearmSuspend();
          };
          if (busyPanes.has(paneId)) { finish(); return; }
          parkPane(names).then(() => pactl(['list', 'short', 'modules'])).then(async (r) => {
            if (busyPanes.has(paneId)) return;
            for (const idx of paneModules(parseShortModules(r.out), names)) await pactl(['unload-module', String(idx)]);
            await releaseIdle();
          }).catch(() => {}).then(finish);
        }, 2000);
      }
      if (!quiet && !closed) { try { me.send({ type: 'voice', op: 'ended', why }); } catch {} }
      say('ended', why, paneId || '-');
    }

    return {
      handle(m, send) {
        if (!m || m.type !== 'voice') return false;
        if (closed) return true;
        const f = parseVoiceFrame(m);
        if (!f) { send(errFrame('bad-frame')); return true; }
        if (f.op === 'offer') start(f, send).catch(() => {});
        else if (f.op === 'rec') rec(f, send);
        else stop(send).catch(() => {});
        return true;
      },
      close() {
        if (closed) return;
        closed = true;
        if (s) abnormal(s, 'peer-closed');
      },
      active: () => !!s,
    };
  }

  return { forPeer, sessions: () => sessions };
}
