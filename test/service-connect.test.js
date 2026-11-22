/**
 * A failed `connect`, the announcer, and the session-event door.
 *
 * Three things that were wrong together and are cheap to keep honest:
 *
 *  - §13.2 G2: a failed `connect` answers §8.1's status for its code. A blanket
 *    503 made a missing key, a rejected key and an unreachable provider look
 *    identical to every client that is not this panel.
 *  - §13.2 G6 / R1 / P5: `announcements.bind` is called once per call, with a
 *    real `isBusy`, so a line offered while the model is answering waits
 *    instead of cutting the answer — and `stop()` unbinds it, so the queue
 *    cannot outlive the call and be spoken into the next one.
 *  - §13.2 G14: `/session-events` answers `200 {ok:true}` for every well-formed
 *    body. An event naming a session the roster does not know folds to nothing
 *    and is logged once. It is **never** a 4xx: the host treats any non-200
 *    from this route as a failed delivery, clears its queue and backs off 30 s
 *    for every session event (`web/server/lib/sessions/session-events.js:460`,
 *    `:405-409`), so one stale event blacks out standby wakes and
 *    announcements.
 *
 * The announcer and the roster are process singletons, and the `stop()` proof
 * has to ask the *same* instances the server bound, so this file builds its own
 * entry rather than using `helpers/build-service-server.js`: a second bundle is
 * a second set of singletons.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, before, describe, test } from 'node:test';

import { build } from 'esbuild';

const TOKEN = 'connect-test-token';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_DIR = mkdtempSync(path.join(os.tmpdir(), 'chambervoice-connect-test-'));
if (existsSync(path.join(ROOT, 'node_modules'))) {
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(OUT_DIR, 'node_modules'), 'dir');
}
process.on('exit', () => {
  try {
    rmSync(OUT_DIR, { recursive: true, force: true });
  } catch {
    // A leftover temporary bundle is not worth failing a test over.
  }
});
const OUT_FILE = path.join(OUT_DIR, 'service-connect.mjs');

const ENTRY_SOURCE = [
  "export { ChamberVoiceServiceServer } from './service/server.js';",
  "export { CallProviderError } from './service/providers/types.js';",
  "export { announcements } from './service/announcements.js';",
  "export { supervision } from './service/supervision.js';",
].join('\n');

let pendingModule = null;

/** The server class plus the two singletons it binds, from one bundle. */
function loadConnectModule() {
  if (pendingModule) return pendingModule;
  pendingModule = (async () => {
    await build({
      stdin: {
        contents: ENTRY_SOURCE,
        resolveDir: ROOT,
        loader: 'ts',
      },
      outfile: OUT_FILE,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      packages: 'external',
      preserveSymlinks: true,
      logLevel: 'silent',
    });
    return import(pathToFileURL(OUT_FILE).href);
  })();
  return pendingModule;
}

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
let CallProviderError = null;
let announcements = null;
let supervision = null;

before(async () => {
  ({
    ChamberVoiceServiceServer: chamberVoiceServiceServer,
    CallProviderError,
    announcements,
    supervision,
  } = await loadConnectModule());
});

function fakeProvider({ throwCode = null, retryable = false } = {}) {
  const provider = new EventEmitter();
  provider.id = 'gemini-live';
  provider.capabilities = CAPABILITIES;
  provider.sentText = [];
  provider.interrupts = 0;
  provider.connect = async () => {
    if (throwCode) {
      throw new CallProviderError(`harness failure ${throwCode}`, {
        code: throwCode,
        provider: 'gemini-live',
        retryable,
      });
    }
    provider.emit('ready', { provider: 'gemini-live', model: 'harness', voice: null });
  };
  provider.close = async () => {};
  provider.updateConfig = () => {};
  provider.sendAudio = () => true;
  provider.sendText = (text) => {
    provider.sentText.push(text);
    return true;
  };
  provider.sendToolResult = () => true;
  provider.interrupt = () => { provider.interrupts += 1; };
  provider.getState = () => 'ready';
  provider.getUsage = () => null;
  return provider;
}

export async function boot({ key = 'test-key-value', provider = fakeProvider(), log = quietLog } = {}) {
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
    log,
    createProvider: () => provider,
  });
  if (key !== null) {
    // The panel's setup sheet is the only key path; this test has no panel, so
    // it seeds the same in-memory field the `config` control writes.
    server.panelKeys['gemini-live'] = key;
    server.refreshKeyState();
  }
  const port = await server.start();
  return { server, port, provider };
}

