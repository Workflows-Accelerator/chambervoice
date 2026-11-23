/**
 * The uplink queue's recovery capacity, its retry schedule, and the capture
 * watchdog that makes a silent graph visible.
 *
 * Everything here is deterministic: the queue's `wait` and chunk clock are
 * injected, and the watchdog runs on a fake clock with fake timers. No test
 * sleeps for a real watchdog window and no test opens a socket.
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
  tick,
} from './helpers/inprocess.js';

const {
  ApiError,
  CallSession,
  MicSession,
  PanelApi,
  PANEL_COPY,
  UplinkQueue,
  UPLINK_QUEUE_MS,
  UPLINK_QUEUE_SLOTS,
  UPLINK_MAX_ATTEMPTS,
} = await loadPanelBundle();

const CHUNK = { samples: 3_200, pcmBase64: 'x' };

/** A send that never answers, so the queue's wait side is what a test drives. */
function stalledQueue() {
  const drops = [];
  const lost = [];
  const overflow = [];
  const queue = new UplinkQueue({
    send: () => new Promise(() => {}),
    wait: async () => {},
    chunkDurationMs: () => 200,
    onDropped: (count, ms) => drops.push({ count, ms }),
    onLost: (chunk) => lost.push(chunk),
    onOverflow: () => overflow.push(1),
  });
  return { queue, drops, lost, overflow };
}

function pushMany(queue, count) {
  for (let i = 0; i < count; i += 1) queue.push(CHUNK.pcmBase64, CHUNK.samples);
}

