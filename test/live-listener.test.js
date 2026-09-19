import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { ChamberVoiceServer, GeminiLiveSession, ChamberVoiceLiveServer } from '../service/main.js';

/**
 * Regression tests for a voice listener that failed to take its port.
 *
 * The listener object exists whether or not the bind succeeded. When the bind
 * failed, the panel still minted a link and the browser showed a proxy error
 * ("Bad Gateway") because nothing was listening on the other side.
 */
describe('Voice listener port handling', () => {
  test('reports it is not listening before start', () => {
    const live = new ChamberVoiceLiveServer({ port: 0, host: '127.0.0.1', onAudioChunk: () => {} });
    assert.equal(live.isListening(), false);
    assert.equal(live.getBoundPort(), null);
  });

  test('reports it is listening once the port is held', async () => {
    const live = new ChamberVoiceLiveServer({ port: 0, host: '127.0.0.1', onAudioChunk: () => {} });
    const port = await live.start();
    assert.equal(live.isListening(), true);
    assert.equal(live.getBoundPort(), port);
    await live.stop();
  });

  test('stops reporting itself as listening after it is closed', async () => {
    const live = new ChamberVoiceLiveServer({ port: 0, host: '127.0.0.1', onAudioChunk: () => {} });
    await live.start();
    await live.stop();
    assert.equal(live.isListening(), false);
  });

  test('a taken port leaves the listener down rather than half-alive', async () => {
    const blocker = http.createServer(() => {});
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const taken = blocker.address().port;

    const live = new ChamberVoiceLiveServer({ port: taken, host: '127.0.0.1', onAudioChunk: () => {} });
    await assert.rejects(() => live.start(), /EADDRINUSE/);
    assert.equal(live.isListening(), false);

    await live.stop();
    await new Promise((resolve) => blocker.close(resolve));
  });

  test('retry takes the port once it is released', async () => {
    const blocker = http.createServer(() => {});
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const taken = blocker.address().port;

    const live = new ChamberVoiceLiveServer({ port: taken, host: '127.0.0.1', onAudioChunk: () => {} });
    const started = live.startWithRetry({ attempts: 6, delayMs: 120 });

    // Free the port the way a restarting predecessor would.
    setTimeout(() => blocker.close(), 200);

    const port = await started;
    assert.equal(port, taken);
    assert.equal(live.isListening(), true);

    await live.stop();
  });

  test('retry gives up rather than hanging when the port never frees', async () => {
    const blocker = http.createServer(() => {});
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const taken = blocker.address().port;

    const live = new ChamberVoiceLiveServer({ port: taken, host: '127.0.0.1', onAudioChunk: () => {} });
    await assert.rejects(() => live.startWithRetry({ attempts: 2, delayMs: 50 }), /EADDRINUSE/);
    assert.equal(live.isListening(), false);

    await live.stop();
    await new Promise((resolve) => blocker.close(resolve));
  });
});

describe('Minting a voice link when the listener is down', () => {
  let server;
  let config;
  let live;
  let blocker;

  before(async () => {
    blocker = http.createServer(() => {});
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const taken = blocker.address().port;

    config = {
      port: 0,
      token: '',
      geminiApiKey: null,
      model: 'models/gemini-3.8-live',
      voice: 'Puck',
      systemPromptContext: '',
      livePort: taken,
      livePublicOrigin: 'https://voice.example.test',
    };

    server = new ChamberVoiceServer(config);
    server.setGeminiSession(new GeminiLiveSession({ apiKey: '', model: config.model }));
    config.port = await server.start();

    live = new ChamberVoiceLiveServer({ port: taken, host: '127.0.0.1', onAudioChunk: () => {} });
    await live.start().catch(() => {});
    server.setLiveServer(live);
  });

  after(async () => {
    if (live) await live.stop();
    if (server) await server.stop();
    if (blocker) await new Promise((resolve) => blocker.close(resolve));
  });

  test('refuses to hand out a link that would load nothing', async () => {
    const res = await fetch(`http://127.0.0.1:${config.port}/control`, {
      method: 'POST',
      body: JSON.stringify({ action: 'live_session' }),
    });

    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.reason, 'listener-down');
    assert.equal(body.livePort, config.livePort);
    assert.ok(!body.url, 'a dead listener must not produce a URL');
  });

  test('status reports the listener as down', async () => {
    const res = await fetch(`http://127.0.0.1:${config.port}/status`);
    const body = await res.json();
    assert.equal(body.liveListening, false);
  });
});
