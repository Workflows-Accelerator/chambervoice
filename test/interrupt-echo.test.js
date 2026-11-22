/**
 * One Stop is one generation bump and one `interrupted` record (§4.5).
 *
 * The tripwire: the adapters used to emit `interrupted` from `interrupt()`, and
 * `service/server.ts`'s `handleInterrupt` also bumped and enqueued. With a real
 * adapter one Stop was +2 and two records. The fake adapter in
 * `test/helpers/inprocess.js` never emitted, so the integration test could not
 * see it.
 *
 * This file drives the real `openai.ts` adapter through a stubbed socket, so
 * the assertion is about the shipped adapter, not a stand-in. (Gemini and
 * composed follow the same rule; OpenAI is the one whose socket seam the
 * adapter already exposes.)
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { loadSource } from './helpers/load.js';
import { bootService, pcm, tick } from './helpers/inprocess.js';
import { loadServerModule } from './helpers/build-service-server.js';

const { createOpenAIRealtimeProvider } = await loadSource('service/providers/openai.ts');
// The same singleton the service bundle binds: one entry, one module graph.
const { announcements } = await loadServerModule();

const MODEL = 'gpt-4o-realtime-preview';

const CONFIG = {
  provider: 'openai-realtime',
  apiKey: 'test-key',
  model: MODEL,
  instructions: '',
  tools: [],
  turnDetection: { mode: 'server' },
};

/** The slice of `ws.WebSocket` the adapter uses, with a scripted handshake. */
function fakeSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.sent = [];
  socket.send = (data) => socket.sent.push(JSON.parse(data));
  socket.close = (code, reason) => {
    socket.readyState = 3;
    socket.emit('close', code ?? 1000, reason ?? '');
  };
  socket.off = (event, listener) => socket.removeListener(event, listener);
  setImmediate(() => {
    socket.emit('open');
    socket.emit('message', JSON.stringify({ type: 'session.created', session: { model: MODEL } }));
    socket.emit('message', JSON.stringify({ type: 'session.updated', session: {} }));
  });
  return socket;
}

async function bootWithRealAdapter() {
  let socket = null;
  const service = await bootService({
    config: { provider: 'openai-realtime', model: MODEL, voice: null },
    createProvider: () =>
      createOpenAIRealtimeProvider(CONFIG, {
        // Created inside `connect()`, after the adapter has attached its
        // handlers, so the scripted handshake cannot race the listener setup.
        createSocket: () => {
          socket = fakeSocket();
          return socket;
        },
      }),
  });
  await service.request({
    method: 'POST',
    path: '/control',
    body: {
      v: 2,
      action: 'attach',
      payload: {
        panelId: 'panel-a',
        appVersion: '2.0.0',
        directory: null,
        scope: { mode: 'session', sessionId: null, directory: null },
        scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
      },
    },
  });
  const connected = await service.request({
    method: 'POST',
    path: '/control',
    // No window here, and the announcements below name no project: the fixture
    // states the one boundary that covers them, instead of relying on a
    // project-less wildcard the service no longer grants.
    body: {
      v: 2,
      action: 'connect',
      payload: { scope: { mode: 'workspace', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
    },
  });
  assert.equal(connected.status, 200, `the real adapter connected: ${connected.text}`);
  await tick(4);
  return { service, socket };
}

function interruptedRecords(service) {
  return service.server.events.filter((entry) => entry.event.type === 'interrupted');
}

/** A response in flight and audible: `assistantSpeaking` becomes true. */
function startAudibleResponse(socket) {
  socket.emit('message', JSON.stringify({ type: 'response.created', response: { id: 'resp-1' } }));
  socket.emit(
    'message',
    JSON.stringify({
      type: 'response.output_audio.delta',
      response_id: 'resp-1',
      item_id: 'item-1',
      delta: pcm(64),
    })
  );
}

function announcementFrames(socket) {
  return socket.sent.filter(
    (frame) => frame.type === 'conversation.item.create' && frame.item?.role === 'assistant'
  );
}

describe('a control-initiated interrupt is echoed by the service only', () => {
  test('one Stop through the real handleInterrupt is +1 and one interrupted', async () => {
    const { service, socket } = await bootWithRealAdapter();
    assert.equal(service.server.call.generation, 1);

    // A response in flight, so the adapter has something to cancel.
    socket.emit('message', JSON.stringify({ type: 'response.created', response: { id: 'resp-1' } }));
    await tick(2);

    const stopped = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'interrupt', payload: { reason: 'operator' } },
    });
    await tick(2);

    assert.equal(stopped.status, 200);
    assert.equal(service.server.call.generation, 2, 'one Stop is exactly one bump');
    assert.equal(interruptedRecords(service).length, 1, 'one Stop is exactly one interrupted');
    assert.equal(interruptedRecords(service)[0].event.gen, 2);
  });

  test('a provider-initiated interruption still emits and still bumps exactly once', async () => {
    const { service, socket } = await bootWithRealAdapter();

    // Server VAD with audio already produced: the adapter owns this echo.
    socket.emit(
      'message',
      JSON.stringify({
        type: 'response.output_audio.delta',
        response_id: 'resp-1',
        item_id: 'item-1',
        delta: pcm(64),
      })
    );
    socket.emit('message', JSON.stringify({ type: 'input_audio_buffer.speech_started', item_id: 'item-1' }));
    await tick(4);

    assert.equal(service.server.call.generation, 2, 'the provider-initiated interruption bumped once');
    assert.equal(interruptedRecords(service).length, 1);
    assert.equal(interruptedRecords(service)[0].event.source, 'provider');
  });
});

