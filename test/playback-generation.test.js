/**
 * The playback generation under failure, and `truncated` over a ring that drops
 * only audio.
 *
 * Four rules from `explore/panel-service-contract.md`:
 *
 *  - §13.2 G3: `playbackGeneration = max(panel, service)` on every read, and a
 *    local bump the service never echoed is re-sent until an echo at or above
 *    it arrives. A transport failure on the echo is the case that used to leave
 *    the panel permanently deaf while it still showed Connected.
 *  - §13.2 G3 overrides §7.4: `truncated` never lowers the floor.
 *  - §7.4 + the review's F3: `truncated` must say "your next expected event was
 *    evicted", not "since is older than the oldest *retained* record". Control
 *    records are never dropped, so the old predicate (`since < oldest - 1`)
 *    could never fire.
 *  - §13.2 G3's audio gate: a chunk below the floor never reaches the player.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { loadPanelBundle } from './helpers/load-panel.js';
import {
  CAPABILITIES,
  bootHistoricalService,
  bootService,
  fakeProvider,
  makeCapture,
  makeMicHandle,
  makePlayback,
  makeView,
  pcm,
  tick,
} from './helpers/inprocess.js';

const { CallSession, PanelApi, PANEL_COPY } = await loadPanelBundle();

const CONFIG = { provider: 'gemini-live', model: 'models/gemini-3.8-live', voice: null };
const KEYS = { 'gemini-live': true, 'openai-realtime': false, composed: false };
const LIMITS = {
  uplinkChunkMs: 200,
  downlinkQueueMs: 4_000,
  downlinkQueueBytes: 384_000,
  panelToolTimeoutMs: 4_000,
  pollWaitMaxMs: 5_000,
  eventRingSize: 200,
  panelLeaseTtlMs: 10_000,
  controlBodyMaxBytes: 65_536,
};

function callState(over = {}) {
  return {
    phase: 'ready',
    callId: 'call-1',
    provider: 'gemini-live',
    model: 'models/gemini-3.8-live',
    voice: null,
    generation: 1,
    startedAt: 1,
    micGate: 'open',
    standbyDeadline: null,
    ...over,
  };
}

function statusReply(call) {
  return {
    ok: true,
    v: 2,
    now: 1,
    service: { version: '2.0.0', startedAt: 1 },
    call,
    capabilities: CAPABILITIES,
    config: CONFIG,
    keys: KEYS,
    cursor: 0,
    usage: null,
    lastError: null,
    panel: { lease: true, leaseHeldBy: 'panel-a' },
    limits: LIMITS,
  };
}

/** A player with no AudioContext: every call the session makes is observed. */
function recordingPlayer() {
  const state = { plays: [], resets: [], drops: [], stops: 0, discards: 0, closes: 0 };
  const held = new Set();
  return {
    state,
    play(record) {
      state.plays.push(record);
      if (record.turnId) held.add(record.turnId);
      return true;
    },
    /** This stub never finishes a chunk, so everything it accepted is held. */
    heldTurns() {
      return new Set(held);
    },
    stopPlayback() {
      state.stops += 1;
      held.clear();
    },
    /** A named Stop cuts only the replies it names. */
    stopTurns(turnIds) {
      state.namedStops = (state.namedStops ?? 0) + 1;
      for (const turnId of turnIds) held.delete(turnId);
      return 0;
    },
    /** Teardown drops the queue and stops: the stub only has to be callable. */
    stopAndDiscard() {
      state.stops += 1;
      state.discards += 1;
      held.clear();
    },
    dropBelow(gen) {
      state.drops.push(gen);
    },
    resetGeneration(gen) {
      state.resets.push(gen);
    },
    close() {
      state.closes += 1;
    },
  };
}

function makeSession(api, player, options = {}) {
  const view = makeView();
  const capture = makeCapture(48_000);
  const microphone = makeMicHandle();
  const playback = options.playback ?? makePlayback();
  const session = new CallSession({
    api,
    view,
    openMicrophone: async () => microphone.handle,
    storage: { get: async () => undefined, set: async () => {} },
    openSession: async () => {},
    createCaptureContext: () => capture.context,
    createPlaybackContext: () => playback.context,
    ...(player === null ? {} : { createPlayer: () => player }),
    panelId: 'panel-a',
    pollTimeoutMs: 1,
    pollBackoffMs: 1,
    statusIntervalMs: 3_600_000,
    retryDelaysMs: [2_000, 4_000, 8_000],
    interruptRetryMs: options.interruptRetryMs ?? 1,
  });
  return { session, view, capture, microphone, playback };
}

/**
 * A `PanelApi` stand-in with a real control surface and a batch queue the test
 * pushes into. The poll parks on `events()` until a batch arrives, exactly as
 * the long-poll does, so one `tick()` is enough to deliver it.
 */
function scriptedApi({ call = callState(), interruptGeneration = () => 2 } = {}) {
  const controlCalls = [];
  const eventCalls = [];
  const batches = [];
  const waiting = [];
  let generation = call.generation;

  const api = {
    setPanelId() {},
    /** The reverse-compat preflight; a matched service proves the capability. */
    async health() {
      return {
        ok: true,
        v: 2,
        service: 'chambervoice',
        version: '2.1.0',
        phase: 'idle',
        provider: CONFIG.provider,
        uptimeMs: 0,
        scopeConfirmation: 'scope-confirmation.v1',
        toolSettlement: 'tool-settlement.v1',
        positionRepair: 'position-repair.v2',
        safeSpeechStop: 'safe-speech-stop.v7',
      };
    },
    async control(request) {
      controlCalls.push({ action: request.action, payload: request.payload });
      switch (request.action) {
        case 'attach':
        case 'attach-confirmed':
          return {
            ok: true,
            v: 2,
            action: request.action,
            panelId: 'panel-a',
            call: callState({ generation }),
            capabilities: CAPABILITIES,
            config: CONFIG,
            keys: KEYS,
            cursor: 0,
            limits: LIMITS,
          };
        case 'connect':
        case 'connect-confirmed':
          return {
            ok: true,
            v: 2,
            action: request.action,
            call: callState({ generation }),
            capabilities: CAPABILITIES,
          };
        case 'interrupt': {
          generation = interruptGeneration(generation);
          return { ok: true, v: 2, action: 'interrupt', generation };
        }
        case 'disconnect':
          return { ok: true, v: 2, action: 'disconnect', call: callState({ phase: 'idle', callId: null, generation: 0 }) };
        case 'mute':
          return { ok: true, v: 2, action: 'mute', micGate: request.payload.muted ? 'muted' : 'open' };
        default:
          throw new Error(`scriptedApi: unexpected action ${request.action}`);
      }
    },
    async status() {
      return statusReply(callState({ generation }));
    },
    events(since) {
      eventCalls.push(since);
      if (batches.length > 0) return Promise.resolve(batches.shift());
      return new Promise((resolve) => waiting.push(resolve));
    },
    async audioInput(request) {
      return { ok: true, v: 2, callId: request.callId, seq: request.seq, accepted: true, forwarded: false };
    },
  };

  return {
    api,
    controlCalls,
    eventCalls,
    push(batch) {
      const next = { ok: true, v: 2, now: 1, cursor: batch.cursor ?? 1, events: [], truncated: false, dropped: 0, call: callState({ generation }), ...batch };
      if (waiting.length > 0) waiting.shift()(next);
      else batches.push(next);
    },
  };
}

/** The real panel against the real service, with an optional gate on the poll. */
function startLivePanel(service, { withGate = false } = {}) {
  const view = makeView();
  const capture = makeCapture(48_000);
  const playback = makePlayback();
  const microphone = makeMicHandle();
  const base = service.transport();
  const gate = { armed: false, held: 0, release: null };

  const api = new PanelApi(async (request) => {
    if (withGate && gate.armed && request.path === '/audio/events') {
      gate.armed = false;
      gate.held += 1;
      return new Promise((resolve) => {
        gate.release = () => resolve(base(request));
      });
    }
    return base(request);
  });

  const session = new CallSession({
    api,
    view,
    openMicrophone: async () => microphone.handle,
    storage: { get: async () => undefined, set: async () => {} },
    openSession: async () => {},
    createCaptureContext: () => capture.context,
    createPlaybackContext: () => playback.context,
    panelId: 'panel-a',
    pollTimeoutMs: 1,
    pollBackoffMs: 1,
    statusIntervalMs: 3_600_000,
    retryDelaysMs: [2_000, 4_000, 8_000],
    interruptRetryMs: 1,
  });

  return {
    session,
    view,
    playback,
    gate,
    arm() {
      gate.armed = true;
    },
    release() {
      const run = gate.release;
      gate.release = null;
      if (run) run();
    },
  };
}

async function waitFor(predicate, turns = 100) {
  for (let i = 0; i < turns; i += 1) {
    if (predicate()) return true;
    await tick(1);
  }
  return predicate();
}

describe('playback generation under failure (G3)', () => {
  test('F1: a transport failure on the interrupt echo is re-sent, and audio plays again', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const base = service.transport();

    let interruptPosts = 0;
    let failFirst = true;
    const api = new PanelApi(async (request) => {
      if (request.path === '/control' && JSON.parse(request.body).action === 'interrupt') {
        interruptPosts += 1;
        if (failFirst) {
          failFirst = false;
          throw new Error('socket hang up');
        }
      }
      return base(request);
    });

    const player = recordingPlayer();
    const panel = makeSession(api, player, { interruptRetryMs: 40 });
    await panel.session.start('/workspace/code/demo');
    await panel.session.connect();
    await tick(6);

    provider.emit('audio', { turnId: 'held', pcmBase64: pcm(64), sampleRate: 24_000 });
    await tick(6);
    assert.equal(service.server.call.generation, 1);
    panel.session.bargeIn('operator');
    assert.equal(panel.session.generation, 1, 'a named Stop keeps the floor');

    // First POST threw at the transport: the service never saw it. The retry
    // delay is long enough (40 ms) that this is observed before the re-send.
    await tick(2);
    assert.equal(service.server.call.generation, 1, 'the service did not move on the failed POST');
    assert.equal(
      service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
      0,
      'no interrupted record was produced for the failed POST'
    );

    // The named request still reaches the service despite the transport loss.
    await new Promise((resolve) => setTimeout(resolve, 60));
    await tick(4);
    assert.equal(interruptPosts, 2, 'the failed echo was re-sent');
    assert.equal(service.server.call.generation, 1, 'a named retry leaves the floor alone');
    assert.equal(
      service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
      1,
      'one interrupt, one record'
    );

    // Audio at the aligned generation plays: the panel is not deaf.
    player.state.plays.length = 0;
    provider.emit('audio', { pcmBase64: pcm(64), sampleRate: 24_000, turnId: 'turn-1' });
    await tick(8);
    assert.ok(
      player.state.plays.some((record) => record.gen === 1),
      'a chunk at the echoed generation reached the player'
    );

    panel.session.dispose();
  });

  test('F2: truncated keeps max(panel, service), keeps playing audio, and keeps its retry', async () => {
    // The first echo comes back low, exactly what a stale service snapshot does.
    const scripted = scriptedApi({ call: callState({ generation: 2 }), interruptGeneration: () => 1 });
    const player = recordingPlayer();
    const panel = makeSession(scripted.api, player, { interruptRetryMs: 1_000 });
    await panel.session.start(null);
    await panel.session.connect();
    await tick(4);

    scripted.push({ events: [{ type: 'audio', gen: 2, seq: 1, turnId: 'held', pcmBase64: pcm(64), sampleRate: 24_000 }] });
    await tick(4);
    panel.session.bargeIn('operator');
    await tick(4);
    assert.equal(panel.session.generation, 2);
    const stopsBefore = player.state.stops;
    const noticesBefore = panel.view.notices.length;

    // A gap in the records with no audio reported lost, and a service snapshot
    // below the panel's un-echoed bump: the batch the contract calls truncated
    // but the repair must not cut live audio for.
    scripted.push({ truncated: true, dropped: 0, call: callState({ generation: 1 }) });
    await tick(4);

    assert.equal(panel.session.generation, 2, 'truncation never lowers the floor below the panel (G3)');
    assert.equal(player.state.resets.at(-1), 2, 'the player is reset to the max, not the service snapshot');
    assert.equal(player.state.stops, stopsBefore, 'a same-generation gap does not cut audio already playing');
    assert.equal(
      panel.view.notices.length,
      noticesBefore,
      'no audio was lost, so no audio warning is invented'
    );
    assert.equal(
      panel.view.notices.filter((notice) => notice.text.includes('Audio restarted')).length,
      0,
      'nothing was restarted, so nothing claims it was'
    );
    // The invariant behind G3: a panel above the service is an un-echoed bump,
    // and that bump owns a pending retry.
    assert.ok([...panel.session.stops.values()].some(timer => timer !== null), 'the low echo still has a retry');

    panel.session.dispose();
  });
});

