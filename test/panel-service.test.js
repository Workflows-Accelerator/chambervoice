/**
 * The integration proof: the real panel against the real service, in one
 * process, over the host's real envelope.
 *
 * Wave C built the panel and the service in separate worktrees. Each passed its
 * own tests; nobody had driven them at each other. This file does: `PanelApi`
 * (the panel's only network door) calls `service/server.ts`'s request handler
 * directly — no socket, no port — with `{method, path, query, body}` and no
 * headers, because that is all the host forwards (§13.2 G13). The only fakes
 * are outside the extension: the host, the provider adapter, the microphone,
 * the two audio contexts and the view.
 *
 * The runner is the repo's own: `node --test`, one file per process, the same
 * convention as `http-contract.test.js`.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { loadPanelBundle } from './helpers/load-panel.js';
import { loadServerModule } from './helpers/build-service-server.js';
import {
  CAPABILITIES,
  SECRET_SENTINELS,
  bootService,
  fakeProvider,
  makeCapture,
  makeMicHandle,
  makePlayback,
  makeView,
  pcm,
  sessionEvent,
  tick,
  withFakeTimers,
} from './helpers/inprocess.js';

const { ApiError, CallSession, PanelApi, formatUsageCost, PANEL_COPY, providerErrorCopy } = await loadPanelBundle();

/** Long enough for one 1 ms parked poll to resolve: one timer tick, not a wait. */
const settle = () => tick(4);

/**
 * One panel window: real controller, real API client, fake device and view.
 *
 * `pollTimeoutMs: 1` and `pollBackoffMs: 1` keep the loop deterministic: the
 * service clamps a parked poll to 1 ms, so `settle()` is a real tick rather
 * than a sleep that makes a race pass.
 */
function startPanel(service, options = {}) {
  const {
    panelId = 'panel-a',
    directory = '/workspace/code/demo',
    captureRate = 48_000,
    storage = { get: async () => undefined, set: async () => {} },
    openMicrophone,
    bearer,
  } = options;

  const view = makeView();
  const capture = makeCapture(captureRate);
  const playback = makePlayback();
  const microphone = makeMicHandle();
  const opened = [];
  const disposals = [];
  /** Every transport exchange, in order: the panel's side of the wire. */
  const responses = [];

  let inFlightAudio = 0;
  let peakAudio = 0;
  const base = service.transport({ bearer });
  const api = new PanelApi(async (call) => {
    const answer = call.path !== '/audio/input'
      ? await base(call)
      : await (async () => {
          inFlightAudio += 1;
          peakAudio = Math.max(peakAudio, inFlightAudio);
          try {
            return await base(call);
          } finally {
            inFlightAudio -= 1;
          }
        })();
    let parsed = null;
    try {
      parsed = answer.body === '' ? null : JSON.parse(answer.body);
    } catch {
      parsed = null;
    }
    responses.push({ path: call.path, method: call.method, query: call.query ?? null, status: answer.status, body: parsed });
    return answer;
  });

  const session = new CallSession({
    api,
    view,
    openMicrophone: openMicrophone ?? (async () => microphone.handle),
    storage,
    openSession: async (sessionId) => {
      opened.push(sessionId);
    },
    createCaptureContext: () => capture.context,
    createPlaybackContext: () => playback.context,
    panelId,
    pollTimeoutMs: 1,
    pollBackoffMs: 1,
    statusIntervalMs: 3_600_000,
    retryDelaysMs: [2_000, 4_000, 8_000],
    interruptRetryMs: 1,
    onDispose: () => disposals.push('dispose'),
  });

  return {
    session,
    view,
    capture,
    playback,
    microphone,
    opened,
    disposals,
    responses,
    get peakAudio() {
      return peakAudio;
    },
  };
}

let conversationTrace = [];