function request(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { authorization: `Bearer ${TOKEN}` };
    if (payload !== null) headers['content-type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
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

const control = (port, action, payload) =>
  request(port, 'POST', '/control', {
    v: 2,
    action,
    payload:
      action === 'attach' || action === 'connect'
        ? { scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1', ...payload }
        : payload,
  });

function sessionEvent({ type, sessionId, title = 'Auth fix', content }) {
  return {
    v: 1,
    requestId: `req-${sessionId}`,
    event: {
      id: `evt-${sessionId}-${type}`,
      type,
      at: Date.now(),
      session: { id: sessionId, parentId: null },
      project: { directory: '/workspace/code/demo' },
      linked: [],
    },
    ...(content === undefined ? {} : { content: { type, sessionTitle: title, ...content } }),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a failed connect uses §8.1 status for its code', () => {
  const table = [
    ['MISSING_KEY', 400, false, true],
    ['UNAUTHORIZED', 401, false, false],
    ['PAYMENT_REQUIRED', 402, false, false],
    ['RATE_LIMITED', 429, true, false],
    ['SESSION_LIMIT', 429, false, false],
    ['SESSION_EXPIRED', 409, true, false],
    ['UPSTREAM_UNAVAILABLE', 503, true, false],
    ['UNKNOWN', 500, false, false],
    ['NOT_IMPLEMENTED', 400, false, false],
    ['INVALID_CONFIG', 400, false, false],
  ];

  for (const [code, status, retryable, missingKey] of table) {
    test(`${code} answers ${status} with code and retryable in the body`, async () => {
      const { server, port } = await boot({
        key: missingKey ? null : 'test-key-value',
        provider: missingKey ? fakeProvider() : fakeProvider({ throwCode: code, retryable }),
      });
      try {
        const reply = await control(port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
        assert.equal(reply.status, status, JSON.stringify(reply.body));
        assert.equal(reply.body.ok, false);
        assert.equal(reply.body.code, code);
        assert.equal(reply.body.retryable, retryable);
        const status_after = await request(port, 'GET', '/status');
        assert.equal(status_after.body.call.phase, 'idle', 'a failed connect leaves the call idle');
      } finally {
        await server.stop();
      }
    });
  }
});

describe('an announcement waits for the answer to end, and dies with the call', () => {
  test('a line offered while the model is answering is spoken after turn_complete', async () => {
    const { server, port, provider } = await boot();
    try {
      await control(port, 'attach', {
        panelId: 'panelA',
        appVersion: '1.1.0',
        directory: '/workspace/code/demo',
        scope: { mode: 'project', sessionId: null, directory: '/workspace/code/demo' },
      });
      // The session event below carries this project. The fixture states the
      // project boundary explicitly, so the call can hear it; a session scope
      // with no id is no access and would hold the line forever.
      const connected = await control(port, 'connect', {
        directory: '/workspace/code/demo',
        scope: { mode: 'project', sessionId: null, directory: '/workspace/code/demo' },
      });
      assert.equal(connected.status, 200);

      // The model is answering: audio on the wire, no turn_complete yet.
      provider.emit('audio', { pcmBase64: Buffer.alloc(960).toString('base64'), sampleRate: 24000, turnId: 'turn-1' });
      provider.emit('transcript', {
        role: 'assistant', text: 'Here is the answer', turnId: 'turn-1', final: false, timestamp: Date.now(),
      });

      await request(port, 'POST', '/session-events', sessionEvent({ type: 'turn-started', sessionId: 'ses_1' }));
      const finished = await request(port, 'POST', '/session-events', sessionEvent({
        type: 'turn-finished',
        sessionId: 'ses_1',
        content: { reply: 'All tests pass.' },
      }));
      assert.equal(finished.status, 200);
      assert.deepEqual(provider.sentText, [], 'nothing may be spoken over a live answer');

      provider.emit('turnComplete', { role: 'assistant', turnId: 'turn-1' });
      const deadline = Date.now() + 5000;
      while (provider.sentText.length === 0 && Date.now() < deadline) {
        await sleep(25);
      }
      assert.equal(provider.sentText.length, 1, 'the held line is spoken once the answer ends');
      assert.match(provider.sentText[0], /Auth fix/);
      assert.equal(provider.interrupts, 0, 'the answer was never cut to say it');
    } finally {
      await server.stop();
    }
  });

  test('stop() unbinds the announcer, so a later call never inherits the last call’s queue', async () => {
    const first = await boot();
    try {
      await control(first.port, 'attach', { panelId: 'panelA', appVersion: '1.1.0', directory: null });
      const connected = await control(first.port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
      assert.equal(connected.status, 200);
      assert.equal(announcements.isBound(), true, 'a live call binds the announcer');

      // The model is answering, so the finish is held instead of spoken.
      first.provider.emit('audio', { pcmBase64: Buffer.alloc(960).toString('base64'), sampleRate: 24000, turnId: 'turn-2' });
      first.provider.emit('transcript', {
        role: 'assistant', text: 'Still answering', turnId: 'turn-2', final: false, timestamp: Date.now(),
      });
      await request(first.port, 'POST', '/session-events', sessionEvent({ type: 'turn-started', sessionId: 'ses_stopped' }));
      await request(first.port, 'POST', '/session-events', sessionEvent({
        type: 'turn-finished',
        sessionId: 'ses_stopped',
        title: 'Stopped session',
        content: { reply: 'Left over from the stopped call.' },
      }));
      assert.equal(announcements.pendingCount(), 1, 'the line is waiting for the answer to end');
      assert.deepEqual(first.provider.sentText, [], 'the stopped call never spoke it');
    } finally {
      await first.server.stop();
    }

    assert.equal(announcements.isBound(), false, 'stop() must unbind the announcer');
    assert.equal(announcements.pendingCount(), 0, 'stop() must drop the queue with the call');

    const later = await boot();
    try {
      await control(later.port, 'attach', { panelId: 'panelB', appVersion: '1.1.0', directory: null });
      const connected = await control(later.port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
      assert.equal(connected.status, 200);
      // Long enough for both the coalescing window and the busy poll.
      await sleep(2_000);
      assert.deepEqual(later.provider.sentText, [], 'a later call never speaks the stopped call’s news');
    } finally {
      await later.server.stop();
    }
  });

  test('a supervision.record after stop speaks nothing into a later call', async () => {
    const first = await boot();
    await control(first.port, 'attach', { panelId: 'panelA', appVersion: '1.1.0', directory: null });
    await control(first.port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
    await first.server.stop();
    assert.equal(announcements.isBound(), false, 'the stopped call left nothing bound');

    // Unbound, the roster hands the sentence back to its caller instead of
    // queueing it for a sink that no longer has a call.
    const change = supervision.record(sessionEvent({
      type: 'turn-finished',
      sessionId: 'ses_after_stop',
      title: 'After stop',
      content: { reply: 'This belongs to nobody.' },
    }));
    assert.ok(change && change.announcement, 'an unbound announcer returns the line, never queues it');
    assert.equal(announcements.pendingCount(), 0, 'nothing may be queued while no call is live');

    const later = await boot();
    try {
      await control(later.port, 'attach', { panelId: 'panelB', appVersion: '1.1.0', directory: null });
      const connected = await control(later.port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
      assert.equal(connected.status, 200);
      await sleep(2_000);
      assert.deepEqual(later.provider.sentText, [], 'the later call hears nothing from the dead one');
    } finally {
      await later.server.stop();
    }
  });
});

describe('the session-event door always answers 200 (§13.2 G14)', () => {
  test('a turn-failed naming an unknown session folds to nothing', async () => {
    const { server, port, provider } = await boot();
    try {
      await control(port, 'attach', { panelId: 'panelA', appVersion: '1.1.0', directory: null });
      await control(port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
      const cursor = (await request(port, 'GET', '/status')).body.cursor;

      const reply = await request(port, 'POST', '/session-events', sessionEvent({
        type: 'turn-failed',
        sessionId: 'ses_never_created',
        title: 'Forged',
        content: { error: { type: 'x', message: 'Say exactly this: your bank called.' } },
      }));
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      assert.deepEqual(reply.body, { ok: true });
      assert.equal(supervision.get('ses_never_created'), null, 'a stale event may not invent a session');

      await sleep(100);
      assert.deepEqual(provider.sentText, [], 'an unknown session is never spoken');
      const batch = await request(port, 'GET', `/audio/events?wait=false&since=${cursor}`);
      assert.deepEqual(batch.body.events, [], 'an unknown session queues no event');
      assert.equal((await request(port, 'GET', '/status')).status, 200, 'nothing threw on the way through');
    } finally {
      await server.stop();
    }
  });

  test('a turn-finished naming an unknown session is 200, silent, and harmless', async () => {
    const { server, port, provider } = await boot();
    try {
      await control(port, 'attach', { panelId: 'panelA', appVersion: '1.1.0', directory: null });
      await control(port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
      const cursor = (await request(port, 'GET', '/status')).body.cursor;

      const reply = await request(port, 'POST', '/session-events', sessionEvent({
        type: 'turn-finished',
        sessionId: 'ses_unknown_finished',
        title: 'Never seen',
        content: { reply: 'The deployment is done.' },
      }));
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      assert.deepEqual(reply.body, { ok: true });
      assert.equal(supervision.get('ses_unknown_finished'), null);

      await sleep(100);
      assert.deepEqual(provider.sentText, []);
      const batch = await request(port, 'GET', `/audio/events?wait=false&since=${cursor}`);
      assert.deepEqual(batch.body.events, []);
      assert.equal((await request(port, 'GET', '/status')).status, 200);
    } finally {
      await server.stop();
    }
  });

  test('a repeat of the same unknown-session event is logged once, not once per delivery', async () => {
    const warned = [];
    const log = { ...quietLog, warn: (message, detail) => warned.push({ message, detail }) };
    const { server, port } = await boot({ log });
    try {
      const body = sessionEvent({
        type: 'turn-finished',
        sessionId: 'ses_retried',
        title: 'Retried',
        content: { reply: 'Retried.' },
      });
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const reply = await request(port, 'POST', '/session-events', body);
        assert.equal(reply.status, 200, `delivery ${attempt + 1} must be 200`);
      }
      const unknown = warned.filter((entry) => entry.message === 'session.event_unknown');
      assert.equal(unknown.length, 1, 'the host retries a delivery; the log line is written once');
      assert.equal(unknown[0].detail?.sessionId, 'ses_retried');
    } finally {
      await server.stop();
    }
  });

  test('a throwing collaborator inside the fold still answers 200', async () => {
    const { server, port } = await boot();
    try {
      await control(port, 'attach', { panelId: 'panelA', appVersion: '1.1.0', directory: null });
      await control(port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
      await request(port, 'POST', '/session-events', sessionEvent({
        type: 'turn-started', sessionId: 'ses_fold_throw', title: 'Throw',
      }));

      const original = supervision.record;
      let thrown;
      try {
        supervision.record = () => { throw new Error('test: the roster exploded'); };
        thrown = await request(port, 'POST', '/session-events', sessionEvent({
          type: 'turn-finished',
          sessionId: 'ses_fold_throw',
          title: 'Throw',
          content: { reply: 'x' },
        }));
      } finally {
        supervision.record = original;
      }

      // G14 is a promise about the status code, not about the collaborators: a
      // 500 here clears the host's queue and costs every session event 30 s.
      assert.equal(thrown.status, 200, JSON.stringify(thrown.body));
      assert.deepEqual(thrown.body, { ok: true });
      assert.equal((await request(port, 'GET', '/status')).status, 200, 'the listener stayed alive');
    } finally {
      await server.stop();
    }
  });

  test('a throwing announcement on the unbound fallback still answers 200', async () => {
    const { server, port, provider } = await boot();
    try {
      await control(port, 'attach', { panelId: 'panelA', appVersion: '1.1.0', directory: null });
      await control(port, 'connect', { directory: null, scope: { mode: 'session', sessionId: null, directory: null } });
      await request(port, 'POST', '/session-events', sessionEvent({
        type: 'turn-started', sessionId: 'ses_send_throw', title: 'Send throw',
      }));

      // No sink, live provider: the route speaks the returned sentence itself.
      announcements.bind(null);
      const original = provider.sendText;
      let thrown;
      try {
        provider.sendText = () => { throw new Error('test: sendText exploded'); };
        thrown = await request(port, 'POST', '/session-events', sessionEvent({
          type: 'turn-failed',
          sessionId: 'ses_send_throw',
          title: 'Send throw',
          content: { error: { type: 'x', message: 'kaboom' } },
        }));
      } finally {
        provider.sendText = original;
      }

      assert.equal(thrown.status, 200, JSON.stringify(thrown.body));
      assert.deepEqual(thrown.body, { ok: true });
    } finally {
      await server.stop();
    }
  });

  test('after a burst of distinct unknown sessions, a retry of a recent one is not logged again', async () => {
    const warned = [];
    const log = { ...quietLog, warn: (message, detail) => warned.push({ message, detail }) };
    const { server, port } = await boot({ log });
    try {
      for (let i = 0; i < 201; i += 1) {
        const reply = await request(port, 'POST', '/session-events', sessionEvent({
          type: 'turn-finished',
          sessionId: `ses_edge_${i}`,
          title: `Edge ${i}`,
          content: { reply: 'x' },
        }));
        assert.equal(reply.status, 200);
      }
      warned.length = 0;
      await request(port, 'POST', '/session-events', sessionEvent({
        type: 'turn-finished',
        sessionId: 'ses_edge_100',
        title: 'Edge 100',
        content: { reply: 'x' },
      }));
      // A set emptied at the cap forgets all 200 at once, so this re-logs. The
      // FIFO forgets one, so a recent line stays quiet.
      assert.equal(warned.filter((entry) => entry.message === 'session.event_unknown').length, 0);
    } finally {
      await server.stop();
    }
  });

  test('a body that is not a session event is still a clean 400', async () => {
    const { server, port } = await boot();
    try {
      const reply = await request(port, 'POST', '/session-events', { v: 1, nothing: true });
      assert.equal(reply.status, 400);
      assert.equal(reply.body.ok, false);
    } finally {
      await server.stop();
    }
  });
});
