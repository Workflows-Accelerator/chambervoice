/**
 * The prompt past the service: the frames each real adapter actually writes.
 *
 * `prompt-shipping.test.js` stops at `CallConfig.instructions` — it proves the
 * connect route hands the adapter the prompt. This file goes one link further:
 * the Gemini setup frame is captured from a real loopback socket, and the
 * OpenAI `session.update` from the adapter's own socket seam. A refactor that
 * dropped `config.instructions` from either frame would leave the first file
 * green, so both links are held separately.
 *
 * The Gemini case also reconnects: the adapter re-dials after an unexpected
 * close and must send the same prompt again, not an empty setup frame.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';

import { WebSocketServer } from 'ws';

import { loadSource } from './helpers/load.js';
import { bootService, tick } from './helpers/inprocess.js';
import { loadServerModule } from './helpers/build-service-server.js';

const { createProvider } = await loadSource('service/providers/registry.ts');
const { buildSystemPrompt } = await loadServerModule();

const DIRECTORY = '/workspace/code/demo';
const GEMINI_MODEL = 'models/gemini-3.8-live';
const OPENAI_MODEL = 'gpt-realtime';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 8_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await sleep(25);
  }
  throw new Error('timed out waiting for the adapter socket');
}

async function withGeminiServer(run) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const { port } = server.address();
  const clients = [];
  server.on('connection', (socket) => {
    socket.sent = [];
    socket.on('message', (data) => {
      try {
        socket.sent.push(JSON.parse(data.toString()));
      } catch {
        // The adapter writes JSON only; anything else is not this test's business.
      }
    });
    clients.push(socket);
    socket.send(JSON.stringify({ setupComplete: {} }));
  });

  const previousHost = process.env.CHAMBERVOICE_GEMINI_API_HOST;
  process.env.CHAMBERVOICE_GEMINI_API_HOST = `127.0.0.1:${port}`;
  try {
    return await run(clients);
  } finally {
    if (previousHost === undefined) delete process.env.CHAMBERVOICE_GEMINI_API_HOST;
    else process.env.CHAMBERVOICE_GEMINI_API_HOST = previousHost;
    for (const client of clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

function geminiSetup(socket) {
  const frame = socket.sent.find((entry) => entry && entry.setup);
  assert.ok(frame, 'the adapter sent a setup frame');
  return frame.setup;
}

/**
 * The adapter's socket seam: a WebSocket-shaped object the test drives. This
 * is frame construction and transmission through the adapter, not a vendor
 * connection.
 */
function makeSocket() {
  const listeners = new Map();
  const socket = {
    readyState: 1,
    sent: [],
    closed: false,
    send(data) {
      socket.sent.push(JSON.parse(data));
    },
    close() {
      socket.closed = true;
    },
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(listener);
      return socket;
    },
    off(event, listener) {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter((entry) => entry !== listener),
      );
      return socket;
    },
    emit(event, ...args) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
  return socket;
}

describe('the Gemini setup frame carries the prompt', () => {
  test('the frame on a real socket, and the frame after a reconnect', async () => {
    await withGeminiServer(async (clients) => {
      const prompt = buildSystemPrompt();
      const service = await bootService({
        config: { provider: 'gemini-live', model: GEMINI_MODEL, voice: null },
        createProvider: (providerId, config, deps) => createProvider(providerId, config, deps),
      });

      const connected = await service.request({
        method: 'POST',
        path: '/control',
        body: {
        v: 2,
        action: 'connect',
        payload: { directory: DIRECTORY, scope: { mode: 'project', sessionId: null, directory: DIRECTORY }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
      });
      assert.equal(connected.status, 200, connected.text);

      await waitFor(() => clients.length === 1);
      await waitFor(() => clients[0].sent.some((entry) => entry && entry.setup));
      const first = geminiSetup(clients[0]);
      assert.equal(first.systemInstruction.parts[0].text, prompt, 'the setup frame is the shipped prompt');
      assert.equal(first.systemInstruction.parts[0].text.includes(DIRECTORY), false, 'no workspace path on the wire');

      // An unexpected close re-dials after the adapter's own delay.
      clients[0].close(1011, 'upstream reset');
      await waitFor(() => clients.length === 2);
      await waitFor(() => clients[1].sent.some((entry) => entry && entry.setup));
      const second = geminiSetup(clients[1]);
      assert.equal(second.systemInstruction.parts[0].text, prompt, 'a reconnect re-sends the same prompt');

      const disconnected = await service.request({
        method: 'POST',
        path: '/control',
        body: { v: 2, action: 'disconnect', payload: {} },
      });
      assert.equal(disconnected.status, 200, disconnected.text);
    });
  });
});

describe('the OpenAI setup frame carries the prompt', () => {
  test('the session.update the adapter writes is the shipped prompt', async () => {
    const socket = makeSocket();
    const service = await bootService({
      config: { provider: 'openai-realtime', model: OPENAI_MODEL, voice: null },
      createProvider: (providerId, config, deps) =>
        createProvider(providerId, config, { ...deps, createSocket: () => socket }),
    });

    const pending = service.request({
      method: 'POST',
      path: '/control',
      body: {
        v: 2,
        action: 'connect',
        payload: { directory: DIRECTORY, scope: { mode: 'project', sessionId: null, directory: DIRECTORY }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
    });
    await tick(2);

    // The adapter answers `session.created` with its one `session.update`.
    socket.emit('message', JSON.stringify({ type: 'session.created', session: { model: OPENAI_MODEL } }));
    await tick(2);

    const update = socket.sent.find((frame) => frame.type === 'session.update');
    assert.ok(update, 'the adapter wrote session.update');
    assert.equal(update.session.instructions, buildSystemPrompt());
    assert.equal(update.session.instructions.includes(DIRECTORY), false, 'no workspace path on the wire');

    socket.emit('message', JSON.stringify({ type: 'session.updated', session: {} }));
    const connected = await pending;
    assert.equal(connected.status, 200, connected.text);

    const disconnected = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'disconnect', payload: {} },
    });
    assert.equal(disconnected.status, 200, disconnected.text);
  });
});