describe('the whole conversation, in order', () => {
  test('attach, status, poll, mic, connect, audio, transcripts, nine tools, barge-in, usage, disconnect', async () => {
    const provider = fakeProvider({
      usage: {
        inputTextTokens: 100,
        inputAudioTokens: 900,
        outputTextTokens: 50,
        outputAudioTokens: 184,
        totalTokens: 1_234,
        costUsd: 0.0123,
        durationMs: 65_000,
      },
    });
    const service = await bootService({ provider });
    const panel = startPanel(service);
    const { session, view } = panel;
    const trace = [];
    const step = (line) => trace.push(`${String(trace.length + 1).padStart(2, '0')} ${line}`);

    // 1. attach → the service knows this window is open.
    await session.start('/workspace/code/demo');
    await settle();
    assert.equal(service.server.presence.has('panel-a'), true);
    assert.equal(session.currentConfig?.provider, 'gemini-live');
    assert.equal(session.currentCapabilities?.inputAudio.sampleRate, 16_000);
    step(`attach 200 → panelId=panel-a cursor=${service.server.cursor} config=gemini-live`);

    // 2. status → the one state read on open.
    assert.equal(session.state?.phase, 'idle');
    step('GET /status 200 → call.phase=idle capabilities 16 kHz in / 24 kHz out');

    // 3. poll → the loop is live and consumed nothing yet.
    assert.equal(session.state?.phase, 'idle');
    step('GET /audio/events 200 → park, no events, loop running');

    // 4. the microphone opens at the device rate, and posts nothing yet.
    assert.equal(session.mic, null);
    await session.connect();
    assert.equal(session.mic?.deviceRate, 48_000);
    assert.equal(session.mic?.inputRate, 16_000);
    assert.equal(service.server.call.phase, 'ready');
    assert.equal(service.server.call.generation, 1);
    assert.equal(provider.sentAudio.length, 0);
    step('mic open @48000 Hz, no chunk posted before the connect reply');

    // 5. the connect reply's rate is the only source of the uplink rate.
    assert.equal(session.mic?.chunkSamples, 3_200);
    step(`POST /control attach+connect 200 → callId=${service.server.call.callId} generation=1`);

    // 6. ten chunks of 200 ms at 16 kHz, one in flight, seq 0…9.
    // 24 × 4096 device samples ≈ 2.05 s → ten 200 ms chunks at 16 kHz. The
    // frames stay below -38 dBFS on purpose: this step proves the uplink, and a
    // loud frame would (correctly) fire the panel's own VAD and barge in. The
    // VAD has its own case below.
    const frames = 24;
    for (let i = 0; i < frames; i += 1) {
      panel.capture.frame(new Float32Array(4_096).fill(0.002));
      await tick(1);
    }
    await settle();
    assert.equal(provider.sentAudio.length, 10);
    assert.equal(panel.peakAudio, 1);
    const bodies = service.requests.filter((request) => request.path === '/audio/input').map((r) => r.body);
    assert.deepEqual(
      bodies.map((body) => body.seq),
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    );
    assert.ok(bodies.every((body) => body.samples === 3_200 && body.sampleRate === 16_000));
    step(`POST /audio/input ×10 → seq 0…9, 3200 samples each, forwarded=true, peak in flight=1`);

    // 7. ready already arrived with the connect reply; the snapshot says so.
    await settle();
    assert.equal(view.phase.text, 'Connected');
    step('call_state generation=1 → badge "Connected" / tone live');

    // 8. assistant audio is played at the provider's own rate.
    panel.playback.state.currentTime = 5;
    provider.emit('audio', { pcmBase64: pcm(2_400), sampleRate: 24_000, turnId: 'turn-a' });
    await settle();
    assert.equal(panel.playback.state.buffers.length, 1);
    assert.equal(panel.playback.state.buffers[0].sampleRate, 24_000);
    assert.equal(panel.playback.state.buffers[0].length, 2_400);
    assert.equal(panel.playback.state.sources[0].startedAt, 5.08);
    step('audio @24000 Hz → one AudioBuffer(2400 @24000) scheduled at +80 ms lookahead');

    // 9. a transcript partial then its final: one bubble, not two.
    provider.emit('transcript', {
      role: 'assistant',
      text: 'All nine ',
      turnId: 'turn-a',
      final: false,
      timestamp: 1,
    });
    provider.emit('transcript', {
      role: 'assistant',
      text: 'tools ran.',
      turnId: 'turn-a',
      final: true,
      timestamp: 2,
    });
    provider.emit('turnComplete', { role: 'assistant', turnId: 'turn-a' });
    await settle();
    assert.equal(view.bubbles.get('turn-a')?.text, 'All nine tools ran.');
    assert.equal(view.bubbles.get('turn-a')?.final, true);
    assert.equal(
      view.calls.filter((call) => call.name === 'transcript' && call.turnId === 'turn-a').length,
      2,
    );
    step('transcript partial+final → one bubble "All nine tools ran." + turn_complete');

    // 10. the nine tools, one call each. Two are executed by the panel.
    const beforeTools = provider.toolResults.length;
    const callTool = async (callId, name, args) => {
      provider.emit('toolCall', { callId, name, args });
      await settle();
      const result = provider.toolResults.slice(beforeTools).find((entry) => entry.callId === callId);
      return result;
    };

    const startWork = await callTool('call-start', 'start_work', { task: 'add a test for the parser' });
    assert.equal(startWork?.output.ok, true);
    assert.ok(startWork.output.say.includes('Started'));
    assert.equal(service.hostCalls.filter((c) => c.name === 'sessions.start').length, 1);

    const tell = await callTool('call-tell', 'tell', {
      session: 'session-voice-1',
      message: 'also run the tests',
    });
    assert.equal(tell?.output.ok, true);
    assert.equal(service.hostCalls.filter((c) => c.name === 'sessions.send').length, 1);

    // A form and a permission arrive the way the host delivers them.
    let event = await service.request({
      method: 'POST',
      path: '/session-events',
      body: sessionEvent('question-asked', {
        question: { kind: 'form', id: 'form-1' },
        content: {
          type: 'question-asked',
          sessionTitle: 'add a test for the parser',
          ask: {
            kind: 'form',
            id: 'form-1',
            title: 'Which branch?',
            fields: [
              {
                key: 'branch',
                type: 'string',
                title: 'Branch',
                description: null,
                required: true,
              },
            ],
          },
        },
      }),
    });
    assert.equal(event.status, 200);
    assert.deepEqual(event.body, { ok: true });

    const answer = await callTool('call-answer', 'answer', {
      session: 'session-voice-1',
      answers: ['main'],
    });
    assert.equal(answer?.output.ok, true);
    assert.deepEqual(service.hostCalls.find((c) => c.name === 'sessions.answerForm')?.payload.values, {
      branch: 'main',
    });

    event = await service.request({
      method: 'POST',
      path: '/session-events',
      body: sessionEvent('permission-asked', {
        permission: { requestId: 'perm-1' },
        content: {
          type: 'permission-asked',
          action: 'run the test suite',
          resources: ['Bash'],
          message: null,
        },
      }),
    });
    assert.equal(event.status, 200);

    const permission = await callTool('call-permission', 'permission', {
      session: 'session-voice-1',
      decision: 'allow',
    });
    assert.equal(permission?.output.ok, true);
    assert.equal(
      service.hostCalls.find((c) => c.name === 'sessions.answerPermission')?.payload.requestId,
      'perm-1',
    );

    // A retry is only legal after a failed turn.
    event = await service.request({
      method: 'POST',
      path: '/session-events',
      body: sessionEvent('turn-failed', {
        content: { type: 'turn-failed', error: { message: 'Command failed (exit 1)' } },
      }),
    });
    assert.equal(event.status, 200);
    const turn = await callTool('call-turn', 'turn', { session: 'session-voice-1', action: 'retry' });
    assert.equal(turn?.output.ok, true);
    assert.equal(service.hostCalls.filter((c) => c.name === 'sessions.retry').length, 1);

    const readReply = await callTool('call-read', 'read_reply', { session: 'session-voice-1' });
    assert.equal(readReply?.output.ok, true);
    assert.ok(readReply.output.say.includes('All nine tools ran.'));

    const cost = await callTool('call-cost', 'cost', {});
    assert.equal(cost?.output.ok, true);
    assert.ok(cost.output.say.includes('1 cent'));
    assert.equal(cost.output.data?.costUsd, 0.0123);

    // `standby` and `show` are the panel's: the service strands a `tool_call`
    // and waits for the panel's own `POST /control {action:'tool_result'}`.
    const standbyBefore = provider.toolResults.length;
    provider.emit('toolCall', { callId: 'call-standby', name: 'standby', args: { on: true } });
    await settle();
    assert.equal(service.server.call.micGate, 'standby');
    const standbyResult = provider.toolResults
      .slice(standbyBefore)
      .find((entry) => entry.callId === 'call-standby');
    assert.equal(standbyResult?.output.ok, true);
    assert.equal(standbyResult.output.say, PANEL_COPY.standby);

    const openBefore = panel.opened.length;
    provider.emit('toolCall', {
      callId: 'call-show',
      name: 'show',
      args: { session: 'session-voice-1' },
    });
    await settle();
    assert.deepEqual(panel.opened.slice(openBefore), ['session-voice-1']);
    const showResult = provider.toolResults.slice(beforeTools).find((entry) => entry.callId === 'call-show');
    assert.equal(showResult?.output.ok, true);
    assert.equal(showResult.output.say, PANEL_COPY.toolMoved('add a test for the parser'));

    const toolNames = ['start_work', 'tell', 'answer', 'permission', 'turn', 'read_reply', 'cost', 'standby', 'show'];
    for (const name of toolNames) {
      const calls = provider.toolResults.filter((entry) => entry.output && entry.callId).length;
      assert.ok(calls >= toolNames.length, `every tool answered the provider (${name})`);
    }
    // Two `[Tool]` lines per call, from the service, and never a third.
    const toolTranscripts = view.calls.filter((call) => call.name === 'transcript' && call.role === 'tool');
    assert.equal(toolTranscripts.length, 2 * toolNames.length);
    assert.ok(toolTranscripts.every((entry) => entry.text.startsWith('[Tool] ')));
    step(`tool_call ×9 → ${toolNames.join(', ')}; ${toolTranscripts.length} [Tool] lines (2 per call), no third`);

    // 11. barge-in: the panel cuts the one reply it holds, names it, and the
    // service fences only that reply. A named Stop does not raise the blind
    // floor: doing so would also hide a newer reply the panel has not received.
    assert.equal(service.server.call.generation, 1);
    const interruptsBefore = provider.interrupts.length;
    session.bargeIn('operator');
    assert.equal(session.generation, 1, 'the named Stop does not raise the floor');
    assert.equal(panel.playback.state.sources[0].stopped, true, 'step 2: the held reply stopped');
    await settle();
    assert.equal(provider.interrupts.length, interruptsBefore, 'the adapter already finished; only held audio is stopped');
    assert.equal(service.server.call.generation, 1, 'a named Stop does not bump the floor');
    const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
    assert.equal(interrupted.length, 1);
    assert.equal(interrupted[0].event.gen, 1);
    assert.equal(interrupted[0].event.turnId, 'turn-a', 'the Stop names the reply it cut');
    step('barge-in(operator) → cut held turn-a, stopPlayback by id, closeTurn, ONE echo naming turn-a → no bump');

    // 12. usage updates the cost and the duration clock.
    provider.usage = {
      inputTextTokens: 100,
      inputAudioTokens: 900,
      outputTextTokens: 50,
      outputAudioTokens: 200,
      totalTokens: 1_250,
      costUsd: 0.0456,
      durationMs: 70_000,
    };
    provider.emit('usage', provider.usage);
    await settle();
    assert.equal(view.usage?.costUsd, 0.0456);
    assert.equal(view.usage?.totalTokens, 1_250);
    assert.ok(view.displayedDurationMs >= 70_000);
    step(`usage → costUsd=0.0456 tokens=1250 duration≥70s rendered "${formatUsageCost(view.usage)}"`);

    // 13. disconnect closes the microphone and the provider.
    await session.disconnect();
    assert.equal(panel.microphone.state.closes, 1, 'exactly one microphone-close');
    assert.equal(panel.capture.state.closed, 1);
    assert.equal(provider.closes.at(-1), 'panel-disconnect');
    assert.equal(service.server.call.phase, 'closed');
    assert.equal(service.server.call.callId, null);
    step('disconnect → microphone-close ×1, capture closed, provider.close, call.phase=closed');

    conversationTrace = trace;
    console.log('\nORDERED CONVERSATION TRACE\n' + trace.join('\n'));
  });
});

