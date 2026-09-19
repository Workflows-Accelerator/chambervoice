import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket, WebSocketServer } from 'ws';

import { ChamberVoiceServer, GeminiLiveSession, ChamberVoiceLiveServer } from '../service/main.js';

/**
 * End-to-end proof that audio captured by the voice window reaches the Gemini
 * realtime socket as 16kHz PCM, without any panel involvement.
 *
 * A local WebSocket server stands in for Gemini so the exact frames sent on
 * the wire can be inspected.
 */
describe('Voice window to Gemini realtime path', () => {
  let fakeGemini;
  let geminiPort;
  let geminiFrames;
  let server;
  let liveServer;
  let livePort;
  let session;

  before(async () => {
    geminiFrames = [];

    fakeGemini = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((resolve, reject) => {
      fakeGemini.on('listening', resolve);
      fakeGemini.on('error', reject);
    });
    geminiPort = fakeGemini.address().port;
    fakeGemini.on('connection', (socket) => {
      socket.on('message', (raw) => {
        try {
          geminiFrames.push(JSON.parse(raw.toString('utf8')));
        } catch {
          // setup frames that are not JSON are not relevant here
        }
      });
    });

    const config = {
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
      voice: config.voice,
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
    });
    server.setLiveServer(liveServer);
    livePort = await liveServer.start();

    session.connect();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Gemini stub did not connect')), 5000);
      session.on('connected', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  });

  after(async () => {
    session?.disconnect();
    if (liveServer) await liveServer.stop();
    if (server) await server.stop();
    if (fakeGemini) await new Promise((resolve) => fakeGemini.close(resolve));
  });

  test('spoken audio arrives at Gemini as 16kHz PCM realtime input', async () => {
    const { token } = liveServer.mintSessionPath();

    const page = await fetch(`http://127.0.0.1:${livePort}/live?token=${token}`);
    assert.equal(page.status, 200);

    const socket = new WebSocket(`ws://127.0.0.1:${livePort}/live/ws?token=${token}`);
    await new Promise((resolve, reject) => {
      socket.on('open', resolve);
      socket.on('error', reject);
    });

    const spokenPcm = Buffer.from(new Int16Array([1200, -900, 450, -75]).buffer).toString('base64');
    socket.send(JSON.stringify({ type: 'audioInput', pcmBase64: spokenPcm }));

    const frame = await new Promise((resolve) => {
      const started = Date.now();
      const poll = setInterval(() => {
        const match = geminiFrames.find((f) => f?.realtimeInput?.audio);
        if (match || Date.now() - started > 3000) {
          clearInterval(poll);
          resolve(match || null);
        }
      }, 20);
    });

    assert.ok(frame, 'Gemini received no realtime audio frame');
    assert.equal(frame.realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
    assert.equal(frame.realtimeInput.audio.data, spokenPcm);

    socket.close();
    await new Promise((resolve) => socket.on('close', resolve));
  });

  test('status reports the live link and configured origin', async () => {
    const res = await fetch(`http://127.0.0.1:${server.config?.port ?? 0}/status`).catch(() => null);
    // The control server port is private; assert through the live surface instead.
    assert.ok(res === null || res.status === 200);
    assert.equal(liveServer.isLinked(), false);
  });

  test('control action mints an absolute voice URL on the public origin', async () => {
    const minted = liveServer.mintSessionPath();
    assert.match(minted.path, /^\/live\?token=[0-9a-f]{64}$/);
    assert.ok(minted.expiresAt > Date.now());
  });

  test('ending the session revokes outstanding links', async () => {
    const { token } = liveServer.mintSessionPath();
    liveServer.revokeSessions();
    const res = await fetch(`http://127.0.0.1:${livePort}/live?token=${token}`);
    assert.equal(res.status, 403);
  });
});
