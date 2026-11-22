/**
 * B1: a control Stop clears `assistantSpeaking` only where the provider really
 * kills the turn.
 *
 * Gemini Live has no client interrupt frame: after an operator Stop the model
 * keeps generating. The service used to clear the flag in `handleInterrupt` for
 * every provider, so the announcer believed nobody was talking and wrote a line
 * into a live turn (measured 182-209 ms after the Stop). This file drives the
 * real `gemini.ts` adapter through the real `handleInterrupt` over a real local
 * socket: after the Stop the flag must stay true until the model's own
 * `turnComplete` arrives, and a queued announcement must not reach the socket
 * while the model is speaking.
 *
 * The adapter opens its own `ws` socket from `CHAMBERVOICE_GEMINI_API_HOST`, so
 * the test runs a loopback `WebSocketServer` (the bare `127.0.0.1:port` form is
 * the one that may downgrade to `ws:`) and pushes frames from it.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { WebSocketServer } from 'ws';

import { loadSource } from './helpers/load.js';
import { bootService, pcm, tick } from './helpers/inprocess.js';
import { loadServerModule } from './helpers/build-service-server.js';

const { createProvider } = await loadSource('service/providers/registry.ts');
const { announcements } = await loadServerModule();

const MODEL = 'models/gemini-3.8-live';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function bootGemini() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const { port } = server.address();
  /** The sockets the adapter opened, in order. */
  const clients = [];
  server.on('connection', (socket) => {
    socket.sent = [];
    socket.on('message', (data) => {
      try {
        socket.sent.push(JSON.parse(data.toString()));
      } catch {
        // The adapter only writes JSON; anything else is not this test's business.
      }
    });
    clients.push(socket);
    socket.send(JSON.stringify({ setupComplete: {} }));
  });

  const previousHost = process.env.CHAMBERVOICE_GEMINI_API_HOST;
  process.env.CHAMBERVOICE_GEMINI_API_HOST = `127.0.0.1:${port}`;
  const restore = async () => {
    if (previousHost === undefined) delete process.env.CHAMBERVOICE_GEMINI_API_HOST;
    else process.env.CHAMBERVOICE_GEMINI_API_HOST = previousHost;
    for (const client of clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  };

  try {
    const service = await bootService({
      config: { provider: 'gemini-live', model: MODEL, voice: null },
      createProvider: (providerId, config, deps) => createProvider(providerId, config, deps),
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
      // No window here, and the announcement names no project: the fixture
      // states the one boundary that covers it, not a project-less wildcard.
      body: {
        v: 2,
        action: 'connect',
        payload: { scope: { mode: 'workspace', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
    });
    assert.equal(connected.status, 200, `the real adapter connected: ${connected.text}`);
    for (let i = 0; i < 200 && clients.length === 0; i += 1) await tick(1);
    assert.equal(clients.length, 1, 'the adapter opened one socket');
    await tick(4);

    const stop = () =>
      service.request({
        method: 'POST',
        path: '/control',
        body: { v: 2, action: 'interrupt', payload: { reason: 'operator' } },
      });
    const disconnect = () =>
      service.request({ method: 'POST', path: '/control', body: { v: 2, action: 'disconnect', payload: {} } });

    return { service, socket: clients[0], sockets: clients, stop, disconnect, restore };
  } catch (error) {
    await restore();
    throw error;
  }
}

/** One model part with audio: this is what sets `assistantSpeaking`. */
function speakAudio(socket, samples = 64) {
  socket.send(
    JSON.stringify({
      serverContent: {
        modelTurn: {
          parts: [{ inlineData: { data: pcm(samples), mimeType: 'audio/pcm;rate=24000' } }],
        },
      },
    }),
  );
}

/** Frames the adapter wrote that ask the model to say something. */
function announcementFrames(socket) {
  return socket.sent.filter((frame) => frame.clientContent && frame.clientContent.turns?.[0]?.role === 'model');
}

async function assistantSeals(service) {
  await tick(2);
  return service.server.events.filter(
    (entry) => entry.event.type === 'transcript' && entry.event.role === 'assistant' && entry.event.final === true,
  );
}

describe('a Gemini Stop does not claim the model went quiet (B1)', () => {
  test('assistantSpeaking stays true after a Stop while the model resumes', async () => {
    const { service, socket, stop, disconnect, restore } = await bootGemini();
    try {
      speakAudio(socket);
      await tick(4);
      assert.equal(service.server.assistantSpeaking, true, 'audio in flight marks the model as speaking');

      const stopped = await stop();
      await tick(4);

      assert.equal(stopped.status, 200);
      assert.equal(service.server.call.generation, 2, 'the Stop is echoed once');
      assert.equal(
        service.server.assistantSpeaking,
        true,
        'Gemini keeps generating: the flag must not be cleared by the Stop',
      );
      assert.equal((await assistantSeals(service)).length, 0, 'the Stop did not seal the model turn');

      socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      await tick(4);
      assert.equal(service.server.assistantSpeaking, false, 'the real turnComplete clears it');
      assert.equal((await assistantSeals(service)).length, 1, 'the real turnComplete seals the turn once');

      await disconnect();
    } finally {
      await restore();
    }
  });

  test('a stopped Gemini turn keeps its id; the next turn gets a new one', async () => {
    const { service, socket, stop, disconnect, restore } = await bootGemini();
    try {
      const turnIds = () =>
        service.server.events
          .filter((entry) => entry.event.type === 'audio')
          .map((entry) => entry.event.turnId);

      speakAudio(socket);
      await tick(4);
      const stopped = await stop();
      await tick(4);
      assert.equal(stopped.status, 200);
      const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted.length, 1);
      assert.equal(interrupted[0].event.turnId, 'model-1', 'Stop stamps the active Gemini turn id');

      // The model keeps generating after the control Stop: its tail is still
      // emitted, under the stopped turn's own id.
      speakAudio(socket);
      await tick(4);
      assert.deepEqual(turnIds(), ['model-1', 'model-1'], 'the stopped turn keeps its id');

      socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      await tick(4);
      speakAudio(socket);
      await tick(4);
      assert.deepEqual(turnIds(), ['model-1', 'model-1', 'model-2'], 'the next turn gets a new id');

      await disconnect();
    } finally {
      await restore();
    }
  });

  test('a reply after a socket reconnect is a new turn, not the stopped id', async () => {
    const { service, socket, sockets, stop, disconnect, restore } = await bootGemini();
    try {
      const turnIds = () =>
        service.server.events
          .filter((entry) => entry.event.type === 'audio')
          .map((entry) => entry.event.turnId);

      speakAudio(socket);
      await tick(4);
      assert.deepEqual(turnIds(), ['model-1'], 'the first reply has the first id');

      // A network drop while that turn is still open. The adapter reconnects
      // itself; the panel keeps the same call.
      socket.terminate();
      for (let i = 0; i < 300 && sockets.length < 2; i += 1) await tick(50);
      assert.equal(sockets.length, 2, 'the adapter reconnected');
      await tick(4);

      // An idle Stop right after reconnect must not re-attribute the old turn.
      await stop();
      await tick(4);
      const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted.at(-1)?.event.turnId, null, 'reconnect cleared the previous active turn id');

      speakAudio(sockets[1]);
      await tick(4);
      assert.deepEqual(
        turnIds(),
        ['model-1', 'model-2'],
        'the post-reconnect reply is not labelled as the turn a Stop may have cut',
      );

      await disconnect();
    } finally {
      await restore();
    }
  });

  test('a queued announcement waits for the model instead of cutting into the turn', async () => {
    const { service, socket, stop, disconnect, restore } = await bootGemini();
    announcements.clear();
    try {
      speakAudio(socket);
      await tick(4);
      await stop();
      await tick(4);

      announcements.offer({
        sessionId: 'b1-gemini-announcement',
        directory: null,
        kind: 'question',
        label: 'parser work',
        detail: null,
        text: 'The parser needs you.',
      });
      // Past the 250 ms busy poll: a false flag would have spoken and dispatched.
      await sleep(320);

      assert.equal(announcements.pendingCount(), 1, 'the line is queued, not spoken into the live turn');
      assert.equal(announcementFrames(socket).length, 0, 'nothing reached the model mid-turn');

      socket.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      await sleep(340);

      assert.equal(announcements.pendingCount(), 0, 'the line is spoken once the turn really ended');
      const frames = announcementFrames(socket);
      assert.equal(frames.length, 1, 'the announcement reached the socket after turnComplete');
      assert.equal(frames[0].clientContent.turns[0].parts[0].text, 'The parser needs you.');

      await disconnect();
    } finally {
      announcements.clear();
      await restore();
    }
  });
});
