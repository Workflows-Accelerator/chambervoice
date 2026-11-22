/**
 * B1, composed: the playback tail is not an announcement blackout.
 *
 * The reviewer named one state to decide on: `turn === null` while
 * `agentSpeaking` is still true, i.e. the audio of a finished turn is still
 * playing. `interruptTurn` skips `cancelTurn` there and `markAgentSpeaking(false)`
 * emits nothing, so if the service's flag were still set the announcer would
 * wait for a turn that no longer exists. It is not reachable: `finishTurn`
 * seals the assistant transcript before `turnComplete`, and the service clears
 * `assistantSpeaking` on that seal — so the flag is false while the tail plays.
 *
 * These cases drive the real composed adapter with the three engine seams
 * (`createStt`/`createLlm`/`createTts`) through the real service, and observe
 * `assistantSpeaking` plus the events the adapter really emits.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { loadSource } from './helpers/load.js';
import { bootService, makePlayback, pcm, tick } from './helpers/inprocess.js';
import { loadServerModule } from './helpers/build-service-server.js';

const { createComposedProvider } = await loadSource('service/providers/composed/index.ts');
const { AudioPlayer } = await loadSource('panel/audio-player.ts');
const { announcements } = await loadServerModule();

const OUTPUT_SAMPLE_RATE = 24_000;
/** One second of audio: the playout estimate keeps the tail open that long. */
const TAIL_BYTES = OUTPUT_SAMPLE_RATE * 2;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeEngines(state) {
  state.stt = {
    options: null,
    agentSpeaking: [],
    async start() {},
    pushAudio() {},
    finalize() {},
    setAgentSpeaking(speaking) {
      state.stt.agentSpeaking.push(speaking);
    },
    close() {},
  };
  state.llm = {
    finished: false,
    startTurn(input) {
      input.onTextDelta('The parser is next.');
      return {
        done: Promise.resolve().then(() => {
          state.llm.finished = true;
          return {
            text: 'The parser is next.',
            toolCalls: [],
            usage: { promptTokens: 12, completionTokens: 5 },
            finishReason: 'stop',
          };
        }),
        abort() {},
      };
    },
  };
  state.tts = {
    options: null,
    generation: 0,
    turns: [],
    spoken: [],
    stops: 0,
    async startTurn(generation) {
      state.tts.generation = generation;
      state.tts.turns.push(generation);
    },
    speak(text) {
      state.tts.spoken.push(text);
    },
    flush() {},
    stop() {
      state.tts.stops += 1;
    },
    close() {},
  };
  return {
    createStt: (options) => {
      state.stt.options = options;
      return state.stt;
    },
    createLlm: () => state.llm,
    createTts: (options) => {
      state.tts.options = options;
      return state.tts;
    },
  };
}

