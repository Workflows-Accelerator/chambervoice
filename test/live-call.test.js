import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket, WebSocketServer } from 'ws';

import { ChamberVoiceServer, GeminiLiveSession, ChamberVoiceLiveServer } from '../service/main.js';
import { renderLivePage } from '../service/main.js';
import { liveSurface } from './helpers/live-surface.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Regression tests for the faults reported from a real call:
 * playback continuing after Disconnect, the voice window having no controls,
 * and the two surfaces disagreeing about state.
 */
describe('Live call behaviour', () => {
  let fakeGemini;
  let geminiPort;
  let server;
  let liveServer;
  let livePort;
  let session;
  let config;

  const openVoiceWindow = async () => {
    const { token } = liveServer.mintSessionPath();
    await fetch(`http://127.0.0.1:${livePort}/live?token=${token}`);
    const socket = new WebSocket(`ws://127.0.0.1:${livePort}/live/ws?token=${token}`);
    const messages = [];
    socket.on('message', (raw) => {
      try {
        messages.push(JSON.parse(raw.toString('utf8')));
      } catch {
        // non-JSON frames are not part of this protocol
      }
    });
    await new Promise((resolve, reject) => {
      socket.on('open', resolve);
      socket.on('error', reject);
    });
    return { socket, messages };
  };

  const waitFor = async (predicate, timeoutMs = 2500) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 15));
    }
    return false;
  };

  before(async () => {
    fakeGemini = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((resolve) => fakeGemini.on('listening', resolve));
    geminiPort = fakeGemini.address().port;
    fakeGemini.on('connection', (socket) => {
      socket.on('message', () => {});
    });

    config = {
      port: 0,
      token: '',
      geminiApiKey: 'test-key',
      model: 'models/gemini-3.8-live',
      voice: 'Puck',
      systemPromptContext: '',
      livePort: 0,
      livePublicOrigin: 'https://voice.example.test',
    };

    session = new GeminiLiveSession({
      apiKey: 'test-key',
      model: config.model,
      apiHost: `127.0.0.1:${geminiPort}`,
      apiProtocol: 'ws',
    });

    server = new ChamberVoiceServer(config);
    server.setGeminiSession(session);
    config.port = await server.start();

    liveServer = new ChamberVoiceLiveServer({
      port: 0,
      host: '127.0.0.1',
      onAudioChunk: (chunk) => server.handleLiveAudioChunk(chunk),
      onLinkChange: (linked) => server.handleLiveLinkChange(linked),
      onControl: (action, payload) => server.handleLiveControl(action, payload),
      buildHello: () => server.buildLiveHello(),
    });
    server.setLiveServer(liveServer);
    livePort = await liveServer.start();
  });

  after(async () => {
    session?.disconnect();
    if (liveServer) await liveServer.stop();
    if (server) await server.stop();
    if (fakeGemini) await new Promise((resolve) => fakeGemini.close(resolve));
  });

  test('the voice window receives a snapshot on connect', async () => {
    await fetch(`http://127.0.0.1:${config.port}/control`, {
      method: 'POST',
      body: JSON.stringify({ action: 'session_snapshot', payload: { sessions: [{ id: 's1', title: 'Fix login', activity: 'idle', createdAt: Date.now() - 7200000, updatedAt: Date.now() - 300000, outcome: 'completed', worktree: 'fix-login' }] } }),
    });

    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    const ready = messages.find((m) => m.type === 'ready');
    assert.ok(ready, 'no ready frame');
    assert.ok(Array.isArray(ready.sessions), 'snapshot must carry sessions');
    assert.equal(ready.sessions[0].title, 'Fix login');

    // The card data voice users ask about: how long idle, when created, and
    // what the last run did. Computed server-side so the page needs no clock.
    assert.equal(ready.sessions[0].idleMs !== null, true, 'idleMs must be present');
    assert.ok(ready.sessions[0].idleMs > 240000, 'idle duration should reflect updatedAt');
    assert.ok(ready.sessions[0].createdAgoMs > 7100000, 'creation age should be computed');
    assert.equal(ready.sessions[0].outcome, 'completed');

    // The tools the agent can act with, for display.
    assert.ok(Array.isArray(ready.tools), 'snapshot must carry the tool list');
    assert.ok(ready.tools.length > 0);

    socket.close();
    await new Promise((r) => socket.on('close', r));
  });

  test('session updates are pushed to a connected voice window', async () => {
    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    await fetch(`http://127.0.0.1:${config.port}/control`, {
      method: 'POST',
      body: JSON.stringify({ action: 'session_snapshot', payload: { sessions: [{ id: 'sNew', title: 'Fresh work', activity: 'running' }] } }),
    });

    const pushed = await waitFor(() => messages.some((m) => m.type === 'sessions'));
    assert.ok(pushed, 'session updates must reach the voice window');

    const update = messages.filter((m) => m.type === 'sessions').pop();
    assert.equal(update.sessions[0].title, 'Fresh work');

    socket.close();
    await new Promise((r) => socket.on('close', r));
  });

  test('Gemini audio is routed to the voice window, not queued for the panel', async () => {
    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    session.emit('audioChunk', 'QUJDRA==');
    const arrived = await waitFor(() => messages.some((m) => m.type === 'audioChunk'));
    assert.ok(arrived, 'voice window received no audio');

    const chunk = messages.find((m) => m.type === 'audioChunk');
    assert.equal(chunk.data, 'QUJDRA==');

    // The panel queue must stay empty while the window owns playback,
    // otherwise the same speech plays twice in two places.
    const events = await fetch(`http://127.0.0.1:${config.port}/audio/events`).then((r) => r.json());
    assert.equal(events.audioChunks.length, 0, 'audio must not also queue for the panel');

    socket.close();
    await new Promise((r) => socket.on('close', r));
  });

  test('audio queues for the panel when no voice window is connected', async () => {
    assert.equal(liveServer.isLinked(), false);
    session.emit('audioChunk', 'WFlaWg==');

    const events = await fetch(`http://127.0.0.1:${config.port}/audio/events`).then((r) => r.json());
    assert.ok(events.audioChunks.includes('WFlaWg=='), 'panel must still receive audio on its own');
  });

  test('transcripts reach the voice window with their turn id', async () => {
    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    session.emit('transcript', { role: 'model', text: 'Hel', timestamp: Date.now(), turnId: 'model-1', final: false });
    session.emit('transcript', { role: 'model', text: 'lo', timestamp: Date.now(), turnId: 'model-1', final: false });

    await waitFor(() => messages.filter((m) => m.type === 'transcript').length >= 2);
    const fragments = messages.filter((m) => m.type === 'transcript');
    assert.equal(fragments[0].data.turnId, 'model-1');
    assert.equal(fragments[1].data.turnId, 'model-1');

    socket.close();
    await new Promise((r) => socket.on('close', r));
  });

  test('disconnect clears queued audio so playback stops at once', async () => {
    session.emit('audioChunk', 'UVFRUQ==');

    await fetch(`http://127.0.0.1:${config.port}/control`, {
      method: 'POST',
      body: JSON.stringify({ action: 'disconnect' }),
    });

    const events = await fetch(`http://127.0.0.1:${config.port}/audio/events`).then((r) => r.json());
    assert.equal(events.audioChunks.length, 0, 'queued speech must be dropped on disconnect');
  });

  test('disconnect tells the voice window to end the call', async () => {
    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    await fetch(`http://127.0.0.1:${config.port}/control`, {
      method: 'POST',
      body: JSON.stringify({ action: 'disconnect' }),
    });

    const ended = await waitFor(() => messages.some((m) => m.type === 'callEnded'));
    assert.ok(ended, 'the window was never told the call ended');

    const closed = await waitFor(() => socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING);
    assert.ok(closed, 'the voice socket must close after the call ends');
  });

  test('hanging up from the voice window ends the call', async () => {
    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    socket.send(JSON.stringify({ type: 'control', action: 'disconnect' }));

    const ended = await waitFor(() => messages.some((m) => m.type === 'callEnded'));
    assert.ok(ended, 'hang up from the window must end the call');
  });

  test('interrupt from the voice window clears pending audio', async () => {
    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    socket.send(JSON.stringify({ type: 'control', action: 'interrupt' }));
    const interrupted = await waitFor(() => messages.some((m) => m.type === 'interrupted'));
    assert.ok(interrupted, 'interrupt was not broadcast back');

    socket.close();
    await new Promise((r) => socket.on('close', r));
  });

  test('mute from the voice window is reported to the panel', async () => {
    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    socket.send(JSON.stringify({ type: 'control', action: 'mute', payload: { muted: true } }));

    const events = await waitFor(async () => true, 50);
    await new Promise((r) => setTimeout(r, 120));
    const payload = await fetch(`http://127.0.0.1:${config.port}/audio/events`).then((r) => r.json());
    const texts = payload.transcripts.map((t) => t.text).join(' ');
    assert.match(texts, /Microphone muted/);
    // The transcript notice alone is just text. The panel indicator follows
    // this flag, so it is what keeps the two surfaces honest with each other.
    assert.equal(payload.micMuted, true, 'the mic state must be reported, not just narrated');

    socket.close();
    await new Promise((r) => socket.on('close', r));
  });
});

