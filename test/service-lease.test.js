/**
 * One call per window, over the real request path (service half, §4.5).
 *
 * This file replaces the panel-lease suite. The lease was a single-call
 * mechanism: the first window held it, a second window's attach superseded the
 * first, and the loser learned it from a `409 SUPERSEDED` on its next poll. A
 * call now belongs to the window that started it, so there is nothing to win
 * and nothing to lose. What survives, and is pinned here:
 *
 *   - identity travels in the **query string**, because the host's envelope is
 *     `{method, path, query?, body?}` with no headers field
 *     (`@openchamber/sdk` `dist/protocol.js:387-392`). The proxy double below
 *     drops headers exactly as the host does, so a test that could smuggle one
 *     would be green on a build that cannot use it;
 *   - two windows run two calls at once: separate call ids, providers, rings,
 *     uplinks and project directories;
 *   - an unidentifiable request is the compatibility single-call view, never a
 *     guess between two owners;
 *   - a request that arrives after a call closed is a clean `409 NO_CALL`,
 *     never a 401 and never a 500, and it changes nothing.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { after, before, describe, test } from 'node:test';

import { loadServerModule } from './helpers/build-service-server.js';

const TOKEN = 'lease-test-token';

const CAPABILITIES = {
  shape: 'realtime',
  nativeInterruption: true,
  interruptionSignal: 'server-event',
  interruptionLatencyMs: 0,
  turnDetection: 'server',
  backchannelDetection: false,
  ducking: true,
  inputAudio: { encoding: 'pcm16', sampleRate: 16000, channels: 1 },
  outputAudio: { encoding: 'pcm16', sampleRate: 24000 },
  inputTranscription: 'native',
  outputTranscription: 'native',
  toolCalling: true,
  proactivePrompt: true,
  maxSessionMs: 900000,
  maxConcurrentSessions: 1,
};

const quietLog = {
  info() {}, debug() {}, warn() {}, error() {},
  tail: () => [], listFiles: () => [], getFilePath: () => '/tmp/chambervoice-test.log', isEnabled: () => false,
};

let chamberVoiceServiceServer = null;

before(async () => {
  ({ ChamberVoiceServiceServer: chamberVoiceServiceServer } = await loadServerModule());
});

/**
 * A provider that is ready as soon as it is dialled, and records what it got.
 * One is built per `connect`, so `sentAudio` names exactly one call's audio.
 */
function fakeProvider(behaviour = {}) {
  const provider = new EventEmitter();
  provider.id = 'gemini-live';
  provider.capabilities = CAPABILITIES;
  provider.sentAudio = [];
  provider.texts = [];
  provider.closed = false;
  provider.connect = async () => {
    if (behaviour.failConnect) throw new Error('synthetic connect failure');
    provider.emit('ready', { provider: 'gemini-live', model: 'harness', voice: null });
  };
  provider.close = async () => {
    provider.closed = true;
  };
  provider.updateConfig = () => {};
  provider.sendAudio = (base64) => {
    provider.sentAudio.push(base64);
    return true;
  };
  provider.sendText = (text) => {
    provider.texts.push(text);
    return true;
  };
  provider.sendToolResult = () => true;
  provider.interrupt = () => {};
  provider.getState = () => 'ready';
  provider.getUsage = () => null;
  return provider;
}

function boot({ key = 'test-key-value', behaviours = [], now } = {}) {
  const queue = [...behaviours];
  const providers = [];
  const server = new chamberVoiceServiceServer({
    config: { port: 0, token: TOKEN, version: '1.1.0' },
    host: {
      readSettings: async () => {
        throw new Error('the service must not read host settings');
      },
      needsConfiguration: async () => ({ saved: true }),
      sessions: {},
      close: () => {},
    },
    log: quietLog,
    ...(now === undefined ? {} : { now }),
    createProvider: () => {
      const provider = fakeProvider(queue.shift() ?? {});
      providers.push(provider);
      return provider;
    },
  });
  if (key !== null) {
    server.panelKeys['gemini-live'] = key;
    server.refreshKeyState();
  }
  return server.start().then((port) => ({ server, port, providers }));
}

