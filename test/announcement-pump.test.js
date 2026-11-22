/**
 * The announcer's scheduling, driven by a fake clock instead of wall time.
 *
 * The two-window suite proves the boundary from the wire: two calls, two
 * projects, real requests. This file pins the part that timing makes hard to
 * see there — one destination's speaking window must never be another
 * destination's delay, and an idle announcer must not keep a timer awake.
 *
 * The fake clock is the whole point: `now` only moves when a test moves it, so
 * "spoke in the same pass" and "woke with nothing to do" are exact assertions,
 * not tolerances on a stopwatch.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { loadServerModule } from './helpers/build-service-server.js';

const { Announcer } = await loadServerModule();

function fakeClock(start = 1_000) {
  let now = start;
  let live = null;

  const clock = {
    now: () => now,
    setTimer(fn, ms) {
      const timer = { at: now + Math.max(0, Math.round(ms)), fn };
      live = timer;
      return timer;
    },
    clearTimer(timer) {
      if (live === timer) live = null;
    },
    advance(ms) {
      now += ms;
    },
    pending() {
      return live === null ? [] : [{ at: live.at, ms: live.at - now }];
    },
    /** Moves the clock to the live timer and runs it, as the event loop would. */
    fire() {
      const timer = live;
      assert.ok(timer, 'the announcer armed no timer');
      live = null;
      now = Math.max(now, timer.at);
      timer.fn();
    },
  };
  return clock;
}

/** A sink whose destinations are project directories. */
function harness({ busy = [], hold = [], throws = [] } = {}) {
  const clock = fakeClock();
  const spoken = [];
  const busyDirs = new Set(busy);
  const refused = new Set();
  const held = new Set(hold);
  const thrown = new Set(throws);
  const announcer = new Announcer(clock);
  announcer.bind({
    route: (announcement) => announcement.directory,
    speak: (text, announcement) => {
      if (thrown.has(announcement.directory)) throw new Error('adapter died');
      if (held.has(announcement.directory)) {
        held.delete(announcement.directory);
        return 'hold';
      }
      if (refused.has(announcement.directory)) return false;
      spoken.push({ directory: announcement.directory, text, at: clock.now() });
      return true;
    },
    isBusy: (announcement) => busyDirs.has(announcement.directory),
  });
  return { clock, announcer, spoken, busyDirs, refused, held, thrown };
}

const failed = (sessionId, directory, label) => ({
  sessionId,
  directory,
  kind: 'failed',
  label,
  detail: 'boom',
  text: null,
});

const finished = (sessionId, directory, label) => ({
  sessionId,
  directory,
  kind: 'finished',
  label,
  detail: null,
  text: null,
});

describe('one destination’s speaking window is not another’s delay', () => {
  test('two eligible lines are spoken in the same pass, not one utterance apart', () => {
    const { clock, announcer, spoken, busyDirs } = harness({ busy: ['/alpha', '/beta'] });
    announcer.offer(failed('s-a', '/alpha', '"alpha one"'));
    announcer.offer(failed('s-b', '/beta', '"beta one"'));
    assert.equal(spoken.length, 0, 'both calls were speaking, so nothing was said yet');

    // Both turns end together. The one busy poll must release both lines.
    busyDirs.clear();
    clock.advance(250);
    clock.fire();

    assert.deepEqual(
      spoken.map((entry) => entry.directory),
      ['/alpha', '/beta'],
      'the second destination waited behind the first’s estimated speaking time',
    );
    assert.equal(spoken[0].at, spoken[1].at, 'both were free at the same instant');
    assert.equal(announcer.pendingCount(), 0);
  });

  test('a busy destination does not hold a free one', () => {
    const { announcer, spoken } = harness({ busy: ['/alpha'] });
    announcer.offer(failed('s-a', '/alpha', '"alpha one"'));
    announcer.offer(failed('s-b', '/beta', '"beta one"'));

    assert.deepEqual(
      spoken.map((entry) => entry.directory),
      ['/beta'],
      'beta was free and should have been told at once',
    );
    assert.equal(announcer.pendingCount(), 1, 'alpha’s line still waits for its own call');
  });

  test('an ended destination does not hold another’s line', () => {
    const { clock, announcer, spoken, refused, busyDirs } = harness({ busy: ['/alpha', '/beta'] });
    refused.add('/alpha');
    announcer.offer(failed('s-a', '/alpha', '"alpha one"'));
    announcer.offer(failed('s-b', '/beta', '"beta one"'));
    assert.equal(spoken.length, 0);

    // Both free at once: the first line is refused (its call is gone), and the
    // pass must go on to beta instead of sleeping on alpha's outcome.
    busyDirs.clear();
    clock.advance(250);
    clock.fire();

    assert.deepEqual(
      spoken.map((entry) => entry.directory),
      ['/beta'],
      'a refused line must not strand another destination’s news',
    );
    assert.equal(announcer.pendingCount(), 0, 'the refused line is dropped, never retried');
  });

  test('a throwing sink drops only its own line and the pass continues', () => {
    const { clock, announcer, spoken, busyDirs } = harness({
      busy: ['/alpha', '/beta'],
      throws: ['/alpha'],
    });
    announcer.offer(failed('s-a', '/alpha', '"alpha one"'));
    announcer.offer(failed('s-b', '/beta', '"beta one"'));
    assert.equal(spoken.length, 0);

    busyDirs.clear();
    clock.advance(250);
    clock.fire();

    assert.deepEqual(
      spoken.map((entry) => entry.directory),
      ['/beta'],
      'the dead adapter’s line ended the pass before beta was tried',
    );
    assert.equal(announcer.pendingCount(), 0, 'a line the sink threw on is not retried forever');
    assert.deepEqual(clock.pending(), [], 'nothing is left to wake for');
  });
});