describe('the interrupt retry ends when the call is gone (M2)', () => {
  test('NO_CALL disarms the retry after the first POST', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const base = service.transport();
    let interruptPosts = 0;
    let lastStatus = 0;
    const api = new PanelApi(async (request) => {
      const isInterrupt =
        request.path === '/control' && JSON.parse(request.body).action === 'interrupt';
      if (isInterrupt) interruptPosts += 1;
      const reply = await base(request);
      if (isInterrupt) lastStatus = reply.status;
      return reply;
    });

    const panel = makeSession(api, recordingPlayer(), { interruptRetryMs: 20 });
    await panel.session.start('/workspace/code/demo');
    await panel.session.connect();
    await tick(6);

    // The service loses the call without emitting `call_state`, so the panel
    // still believes it is connected. (A terminal close that *is* announced now
    // tears the panel down, which would leave nothing to interrupt; that path
    // is proven in `panel-service.test.js`.) Every interrupt is answered 409
    // NO_CALL. The panel is `panel-a`, so the call that vanishes is the one its
    // own context holds — not the compatibility view's.
    provider.emit('audio', { turnId: 'held', pcmBase64: pcm(64), sampleRate: 24_000 });
    await tick(6);
    const ctx = service.server.byOwner.get('panel-a');
    ctx.provider = null;
    ctx.call = { ...ctx.call, phase: 'closed', callId: null };
    await tick(8);

    try {
      panel.session.bargeIn('operator');
      await tick(6);

      assert.equal(interruptPosts, 1, 'the barge-in POSTs once');
      assert.equal(lastStatus, 409, 'the service has no call left to interrupt');
      assert.equal(panel.session.stops.size, 0, 'NO_CALL clears the retry');

      const posted = interruptPosts;
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(interruptPosts, posted, 'no further POSTs once the service answered NO_CALL');
      // Only `disconnect`/`stop` clear this, so an unannounced loss still leaves
      // the panel believing the call is live — the case this retry rule covers.
      assert.equal(panel.session.isConnected, true, 'the panel never heard the call end');
    } finally {
      panel.session.dispose();
    }
  });
});

describe('truncated over an audio-only eviction policy (F3)', () => {
  test('the service reports truncated when the next expected event was evicted', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'attach', payload: { panelId: 'panel-a', appVersion: '2.0.0', directory: null, scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } },
    });
    await service.request({ method: 'POST', path: '/control', body: { v: 2, action: 'connect', payload: { scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } } });
    assert.equal(service.server.cursor, 2, 'connect enqueued two call_state records');

    for (let i = 0; i < 300; i += 1) {
      provider.emit('audio', { pcmBase64: pcm(16), sampleRate: 24_000, turnId: 'turn-1' });
    }
    assert.equal(service.server.cursor, 302);

    const behind = await service.request({
      method: 'GET',
      path: '/audio/events',
      query: { since: '4', wait: 'false' },
    });
    assert.equal(behind.status, 200);
    assert.equal(behind.body.truncated, true, 'a panel behind evicted audio is truncated');
    assert.equal(behind.body.events[0]?.type, 'audio', 'events start at the oldest retained record');
    assert.equal(
      behind.body.events.length,
      200,
      'the record cap holds two hundred audio records; the two call_state records are state, not history',
    );

    const highestDropped = service.server.highestDroppedCursor;
    assert.ok(highestDropped > 0, 'audio was evicted');

    const atBoundary = await service.request({
      method: 'GET',
      path: '/audio/events',
      query: { since: String(highestDropped), wait: 'false' },
    });
    assert.equal(atBoundary.body.truncated, false, 'since == highest dropped: the next event is retained');

    const oneBehind = await service.request({
      method: 'GET',
      path: '/audio/events',
      query: { since: String(highestDropped - 1), wait: 'false' },
    });
    assert.equal(oneBehind.body.truncated, true, 'since one below the highest dropped: truncated');
  });

  test('a disconnect advances the dropped cursor past the ring it cleared (M3)', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'attach', payload: { panelId: 'panel-a', appVersion: '2.0.0', directory: null, scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } },
    });
    await service.request({ method: 'POST', path: '/control', body: { v: 2, action: 'connect', payload: { scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } } });
    for (let i = 0; i < 300; i += 1) {
      provider.emit('audio', { pcmBase64: pcm(16), sampleRate: 24_000, turnId: 'turn-1' });
    }
    const cursorBefore = service.server.cursor;

    // Two cursors five records apart, not two panels: neither request carries
    // a panel id. One has read every record, one is five events behind.
    // `disconnect` then clears the whole ring, control records included.
    const drainedSince = cursorBefore;
    const lostSince = cursorBefore - 5;
    await service.request({ method: 'POST', path: '/control', body: { v: 2, action: 'disconnect', payload: {} } });
    await service.request({ method: 'POST', path: '/control', body: { v: 2, action: 'connect', payload: { scope: { mode: 'session', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } } });

    const drained = await service.request({
      method: 'GET',
      path: '/audio/events',
      query: { since: String(drainedSince), wait: 'false' },
    });
    assert.equal(drained.body.truncated, false, 'a drained panel lost nothing at the boundary');

    const lost = await service.request({
      method: 'GET',
      path: '/audio/events',
      query: { since: String(lostSince), wait: 'false' },
    });
    assert.equal(lost.body.truncated, true, 'a panel with unread events in the cleared ring lost them');
  });

  test('the panel reports one gap for a truncated batch and then stays aligned', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = startLivePanel(service, { withGate: true });
    await panel.session.start('/workspace/code/demo');
    await panel.session.connect();
    await tick(6);

    panel.arm();
    assert.ok(await waitFor(() => panel.gate.held > 0), 'the poll was held so the panel could fall behind');

    // 300 tiny records overflow the 200-record audio cap, which keeps the two
    // `call_state` records plus 200 audio records: the reader loses 100.
    for (let i = 0; i < 300; i += 1) {
      provider.emit('audio', { pcmBase64: pcm(16), sampleRate: 24_000, turnId: 'turn-1' });
    }

    panel.release();
    await tick(10);

    const gaps = panel.view.notices.filter((notice) => notice.text.includes('Reply audio gap'));
    assert.equal(gaps.length, 1, 'one batch of lost reply audio, one warning');
    assert.equal(gaps[0].text, PANEL_COPY.audioGap(100), 'the count is the audio the reader never received');
    assert.equal(panel.session.generation, 1, 'the service generation is unchanged');
    assert.equal(
      panel.view.notices.filter((notice) => notice.text.includes('Audio restarted')).length,
      0,
      'no restart is claimed when the floor did not move'
    );

    const playedBefore = panel.view.playing.filter((value) => value === true).length;
    provider.emit('audio', { pcmBase64: pcm(64), sampleRate: 24_000, turnId: 'turn-2' });
    await tick(8);
    assert.ok(
      panel.view.playing.filter((value) => value === true).length > playedBefore ||
        panel.playback.state.sources.length > 0,
      'audio after the gap is played, not dropped'
    );
    assert.equal(
      panel.view.notices.filter((notice) => notice.text.includes('Reply audio gap')).length,
      1,
      'the next batch is aligned and does not warn again'
    );

    panel.session.dispose();
  });
});

describe('a same-generation gap does not cut live audio (M3)', () => {
  test('the player keeps its scheduled audio and the reply gap is named', async () => {
    const scripted = scriptedApi();
    const player = recordingPlayer();
    const panel = makeSession(scripted.api, player);
    await panel.session.start(null);
    await panel.session.connect();
    await tick(4);
    const stopsBefore = player.state.stops;

    scripted.push({ truncated: true, dropped: 2, call: callState({ generation: 1 }) });
    await tick(4);

    assert.equal(player.state.stops, stopsBefore, 'audio already scheduled keeps playing');
    assert.equal(player.state.resets.at(-1), 1, 'the floor is still set on every read');
    assert.equal(panel.session.generation, 1);
    assert.equal(
      panel.view.notices.at(-1)?.text,
      PANEL_COPY.audioGap(2),
      'the warning names reply audio, not the microphone'
    );
    panel.session.dispose();
  });

  test('a truncation that raises the generation still stops playback once', async () => {
    const scripted = scriptedApi();
    const player = recordingPlayer();
    const panel = makeSession(scripted.api, player);
    await panel.session.start(null);
    await panel.session.connect();
    await tick(4);
    const stopsBefore = player.state.stops;

    scripted.push({ truncated: true, dropped: 0, call: callState({ generation: 2 }) });
    await tick(4);

    assert.equal(player.state.stops, stopsBefore + 1, 'the old generation is silenced');
    assert.equal(player.state.resets.at(-1), 2);
    assert.equal(panel.session.generation, 2);
    assert.match(
      panel.view.notices.at(-1)?.text ?? '',
      /Audio restarted/,
      'the one case where audio really restarts says so'
    );
    panel.session.dispose();
  });

  test('a truncation that lost no audio record warns about nothing audible', async () => {
    const scripted = scriptedApi();
    const player = recordingPlayer();
    const panel = makeSession(scripted.api, player);
    await panel.session.start(null);
    await panel.session.connect();
    await tick(4);
    const noticesBefore = panel.view.notices.length;
    const stopsBefore = player.state.stops;

    // What a close looks like to a caught-up reader: records are gone, but the
    // only ones it missed were control records.
    scripted.push({ truncated: true, dropped: 0, call: callState({ generation: 1 }) });
    await tick(4);

    assert.equal(panel.view.notices.length, noticesBefore, 'no false speaker-output loss');
    assert.equal(player.state.stops, stopsBefore);
    panel.session.dispose();
  });

  test('an uncountable gap is named as speech, never given a number', async () => {
    const scripted = scriptedApi();
    const player = recordingPlayer();
    const panel = makeSession(scripted.api, player);
    await panel.session.start(null);
    await panel.session.connect();
    await tick(4);
    const stopsBefore = player.state.stops;
    const noticesBefore = panel.view.notices.length;

    // What a deliberate teardown or an overflowed backlog reports: speech is
    // gone, but no count survived to state it.
    scripted.push({ truncated: true, dropped: null, call: callState({ generation: 1 }) });
    await tick(4);

    assert.equal(player.state.stops, stopsBefore, 'a same-generation gap does not cut audio');
    assert.equal(panel.view.notices.length, noticesBefore + 1, 'the gap is announced once');
    assert.equal(
      panel.view.notices.at(-1)?.text,
      'Reply audio gap: some reply speech could not be replayed.',
      'the wording claims speech, not a number',
    );
    assert.doesNotMatch(panel.view.notices.at(-1)?.text ?? '', /\d/);
    panel.session.dispose();
  });

  test('a batch behind the cursor this window held names the discontinuity', async () => {
    const scripted = scriptedApi();
    const player = recordingPlayer();
    const panel = makeSession(scripted.api, player);
    await panel.session.start(null);
    await panel.session.connect();
    await tick(4);

    scripted.push({ cursor: 8, call: callState({ generation: 1 }) });
    await tick(4);
    await waitFor(() => scripted.eventCalls.at(-1) === 8);

    // A restarted service has forgotten this window and answers from a lower
    // cursor. Waiting for 9 would be a silent freeze; rewinding without a word
    // would be a silent gap.
    const noticesBefore = panel.view.notices.length;
    // What a restarted service actually answers an unknown panel: an empty idle
    // batch at cursor 0 with `truncated: false`. The rewind itself is the only
    // evidence; waiting for a truncation flag here would be a silent freeze.
    scripted.push({ truncated: false, dropped: 0, cursor: 1, call: callState({ generation: 1 }) });
    await tick(4);

    assert.equal(panel.view.notices.length, noticesBefore + 1, 'the discontinuity is named');
    assert.equal(
      panel.view.notices.at(-1)?.text,
      'Reply audio gap: some reply speech could not be replayed.',
    );
    await waitFor(() => scripted.eventCalls.at(-1) === 1);
    assert.equal(scripted.eventCalls.at(-1), 1, 'the panel follows the service rather than freeze');
    panel.session.dispose();
  });
});