/** One HTTP exchange; the headers are decided by the caller, never by the test body. */
function send(port, method, target, payload, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

/**
 * The host's `serviceRequest` proxy, reduced to what the host keeps.
 *
 * The real envelope is `{method, path, query?, body?}` with no headers field
 * (`sdk/dist/protocol.js:387-392`); the host injects the bearer and its own
 * `x-surface-*` headers. So this double forwards nothing of the caller's that
 * the host would drop: `panelInHeader` is accepted and deliberately discarded,
 * and `viewerId` lands in an `x-surface-*` header the service does not read.
 */
function serviceRequest(port, request) {
  const { method = 'GET', path, query, body, viewerId, panelInHeader } = request;
  void panelInHeader;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) search.set(key, String(value));
  const serialized = search.toString();
  const target = serialized.length > 0 ? `${path}?${serialized}` : path;
  const payload = body === undefined ? null : JSON.stringify(body);
  const headers = { authorization: `Bearer ${TOKEN}` };
  if (payload !== null) headers['content-type'] = 'application/json';
  if (viewerId !== undefined) headers['x-surface-viewer'] = viewerId;
  return send(port, method, target, payload, headers);
}

/**
 * The one request the host cannot build for this panel: a real header.
 *
 * Every other helper goes through `serviceRequest`, which drops it. This exists
 * to pin the *rank* the service states — query, then header, then `attach`'s
 * body — for a future host that can forward one. It must never be used to prove
 * identity works, because the panel has no way to send it.
 */
function direct(port, method, target, { body, panelHeader } = {}) {
  const payload = body === undefined ? null : JSON.stringify(body);
  const headers = { authorization: `Bearer ${TOKEN}` };
  if (payload !== null) headers['content-type'] = 'application/json';
  if (panelHeader !== undefined) headers['x-chambervoice-panel'] = panelHeader;
  return send(port, method, target, payload, headers);
}