describe('uplink recovery capacity (§7.6)', () => {
  test('the ceiling is six seconds, thirty 200 ms slots', () => {
    assert.equal(UPLINK_QUEUE_MS, 6_000);
    assert.equal(UPLINK_QUEUE_SLOTS, 30);
  });

  test('a 5.5-second stall drops nothing', async () => {
    const { queue, drops } = stalledQueue();
    // 28 chunks = 5.6 s: one is in flight, 27 wait behind it, inside the 30.
    pushMany(queue, 28);
    await tick(1);

    assert.equal(queue.queued, 27, 'the whole stall is held');
    assert.equal(queue.snapshot.dropped, 0, 'nothing was discarded');
    assert.equal(drops.length, 0, 'no drop is reported');
    queue.abort();
  });

  test('a 7-second stall drops past the ceiling and reports once, with the total', async () => {
    const { queue, drops } = stalledQueue();
    // 36 chunks = 7.2 s: one in flight, 30 held, five over the ceiling.
    pushMany(queue, 36);
    await tick(1);

    assert.equal(queue.snapshot.dropped, 5, 'only the excess was dropped');
    assert.deepEqual(drops, [{ count: 5, ms: 1_000 }], 'one notice for the burst');
    queue.abort();
  });

  test('the queue is strictly single-flight and preserves order', async () => {
    const order = [];
    let active = 0;
    let peak = 0;
    const queue = new UplinkQueue({
      send: async (chunk) => {
        active += 1;
        peak = Math.max(peak, active);
        order.push(chunk.seq);
        await new Promise((resolve) => setTimeout(resolve, 0));
        active -= 1;
        return { ok: true, v: 2, accepted: true, forwarded: true };
      },
      wait: async () => {},
    });

    pushMany(queue, 3);
    await tick(8);

    assert.deepEqual(order, [0, 1, 2], 'seq order never inverts');
    assert.equal(peak, 1, 'one request in flight, always');
    assert.equal(queue.snapshot.accepted, 3);
  });

  test('three attempts survive one transient 5xx', async () => {
    let attempts = 0;
    const waits = [];
    const lost = [];
    const queue = new UplinkQueue({
      send: async () => {
        attempts += 1;
        if (attempts < 3) throw new ApiError('INTERNAL', 'transient', true, 503);
        return { ok: true, v: 2, accepted: true, forwarded: true };
      },
      wait: async (ms) => waits.push(ms),
      onLost: (chunk) => lost.push(chunk),
    });

    queue.push(CHUNK.pcmBase64, CHUNK.samples);
    await tick(8);

    assert.equal(attempts, UPLINK_MAX_ATTEMPTS, 'three attempts');
    assert.deepEqual(waits, [250, 500], '250 ms, then 500 ms');
    assert.equal(queue.snapshot.accepted, 1, 'the chunk arrived');
    assert.equal(queue.snapshot.dropped, 0, 'nothing was discarded');
    assert.equal(lost.length, 0, 'no loss is reported');
  });

  test('an unrewindable not-ready refusal is counted and surfaced as a drop', async () => {
    let resolveFirst;
    let calls = 0;
    const drops = [];
    const queue = new UplinkQueue({
      send: (chunk) => {
        calls += 1;
        if (calls === 1) {
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve({ ok: true, v: 2, accepted: true, forwarded: true });
      },
      wait: async () => {},
      chunkDurationMs: () => 200,
      onDropped: (count, ms) => drops.push({ count, ms }),
    });

    // The first chunk is in flight and two more are already behind it, so the
    // refusal cannot rewind `nextSeq`: this audio is genuinely lost.
    pushMany(queue, 3);
    await tick(1);
    resolveFirst({ ok: true, v: 2, accepted: false, reason: 'not-ready', forwarded: false });
    await tick(4);

    assert.equal(queue.snapshot.dropped, 1, 'the lost chunk is counted once');
    assert.deepEqual(drops, [{ count: 1, ms: 200 }], 'the same drop notice is used');
  });

  test('abort reports a burst that was counted in the same tick', () => {
    const drops = [];
    const queue = new UplinkQueue({
      send: () => new Promise(() => {}),
      maxQueued: 2,
      chunkDurationMs: () => 200,
      onDropped: (count, ms) => drops.push({ count, ms }),
    });

    pushMany(queue, 4); // one in flight, two held, the fourth evicts the oldest
    assert.equal(drops.length, 0, 'the burst is still coalescing');
    queue.abort();

    assert.deepEqual(drops, [{ count: 1, ms: 200 }], 'teardown does not swallow the notice');
    assert.equal(queue.snapshot.dropped, 1);
  });

  test('a tail abandoned at Stop is reported, not silently discarded', () => {
    const drops = [];
    const queue = new UplinkQueue({
      send: () => new Promise(() => {}),
      chunkDurationMs: () => 200,
      onDropped: (count, ms) => drops.push({ count, ms }),
    });

    pushMany(queue, 5); // one in flight, four waiting behind it
    queue.finish();
    queue.reportPending();
    queue.abort();

    assert.deepEqual(drops, [{ count: 4, ms: 800 }], 'the whole tail is named once');
    assert.equal(queue.queued, 0);
    assert.equal(queue.snapshot.dropped, 4);
  });

  test('recovery is reported once, when the queue fully drains', async () => {
    const gates = [];
    let overflow = 0;
    let recovered = 0;
    const queue = new UplinkQueue({
      send: () => new Promise((resolve) => gates.push(resolve)),
      onOverflow: () => {
        overflow += 1;
      },
      onRecovered: () => {
        recovered += 1;
      },
    });

    pushMany(queue, 4);
    assert.equal(overflow, 1, 'one growth episode is one signal');
    assert.equal(recovered, 0, 'nothing has drained yet');

    while (gates.length > 0) {
      gates.shift()({ ok: true, v: 2, accepted: true, forwarded: true });
      await tick(2);
    }

    assert.equal(queue.queued, 0);
    assert.equal(recovered, 1, 'the episode ends once, not once per chunk');
    assert.equal(queue.snapshot.accepted, 4);
  });

  test('abort during a retry backoff sends nothing more', async () => {
    let attempts = 0;
    let releaseWait;
    const queue = new UplinkQueue({
      send: async () => {
        attempts += 1;
        throw new ApiError('INTERNAL', 'transient', true, 503);
      },
      wait: () => new Promise((resolve) => {
        releaseWait = resolve;
      }),
    });

    queue.push(CHUNK.pcmBase64, CHUNK.samples);
    await tick(1);
    assert.equal(attempts, 1, 'the first attempt failed and the queue is waiting');

    queue.abort();
    releaseWait();
    await tick(4);

    assert.equal(attempts, 1, 'the backoff did not lead to another POST');
  });
});

// ---------------------------------------------------------------------------
// The capture watchdog
// ---------------------------------------------------------------------------

function makeClock() {
  let now = 0;
  let sequence = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimer(callback, ms) {
      sequence += 1;
      timers.set(sequence, { at: now + Math.max(0, ms), callback });
      return sequence;
    },
    clearTimer(handle) {
      timers.delete(handle);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let due = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (due === null || timer.at < due.at)) {
            due = { id, at: timer.at, callback: timer.callback };
          }
        }
        if (due === null) break;
        timers.delete(due.id);
        now = due.at;
        due.callback();
      }
      now = target;
    },
  };
}

