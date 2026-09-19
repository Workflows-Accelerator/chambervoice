import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ChamberVoiceServer, GeminiLiveSession } from '../service/main.js';

describe('ChamberVoice Companion Service', () => {
  let server;
  let testPort = 33888;
  const testToken = 'test-secret-token-12345';

  before(async () => {
    const config = {
      port: testPort,
      token: testToken,
      geminiApiKey: null,
      model: 'models/gemini-3.8-flash-live',
      voice: 'Puck',
      systemPromptContext: '',
    };
    server = new ChamberVoiceServer(config);
    const geminiSession = new GeminiLiveSession({
      apiKey: '',
      model: config.model,
      voice: config.voice,
    });
    server.setGeminiSession(geminiSession);
    testPort = await server.start();
  });

  after(async () => {
    if (server) {
      await server.stop();
    }
  });

  test('GET /health returns 401 when unauthenticated', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/health`);
    assert.equal(res.status, 401);
  });

  test('GET /health returns 200 with Bearer token', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/health`, {
      headers: {
        Authorization: `Bearer ${testToken}`,
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'chambervoice-live');
  });

  test('POST /audio/input accepts PCM base64 data', async () => {
    const fakePcm = Buffer.alloc(320).toString('base64'); // 10ms of 16kHz 16-bit
    const res = await fetch(`http://127.0.0.1:${testPort}/audio/input`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${testToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pcmBase64: fakePcm }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
  });

  test('POST /control accepts config and updates in-memory options', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/control`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${testToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'config',
        payload: {
          model: 'models/gemini-3.8-flash-live',
          voice: 'Aoede',
          apiKey: 'test-key-override',
        },
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.config.voice, 'Aoede');
    assert.equal(body.config.hasKey, true);
  });

  test('GET /status reports server details', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/status`, {
      headers: {
        Authorization: `Bearer ${testToken}`,
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.voice, 'Aoede');
    assert.equal(body.hasApiKey, true);
  });
});