/** `panel` travels where the host can carry it: the query. */
const control = (port, action, payload, panel) =>
  serviceRequest(port, {
    method: 'POST',
    path: '/control',
    ...(panel === undefined ? {} : { query: { panel } }),
    body: {
      v: 2,
      action,
      payload:
        action === 'attach' || action === 'connect'
          ? { scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1', ...payload }
          : payload,
    },
  });

const attach = (port, panelId, directory = null) =>
  control(
    port,
    'attach',
    {
      panelId,
      appVersion: '1.1.0',
      directory,
      scope:
        typeof directory === 'string' && directory.length > 0
          ? { mode: 'project', sessionId: null, directory }
          : { mode: 'session', sessionId: null, directory: null },
    },
    panelId,
  );

const callOf = async (port, panel) =>
  (await serviceRequest(port, { path: '/status', ...(panel === undefined ? {} : { query: { panel } }) }))
    .body.call;

function audioBody(callId, seq = 0) {
  return { v: 2, callId, seq, sampleRate: 16000, samples: 320, pcmBase64: Buffer.alloc(640).toString('base64') };
}

describe('two windows run two calls', () => {
  let server;
  let port;
  let providers;
  let callA;
  let callB;
  let captureA;
  let captureB;

  before(async () => {
    ({ server, port, providers } = await boot());
    await attach(port, 'panelA');
    await attach(port, 'panelB');
    const a = await control(port, 'connect', {
      directory: '/workspace/code/alpha',
      scope: { mode: 'project', sessionId: null, directory: '/workspace/code/alpha' },
    }, 'panelA');
    const b = await control(port, 'connect', {
      directory: '/workspace/code/beta',
      scope: { mode: 'project', sessionId: null, directory: '/workspace/code/beta' },
    }, 'panelB');
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    callA = a.body.call.callId;
    callB = b.body.call.callId;
    captureA = a.body.captureInUse;
    captureB = b.body.captureInUse;
  });

  after(async () => {
    await server.stop();
  });

  test('a second connect is a second call, not a refusal', () => {
    assert.ok(callA && callB);
    assert.notEqual(callA, callB, 'each window owns a distinct call id');
    assert.equal(providers.length, 2, 'each call dialled its own adapter');
    assert.equal(providers[0].closed, false);
    assert.equal(providers[1].closed, false);
  });

  test('the second call says the microphone was already in use', () => {
    assert.equal(captureA, false, 'the first call captured');
    assert.equal(captureB, true, 'the second call was held');
    assert.equal(server.calls.get(callA).call.micGate, 'open');
    assert.equal(server.calls.get(callB).call.micGate, 'muted');
  });

  test('each window reads its own call, cursor and project', async () => {
    const a = await callOf(port, 'panelA');
    const b = await callOf(port, 'panelB');
    assert.equal(a.callId, callA);
    assert.equal(b.callId, callB);
    assert.equal(a.phase, 'ready');
    assert.equal(b.phase, 'ready');
    assert.equal(server.calls.get(callA).directory, '/workspace/code/alpha');
    assert.equal(server.calls.get(callB).directory, '/workspace/code/beta');

    // The rings are separate: B's connect records did not land in A's cursor.
    const batchA = await serviceRequest(port, {
      path: '/audio/events',
      query: { wait: 'false', panel: 'panelA' },
    });
    const batchB = await serviceRequest(port, {
      path: '/audio/events',
      query: { wait: 'false', panel: 'panelB' },
    });
    assert.equal(batchA.body.call.callId, callA);
    assert.equal(batchB.body.call.callId, callB);
    assert.equal(batchA.body.cursor, server.calls.get(callA).cursor);
    assert.equal(batchB.body.cursor, server.calls.get(callB).cursor);
  });

  test('each window uplinks into its own adapter only', async () => {
    // B connected while A already had the microphone open, so the service
    // created B muted: one device must not feed two projects without a choice.
    // This test is about where audio goes, so take the choice explicitly.
    const opened = await control(port, 'mute', { muted: false }, 'panelB');
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.micGate, 'open');

    const a = await serviceRequest(port, {
      method: 'POST',
      path: '/audio/input',
      query: { panel: 'panelA' },
      body: audioBody(callA, 0),
    });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.accepted, true);
    assert.equal(providers[0].sentAudio.length, 1);
    assert.equal(providers[1].sentAudio.length, 0);

    const b = await serviceRequest(port, {
      method: 'POST',
      path: '/audio/input',
      query: { panel: 'panelB' },
      body: audioBody(callB, 0),
    });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.accepted, true);
    assert.equal(providers[0].sentAudio.length, 1);
    assert.equal(providers[1].sentAudio.length, 1);
  });

  test('a valid call id owned by another window is NO_CALL for this one', async () => {
    const before = providers[0].sentAudio.length;
    const reply = await serviceRequest(port, {
      method: 'POST',
      path: '/audio/input',
      query: { panel: 'panelB' },
      body: audioBody(callA, 1),
    });
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    assert.equal(reply.body?.code, 'NO_CALL');
    assert.equal(providers[0].sentAudio.length, before, 'a foreign call id never reaches its adapter');
  });

  test('a poll above this window’s cursor is truncation, not another call’s records', async () => {
    const reply = await serviceRequest(port, {
      path: '/audio/events',
      query: { wait: 'false', panel: 'panelA', since: '9999' },
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.truncated, true, 'a cursor past this call is unreplayable');
    assert.deepEqual(reply.body.events, []);
  });

  test('the query outranks the header when a host can carry both', async () => {
    const reply = await direct(port, 'GET', '/audio/events?wait=false&panel=panelA', {
      panelHeader: 'panelB',
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.call.callId, callA, 'query.panel decides; the header must lose');
  });

  test('a panel id that fails the pattern is absent, never another window', async () => {
    const reply = await serviceRequest(port, {
      method: 'POST',
      path: '/audio/input',
      query: { panel: 'not a panel id!' },
      body: audioBody(callA, 2),
    });
    // No usable identity: this is the compatibility view, and with two calls it
    // names none of them.
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    assert.equal(reply.body?.code, 'NO_CALL');
    assert.equal(providers[0].sentAudio.length, 1);
  });

  test('B hanging up ends B’s call and leaves A live and able to speak', async () => {
    const closed = await control(port, 'disconnect', {}, 'panelB');
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.call.phase, 'closed');
    assert.equal(providers[1].closed, true, 'B’s adapter was closed');
    assert.equal(providers[0].closed, false, 'A’s adapter is untouched');

    const a = await callOf(port, 'panelA');
    assert.equal(a.callId, callA);
    assert.equal(a.phase, 'ready');

    const text = await control(port, 'text', { text: 'still here' }, 'panelA');
    assert.equal(text.status, 200, JSON.stringify(text.body));
    assert.equal(text.body.accepted, true);
    assert.deepEqual(providers[0].texts, ['still here']);
    assert.deepEqual(providers[1].texts, [], 'B’s adapter heard nothing of A’s turn');
  });

  test('B reconnects with a new call id while A keeps its own', async () => {
    const reply = await control(port, 'connect', {
      directory: '/workspace/code/beta',
      scope: { mode: 'project', sessionId: null, directory: '/workspace/code/beta' },
    }, 'panelB');
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const fresh = reply.body.call.callId;
    assert.ok(fresh);
    assert.notEqual(fresh, callB, 'a reconnect is a new call, not the dead one');
    assert.notEqual(fresh, callA);
    assert.equal(providers.length, 3);
    assert.equal((await callOf(port, 'panelA')).callId, callA);
    callB = fresh;
  });

  test('a failed connect for B leaves A live', async () => {
    // Give B a provider whose `connect` throws: the next `connect` dials it.
    const before = providers.length;
    const failed = await control(port, 'disconnect', {}, 'panelB');
    assert.equal(failed.status, 200);
    // Swap in a failing behaviour for the next dial.
    const original = server.buildProvider;
    server.buildProvider = () => {
      const provider = fakeProvider({ failConnect: true });
      providers.push(provider);
      return provider;
    };
    try {
      const reply = await control(port, 'connect', {
      directory: '/workspace/code/beta',
      scope: { mode: 'project', sessionId: null, directory: '/workspace/code/beta' },
    }, 'panelB');
      assert.equal(reply.status, 500, JSON.stringify(reply.body));
      assert.equal(reply.body?.code, 'UNKNOWN');
    } finally {
      server.buildProvider = original;
    }
    assert.equal(providers.length, before + 1);

    const a = await callOf(port, 'panelA');
    assert.equal(a.callId, callA);
    assert.equal(a.phase, 'ready');
    const b = await callOf(port, 'panelB');
    assert.equal(b.callId, null, 'B has no call after its failed connect');
    assert.equal(b.phase, 'idle');
  });
});