describe('the audio gate (F5)', () => {
  test('a low echo produces a second interrupt POST', async () => {
    const generations = [1, 2];
    const scripted = scriptedApi({
      call: callState({ generation: 2 }), interruptGeneration: () => generations.shift() ?? 2,
    });
    const panel = makeSession(scripted.api, recordingPlayer());
    await panel.session.start(null);
    await panel.session.connect();
    await tick(4);

    scripted.push({ events: [{ type: 'transcript', role: 'assistant', turnId: 'held', text: 'Speaking', final: false }] });
    await tick(4);
    panel.session.bargeIn('operator');
    await tick(6);

    const interrupts = scripted.controlCalls.filter((call) => call.action === 'interrupt');
    assert.equal(interrupts.length, 2, 'a low echo is re-sent once');
    assert.equal(panel.session.generation, 2);

    await tick(8);
    assert.equal(
      scripted.controlCalls.filter((call) => call.action === 'interrupt').length,
      2,
      'the aligned echo ends the retry'
    );

    panel.session.dispose();
  });

  test('a chunk below the floor does not reach player.play', async () => {
    const scripted = scriptedApi();
    const player = recordingPlayer();
    const panel = makeSession(scripted.api, player);
    await panel.session.start(null);
    await panel.session.connect();
    await tick(4);

    scripted.push({ events: [{ type: 'transcript', role: 'assistant', turnId: 'held', text: 'Speaking', final: false }] });
    await tick(4);
    panel.session.bargeIn('operator');
    await tick(4);
    assert.equal(panel.session.generation, 2, 'the echo aligned the floor at 2');

    scripted.push({ events: [{ type: 'audio', gen: 1, seq: 1, turnId: 'turn-1', pcmBase64: pcm(64), sampleRate: 24_000 }] });
    await tick(4);
    assert.equal(player.state.plays.length, 0, 'a stale chunk is dropped before the player sees it');

    scripted.push({ events: [{ type: 'audio', gen: 2, seq: 2, turnId: 'turn-1', pcmBase64: pcm(64), sampleRate: 24_000 }] });
    await tick(4);
    assert.equal(player.state.plays.length, 1, 'the aligned chunk is played');
    assert.equal(player.state.plays[0].gen, 2);

    panel.session.dispose();
  });
});

describe('a Stop press with no call (M4)', () => {
  test('bargeIn while disconnected does not bump the floor or post', async () => {
    const scripted = scriptedApi();
    const panel = makeSession(scripted.api, recordingPlayer());
    try {
      assert.equal(panel.session.isConnected, false, 'nothing is connected yet');
      panel.session.bargeIn('operator');
      await tick(4);

      assert.equal(panel.session.generation, 0, 'a bump nobody can echo is never made');
      assert.equal(
        scripted.controlCalls.filter((call) => call.action === 'interrupt').length,
        0,
        'a Stop with no call posts nothing'
      );
    } finally {
      panel.session.dispose();
    }
  });

  test('a Stop during connect is held until the call is adopted, then echoed', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const base = service.transport();
    const held = { replies: 0, release: null };

    // The service handles `connect` at once — the greeting can already be
    // playing — and only the reply is held, so the panel stays in `connecting`.
    const api = new PanelApi(async (request) => {
      const isConnect =
        request.path === '/control' && JSON.parse(request.body).action === 'connect-confirmed';
      if (!isConnect) return base(request);
      const reply = await base(request);
      held.replies += 1;
      return new Promise((resolve) => {
        held.release = () => resolve(reply);
      });
    });

    const player = recordingPlayer();
    const panel = makeSession(api, player);
    try {
      await panel.session.start('/workspace/code/demo');
      const connecting = panel.session.connect();
      await waitFor(() => held.replies > 0);

      provider.emit('audio', { pcmBase64: pcm(64), sampleRate: 24_000, turnId: 'turn-1' });
      await tick(8);
      assert.equal(player.state.plays.length, 1, 'the greeting is audible before the reply is adopted');
      assert.equal(panel.session.isConnected, false, 'the panel is still connecting');
      assert.equal(panel.session.generation, 1, 'the call_state record raised the floor to the service generation');

      panel.session.bargeIn('operator');
      assert.equal(panel.session.generation, 1, 'the named Stop does not bump the floor');
      await tick(4);
      assert.equal(service.server.call.generation, 1, 'nothing is posted before the call is adopted');

      held.release();
      await connecting;
      await waitFor(
        () => service.server.events.filter((entry) => entry.event.type === 'interrupted').length === 1
      );
      await tick(4);

      assert.equal(panel.session.isConnected, true, 'the connect reply was adopted');
      assert.equal(service.server.call.generation, 1, 'the held named Stop is echoed once the call exists');
      assert.deepEqual(provider.interrupts, ['operator'], 'the greeting the panel held was cancelled');
      assert.equal(
        service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
        1,
        'one Stop, one interrupted record'
      );
      assert.equal(panel.session.generation, 1, 'the echo matches the unchanged floor');
    } finally {
      panel.session.dispose();
    }
  });
});

/**
 * A Stop cuts the room locally, but every `audio` record emitted after the
 * service's bump carries the *new* generation. Without a reply identity the
 * panel has no way to tell the stopped sentence's late tail from the next
 * reply: both are at the live floor and both reach the player. This drives the
 * real service and the real panel dispatch; only the adapter is scripted, so
 * the identities are exactly the ones an adapter emits.
 */
