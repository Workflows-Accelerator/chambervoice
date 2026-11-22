/**
 * Downlink retention and loss accounting, measured on the real service.
 *
 * §7.4 used to bound retained reply audio by bytes alone — 96 000 bytes, two
 * seconds at 24 kHz — and `dropped` counted every eviction, including records
 * the window had already read. Measured on f00e875 at production cadence: a
 * lossless call over 30 records reported 20 "lost" chunks, and a 3 s stall lost
 * 5 of 15 records. Both are the defect these tests pin.
 *
 * The repair under test:
 *  - `LIMITS.downlinkQueueMs` bounds retained audio by playback time, measured
 *    at each record's real rate — its own, or the adapter's when it declares
 *    none — with `downlinkQueueBytes` as an independent hard memory ceiling.
 *    Four seconds is the owner's choice.
 *  - audio the window has acknowledged (`since`) is evicted before audio it has
 *    not, so evicting already-played chunks is not a loss.
 *  - the record cap never spends speech on control traffic: a control the reader
 *    has read is dropped first, and an unread control record is never dropped to
 *    satisfy `eventRingSize`.
 *  - `dropped` is derived per reader from the cursors evicted above its own
 *    `since`, so a retried read reports the same number instead of counting it
 *    twice and an acknowledgement that lags one batch does not invent a loss.
 *    `null` means "speech was lost, the count is not known".
 *
 * Every number below is offline scheduling: the real service, the fake
 * provider, no physical audio. A `pcm(4800)` record at 24 000 Hz is exactly
 * 200 ms of speech.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { loadPanelBundle } from './helpers/load-panel.js';
import { CAPABILITIES, bootService, fakeProvider, pcm } from './helpers/inprocess.js';

const { PANEL_COPY } = await loadPanelBundle();

const SCOPE = { mode: 'session', sessionId: null, directory: null };
const PAYLOAD = {
  panelId: 'panel-a',
  appVersion: '2.1.0',
  directory: null,
  scope: SCOPE,
  scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
};

/** A live call owned by `panel-a`, with no audio yet. */
async function openCall(providerOptions = {}) {
  const provider = fakeProvider(providerOptions);
  const service = await bootService({ provider });
  const attached = await service.request({
    method: 'POST',
    path: '/control',
    body: { v: 2, action: 'attach', payload: PAYLOAD },
  });
  assert.equal(attached.status, 200);
  const connected = await service.request({
    method: 'POST',
    path: '/control',
    body: { v: 2, action: 'connect', payload: { scope: SCOPE, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } },
  });
  assert.equal(connected.status, 200);
  const ctx = service.server.calls.get(connected.body.call.callId);
  assert.ok(ctx, 'the call exists');
  return { service, provider, ctx, callId: connected.body.call.callId };
}

/** `count` audio records, each `samples` long at `rate`. */
function emitAudio(provider, count, { samples = 4800, rate = 24_000 } = {}) {
  for (let i = 0; i < count; i += 1) {
    provider.emit('audio', { pcmBase64: pcm(samples), sampleRate: rate, turnId: 'turn-1' });
  }
}

async function read(service, since) {
  const reply = await service.request({
    method: 'GET',
    path: '/audio/events',
    query: { since: String(since), wait: 'false' },
  });
  assert.equal(reply.status, 200);
  return reply.body;
}

const audioCount = (ctx) => ctx.events.filter((entry) => entry.event.type === 'audio').length;

