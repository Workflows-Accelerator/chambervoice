/**
 * Playback after the call is over.
 *
 * `stopPlayback()` stops the sources already scheduled but deliberately leaves
 * the decode queue alone. That is right for a barge-in, where `dropBelow()`
 * prunes by generation, but wrong for a teardown: the chunks waiting in the
 * queue belong to the call that just ended, and a real browser fires `ended`
 * for every stopped source. The `onended` handler then found a non-empty queue
 * and scheduled it again — the ended call kept talking.
 *
 * These tests use the real `AudioPlayer` (not a recorder stub) with a context
 * that models scheduling and lets the test deliver the `ended` events a browser
 * would. The Chromium harness proves the same paths against the built panel.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { loadPanelBundle } from './helpers/load-panel.js';
import {
  bootService,
  fakeProvider,
  makeCapture,
  makeMicHandle,
  makePlayback,
  makeView,
  pcm,
  tick,
} from './helpers/inprocess.js';

const { AudioPlayer, CallSession, PANEL_COPY, PanelApi } = await loadPanelBundle();

/** One panel window with the real player in front of the fake audio context. */
async function startPanel(service, transport = service.transport()) {
  const view = makeView();
  const capture = makeCapture(48_000);
  const playback = makePlayback();
  const microphone = makeMicHandle();
  const player = new AudioPlayer({
    createContext: () => playback.context,
    onVolumeChange: (volume) => view.setPlaybackLevel(volume),
    onPlaybackStateChange: (isPlaying) => view.setPlayback(isPlaying),
  });
  const session = new CallSession({
    api: new PanelApi(transport),
    view,
    openMicrophone: async () => microphone.handle,
    storage: { get: async () => undefined, set: async () => {} },
    openSession: async () => {},
    createCaptureContext: () => capture.context,
    createPlayer: () => player,
    panelId: 'panel-a',
    pollTimeoutMs: 1,
    pollBackoffMs: 1,
    statusIntervalMs: 3_600_000,
    retryDelaysMs: [2_000, 4_000, 8_000],
    interruptRetryMs: 1,
  });
  return { session, view, playback, microphone, player };
}

/** A deep same-generation queue: a few scheduled, many still waiting. */
function emitDeepQueue(provider, turnId) {
  for (let i = 0; i < 80; i += 1) {
    provider.emit('audio', { pcmBase64: pcm(480), sampleRate: 24_000, turnId });
  }
}

async function waitFor(predicate, turns = 200) {
  for (let i = 0; i < turns; i += 1) {
    if (predicate()) return true;
    await tick(1);
  }
  return predicate();
}

/**
 * A transport that parks one control action on a gate, so "before the reply"
 * is a real window rather than a lucky tick.
 *
 * `before: true` holds the request (a slow network: the service has not seen
 * it). `before: false` lets the service answer, then holds the reply (a call
 * that is already open while the panel still waits for its connect response).
 */
function gatedTransport(service, action, { before = true } = {}) {
  const real = service.transport();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let held = 0;
  return {
    get held() {
      return held > 0;
    },
    release,
    async transport(call) {
      const isAction = call.path === '/control' && call.body && JSON.parse(call.body).action === action;
      if (isAction && before) {
        held += 1;
        await gate;
      }
      const answer = await real(call);
      if (isAction && !before) {
        held += 1;
        await gate;
      }
      return answer;
    },
  };
}

/**
 * A transport whose next `/audio/events` answer the test can replace. The real
 * service never emits an audio record after a call is over, so the records
 * below are synthetic; only the panel's handling of them is under test.
 *
 * The injected batch reuses the cursor of the last real answer: a synthetic
 * cursor far above the service's would make the panel's next real poll look
 * like a rewound service, which is a different scenario with its own test.
 */
function injectableTransport(service) {
  const real = service.transport();
  const pending = [];
  let cursor = 0;
  return {
    inject(batch) {
      pending.push(batch);
    },
    async transport(call) {
      if (call.path === '/audio/events' && pending.length > 0) {
        return {
          status: 200,
          body: JSON.stringify({
            cursor,
            call: service.server.call,
            events: [],
            truncated: false,
            dropped: 0,
            ...pending.shift(),
          }),
        };
      }
      const reply = await real(call);
      if (call.path === '/audio/events') {
        try {
          const body = JSON.parse(reply.body);
          if (typeof body.cursor === 'number') cursor = body.cursor;
        } catch {
          // A non-JSON reply is the real transport's own failure to report.
        }
      }
      return reply;
    },
  };
}