describe('a stopped reply cannot start again (stop-turn regression)', () => {
  const AUDIO_A = pcm(64, 0.1);
  const AUDIO_A_LATE = pcm(80, 0.15);
  const AUDIO_A_AGAIN = pcm(96, 0.2);
  const AUDIO_B = pcm(120, 0.3);

  /** One 200 ms uplink chunk at 48 kHz, downsampled to the call's 16 kHz. */
  const MIC_FRAME = 9_600;

  /** The Stop requests the panel actually put on the wire. */
  function interruptPosts(service) {
    return service.requests.filter(
      (request) => request.path === '/control' && request.body?.action === 'interrupt',
    );
  }

  function firstSample(base64) {
    return Buffer.from(base64, 'base64').readInt16LE(0);
  }

  test('click: late A never reaches the player, B does, and the microphone stays ordered', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const api = new PanelApi(service.transport());
    const player = recordingPlayer();
    const panel = makeSession(api, player);
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.deepEqual(
        player.state.plays.map((record) => record.pcmBase64),
        [AUDIO_A],
        'A sounds before the Stop',
      );

      // The microphone works across the Stop: one chunk before, one after.
      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.001));
      await tick(8);
      assert.equal(provider.sentAudio.length, 1, 'the first mic chunk was forwarded');

      panel.session.bargeIn('operator');
      await tick(8);
      assert.equal(service.server.call.generation, 1, 'a named Stop does not raise the blind floor');
      assert.deepEqual(provider.interrupts, ['operator'], 'the provider was asked to cancel the held reply once');

      // A's late tail, before the next genuine reply.
      provider.emit('audio', { pcmBase64: AUDIO_A_LATE, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.deepEqual(
        player.state.plays.map((record) => record.pcmBase64),
        [AUDIO_A],
        'late A before B never reached the player',
      );

      provider.emit('turnComplete', { role: 'assistant', turnId: 'turn-a' });
      await tick(4);
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.deepEqual(
        player.state.plays.map((record) => record.pcmBase64),
        [AUDIO_A, AUDIO_B],
        'the genuine reply B is scheduled',
      );

      // A's tail again, after B: still the stopped turn, still silent.
      provider.emit('audio', { pcmBase64: AUDIO_A_AGAIN, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.deepEqual(
        player.state.plays.map((record) => record.pcmBase64),
        [AUDIO_A, AUDIO_B],
        'late A after B never reached the player',
      );

      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.002));
      await tick(8);
      assert.equal(provider.sentAudio.length, 2, 'the post-Stop mic chunk was forwarded');
      assert.ok(
        firstSample(provider.sentAudio[0]) < firstSample(provider.sentAudio[1]),
        'microphone samples spoken across the Stop remain in order',
      );
      assert.deepEqual(
        service.requests
          .filter((request) => request.path === '/audio/input')
          .map((request) => request.body.seq),
        [0, 1],
        'microphone chunks keep their seq order across the Stop',
      );
    } finally {
      panel.session.dispose();
    }
  });

  test('an automatic Stop is only the provider naming the reply it interrupted', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const api = new PanelApi(service.transport());
    const player = recordingPlayer();
    const panel = makeSession(api, player);
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.deepEqual(player.state.plays.map((record) => record.pcmBase64), [AUDIO_A]);

      // The panel's own voice activity only forwards audio. A rising edge is
      // not an identity, so it cancels nothing here — not the reply it holds,
      // and not one the provider may have started from the quiet prefix.
      panel.capture.frame(new Float32Array(4_096).fill(0.5));
      panel.capture.frame(new Float32Array(4_096).fill(0.5));
      await tick(8);
      assert.deepEqual(provider.interrupts, [], 'the panel sent no untargeted voice Stop');
      assert.equal(interruptPosts(service).length, 0, 'the rising edge put no control on the wire');
      assert.equal(player.state.namedStops ?? 0, 0, 'nothing was cut locally');

      // The provider's own server VAD names the turn it interrupted. That
      // identity is the safe automatic path, and it cuts exactly that reply.
      provider.emit('interrupted', { source: 'provider', atMs: Date.now(), turnId: 'turn-a' });
      await tick(8);
      assert.equal(player.state.namedStops, 1, 'the named reply was cut once');

      provider.emit('audio', { pcmBase64: AUDIO_A_LATE, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.deepEqual(
        player.state.plays.map((record) => record.pcmBase64),
        [AUDIO_A],
        'the stopped turn stays silent after a provider-named Stop',
      );

      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.deepEqual(
        player.state.plays.map((record) => record.pcmBase64),
        [AUDIO_A, AUDIO_B],
        'the next reply still plays',
      );
    } finally {
      panel.session.dispose();
    }
  });

  test('a missing turn id cannot be used to hide the next reply', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const api = new PanelApi(service.transport());
    const player = recordingPlayer();
    const panel = makeSession(api, player);
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: '' });
      await tick(8);
      panel.session.bargeIn('operator');
      await tick(8);
      provider.emit('audio', { pcmBase64: AUDIO_A_LATE, sampleRate: 24_000, turnId: '' });
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.ok(
        player.state.plays.some((record) => record.pcmBase64 === AUDIO_B),
        'a named reply after the Stop still plays',
      );
    } finally {
      panel.session.dispose();
    }
  });

  test('a new call may reuse the stopped call\'s turn id', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const api = new PanelApi(service.transport());
    const player = recordingPlayer();
    const panel = makeSession(api, player);
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);
      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'model-1' });
      await tick(8);
      panel.session.bargeIn('operator');
      await tick(8);

      await panel.session.disconnect();
      await tick(8);
      await panel.session.connect();
      await tick(8);

      // A fresh adapter restarts its own counter; the panel must not carry the
      // stopped id across the call boundary and hide this reply.
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'model-1' });
      await tick(8);
      assert.deepEqual(
        player.state.plays.map((record) => record.pcmBase64),
        [AUDIO_A, AUDIO_B],
        'a reused turn id in a new call is a new reply',
      );
    } finally {
      panel.session.dispose();
    }
  });

  /**
   * D1. A provider interruption for a reply whose audio already drained has no
   * source to stop, but its transcript bubble is still open. Closing only the
   * playback would leave the surface "streaming" and make every following
   * one- or two-word user line look like a backchannel.
   */
  test('a drained provider interruption closes the bubble and keeps the next short user line real', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const player = recordingPlayer();
    // The reply's audio already played out, so the player holds no source.
    player.heldTurns = () => new Set();
    const panel = makeSession(new PanelApi(service.transport()), player);
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('transcript', {
        role: 'assistant',
        text: 'a partial answer',
        turnId: 'turn-a',
        final: false,
        timestamp: Date.now(),
      });
      await tick(4);
      assert.ok(panel.session.openTurns.has('turn-a'), 'the reply is still open');

      provider.emit('interrupted', { source: 'provider', atMs: Date.now(), turnId: 'turn-a' });
      await tick(8);
      assert.equal(
        panel.session.openTurns.has('turn-a'),
        false,
        'the provider ended this reply; the bubble must close even with nothing left to stop',
      );

      provider.emit('transcript', {
        role: 'user',
        text: 'yes',
        turnId: 'user-1',
        final: false,
        timestamp: Date.now(),
      });
      await tick(4);
      const line = panel.view.calls.filter((call) => call.name === 'transcript').at(-1);
      assert.equal(line.text, 'yes');
      assert.equal(line.dim, false, 'a short answer after the interruption is a real turn');
    } finally {
      panel.session.dispose();
    }
  });

  /**
   * D2. OpenAI sends a non-empty assistant final when the transcript finishes,
   * before `response.done`. A Stop arriving in that window must not lose the
   * reply id, or the panel has no name for the late tail and it plays.
   */
  test('early Stop after a non-empty final transcript keeps the reply id and blocks only A', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const base = service.transport();
    let holdPolls = false;
    const heldPolls = [];
    const api = new PanelApi(async (request) => {
      if (holdPolls && request.path.startsWith('/audio/events')) {
        await new Promise((resolve) => heldPolls.push(resolve));
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      holdPolls = true;
      for (let i = 0; i < 200 && heldPolls.length === 0; i += 1) await tick(1);
      assert.equal(heldPolls.length, 1, 'a poll is parked before the service');

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(6);
      assert.equal(playback.state.sources.length, 0, 'the panel has not received A yet');

      // The adapter's transcript is complete while the panel still holds no id.
      provider.emit('transcript', {
        role: 'assistant',
        text: 'the completed words',
        turnId: 'turn-a',
        final: true,
        timestamp: Date.now(),
      });
      await tick(6);

      panel.session.bargeIn('operator');
      await tick(6);
      assert.equal(service.server.events.filter(entry => entry.event.type === 'interrupted').length, 0);
      assert.deepEqual(provider.interrupts, [], 'a final still unknown to the panel cannot authorize a cancel');

      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      await tick(8);

      assert.equal(playback.state.sources.length, 1, 'the previously unseen reply is preserved');
      panel.session.bargeIn('operator');
      await tick(6);
      assert.equal(playback.state.sources[0].stopped, true, 'the now-audible reply can be stopped');
      assert.equal(service.server.events.filter(entry => entry.event.type === 'interrupted').at(-1)?.event.turnId, 'turn-a');
      provider.emit('audio', { pcmBase64: AUDIO_A_LATE, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.equal(playback.state.sources.length, 1, 'late A never reached playback');

      provider.emit('turnComplete', { role: 'assistant', turnId: 'turn-a' });
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.equal(playback.state.sources.length, 2, 'the genuine reply B is scheduled');
      assert.equal(playback.state.buffers[1].length, 120, 'B, not A, reached the audio graph');
    } finally {
      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      panel.session.dispose();
    }
  });

  /**
   * The late-Stop case the independent stress replay found: the panel still
   * holds A, but the provider has already moved to B when the request arrives.
   * A Stop that names A must not cancel B at the provider, must not raise a
   * blind floor over B, and must not add B to the panel's stopped set.
   */
  test('a Stop naming held A leaves a newer B already generating at the provider untouched', async () => {
    const provider = fakeProvider();
    // The adapter has moved on: a control interrupt would cancel B, not A.
    provider.ownsTurn = (turnId) => turnId === 'turn-b';
    const service = await bootService({ provider });
    const base = service.transport();
    let holdPolls = false;
    const heldPolls = [];
    const api = new PanelApi(async (request) => {
      if (holdPolls && request.path.startsWith('/audio/events')) {
        await new Promise((resolve) => heldPolls.push(resolve));
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.equal(playback.state.sources.length, 1, 'A is sounding and held');

      holdPolls = true;
      for (let i = 0; i < 200 && heldPolls.length === 0; i += 1) await tick(1);
      assert.equal(heldPolls.length, 1, 'a poll is parked before the service');

      // B starts at the provider; the panel has not received it.
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(6);
      assert.equal(playback.state.sources.length, 1, 'the panel still holds only A');

      panel.session.bargeIn('operator');
      await tick(8);

      assert.deepEqual(provider.interrupts, [], 'the Stop did not cancel the newer B');
      const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted.length, 1);
      assert.equal(interrupted[0].event.turnId, 'turn-a', 'the Stop echoes the reply it named');
      assert.equal(service.server.call.generation, 1, 'a named Stop does not raise the blind floor');

      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      await tick(8);

      assert.deepEqual(
        playback.state.buffers.map((buffer) => buffer.length),
        [64, 120],
        'A was cut and B, which the Stop never named, was scheduled',
      );
      assert.equal(playback.state.sources[0].stopped, true, 'held A was stopped');
      assert.equal(playback.state.sources[1].stopped, false, 'B is playing');
      assert.equal(panel.session.stoppedTurns.has('turn-b'), false, 'B was never blacklisted');
    } finally {
      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      panel.session.dispose();
    }
  });

  /**
   * Ownership is what the player is actually holding, not what the transcript
   * says. A newer reply whose transcript opened before any of its audio reached
   * the panel must not make the Stop ambiguous, and must not be closed by it.
   */
  test('a Stop cuts the audible reply and leaves a newer transcript-only one open', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const playback = makePlayback();
    const panel = makeSession(new PanelApi(service.transport()), null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.equal(playback.state.sources.length, 1, 'A is the only audible reply');

      // B's words arrive first; none of B's audio has reached the panel.
      provider.emit('transcript', {
        role: 'assistant',
        text: 'a newer answer',
        turnId: 'turn-b',
        final: false,
        timestamp: Date.now(),
      });
      await tick(6);
      assert.equal(panel.session.openTurns.has('turn-b'), true, 'B is open by transcript');

      panel.session.bargeIn('operator');
      await tick(8);

      assert.equal(service.server.call.generation, 1, 'the Stop did not raise the blind floor');
      assert.deepEqual(provider.interrupts, [], 'the service did not cancel B for a Stop that named A');
      const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted.length, 1);
      assert.equal(interrupted[0].event.turnId, 'turn-a', 'the Stop named the audible reply');
      assert.equal(playback.state.sources[0].stopped, true, 'A was cut');
      assert.equal(panel.session.openTurns.has('turn-b'), true, 'B’s bubble was not closed');
      assert.equal(panel.session.stoppedTurns.has('turn-b'), false, 'B was never blacklisted');

      // B's first audio marker still reaches the graph and plays.
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.ok(
        playback.state.buffers.some((buffer) => buffer.length === 120),
        'B’s first marker survived the Stop',
      );
      assert.equal(playback.state.sources.at(-1).stopped, false, 'B is playing');
    } finally {
      panel.session.dispose();
    }
  });

  /**
   * A second press is the same instruction while nothing new has been observed.
   * Before this guard, the first press cut held A and named it; with A no longer
   * held, the second press named the transcript-only reply B and the service
   * cancelled B — speech neither press had heard.
   */
  test('a second Stop on the same observation cannot retarget a transcript-only reply', async () => {
    const provider = fakeProvider();
    // At the provider, B is what a blind interrupt would cut.
    provider.ownsTurn = (turnId) => turnId === 'turn-b';
    const service = await bootService({ provider });
    const base = service.transport();
    let holdPolls = false;
    const heldPolls = [];
    const api = new PanelApi(async (request) => {
      if (holdPolls && request.path.startsWith('/audio/events')) {
        await new Promise((resolve) => heldPolls.push(resolve));
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      provider.emit('transcript', {
        role: 'assistant',
        text: 'a newer answer',
        turnId: 'turn-b',
        final: false,
        timestamp: Date.now(),
      });
      await tick(6);
      assert.equal(playback.state.sources.length, 1, 'A is held; B is transcript-only');
      assert.equal(interruptPosts(service).length, 0, 'no Stop has been posted yet');

      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.001));
      await tick(8);

      // Nothing new reaches the panel between the two presses.
      holdPolls = true;
      for (let i = 0; i < 200 && heldPolls.length === 0; i += 1) await tick(1);
      assert.equal(heldPolls.length, 1, 'a poll is parked before the service');

      panel.session.bargeIn('operator');
      await tick(8);
      assert.equal(playback.state.sources[0].stopped, true, 'the audible reply was cut');
      assert.deepEqual(provider.interrupts, [], 'the first Stop did not cancel B');
      assert.equal(panel.session.openTurns.has('turn-b'), true, 'B is still open');
      assert.equal(interruptPosts(service).length, 1, 'the first Stop named A on the wire');

      panel.session.bargeIn('operator');
      await tick(8);
      assert.deepEqual(provider.interrupts, [], 'the repeated Stop did not cancel B');
      assert.equal(interruptPosts(service).length, 1, 'the repeat sent no second control request');
      assert.equal(
        service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
        1,
        'the repeat sent no second Stop',
      );
      assert.equal(panel.session.stoppedTurns.has('turn-b'), false, 'B was never blacklisted');
      assert.equal(panel.session.openTurns.has('turn-b'), true, 'B’s bubble was not closed');

      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      await tick(8);
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.ok(
        playback.state.buffers.some((buffer) => buffer.length === 120),
        'B’s first marker survived both presses',
      );
      assert.equal(playback.state.sources.at(-1).stopped, false, 'B is playing');

      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.002));
      await tick(8);
      assert.deepEqual(
        service.requests
          .filter((request) => request.path === '/audio/input')
          .map((request) => request.body.seq),
        [0, 1],
        'microphone chunks keep their seq order across both presses',
      );
    } finally {
      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      panel.session.dispose();
    }
  });

  test('a repeated Stop before the poll resumes cannot blind-cancel an unseen reply', async () => {
    const provider = fakeProvider();
    // Only the unseen reply B is what a blind interrupt would cancel.
    provider.ownsTurn = (turnId) => turnId === 'turn-b';
    const service = await bootService({ provider });
    const base = service.transport();
    let holdPolls = false;
    const heldPolls = [];
    const api = new PanelApi(async (request) => {
      if (holdPolls && request.path.startsWith('/audio/events')) {
        await new Promise((resolve) => heldPolls.push(resolve));
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    const AUDIO_B_2 = pcm(144, 0.4);
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.equal(playback.state.sources.length, 1, 'A is held');

      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.001));
      await tick(8);

      // The panel never receives B before either press.
      holdPolls = true;
      for (let i = 0; i < 200 && heldPolls.length === 0; i += 1) await tick(1);
      assert.equal(heldPolls.length, 1, 'a poll is parked before the service');
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      provider.emit('audio', { pcmBase64: AUDIO_B_2, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(6);
      assert.equal(playback.state.sources.length, 1, 'the panel still holds only A');
      assert.equal(interruptPosts(service).length, 0, 'no Stop has been posted yet');

      panel.session.bargeIn('operator');
      await tick(8);
      assert.deepEqual(provider.interrupts, [], 'the first Stop named A only');
      assert.equal(interruptPosts(service).length, 1, 'the first Stop named A on the wire');
      assert.equal(
        service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
        1,
        'one named Stop',
      );

      panel.session.bargeIn('operator');
      await tick(8);
      assert.deepEqual(provider.interrupts, [], 'the repeat did not blind-cancel unseen B');
      assert.equal(interruptPosts(service).length, 1, 'the repeat sent no second control request');
      assert.equal(
        service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
        1,
        'the repeat sent no second Stop',
      );

      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      await tick(8);
      assert.deepEqual(
        playback.state.buffers.map((buffer) => buffer.length),
        [64, 120, 144],
        'B’s two markers reached the audio graph',
      );
      assert.equal(panel.session.stoppedTurns.has('turn-b'), false, 'B was never blacklisted');

      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.002));
      await tick(8);
      assert.deepEqual(
        service.requests
          .filter((request) => request.path === '/audio/input')
          .map((request) => request.body.seq),
        [0, 1],
        'microphone chunks keep their seq order across both presses',
      );
    } finally {
      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      panel.session.dispose();
    }
  });

  test('a second Stop after cutting two held replies sends no untargeted cancel', async () => {
    const provider = fakeProvider();
    // Any provider cancel from the second press would land on this reply.
    provider.ownsTurn = () => true;
    const service = await bootService({ provider });
    const playback = makePlayback();
    const panel = makeSession(new PanelApi(service.transport()), null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.equal(playback.state.sources.length, 2, 'two replies are held');

      panel.session.bargeIn('operator');
      await tick(8);
      assert.equal(playback.state.sources[0].stopped, true);
      assert.equal(playback.state.sources[1].stopped, true);
      assert.deepEqual(provider.interrupts, [], 'the ambiguous Stop sent no provider cancel');
      assert.equal(interruptPosts(service).length, 0, 'an ambiguous Stop posts nothing');
      assert.equal(interruptPosts(service).length, 0, 'an ambiguous Stop posts nothing');

      panel.session.bargeIn('operator');
      await tick(8);
      assert.deepEqual(provider.interrupts, [], 'the repeat sent no blind provider cancel');
      assert.equal(
        service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
        0,
        'the repeat sent no service Stop either',
      );
      assert.equal(service.server.call.generation, 1, 'the repeat did not raise the floor');
      assert.equal(interruptPosts(service).length, 0, 'no ambiguous Stop was put on the wire');
    } finally {
      panel.session.dispose();
    }
  });

  test('a Stop after a genuinely new reply still names that reply', async () => {
    const provider = fakeProvider();
    provider.ownsTurn = (turnId) => turnId === 'turn-b';
    const service = await bootService({ provider });
    const playback = makePlayback();
    const panel = makeSession(new PanelApi(service.transport()), null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      panel.session.bargeIn('operator');
      await tick(8);
      assert.deepEqual(provider.interrupts, [], 'the first Stop did not touch the provider reply');

      // Only after the first Stop does the new reply become observable.
      provider.emit('transcript', {
        role: 'assistant',
        text: 'a genuinely new answer',
        turnId: 'turn-b',
        final: false,
        timestamp: Date.now(),
      });
      await tick(6);

      panel.session.bargeIn('operator');
      await tick(8);
      assert.deepEqual(provider.interrupts, ['operator'], 'the new reply is a fresh target');
      const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted.length, 2);
      assert.equal(interrupted[1].event.turnId, 'turn-b', 'the second Stop names the new reply');
    } finally {
      panel.session.dispose();
    }
  });

  /**
   * A named confirmation is a cut of that reply, not of the room. When two
   * replies are held, only the one the record names may be stopped.
   */
  test('a named confirmation with two replies held cuts only the named one', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const playback = makePlayback();
    const panel = makeSession(new PanelApi(service.transport()), null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.equal(playback.state.sources.length, 2, 'both replies are held');

      provider.emit('interrupted', { source: 'provider', atMs: Date.now(), turnId: 'turn-a' });
      await tick(8);

      assert.equal(playback.state.sources[0].stopped, true, 'the named reply was cut');
      assert.equal(playback.state.sources[1].stopped, false, 'the other held reply keeps playing');
      assert.ok(
        playback.state.buffers.some((buffer) => buffer.length === 120),
        'B’s first marker survived the named confirmation',
      );
      assert.equal(panel.session.stoppedTurns.has('turn-b'), false, 'B was never blacklisted');
    } finally {
      panel.session.dispose();
    }
  });

  /**
   * Two replies audibly held at once are genuinely ambiguous: the protocol can
   * name one, so the Stop cuts both locally and sends no blind provider cancel.
   */
  test('several audible replies are cut locally without an untargeted provider cancel', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const playback = makePlayback();
    const panel = makeSession(new PanelApi(service.transport()), null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.equal(playback.state.sources.length, 2, 'two replies are held');

      panel.session.bargeIn('operator');
      await tick(8);

      assert.equal(service.server.call.generation, 1, 'the ambiguous Stop did not raise the blind floor');
      assert.deepEqual(provider.interrupts, [], 'no untargeted provider cancel was sent');
      assert.equal(playback.state.sources[0].stopped, true, 'the first held reply was cut');
      assert.equal(playback.state.sources[1].stopped, true, 'the second held reply was cut');
      assert.equal(
        service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
        0,
        'no service Stop was posted for an ambiguous local cut',
      );
      assert.equal(panel.session.stoppedTurns.has('turn-a'), true);
      assert.equal(panel.session.stoppedTurns.has('turn-b'), true);
    } finally {
      panel.session.dispose();
    }
  });

  /**
   * A retry must not shed the target. Sending the retried Stop without it would
   * turn a named cut into the service-resolved one, which may cancel the newer
   * reply the first attempt never named.
   */
  test('a retried named Stop keeps the target and the floor', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const base = service.transport();
    const posts = [];
    let failFirst = true;
    const api = new PanelApi(async (request) => {
      if (request.path === '/control' && JSON.parse(request.body).action === 'interrupt') {
        posts.push(JSON.parse(request.body).payload);
        if (failFirst) {
          failFirst = false;
          throw new Error('socket hang up');
        }
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback, interruptRetryMs: 2 });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.equal(playback.state.sources.length, 1, 'A is held');

      panel.session.bargeIn('operator');
      await tick(40);

      assert.ok(posts.length >= 2, 'the failed echo was re-sent');
      assert.ok(
        posts.every((payload) => payload.turnId === 'turn-a'),
        'every attempt names the reply the Stop cut',
      );
      assert.equal(posts[0].generation, 1, 'the named Stop sends the floor it did not raise');
      assert.equal(service.server.call.generation, 1, 'the retry did not raise the floor either');
      assert.deepEqual(provider.interrupts, ['operator'], 'the adapter was asked to cancel A once');
      assert.equal(playback.state.sources[0].stopped, true, 'A was cut locally');
      const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted.length, 1, 'one Stop, one echo');
      assert.equal(interrupted[0].event.turnId, 'turn-a');
    } finally {
      panel.session.dispose();
    }
  });
});

