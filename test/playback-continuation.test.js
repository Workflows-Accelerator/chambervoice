/**
 * Playback continuation: a chunk that was already queued when the previous
 * source ended must not pay the 80 ms startup lookahead again.
 *
 * The defect is deterministic and does not need a real clock. `pump()` re-arms
 * the lookahead whenever `nextPlayTime < now`. When the browser dispatches
 * `ended` a few milliseconds after the scheduled end, `nextPlayTime` is already
 * in the past, so the old player added the full 80 ms before scheduling the
 * next queued chunk. With a deep queue that repeats on every `ended`, turning
 * 200 ms records into ~280 ms of playout.
 *
 * Three cases are kept separate:
 *  - exact `ended` (the callback lands on the scheduled end) is the control;
 *  - late `ended` (the callback lands after it) must add only the unavoidable
 *    callback delay, not a fresh lookahead;
 *  - a true underrun (nothing was queued when the source ended) must still get
 *    the startup lookahead on the next arrival, because that is the jitter
 *    buffer the first chunk needs.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { loadPanelBundle } from './helpers/load-panel.js';
import { makePlayback } from './helpers/inprocess.js';

const { AudioPlayer, PLAYBACK_LOOKAHEAD_S } = await loadPanelBundle();

const RATE = 24_000;
const SAMPLES = 4_800; // 200 ms at 24 kHz
const EPSILON = 1e-6;

/** One chunk whose every sample carries `index`, so ordering is observable. */
function numberedChunk(index, samples = SAMPLES, rate = RATE) {
  const buffer = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) buffer.writeInt16LE(index, i * 2);
  return { gen: 1, pcmBase64: buffer.toString('base64'), sampleRate: rate };
}

/** The index decoded back out of the scheduled buffer. */
function scheduledIndex(source) {
  return Math.round(source.buffer.data[0] * 32768);
}

function endOf(source) {
  return source.startedAt + source.buffer.duration;
}

function gaps(sources) {
  return sources.slice(1).map((source, i) => source.startedAt - endOf(sources[i]));
}

function newPlayer(playback) {
  return new AudioPlayer({
    createContext: () => playback.context,
    onVolumeChange: () => {},
    onPlaybackStateChange: () => {},
  });
}

describe('queued speech continues without a fresh startup lookahead', () => {
  test('late ended callbacks add only the callback delay, not 80 ms per chunk', () => {
    const playback = makePlayback();
    const player = newPlayer(playback);

    // Four numbered records; the first is scheduled immediately, the rest wait.
    for (let index = 1; index <= 4; index += 1) player.play(numberedChunk(index));
    assert.equal(playback.state.sources.length, 1, 'only the first record fits the horizon');
    assert.equal(player.queued, 3, 'the other three are queued');

    // A real device dispatches `ended` after the render quantum passed the end.
    const CALLBACK_DELAY_S = 0.005;
    for (let index = 0; index < 3; index += 1) {
      const source = playback.state.sources[index];
      const end = endOf(source);
      playback.state.currentTime = end + CALLBACK_DELAY_S;
      source.onended?.();
      const next = playback.state.sources[index + 1];
      assert.ok(next, 'the queued chunk was scheduled');
      assert.ok(
        next.startedAt >= playback.state.currentTime - EPSILON,
        'a record is never scheduled in the past',
      );
      assert.equal(next.buffer.duration, SAMPLES / RATE, 'playback rate is unchanged');
    }

    const sources = playback.state.sources;
    assert.deepEqual(sources.map(scheduledIndex), [1, 2, 3, 4], 'same ordered numbered audio');
    assert.equal(player.queued, 0, 'every queued record was scheduled');

    for (const gap of gaps(sources)) {
      assert.ok(
        gap <= CALLBACK_DELAY_S + EPSILON,
        `a late ended must not re-arm the lookahead: gap was ${(gap * 1000).toFixed(1)} ms`,
      );
    }
  });

  test('exact ended callbacks stay gapless (control)', () => {
    const playback = makePlayback();
    const player = newPlayer(playback);

    for (let index = 1; index <= 4; index += 1) player.play(numberedChunk(index));
    for (let index = 0; index < 3; index += 1) {
      const source = playback.state.sources[index];
      playback.state.currentTime = endOf(source);
      source.onended?.();
    }

    const sources = playback.state.sources;
    assert.deepEqual(sources.map(scheduledIndex), [1, 2, 3, 4]);
    for (const gap of gaps(sources)) assert.ok(Math.abs(gap) <= EPSILON, 'exact ends are contiguous');
  });

  test('a true underrun still gets the startup lookahead on the next arrival', () => {
    const playback = makePlayback();
    const player = newPlayer(playback);

    player.play(numberedChunk(1));
    const first = playback.state.sources[0];
    // Nothing was queued: this is a real gap in speech, not a continuation.
    playback.state.currentTime = endOf(first) + 0.3;
    first.onended?.();
    assert.equal(playback.state.sources.length, 1, 'an empty queue schedules nothing');
    assert.equal(player.queued, 0);

    player.play(numberedChunk(2));
    const second = playback.state.sources[1];
    assert.ok(
      Math.abs(second.startedAt - playback.state.currentTime - PLAYBACK_LOOKAHEAD_S) <= EPSILON,
      'a start from silence keeps the full 80 ms jitter buffer',
    );
    assert.equal(scheduledIndex(second), 2);
  });

  test('a late ended from a discarded call schedules nothing', () => {
    const playback = makePlayback();
    const player = newPlayer(playback);

    for (let index = 1; index <= 3; index += 1) player.play(numberedChunk(index));
    const scheduled = [...playback.state.sources];
    player.stopAndDiscard();
    assert.equal(player.queued, 0);

    playback.state.currentTime = 10;
    for (const source of scheduled) source.onended?.();
    assert.equal(playback.state.sources.length, scheduled.length, 'the old generation pumps nothing');
  });
});