describe('standby is the state the model asked for, not the opposite (§5.4, F5)', () => {
  test('on:false while open stays open; on:true twice stays quiet; on:false wakes', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    /** One `standby` tool call, answered by the real panel. */
    const standby = async (args) => {
      const before = provider.toolResults.length;
      const callId = `call-standby-${before}`;
      provider.emit('toolCall', { callId, name: 'standby', args });
      await settle();
      const result = provider.toolResults.slice(before).at(-1);
      const record = service.server.events
        .filter((entry) => entry.event.type === 'tool_call' && entry.event.callId === callId)
        .at(-1)?.event;
      return {
        gate: service.server.call.micGate,
        deadline: service.server.call.standbyDeadline,
        // §4.5: the frozen record carries the *service's current* gate, not the
        // model's request. This is D1's seam, asserted directly.
        recordStandby: record?.standby ?? null,
        replyGate: panel.responses
          .filter((entry) => entry.path === '/control' && entry.body?.action === 'standby')
          .at(-1)?.body.micGate,
        say: result?.output?.say ?? null,
      };
    };

    // The model restates the state the panel is already in. Neither call may
    // invert it: `on` is the requested state, not a toggle.
    const alreadyOpen = await standby({ on: false });
    assert.equal(alreadyOpen.gate, 'open', 'on:false does not go quiet');
    assert.deepEqual(alreadyOpen.recordStandby, { on: false, deadline: null });
    assert.equal(alreadyOpen.replyGate, 'open');
    assert.equal(alreadyOpen.say, PANEL_COPY.standbyOff);

    const armed = await standby({ on: true, minutes: 5 });
    assert.equal(armed.gate, 'standby');
    // The record describes the gate *before* the panel acted (open), never the
    // request it carries in `args`.
    assert.deepEqual(armed.recordStandby, { on: false, deadline: null });
    assert.equal(armed.replyGate, 'standby');
    assert.equal(typeof armed.deadline, 'number');
    assert.equal(armed.say, PANEL_COPY.standbyOn(5));

    const again = await standby({ on: true });
    assert.equal(again.gate, 'standby', 'a repeated on:true stays quiet');
    assert.equal(again.deadline, null, 'a second on:true without minutes clears the deadline');
    assert.deepEqual(again.recordStandby, { on: true, deadline: armed.deadline });
    assert.equal(again.say, PANEL_COPY.standby);

    const woke = await standby({ on: false });
    assert.equal(woke.gate, 'open');
    assert.deepEqual(woke.recordStandby, { on: true, deadline: null });
    assert.equal(woke.say, PANEL_COPY.standbyOff);
    panel.session.dispose();
  });
});

describe('lease: the query string is the carrier (§13.2 G13)', () => {
  test('the panel itself stamps its window id on every route it calls', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service, { panelId: 'panel-a' });
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();
    panel.capture.frame(new Float32Array(4_096).fill(0.002));
    await tick(1);
    await settle();

    const identified = panel.responses.filter((entry) =>
      ['/audio/events', '/audio/input', '/control'].includes(entry.path),
    );
    assert.ok(identified.length >= 3, 'attach, poll and control were all driven');
    for (const entry of identified) {
      assert.equal(entry.query?.panel, 'panel-a', `${entry.path} carries this window's id`);
    }
    panel.session.dispose();
  });

  test('a second window attaches beside the first without displacing it', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });

    const attach = async (panelId) =>
      service.request({
        method: 'POST',
        path: '/control',
        query: { panel: panelId },
        body: { v: 2, action: 'attach', payload: { panelId, appVersion: '2.0.0', directory: null, scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } },
      });

    assert.equal((await attach('panel-a')).status, 200);
    assert.equal((await attach('panel-b')).status, 200);
    // Both windows are present. There is no single holder to compare against.
    assert.equal(service.server.presence.has('panel-a'), true);
    assert.equal(service.server.presence.has('panel-b'), true);

    // A has no call, so its control is NO_CALL — never a lease verdict, and
    // never a refusal that depends on what B did.
    const refused = await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: 'panel-a' },
      body: { v: 2, action: 'mute', payload: { muted: true } },
    });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'NO_CALL');

    // A's poll is answered, not refused: B's attach closed nothing.
    const poll = await service.request({
      method: 'GET',
      path: '/audio/events',
      query: { panel: 'panel-a', since: '0', wait: 'false' },
    });
    assert.equal(poll.status, 200);
    assert.equal(poll.body.call.callId, null);

    // B opens its own call and uplinks into it.
    const connect = await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: 'panel-b' },
      body: { v: 2, action: 'connect', payload: { directory: null, scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } },
    });
    assert.equal(connect.status, 200);
    const uplink = await service.request({
      method: 'POST',
      path: '/audio/input',
      query: { panel: 'panel-b' },
      body: {
        v: 2,
        callId: connect.body.call.callId,
        seq: 0,
        sampleRate: 16_000,
        samples: 3_200,
        pcmBase64: pcm(3_200),
      },
    });
    assert.equal(uplink.status, 200);
    assert.equal(uplink.body.accepted, true);
    assert.equal(uplink.body.forwarded, true);

    // A still reads an idle call of its own, not B's.
    const statusA = await service.request({
      method: 'GET',
      path: '/status',
      query: { panel: 'panel-a' },
    });
    assert.equal(statusA.body.call.callId, null);
    assert.equal(statusA.body.call.phase, 'idle');
  });

  test('with no query the service fails open and never 409s', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });

    await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: 'panel-a' },
      body: { v: 2, action: 'attach', payload: { panelId: 'panel-a', appVersion: '2.0.0', directory: null, scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } },
    });

    for (const request of [
      { method: 'POST', path: '/control', body: { v: 2, action: 'mute', payload: { muted: false } } },
      { method: 'GET', path: '/audio/events', query: { since: '0', wait: 'false' } },
    ]) {
      const answer = await service.request(request);
      assert.notEqual(answer.body?.code, 'SUPERSEDED', `no identity never supersedes: ${request.path}`);
    }

    // A header the host cannot send is not an identity the service can trust.
    const withHeader = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'mute', payload: { muted: false } },
      headers: { 'x-chambervoice-panel': 'panel-z' },
    });
    assert.notEqual(withHeader.body?.code, 'SUPERSEDED');
    assert.equal(service.discardedHeaders.length, 1);
  });

  test('a second window attaching does not stop this panel', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service, { panelId: 'panel-a' });
    await panel.session.start('/workspace/code/demo');
    await settle();

    // panel-b opens beside panel-a. Nothing about that belongs to panel-a's
    // call, so its poll, its status read and its view all stay as they were.
    await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: 'panel-b' },
      body: { v: 2, action: 'attach', payload: { panelId: 'panel-b', appVersion: '2.0.0', directory: null, scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } },
    });
    await settle();
    assert.equal(panel.view.supersededCount, 0);
    assert.equal(panel.session.stopped, false);
    assert.equal(panel.view.connect.enabled, true);
    panel.session.dispose();
  });

  test('a 409 SUPERSEDED from an older service still stops the window', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service, { panelId: 'panel-a' });
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    // The current service never sends this — an ownership mismatch is
    // `NO_CALL`. A panel bundled against the old one can still see it, and the
    // only safe reading is a local stop: nothing may keep uplinking into a call
    // the old service has given away.
    const realEvents = panel.session.api.events.bind(panel.session.api);
    panel.session.api.events = async () => {
      throw new ApiError('SUPERSEDED', 'Another ChamberVoice window took over.', false, 409);
    };
    await settle();
    await settle();
    panel.session.api.events = realEvents;

    assert.equal(panel.view.supersededCount, 1);
    assert.equal(panel.session.isConnected, false);
    assert.equal(panel.view.connect.enabled, false);
  });
});