function makeCaptureContext() {
  const processors = [];
  const listeners = new Map();
  const state = { value: 'running' };
  const stats = { resumes: 0 };
  let resumeTo = null;

  const context = {
    get sampleRate() {
      return 48_000;
    },
    get state() {
      return state.value;
    },
    destination: { kind: 'capture-destination' },
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    createScriptProcessor: () => {
      const processor = { onaudioprocess: null, connect() {}, disconnect() {} };
      processors.push(processor);
      return processor;
    },
    resume: async () => {
      stats.resumes += 1;
      if (resumeTo !== null) state.value = resumeTo;
    },
    close() {
      state.value = 'closed';
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };

  return {
    context,
    stats,
    setResumeTo(value) {
      resumeTo = value;
    },
    push(samples) {
      for (const processor of processors) {
        processor.onaudioprocess?.({
          inputBuffer: { getChannelData: () => samples },
          outputBuffer: { getChannelData: () => new Float32Array(samples.length) },
        });
      }
    },
    setState(value) {
      state.value = value;
      for (const listener of listeners.get('statechange') ?? []) listener({ type: 'statechange' });
    },
  };
}

async function startMicSession(overrides = {}) {
  const clock = makeClock();
  const capture = makeCaptureContext();
  const events = { stalled: 0, silent: 0 };
  const handle = {
    stream: { kind: 'synthetic-microphone-stream' },
    close() {},
    onEnded: () => () => {},
  };

  const session = new MicSession({
    open: async () => handle,
    createContext: () => capture.context,
    send: async () => ({ ok: true, v: 2, accepted: true, forwarded: true }),
    onLevel() {},
    onCaptureStalled: () => {
      events.stalled += 1;
    },
    onSilentCapture: () => {
      events.silent += 1;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...overrides,
  });

  await session.open();
  session.start({ callId: 'call-1', sampleRate: 16_000 });
  return { session, clock, capture, events };
}

const NONZERO = () => new Float32Array(4_096).fill(0.01);
const ZERO = () => new Float32Array(4_096);

describe('capture watchdog', () => {
  test('a stalled capture fires once and re-arms on the next frame', async () => {
    const { session, clock, capture, events } = await startMicSession();

    clock.advance(1_499);
    assert.equal(events.stalled, 0, 'nothing is said inside the window');

    clock.advance(1);
    assert.equal(events.stalled, 1, 'no frame for 1.5 s is one report');

    clock.advance(5_000);
    assert.equal(events.stalled, 1, 'one episode is one report');

    capture.push(NONZERO());
    clock.advance(1_500);
    assert.equal(events.stalled, 2, 'a frame clears the episode; a new stall reports again');
    session.abort();
  });

  test('exact-zero frames fire once; a low but non-zero frame never does', async () => {
    const silent = await startMicSession();
    silent.capture.push(ZERO());
    silent.clock.advance(999);
    assert.equal(silent.events.silent, 0, 'the window has not elapsed');
    silent.capture.push(ZERO());
    silent.clock.advance(1);
    assert.equal(silent.events.silent, 1, 'all-zero audio for 1 s is one report');

    silent.clock.advance(5_000);
    assert.equal(silent.events.silent, 1, 'one episode is one report');

    silent.capture.push(NONZERO());
    silent.capture.push(ZERO());
    silent.clock.advance(999);
    silent.capture.push(ZERO());
    silent.clock.advance(1);
    assert.equal(silent.events.silent, 2, 'a non-zero frame re-arms the episode');
    silent.session.abort();

    const quiet = await startMicSession();
    quiet.capture.push(new Float32Array(4_096).fill(1e-7));
    quiet.clock.advance(1_000);
    assert.equal(quiet.events.silent, 0, 'a real noise floor is not exact zero');
    quiet.session.abort();
  });

  test('a closed gate suppresses both watchdogs', async () => {
    const { session, clock, capture, events } = await startMicSession();
    session.setGate('muted');
    clock.advance(5_000);
    capture.push(ZERO());
    clock.advance(5_000);

    assert.equal(events.stalled, 0);
    assert.equal(events.silent, 0);
    session.abort();
  });

  test('a suspended context resumes before it is reported', async () => {
    const recovered = await startMicSession();
    recovered.capture.setResumeTo('running');
    recovered.capture.setState('suspended');
    await tick(2);
    assert.equal(recovered.capture.stats.resumes, 1, 'resume was attempted');
    assert.equal(recovered.events.stalled, 0, 'a recovered context says nothing');
    recovered.session.abort();

    const stuck = await startMicSession();
    stuck.capture.setResumeTo('suspended');
    stuck.capture.setState('suspended');
    await tick(2);
    assert.equal(stuck.capture.stats.resumes, 1);
    assert.equal(stuck.events.stalled, 1, 'a context that stays suspended is reported');
    stuck.capture.setState('suspended');
    await tick(2);
    assert.equal(stuck.events.stalled, 1, 'one episode is one report');

    stuck.session.abort();
    stuck.capture.setState('suspended');
    await tick(2);
    assert.equal(stuck.events.stalled, 1, 'the listener is removed on release');
  });

  test('nothing is reported after the session is released', async () => {
    const { session, clock, capture, events } = await startMicSession();
    session.abort();

    clock.advance(10_000);
    capture.push(ZERO());
    capture.setState('suspended');
    await tick(2);
    clock.advance(10_000);

    assert.equal(events.stalled, 0, 'a cleared timer cannot fire after teardown');
    assert.equal(events.silent, 0, 'a released session watches nothing');
  });
});

// ---------------------------------------------------------------------------
// The panel sentence for audio the service accepted but did not forward
// ---------------------------------------------------------------------------

describe('accepted but unforwarded audio', () => {
  test('one notice per episode, re-armed by a forwarded reply', async (t) => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const view = makeView();
    const capture = makeCapture(48_000);
    const playback = makePlayback();
    const microphone = makeMicHandle();
    let forward = false;

    const base = service.transport({});
    const api = new PanelApi(async (call) => {
      if (call.path === '/audio/input') {
        // The service's own degraded shape: accepted, not handed to the model.
        return {
          status: 200,
          body: JSON.stringify({ ok: true, v: 2, accepted: true, forwarded: forward }),
        };
      }
      return base(call);
    });

    const session = new CallSession({
      api,
      view,
      openMicrophone: async () => microphone.handle,
      storage: { get: async () => undefined, set: async () => {} },
      openSession: async () => {},
      createCaptureContext: () => capture.context,
      createPlaybackContext: () => playback.context,
      pollTimeoutMs: 1,
      pollBackoffMs: 1,
      statusIntervalMs: 3_600_000,
      retryDelaysMs: [2_000, 4_000, 8_000],
      interruptRetryMs: 1,
    });

    t.after(async () => {
      session.dispose();
      await service.server.stop();
    });

    await session.start({
      directory: '/workspace/code/demo',
      sessionId: null,
      sessionTitle: null,
    });
    await session.connect();

    const feed = async (frames) => {
      for (let i = 0; i < frames; i += 1) {
        capture.frame(new Float32Array(4_096).fill(0.01));
        await tick(1);
      }
      await tick(4);
    };
    const notices = () => view.notices.filter((entry) => entry.text === PANEL_COPY.micNotForwarded);

    await feed(30);
    assert.equal(notices().length, 1, 'many unforwarded chunks are one sentence');

    forward = true;
    await feed(6);
    assert.equal(notices().length, 1, 'a forwarded reply alone adds no notice');

    forward = false;
    await feed(30);
    assert.equal(notices().length, 2, 'a later episode notifies again');
  });

  test('a zero-sample final chunk is not announced as unforwarded audio', async (t) => {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const view = makeView();
    const capture = makeCapture(48_000);
    const playback = makePlayback();
    const microphone = makeMicHandle();
    const posted = [];

    const base = service.transport({});
    const api = new PanelApi(async (call) => {
      if (call.path === '/audio/input') {
        const body = JSON.parse(call.body);
        posted.push(body.samples);
        // The Gemini adapter refuses an empty frame, so a live service answers
        // `forwarded: false` for the zero-sample final chunk of a healthy call.
        return {
          status: 200,
          body: JSON.stringify({ ok: true, v: 2, accepted: true, forwarded: false }),
        };
      }
      return base(call);
    });

    const session = new CallSession({
      api,
      view,
      openMicrophone: async () => microphone.handle,
      storage: { get: async () => undefined, set: async () => {} },
      openSession: async () => {},
      createCaptureContext: () => capture.context,
      createPlaybackContext: () => playback.context,
      pollTimeoutMs: 1,
      pollBackoffMs: 1,
      statusIntervalMs: 3_600_000,
      retryDelaysMs: [2_000, 4_000, 8_000],
      interruptRetryMs: 1,
    });

    t.after(async () => {
      session.dispose();
      await service.server.stop();
    });

    await session.start({
      directory: '/workspace/code/demo',
      sessionId: null,
      sessionTitle: null,
    });
    await session.connect();
    // No frames at all: the flush posts a zero-sample final chunk.
    await session.disconnect();

    assert.ok(posted.includes(0), `the empty final chunk was posted (${posted.join(',')})`);
    assert.equal(
      view.notices.filter((entry) => entry.text === PANEL_COPY.micNotForwarded).length,
      0,
      'no audio was lost, so nothing is announced',
    );
  });
});
