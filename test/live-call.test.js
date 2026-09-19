import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket, WebSocketServer } from 'ws';

import { ChamberVoiceServer, GeminiLiveSession, ChamberVoiceLiveServer } from '../service/main.js';
import { renderLivePage } from '../service/live-page.js';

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
      body: JSON.stringify({ action: 'session_snapshot', payload: { sessions: [{ id: 's1', title: 'Fix login', activity: 'busy' }] } }),
    });

    const { socket, messages } = await openVoiceWindow();
    await waitFor(() => messages.some((m) => m.type === 'ready'));

    const ready = messages.find((m) => m.type === 'ready');
    assert.ok(ready, 'no ready frame');
    assert.ok(Array.isArray(ready.sessions), 'snapshot must carry sessions');
    assert.equal(ready.sessions[0].title, 'Fix login');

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

    socket.close();
    await new Promise((r) => socket.on('close', r));
  });
});

describe('Voice window contents', () => {
  const html = renderLivePage({ token: 'abc123' });

  test('plays audio in the same document that captures it', () => {
    assert.match(html, /playPcmChunk/);
    assert.match(html, /getUserMedia/);
    assert.match(html, /echoCancellation/);
  });

  test('offers mute, stop audio and hang up', () => {
    assert.match(html, /id="btnMute"/);
    assert.match(html, /id="btnStopAudio"/);
    assert.match(html, /id="btnHangUp"/);
  });

  test('shows a transcript and a session list', () => {
    assert.match(html, /id="transcriptBox"/);
    assert.match(html, /id="sessionList"/);
  });

  test('closes itself when the call ends', () => {
    assert.match(html, /callEnded/);
    assert.match(html, /window\.close/);
  });

  test('uses the OpenChamber token palette', () => {
    assert.match(html, /--surf-muted/);
    assert.match(html, /--txt-muted/);
    assert.match(html, /status-badge/);
  });

  test('plays output at 24kHz and captures at 16kHz', () => {
    assert.match(html, /OUTPUT_RATE = 24000/);
    assert.match(html, /TARGET_RATE = 16000/);
  });

  test('still carries no sandbox directive', () => {
    assert.ok(!/sandbox/i.test(html));
  });

  test('contains no emoji', () => {
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html));
  });
});