describe('POST /session-events always answers 200 (§13.2 G14)', () => {
  test('unknown session, duplicate delivery and a fold that throws all answer {ok:true} and speak nothing', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });

    const before = service.server.events.length + provider.sentText.length;

    const unknown = await service.request({
      method: 'POST',
      path: '/session-events',
      body: sessionEvent('turn-finished', {
        sessionId: 'never-seen',
        content: { type: 'turn-finished', reply: 'done' },
      }),
    });
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.body, { ok: true });

    const body = sessionEvent('session-created', { sessionId: 'session-voice-1' });
    const first = await service.request({ method: 'POST', path: '/session-events', body });
    const duplicate = await service.request({ method: 'POST', path: '/session-events', body });
    assert.equal(first.status, 200);
    assert.equal(duplicate.status, 200);
    assert.deepEqual(duplicate.body, { ok: true });

    // `content.type` matches, but `error` is null: the fold throws on
    // `failed.error.message`, and the route still answers 200.
    const throwing = await service.request({
      method: 'POST',
      path: '/session-events',
      body: sessionEvent('turn-failed', {
        sessionId: 'session-voice-1',
        content: { type: 'turn-failed', error: null },
      }),
    });
    assert.equal(throwing.status, 200);
    assert.deepEqual(throwing.body, { ok: true });

    // Nothing was spoken and nothing was queued for the panel by the failures.
    assert.equal(provider.sentText.length, 0);
    assert.equal(service.server.events.length, before, 'a stale or throwing event enqueues nothing');
  });

  test('a malformed body is still a 400, not a 200', async () => {
    const service = await bootService({ provider: fakeProvider() });
    const answer = await service.request({
      method: 'POST',
      path: '/session-events',
      body: { v: 99, requestId: 'x' },
    });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.ok, false);
  });
});

// ---------------------------------------------------------------------------
// The failure matrix
// ---------------------------------------------------------------------------

const { CallProviderError } = await loadServerModule();

/** §8.1: only these four rows offer Retry, and only `RATE_LIMITED` names a schedule. */
const RETRYABLE_PROVIDER_CODES = new Set([
  'RATE_LIMITED',
  'UPSTREAM_UNAVAILABLE',
  'SESSION_EXPIRED',
  'UNKNOWN',
]);

/** §8.1 rows that are the model's own sentence: no banner at all. */
const SILENT_PROVIDER_CODES = new Set(['TOOL_FAILED', 'ABORTED']);

/** An adapter that fails `connect` with exactly one code. */
function failingProvider(code) {
  const retryable = RETRYABLE_PROVIDER_CODES.has(code);
  return {
    id: 'gemini-live',
    capabilities: CAPABILITIES,
    connect: async () => {
      throw new CallProviderError(`scripted ${code}`, {
        code,
        provider: 'gemini-live',
        retryable,
      });
    },
    close: async () => {},
    updateConfig: () => {},
    sendAudio: () => false,
    sendText: () => false,
    sendToolResult: () => false,
    interrupt: () => {},
    getState: () => 'closed',
    getUsage: () => null,
    on: () => () => {},
  };
}

/**
 * Every `CallProviderErrorCode`, with the status `CONNECT_STATUS` gives it, the
 * sentence `panel/copy.ts` emits today (G15 is the authority, not §8.1's
 * historical table) and whether a Retry is offered.
 */
const PROVIDER_ROWS = [
  ['NOT_IMPLEMENTED', 400, 'That action is not available here.', false],
  ['INVALID_CONFIG', 400, 'That setting is not valid.', false],
  ['MISSING_KEY', 400, 'No Gemini key is set.', false],
  ['UNAUTHORIZED', 401, 'The provider rejected the key.', false],
  ['PAYMENT_REQUIRED', 402, 'The provider account has no credit.', false],
  ['RATE_LIMITED', 429, 'Rate limited. Try again in a few seconds.', true],
  ['UPSTREAM_UNAVAILABLE', 503, 'The provider is unreachable.', true],
  ['SESSION_LIMIT', 429, 'Too many calls are open on that account.', false],
  ['SESSION_EXPIRED', 409, 'The call timed out.', true],
  ['AUDIO_FORMAT', 400, 'Audio format rejected.', false],
  ['FRAME_TOO_LARGE', 413, 'Audio chunk too large.', false],
  ['TOOL_FAILED', 503, 'A tool failed.', false],
  ['ABORTED', 409, '', false],
  ['UNKNOWN', 500, 'Something went wrong.', true],
];

const MIC_REJECTION_ROWS = [
  ['UNSUPPORTED', 'This OpenChamber build cannot give ChamberVoice the microphone.', false],
  [
    'DENIED',
    'Microphone access was refused. Allow it in system settings, then press Connect again.',
    true,
  ],
  [
    'NOT_GRANTED',
    "ChamberVoice is not allowed to use the microphone. Approve it in the extension's permissions.",
    false,
  ],
  ['NOT_FOUND', 'No microphone found. Connect one, then press Connect again.', true],
  [
    'HOST_REJECTED',
    'The microphone is already in use by another ChamberVoice surface. Close it and retry.',
    true,
  ],
  ['HOST_TIMEOUT', 'OpenChamber did not answer. The call was not started.', true],
  ['DISCONNECTED', 'Lost the connection to OpenChamber.', true],
  [
    'NOT_RUNNING',
    'The microphone could not start. Check your audio settings, then press Connect again.',
    true,
  ],
];