describe('reply-audio retention (§7.4)', () => {
  test('a reader three seconds behind receives every chunk', async () => {
    const { service, provider, ctx } = await openCall();
    const since = ctx.cursor;
    emitAudio(provider, 15); // 15 × 200 ms = 3 s, inside the 4 s budget

    const batch = await read(service, since);

    assert.equal(batch.events.length, 15, 'every record is still replayable');
    assert.equal(batch.truncated, false, 'nothing was lost, so nothing is truncated');
    assert.equal(batch.dropped, 0, 'no loss to report');
    assert.equal(audioCount(ctx), 15, 'the ring holds all three seconds');
  });

  test('a reader six seconds behind keeps four seconds and counts only what it lost', async () => {
    const { service, provider, ctx } = await openCall();
    const since = ctx.cursor;
    emitAudio(provider, 30); // 30 × 200 ms = 6 s, 2 s past the budget

    const batch = await read(service, since);

    assert.equal(batch.events.length, 20, 'four seconds survive');
    assert.equal(batch.truncated, true, 'older records are gone and unreplayable');
    assert.equal(batch.dropped, 10, 'exactly the ten records the reader never saw');
    assert.ok(batch.events.every((event) => event.type === 'audio'), 'no control record is invented or lost');
    const firstAudio = ctx.events.find((entry) => entry.event.type === 'audio');
    assert.equal(firstAudio.cursor, since + 11, 'the oldest ten audio records were the ones evicted');
  });

  test('a caught-up reader is never told it lost the audio it just heard', async () => {
    const { service, provider, ctx } = await openCall();
    let since = ctx.cursor;
    let delivered = 0;

    for (let i = 0; i < 30; i += 1) {
      emitAudio(provider, 1);
      const batch = await read(service, since);
      assert.equal(batch.dropped, 0, `record ${i + 1}: a lossless call reports no loss`);
      assert.equal(batch.truncated, false, `record ${i + 1}: nothing became unreplayable`);
      delivered += batch.events.filter((event) => event.type === 'audio').length;
      since = batch.cursor;
    }

    assert.equal(delivered, 30, 'every record reached the reader');
    assert.ok(audioCount(ctx) <= 20, 'retained audio stays inside four seconds');
    assert.ok(audioCount(ctx) > 0, 'the ring is not emptied on every read');
  });

  test('already-acknowledged audio is evicted before unread audio', async () => {
    const { service, provider, ctx } = await openCall();
    const first = ctx.cursor;
    emitAudio(provider, 20); // 4 s, read at once
    const firstBatch = await read(service, first);
    assert.equal(firstBatch.events.length, 20);

    emitAudio(provider, 20); // 4 s more: the total is now twice the budget
    const secondBatch = await read(service, firstBatch.cursor);

    assert.equal(secondBatch.dropped, 0, 'the evicted records had already been replayed');
    assert.equal(secondBatch.truncated, false, 'nothing the reader still needed was dropped');
    assert.equal(secondBatch.events.length, 20, 'all new audio survives');
    const firstAudio = ctx.events.find((entry) => entry.event.type === 'audio');
    assert.equal(firstAudio.cursor, firstBatch.cursor + 1, 'the old, read audio went first');
  });

  test('the duration budget follows each record rate, not one byte literal', async () => {
    const sixteenK = await openCall();
    const since16 = sixteenK.ctx.cursor;
    emitAudio(sixteenK.provider, 20, { samples: 3200, rate: 16_000 }); // 4 s at 16 kHz
    const batch16 = await read(sixteenK.service, since16);
    assert.equal(batch16.events.length, 20, '16 kHz: four seconds are four seconds');
    assert.equal(batch16.dropped, 0);
    assert.equal(batch16.truncated, false);

    const fortyEightK = await openCall();
    const since48 = fortyEightK.ctx.cursor;
    emitAudio(fortyEightK.provider, 20, { samples: 9600, rate: 48_000 }); // 4 s = 384 000 bytes
    const batch48 = await read(fortyEightK.service, since48);
    assert.equal(batch48.events.length, 20, '48 kHz: the byte ceiling equals four seconds, not less');
    assert.equal(batch48.dropped, 0);
    assert.equal(batch48.truncated, false);
  });

  test('a fifth second at 48 kHz is the point where the byte ceiling bites', async () => {
    const { service, provider, ctx } = await openCall();
    const since = ctx.cursor;
    emitAudio(provider, 21, { samples: 9600, rate: 48_000 }); // 4.2 s, 403 200 bytes

    const batch = await read(service, since);

    assert.equal(batch.events.length, 20);
    assert.equal(batch.dropped, 1);
    assert.equal(batch.truncated, true);
  });

  test('the byte ceiling alone holds a rate whose four seconds would not', async () => {
    const { service, provider, ctx } = await openCall();
    const since = ctx.cursor;
    // 96 kHz: 200 ms is 19 200 samples = 38 400 bytes. Fifteen records are
    // three seconds — inside the duration budget — and 576 000 bytes, well past
    // the 384 000-byte ceiling. Only `downlinkQueueBytes` can evict here, so
    // deleting it would keep all fifteen and fail this test.
    emitAudio(provider, 15, { samples: 19_200, rate: 96_000 });

    const batch = await read(service, since);

    assert.equal(batch.events.length, 10, '384 000 bytes is ten records at 96 kHz');
    assert.equal(batch.dropped, 5);
    assert.equal(batch.truncated, true);
    assert.equal(ctx.audioMsInRing, 2_000, 'three seconds were produced; two seconds survive');
  });

  test('a record with no declared rate is measured at the adapter rate', async () => {
    // The duration budget must come from the format actually being produced.
    // With a 16 kHz adapter, 25 × 200 ms records are five seconds and only
    // 160 000 bytes: if a missing `sampleRate` were counted as zero milliseconds,
    // no bound would fire and all twenty-five would survive.
    const { service, provider, ctx } = await openCall({
      capabilities: { ...CAPABILITIES, outputAudio: { encoding: 'pcm16', sampleRate: 16_000 } },
    });
    const since = ctx.cursor;
    emitAudio(provider, 25, { samples: 3200, rate: 0 });

    const batch = await read(service, since);

    assert.equal(batch.events.length, 20, 'four seconds at the adapter rate');
    assert.equal(batch.dropped, 5);
    assert.equal(batch.truncated, true);
  });

  test('a control-record backlog never spends reply audio', async () => {
    const { service, provider, ctx } = await openCall();
    const since = ctx.cursor;
    // The hostile case: more control records than the ring allows, all unread,
    // then the answer. Evicting audio to satisfy the record cap here costs the
    // listener the whole reply (measured: 207 controls, 10 chunks, 0 retained).
    for (let i = 0; i < 250; i += 1) {
      provider.emit('transcript', {
        role: 'assistant',
        text: `line ${i}`,
        turnId: 'turn-1',
        final: true,
        timestamp: i,
      });
    }
    emitAudio(provider, 10); // 2 s

    const batch = await read(service, since);

    assert.equal(
      batch.events.filter((event) => event.type === 'audio').length,
      10,
      'every reply chunk is still replayable',
    );
    assert.equal(batch.dropped, 0, 'nothing was lost, so nothing is reported lost');
    assert.equal(batch.truncated, false, 'no record was evicted');
    assert.equal(audioCount(ctx), 10, 'the ring kept the speech and the unread backlog');
  });

  test('a reader that has read the control backlog loses none of its speech', async () => {
    const { service, provider, ctx } = await openCall();
    let since = ctx.cursor;
    for (let i = 0; i < 250; i += 1) {
      provider.emit('transcript', {
        role: 'assistant',
        text: `line ${i}`,
        turnId: 'turn-1',
        final: true,
        timestamp: i,
      });
    }
    const backlog = await read(service, since);
    assert.equal(backlog.events.length, 250);
    since = backlog.cursor;
    await read(service, since); // the acknowledgement the next request carries

    emitAudio(provider, 10); // the cap is now over, with 60 read lines to drop

    const batch = await read(service, since);

    assert.equal(
      batch.events.filter((event) => event.type === 'audio').length,
      10,
      'the reply survives; read history made room for it',
    );
    assert.equal(batch.dropped, 0);
    assert.equal(batch.truncated, false, 'dropping already-read history is not a loss');
    assert.equal(ctx.events.length, 200, 'the record cap holds once history can be dropped');
  });

  test('a burst after a read counts only records the reader had not received', async () => {
    const { service, provider, ctx } = await openCall();
    const since = ctx.cursor;
    emitAudio(provider, 10); // 2 s, read immediately
    const first = await read(service, since);
    assert.equal(first.events.length, 10);
    assert.equal(first.dropped, 0);

    // The service can only prove an acknowledgement up to the request's `since`,
    // so `readAck` lags this batch. Twenty more records take the ring to six
    // seconds and evict the ten oldest — all of them already delivered. Counting
    // evictions instead of per-cursor loss is how this used to report 20 lost.
    emitAudio(provider, 20);
    const second = await read(service, first.cursor);

    assert.equal(second.events.length, 20);
    assert.equal(second.dropped, 0, 'evicting records this reader already had is not its loss');
    assert.equal(second.truncated, false, 'the reader is not behind anything it still needs');
  });

  test('loss is exact, stable across a retried read, and cleared on catch-up', async () => {
    const { service, provider, ctx } = await openCall();
    emitAudio(provider, 10);
    const first = await read(service, ctx.cursor);

    emitAudio(provider, 40); // ten seconds total; the ring keeps twenty
    const second = await read(service, first.cursor);

    assert.equal(second.events.length, 20, 'the last four seconds are replayable');
    assert.equal(second.dropped, 20, 'twenty records above this cursor are gone for good');
    assert.equal(second.truncated, true);

    // A poll whose reply was lost is retried at the same cursor. It must hear the
    // same number, not nothing or double: `dropped` describes the range, it is
    // consumed by nobody.
    const retry = await read(service, first.cursor);
    assert.equal(retry.events.length, 20);
    assert.equal(retry.dropped, 20, 'the same cursor gets the same answer');

    const caughtUp = await read(service, second.cursor);
    assert.equal(caughtUp.dropped, 0, 'a reader past the hole is told nothing new was lost');
    assert.equal(caughtUp.truncated, false);
  });

  test('Hang up names an unknown discontinuity instead of inventing a count', async () => {
    const { service, provider, ctx, callId } = await openCall();
    const since = ctx.cursor;
    emitAudio(provider, 30); // 6 s: ten evicted while nobody read

    const closed = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'disconnect', payload: { callId } },
    });
    assert.equal(closed.status, 200);

    const batch = await read(service, since);

    assert.equal(batch.truncated, true, "the reader's next record was cleared with the call");
    assert.equal(
      batch.dropped,
      null,
      'the tail this window chose to abandon is not a number the service can claim',
    );
    assert.equal(
      PANEL_COPY.audioGapUnknown,
      'Reply audio gap: some reply speech could not be replayed.',
    );
  });

  test('Hang up does not claim speech when only a control record was unread', async () => {
    const { service, provider, ctx, callId } = await openCall();
    const since = ctx.cursor;
    // A transcript the window had not polled yet: a record is lost with the
    // call, but no reply speech is.
    provider.emit('transcript', {
      role: 'assistant',
      text: 'last words',
      turnId: 'turn-1',
      final: true,
      timestamp: 1,
    });
    assert.equal(audioCount(ctx), 0, 'no reply audio was ever produced');

    const closed = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'disconnect', payload: { callId } },
    });
    assert.equal(closed.status, 200);

    const batch = await read(service, since);
    assert.equal(batch.truncated, true, 'the unread record is not replayable');
    assert.equal(
      batch.dropped,
      0,
      'a control record the next call supersedes is not reply speech lost',
    );

    // The same must hold once the window dials again: the previous call's
    // bookkeeping is inherited, not turned into a permanent unknown.
    const reconnected = await service.request({
      method: 'POST',
      path: '/control',
      body: { v: 2, action: 'connect', payload: { scope: SCOPE, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' } },
    });
    assert.equal(reconnected.status, 200);
    const afterReconnect = await read(service, since);
    assert.equal(afterReconnect.dropped, 0, 'the new call reports no speech lost');
  });

  test('a close the reader did not choose counts its unread audio exactly', async () => {
    const { service, provider, ctx } = await openCall();
    const since = ctx.cursor;
    emitAudio(provider, 30);

    await service.server.closeCall(ctx, 'owner-unreachable');

    const batch = await read(service, since);

    assert.equal(batch.truncated, true);
    assert.equal(batch.dropped, 30, 'all thirty reply records were abandoned unread');
    assert.ok(batch.events.every((event) => event.type !== 'audio'), 'none is replayable');
  });
});

describe('gap evidence names its direction', () => {
  test('an uplink gap and a reply gap are different sentences', async () => {
    const { service, ctx, callId } = await openCall();
    const since = ctx.cursor;
    const post = (seq) =>
      service.request({
        method: 'POST',
        path: '/audio/input',
        body: {
          v: 2,
          callId,
          seq,
          sampleRate: 16_000,
          samples: 3200,
          pcmBase64: pcm(3200),
        },
      });

    assert.equal((await post(0)).status, 200);
    assert.equal((await post(3)).status, 200); // seq 1 and 2 never arrived

    const batch = await read(service, since);
    const notice = batch.events.find(
      (event) => event.type === 'notice' && event.text.includes('audio gap'),
    );
    assert.equal(
      notice?.text,
      'Microphone audio gap: 2 chunks lost.',
      'the uplink speaks about the microphone',
    );
    assert.equal(
      PANEL_COPY.audioGap(2),
      'Reply audio gap: 2 chunks lost.',
      'the reply-audio warning speaks about the answer',
    );
  });
});
