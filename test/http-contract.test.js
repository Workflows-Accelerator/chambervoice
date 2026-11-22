/**
 * The HTTP contract of the v2 service, and the uplink matrix behind it.
 *
 * The 1.x suite pinned `ChamberVoiceServer`: one 517-line method with CORS, a
 * WebSocket upgrade, a live window and a taskboard. None of that is v2. What
 * survives is the route table, the bearer, the typed error body, the lease,
 * and the validation order of `POST /audio/input` — so this file names only
 * those.
 *
 * The service under test is built from source by `helpers/load.js`. A provider
 * is not dialled: the cases that need an open call install a fake adapter on
 * the server object, which is enough to exercise the uplink validation without
 * a network. Anything that needs a real adapter belongs in the adapter's own
 * test, not here.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSource } from './helpers/load.js';
import { CONFIG, PACKAGE_VERSION, TOKEN, installFakeCall, makeHost, pcm } from './helpers/service.js';

const { ChamberVoiceServiceServer } = await loadSource('service/server.ts');
const { ChamberVoiceLogger } = await loadSource('service/logger.ts');



describe('v2 HTTP contract', () => {
  let server;
  let host;
  let port;
  let base;
  let logDir;

  const send = (method, pathname, { body, token = TOKEN, headers = {} } = {}) =>
    fetch(`${base}${pathname}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });

  const post = (pathname, body, options) => send('POST', pathname, { body, ...options });
  const get = (pathname, options) => send('GET', pathname, options);
  const control = (action, payload = {}, options) => post('/control', { v: 2, action, payload }, options);
  /**
   * §13.2 G1 adds `x-chambervoice-panel` to identify the caller. The header is
   * sent here even though the current server reads only the attach body, so
   * these cases keep their meaning when identity-based supersede lands: with
   * no header a request is never superseded, and the supersede case below
   * would stop testing supersede at all.
   */
  const asPanel = (panelId, action, payload = {}) =>
    control(action, payload, { headers: { 'x-chambervoice-panel': panelId } });
  // `directory` is spelled `null` when the panel attaches without choosing a
  // project; omitting it is a 400 (pinned in the attach test below).
  const attach = (panelId) =>
    control(
      'attach',
      {
        panelId,
        directory: null,
        scope: { mode: 'session', sessionId: null, directory: null },
        scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
      },
      { headers: { 'x-chambervoice-panel': panelId } },
    );

  before(async () => {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-http-'));
    host = makeHost();
    const log = new ChamberVoiceLogger({ dir: logDir, level: 'debug' });
    server = new ChamberVoiceServiceServer({ config: { ...CONFIG }, host, log });
    port = await server.start();
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (server) await server.stop();
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  describe('authentication and routing', () => {
    test('every route needs the bearer, and auth runs before routing', async () => {
      const noToken = await get('/health', { token: null });
      assert.equal(noToken.status, 401);
      assert.equal((await noToken.json()).code, 'UNAUTHENTICATED');

      const wrong = await get('/health', { token: 'not-the-token' });
      assert.equal(wrong.status, 401);

      // An unknown path without a token is 401 first, not 404: the route table
      // is not a directory listing for unauthenticated callers.
      assert.equal((await get('/no/such/path', { token: null })).status, 401);
    });

    test('an unknown path is a typed 404 once authenticated', async () => {
      const res = await get('/no/such/path');
      assert.equal(res.status, 404);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.v, 2);
      assert.equal(body.code, 'NOT_FOUND');
    });

    test('there is no CORS preflight any more', async () => {
      // The caller is the host's serviceRequest proxy, not a browser. A `*`
      // origin on a loopback listener that carries a bearer was removed with v2.
      const res = await get('/health');
      assert.equal(res.headers.get('access-control-allow-origin'), null);
    });
  });

  describe('GET /health', () => {
    test('reports the frozen health shape and contacts no provider', async () => {
      const res = await get('/health');
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.v, 2);
      assert.equal(body.service, 'chambervoice');
      assert.equal(body.version, PACKAGE_VERSION);
      assert.equal(body.phase, 'idle');
      assert.equal(body.provider, 'gemini-live');
      assert.equal(typeof body.uptimeMs, 'number');
      // The 1.x key-presence leak is gone: key facts live in /status as a map.
      assert.equal('apiKeyConfigured' in body, false);
      assert.equal('geminiConnected' in body, false);
    });
  });

  describe('GET /status', () => {
    test('is the panel state read: call, capabilities, config, keys, limits', async () => {
      const res = await get('/status');
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.v, 2);
      assert.equal(body.call.phase, 'idle');
      assert.equal(body.call.callId, null);
      assert.equal(body.capabilities.inputAudio.sampleRate, 16_000);
      assert.equal(body.config.provider, 'gemini-live');
      assert.deepEqual(body.keys, { 'gemini-live': false, 'openai-realtime': false, composed: false });
      assert.equal(body.cursor, 0);
      assert.equal(body.usage, null);
      assert.equal(body.panel.lease, false);
      assert.equal(typeof body.limits.panelLeaseTtlMs, 'number');
      // Fields that only described the deleted phone window are gone.
      assert.equal('liveLinked' in body, false);
      assert.equal('livePort' in body, false);
      assert.equal('taskboard' in body, false);
    });

    test('reading /status does not take or renew the panel lease', async () => {
      await get('/status');
      assert.equal((await (await get('/status')).json()).panel.lease, false);
    });

    test('usage reaches /status unchanged', async () => {
      // The panel prices the call from this field. Deleting the 1.x telemetry
      // suite must not delete the fact that the service publishes usage.
      const usage = {
        inputTextTokens: 1,
        inputAudioTokens: 2,
        outputTextTokens: 3,
        outputAudioTokens: 4,
        totalTokens: 10,
        costUsd: 0.5,
        durationMs: 1_000,
      };
      server.usage = usage;
      try {
        assert.deepEqual((await (await get('/status')).json()).usage, usage);
      } finally {
        server.usage = null;
      }
    });
  });

  describe('GET /audio/events', () => {
    test('an empty ring is a complete batch, not a long poll', async () => {
      const res = await get('/audio/events?wait=false');
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.v, 2);
      assert.deepEqual(body.events, []);
      assert.equal(body.cursor, 0);
      assert.equal(body.truncated, false);
      assert.equal(body.dropped, 0);
      assert.equal(body.call.phase, 'idle');
    });

    test('a malformed cursor is refused rather than guessed', async () => {
      const res = await get('/audio/events?since=abc&wait=false');
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'BAD_REQUEST');
    });

    test('an unparseable wait flag is refused', async () => {
      const res = await get('/audio/events?wait=maybe');
      assert.equal(res.status, 400);
    });
  });

  describe('POST /control, attach and the lease', () => {
    test('attach validates the panel id', async () => {
      const res = await control('attach', { panelId: 'bad id!', directory: null });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.code, 'BAD_REQUEST');
      assert.equal(body.field, 'panelId');

      const noDirectory = await control('attach', {
        panelId: 'panel-a',
        scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
      });
      assert.equal(noDirectory.status, 400);
      assert.equal((await noDirectory.json()).field, 'directory');
    });

    test('attach answers the state a panel needs to render at once', async () => {
      const res = await attach('panel-a');
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.action, 'attach');
      assert.equal(body.panelId, 'panel-a');
      assert.equal(body.call.phase, 'idle');
      assert.equal(body.capabilities.inputAudio.sampleRate, 16_000);
      assert.equal(typeof body.limits.panelTtlMs, 'undefined');
      assert.equal((await (await get('/status')).json()).panel.leaseHeldBy, 'panel-a');
    });

    test('a second window attaches beside the first, it does not take it over', async () => {
      await attach('panel-a');
      await attach('panel-b');

      // Each window is its own presence. Neither attach rewrote the other's
      // state, and neither is refused: there is no single lease to win.
      for (const panelId of ['panel-a', 'panel-b']) {
        const status = await (await get('/status', { headers: { 'x-chambervoice-panel': panelId } })).json();
        assert.equal(status.panel.leaseHeldBy, panelId);
      }

      // With no call open, a control is `NO_CALL`. Before per-window calls this
      // window lost a lease it never held and got `SUPERSEDED`; that state no
      // longer exists, and `NO_CALL` is the honest answer.
      const refused = await asPanel('panel-a', 'mute', { muted: true });
      assert.equal(refused.status, 409);
      const body = await refused.json();
      assert.equal(body.code, 'NO_CALL');

      // Both windows can still poll; one attach does not close the other's
      // stream.
      for (const panelId of ['panel-a', 'panel-b']) {
        const poll = await get('/audio/events?wait=false', {
          headers: { 'x-chambervoice-panel': panelId },
        });
        assert.equal(poll.status, 200);
      }
    });

    test('a body without v:2 or an action is a 400, not a crash', async () => {
      assert.equal((await post('/control', { action: 'mute' })).status, 400);
      assert.equal((await post('/control', { v: 1, action: 'mute' })).status, 400);
      assert.equal((await post('/control', '{not json')).status, 400);
    });

    test('an unknown action is named in a typed 400', async () => {
      const res = await control('nonsense');
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.code, 'BAD_REQUEST');
      assert.match(body.message, /nonsense/);
    });
  });

  describe('POST /control, config', () => {
    test('a valid config updates the panel config without a live call', async () => {
      const res = await control('config', {
        provider: 'gemini-live',
        model: 'models/gemini-3.1-flash-live-preview',
        voice: 'Kore',
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.action, 'config');
      assert.equal(body.config.model, 'models/gemini-3.1-flash-live-preview');
      assert.equal(body.config.voice, 'Kore');
      assert.equal(body.appliedToLive, false);
      assert.equal((await (await get('/status')).json()).config.voice, 'Kore');
    });

    test('a key rides beside the config, flips presence, and is never echoed', async () => {
      const secret = 'sk-should-never-cross-the-wire';
      const res = await control('config', {
        provider: 'gemini-live',
        model: 'models/gemini-3.8-live',
        voice: null,
        apiKey: secret,
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.action, 'config');
      assert.equal(JSON.stringify(body).includes(secret), false, 'the reply never echoes the key');
      const status = await (await get('/status')).json();
      assert.equal(status.keys['gemini-live'], true, 'presence alone is published');
      assert.equal(JSON.stringify(status).includes(secret), false, '/status carries no key value');
    });

    test('a setting id that is not part of config is refused with the field named', async () => {
      const res = await control('config', {
        provider: 'gemini-live',
        model: 'models/gemini-3.8-live',
        voice: null,
        'api-key': 'sk-should-never-cross-the-wire',
      });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.code, 'CONFIG_FIELD_REFUSED');
      assert.equal(body.field, 'api-key');
    });

    test('a provider alias never crosses the wire', async () => {
      for (const provider of ['fish-audio', 'openai-compatible', 'gemini']) {
        const res = await control('config', { provider, model: 'models/gemini-3.8-live', voice: null });
        assert.equal(res.status, 400, `${provider} is an alias, not a provider id`);
        assert.equal((await res.json()).field, 'provider');
      }
    });

    test('a malformed model id is refused rather than stored', async () => {
      const res = await control('config', {
        provider: 'gemini-live',
        model: 'not a model!',
        voice: null,
      });
      assert.equal(res.status, 400);
    });
  });

  describe('POST /control, the microphone gate and standby', () => {
    test('mute sets the gate and unmute opens it', async () => {
      // Mute is a call-scoped action: since e3b6dd8 the service answers
      // `409 NO_CALL` when there is no call, which this case was written
      // before. Install the state a completed `connect` leaves behind, and
      // tear it down again so the no-call cases below keep their meaning.
      installFakeCall(server);

      const muted = await control('mute', { muted: true });
      assert.equal(muted.status, 200);
      assert.equal((await muted.json()).micGate, 'muted');
      assert.equal((await (await get('/status')).json()).call.micGate, 'muted');

      const open = await control('mute', { muted: false });
      assert.equal((await open.json()).micGate, 'open');

      assert.equal((await control('disconnect')).status, 200);
    });

    test('mute without an open call is NO_CALL and does not move the gate', async () => {
      // The other direction of the rule above: no adapter, no call, and the
      // mute is refused by code, not merely by status. Established explicitly
      // so the case does not depend on the order it runs in.
      server.provider = null;
      server.call = { ...server.call, phase: 'idle', callId: null, micGate: 'open' };

      const res = await control('mute', { muted: true });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'NO_CALL');
      assert.equal((await (await get('/status')).json()).call.phase, 'idle');
    });

    test('a non-boolean mute is refused', async () => {
      const res = await control('mute', { muted: 'yes' });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).field, 'muted');
    });

    test('standby without an open call is NO_CALL, not a silent success', async () => {
      const res = await control('standby', { on: true });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'NO_CALL');
    });

    test('standby validates its minutes before it looks for a call', async () => {
      for (const minutes of [0, 181, 1.5, 'ten']) {
        const res = await control('standby', { on: true, minutes });
        assert.equal(res.status, 400, `minutes=${String(minutes)}`);
        assert.equal((await res.json()).field, 'minutes');
      }
    });

    test('interrupt without a call is NO_CALL, and the reason is validated', async () => {
      assert.equal((await (await control('interrupt', { reason: 'because' })).json()).field, 'reason');
      const res = await control('interrupt', { reason: 'operator' });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'NO_CALL');
    });
  });

  describe('POST /audio/input, refused before an adapter exists', () => {
    test('a chunk with no call is a clean NO_CALL, never a 500', async () => {
      const res = await post('/audio/input', {
        v: 2,
        callId: 'call-1',
        seq: 0,
        sampleRate: 16_000,
        samples: 1,
        pcmBase64: pcm(1),
      });
      assert.equal(res.status, 409);
      const body = await res.json();
      assert.equal(body.code, 'NO_CALL');
      assert.equal(body.retryable, false);
    });

    test('the protocol version is checked first', async () => {
      const res = await post('/audio/input', { v: 1, callId: 'call-1' });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'BAD_REQUEST');
    });

    test('a missing callId is an AUDIO_FORMAT refusal', async () => {
      const res = await post('/audio/input', { v: 2, seq: 0 });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'AUDIO_FORMAT');
    });
  });

  describe('POST /audio/input, the uplink matrix on an open call', () => {
    test('a well-formed chunk is accepted, forwarded once, and acked', async () => {
      const { sent } = installFakeCall(server);
      const res = await post('/audio/input', {
        v: 2,
        callId: 'call-1',
        seq: 0,
        sampleRate: 16_000,
        samples: 2,
        pcmBase64: pcm(2),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.accepted, true);
      assert.equal(body.forwarded, true);
      assert.equal(body.gap, undefined);
      assert.equal(sent.length, 1, 'the adapter must see exactly one chunk');
      // The reply must not carry downlink events: that was the two-consumer bug.
      assert.deepEqual(
        Object.keys(body).sort(),
        ['accepted', 'forwarded', 'ok', 'v'],
      );
    });

    test('a duplicate seq is acknowledged and dropped, not forwarded twice', async () => {
      const { sent } = installFakeCall(server);
      const chunk = { v: 2, callId: 'call-1', sampleRate: 16_000, samples: 1, pcmBase64: pcm(1) };
      await post('/audio/input', { ...chunk, seq: 0 });
      const duplicate = await post('/audio/input', { ...chunk, seq: 0 });
      assert.equal(duplicate.status, 200);
      const body = await duplicate.json();
      assert.equal(body.accepted, false);
      assert.equal(body.reason, 'duplicate');
      assert.equal(sent.length, 1);
    });

    test('the sample rate must match the adapter declaration', async () => {
      installFakeCall(server, { sampleRate: 24_000 });
      const res = await post('/audio/input', {
        v: 2,
        callId: 'call-1',
        seq: 0,
        sampleRate: 16_000,
        samples: 1,
        pcmBase64: pcm(1),
      });
      assert.equal(res.status, 400);
      const body = await res.json();
      assert.equal(body.code, 'AUDIO_FORMAT');
      assert.match(body.message, /24000/);
    });

    test('base64 that does not match the declared sample count is refused', async () => {
      installFakeCall(server);
      const res = await post('/audio/input', {
        v: 2,
        callId: 'call-1',
        seq: 0,
        sampleRate: 16_000,
        samples: 3,
        pcmBase64: pcm(1),
      });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'AUDIO_FORMAT');
    });

    test('a sequence gap is reported in the ack and on the ring', async () => {
      installFakeCall(server);
      const chunk = { v: 2, callId: 'call-1', sampleRate: 16_000, samples: 1, pcmBase64: pcm(1) };
      await post('/audio/input', { ...chunk, seq: 0 });
      const res = await post('/audio/input', { ...chunk, seq: 2 });
      const body = await res.json();
      assert.equal(body.accepted, true);
      assert.equal(body.gap, 1);

      const batch = await (await get('/audio/events?wait=false&since=0')).json();
      assert.equal(batch.events.length, 1);
      assert.equal(batch.events[0].type, 'notice');
      assert.equal(batch.events[0].level, 'warn');
      assert.match(batch.events[0].text, /1 chunk lost/);
      assert.equal(batch.cursor, 1);
    });

    test('a closed microphone gate refuses audio as not-ready, not as an error', async () => {
      installFakeCall(server, { call: { micGate: 'muted' } });
      const res = await post('/audio/input', {
        v: 2,
        callId: 'call-1',
        seq: 0,
        sampleRate: 16_000,
        samples: 1,
        pcmBase64: pcm(1),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.accepted, false);
      assert.equal(body.reason, 'not-ready');
    });

    test('a final chunk locks the uplink for the rest of the call', async () => {
      installFakeCall(server);
      const chunk = { v: 2, callId: 'call-1', sampleRate: 16_000, samples: 1, pcmBase64: pcm(1) };
      await post('/audio/input', { ...chunk, seq: 0, final: true });
      const after = await (await post('/audio/input', { ...chunk, seq: 1 })).json();
      assert.equal(after.accepted, false);
      assert.equal(after.reason, 'final-seen');
    });

    test('a body over 40 KiB is FRAME_TOO_LARGE, not BAD_REQUEST', async () => {
      installFakeCall(server);
      const res = await post('/audio/input', {
        v: 2,
        callId: 'call-1',
        seq: 0,
        sampleRate: 16_000,
        samples: 1,
        pcmBase64: 'A'.repeat(41 * 1024),
      });
      assert.equal(res.status, 413);
      assert.equal((await res.json()).code, 'FRAME_TOO_LARGE');
    });

    test('a chunk from another call id is a stale acceptance, not forwarded', async () => {
      const { sent } = installFakeCall(server);
      const res = await post('/audio/input', {
        v: 2,
        callId: 'call-other',
        seq: 0,
        sampleRate: 16_000,
        samples: 1,
        pcmBase64: pcm(1),
      });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).reason, 'stale');
      assert.equal(sent.length, 0);
    });
  });

  describe('GET /audio/events, cursor semantics', () => {
    test('since=cursor returns an empty batch and since>cursor is truncated', async () => {
      installFakeCall(server);
      const chunk = { v: 2, callId: 'call-1', sampleRate: 16_000, samples: 1, pcmBase64: pcm(1) };
      await post('/audio/input', { ...chunk, seq: 0 });
      await post('/audio/input', { ...chunk, seq: 2 });

      const atCursor = await (await get('/audio/events?wait=false&since=1')).json();
      assert.deepEqual(atCursor.events, []);
      assert.equal(atCursor.truncated, false);

      const future = await (await get('/audio/events?wait=false&since=99')).json();
      assert.equal(future.truncated, true);
    });

    test('a parked long poll wakes when an event arrives', async () => {
      installFakeCall(server);
      const pending = get('/audio/events?wait=true&since=0&timeout=2000');
      // Wait until the request is actually parked, rather than guessing with a
      // sleep: `parkedPolls` is the server's own proof.
      for (let i = 0; i < 200 && server.parkedPolls.length === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(server.parkedPolls.length, 1, 'the poll must be parked before the event');

      const chunk = { v: 2, callId: 'call-1', sampleRate: 16_000, samples: 1, pcmBase64: pcm(1) };
      await post('/audio/input', { ...chunk, seq: 0 });
      await post('/audio/input', { ...chunk, seq: 2 });

      const res = await pending;
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.events.length, 1);
      assert.equal(body.events[0].type, 'notice');
      assert.equal(body.cursor, 1);
    });
  });

  describe('POST /control, tool results', () => {
    test('a result with no call id is refused before the executor sees it', async () => {
      const res = await control('tool_result', { output: { ok: true, say: 'hi' } });
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'TOOL_OUTPUT_INVALID');
    });

    test('a call id nobody is waiting on is a 409, not a second answer', async () => {
      const res = await control('tool_result', { callId: 'never-issued', output: { ok: true, say: 'hi' } });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).code, 'TOOL_UNKNOWN_CALL');
    });
  });

  describe('GET /logs', () => {
    test('serves the retained log files behind the same bearer', async () => {
      const res = await get('/logs?limit=10');
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'ok');
      assert.equal(typeof body.file, 'string');
      assert.equal(body.enabled, true);
      assert.ok(Array.isArray(body.files));
      assert.ok(Array.isArray(body.lines));
      assert.equal((await get('/logs', { token: null })).status, 401);
    });
  });
});