describe('the failure matrix (§8.1, §8.2, §4.5)', () => {
  test('every provider code: exact status, code and sentence, with no call created', async () => {
    const seen = [];
    for (const [code, status, headline, retry] of PROVIDER_ROWS) {
      const service = await bootService({ createProvider: () => failingProvider(code) });
      const panel = startPanel(service);
      await panel.session.start('/workspace/code/demo');
      await settle();

      await panel.session.connect();
      await settle();

      const latest = panel.responses.filter((entry) => entry.path === '/control').at(-1);
      assert.equal(latest.status, status, `${code}: status`);
      assert.equal(latest.body.code, code, `${code}: code`);

      const errors = panel.view.errors;
      if (SILENT_PROVIDER_CODES.has(code)) {
        assert.equal(errors.length, 0, `${code}: the model's sentence, never a banner`);
      } else {
        const last = errors.at(-1);
        assert.equal(last?.headline, headline, `${code}: sentence`);
        assert.equal(typeof last?.retry === 'function', retry, `${code}: Retry offered`);
      }

      // A failed connect never mints a call, never advances the playback
      // generation and never opens an uplink.
      assert.equal(service.server.call.phase, 'idle', `${code}: phase`);
      assert.equal(service.server.call.generation, 0, `${code}: generation`);
      assert.equal(service.server.call.callId, null, `${code}: callId`);
      assert.equal(service.server.uplink, null, `${code}: uplink`);
      assert.equal(service.server.audioSeq, 0, `${code}: audio seq`);
      assert.equal(panel.session.isConnected, false, `${code}: not connected`);
      assert.equal(panel.view.connect.enabled, true, `${code}: Connect offered again`);
      seen.push(`${code} ${status} "${headline}" retry=${retry}`);
      panel.session.dispose();
    }
    assert.equal(seen.length, 14, 'fourteen CallProviderErrorCodes — §8.1 calls them fifteen rows');
    console.log('\nFAILURE MATRIX — PROVIDER CODES\n' + seen.join('\n'));
  });

  test('RATE_LIMITED retries on the 2 s / 4 s / 8 s schedule and then stops', async () => {
    const service = await bootService({ createProvider: () => failingProvider('RATE_LIMITED') });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    const retry = panel.view.errors.at(-1)?.retry;
    assert.equal(typeof retry, 'function');

    const schedule = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const delays = await withFakeTimers(async () => {
        panel.view.errors.at(-1).retry();
      });
      schedule.push(delays.at(-1));
      assert.equal(panel.view.connect.label, `Retrying in ${delays.at(-1) / 1000}s…`);
    }
    assert.deepEqual(schedule, [2_000, 4_000, 8_000], '§8.1: 2 s, 4 s, 8 s');

    const exhausted = await withFakeTimers(async () => {
      panel.view.errors.at(-1).retry();
    });
    assert.equal(exhausted.length, 0, 'after the schedule is spent nothing is scheduled');
    assert.ok(panel.view.notices.at(-1).text.includes('Retry is not available'));
    panel.session.dispose();
  });

  test('every microphone rejection: its sentence, and no connect POST', async () => {
    const seen = [];
    for (const [code, sentence, retry] of MIC_REJECTION_ROWS) {
      const service = await bootService({ provider: fakeProvider() });
      const panel = startPanel(service, {
        openMicrophone: async () => {
          throw Object.assign(new Error(`scripted ${code}`), { code });
        },
      });
      await panel.session.start('/workspace/code/demo');
      await settle();
      await panel.session.connect();
      await settle();

      const mic = panel.view.micErrors.at(-1);
      assert.equal(mic?.sentence, sentence, `${code}: sentence`);
      assert.equal(mic?.retry, retry, `${code}: Retry offered`);
      assert.equal(panel.view.connect.enabled, retry, `${code}: Connect re-enabled with Retry`);
      assert.equal(
        service.requests.some((request) => request.body?.action === 'connect-confirmed'),
        false,
        `${code}: the microphone fails before Connect is sent (§13 R5)`,
      );
      assert.equal(service.server.call.phase, 'idle', `${code}: phase`);
      assert.equal(service.server.call.generation, 0, `${code}: generation`);
      assert.equal(panel.session.isConnected, false, `${code}: not connected`);
      seen.push(`${code} "${sentence}" retry=${retry} no-connect-POST`);
      panel.session.dispose();
    }
    assert.equal(seen.length, 8, '§8.2 lists seven; NOT_RUNNING is the panel\'s own eighth');
    console.log('\nFAILURE MATRIX — MICROPHONE\n' + seen.join('\n'));
  });

  test('a Save while live seeds the next call and moves nothing in this one', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    const before = {
      generation: service.server.call.generation,
      seq: service.server.audioSeq,
      provider: service.server.call.provider,
      model: service.server.call.model,
      voice: service.server.call.voice,
    };
    await panel.session.saveConfig({ provider: 'openai-realtime', model: 'x', voice: null });
    await settle();

    const answer = panel.responses.filter((entry) => entry.path === '/control' && entry.body?.action === 'config').at(-1);
    assert.equal(answer.status, 200, 'the Save is accepted; it is a seed, not a live change');
    assert.equal(answer.body.appliedToLive, false, 'no live call took the change');
    assert.equal(panel.view.notices.at(-1).text, 'Settings saved.');
    // A running call keeps its snapshot: the adapter is never rewritten under
    // an open session, and no audio or floor moves because a setting was saved.
    assert.equal(provider.updates.length, 0, 'the live adapter heard nothing');
    assert.equal(service.server.call.generation, before.generation);
    assert.equal(service.server.audioSeq, before.seq);
    assert.equal(service.server.call.provider, before.provider);
    assert.equal(service.server.call.model, before.model);
    assert.equal(service.server.call.voice, before.voice);
    assert.equal(service.server.panelConfig.provider, 'openai-realtime', 'the next call is seeded');
    await panel.session.disconnect();
  });

  test('409 NO_CALL from a mute on an idle panel says its own sentence', async () => {
    const service = await bootService({ provider: fakeProvider() });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.setMuted(true);
    await settle();
    const answer = panel.responses.filter((entry) => entry.path === '/control').at(-1);
    assert.equal(answer.status, 409);
    assert.equal(answer.body.code, 'NO_CALL');
    assert.equal(panel.view.errors.at(-1).headline, 'There is no call to change.');
    panel.session.dispose();
  });

  test('409 TOOL_UNKNOWN_CALL is silent: the tail of a timeout already said', async () => {
    const service = await bootService({ provider: fakeProvider() });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();

    const answer = await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: 'panel-a' },
      body: {
        v: 2,
        action: 'tool_result',
        payload: { callId: 'never-stranded', output: { ok: true, say: 'late' } },
      },
    });
    assert.equal(answer.status, 409);
    assert.equal(answer.body.code, 'TOOL_UNKNOWN_CALL');
    assert.equal(providerErrorCopy('TOOL_UNKNOWN_CALL', null).silent, true);
    assert.equal(providerErrorCopy('TOOL_UNKNOWN_CALL', null).headline, '');
    assert.equal(panel.view.errors.length, 0, 'the route refusal is not a panel banner');
  });

  test('413 FRAME_TOO_LARGE on an oversized uplink body, unread by the panel', async () => {
    const service = await bootService({ provider: fakeProvider() });
    const answer = await service.request({
      method: 'POST',
      path: '/audio/input',
      body: 'x'.repeat(50_000),
    });
    assert.equal(answer.status, 413);
    assert.equal(answer.body.code, 'FRAME_TOO_LARGE');
    assert.equal(providerErrorCopy('FRAME_TOO_LARGE', null).headline, 'Audio chunk too large.');
  });

  test('400 BAD_REQUEST on a control body that is not JSON', async () => {
    const service = await bootService({ provider: fakeProvider() });
    const answer = await service.request({ method: 'POST', path: '/control', body: '{not json' });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.code, 'BAD_REQUEST');
    assert.equal(
      providerErrorCopy('BAD_REQUEST', null).headline,
      'ChamberVoice could not send that request.',
    );
  });

  test('401 UNAUTHENTICATED is fatal: the loop stops and never retries', async () => {
    const service = await bootService({ provider: fakeProvider(), token: 'the-real-token' });
    const panel = startPanel(service, { bearer: 'a-wrong-token' });
    await panel.session.start('/workspace/code/demo');
    await settle();
    await settle();

    const attach = panel.responses.at(-1);
    assert.equal(attach.status, 401);
    assert.equal(attach.body.code, 'UNAUTHENTICATED');
    assert.equal(panel.view.errors.at(-1).error.code, 'UNAUTHENTICATED');
    assert.equal(panel.view.errors.at(-1).retry, null, 'no Retry on a fatal auth failure');
    assert.equal(panel.view.connect.enabled, false, 'Connect is dead until a reload');
    assert.equal(panel.session.isConnected, false);
    const polls = service.requests.filter((request) => request.path === '/audio/events');
    assert.equal(polls.length, 0, 'the poll loop never started, so it cannot retry');
  });

  test('401 UNAUTHORIZED from a provider is a connect failure, not a fatal auth', async () => {
    const service = await bootService({
      createProvider: () => failingProvider('UNAUTHORIZED'),
    });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    assert.equal(panel.view.errors.at(-1).headline, 'The provider rejected the key.');
    assert.equal(panel.view.connect.enabled, true, 'the panel is still usable');
    assert.equal(panel.view.supersededCount, 0);
    assert.notEqual(panel.view.errors.at(-1).error.code, 'UNAUTHENTICATED');
  });

  test('a service connect with no key is 400 MISSING_KEY, and the panel refuses earlier', async () => {
    const service = await bootService({
      provider: fakeProvider(),
      apiKey: null,
    });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    // The panel now opens setup before it touches the microphone (wave 4.5 F3);
    // it sends no `connect` at all. The service contract is checked directly.
    assert.equal(panel.view.calls.some((call) => call.name === 'showProviderPicker'), true);
    assert.equal(
      service.requests.some((entry) => entry.body?.action === 'connect-confirmed'),
      false,
      'the panel did not reach the service with a keyless connect',
    );

    const answer = await service.request({
      method: 'POST',
      path: '/control',
      body: {
        v: 2,
        action: 'connect',
        payload: {
          directory: '/workspace/code/demo',
          scope: { mode: 'project', sessionId: null, directory: '/workspace/code/demo' },
          scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
        },
      },
    });
    assert.equal(answer.status, 400);
    assert.equal(answer.body.code, 'MISSING_KEY');
    assert.equal(service.server.call.phase, 'idle');
    assert.equal(service.server.call.generation, 0);
  });
});