describe('Voice window contents', () => {
  // The page is served as markup plus stylesheet plus client bundle, so these
  // assertions look at the whole surface the browser receives.
  const html = liveSurface({ token: 'abc123' });

  test('plays audio in the same document that captures it', () => {
    assert.match(html, /playPcmChunk/);
    assert.match(html, /getUserMedia/);
    assert.match(html, /echoCancellation/);
  });

  test('offers mute, hang up, and stopped-state reset/resume controls', () => {
    assert.match(html, /id="btnMute"/);
    assert.match(html, /id="btnHangUp"/);
    assert.match(html, /id="btnReset"/);
    assert.match(html, /id="btnResume"/);
    // Speaking already interrupts, so the conditional Stop button is gone.
    assert.ok(!/id="btnStopAudio"/.test(html), 'Stop button must be removed');
  });

  test('shows captions and a session list', () => {
    assert.match(html, /id="captions"/);
    assert.match(html, /id="sessionList"/);
  });

  test('closes itself when the call ends', () => {
    assert.match(html, /callEnded/);
    assert.match(html, /window\.close/);
  });

  test('uses the call palette', () => {
    assert.match(html, /--surf-muted/);
    assert.match(html, /--txt-muted/);
    assert.match(html, /pill/);
  });

  test('plays output at 24kHz and captures at 16kHz', () => {
    // Rates are exported constants now; esbuild emits them as 24e3 / 16e3.
    assert.match(html, /OUTPUT_RATE\s*=\s*24e?3?0*/);
    assert.match(html, /TARGET_RATE\s*=\s*16e?3?0*/);
  });

  test('still carries no sandbox directive', () => {
    assert.ok(!/sandbox/i.test(html));
  });

  test('contains no emoji', () => {
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html));
  });

  test('loads capture worklet via /live/worklet.js for mobile Safari', () => {
    assert.match(html, /\/live\/worklet\.js/);
  });

  test('keeps background audio alive via looping silent audio and mediaSession', () => {
    assert.match(html, /playsinline/);
    assert.match(html, /ChamberVoice Call/);
    assert.match(html, /OpenChamber/);
    assert.match(html, /mediaSession/);
  });

  test('auto-resumes audio contexts on visibility and interruptions', () => {
    assert.match(html, /visibilitychange/);
    assert.match(html, /handleVisibility/);
    assert.match(html, /onstatechange/);
  });
});