describe('the same project in two windows is still two calls', () => {
  let server;
  let port;
  let providers;

  before(async () => {
    ({ server, port, providers } = await boot());
    await attach(port, 'panelA', '/workspace/code/shared');
    await attach(port, 'panelB', '/workspace/code/shared');
    const a = await control(port, 'connect', {
      directory: '/workspace/code/shared',
      scope: { mode: 'project', sessionId: null, directory: '/workspace/code/shared' },
    }, 'panelA');
    const b = await control(port, 'connect', {
      directory: '/workspace/code/shared',
      scope: { mode: 'project', sessionId: null, directory: '/workspace/code/shared' },
    }, 'panelB');
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.notEqual(a.body.call.callId, b.body.call.callId);
  });

  after(async () => {
    await server.stop();
  });

  test('two providers, two calls, one project: ownership is the window, not the directory', () => {
    assert.equal(providers.length, 2);
    const [a, b] = [...server.calls.values()];
    assert.equal(a.directory, '/workspace/code/shared');
    assert.equal(b.directory, '/workspace/code/shared');
    assert.notEqual(a.owner, b.owner);
    assert.equal(a.provider === b.provider, false, 'no shared adapter');
  });

  test('one window’s Stop echoes only on its own call', async () => {
    const [ctxA, ctxB] = [...server.calls.values()];
    const before = ctxB.call.generation;
    const reply = await control(port, 'interrupt', { reason: 'operator' }, 'panelA');
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(ctxA.call.generation, 2);
    assert.equal(ctxB.call.generation, before, 'the neighbour’s generation did not move');
    const bEvents = ctxB.events.filter((entry) => entry.event.type === 'interrupted');
    assert.equal(bEvents.length, 0);
  });
});