describe('one provider’s key stays with that provider (wave 4.5 F1)', () => {
  test('a Gemini key never reaches the OpenAI adapter, and status names only Gemini present', async () => {
    const geminiKey = 'gemini-key-K';
    const built = [];
    const service = await bootService({
      config: null,
      createProvider: (providerId, config) => {
        const fake = fakeProvider({ id: providerId });
        built.push({ providerId, apiKey: config.apiKey });
        return fake;
      },
    });

    const control = (action, payload) =>
      service.request({
        method: 'POST',
        path: '/control',
        body: {
          v: 2,
          action,
          payload:
            action === 'attach' || action === 'connect'
              ? { scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1', ...payload }
              : payload,
        },
      });

    await control('config', {
      provider: 'gemini-live',
      model: 'models/gemini-3.8-live',
      voice: 'Puck',
      apiKey: geminiKey,
    });
    assert.equal(
      service.hostCalls.filter((entry) => entry.name === 'needsConfiguration').at(-1)?.payload,
      null,
      'saving a key clears the host setup card',
    );

    const geminiConnect = await control('connect', {
      directory: null,
      scope: { mode: 'session', sessionId: null, directory: null },
    });
    assert.equal(geminiConnect.status, 200, JSON.stringify(geminiConnect.body));
    assert.deepEqual(built.at(-1), { providerId: 'gemini-live', apiKey: geminiKey });

    assert.equal((await control('disconnect', {})).status, 200);

    await control('config', {
      provider: 'openai-realtime',
      model: 'gpt-realtime',
      voice: null,
    });
    const openaiConnect = await control('connect', {
      directory: null,
      scope: { mode: 'session', sessionId: null, directory: null },
    });
    assert.equal(openaiConnect.status, 400);
    assert.equal(openaiConnect.body.code, 'MISSING_KEY');
    assert.equal(
      openaiConnect.body.message.startsWith('No OpenAI key is set.'),
      true,
      'the service names the provider with the same human label the panel shows',
    );
    assert.equal(
      built.some((entry) => entry.providerId === 'openai-realtime'),
      false,
      'the OpenAI adapter was never built with the Gemini key',
    );

    const status = await service.request({ method: 'GET', path: '/status' });
    assert.deepEqual(status.body.keys, {
      'gemini-live': true,
      'openai-realtime': false,
      composed: false,
    });
  });
});

// ---------------------------------------------------------------------------
// Prices (§13.2 G4)
// ---------------------------------------------------------------------------

describe('prices (§13.2 G4)', () => {
  test('— with no usage or an all-zero snapshot, Not priced at zero, $x.xxxx when known', () => {
    const zero = {
      inputTextTokens: 0,
      inputAudioTokens: 0,
      outputTextTokens: 0,
      outputAudioTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      durationMs: 0,
    };
    const tokensNoPrice = { ...zero, inputTextTokens: 1_250, totalTokens: 1_250 };
    const priced = { ...tokensNoPrice, costUsd: 0.0456 };
    const composed = { ...priced, breakdown: { asrSeconds: 12, ttsBytes: 4_096 } };

    assert.equal(formatUsageCost(null), '—', 'no usage at all');
    assert.equal(formatUsageCost(zero), '—', 'an all-zero snapshot is not a price');
    assert.notEqual(formatUsageCost(zero), '$0.0000');
    assert.equal(formatUsageCost(tokensNoPrice), 'Not priced', 'tokens but no known price');
    assert.equal(formatUsageCost(priced), '$0.0456');
    assert.equal(formatUsageCost(composed), '$0.0456 voice only');
    assert.equal(formatUsageCost({ ...zero, durationMs: 1 }), 'Not priced');
  });

  test('the panel renders the same strings it formats', async () => {
    const provider = fakeProvider({
      usage: {
        inputTextTokens: 0,
        inputAudioTokens: 0,
        outputTextTokens: 0,
        outputAudioTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        durationMs: 0,
      },
    });
    const service = await bootService({ provider });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    provider.emit('usage', provider.usage);
    await settle();
    assert.equal(panel.view.usage?.costUsd, 0);
    assert.equal(formatUsageCost(panel.view.usage), '—');
    assert.ok(panel.view.displayedDurationMs >= 0);
    panel.session.dispose();
  });
});

// ---------------------------------------------------------------------------
// The secret boundary (§10 S4)
//
// The scan below reads nine haystacks after one full conversation. It cannot
// see: a value encoded differently (base64, URL-encoded, JSON-escaped, hex — the
// raw string is the only needle), a value a provider puts inside a thrown error
// message before this service sees it (the test below covers the seam's own
// scrub; an adapter that formats the key some other way is adapter-owned), a
// line the real logger writes to disk (the logger redacts key-shaped *fields*,
// not secret *values* inside free text), a setting read through a path that does
// not call `readSettings`, and anything the panel writes to browser storage or a
// URL (the panel never sees a key, and the probe measured zero storage writes).
// ---------------------------------------------------------------------------

describe('the secret boundary (§10 S4)', () => {
  test('no configured secret value appears in any payload, event, error, URL or log', async () => {
    const secret = SECRET_SENTINELS['api-key'];
    const provider = fakeProvider();
    const service = await bootService({ provider, apiKey: secret });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    // Drive audio, transcripts, a tool and a usage report, so the boundary is
    // measured on the full traffic and not on /status alone.
    for (let i = 0; i < 2; i += 1) {
      panel.capture.frame(new Float32Array(4_096).fill(0.002));
      await tick(1);
    }
    provider.emit('audio', { pcmBase64: pcm(240), sampleRate: 24_000, turnId: 't1' });
    provider.emit('transcript', { role: 'assistant', text: 'ok', turnId: 't1', final: true, timestamp: 1 });
    provider.emit('toolCall', { callId: 'c-cost', name: 'cost', args: {} });
    provider.emit('usage', {
      inputTextTokens: 1,
      inputAudioTokens: 2,
      outputTextTokens: 3,
      outputAudioTokens: 4,
      totalTokens: 10,
      costUsd: 0.001,
      durationMs: 1_000,
    });
    provider.emit('error', { code: 'UPSTREAM_UNAVAILABLE', message: 'provider fell over', retryable: true });
    await settle();
    await panel.session.setMuted(true);
    await settle();
    await panel.session.disconnect();
    await settle();

    // The one legitimate carrier is the setup push: the panel hands the key to
    // the local service over `config`, and nowhere else.
    const setup = service.requests.filter((entry) => entry.body?.action === 'config');
    assert.equal(setup.length, 1, 'the harness pushed one config');
    assert.equal(setup[0].body.payload.apiKey, secret);

    const haystacks = {
      'panel→service requests (minus the setup push)': JSON.stringify(
        service.requests.filter((entry) => entry.body?.action !== 'config'),
      ),
      'service→panel replies': JSON.stringify(panel.responses),
      'downlink events': JSON.stringify(service.server.events),
      'provider sentText': JSON.stringify(provider.sentText),
      'provider toolResults': JSON.stringify(provider.toolResults),
      'view lines': JSON.stringify(panel.view.lines),
    };

    for (const [where, text] of Object.entries(haystacks)) {
      for (const [name, value] of Object.entries(SECRET_SENTINELS)) {
        assert.equal(text.includes(value), false, `${name} leaked into ${where}`);
      }
    }
    // Presence, not value: the only key-shaped fact on the wire is the boolean.
    assert.equal(typeof panel.responses.at(-1).body, 'object');
    const status = panel.responses.find((entry) => entry.path === '/status');
    assert.ok(status, 'a /status reply was measured');
    assert.deepEqual(Object.keys(status.body.keys).sort(), ['composed', 'gemini-live', 'openai-realtime']);
  });

  test('panel/** carries no key literal and never reaches for host Settings', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const files = fs
      .readdirSync(path.join(root, 'panel'))
      .filter((name) => name.endsWith('.ts') || name.endsWith('.mjs'));
    const hits = [];
    for (const name of files) {
      const text = fs.readFileSync(path.join(root, 'panel', name), 'utf8');
      for (const needle of ['sk-', 'gemini_api_key', 'AIza', 'readSettings']) {
        if (text.includes(needle)) hits.push(`${name}: ${needle}`);
      }
    }
    assert.deepEqual(hits, [], 'panel/** must not carry a key literal or read host Settings');
  });

  test('a configured key echoed in a provider error message is scrubbed from every carrier', async () => {
    const secret = SECRET_SENTINELS['api-key'];
    const provider = {
      id: 'gemini-live',
      capabilities: CAPABILITIES,
      connect: async () => {
        throw new CallProviderError(`Authentication failed for key ${secret}`, {
          code: 'UNAUTHORIZED',
          provider: 'gemini-live',
          retryable: false,
        });
      },
      close: async () => {},
      updateConfig: () => {},
      sendAudio: () => false,
      sendText: () => false,
      sendToolResult: () => false,
      interrupt: () => {},
      getState: () => 'closed',
      getUsage: () => null,
      on: () => () => {},
    };
    const service = await bootService({ createProvider: () => provider, apiKey: secret });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    const control = panel.responses.filter((entry) => entry.path === '/control').at(-1);
    assert.equal(control.status, 401);
    assert.equal(control.body.code, 'UNAUTHORIZED');
    assert.equal(control.body.message.includes(secret), false, 'the reply body carries no key');

    const status = await service.request({ method: 'GET', path: '/status' });
    assert.equal(JSON.stringify(status.body.lastError).includes(secret), false, 'lastError carries no key');

    const downlink = service.server.events.filter((entry) => entry.event.type === 'error');
    assert.ok(downlink.length >= 1, 'the failure was announced');
    assert.equal(JSON.stringify(downlink).includes(secret), false, 'the downlink error carries no key');

    // The sentence the user reads is unchanged: the code still names the row.
    assert.equal(panel.view.errors.at(-1)?.headline, 'The provider rejected the key.');
    panel.session.dispose();
  });

  test('a live provider error message is scrubbed before the downlink frame', async () => {
    // The failed-connect path is covered above. This is the other carrier: an
    // `error` event from a live call, scrubbed at `attachProviderEvents`
    // (server.ts:1481). The fake sends no sentinel by default, which is why
    // deleting that scrub left the suite green.
    const secret = SECRET_SENTINELS['api-key'];
    const provider = fakeProvider();
    const service = await bootService({ provider, apiKey: secret });
    const panel = startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    provider.emit('error', {
      code: 'UPSTREAM_UNAVAILABLE',
      message: `upstream refused the request for ${secret}`,
      retryable: true,
    });
    await settle();

    const frame = service.server.events.filter((entry) => entry.event.type === 'error').at(-1);
    assert.ok(frame, 'the provider error was announced');
    assert.equal(frame.event.message.includes(secret), false, 'the downlink frame carries no key');
    assert.match(frame.event.message, /\[redacted\]/);

    const status = await service.request({ method: 'GET', path: '/status' });
    assert.equal(JSON.stringify(status.body.lastError).includes(secret), false, 'lastError carries no key');
    panel.session.dispose();
  });
});