describe('within one destination, order and pacing are kept', () => {
  test('two lines for one call are spoken one after the other, in order', () => {
    const { clock, announcer, spoken } = harness();
    announcer.offer(failed('s-a1', '/alpha', '"first"'));
    const firstAt = clock.now();
    announcer.offer(failed('s-a2', '/alpha', '"second"'));

    assert.equal(spoken.length, 1, 'the second line waits out the first utterance');
    const [window] = clock.pending();
    assert.ok(window, 'a speaking window is armed');

    clock.advance(window.ms);
    clock.fire();
    assert.deepEqual(
      spoken.map((entry) => entry.text),
      ['"first" failed: boom', '"second" failed: boom'],
      'the second line was never reordered before the first',
    );
    assert.ok(spoken[1].at > firstAt);
    assert.equal(announcer.pendingCount(), 0);
  });

  test('a finish still coalesces inside its window, and not with another call', () => {
    const { clock, announcer, spoken } = harness();
    announcer.offer(finished('s-a1', '/alpha', '"alpha one"'));
    announcer.offer(finished('s-a2', '/alpha', '"alpha two"'));
    announcer.offer(finished('s-b1', '/beta', '"beta one"'));

    // The coalescing window (1.5 s) has not elapsed, so nothing was said.
    assert.equal(spoken.length, 0);
    clock.advance(1_500);
    clock.fire();

    const said = spoken.map((entry) => entry.text);
    assert.ok(
      said.some((text) => text.includes('both finished') && text.includes('alpha one') && text.includes('alpha two')),
      `alpha’s two finishes were not one sentence: ${JSON.stringify(said)}`,
    );
    assert.ok(
      said.some((text) => text.includes('beta one') && !text.includes('alpha')),
      `beta’s finish was not its own sentence: ${JSON.stringify(said)}`,
    );
  });

  test('a held group goes back whole and comes out in its original order', () => {
    const { clock, announcer, spoken } = harness({ hold: ['/alpha'] });
    announcer.offer(finished('s-a1', '/alpha', '"alpha one"'));
    announcer.offer(finished('s-a2', '/alpha', '"alpha two"'));
    assert.equal(announcer.pendingCount(), 2, 'both lines wait for the coalescing window');

    // The group is offered once; the sink reports that nothing was said.
    clock.advance(1_500);
    clock.fire();
    assert.equal(spoken.length, 0, 'a held line must not be counted as spoken');
    assert.equal(announcer.pendingCount(), 2, 'every line of the group comes back');

    clock.advance(250);
    clock.fire();
    assert.equal(spoken.length, 1, 'the retry is one sentence, not two');
    assert.match(spoken[0].text, /alpha one/);
    assert.match(spoken[0].text, /alpha two/);
    assert.equal(announcer.pendingCount(), 0);
  });
});

describe('an idle announcer stays idle', () => {
  test('an empty queue arms no timer', () => {
    const { clock, announcer, spoken } = harness();
    announcer.offer(failed('s-a', '/alpha', '"alpha one"'));

    assert.equal(spoken.length, 1);
    assert.equal(announcer.pendingCount(), 0);
    assert.deepEqual(clock.pending(), [], 'the announcer kept polling with nothing to say');
  });

  test('a line holds only until its own call is free again', () => {
    const { clock, announcer, spoken, busyDirs } = harness({ busy: ['/alpha'] });
    announcer.offer(failed('s-a', '/alpha', '"alpha one"'));
    assert.equal(spoken.length, 0);
    assert.deepEqual(clock.pending(), [{ at: 1_250, ms: 250 }], 'the busy poll is armed once');

    busyDirs.clear();
    clock.advance(250);
    clock.fire();
    assert.equal(spoken.length, 1);
    assert.deepEqual(clock.pending(), [], 'nothing else is waiting, so nothing else should wake');
  });
});