/**
 * The provider's `turn_complete` says generation ended, not that playback did.
 * A Stop must follow what the player is still holding: the real `AudioPlayer`
 * in front of a fake Web Audio context proves the chunk was scheduled and still
 * sounding when the Stop arrived, which a recording stub cannot.
 */
describe('Stop follows the sound, not the provider completion record', () => {
  test('A completed by the provider while still sounding is cut, and its late tail cannot restart', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const playback = makePlayback();
    const panel = makeSession(new PanelApi(service.transport()), null, { playback });
    const AUDIO_A = pcm(64, 0.1);
    const LATE_A = pcm(80, 0.15);
    const AUDIO_B = pcm(120, 0.3);
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.equal(playback.state.sources.length, 1, 'A reached the audio graph');
      assert.equal(playback.state.sources[0].stopped, false, 'A is still sounding');
      assert.equal(playback.state.currentTime, 0, 'the clock never advanced');

      // Legitimate provider ordering: generation is complete, playback is not.
      provider.emit('turnComplete', { role: 'assistant', turnId: 'turn-a' });
      await tick(8);

      panel.session.bargeIn('operator');
      await tick(8);
      assert.equal(playback.state.sources[0].stopped, true, 'the sounding reply was cut');

      provider.emit('audio', { pcmBase64: LATE_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);

      assert.deepEqual(
        playback.state.buffers.map((buffer) => buffer.length),
        [64, 120],
        'only A and B were ever scheduled',
      );
      assert.equal(playback.state.sources.length, 2, 'late A scheduled nothing');
      assert.equal(playback.state.sources[1].stopped, false, 'B plays');
    } finally {
      panel.session.dispose();
    }
  });

  test('a delayed confirmation for A cannot cut B, and A stays blocked', async () => {
    const scripted = scriptedApi();
    const playback = makePlayback();
    const panel = makeSession(scripted.api, null, { playback });
    const AUDIO_A = pcm(64, 0.1);
    const LATE_A = pcm(80, 0.15);
    const AUDIO_B = pcm(120, 0.3);
    try {
      await panel.session.start(null);
      await panel.session.connect();
      await tick(4);

      scripted.push({
        events: [{ type: 'audio', gen: 1, seq: 1, turnId: 'turn-a', pcmBase64: AUDIO_A, sampleRate: 24_000 }],
      });
      await tick(4);
      panel.session.bargeIn('operator');
      await tick(6);
      assert.equal(panel.session.generation, 2, 'the Stop echoed');

      scripted.push({
        events: [{ type: 'audio', gen: 2, seq: 2, turnId: 'turn-b', pcmBase64: AUDIO_B, sampleRate: 24_000 }],
      });
      await tick(4);
      const bSource = playback.state.sources.at(-1);
      assert.equal(bSource?.stopped, false, 'B is sounding');

      // The panel's own Stop echo arrives late, then a provider confirmation
      // for the reply that Stop already cut. Neither may silence B.
      scripted.push({
        events: [{ type: 'interrupted', gen: 2, source: 'panel', turnId: null, atMs: 1 }],
      });
      await tick(4);
      scripted.push({
        events: [{ type: 'interrupted', gen: 3, source: 'provider', turnId: 'turn-a', atMs: 2 }],
      });
      await tick(4);
      assert.equal(bSource?.stopped, false, 'a delayed confirmation for A never cut B');
      assert.equal(
        playback.state.sources.filter((source) => source.stopped).length,
        1,
        'only the stopped reply was cut',
      );

      // A's tail at the newest generation is still the stopped reply.
      scripted.push({
        events: [{ type: 'audio', gen: 3, seq: 3, turnId: 'turn-a', pcmBase64: LATE_A, sampleRate: 24_000 }],
      });
      await tick(4);
      assert.equal(playback.state.buffers.length, 2, 'late A never reached the audio graph');
    } finally {
      panel.session.dispose();
    }
  });
});