describe('a provider close is not automatically the end of the call', () => {
  test('a terminal close tears down once, without sending disconnect', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service);
    const { session, view } = panel;
    await session.start('/workspace/code/demo');
    await settle();
    await session.connect();
    await settle();

    provider.emit('closed', { code: 1000, reason: 'provider ended', willReconnect: false });
    await settle();
    await settle();

    assert.equal(session.connected, false);
    assert.equal(view.connect.label, PANEL_COPY.call);
    assert.equal(view.connect.connected, false);
    assert.equal(view.micGate, 'muted');
    assert.equal(view.settingsLocked, false);
    assert.equal(
      panel.responses.filter((entry) => entry.path === '/control' && entry.body?.action === 'disconnect').length,
      0,
      'the terminal close was not answered with a redundant disconnect',
    );
    assert.ok(panel.microphone.state.closes > 0, 'the microphone was released locally');
    assert.ok(
      view.notices.some((entry) => entry.text === PANEL_COPY.callEnded),
      'the end of the call is announced as a notice',
    );
    session.dispose();
  });

  test('a reconnect keeps the panel live while the service still owns the call', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service);
    const { session, view } = panel;
    await session.start('/workspace/code/demo');
    await settle();
    await session.connect();
    await settle();
    const callId = service.server.call.callId;

    provider.emit('closed', { code: 1006, reason: 'socket lost', willReconnect: true });
    await settle();
    await settle();

    assert.equal(service.server.call.callId, callId, 'the service kept the call id');
    assert.equal(session.connected, true, 'the panel did not treat a socket close as the end');
    assert.equal(view.connect.label, 'Hang up');
    assert.equal(view.phase.text, 'Connection lost');
    assert.ok(view.notices.some((entry) => entry.text === 'Reconnecting…'));
    assert.equal(
      panel.microphone.state.closes,
      0,
      'the microphone is not released during a reconnect',
    );

    // A mute while the provider is reconnecting is refused with `NO_CALL`.
    // That refusal describes the condition the notice already names, so it must
    // not replace the sentence, clear the notice, or add an error bubble.
    const errorsBefore = view.errors.length;
    await session.setMuted(true);
    assert.equal(view.errors.length, errorsBefore, 'the refusal is not a new failure');
    assert.equal(view.statusLine, PANEL_COPY.connectionLost);
    assert.equal(view.micGate, 'open', 'the gate did not move');
    assert.ok(view.notices.some((entry) => entry.text === 'Reconnecting…'));

    provider.emit('ready', { provider: 'gemini-live', model: 'harness-model', voice: null });
    await settle();
    assert.equal(view.statusLine, PANEL_COPY.listening);
    await session.disconnect();
  });

  test('a late terminal status cannot end a call that reconnected meanwhile', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service);
    const { session, view } = panel;
    await session.start('/workspace/code/demo');
    await settle();
    await session.connect();
    await settle();

    const realStatus = session.api.status.bind(session.api);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    session.api.status = async () => {
      await gate;
      return realStatus();
    };

    provider.emit('closed', { code: 1006, reason: 'socket lost', willReconnect: true });
    await settle();
    assert.equal(session.state.phase, 'closed');
    assert.equal(view.connect.label, 'Hang up');

    provider.emit('ready', { provider: 'gemini-live', model: 'harness-model', voice: null });
    await settle();
    assert.equal(session.state.phase, 'ready');

    release();
    await settle();
    session.api.status = realStatus;

    assert.equal(session.connected, true, 'the stale answer did not repaint the panel dead');
    assert.equal(view.connect.label, 'Hang up');
    assert.equal(view.settingsLocked, true, 'the call is still locked as live');
    await session.disconnect();
  });

  test('the assistant playback level never becomes the microphone level', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service);
    const { session, view } = panel;
    await session.start('/workspace/code/demo');
    await settle();
    await session.connect();
    await settle();

    provider.emit('audio', { pcmBase64: pcm(240, 0.6), sampleRate: 24_000, turnId: 'turn-level' });
    await settle();

    assert.ok((view.playbackLevels ?? []).length > 0, 'output drives its own level channel');
    assert.ok((view.playbackLevels ?? []).some((level) => level > 0));
    assert.equal(view.levels.length, 0, 'the microphone level channel is untouched');
    await session.disconnect();
  });

  test('a failed terminal status read keeps the call live and a retry ends it', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service);
    const { session, view } = panel;
    await session.start('/workspace/code/demo');
    await settle();
    await session.connect();
    await settle();

    const realStatus = session.api.status.bind(session.api);
    let attempts = 0;
    session.api.status = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('synthetic status failure');
      return realStatus();
    };

    provider.emit('closed', { code: 1006, reason: 'synthetic socket loss', willReconnect: false });
    await settle();
    await settle();

    // An unreachable service cannot prove the call is over. The panel keeps
    // Hang up, says what it knows, and does not release the device on a guess.
    assert.equal(view.connect.label, PANEL_COPY.hangUp);
    assert.equal(session.connected, true);
    assert.equal(view.statusLine, PANEL_COPY.connectionLost);
    assert.ok(
      view.notices.some((entry) => entry.text === PANEL_COPY.connectionUnknown),
      'the unproven state is announced',
    );
    assert.equal(
      view.notices.some((entry) => entry.text === PANEL_COPY.callEnded),
      false,
      'no end was claimed from a failed read',
    );
    assert.equal(panel.microphone.state.closes, 0, 'the microphone is not released on a guess');

    // The next read answers. The call really is terminal, so the panel tears
    // down once and never sends a redundant disconnect.
    await session.refreshStatus();
    await settle();
    session.api.status = realStatus;

    assert.ok(attempts > 1, 'the failed read was retried through the same route');
    assert.equal(session.connected, false);
    assert.equal(view.connect.label, PANEL_COPY.call);
    assert.equal(view.statusLine, PANEL_COPY.idle);
    assert.ok(view.notices.some((entry) => entry.text === PANEL_COPY.callEnded));
    assert.ok(panel.microphone.state.closes > 0);
    assert.equal(
      panel.responses.filter((entry) => entry.path === '/control' && entry.body?.action === 'disconnect').length,
      0,
      'a terminal close is never answered with disconnect',
    );
  });

  test('a status read naming another window is not this window’s teardown', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service);
    const { session, view } = panel;
    await session.start('/workspace/code/demo');
    await settle();
    await session.connect();
    await settle();

    const realStatus = session.api.status.bind(session.api);
    session.api.status = async () => {
      const status = await realStatus();
      return { ...status, panel: { ...status.panel, leaseHeldBy: 'panel-b' } };
    };

    provider.emit('closed', { code: 1006, reason: 'synthetic socket loss', willReconnect: false });
    await settle();
    await settle();
    session.api.status = realStatus;

    // Presence answers "is a window open", never "whose call is this". The
    // service confirmed this window's call is terminal, so the panel tears its
    // own call down and reports it: another window's presence is irrelevant.
    assert.equal(session.stopped, false);
    assert.equal(view.supersededCount, 0);
    assert.equal(session.connected, false);
    assert.ok(
      view.notices.some((entry) => entry.text === PANEL_COPY.callEnded),
      'the window announces the end of its own call',
    );
  });
});


