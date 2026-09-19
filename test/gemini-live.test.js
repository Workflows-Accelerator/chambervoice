import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { GeminiLiveSession } from '../service/main.js';

describe('Gemini Live Protocol & Framing', () => {
  let mockWss;
  let mockPort = 33999;
  let lastReceivedSetup = null;
  let lastReceivedRealtimeInput = null;
  let lastReceivedToolResponse = null;
  let lastReceivedClientContent = null;
  let activeMockSocket = null;

  before(async () => {
    mockWss = new WebSocketServer({ port: mockPort });
    mockWss.on('connection', (ws) => {
      activeMockSocket = ws;
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.setup) {
            lastReceivedSetup = msg.setup;
          }
          if (msg.realtimeInput) {
            lastReceivedRealtimeInput = msg.realtimeInput;
          }
          if (msg.toolResponse) {
            lastReceivedToolResponse = msg.toolResponse;
          }
          if (msg.clientContent) {
            lastReceivedClientContent = msg.clientContent;
          }
        } catch {}
      });
    });
  });

  after(async () => {
    if (mockWss) {
      for (const client of mockWss.clients) {
        client.terminate();
      }
      await new Promise((r) => mockWss.close(r));
    }
  });

  test('Setup handshake contains Gemini 3.8 flash live, voice, and tools', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      model: 'models/gemini-3.8-flash-live',
      voice: 'Aoede',
      apiHost: `127.0.0.1:${mockPort}`,
    });

    session.connect();

    // Wait for connection and setup message
    for (let i = 0; i < 20; i++) {
      if (lastReceivedSetup) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(lastReceivedSetup, 'Setup message should have been received by mock server');
    assert.equal(lastReceivedSetup.model, 'models/gemini-3.8-flash-live');
    assert.equal(lastReceivedSetup.generationConfig?.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName, 'Aoede');

    const tools = lastReceivedSetup.tools?.[0]?.functionDeclarations;
    assert.ok(Array.isArray(tools), 'Function declarations must be present');
    const toolNames = tools.map((t) => t.name);
    assert.ok(toolNames.includes('start_task_worktree'));
    assert.ok(toolNames.includes('list_active_sessions'));
    assert.ok(toolNames.includes('teleport_to_session'));
    assert.ok(toolNames.includes('send_session_message'));
    assert.ok(toolNames.includes('approve_permission'));

    session.disconnect();
  });

  test('sendRealtimeAudio frames 16kHz PCM chunks correctly', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      apiHost: `127.0.0.1:${mockPort}`,
    });
    session.connect();

    for (let i = 0; i < 20; i++) {
      if (session.getConnected()) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const testChunk = Buffer.from('pcm-audio-test-data').toString('base64');
    session.sendRealtimeAudio(testChunk);

    for (let i = 0; i < 20; i++) {
      if (lastReceivedRealtimeInput) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(lastReceivedRealtimeInput);
    assert.equal(lastReceivedRealtimeInput.mediaChunks[0].mimeType, 'audio/pcm;rate=16000');
    assert.equal(lastReceivedRealtimeInput.mediaChunks[0].data, testChunk);

    session.disconnect();
  });

  test('sendToolResponse formats toolResponse payload correctly', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      apiHost: `127.0.0.1:${mockPort}`,
    });
    session.connect();

    for (let i = 0; i < 20; i++) {
      if (session.getConnected()) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    session.sendToolResponse('call-987', { status: 'success', sessionId: 'ses-123' });

    for (let i = 0; i < 20; i++) {
      if (lastReceivedToolResponse) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(lastReceivedToolResponse);
    assert.equal(lastReceivedToolResponse.functionResponses[0].id, 'call-987');
    assert.equal(lastReceivedToolResponse.functionResponses[0].response.output.sessionId, 'ses-123');

    session.disconnect();
  });

  test('sendProactivePrompt injects conversational prompt with turnComplete: true', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      apiHost: `127.0.0.1:${mockPort}`,
    });
    session.connect();

    for (let i = 0; i < 20; i++) {
      if (session.getConnected()) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const alertPrompt = '[ALERT: Agent in worktree feat-x needs permission to run tests.]';
    session.sendProactivePrompt(alertPrompt);

    for (let i = 0; i < 20; i++) {
      if (lastReceivedClientContent) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(lastReceivedClientContent);
    assert.equal(lastReceivedClientContent.turnComplete, true);
    assert.equal(lastReceivedClientContent.turns[0].parts[0].text, alertPrompt);

    session.disconnect();
  });

  test('Emits audioChunk and transcript events when mock Gemini replies', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      apiHost: `127.0.0.1:${mockPort}`,
    });

    let receivedAudio = null;
    let receivedTranscript = null;

    session.on('audioChunk', (chunk) => {
      receivedAudio = chunk;
    });
    session.on('transcript', (evt) => {
      receivedTranscript = evt;
    });

    session.connect();

    for (let i = 0; i < 20; i++) {
      if (session.getConnected() && activeMockSocket) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // Mock Gemini sending serverContent with 24kHz audio and text transcript
    const mockReply = {
      serverContent: {
        modelTurn: {
          parts: [
            { text: 'I am starting that worktree now.' },
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from('mock-24k-pcm').toString('base64') } },
          ],
        },
        turnComplete: true,
      },
    };

    activeMockSocket.send(JSON.stringify(mockReply));

    for (let i = 0; i < 20; i++) {
      if (receivedAudio && receivedTranscript) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(receivedAudio, 'Should have received audio chunk');
    assert.ok(receivedTranscript, 'Should have received transcript');
    assert.equal(receivedTranscript.text, 'I am starting that worktree now.');
    assert.equal(receivedTranscript.role, 'model');

    session.disconnect();
  });
});