/**
 * No panel identity means a local-only Stop. Once A is audible, a fresh
 * press names it and fences its tail without suppressing B.
 */
describe('early Stop before panel receives reply id, control failure, and mixed baseline', () => {
  const AUDIO_A = pcm(64, 0.1);
  const LATE_A = pcm(80, 0.15);
  const AUDIO_B = pcm(120, 0.3);

  test('unnamed Stop preserves an unseen reply; a later named Stop rejects its tail', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const base = service.transport();
    let holdPolls = false;
    const heldPolls = [];
    const api = new PanelApi(async (request) => {
      // Hold the poll *before* it reaches the service, so the batch carrying A
      // is never delivered until the test releases it.
      if (holdPolls && request.path.startsWith('/audio/events')) {
        await new Promise((resolve) => heldPolls.push(resolve));
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      // Hold `/audio/events` so the panel never receives `turn-a` before Stop.
      // A poll already parked at the service when the flag flips would resolve
      // with the audio, so wait until a poll is genuinely held in the gate.
      holdPolls = true;
      for (let i = 0; i < 200 && heldPolls.length === 0; i += 1) await tick(1);
      assert.equal(heldPolls.length, 1, 'the panel has a poll waiting for the test');
      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(6);
      assert.equal(playback.state.sources.length, 0, 'panel has not received A yet');

      panel.session.bargeIn('operator');
      await tick(6);

      // The service must not resolve an unnamed press from mutable state.
      const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted.length, 0);
      assert.equal(provider.interrupts.length, 0);

      // Once the held poll arrives the user can identify A.
      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      await tick(8);

      assert.equal(playback.state.sources.length, 1);
      panel.session.bargeIn('operator');
      await tick(6);
      assert.equal(playback.state.sources[0].stopped, true);
      assert.equal(service.server.events.filter(e => e.event.type === 'interrupted')[0].event.turnId, 'turn-a');
      provider.emit('audio', { pcmBase64: LATE_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.equal(playback.state.sources.length, 1, 'late A never reached playback');

      // Next reply B starts with a new turn id and plays normally.
      provider.emit('turnComplete', { role: 'assistant', turnId: 'turn-a' });
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.equal(playback.state.sources.length, 2, 'B played');
      assert.equal(playback.state.buffers[1].length, 120);
    } finally {
      holdPolls = false;
      while (heldPolls.length > 0) heldPolls.shift()();
      panel.session.dispose();
    }
  });

  test('hung and refused interrupt controls keep local Stop quiet and allow recovery', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const base = service.transport();
    let mode = 'hang';
    let releaseHung = null;
    const api = new PanelApi(async (request) => {
      if (request.path === '/control' && JSON.parse(request.body).action === 'interrupt') {
        if (mode === 'hang') {
          return new Promise((resolve) => {
            releaseHung = () => resolve(base(request));
          });
        }
        if (mode === 'fail-once') {
          mode = 'pass';
          return {
            status: 503,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ok: false, v: 2, code: 'SERVICE_UNAVAILABLE', message: 'busy' }),
          };
        }
        if (mode === 'no-call') {
          return {
            status: 409,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ok: false, v: 2, code: 'NO_CALL', message: 'no call' }),
          };
        }
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.equal(playback.state.sources.length, 1);

      // Hung interrupt: local playback stops and late A is blocked immediately.
      panel.session.bargeIn('operator');
      await tick(4);
      assert.equal(playback.state.sources[0].stopped, true, 'local playback stopped while control hung');
      provider.emit('audio', { pcmBase64: LATE_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(4);
      assert.equal(playback.state.sources.length, 1, 'late A blocked while control hung');

      // Release hung control, then simulate a 503 transient failure that retries and lands.
      releaseHung();
      await tick(8);
      mode = 'fail-once';
      panel.session.bargeIn('operator');
      await tick(12);
      assert.equal(panel.session.isConnected, true);

      // B plays at the aligned generation after retry succeeds.
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(8);
      assert.equal(playback.state.sources.length, 2, 'B plays after transient refusal retry');
      assert.equal(playback.state.sources[1].stopped, false);

      // Refused 409 NO_CALL disarms cleanly without crashing the session.
      mode = 'no-call';
      panel.session.bargeIn('operator');
      await tick(8);
      assert.equal(panel.session.isConnected, true);
    } finally {
      releaseHung?.();
      panel.session.dispose();
    }
  });

  test('mixed pair: a current panel refuses a 334d9e3 service before it dials', async () => {
    const provider = fakeProvider();
    const service = await bootHistoricalService('334d9e3', {
      provider,
      config: { provider: 'gemini-live', model: 'models/gemini-3.8-live', voice: null },
    });
    const playback = makePlayback();
    const panel = makeSession(new PanelApi(service.transport()), null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      const health = await service.request({ method: 'GET', path: '/health' });
      assert.equal(
        health.body.safeSpeechStop,
        undefined,
        'the predecessor advertises no safe automatic-Stop revision',
      );

      // The panel reads the proof before the device or the provider. An older
      // service would resolve an unnamed Stop from whatever reply is current,
      // so the pair must never reach a call: it is refused, not adapted.
      assert.equal(panel.session.isConnected, false, 'the new panel never paired');
      assert.match(panel.view.scopeUnenforceable ?? '', /service is out of date/i);
      assert.match(panel.view.statusLine ?? '', /out of date.*update/i);
      assert.deepEqual(
        service.requests.filter((request) =>
          ['connect', 'connect-confirmed'].includes(request.body?.action)),
        [],
        'no dial reached the predecessor',
      );
      assert.equal(
        service.requests.filter((request) => request.path === '/audio/input').length,
        0,
        'the refused pair forwarded no microphone audio',
      );
      assert.deepEqual(provider.interrupts, [], 'the refused pair asked the adapter to cancel nothing');
      assert.deepEqual(playback.state.sources, [], 'the refused pair scheduled no reply');
    } finally {
      panel.session.dispose();
    }
  });
});

/**
 * A microphone speech onset carries no reply identity. A rising level is not a
 * press of the Stop button and cannot prove which reply the person is talking
 * over, so it must never cancel a reply — not the one already held, and not one
 * the provider may have started from a quiet prefix. Only the provider naming
 * the interrupted turn, or the operator's explicit press, may stop a reply.
 */
describe('a speech onset without a reply identity never stops a reply', () => {
  const AUDIO_A = pcm(64, 0.1);
  const AUDIO_B = pcm(120, 0.3);
  const AUDIO_C_FIRST = pcm(88, 0.35);
  const AUDIO_C_LAST = pcm(112, 0.4);
  const MIC_FRAME = 9_600;

  function interruptPosts(service) {
    return service.requests.filter(
      (request) => request.path === '/control' && request.body?.action === 'interrupt',
    );
  }

  test('a quiet prefix and a louder continuation leave B running and keep C whole', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const base = service.transport();
    const polls = { hold: false, waiting: [] };
    const api = new PanelApi(async (request) => {
      if (polls.hold && request.path.startsWith('/audio/events')) {
        await new Promise((resolve) => polls.waiting.push(resolve));
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      // The explicit press names and cuts only the reply the person can hear.
      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      assert.deepEqual(playback.state.buffers.map((buffer) => buffer.length), [64], 'A is sounding');

      panel.session.bargeIn('operator');
      await tick(8);
      assert.deepEqual(provider.interrupts, ['operator'], 'the press named A to the adapter');
      const firstPosts = interruptPosts(service);
      assert.equal(firstPosts.length, 1, 'the press posted one control');
      assert.equal(firstPosts[0].body.payload.reason, 'operator');
      assert.equal(firstPosts[0].body.payload.turnId, 'turn-a');
      assert.equal(playback.state.sources[0].stopped, true, 'the audible reply was cut');

      // The quiet prefix of the next utterance is forwarded like any other
      // audio: the uplink has no volume gate and no edge to interpret.
      panel.capture.frame(new Float32Array(MIC_FRAME).fill(392 / 32_767));
      await tick(8);

      // B is already generating at the adapter, but the panel has no identity
      // for it: the poll is parked before B's audio arrives.
      polls.hold = true;
      for (let i = 0; i < 400 && polls.waiting.length === 0; i += 1) await tick(1);
      assert.equal(polls.waiting.length, 1, 'a poll is parked before the service');
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(6);
      assert.equal(service.server.call.generation, 1, 'B is generating on the old floor');
      assert.equal(playback.state.buffers.length, 1, 'B has not reached the panel yet');

      // A louder continuation is the same utterance. It cancels nothing: no
      // local edge can prove B is not the answer to the quiet prefix.
      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.5));
      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.5));
      await tick(8);
      assert.equal(panel.session.generation, 1, 'the louder frames raised no local floor');
      assert.equal(interruptPosts(service).length, 1, 'no second Stop was put on the wire');
      assert.deepEqual(provider.interrupts, ['operator'], 'the adapter still has only the explicit press');
      assert.equal(playback.state.buffers.length, 1, 'nothing was stopped or suppressed');

      // B's already-generated chunk arrives at the unchanged floor and plays.
      // Without identifying evidence, the documented boundary is that it may
      // overlap the person speaking.
      polls.hold = false;
      while (polls.waiting.length > 0) polls.waiting.shift()();
      await tick(8);
      assert.deepEqual(
        playback.state.buffers.map((buffer) => buffer.length),
        [64, 120],
        'the unseen reply was not guessed at, so it may continue',
      );
      assert.equal(playback.state.sources[1].stopped, false, 'B was never cancelled');

      // The provider starts C as the answer to the new utterance. Nothing local
      // targets it: no cancel, no floor, no disposition from the earlier edge.
      provider.emit('transcript', {
        role: 'user',
        text: 'the new question',
        turnId: 'user-1',
        final: true,
        timestamp: Date.now(),
      });
      await tick(6);
      provider.emit('audio', { pcmBase64: AUDIO_C_FIRST, sampleRate: 24_000, turnId: 'turn-c' });
      await tick(8);
      provider.emit('audio', { pcmBase64: AUDIO_C_LAST, sampleRate: 24_000, turnId: 'turn-c' });
      await tick(8);
      assert.deepEqual(
        playback.state.buffers.map((buffer) => buffer.length),
        [64, 120, 88, 112],
        'every delivered chunk reached the graph once and in order',
      );
      assert.equal(playback.state.sources.length, 4, 'one source per scheduled chunk');
      assert.equal(playback.state.sources[2].stopped, false, 'C’s first chunk plays');
      assert.equal(playback.state.sources[3].stopped, false, 'C’s last chunk plays');
      assert.equal(interruptPosts(service).length, 1, 'C was never cancelled');
      assert.deepEqual(provider.interrupts, ['operator'], 'the adapter was never asked to cancel C');

      // The microphone is never gated by a Stop: every marker is forwarded
      // once, in the order it was spoken.
      panel.capture.frame(new Float32Array(MIC_FRAME).fill(0.002));
      await tick(8);
      assert.deepEqual(
        service.requests
          .filter((request) => request.path === '/audio/input')
          .map((request) => request.body.seq),
        [0, 1, 2, 3],
        'mic markers remain once and in order across the Stop',
      );
      assert.equal(provider.sentAudio.length, 4, 'every microphone marker reached the adapter once');
    } finally {
      polls.hold = false;
      while (polls.waiting.length > 0) polls.waiting.shift()();
      panel.session.dispose();
    }
  });

  test('a stale chunk rejected by the floor cannot re-arm the button and cancel a fresh reply', async () => {
    const provider = fakeProvider();
    provider.ownsTurn = (turnId) => turnId === 'turn-b';
    const service = await bootService({ provider });
    const base = service.transport();
    const polls = { hold: false, waiting: [] };
    const api = new PanelApi(async (request) => {
      if (polls.hold && request.path.startsWith('/audio/events')) {
        await new Promise((resolve) => polls.waiting.push(resolve));
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      // A provider interruption raised the floor to 2. A delayed gen-1 chunk
      // must not re-arm a duplicate operator press that saw no reply.
      provider.emit('interrupted', { source: 'provider', turnId: 'ended', atMs: Date.now() });
      await tick(8);
      panel.session.bargeIn('operator');
      assert.equal(panel.session.generation, 2);
      const ctx = service.server.byOwner.get('panel-a');
      service.server.enqueue(ctx, { type: 'audio', turnId: 'turn-a', gen: 1, seq: 1, pcmBase64: AUDIO_A, sampleRate: 24_000 });
      await tick(8);
      assert.deepEqual(provider.interrupts, [], 'the unnamed press was local only');
      assert.equal(playback.state.buffers.length, 0, 'the stale chunk never reached the graph');

      // A fresh reply B is generating at the adapter, still unknown to the
      // panel. A press that re-arms on the rejected chunk would blind-cancel it.
      polls.hold = true;
      for (let i = 0; i < 400 && polls.waiting.length === 0; i += 1) await tick(1);
      provider.emit('audio', { pcmBase64: AUDIO_B, sampleRate: 24_000, turnId: 'turn-b' });
      await tick(6);

      const beforePress = interruptPosts(service).length;
      panel.session.bargeIn('operator');
      await tick(8);
      assert.equal(interruptPosts(service).length, beforePress, 'the duplicate press sent no control');
      assert.deepEqual(provider.interrupts, [], 'the unseen fresh reply was never cancelled');

      polls.hold = false;
      while (polls.waiting.length > 0) polls.waiting.shift()();
      await tick(8);
      assert.deepEqual(
        playback.state.buffers.map((buffer) => buffer.length),
        [120],
        'the fresh reply still plays',
      );
    } finally {
      polls.hold = false;
      while (polls.waiting.length > 0) polls.waiting.shift()();
      panel.session.dispose();
    }
  });

  test('a bare unseen turn_complete cannot re-arm the button and cancel a fresh reply', async () => {
    const provider = fakeProvider();
    provider.ownsTurn = () => true;
    const service = await bootService({ provider });
    const base = service.transport();
    const polls = { hold: false, waiting: [] };
    const api = new PanelApi(async (request) => {
      if (polls.hold && request.path.startsWith('/audio/events')) {
        await new Promise((resolve) => polls.waiting.push(resolve));
      }
      return base(request);
    });
    const playback = makePlayback();
    const panel = makeSession(api, null, { playback });
    try {
      await panel.session.start('/workspace/code/demo');
      await panel.session.connect();
      await tick(8);

      provider.emit('audio', { pcmBase64: AUDIO_A, sampleRate: 24_000, turnId: 'turn-a' });
      await tick(8);
      panel.session.bargeIn('operator');
      await tick(8);
      assert.equal(interruptPosts(service).length, 1, 'the visible Stop named A');

      // B only completes: it was never rendered and never heard.
      provider.emit('turnComplete', { role: 'assistant', turnId: 'turn-b' });
      await tick(8);
      assert.equal(panel.session.openTurns.has('turn-b'), false, 'B was never an open bubble');

      // C is generating at the adapter, still unknown to the panel.
      polls.hold = true;
      for (let i = 0; i < 400 && polls.waiting.length === 0; i += 1) await tick(1);
      provider.emit('audio', { pcmBase64: AUDIO_C_FIRST, sampleRate: 24_000, turnId: 'turn-c' });
      await tick(6);

      const beforePress = interruptPosts(service).length;
      panel.session.bargeIn('operator');
      await tick(8);
      assert.equal(interruptPosts(service).length, beforePress, 'the duplicate press sent no control');
      assert.deepEqual(provider.interrupts, ['operator'], 'the unseen fresh reply was never cancelled');

      polls.hold = false;
      while (polls.waiting.length > 0) polls.waiting.shift()();
      await tick(8);
      assert.deepEqual(
        playback.state.buffers.map((buffer) => buffer.length),
        [64, 88],
        'A and the fresh reply C play; the unseen completion changed nothing',
      );
    } finally {
      polls.hold = false;
      while (polls.waiting.length > 0) polls.waiting.shift()();
      panel.session.dispose();
    }
  });
});