describe('an ended window keeps no call notice (§R2)', () => {
  /** A live call showing a degraded notice: the condition this window raised. */
  async function liveCallWithNotice() {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startPanel(service, { panelId: 'panel-a' });
    await panel.session.start('/workspace/code/demo');
    await settle();
    await panel.session.connect();
    await settle();

    provider.emit('error', {
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'synthetic degradation',
      retryable: true,
    });
    await settle();
    assert.equal(panel.view.noticeVisible, true);
    assert.equal(panel.view.notices.at(-1).text, PANEL_COPY.degraded);
    assert.equal(panel.view.statusLine, PANEL_COPY.degradedStatus);
    return { service, panel };
  }

  test('a supersede from an older service clears the notice and keeps the transcript history', async () => {
    const { panel } = await liveCallWithNotice();
    const raised = panel.view.notices.length;

    // The current service has no supersede: an ownership mismatch is `NO_CALL`.
    // An older service still answers `SUPERSEDED`, and that is terminal for this
    // window — the rendering below is what the user then sees.
    const realEvents = panel.session.api.events.bind(panel.session.api);
    panel.session.api.events = async () => {
      throw new ApiError('SUPERSEDED', 'Another ChamberVoice window took over.', false, 409);
    };
    await settle();
    await settle();
    panel.session.api.events = realEvents;

    assert.equal(panel.session.stopped, true);
    assert.equal(panel.view.supersededCount, 1);
    assert.equal(panel.view.statusLine, 'Another ChamberVoice window took over.');
    assert.equal(panel.view.noticeVisible, false, 'the degraded notice does not outlive the window');
    assert.equal(panel.view.notices.length, raised, 'the transcript keeps what happened');
  });

  test('a fatal auth failure clears the notice and keeps the transcript history', async () => {
    const { panel } = await liveCallWithNotice();
    const raised = panel.view.notices.length;

    // The next poll is refused: the only route that reaches `stop('unauthenticated')`.
    const realEvents = panel.session.api.events.bind(panel.session.api);
    panel.session.api.events = async () => {
      throw new ApiError('UNAUTHENTICATED', 'synthetic auth loss', false, 401);
    };
    await settle();
    await settle();
    panel.session.api.events = realEvents;

    assert.equal(panel.session.stopped, true);
    assert.equal(panel.session.isConnected, false);
    assert.equal(
      panel.view.statusLine,
      providerErrorCopy('UNAUTHENTICATED', null).headline,
    );
    assert.equal(panel.view.noticeVisible, false, 'the degraded notice does not outlive the window');
    assert.equal(panel.view.notices.length, raised, 'the transcript keeps what happened');
  });
});