/**
 * B1. The `assistantSpeaking` flag that gates the announcer (`isBusy`) is
 * cleared by the service's transcript listener, not by `handleInterrupt`: the
 * clear belongs to the provider that actually ended the turn, because on Gemini
 * the model keeps generating after a Stop. A cancelled OpenAI response never
 * reaches `response.done`, so `openai.ts interrupt()` has to seal it with a
 * final assistant transcript — the same mechanism Gemini's `endOpenTurns()` and
 * composed's `sealAssistantTranscript()` use. The fake adapter cannot see this,
 * which is why this file drives the real one.
 */
describe('a control Stop clears the flag the announcer reads (M1)', () => {
  test('assistantSpeaking is false after a Stop through the real handleInterrupt', async () => {
    const { service, socket } = await bootWithRealAdapter();
    startAudibleResponse(socket);
    await tick(4);
    assert.equal(service.server.assistantSpeaking, true, 'audio in flight marks the model as speaking');

    const stopped = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'interrupt', payload: { reason: 'operator' } },
    });
    await tick(2);

    assert.equal(stopped.status, 200);
    assert.equal(
      service.server.assistantSpeaking,
      false,
      'the cancelled turn never completes, so nothing else clears this'
    );
    assert.equal(interruptedRecords(service)[0]?.event.turnId, 'resp-1', 'Stop stamps active OpenAI turnId before clearing');

    // A second Stop while idle must not re-attribute the already-cancelled turn.
    await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'interrupt', payload: { reason: 'operator' } },
    });
    await tick(2);
    assert.equal(interruptedRecords(service)[1]?.event.turnId, null, 'subsequent idle Stop carries turnId: null');
  });

  test('a queued announcement is still spoken after a control Stop', async () => {
    const { service, socket } = await bootWithRealAdapter();
    startAudibleResponse(socket);
    await tick(4);
    await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'interrupt', payload: { reason: 'operator' } },
    });
    await tick(2);

    const before = announcementFrames(socket).length;
    try {
      // `question` has no coalescing hold, so an unbound-by-busy announcer
      // speaks it from `offer` itself.
      announcements.offer({
        sessionId: 'm1-announcement',
        directory: null,
        kind: 'question',
        label: 'parser work',
        detail: null,
        text: 'The parser needs you.',
      });
      await tick(4);

      assert.equal(announcements.pendingCount(), 0, 'the line was spoken, not left queued');
      const spoken = announcementFrames(socket);
      assert.equal(spoken.length, before + 1, 'the announcement reached the wire');
      assert.equal(spoken.at(-1).item.content[0].text, 'The parser needs you.');
    } finally {
      announcements.clear();
    }
  });
});

/**
 * B1, the provider half. Moving the clear out of `handleInterrupt` is only safe
 * if the adapter that really cancels the turn seals it, so this drives
 * `openai.ts interrupt()` directly and watches the adapter's own events. The
 * seal carries no text: the partials were already streamed, and a final that
 * repeated them would double the line on a surface that appends.
 */
describe('the adapter that cancels a turn seals it (B1)', () => {
  test('openai interrupt() emits one empty final transcript for the cancelled turn', async () => {
    let socket = null;
    const provider = createOpenAIRealtimeProvider(CONFIG, {
      createSocket: () => {
        socket = fakeSocket();
        return socket;
      },
    });
    const finals = [];
    provider.on('transcript', (event) => {
      if (event.role === 'assistant' && event.final) finals.push(event);
    });

    await provider.connect();
    await tick(4);
    startAudibleResponse(socket);
    await tick(2);

    provider.interrupt('operator');
    await tick(2);

    assert.equal(finals.length, 1, 'a cancelled turn is sealed exactly once');
    assert.equal(finals[0].turnId, 'resp-1', 'the seal names the cancelled turn');
    assert.equal(finals[0].text, '', 'the seal carries no text');

    // A second Stop on the same dead turn must not seal twice.
    provider.interrupt('operator');
    await tick(2);
    assert.equal(finals.length, 1, 'a repeated Stop does not seal twice');

    await provider.close('done');
  });
});