// Faults are injected at the real control transport, not inside CallSession.
// The two loss modes are indistinguishable to the panel, but not to the adapter.
describe('operator Stop retry isolation', () => {
  for (const loss of ['request', 'acknowledgement']) {
    for (const named of [true, false]) {
      test(`${named ? 'held' : 'unnamed'} Stop: lost ${loss} cannot cut the successor`, async () => {
        const provider = fakeProvider();
        const service = await bootService({ provider });
        const base = service.transport();
        const posts = [];
        const api = new PanelApi(async request => {
          const body = request.path === '/control' && JSON.parse(request.body);
          if (body.action !== 'interrupt') return base(request);
          posts.push(body.payload);
          if (posts.length === 1) {
            if (loss === 'acknowledgement') await base(request);
            throw new Error(`lost ${loss}`);
          }
          return base(request);
        });
        const panel = makeSession(api, null, { interruptRetryMs: 30 });
        const audio = (turnId, n) => provider.emit('audio', { turnId, pcmBase64: pcm(n), sampleRate: 24_000 });
        try {
          await panel.session.start(null);
          await panel.session.connect();
          await tick(6);
          audio('A', 64);
          if (named) assert.ok(await waitFor(() => panel.playback.state.sources.length === 1));
          panel.session.bargeIn('operator');
          if (named) assert.equal(panel.playback.state.sources[0].stopped, true);
          await tick(3);
          // For a dropped named request keep A generating until retry: it must
          // still be cancelled. For the other cases B starts before recovery.
          if (named && loss === 'request') assert.ok(await waitFor(() => provider.interrupts.length > 0));
          audio('B', 120);
          panel.capture.frame(new Float32Array(9_600).fill(0.01));
          await new Promise(resolve => setTimeout(resolve, 80));
          audio('B', 88);
          await tick(8);
          assert.equal(provider.interrupts.length, named ? 1 : 0, 'adapter cancellation count');
          assert.equal(posts.length, named ? 2 : 0, 'no control without a press-time identity');
          if (named) assert.deepEqual(posts[1], posts[0], 'same call, press, reply and floor');
          assert.deepEqual(panel.playback.state.buffers.slice(-2).map(b => b.length), [120, 88]);
          assert.deepEqual(panel.playback.state.sources.slice(-2).map(s => s.stopped), [false, false]);
          assert.equal(provider.sentAudio.length, 1, 'microphone marker delivered once');
          if (!named) assert.ok(panel.view.notices.some(n => /provider may still be speaking/i.test(n.text)));
        } finally { panel.session.dispose(); await service.server.stop(); }
      });
    }
  }

  test('confirmed OpenAI registry call: Stop A only; mic and successor reach their endpoints', async () => {
    const { EventEmitter } = await import('node:events');
    const { loadSource } = await import('./helpers/load.js');
    const { createProvider } = await loadSource('service/providers/registry.ts');
    const socket = new EventEmitter(), frames = [];
    const model = 'gpt-realtime';
    const send = record => socket.emit('message', JSON.stringify(record));
    socket.readyState = 1;
    socket.send = wire => frames.push(JSON.parse(wire));
    socket.close = () => { socket.readyState = 3; socket.emit('close', 1000, 'finished'); };
    const service = await bootService({ config: { provider: 'openai-realtime', model, voice: null },
      createProvider: (id, config, deps) => createProvider(id, config, { ...deps, createSocket() {
        setImmediate(() => { socket.emit('open'); send({ type: 'session.created', session: { model } });
          send({ type: 'session.updated', session: {} }); });
        return socket;
      } }) });
    const panel = makeSession(new PanelApi(service.transport()), null);
    const created = id => send({ type: 'response.created', response: { id } });
    const audio = (id, samples) => send({ type: 'response.output_audio.delta', response_id: id,
      item_id: `item-${id}`, delta: pcm(samples) });
    try {
      await panel.session.start(null); await panel.session.connect();
      assert.equal(service.server.call.provider, 'openai-realtime');
      created('A'); audio('A', 64);
      assert.ok(await waitFor(() => panel.playback.state.sources.length === 1));
      panel.session.bargeIn('operator');
      assert.ok(await waitFor(() => frames.some(f => f.type === 'response.cancel')));
      created('B'); audio('B', 120); audio('B', 88);
      panel.capture.frame(new Float32Array(9600).fill(0.01));
      assert.ok(await waitFor(() => panel.playback.state.sources.length === 3 && frames.some(f => f.type === 'input_audio_buffer.append')));
      assert.deepEqual(frames.filter(f => f.type === 'response.cancel').map(f => f.response_id), ['A']);
      assert.equal(frames.filter(f => f.type === 'input_audio_buffer.append').length, 1);
      assert.deepEqual(panel.playback.state.buffers.map(b => b.length), [64, 120, 88]);
      assert.deepEqual(panel.playback.state.sources.map(s => s.stopped), [true, false, false]);
    } finally { panel.session.dispose(); await service.server.stop(); }
  });

  for (const [finished, mode] of [[true, 'none'], [true, 'retry'], [false, 'none'], [false, 'immediate'], [false, 'retry']]) {
    test(`${finished ? 'finished' : 'active'} reply, real Gemini with ${mode} Stop`, async () => {
      const { WebSocketServer } = await import('ws');
      const { once } = await import('node:events');
      const { loadSource } = await import('./helpers/load.js');
      const { createProvider } = await loadSource('service/providers/registry.ts');
      const socketServer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      await once(socketServer, 'listening');
      const oldHost = process.env.CHAMBERVOICE_GEMINI_API_HOST;
      process.env.CHAMBERVOICE_GEMINI_API_HOST = `127.0.0.1:${socketServer.address().port}`;
      let socket, release, calls = 0;
      const frames = [], posts = [];
      socketServer.on('connection', peer => {
        socket = peer;
        peer.on('message', data => frames.push(JSON.parse(data)));
        peer.send(JSON.stringify({ setupComplete: {} }));
      });
      const service = await bootService({ createProvider(...args) {
        const adapter = createProvider(...args);
        const interrupt = adapter.interrupt.bind(adapter);
        adapter.interrupt = reason => { calls++; return interrupt(reason); };
        return adapter;
      } });
      const wire = service.transport();
      const api = new PanelApi(async request => {
        const body = request.path === '/control' && JSON.parse(request.body);
        if (body.action === 'interrupt') {
          posts.push(body.payload);
          if (mode === 'retry') {
            if (posts.length === 1) throw Error('request lost');
            await new Promise(resolve => { release = resolve; });
          }
        }
        return wire(request);
      });
      const panel = makeSession(api, null);
      const send = serverContent => socket.send(JSON.stringify({ serverContent }));
      const audio = n => send({ modelTurn: { parts: [{ inlineData: { data: pcm(n), mimeType: 'audio/pcm;rate=24000' } }] } });
      const users = () => service.server.events.map(e => e.event).filter(e => e.type === 'transcript' && e.role === 'user');
      const prompts = () => frames.filter(f => f.clientContent?.turns?.some(t => t.parts.some(p => p.text === 'next question')));
      try {
        await panel.session.start(null);
        await panel.session.connect();
        audio(64);
        assert.ok(await waitFor(() => panel.playback.state.sources.length === 1));
        assert.ok((await api.control({ v: 2, action: 'text', payload: { text: 'next question' } })).ok);
        assert.equal(prompts().length, 0);
        if (mode !== 'none') {
          panel.session.bargeIn('operator');
          assert.ok(await waitFor(() => mode === 'retry' ? release : calls === 1));
          assert.ok(panel.playback.state.sources[0].stopped);
        }
        if (finished) send({ turnComplete: true });
        send({ inputTranscription: { text: 'first' } });
        assert.ok(await waitFor(() => users().some(e => !e.final)));
        if (mode === 'retry') {
          release();
          assert.ok(await waitFor(() => service.requests.some(r => r.body?.action === 'interrupt' && r.status === 200)));
          assert.deepEqual(posts[1], posts[0]);
        }
        send({ inputTranscription: { text: 'last' } });
        panel.capture.frame(new Float32Array(9_600).fill(0.01));
        assert.ok(await waitFor(() => frames.some(f => f.realtimeInput?.audio)));
        assert.ok(await waitFor(() => users().filter(e => !e.final).length === 2));
        assert.deepEqual({ userTurns: new Set(users().map(e => e.turnId)).size,
          prematureFinals: users().filter(e => e.final).length, interrupts: calls },
          { userTurns: 1, prematureFinals: 0, interrupts: !finished && mode !== 'none' ? 1 : 0 });
        if (!finished) {
          assert.equal(prompts().length, 0, 'queued until the real provider boundary');
          send({ turnComplete: true });
          assert.ok(await waitFor(() => users().some(e => e.final)));
          assert.deepEqual(users().filter(e => e.final).map(e => e.turnId), [users()[0].turnId]);
        }
        assert.ok(await waitFor(() => prompts().length === 1, 800));
        if (mode !== 'none') {
          assert.equal(service.requests.find(r => r.body?.action === 'interrupt').responseBody.adapterNotified, false);
          assert.ok(panel.view.notices.some(n => /provider may still be speaking/i.test(n.text)));
        }
        audio(120); audio(88);
        assert.ok(await waitFor(() => panel.playback.state.sources.length === 3));
        assert.deepEqual(panel.playback.state.buffers.slice(-2).map(b => b.length), [120, 88]);
        assert.deepEqual(panel.playback.state.sources.slice(-2).map(s => s.stopped), [false, false]);
        assert.equal(frames.filter(f => f.realtimeInput?.audio).length, 1);
        assert.equal(prompts().length, 1);
      } finally {
        release?.(); panel.session.dispose(); await service.server.stop();
        if (oldHost === undefined) delete process.env.CHAMBERVOICE_GEMINI_API_HOST;
        else process.env.CHAMBERVOICE_GEMINI_API_HOST = oldHost;
        for (const peer of socketServer.clients) peer.terminate();
        await new Promise(resolve => socketServer.close(resolve));
      }
    });
  }

  test('finished reply review: four presses during 503 share one bounded retry budget', async () => {
    const provider = fakeProvider(), service = await bootService({ provider }), wire = service.transport();
    const posts = [];
    const panel = makeSession(new PanelApi(async request => {
      const b = request.path === '/control' && JSON.parse(request.body);
      if (b.action !== 'interrupt') return wire(request);
      posts.push(b.payload.turnId);
      return { status: 503, body: JSON.stringify({ ok: false, code: 'SERVICE_UNAVAILABLE', message: 'temporary', retryable: true }) };
    }), null, { interruptRetryMs: 50 });
    try {
      await panel.session.start(null); await panel.session.connect();
      for (const [i, turnId] of ['A','B','C','D'].entries()) {
        provider.emit('audio', { turnId, pcmBase64: pcm(64), sampleRate: 24_000 });
        assert.ok(await waitFor(() => panel.playback.state.sources.length === i + 1));
        panel.session.bargeIn('operator');
        assert.ok(panel.playback.state.sources[i].stopped);
        assert.equal(panel.session.stops.size, 1);
      }
      await new Promise(resolve => setTimeout(resolve, 220));
      assert.deepEqual(posts, ['A','A','A']);
      assert.equal(panel.session.stops.size, 0);
      assert.equal(provider.interrupts.length, 0);
      await new Promise(resolve => setTimeout(resolve, 120));
      assert.equal(posts.length, 3, 'no further work without a new press');
      assert.ok(panel.view.notices.some(n => /provider may still be speaking/i.test(n.text)));
    } finally { panel.session.dispose(); await service.server.stop(); }
  });

  test('finished reply review: repeated press silences an unidentified scheduled source without guessing', async () => {
    const provider = fakeProvider(), service = await bootService({ provider });
    const panel = makeSession(new PanelApi(service.transport()), null);
    try {
      await panel.session.start(null); await panel.session.connect();
      panel.session.bargeIn('operator');
      provider.emit('audio', { turnId: '', pcmBase64: pcm(64), sampleRate: 24_000 });
      assert.ok(await waitFor(() => panel.playback.state.sources.length === 1));
      panel.session.bargeIn('operator');
      assert.ok(panel.playback.state.sources[0].stopped);
      // Even an open transcript cannot identify an unnamed sounding source.
      provider.emit('transcript', { role: 'assistant', text: 'next', final: false, turnId: 'B' });
      provider.emit('audio', { turnId: '', pcmBase64: pcm(88), sampleRate: 24_000 });
      assert.ok(await waitFor(() => panel.playback.state.sources.length === 2));
      panel.session.bargeIn('operator');
      assert.ok(panel.playback.state.sources[1].stopped);
      await tick(4);
      assert.deepEqual(provider.interrupts, []);
      assert.equal(service.requests.filter(r => r.body?.action === 'interrupt').length, 0);
    } finally { panel.session.dispose(); await service.server.stop(); }
  });

  test('lost acknowledgement while A still owns the adapter never dispatches twice', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const wire = service.transport();
    let attempts = 0;
    const panel = makeSession(new PanelApi(async request => {
      const response = await wire(request);
      if (request.path === '/control' && JSON.parse(request.body).action === 'interrupt' && ++attempts === 1) {
        throw new Error('lost acknowledgement');
      }
      return response;
    }), null);
    try {
      await panel.session.start(null);
      await panel.session.connect();
      provider.emit('audio', { turnId: 'A', pcmBase64: pcm(64), sampleRate: 24_000 });
      assert.ok(await waitFor(() => panel.playback.state.sources.length === 1));
      panel.session.bargeIn('operator');
      assert.ok(await waitFor(() => attempts === 2));
      assert.equal(provider.interrupts.length, 1);
      assert.equal(service.server.events.filter(e => e.event.type === 'interrupted').length, 1);
    } finally { panel.session.dispose(); await service.server.stop(); }
  });

  for (const older of ['safe-speech-stop.v1', 'safe-speech-stop.v2', 'safe-speech-stop.v3', 'safe-speech-stop.v4', 'safe-speech-stop.v5', 'safe-speech-stop.v6']) test(`${older} and current Stop peers refuse each other before microphone or dial`, async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const wire = service.transport();
    const panel = makeSession(new PanelApi(async request => {
      const reply = await wire(request);
      if (request.path !== '/health') return reply;
      return { ...reply, body: JSON.stringify({ ...JSON.parse(reply.body), safeSpeechStop: older }) };
    }), null);
    try {
      await panel.session.start(null);
      await panel.session.connect();
      assert.match(panel.view.scopeUnenforceable, /service is out of date/i);
      assert.equal(panel.capture.state.processors.length, 0);
      assert.equal(service.requests.some(r => ['attach-confirmed', 'connect-confirmed'].includes(r.body?.action)), false);
      const payload = { panelId: 'old-window', directory: null, scope: { mode: 'session', directory: null, sessionId: null },
        scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
        positionRepair: 'position-repair.v2', safeSpeechStop: older };
      for (const action of ['attach-confirmed', 'connect-confirmed']) {
        const reply = await service.request({ method: 'POST', path: '/control', body: { v: 2, action, payload } });
        assert.equal(reply.status, 400);
        assert.equal(reply.body.code, 'PANEL_UPDATE_REQUIRED');
        assert.equal(reply.body.field, 'safeSpeechStop');
      }
      assert.equal(service.server.byOwner.size, 0);
      assert.equal(provider.state, 'connecting', 'no adapter dial');
    } finally { panel.session.dispose(); await service.server.stop(); }
  });

  test('a delayed failure after redial cannot interrupt the replacement provider', async () => {
    const providers = [];
    const service = await bootService({ createProvider() { const p = fakeProvider(); providers.push(p); return p; } });
    const base = service.transport();
    let rejectOld;
    const posts = [];
    const api = new PanelApi(async request => {
      const body = request.path === '/control' && JSON.parse(request.body);
      if (body.action === 'interrupt') {
        posts.push(body.payload);
        if (posts.length === 1) return new Promise((_, reject) => { rejectOld = reject; });
      }
      return base(request);
    });
    const panel = makeSession(api, null);
    try {
      await panel.session.start(null);
      await panel.session.connect();
      providers[0].emit('audio', { turnId: 'same-id', pcmBase64: pcm(64), sampleRate: 24_000 });
      assert.ok(await waitFor(() => panel.playback.state.sources.length === 1));
      panel.session.bargeIn('operator');
      assert.ok(await waitFor(() => rejectOld));
      await panel.session.disconnect();
      await panel.session.connect();
      providers[1].emit('audio', { turnId: 'same-id', pcmBase64: pcm(120), sampleRate: 24_000 });
      assert.ok(await waitFor(() => panel.playback.state.sources.length === 2));
      rejectOld(new Error('old call transport failed'));
      await tick(20);
      assert.deepEqual(providers.map(p => p.interrupts.length), [0, 0]);
      assert.equal(posts.length, 1);
      assert.equal(panel.playback.state.sources[1].stopped, false);
      panel.capture.frame(new Float32Array(9_600).fill(0.01));
      await tick(6);
      assert.equal(providers[1].sentAudio.length, 1);
    } finally { panel.session.dispose(); await service.server.stop(); }
  });
});