describe('the single-call compatibility view', () => {
  let server;
  let port;
  let providers;

  before(async () => {
    ({ server, port, providers } = await boot());
  });

  after(async () => {
    await server.stop();
  });

  test('a caller that names no window opens and drives one call', async () => {
    const connected = await control(port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
    assert.equal(connected.status, 200, JSON.stringify(connected.body));
    const callId = connected.body.call.callId;
    assert.ok(callId);
    assert.equal(providers.length, 1);

    const status = await serviceRequest(port, { path: '/status' });
    assert.equal(status.body.call.callId, callId);

    const audio = await serviceRequest(port, {
      method: 'POST',
      path: '/audio/input',
      body: audioBody(callId, 0),
    });
    assert.equal(audio.status, 200, JSON.stringify(audio.body));
    assert.equal(audio.body.accepted, true);

    const text = await control(port, 'text', { text: 'anon turn' });
    assert.equal(text.status, 200, JSON.stringify(text.body));
    assert.deepEqual(providers[0].texts, ['anon turn']);
  });

  test('an unidentified caller is never a guess between two owners', async () => {
    // A second, identified window makes the process ambiguous.
    await attach(port, 'panelZ');
    const connected = await control(port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } }, 'panelZ');
    assert.equal(connected.status, 200, JSON.stringify(connected.body));

    // The anonymous call still exists, so the compatibility view still answers
    // it; it does not silently become panelZ's call.
    const status = await serviceRequest(port, { path: '/status' });
    assert.notEqual(status.body.call.callId, connected.body.call.callId);
    assert.equal(status.body.call.phase, 'ready');
  });
});

describe('a request that arrives after the call closed', () => {
  let server;
  let port;
  let callId;
  let cursorAtClose;

  before(async () => {
    const booted = await boot();
    server = booted.server;
    port = booted.port;
    await attach(port, 'panelA');
    const connected = await control(port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } }, 'panelA');
    callId = connected.body.call.callId;
    const closed = await control(port, 'disconnect', {}, 'panelA');
    assert.equal(closed.status, 200);
    cursorAtClose = (await serviceRequest(port, { path: '/status' })).body.cursor;
  });

  after(async () => {
    await server.stop();
  });

  const late = [
    ['/audio/input', 'POST', '/audio/input', () => audioBody(callId, 99)],
    ['text', 'POST', '/control', () => ({ v: 2, action: 'text', payload: { text: 'hello' } })],
    ['interrupt', 'POST', '/control', () => ({ v: 2, action: 'interrupt', payload: { reason: 'operator' } })],
    ['standby', 'POST', '/control', () => ({ v: 2, action: 'standby', payload: { on: true, minutes: 5 } })],
    ['mute', 'POST', '/control', () => ({ v: 2, action: 'mute', payload: { muted: true } })],
    ['disconnect', 'POST', '/control', () => ({ v: 2, action: 'disconnect', payload: {} })],
  ];

  for (const [name, method, route, body] of late) {
    test(`a late ${name} is 409 NO_CALL, not 401 and not 500`, async () => {
      const reply = await serviceRequest(port, {
        method,
        path: route,
        query: { panel: 'panelA' },
        body: body(),
      });
      assert.equal(reply.status, 409, JSON.stringify(reply.body));
      assert.equal(reply.body?.code, 'NO_CALL');
    });
  }

  test('a late poll is answered, never refused', async () => {
    const reply = await serviceRequest(port, {
      method: 'GET',
      path: '/audio/events',
      query: { wait: 'false', panel: 'panelA' },
    });
    assert.equal(reply.status, 200);
  });

  test('nothing a late request did changed the closed call', async () => {
    const status = await serviceRequest(port, { path: '/status' });
    assert.equal(status.body.call.phase, 'closed');
    assert.equal(status.body.call.micGate, 'open', 'a late mute must not move the gate of a closed call');
    const batch = await serviceRequest(port, {
      path: '/audio/events',
      query: { wait: 'false', since: cursorAtClose },
    });
    assert.deepEqual(batch.body.events, []);
  });
});
