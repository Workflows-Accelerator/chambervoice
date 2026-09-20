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

  test('Setup handshake carries the requested model, voice, and tools', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      // A real non-default model, taken from the pricing schedule. The fixture
      // used to be 'models/gemini-3.8-flash-live', which does not exist.
      model: 'models/gemini-3.1-flash-live-preview',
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
    // The requested model must reach the wire unchanged. The old normalizer
    // rewrote any id containing "3.8" to the default, so this assertion passed
    // only because the bogus fixture happened to be rewritten into the real
    // default - it proved nothing about pass-through.
    assert.equal(lastReceivedSetup.model, 'models/gemini-3.1-flash-live-preview');
    assert.equal(lastReceivedSetup.generationConfig?.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName, 'Aoede');

    const tools = lastReceivedSetup.tools?.[0]?.functionDeclarations;
    assert.ok(Array.isArray(tools), 'Function declarations must be present');
    const toolNames = tools.map((t) => t.name);
    assert.ok(toolNames.includes('start_task_worktree'));
    assert.ok(toolNames.includes('list_active_sessions'));
    assert.ok(toolNames.includes('teleport_to_session'));
    assert.ok(toolNames.includes('send_session_message'));
    assert.ok(toolNames.includes('approve_permission'));
    assert.ok(toolNames.includes('deny_permission'));
    assert.ok(toolNames.includes('set_session_auto_accept'));
    assert.ok(toolNames.includes('get_session_auto_accept'));
    assert.ok(toolNames.includes('get_session_details'));
    assert.ok(toolNames.includes('answer_session_question'));
    assert.ok(toolNames.includes('get_pending_question'));

    // Validate that all array parameters include items schema so Gemini Live protocol doesn't disconnect with 1007
    for (const tool of tools) {
      for (const [propName, propDef] of Object.entries(tool.parameters?.properties || {})) {
        if (propDef.type === 'array') {
          assert.ok(propDef.items, `Tool ${tool.name} property ${propName} has type array but is missing items schema`);
        }
      }
    }

    session.disconnect();
  });

  test('Setup handshake includes thinkingConfig when thinkingEnabled is true', async () => {
    lastReceivedSetup = null;
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      model: 'models/gemini-3.8-live',
      voice: 'Puck',
      apiHost: `127.0.0.1:${mockPort}`,
      thinkingEnabled: true,
      thinkingBudget: 2048,
    });

    session.connect();

    for (let i = 0; i < 20; i++) {
      if (lastReceivedSetup) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(lastReceivedSetup, 'Setup message should have been received');
    assert.deepEqual(lastReceivedSetup.generationConfig?.thinkingConfig, { thinkingBudget: 2048 });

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
    assert.equal(lastReceivedRealtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
    assert.equal(lastReceivedRealtimeInput.audio.data, testChunk);

    session.disconnect();
  });

  test('Setup message is sent before connected event so buffered audio cannot precede setup', async () => {
    const receivedFrames = [];
    const customServer = new WebSocketServer({ port: 0 });
    const customPort = customServer.address().port;
    customServer.on('connection', (ws) => {
      ws.on('message', (raw) => {
        receivedFrames.push(JSON.parse(raw.toString()));
      });
    });

    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      apiHost: `127.0.0.1:${customPort}`,
    });

    session.on('connected', () => {
      session.sendRealtimeAudio('immediate-chunk');
    });

    session.connect();

    for (let i = 0; i < 20; i++) {
      if (receivedFrames.length >= 2) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(receivedFrames.length >= 2);
    assert.ok(receivedFrames[0].setup, 'First frame MUST be setup message');
    assert.ok(receivedFrames[1].realtimeInput, 'Second frame can be realtime audio');

    session.disconnect();
    await new Promise((r) => customServer.close(r));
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

  test('sendProactivePrompt queues while model is speaking and sends on turnComplete', async () => {
    lastReceivedClientContent = null;
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      apiHost: `127.0.0.1:${mockPort}`,
    });
    session.connect();

    for (let i = 0; i < 20; i++) {
      if (session.getConnected()) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // Mock Gemini starts speaking
    activeMockSocket.send(JSON.stringify({
      serverContent: {
        modelTurn: {
          parts: [{ text: 'Hello, I am speaking...' }],
        },
      },
    }));

    await new Promise((r) => setTimeout(r, 50));

    // Try sending proactive prompt while speaking
    const alertPrompt = '[ALERT: Question ready]';
    session.sendProactivePrompt(alertPrompt);

    // Give it a moment: clientContent must NOT have been sent yet!
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(lastReceivedClientContent, null, 'Must NOT interrupt model speech');

    // Mock Gemini completes the turn
    activeMockSocket.send(JSON.stringify({
      serverContent: {
        turnComplete: true,
      },
    }));

    // Wait for the quiet buffer (300ms) to elapse and queued alert to send
    for (let i = 0; i < 20; i++) {
      if (lastReceivedClientContent) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(lastReceivedClientContent, 'Queued prompt should be dispatched after turnComplete');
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

  test('Emits usage and cost events when mock Gemini sends usageMetadata', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      model: 'models/gemini-3.8-live',
      apiHost: `127.0.0.1:${mockPort}`,
    });

    let receivedUsage = null;
    let receivedCost = null;

    session.on('usage', (evt) => {
      receivedUsage = evt;
    });
    session.on('cost', (evt) => {
      receivedCost = evt;
    });

    session.connect();

    for (let i = 0; i < 20; i++) {
      if (session.getConnected() && activeMockSocket) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const mockUsagePayload = {
      serverContent: {
        modelTurn: {
          parts: [{ text: 'Here is your update.' }],
        },
        turnComplete: true,
      },
      usageMetadata: {
        promptTokenCount: 1200,
        candidatesTokenCount: 350,
        thoughtsTokenCount: 50,
        totalTokenCount: 1550,
        promptTokensDetails: [
          { modality: 'TEXT', tokenCount: 200 },
          { modality: 'AUDIO', tokenCount: 1000 },
        ],
        candidatesTokensDetails: [
          { modality: 'TEXT', tokenCount: 50 },
          { modality: 'AUDIO', tokenCount: 300 },
        ],
      },
    };

    activeMockSocket.send(JSON.stringify(mockUsagePayload));

    for (let i = 0; i < 20; i++) {
      if (receivedUsage && receivedCost) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(receivedUsage, 'Should have received usage event');
    assert.equal(receivedUsage.promptTokens, 1200);
    assert.equal(receivedUsage.candidatesTokens, 350);
    assert.equal(receivedUsage.thoughtsTokens, 50);
    assert.equal(receivedUsage.totalTokens, 1550);
    assert.equal(receivedUsage.promptTokensDetails?.length, 2);
    assert.equal(receivedUsage.candidatesTokensDetails?.length, 2);

    assert.ok(receivedCost, 'Should have received cost event');
    assert.ok(receivedCost.totalCost > 0);
    assert.ok(receivedCost.formatted?.total);

    // Verify session getters
    const cumulativeUsage = session.getUsage();
    assert.equal(cumulativeUsage.promptTokens, 1200);
    assert.equal(cumulativeUsage.candidatesTokens, 350);

    const liveCost = session.getCost();
    assert.ok(liveCost.totalCost > 0);

    session.disconnect();
  });

  test('Parses usageMetadata nested inside serverContent', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      apiHost: `127.0.0.1:${mockPort}`,
    });

    let receivedUsage = null;
    session.on('usage', (evt) => {
      receivedUsage = evt;
    });

    session.connect();

    for (let i = 0; i < 20; i++) {
      if (session.getConnected() && activeMockSocket) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const mockNestedPayload = {
      serverContent: {
        modelTurn: {
          parts: [{ text: 'Nested usage test' }],
        },
        usageMetadata: {
          promptTokenCount: 500,
          responseTokenCount: 120,
          totalTokenCount: 620,
        },
      },
    };

    activeMockSocket.send(JSON.stringify(mockNestedPayload));

    for (let i = 0; i < 20; i++) {
      if (receivedUsage) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(receivedUsage, 'Should receive usage from nested serverContent.usageMetadata');
    assert.equal(receivedUsage.promptTokens, 500);
    assert.equal(receivedUsage.candidatesTokens, 120);

    session.disconnect();
  });

  test('Parses snake_case usage_metadata frames from Gemini', async () => {
    const session = new GeminiLiveSession({
      apiKey: 'test-key-mock',
      apiHost: `127.0.0.1:${mockPort}`,
    });

    let receivedUsage = null;
    session.on('usage', (evt) => {
      receivedUsage = evt;
    });

    session.connect();

    for (let i = 0; i < 20; i++) {
      if (session.getConnected() && activeMockSocket) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const mockSnakePayload = {
      serverContent: {
        modelTurn: {
          parts: [{ text: 'Snake case test' }],
        },
      },
      usage_metadata: {
        prompt_token_count: 650,
        candidates_token_count: 180,
        total_token_count: 830,
      },
    };

    activeMockSocket.send(JSON.stringify(mockSnakePayload));

    for (let i = 0; i < 20; i++) {
      if (receivedUsage) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(receivedUsage, 'Should receive usage from usage_metadata');
    assert.equal(receivedUsage.promptTokens, 650);
    assert.equal(receivedUsage.candidatesTokens, 180);
    assert.equal(receivedUsage.totalTokens, 830);

    session.disconnect();
  });
});