describe('Voice window session display', () => {
  const page = liveSurface({ token: 'x' });
  // Client logic is checked against its source, not the minified bundle:
  // esbuild rewrites identifiers and literals, so matching bundle text asserts
  // the bundler's output format rather than the program's behaviour.
  const script = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'live', 'main.ts'),
    'utf8',
  );

  test('renders session state, worktree and idle duration', () => {
    assert.match(page, /idleMs/);
    assert.match(page, /worktree/);
    assert.match(page, /needs you/);
  });

  test('highlights blocked sessions', () => {
    assert.match(page, /s-waiting-permission/);
    assert.match(page, /s-waiting-question/);
  });

  test('user speech renders as a user caption', () => {
    assert.match(script, /caption ' \+ cls/);
    assert.match(script, /msg\.data\.role === 'user'/);
  });

  test('mutes by toggling a state class on a circular button', () => {
    // Mute visuals now flow through one helper so standby can reuse them.
    assert.match(script, /function setMuteVisual/);
    assert.match(script, /btnMute\.classList\.toggle\('on', isMuted\)/);
  });

  test('call controls are large enough to hit mid conversation', () => {
    assert.match(page, /\.cbtn \{[\s\S]*?width: 64px; height: 64px;/);
  });

  test('keeps controls clear of the notch and home indicator', () => {
    assert.match(page, /safe-area-inset-bottom/);
    assert.match(page, /safe-area-inset-top/);
  });

  test('the orb is the stage centre piece', () => {
    assert.match(page, /id="orb"/);
    // The orb was reached through a window global; it is a module import now.
    assert.match(script, /createOrb\(/);
  });

  test('retains extensive transcript history and styles tool calls', () => {
    assert.match(page, /captions\.children\.length > 500/);
    assert.match(page, /\.caption\.log\.tool/);
    assert.match(page, /toolCallStart/);
    assert.match(page, /toolCallEnd/);
  });

  test('the page is installable as a standalone app', () => {
    assert.match(page, /manifest\+json/);
    assert.match(page, /apple-mobile-web-app-capable/);
    // The manifest itself is inline data, so verify its payload directly.
    const manifest = JSON.parse(decodeURIComponent(
      page.match(/manifest\+json,([^"]+)/)[1],
    ));
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.orientation, 'portrait');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
  });

  test('renderSessions guards against blinking by updating existing elements in place when structure is unchanged', () => {
    assert.match(script, /lastSessionListSignature/);
    assert.match(script, /structureSig === lastSessionListSignature/);
    assert.match(script, /existingItems\.length === list\.length/);
  });
});