async function bootComposed(confirmed = false) {
  const proof = confirmed ? { positionRepair: 'position-repair.v2', safeSpeechStop: 'safe-speech-stop.v4' } : {};
  const state = { stt: null, llm: null, tts: null };
  const engines = fakeEngines(state);
  // The panel has no route to `composed` (it needs two vendor secrets and a
  // base URL), so this test boots the unlisted provider directly instead of
  // pretending the setup sheet could configure it.
  const service = await bootService({
    config: null,
    createProvider: (providerId, config, deps) =>
      createComposedProvider(
        {
          ...config,
          asr: { provider: 'fish', model: 'fish-asr', apiKey: 'fish-test-key' },
          tts: { provider: 'fish', model: 'fish-tts', apiKey: 'fish-test-key' },
          llm: { baseUrl: 'https://api.example.test/v1', model: config.model, apiKey: 'chat-test-key' },
        },
        { ...deps, ...engines },
      ),
  });
  service.server.panelConfig = { provider: 'composed', model: 'gpt-4o-mini', voice: null };
  service.server.panelKeys.composed = 'composed-harness-key';
  service.server.refreshKeyState();
  await service.request({
    method: 'POST',
    path: '/control',
    body: {
      v: 2,
      action: confirmed ? 'attach-confirmed' : 'attach',
      payload: {
        panelId: 'panel-a',
        appVersion: '2.0.0',
        directory: null,
        scope: { mode: 'session', sessionId: null, directory: null },
        scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1', ...proof,
      },
    },
  });
  const connected = await service.request({
    method: 'POST',
    path: '/control',
    // No window here, and the announcement names no project: the fixture states
    // the one boundary that covers it, not a project-less wildcard.
    body: {
      v: 2,
      action: confirmed ? 'connect-confirmed' : 'connect',
      payload: { scope: { mode: 'workspace', sessionId: null, directory: null }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1', ...proof },
    },
  });
  assert.equal(connected.status, 200, `the composed adapter connected: ${connected.text}`);
  return { service, state };
}

async function waitFor(predicate, turns = 100) {
  for (let i = 0; i < turns; i += 1) {
    if (predicate()) return true;
    await tick(1);
  }
  return predicate();
}

/** Drive one answer to the end of its turn, leaving its audio still playing. */
async function playOutTurn(service, state, utteranceId = 1, samples = TAIL_BYTES / 2) {
  state.llm.finished = false;
  state.stt.options.onEvent({ type: 'transcript', text: 'What is next?', final: true, timestamp: Date.now(), utteranceId });
  assert.ok(await waitFor(() => state.llm.finished), 'the fake model answered');
  await tick(6);

  state.tts.options.onEvent({
    type: 'audio',
    pcmBase64: pcm(samples),
    sampleRate: OUTPUT_SAMPLE_RATE,
    generation: state.tts.generation,
  });
  state.tts.options.onEvent({ type: 'finish', generation: state.tts.generation });
  await tick(6);
}

function assistantSeals(service) {
  return service.server.events.filter(
    (entry) => entry.event.type === 'transcript' && entry.event.role === 'assistant' && entry.event.final === true,
  );
}

function stop(service) {
  return service.request({
    method: 'POST',
    path: '/control',
    body: { v: 2, action: 'interrupt', payload: { reason: 'operator' } },
  });
}

function stopNamed(service, turnId, callId) {
  return service.request({
    method: 'POST',
    path: '/control',
    body: { v: 2, action: 'interrupt', payload: { reason: 'operator', turnId, callId } },
  });
}

// Advance only playout time, not engine promises or the service transport.
// This makes the player's two-millisecond minimum playable chunk observable.
const settle = () => new Promise(resolve => setImmediate(resolve));
async function withPlaybackClock(t, exercise) {
  const { service, state } = await bootComposed(true);
  const graph = makePlayback();
  const player = new AudioPlayer({ createContext: () => graph.context });
  const final = (id, kind) => state.stt.options.onEvent({ type: 'transcript', final: true,
    text: 'Go on.', utteranceId: id, timestamp: Date.now(), turnKind: kind });
  const tts = event => state.tts.options.onEvent({ ...event, generation: state.tts.generation });
  const audio = samples => {
    tts({ type: 'audio', pcmBase64: pcm(samples), sampleRate: OUTPUT_SAMPLE_RATE });
    const record = service.server.events.at(-1).event;
    assert.equal(record.type, 'audio');
    return player.play(record);
  };
  try {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
    final(1, 'user');
    await settle();
    assert.equal(audio(4800), true); // A owns 200 ms.
    tts({ type: 'finish' });
    const a = assistantSeals(service).at(-1).event.turnId;
    const stopA = async () => {
      const result = await stopNamed(service, a, service.server.call.callId);
      assert.equal(result.status, 200);
      assert.equal(result.body.adapterNotified, false);
    };
    await exercise({ state, final, audio, tts, stopA, player, a,
      advance: ms => t.mock.timers.tick(ms), speaking: () => state.stt.agentSpeaking.at(-1) });
  } finally {
    player.close();
    await service.server.stop();
    t.mock.timers.reset();
  }
}

describe('playable estimate', () => {
  for (const action of ['Stop A', 'A expires']) {
    for (const samples of [0, 47, 48]) {
      test(`${action} with ${samples} successor samples`, t => withPlaybackClock(t, async h => {
        h.final(2, 'user');
        await settle();
        h.advance(199);
        const accepted = h.audio(samples);
        assert.equal(accepted, samples === 48);
        assert.equal([...h.player.heldTurns()].some(id => id !== h.a), accepted);
        if (action === 'Stop A') await h.stopA();
        else h.advance(1); // Still inside the 48-sample B tail.
        const speaking = h.speaking();
        const before = h.state.tts.turns.length;
        h.final(3, 'backchannel');
        await settle();
        assert.deepEqual({ speaking, answers: h.state.tts.turns.length - before },
          { speaking: accepted, answers: accepted ? 0 : 1 });
      }));
    }
  }

  for (const ending of ['model failure', 'normal completion', 'still open']) {
    test(`200 ms successor tail: ${ending}`, t => withPlaybackClock(t, async h => {
      const llm = h.state.llm;
      const original = llm.startTurn.bind(llm);
      let reject;
      if (ending !== 'normal completion') llm.startTurn = input => {
        input.onTextDelta('Starting the answer.');
        return { done: new Promise((_, r) => { reject = r; }), abort() {} };
      };
      h.final(2, 'user');
      await settle();
      llm.startTurn = original;
      assert.equal(h.audio(4800), true);
      await h.stopA();
      if (ending === 'model failure') reject(new Error('scripted model failure'));
      if (ending === 'normal completion') h.tts({ type: 'finish' });
      await settle();
      h.advance(199);
      assert.equal(h.speaking(), true, 'B still has playable audio');
      h.advance(1);
      const speaking = h.speaking();
      const before = h.state.tts.turns.length;
      h.final(3, 'backchannel');
      await settle();
      assert.deepEqual({ speaking, answers: h.state.tts.turns.length - before }, { speaking: false, answers: 1 });
    }));
  }

  test('queued chunks extend one estimate; a gap starts a fresh estimate', t => withPlaybackClock(t, async h => {
    h.final(2, 'user');
    await settle();
    h.audio(4800);
    h.advance(150);
    h.audio(2400); // Queued: ends at 300 ms, not 250 ms.
    h.advance(149);
    assert.equal(h.speaking(), true);
    h.advance(1);
    assert.equal(h.speaking(), false);
    h.advance(400);
    h.audio(2400);
    h.advance(99);
    assert.equal(h.speaking(), true);
    h.advance(1);
    assert.equal(h.speaking(), false);
  }));
});

describe('composed during its playback tail (B1)', () => {
  for (const action of ['named Stop', 'tail expiry']) {
    for (const phase of ['before B opens', 'B open but silent', 'B supplying audio']) {
      test(`first-audio boundary: ${action}, ${phase}`, async () => {
        const { service, state } = await bootComposed(true);
        try {
          await playOutTurn(service, state);
          const a = assistantSeals(service).at(-1).event.turnId;
          const final = (utteranceId, text, turnKind) => state.stt.options.onEvent({
            type: 'transcript', final: true, timestamp: Date.now(), utteranceId, text, turnKind,
          });
          if (phase !== 'before B opens') {
            final(2, 'Start B.', 'user');
            // The model normally flushes and stops its synthesis session before
            // Fish delivers the audio. Take our baseline after that flush.
            assert.ok(await waitFor(() => state.tts.turns.length === 2 && state.tts.stops === 2));
          }
          const audible = phase === 'B supplying audio';
          if (audible) {
            state.tts.options.onEvent({ type: 'audio', pcmBase64: pcm(48_000),
              sampleRate: OUTPUT_SAMPLE_RATE, generation: state.tts.generation });
          }
          const audio = service.server.events.map(entry => entry.event).filter(e => e.type === 'audio');
          assert.equal(audio.filter(e => e.turnId === a).length, 1);
          const bChunks = audio.filter(e => e.turnId !== a).length;
          const stops = state.tts.stops;
          assert.equal(state.stt.agentSpeaking.at(-1), true);
          if (action === 'named Stop') {
            const reply = await stopNamed(service, a, service.server.call.callId);
            assert.equal(reply.status, 200);
            assert.equal(reply.body.adapterNotified, false);
          } else {
            await sleep(1050); // A supplied one second of audio; B remains open.
          }
          const speaking = state.stt.agentSpeaking.at(-1);
          assert.equal(state.tts.stops, stops, 'neither action stops synthesis');
          const before = state.tts.turns.length;
          final(3, 'Go on.', 'backchannel');
          await tick(8);
          assert.deepEqual({ bChunks, speaking, answers: state.tts.turns.length - before },
            { bChunks: audible ? 1 : 0, speaking: audible, answers: audible ? 0 : 1 });
        } finally { await service.server.stop(); }
      });
    }
  }

  for (const stopA of [false, true]) {
    test(`confirmed composed tail: ${stopA ? 'Stop A admits next answer' : 'late A preserves successor'}`, async () => {
      const { service, state } = await bootComposed(true);
      try {
        await playOutTurn(service, state);
        const a = assistantSeals(service).at(-1).event.turnId;
        const callId = service.server.call.callId;
        const stops = state.tts.stops;
        assert.equal(state.stt.agentSpeaking.at(-1), true);
        if (stopA) {
          const turns = state.tts.turns.length;
          const ack = await stopNamed(service, a, callId);
          assert.equal(ack.status, 200);
          assert.equal(ack.body.adapterNotified, false, 'no upstream cancel');
          assert.equal(state.tts.stops, stops, 'the tail receipt did not stop synthesis');
          state.stt.options.onEvent({ type: 'transcript', text: 'go on', final: true, timestamp: Date.now(),
            utteranceId: 2, turnKind: 'backchannel' });
          await tick(8);
          assert.deepEqual({ speaking: state.stt.agentSpeaking.at(-1), answers: state.tts.turns.length - turns },
            { speaking: false, answers: 1 });
          state.tts.options.onEvent({ type: 'audio', pcmBase64: pcm(48_000), sampleRate: OUTPUT_SAMPLE_RATE, generation: state.tts.generation });
          state.tts.options.onEvent({ type: 'finish', generation: state.tts.generation });
        } else {
          await playOutTurn(service, state, 2, 48_000);
        }
        assert.notEqual(assistantSeals(service).at(-1).event.turnId, a);
        const successorStops = state.tts.stops;
        const flags = [...state.stt.agentSpeaking];
        assert.equal(flags.at(-1), true);
        assert.equal((await stopNamed(service, a, callId)).body.adapterNotified, false);
        // A's original one-second timer expires during B's two-second tail.
        await sleep(1050);
        assert.deepEqual(state.stt.agentSpeaking, flags, 'neither late delivery nor the retired timer clears B');
        assert.equal(state.tts.stops, successorStops, 'the delayed Stop did not stop successor synthesis');
      } finally { await service.server.stop(); }
    });
  }

  test('the flag is already false while the finished turn audio still plays', async () => {
    const { service, state } = await bootComposed();
    announcements.clear();
    try {
      await playOutTurn(service, state);

      assert.equal(
        service.server.assistantSpeaking,
        false,
        'turnComplete sealed the turn, so the announcer is not blacked out',
      );
      assert.equal(state.stt.agentSpeaking.at(-1), true, 'the tail is still estimated as playing');
      assert.equal(assistantSeals(service).length, 1, 'the turn was sealed exactly once');

      // The decision: the tail must not hold a queued line.
      const turnsBefore = state.tts.turns.length;
      announcements.offer({
        sessionId: 'b1-composed-tail',
        directory: null,
        kind: 'question',
        label: 'parser work',
        detail: null,
        text: 'The parser needs you.',
      });
      await tick(6);

      assert.equal(announcements.pendingCount(), 0, 'the line was spoken, not queued');
      assert.equal(state.tts.turns.length, turnsBefore + 1, 'the announcement opened its own synthesis turn');
    } finally {
      announcements.clear();
    }
  });

  test('a Stop during the tail does not invent a second seal', async () => {
    const { service, state } = await bootComposed();
    try {
      await playOutTurn(service, state);
      assert.equal(state.stt.agentSpeaking.at(-1), true, 'the tail is still estimated as playing');

      const stopped = await stop(service);
      await tick(4);

      assert.equal(stopped.status, 200);
      assert.equal(service.server.call.generation, 2);
      assert.equal(assistantSeals(service).length, 1, 'the finished turn is not sealed twice');
      assert.equal(service.server.assistantSpeaking, false, 'the flag stays false through the stop');
      assert.equal(state.stt.agentSpeaking.at(-1), false, 'the adapter stopped the tail estimate');
      assert.equal(
        service.server.events.filter((entry) => entry.event.type === 'interrupted').length,
        1,
        'one Stop, one interrupted record',
      );
      await sleep(20);
    } finally {
      announcements.clear();
    }
  });

  test('a Stop naming a different reply leaves the finished turn’s tail playing', async () => {
    const { service, state } = await bootComposed();
    try {
      await playOutTurn(service, state);
      const seal = assistantSeals(service).at(-1);
      const tailId = seal?.event.turnId;
      assert.ok(tailId, 'the finished reply has an id');
      const provider = [...service.server.byOwner.values()].map((ctx) => ctx.provider).find(Boolean);
      assert.ok(provider, 'the call has a composed adapter');

      assert.equal(provider.ownsTurn(tailId), true, 'the tail belongs to the reply that just finished');
      assert.equal(
        provider.ownsTurn('turn-other'),
        false,
        'a different reply is not the tail, so interrupting for it would silence the wrong audio',
      );

      const stopsBefore = state.tts.stops;
      const stopped = await stopNamed(service, 'turn-other');
      await tick(4);

      assert.equal(stopped.status, 200);
      assert.equal(state.tts.stops, stopsBefore, 'the service skipped a cancel that would have cut the tail');
      assert.equal(state.stt.agentSpeaking.at(-1), true, 'the tail estimate is untouched');
    } finally {
      announcements.clear();
    }
  });

  test('a tail-named Stop still cuts the finished turn', async () => {
    const { service, state } = await bootComposed();
    try {
      await playOutTurn(service, state);
      const tailId = assistantSeals(service).at(-1)?.event.turnId;
      assert.ok(tailId, 'the finished reply has an id');

      const stopsBefore = state.tts.stops;
      const stopped = await stopNamed(service, tailId);
      await tick(4);

      assert.equal(stopped.status, 200);
      assert.equal(state.tts.stops, stopsBefore + 1, 'naming the reply that owns the tail stops it');
    } finally {
      announcements.clear();
    }
  });

  test('an active-turn Stop stamps the composed turnId before cancelling, and clears it', async () => {
    const { service, state } = await bootComposed();
    try {
      state.stt.options.onEvent({ type: 'transcript', text: 'What is next?', final: true, timestamp: Date.now(), utteranceId: 1 });
      assert.ok(await waitFor(() => state.llm.finished), 'the fake model answered');
      await tick(6);
      state.tts.options.onEvent({
        type: 'audio',
        pcmBase64: pcm(64),
        sampleRate: OUTPUT_SAMPLE_RATE,
        generation: state.tts.generation,
      });
      await tick(4);

      const stopped = await stop(service);
      await tick(4);
      assert.equal(stopped.status, 200);
      const interrupted = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted.length, 1);
      assert.equal(interrupted[0].event.turnId, 'turn-1', 'Stop stamps active composed turnId before clearing');

      // Subsequent idle Stop does not re-stamp turn-1.
      await stop(service);
      await tick(4);
      const interrupted2 = service.server.events.filter((entry) => entry.event.type === 'interrupted');
      assert.equal(interrupted2[1]?.event.turnId, null, 'subsequent idle Stop carries turnId: null');
    } finally {
      announcements.clear();
    }
  });
});