describe('an ended call keeps no queued audio', () => {
  test('stopAndDiscard drops the queue before the stopped sources report ended', () => {
    const playback = makePlayback();
    const player = new AudioPlayer({ createContext: () => playback.context });

    for (let i = 0; i < 80; i += 1) {
      player.play({ gen: 1, pcmBase64: pcm(480), sampleRate: 24_000 });
    }
    const scheduled = [...playback.state.sources];
    assert.ok(scheduled.length > 0, 'the lookahead scheduled some sources');
    assert.ok(player.queued > 0, 'the rest are still waiting in the queue');

    player.stopAndDiscard();

    assert.equal(player.queued, 0, 'the pending chunks are gone');
    assert.ok(scheduled.every((source) => source.stopped), 'every scheduled source was stopped');
    assert.equal(player.isPlaying, false);

    // What a browser does after `stop()`: one `ended` event per source.
    for (const source of scheduled) source.onended?.();

    assert.equal(
      playback.state.sources.length,
      scheduled.length,
      'no stopped source scheduled the discarded queue',
    );
    assert.equal(player.queued, 0);
  });

  test('a terminal close with a deep queue schedules nothing after teardown', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = await startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await tick(4);
    await panel.session.connect();
    await tick(6);

    emitDeepQueue(provider, 'terminal-deep');
    await tick(6);
    const scheduled = [...panel.playback.state.sources];
    assert.ok(scheduled.length > 0, 'the reply is audible');
    assert.ok(panel.player.queued > 0, 'a deep queue is waiting');

    provider.emit('closed', { code: 1000, reason: 'synthetic terminal close', willReconnect: false });
    await waitFor(() => panel.session.isConnected === false);
    await tick(4);

    const afterTeardown = panel.playback.state.sources.length;
    assert.equal(panel.view.connect.label, PANEL_COPY.call);
    assert.equal(panel.view.statusLine, PANEL_COPY.idle);
    assert.equal(panel.player.isPlaying, false);
    assert.ok(scheduled.every((source) => source.stopped), 'the scheduled sources were stopped');

    for (const source of scheduled) source.onended?.();
    await tick(4);
    assert.equal(
      panel.playback.state.sources.length,
      afterTeardown,
      'the ended call scheduled no further audio',
    );

    // A fresh call is not made deaf by the discard: its own audio plays.
    await panel.session.connect();
    await tick(6);
    provider.emit('audio', { pcmBase64: pcm(480), sampleRate: 24_000, turnId: 'next-call' });
    await tick(4);
    assert.ok(
      panel.playback.state.sources.length > afterTeardown,
      'the next call schedules its own audio',
    );
    panel.session.dispose();
  });

  test('Hang up with a deep queue schedules nothing after the teardown', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const panel = await startPanel(service);
    await panel.session.start('/workspace/code/demo');
    await tick(4);
    await panel.session.connect();
    await tick(6);

    emitDeepQueue(provider, 'hangup-deep');
    await tick(6);
    const scheduled = [...panel.playback.state.sources];
    assert.ok(scheduled.length > 0, 'the reply is audible');
    assert.ok(panel.player.queued > 0, 'a deep queue is waiting');

    await panel.session.disconnect();
    const afterTeardown = panel.playback.state.sources.length;

    assert.equal(panel.view.connect.label, PANEL_COPY.call);
    assert.equal(panel.view.statusLine, PANEL_COPY.idle);
    assert.equal(panel.player.queued, 0);
    assert.equal(panel.player.isPlaying, false);

    for (const source of scheduled) source.onended?.();
    await tick(4);
    assert.equal(
      panel.playback.state.sources.length,
      afterTeardown,
      'Hang up left no audio that a stopped source could restart',
    );
    assert.equal(panel.view.statusLine, PANEL_COPY.idle);
    panel.session.dispose();
  });

  test('Hang up silences the queue before the reply and refuses audio until the next call', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const held = gatedTransport(service, 'disconnect');
    const panel = await startPanel(service, held.transport);
    await panel.session.start('/workspace/code/demo');
    await tick(4);
    await panel.session.connect();
    await tick(6);

    emitDeepQueue(provider, 'hangup-held');
    await tick(6);
    const scheduled = [...panel.playback.state.sources];
    assert.ok(scheduled.length > 0, 'the reply is audible');
    assert.ok(panel.player.queued > 0, 'a deep queue is waiting');

    const ending = panel.session.disconnect();
    await waitFor(() => held.held);
    assert.equal(held.held, true, 'the control reply is parked');

    // The click itself silenced the call: no await has resolved yet.
    assert.ok(scheduled.every((source) => source.stopped), 'scheduled sources stopped immediately');
    assert.equal(panel.player.queued, 0, 'the queued chunks are gone before the reply');
    assert.equal(panel.player.isPlaying, false);
    assert.equal(panel.view.statusLine, PANEL_COPY.disconnecting);

    // Audio through the normal poll path while the reply is parked. The
    // service's call is still open, so this record is genuinely delivered.
    const startsAtHangUp = panel.playback.state.sources.length;
    provider.emit('audio', { pcmBase64: pcm(480), sampleRate: 24_000, turnId: 'late-during-hangup' });
    await tick(12);
    assert.equal(
      panel.playback.state.sources.length,
      startsAtHangUp,
      'no source started while the reply is parked',
    );
    assert.equal(panel.player.queued, 0);

    held.release();
    await ending;
    await tick(6);
    assert.equal(
      panel.playback.state.sources.length,
      startsAtHangUp,
      'no source started after the teardown either',
    );
    assert.equal(panel.view.statusLine, PANEL_COPY.idle);
    assert.equal(panel.view.connect.label, PANEL_COPY.call);
    assert.equal(panel.view.noticeVisible, false, 'the end leaves no warning behind');
    assert.equal(panel.microphone.state.closes, 1);

    // A fresh call is not made deaf by the closed boundary.
    await panel.session.connect();
    await tick(6);
    provider.emit('audio', { pcmBase64: pcm(480), sampleRate: 24_000, turnId: 'next-call' });
    await tick(4);
    assert.ok(
      panel.playback.state.sources.length > startsAtHangUp,
      'the next call plays its own audio',
    );
    panel.session.dispose();
  });

  test('a reply held from before Hang up never sounds in the next call', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const real = service.transport();
    let arm = false;
    let held = false;
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    // Hold the answer of the poll that carries the reply audio, after the
    // service has produced it: a slow network, not a slow provider.
    const transport = async (call) => {
      if (call.path !== '/audio/events') return real(call);
      const reply = await real(call);
      if (arm) {
        arm = false;
        held = true;
        await gate;
      }
      return reply;
    };
    const panel = await startPanel(service, transport);
    await panel.session.start('/workspace/code/demo');
    await tick(4);
    await panel.session.connect();
    await tick(6);

    const sourcesBefore = panel.playback.state.sources.length;
    arm = true;
    provider.emit('audio', { pcmBase64: pcm(480), sampleRate: 24_000, turnId: 'old-call' });
    await waitFor(() => held);
    assert.equal(held, true, 'the answer with the old reply audio is in flight');
    assert.equal(
      panel.playback.state.sources.length,
      sourcesBefore,
      'the held chunk has not sounded yet',
    );

    // Hang up and dial again before the answer arrives. Connect deliberately
    // reopens `closing`, so that flag alone cannot keep the old reply out.
    await panel.session.disconnect();
    await tick(4);
    await panel.session.connect();
    await tick(6);
    assert.equal(panel.session.isConnected, true, 'the new call is live');
    const sourcesAfterReconnect = panel.playback.state.sources.length;

    release();
    await tick(20);

    assert.equal(
      panel.playback.state.sources.length,
      sourcesAfterReconnect,
      'the old call’s reply did not schedule behind the new one',
    );
    panel.session.dispose();
  });

  test('a late audio record after a confirmed terminal close schedules nothing', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const injected = injectableTransport(service);
    const panel = await startPanel(service, injected.transport);
    await panel.session.start('/workspace/code/demo');
    await tick(4);
    await panel.session.connect();
    await tick(6);

    provider.emit('audio', { pcmBase64: pcm(480), sampleRate: 24_000, turnId: 'own' });
    await tick(6);
    provider.emit('closed', { code: 1000, reason: 'synthetic terminal close', willReconnect: false });
    await waitFor(() => panel.session.isConnected === false);
    await tick(6);
    const afterTeardown = panel.playback.state.sources.length;
    assert.equal(panel.view.statusLine, PANEL_COPY.idle);

    // SYNTHETIC: the real ring is cursor-ordered and cannot deliver this. The
    // panel must still refuse it rather than trust the service's ordering.
    injected.inject({
      events: [{ type: 'audio', gen: 99_999, pcmBase64: pcm(480), sampleRate: 24_000, turnId: 'late' }],
    });
    await tick(20);
    assert.equal(
      panel.playback.state.sources.length,
      afterTeardown,
      'the ended call accepted no late audio',
    );
    assert.equal(panel.player.queued, 0);
    assert.equal(panel.view.notices.at(-1)?.text, PANEL_COPY.callEnded);
    panel.session.dispose();
  });

  test('a truncated batch that lost audio during a live call still warns', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const injected = injectableTransport(service);
    const panel = await startPanel(service, injected.transport);
    await panel.session.start('/workspace/code/demo');
    await tick(4);
    await panel.session.connect();
    await tick(6);

    injected.inject({ truncated: true, dropped: 2 });
    await tick(20);
    assert.equal(
      panel.view.notices.at(-1)?.text,
      PANEL_COPY.audioGap(2),
      'a real reply-audio gap is still announced',
    );
    assert.equal(panel.view.noticeVisible, true);
    panel.session.dispose();
  });

  test('a stale truncated or dropped batch after Hang up does not warn', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const injected = injectableTransport(service);
    const panel = await startPanel(service, injected.transport);
    await panel.session.start('/workspace/code/demo');
    await tick(4);
    await panel.session.connect();
    await tick(6);
    await panel.session.disconnect();
    const before = panel.view.notices.length;

    injected.inject({ truncated: true });
    await tick(20);
    injected.inject({ dropped: 3 });
    await tick(20);

    assert.equal(panel.view.notices.length, before, 'no stale audio warning on an idle panel');
    assert.equal(panel.view.noticeVisible, false);
    assert.equal(panel.view.statusLine, PANEL_COPY.idle);
    panel.session.dispose();
  });

  test('audio that arrives before the connect reply still plays', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const held = gatedTransport(service, 'connect-confirmed', { before: false });
    const panel = await startPanel(service, held.transport);
    await panel.session.start('/workspace/code/demo');
    await tick(4);

    const opening = panel.session.connect();
    await waitFor(() => held.held);
    // The service has the call open and the panel has not seen the reply yet:
    // a greeting is valid audio, not a late record.
    provider.emit('audio', { pcmBase64: pcm(480), sampleRate: 24_000, turnId: 'greeting' });
    await tick(8);
    assert.ok(panel.playback.state.sources.length > 0, 'the greeting is not dropped');

    held.release();
    await opening;
    await tick(4);
    assert.equal(panel.session.isConnected, true);
    panel.session.dispose();
  });

  test('Hang up clears a degraded notice at the click, before the reply', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const held = gatedTransport(service, 'disconnect');
    const panel = await startPanel(service, held.transport);
    await panel.session.start('/workspace/code/demo');
    await tick(4);
    await panel.session.connect();
    await tick(6);

    provider.emit('error', {
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'synthetic degradation',
      retryable: true,
    });
    await tick(8);
    assert.equal(panel.view.noticeVisible, true);
    assert.equal(panel.view.notices.at(-1).text, PANEL_COPY.degraded);
    const raised = panel.view.notices.length;

    const ending = panel.session.disconnect();
    await waitFor(() => held.held);

    // The click, not the reply: no degraded warning sits beside "Ending call…"
    // while the request is parked, and the transcript keeps that it happened.
    assert.equal(panel.view.noticeVisible, false, 'the notice went with the call');
    assert.equal(panel.view.statusLine, PANEL_COPY.disconnecting);
    assert.equal(panel.view.notices.length, raised, 'the transcript keeps what happened');

    held.release();
    await ending;
    panel.session.dispose();
  });

  test('a parked connect reply cannot revive a call the user hung up', async () => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    // The service answers the connect, then the reply is parked: the call is
    // open at the service while the panel still waits.
    const held = gatedTransport(service, 'connect-confirmed', { before: false });
    const panel = await startPanel(service, held.transport);
    await panel.session.start('/workspace/code/demo');
    await tick(4);

    const opening = panel.session.connect();
    await waitFor(() => held.held);
    assert.equal(panel.session.isConnected, false);

    // Hang up during that window, then let the stale reply land.
    await panel.session.disconnect();
    await tick(4);
    assert.equal(panel.view.connect.label, PANEL_COPY.call);
    assert.equal(panel.microphone.state.closes, 1);

    held.release();
    await opening;
    await tick(8);

    assert.equal(panel.session.isConnected, false, 'the late reply adopted nothing');
    assert.equal(panel.view.connect.label, PANEL_COPY.call, 'no Hang up button on an ended call');
    assert.equal(panel.view.statusLine, PANEL_COPY.idle);
    assert.equal(panel.microphone.state.closes, 1, 'the microphone is released once, not reopened');
    assert.equal(panel.playback.state.sources.length, 0, 'and the ended call plays nothing');
    panel.session.dispose();
  });
});
