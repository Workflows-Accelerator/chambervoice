/**
 * Two windows, two calls — the shipped panel twice, one real service.
 *
 * This is the integration proof for "one independent call per window". Every
 * action below is a rendered-button press, a `pagehide`, or a fake-provider
 * event: the frames run the committed `panel/main.js`, and the service is the
 * real `service/server.ts` handler reached through the host's own
 * `service-request` envelope. Nothing here asserts recovery from a raw control
 * reply; the two `/audio/input` probes are labelled as routing probes because
 * the frame's microphone is not exposed to the test.
 *
 * What is being pinned, in the order the user would live it:
 *
 *   1. two Call presses open two calls, in two projects, with two adapters;
 *   2. each window reads, hears, speaks and pays for only its own call;
 *   3. one window's Stop / Hang up / reconnect / failed connect / stale message
 *      changes nothing about the other window's call;
 *   4. after the second window is gone, the first still takes a new turn;
 *   5. a settings change is the window's own, and a live call keeps the config
 *      it was started with;
 *   6. the same project in two windows is still two calls — ownership is the
 *      window, not the directory;
 *   7. a call whose window vanished is bounded, and a call whose window keeps
 *      polling (muted, in standby, or merely quiet) is never mistaken for one.
 *
 * The red/regression guard for the original defect is test 1: at the baseline
 * commit the second Call was `409 CALL_BUSY` and this file's first assertion
 * ("two providers, two call ids") fails. See the receipt in the change report.
 */

import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { makeHost } from './helpers/frame.js';
import { loadPanelBundle } from './helpers/load-panel.js';
import {
  bootService,
  fakeProvider,
  makeCapture,
  makeMicHandle,
  makePlayback,
  makeView,
  pcm,
  sessionEvent,
  tick,
} from './helpers/inprocess.js';

const { CallSession, PanelApi, PANEL_COPY } = await loadPanelBundle();

const PROJECT_A = '/workspace/code/alpha';
const PROJECT_B = '/workspace/code/beta';
const PROJECT_SHARED = '/workspace/code/shared';

/**
 * The orphan bound, as a caller can observe it: the service's own constant is
 * 10 minutes. A quiet window is proved to lose its call well past that, and a
 * window that polls every few minutes for the same span keeps it.
 */
const QUIET_PAST_ANY_BOUND = 30 * 60_000;
const POLL_EVERY = 5 * 60_000;

const settle = (turns = 8) => tick(turns);

/** Await a condition both frames and the service reach asynchronously. */
async function waitFor(description, predicate, turns = 800) {
  for (let turn = 0; turn < turns; turn += 1) {
    if (predicate()) return;
    await tick(1);
  }
  throw new Error(`timed out waiting for ${description}`);
}

/**
 * Await a condition the announcer reaches on its own clock. It estimates how
 * long a spoken line lasts and waits that long before the next one, so a second
 * announcement is a wall-clock wait, not a turn count.
 */
async function waitForWall(description, predicate, budgetMs = 8_000) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`timed out waiting for ${description}`);
}

/** True when a service request is the panel's own disconnect, whatever its envelope. */
function isDisconnectRequest(options) {
  let body = options?.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return false;
    }
  }
  return body?.action === 'disconnect';
}

/**
 * Boot the real service with one fake adapter per `connect`. `created` keeps
 * the adapter config each connect was built with, so a test can prove what a
 * *new* call will use instead of inferring it from the live call.
 */
async function boot({ now, sessions } = {}) {
  const providers = [];
  const created = [];
  const service = await bootService({
    createProvider: (providerId, config) => {
      const provider = fakeProvider();
      providers.push(provider);
      created.push({ providerId, config });
      return provider;
    },
    ...(sessions === undefined ? {} : { sessions }),
    ...(now === undefined ? {} : { now }),
  });
  return { service, providers, created };
}

/** One host session event in the SDK's v1 body shape, over the real route. */
function sessionEventRequest(service, type, options) {
  return service.request({ method: 'POST', path: '/session-events', body: sessionEvent(type, options) });
}

/** Open a shipped frame and wait for its own attach, then name it by its id. */
async function openWindow(service, directory) {
  const host = makeHost({ service, directory });
  const before = service.requests.length;
  host.start();
  await waitFor(`${directory} attach`, () =>
    service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
  const attach = service.requests
    .slice(before)
    .find((request) => request.body?.action === 'attach-confirmed');
  await settle(12);
  return { host, panelId: attach.body.payload.panelId };
}

/**
 * The person's scope choice in one rendered window: set the visible control and
 * fire its own `onchange`, exactly what a click does. Nothing here reaches into
 * the controller: the panel must send the scope itself.
 */
async function chooseScope(frame, mode) {
  const select = frame.host.dom.element('scopeSelect');
  assert.equal(select.disabled, false, `${frame.label ?? 'window'} scope control is enabled`);
  select.value = mode;
  select.onchange();
  await settle(12);
}

/**
 * Press a rendered button as a user would. The fake DOM's `onclick()` runs even
 * when the button is disabled, so the flag and the label are checked here.
 */
async function press(frame, elementId, expectedLabel) {
  const button = frame.host.dom.element(elementId);
  assert.equal(button.disabled, false, `${frame.label} pressed a disabled ${elementId}`);
  if (expectedLabel !== undefined) {
    const label = frame.host.dom.element('connectLabel').textContent;
    assert.equal(label, expectedLabel, `${frame.label} pressed ${elementId} labelled ${label}`);
  }
  button.onclick();
  await tick(2);
}

/**
 * The transcript as the user reads it. The fake DOM keeps text nodes as plain
 * objects, so the box's own `textContent` is empty; the text is collected from
 * the tree the panel built.
 */
function transcriptText(host) {
  const parts = [];
  const walk = (node) => {
    if (!node) return;
    if (typeof node.textContent === 'string' && node.textContent !== '') parts.push(node.textContent);
    for (const child of node.children ?? []) walk(child);
  };
  walk(host.dom.element('transcriptBox'));
  return parts.join('\n');
}

function panelState(frame) {
  const el = (id) => frame.host.dom.element(id);
  return {
    statusText: el('statusText').textContent,
    connectLabel: el('connectLabel').textContent,
    connectDisabled: el('btnConnect').disabled,
    muteHidden: el('btnMute').hidden,
    muteLabel: el('muteLabel').textContent,
    stopHidden: el('btnStopAudio').hidden,
    cost: el('costBadgeValue').textContent,
    transcript: transcriptText(frame.host),
    audioBuffers: frame.host.audio.buffers.length,
  };
}

/** The context this window owns, if it still has one. */
function ownContext(service, panelId) {
  return service.server.byOwner.get(panelId) ?? null;
}

function ringTypes(ctx) {
  return ctx.events.map((entry) => entry.event.type);
}

/** Call the frame's own Call / Hang up pill. */
async function pressCall(frame) {
  await press(frame, 'btnConnect', 'Call');
  await waitFor(`${frame.label} to show a live call`, () => {
    const label = frame.host.dom.element('connectLabel').textContent;
    return label === 'Hang up' && frame.host.dom.element('btnConnect').disabled === false;
  });
  await settle(6);
}

async function pressHangUp(frame) {
  await press(frame, 'btnConnect', 'Hang up');
  await waitFor(`${frame.label} to show Call again`, () =>
    frame.host.dom.element('connectLabel').textContent === 'Call');
  await settle(6);
}

describe('two windows, two calls, two projects', () => {
  let service;
  let providers;
  let A;
  let B;
  let callA;
  let callB;

  test('setup: one service, two frames, two adapters', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    assert.notEqual(A.panelId, B.panelId, 'each frame minted its own window id');
  });

  // A frame polls without pause; a test that leaves one open never lets the
  // process exit. `dispose` is the panel's own `pagehide` teardown.
  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('pressing Call in the second window opens a second call', async () => {
    await pressCall(A);
    assert.equal(providers.length, 1);
    await pressCall(B);
    assert.equal(providers.length, 2, 'each Call dialled its own adapter');

    const ctxA = ownContext(service, A.panelId);
    const ctxB = ownContext(service, B.panelId);
    assert.ok(ctxA && ctxB);
    callA = ctxA.call.callId;
    callB = ctxB.call.callId;
    assert.ok(callA && callB);
    assert.notEqual(callA, callB, 'two calls, two ids');
    assert.equal(ctxA.call.phase, 'ready');
    assert.equal(ctxB.call.phase, 'ready');
    assert.equal(ctxA.directory, PROJECT_A);
    assert.equal(ctxB.directory, PROJECT_B);
    assert.notEqual(ctxA.owner, ctxB.owner);

    // What the user sees, not just what the service holds.
    assert.equal(panelState(A).statusText, 'Connected');
    assert.equal(panelState(B).statusText, 'Connected');
    assert.equal(panelState(A).connectLabel, 'Hang up');
    assert.equal(panelState(B).connectLabel, 'Hang up');
    assert.equal(panelState(A).muteHidden, false);
    assert.equal(panelState(B).muteHidden, false);

    // One physical input, two frames: the host gives a frame no device
    // identity, so the second call starts muted instead of silently feeding a
    // second project. The call is live, and the reason is on the screen.
    assert.equal(ctxA.call.micGate, 'open');
    assert.equal(ctxB.call.micGate, 'muted', 'B’s capture is held, not assumed');
    assert.equal(panelState(B).muteLabel, 'Unmute');
    assert.equal(B.host.dom.element('noticeLine').textContent, PANEL_COPY.microphoneShared);
    assert.ok(transcriptText(B.host).includes(PANEL_COPY.microphoneShared), 'B’s transcript says why');

    // The rendered control is the opt-in: one press, and this call captures.
    await press(B, 'btnMute');
    await waitFor('B to hold the microphone', () => ctxB.call.micGate === 'open');
    assert.equal(panelState(B).muteLabel, 'Mute');
    assert.equal(ctxA.call.micGate, 'open', 'A was not muted by B’s choice');
  });

  test('each window reads its own call from /status, and A’s read moves nothing in B', async () => {
    const read = async (panelId) =>
      (await service.request({ method: 'GET', path: '/status', query: { panel: panelId } })).body;

    const forA = await read(A.panelId);
    const forB = await read(B.panelId);
    assert.equal(forA.call.callId, callA);
    assert.equal(forB.call.callId, callB);

    const bBefore = panelState(B);
    await read(A.panelId);
    await settle(4);
    assert.deepEqual(panelState(B), bBefore, 'reading A’s status repainted nothing in B');
  });

  test('a transcript from one provider reaches only its own window', async () => {
    providers[0].emit('transcript', {
      role: 'assistant', text: 'alpha-line', turnId: 'turn-a', final: true, timestamp: 1,
    });
    await waitFor('A to render alpha', () => transcriptText(A.host).includes('alpha-line'));
    assert.equal(transcriptText(B.host).includes('alpha-line'), false);

    providers[1].emit('transcript', {
      role: 'assistant', text: 'beta-line', turnId: 'turn-b', final: true, timestamp: 2,
    });
    await waitFor('B to render beta', () => transcriptText(B.host).includes('beta-line'));
    assert.equal(transcriptText(A.host).includes('beta-line'), false);
  });

  test('downlink audio reaches only the owning window, and only its cursor', async () => {
    const ctxA = ownContext(service, A.panelId);
    const ctxB = ownContext(service, B.panelId);
    const before = {
      aBuffers: A.host.audio.buffers.length,
      bBuffers: B.host.audio.buffers.length,
      bCursor: ctxB.cursor,
    };

    providers[0].emit('audio', { pcmBase64: pcm(240), sampleRate: 24_000, turnId: 'turn-a' });
    await waitFor('A to schedule A’s audio', () => A.host.audio.buffers.length > before.aBuffers);
    await settle(6);

    assert.equal(B.host.audio.buffers.length, before.bBuffers, 'B’s player was not handed A’s audio');
    assert.equal(ctxB.cursor, before.bCursor, 'A’s record did not advance B’s cursor');

    const mid = { aBuffers: A.host.audio.buffers.length, bBuffers: B.host.audio.buffers.length };
    providers[1].emit('audio', { pcmBase64: pcm(240), sampleRate: 24_000, turnId: 'turn-b' });
    await waitFor('B to schedule B’s audio', () => B.host.audio.buffers.length > mid.bBuffers);
    await settle(6);
    assert.equal(A.host.audio.buffers.length, mid.aBuffers, 'A’s player was not handed B’s audio');
  });

  test('uplink audio is routed by call id and owner (routing probe, not recovery)', async () => {
    // The frame’s microphone is inside the vm and not exposed here, so these two
    // requests test the route, not a user path: body names the call, query names
    // the window, and the service must require both to agree.
    const uplink = (panelId, callId, seq) =>
      service.request({
        method: 'POST',
        path: '/audio/input',
        query: { panel: panelId },
        body: {
          v: 2,
          callId,
          seq,
          sampleRate: 16_000,
          samples: 3_200,
          pcmBase64: pcm(3_200),
        },
      });

    const aSent = providers[0].sentAudio.length;
    const bSent = providers[1].sentAudio.length;

    const fromA = await uplink(A.panelId, callA, 0);
    assert.equal(fromA.status, 200, JSON.stringify(fromA.body));
    assert.equal(fromA.body.accepted, true);
    assert.equal(providers[0].sentAudio.length, aSent + 1);
    assert.equal(providers[1].sentAudio.length, bSent);

    const fromB = await uplink(B.panelId, callB, 0);
    assert.equal(fromB.status, 200, JSON.stringify(fromB.body));
    assert.equal(providers[1].sentAudio.length, bSent + 1);
    assert.equal(providers[0].sentAudio.length, aSent + 1);

    // A window may not push audio into a call it does not own, even with the
    // right call id. `NO_CALL` is the honest answer: this window has no such call.
    const foreign = await uplink(B.panelId, callA, 1);
    assert.equal(foreign.status, 409, JSON.stringify(foreign.body));
    assert.equal(foreign.body?.code, 'NO_CALL');
    assert.equal(providers[0].sentAudio.length, aSent + 1, 'A’s adapter heard nothing from B');
  });

  test('a tool call runs in the owning window’s call only', async () => {
    const ctxA = ownContext(service, A.panelId);
    const ctxB = ownContext(service, B.panelId);
    const bBefore = ringTypes(ctxB).length;
    const aBefore = ringTypes(ctxA).length;

    // `standby` is harmless and panel-visible: it moves B’s own microphone gate.
    providers[1].emit('toolCall', { callId: 'tool-b', name: 'standby', args: { on: true } });
    await waitFor('B’s gate to move to standby', () => ctxB.call.micGate === 'standby');

    assert.equal(ctxA.call.micGate, 'open', 'A’s gate did not move');
    assert.ok(
      ringTypes(ctxB).slice(bBefore).includes('tool_call'),
      'B’s ring has the tool call',
    );
    assert.equal(
      ringTypes(ctxA).slice(aBefore).includes('tool_call'),
      false,
      'A’s ring has no record of B’s tool',
    );
    await waitFor('B to render the tool line', () => transcriptText(B.host).includes('[Tool]'));
    assert.equal(transcriptText(A.host).includes('[Tool]'), false, 'A’s transcript has no tool line');

    // Leave B out of standby for the rest of the file.
    const cleared = await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: B.panelId },
      body: { v: 2, action: 'standby', payload: { on: false } },
    });
    assert.equal(cleared.status, 200);
    await settle(4);
  });

  test('each window shows only its own usage and cost', async () => {
    const usageA = {
      inputTextTokens: 10,
      inputAudioTokens: 20,
      outputTextTokens: 5,
      outputAudioTokens: 20,
      totalTokens: 55,
      costUsd: 0.0123,
      durationMs: 1_000,
    };
    const usageB = {
      inputTextTokens: 30,
      inputAudioTokens: 40,
      outputTextTokens: 15,
      outputAudioTokens: 60,
      totalTokens: 145,
      costUsd: 0.0456,
      durationMs: 2_000,
    };

    providers[0].emit('usage', usageA);
    providers[1].emit('usage', usageB);
    await waitFor('A’s cost badge', () => panelState(A).cost === '0.0123');
    await waitFor('B’s cost badge', () => panelState(B).cost === '0.0456');

    assert.equal(ownContext(service, A.panelId).usage.totalTokens, 55);
    assert.equal(ownContext(service, B.panelId).usage.totalTokens, 145);

    // Only B’s provider reports again: A’s figure must not move.
    providers[1].emit('usage', { ...usageB, totalTokens: 999, costUsd: 0.0999 });
    await waitFor('B’s cost badge to update', () => panelState(B).cost === '0.0999');
    assert.equal(panelState(A).cost, '0.0123', 'A’s cost did not follow B’s provider');
  });

  test('a settings change from one window seeds the next call and rewrites no live adapter', async () => {
    const ctxA = ownContext(service, A.panelId);
    const ctxB = ownContext(service, B.panelId);
    const modelA = ctxA.config.model;
    const modelB = ctxB.config.model;
    const nextModel = 'gemini-2.5-flash-preview';

    const reply = await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: A.panelId },
      body: {
        v: 2,
        action: 'config',
        payload: { provider: 'gemini-live', model: nextModel, voice: ctxA.config.voice },
      },
    });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.body.appliedToLive, false, 'a Save never claims the live call changed');

    // The call keeps what it was started with; the adapters are not touched.
    assert.equal(ctxA.call.model, modelA, 'A’s live call keeps the model it started with');
    assert.equal(ctxA.config.model, modelA, 'A’s live snapshot is intact');
    assert.equal(ctxB.call.model, modelB);
    assert.equal(ctxB.config.model, modelB);
    assert.equal(providers[0].updates.length, 0, 'A’s adapter was not rewritten under the call');
    assert.equal(providers[1].updates.length, 0, 'B’s adapter heard nothing');

    assert.equal(service.server.panelConfig.model, nextModel, 'the seed for the next call moved');
  });

  test('B’s Stop changes only B’s call', async () => {
    const ctxA = ownContext(service, A.panelId);
    const ctxB = ownContext(service, B.panelId);
    const generationA = ctxA.call.generation;
    const interruptsA = ringTypes(ctxA).filter((type) => type === 'interrupted').length;
    const interruptsB = ringTypes(ctxB).filter((type) => type === 'interrupted').length;

    await press(B, 'btnStopAudio');
    await waitFor('B to record its Stop', () =>
      ringTypes(ctxB).filter((type) => type === 'interrupted').length > interruptsB,
    );
    await settle(6);

    assert.equal(ctxA.call.generation, generationA, 'A’s generation did not move');
    assert.equal(
      ringTypes(ctxA).filter((type) => type === 'interrupted').length,
      interruptsA,
      'A’s ring has no interrupt it did not ask for',
    );
    assert.equal(providers[1].interrupts.length, 1, 'B’s adapter heard the one Stop');
    assert.equal(providers[0].interrupts.length, 0, 'A’s adapter heard nothing');
    assert.equal(panelState(A).statusText, 'Connected');
    assert.equal(panelState(A).connectLabel, 'Hang up');
  });

  test('B’s Hang up ends only B’s call', async () => {
    const ctxA = ownContext(service, A.panelId);
    const cursorA = ctxA.cursor;
    const closedBefore = providers[1].closes.length;

    await pressHangUp(B);

    assert.equal(providers[1].closes.length, closedBefore + 1, 'B’s adapter closed once');
    assert.equal(providers[1].closes.at(-1), 'panel-disconnect');
    assert.equal(providers[0].closes.length, 0, 'A’s adapter was never closed');

    const ctxB = ownContext(service, B.panelId);
    assert.equal(ctxB.call.callId, null, 'B’s call is gone');
    assert.equal(ctxB.call.phase, 'closed');
    assert.equal(ctxA.call.callId, callA, 'A still owns its call');
    assert.equal(ctxA.call.phase, 'ready');
    assert.equal(ctxA.cursor, cursorA, 'B’s teardown wrote nothing into A’s ring');
    assert.equal(panelState(A).statusText, 'Connected');
    assert.equal(panelState(A).connectLabel, 'Hang up');

    // B keeps what was said before it hung up.
    assert.ok(transcriptText(B.host).includes('beta-line'), 'B’s transcript survived the hang-up');
  });

  test('a stale uplink naming B’s dead call reaches nothing', async () => {
    const aSent = providers[0].sentAudio.length;
    const stale = await service.request({
      method: 'POST',
      path: '/audio/input',
      query: { panel: B.panelId },
      body: {
        v: 2,
        callId: callB,
        seq: 5,
        sampleRate: 16_000,
        samples: 3_200,
        pcmBase64: pcm(3_200),
      },
    });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body?.code, 'NO_CALL');
    assert.equal(providers[0].sentAudio.length, aSent);
    assert.equal(panelState(A).statusText, 'Connected');
  });

  test('a stale provider event after B closed reaches nothing', async () => {
    const textA = transcriptText(A.host);
    // B’s adapter is closed; a late event must not resurrect its call or leak
    // into the neighbour. Nothing may throw, either.
    providers[1].emit('transcript', {
      role: 'assistant', text: 'ghost-line', turnId: 'ghost', final: true, timestamp: 3,
    });
    providers[1].emit('audio', { pcmBase64: pcm(240), sampleRate: 24_000, turnId: 'ghost' });
    await settle(10);

    assert.equal(transcriptText(A.host), textA, 'A’s transcript did not change');
    assert.equal(panelState(A).statusText, 'Connected');
    assert.equal(ownContext(service, B.panelId).call.phase, 'closed');
  });

  test('B reconnects as a new call, with the config the window saved since', async () => {
    const ctxA = ownContext(service, A.panelId);
    await pressCall(B);

    const ctxB = ownContext(service, B.panelId);
    assert.equal(providers.length, 3, 'the reconnect dialled a third adapter');
    assert.notEqual(ctxB.call.callId, callB, 'a reconnect is a new call, not the dead one');
    assert.notEqual(ctxB.call.callId, callA);
    assert.equal(ctxB.config.model, 'gemini-2.5-flash-preview', 'the new call took the current seed');
    assert.equal(ctxB.call.phase, 'ready');
    assert.equal(ctxA.call.callId, callA, 'A kept its call across B’s reconnect');
    assert.equal(ctxA.call.phase, 'ready');
  });

  test('a failed connect in B leaves A live and able to speak', async () => {
    const ctxA = ownContext(service, A.panelId);
    const originals = service.server.buildProvider;
    await pressHangUp(B);

    service.server.buildProvider = () => {
      const failing = fakeProvider();
      failing.connect = async () => {
        throw new Error('synthetic provider refusal');
      };
      providers.push(failing);
      return failing;
    };
    try {
      await press(B, 'btnConnect', 'Call');
      await waitFor('B to be told the call failed', () =>
        B.host.dom.element('connectLabel').textContent === 'Call'
        && B.host.dom.element('btnConnect').disabled === false);
      await settle(8);
    } finally {
      service.server.buildProvider = originals;
    }

    const ctxB = ownContext(service, B.panelId);
    assert.equal(ctxB.call.callId, null, 'B has no call after its failed connect');
    assert.equal(ctxB.call.phase, 'idle');
    assert.ok(ctxB.lastError, 'B holds its own failure, not A’s');
    assert.equal(panelState(B).connectLabel, 'Call');
    assert.equal(panelState(B).connectDisabled, false, 'B can retry without reloading');

    assert.equal(ctxA.call.callId, callA);
    assert.equal(ctxA.call.phase, 'ready');
    assert.equal(panelState(A).statusText, 'Connected');
    assert.equal(panelState(A).connectLabel, 'Hang up');
  });

  test('after everything B did, A still takes a new turn', async () => {
    const ctxA = ownContext(service, A.panelId);
    const buffersBefore = A.host.audio.buffers.length;

    providers[0].emit('transcript', {
      role: 'assistant', text: 'later-line', turnId: 'turn-later', final: true, timestamp: 4,
    });
    providers[0].emit('audio', { pcmBase64: pcm(240), sampleRate: 24_000, turnId: 'turn-later' });
    await waitFor('A to render the later turn', () => transcriptText(A.host).includes('later-line'));
    await waitFor('A to play the later turn', () => A.host.audio.buffers.length > buffersBefore);

    assert.equal(ctxA.call.callId, callA, 'A’s call survived A’s neighbour entirely');
    assert.equal(ctxA.call.phase, 'ready');
    assert.equal(providers[0].closes.length, 0);
    assert.equal(transcriptText(A.host).includes('ghost-line'), false);
    assert.equal(transcriptText(A.host).includes('beta-line'), false);
  });
});

describe('two windows on the same project are still two calls', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: both windows name one directory and open one call each', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_SHARED)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_SHARED)), label: 'B' };
    // Same project, two windows: each user chose Project. Ownership of news is
    // still per call, so the shared project makes the line ambiguous.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    assert.equal(providers.length, 2);
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('ownership is the window, not the directory', () => {
    const ctxA = ownContext(service, A.panelId);
    const ctxB = ownContext(service, B.panelId);
    assert.equal(ctxA.directory, PROJECT_SHARED);
    assert.equal(ctxB.directory, PROJECT_SHARED);
    assert.notEqual(ctxA.owner, ctxB.owner, 'two owners in one project');
    assert.notEqual(ctxA.call.callId, ctxB.call.callId);
    assert.notEqual(ctxA.provider, ctxB.provider, 'no shared adapter');
  });

  test('one window’s Stop echoes only its own call', async () => {
    const ctxA = ownContext(service, A.panelId);
    const ctxB = ownContext(service, B.panelId);
    const generationB = ctxB.call.generation;

    providers[0].emit('transcript', { role: 'assistant', turnId: 'only-A', text: 'A is speaking', final: false, timestamp: 6 });
    await waitFor('A to render the reply it can stop', () => transcriptText(A.host).includes('A is speaking'));
    await press(A, 'btnStopAudio');
    await waitFor('A’s named Stop', () => ctxA.events.some(e => e.event.type === 'interrupted' && e.event.turnId === 'only-A'));
    assert.equal(ctxA.call.generation, 1, 'a named Stop never raises a blind floor');
    await settle(6);

    assert.equal(ctxB.call.generation, generationB, 'the neighbour’s generation did not move');
    assert.equal(
      ringTypes(ctxB).filter((type) => type === 'interrupted').length,
      0,
      'the neighbour’s ring has no interrupt',
    );
  });

  test('hanging up one window leaves the other in the same project live', async () => {
    await pressHangUp(A);
    const ctxB = ownContext(service, B.panelId);
    assert.equal(ctxB.call.phase, 'ready');
    assert.equal(panelState(B).statusText, 'Connected');

    providers[1].emit('transcript', {
      role: 'assistant', text: 'same-project-line', turnId: 'turn-shared', final: true, timestamp: 5,
    });
    await waitFor('B to render after A hung up', () =>
      transcriptText(B.host).includes('same-project-line'));
    assert.equal(panelState(A).connectLabel, 'Call');
  });
});

describe('a window that closes ends only its own call, at once', () => {
  let service;
  let providers;
  let A;
  let B;
  let callB;

  test('setup: two live calls in two projects', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    callB = ownContext(service, B.panelId).call.callId;
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('pagehide asks for B’s own call by id and the service ends it before any sweep', async () => {
    const ctxA = ownContext(service, A.panelId);
    const aBefore = { callId: ctxA.call.callId, phase: ctxA.call.phase, closes: providers[0].closes.length };

    await B.host.dispose();

    // Best effort, but real: the closing window names the call it is ending, so
    // a late delivery can never end whatever that window starts next.
    const teardowns = service.requests.filter(
      (request) => request.body?.action === 'disconnect' && request.query?.panel === B.panelId,
    );
    assert.equal(teardowns.length, 1, 'the closing window asked for its own teardown');
    assert.equal(teardowns[0].body.payload.callId, callB, 'the request names the call, not whatever is current');

    await waitFor('B’s call to close', () => ownContext(service, B.panelId)?.call.phase === 'closed');
    assert.equal(providers[1].closes.at(-1), 'panel-disconnect', 'closed by B’s own teardown');
    assert.equal(ownContext(service, B.panelId).call.callId, null);

    assert.equal(ownContext(service, A.panelId).call.callId, aBefore.callId, 'A’s call is untouched');
    assert.equal(ownContext(service, A.panelId).call.phase, aBefore.phase);
    assert.equal(providers[0].closes.length, aBefore.closes, 'A’s adapter was never closed');
    assert.equal(panelState(A).statusText, 'Connected');

    providers[0].emit('transcript', {
      role: 'assistant', text: 'still-here', turnId: 'turn-after-close', final: true, timestamp: 7,
    });
    await waitFor('A to render after B closed', () => transcriptText(A.host).includes('still-here'));
  });
});

describe('a lost teardown is bounded, and a live window keeps its state', () => {
  let clock = 5_000_000;
  const now = () => clock;
  let service;
  let providers;
  let A;
  let B;
  let dropTeardown = false;

  test('setup: two live calls under an injectable clock', async () => {
    ({ service, providers } = await boot({ now }));
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    assert.equal(providers.length, 2);
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('pagehide whose request is lost leaves the call to the bound, which ends only that call', async () => {
    const ctxA = ownContext(service, A.panelId);
    // The renderer is gone before the host proxy can deliver the teardown. This
    // is the loss `pagehide` cannot cover, and the reason the bound exists.
    const realRequest = service.request.bind(service);
    service.request = async (options) => {
      if (dropTeardown && isDisconnectRequest(options)) throw new Error('renderer is gone');
      return realRequest(options);
    };
    dropTeardown = true;
    try {
      await B.host.dispose();
      await settle(6);
    } finally {
      dropTeardown = false;
      service.request = realRequest;
    }

    assert.equal(ownContext(service, B.panelId).call.phase, 'ready', 'nothing reached the service');

    // B never asks again. A keeps its downlink poll, exactly as a live window
    // does, so the clock runs past the bound only for B.
    clock += QUIET_PAST_ANY_BOUND;
    await service.request({
      method: 'GET',
      path: '/audio/events',
      query: { panel: A.panelId, wait: 'false', since: String(ctxA.cursor) },
    });
    service.server.sweepOrphans();
    await settle(6);

    const endedB = ownContext(service, B.panelId);
    assert.equal(endedB.call.callId, null, 'B’s call was ended');
    assert.equal(endedB.call.phase, 'closed', 'the context says `closed`, not that it never existed');
    assert.equal(endedB.provider, null, 'B’s adapter was released');
    assert.equal(providers[1].closes.at(-1), 'owner-unreachable', 'closed for the right reason');

    assert.equal(ownContext(service, A.panelId).call.callId, ctxA.call.callId, 'A’s call survived');
    assert.equal(ctxA.call.phase, 'ready');
    assert.equal(providers[0].closes.length, 0, 'A’s adapter was never closed');

    // A live window polls; a muted or standby one still polls. Neither is an
    // orphan, and neither may be ended for being quiet.
    for (let round = 0; round < 6; round += 1) {
      clock += POLL_EVERY;
      await service.request({
        method: 'GET',
        path: '/audio/events',
        query: { panel: A.panelId, wait: 'false', since: String(ctxA.cursor) },
      });
      service.server.sweepOrphans();
    }
    await settle(4);
    assert.equal(ownContext(service, A.panelId).call.phase, 'ready', 'polling call was not orphaned');
    assert.equal(providers[0].closes.length, 0);
    assert.equal(panelState(A).statusText, 'Connected');
  });

  test('a closed context waits for its window, then is released', async () => {
    // A window that ends its call deliberately stays present, and its closed
    // context is how it learns the call is over. Retaining it is required.
    await pressHangUp(A);
    const closed = ownContext(service, A.panelId);
    assert.equal(closed.call.phase, 'closed');

    clock += POLL_EVERY;
    await service.request({
      method: 'GET',
      path: '/audio/events',
      query: { panel: A.panelId, wait: 'false', since: String(closed.cursor) },
    });
    service.server.sweepOrphans();
    await settle(4);
    assert.ok(ownContext(service, A.panelId), 'a present window keeps its terminal state');
    assert.equal(ownContext(service, A.panelId).call.phase, 'closed', 'the terminal notification is intact');

    // The window is gone: no pagehide (already disconnected), no poll, no
    // request at all. The bound must not leave the context in memory forever.
    await A.host.dispose();
    clock += QUIET_PAST_ANY_BOUND;
    service.server.sweepOrphans();
    await settle(4);
    assert.equal(ownContext(service, A.panelId), null, 'a gone window’s context is released');
  });
});

describe('a late control names a dead call and reaches nothing', () => {
  let service;
  let providers;
  let A;
  let B;
  let deadCall;

  test('setup: two live calls, then A replaces its own', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    deadCall = ownContext(service, A.panelId).call.callId;
    await pressHangUp(A);
    await pressCall(A);
    assert.notEqual(ownContext(service, A.panelId).call.callId, deadCall);
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('disconnect, interrupt, mute, standby and text for the dead call are all refused', async () => {
    const ctxA = ownContext(service, A.panelId);
    const liveCall = ctxA.call.callId;
    const provider = ctxA.provider;
    const before = {
      generation: ctxA.call.generation,
      gate: ctxA.call.micGate,
      text: provider.sentText.length,
      closes: provider.closes.length,
      interrupts: provider.interrupts.length,
    };

    const stale = (action, payload) =>
      service.request({
        method: 'POST',
        path: '/control',
        query: { panel: A.panelId },
        body: { v: 2, action, payload: { ...payload, callId: deadCall } },
      });

    const cases = [
      ['disconnect', {}],
      ['interrupt', { reason: 'operator' }],
      ['mute', { muted: true }],
      ['standby', { on: true }],
      ['text', { text: 'stale words' }],
    ];
    for (const [action, payload] of cases) {
      const reply = await stale(action, payload);
      assert.equal(reply.status, 409, `${action}: ${reply.text}`);
      assert.equal(reply.body?.code, 'NO_CALL', `${action} names a call this window no longer has`);
    }

    const now = ownContext(service, A.panelId);
    assert.equal(now.call.callId, liveCall, 'the replacement call is still the one this window owns');
    assert.equal(now.call.phase, 'ready');
    assert.equal(now.call.generation, before.generation, 'no interrupt leaked into the new call');
    assert.equal(now.call.micGate, before.gate, 'no gate change leaked into the new call');
    assert.equal(provider.sentText.length, before.text, 'no text leaked into the new call');
    assert.equal(provider.closes.length, before.closes, 'the new adapter was not closed');
    assert.equal(provider.interrupts.length, before.interrupts);

    assert.equal(ownContext(service, B.panelId).call.phase, 'ready', 'B was not part of this at all');
  });
});

describe('settings saved during a call build the next adapter, not this one', () => {
  let service;
  let providers;
  let created;
  let A;
  let B;

  test('setup: two live calls', async () => {
    ({ service, providers, created } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('the saved model reaches A’s next call, and neither running call changes', async () => {
    const ctxA = ownContext(service, A.panelId);
    const ctxB = ownContext(service, B.panelId);
    const nextModel = 'gemini-2.5-flash-preview';

    const reply = await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: A.panelId },
      body: {
        v: 2,
        action: 'config',
        payload: { provider: 'gemini-live', model: nextModel, voice: ctxA.config.voice },
      },
    });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(reply.body.appliedToLive, false);

    await pressHangUp(A);
    await pressCall(A);

    assert.equal(created.at(-1).config.model, nextModel, 'the third adapter was built with the saved model');
    const nextA = ownContext(service, A.panelId);
    assert.equal(nextA.call.model, nextModel, 'the new call reports what it was built with');
    assert.equal(nextA.call.phase, 'ready');

    assert.equal(ownContext(service, B.panelId).call.model, ctxB.call.model, 'B’s running call never moved');
    assert.equal(providers[1].updates.length, 0, 'B’s adapter was never rewritten');
  });
});

describe('an announcement is spoken by the call that owns the session', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: two live calls, two sessions in two projects', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-alpha',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'alpha-notes' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'session-created', sessionTitle: 'beta-notes' },
    });
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('B’s failure is spoken into B, never into A — and the reverse', async () => {
    const aBefore = providers[0].sentText.length;
    const bBefore = providers[1].sentText.length;

    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'turn-failed', error: { message: 'synthetic explosion' } },
    });
    await waitFor('B to speak the failure', () => providers[1].sentText.length > bBefore);
    assert.match(providers[1].sentText.at(-1).text, /beta-notes/, 'B heard about its own project');
    assert.equal(providers[0].sentText.length, aBefore, 'A did not speak another project’s news');

    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-alpha',
      projectDirectory: PROJECT_A,
      content: { type: 'turn-failed', error: { message: 'alpha collapse' } },
    });
    await waitForWall('A to speak the failure', () => providers[0].sentText.length > aBefore);
    assert.match(providers[0].sentText.at(-1).text, /alpha-notes/);
    assert.equal(providers[1].sentText.length, bBefore + 1, 'B did not speak A’s news');
  });
});

describe('an ambiguous announcement is not guessed into a call', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: two calls in one project, one session in it', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_SHARED)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_SHARED)), label: 'B' };
    // Same project, two windows: each user chose Project. Ownership of news is
    // still per call, so the shared project makes the line ambiguous.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-shared',
      projectDirectory: PROJECT_SHARED,
      content: { type: 'session-created', sessionTitle: 'shared-notes' },
    });
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('two calls share the project, so neither is told the news', async () => {
    const aBefore = providers[0].sentText.length;
    const bBefore = providers[1].sentText.length;

    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-shared',
      projectDirectory: PROJECT_SHARED,
      content: { type: 'turn-failed', error: { message: 'shared explosion' } },
    });
    // The announcer retries a held line on its own clock; give a wrong delivery
    // every chance before asserting that neither call received it.
    await new Promise((resolve) => setTimeout(resolve, 1_200));

    assert.equal(providers[0].sentText.length, aBefore, 'A was not guessed into the line');
    assert.equal(providers[1].sentText.length, bBefore, 'B was not guessed into the line');
  });

  test('when one of the two ends, the held line reaches the call that is left', async () => {
    const aBefore = providers[0].sentText.length;
    const bBefore = providers[1].sentText.length;

    // The line is still queued: ambiguity held it, it did not lose it.
    await pressHangUp(B);

    await waitForWall('A to speak the held line', () => providers[0].sentText.length > aBefore);
    assert.match(providers[0].sentText.at(-1).text, /shared-notes/, 'the survivor heard it');
    assert.equal(providers[1].sentText.length, bBefore, 'the ended call never spoke it');
  });
});

describe('a read tool runs in the calling window’s project', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: two live calls, and two sessions with the *same* title in two projects', async () => {
    ({ service, providers } = await boot({
      sessions: {
        reply: (sessionId) => (sessionId === 's-alpha' ? 'alpha-only-reply' : 'beta-only-reply'),
      },
    }));
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    // The same name in both projects: only the calling call's own project can
    // say which session "notes" means.
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-alpha',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'notes' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'session-created', sessionTitle: 'notes' },
    });
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('each window reads the session in its own project, never the other’s', async () => {
    providers[0].emit('toolCall', { callId: 'read-a', name: 'read_reply', args: { session: 'notes' } });
    await waitFor('A’s read', () => providers[0].toolResults.length === 1);
    assert.match(JSON.stringify(providers[0].toolResults[0].output), /alpha-only-reply/);
    assert.equal(providers[1].toolResults.length, 0, 'B’s adapter read nothing');

    providers[1].emit('toolCall', { callId: 'read-b', name: 'read_reply', args: { session: 'notes' } });
    await waitFor('B’s read', () => providers[1].toolResults.length === 1);
    assert.match(JSON.stringify(providers[1].toolResults[0].output), /beta-only-reply/);
    assert.equal(providers[0].toolResults.length, 1, 'A’s adapter read nothing more');

    const reads = service.hostCalls
      .filter((call) => call.name === 'sessions.lastReply')
      .map((call) => call.payload.sessionId);
    assert.deepEqual(reads, ['s-alpha', 's-beta'], 'the host was asked for exactly the two owning reads');
  });
});

describe('one physical microphone is never silently shared', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: two frames attached, no calls yet', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('attaching opens no microphone and posts no uplink', () => {
    assert.equal(A.host.typesOf('microphone-open').length, 0);
    assert.equal(B.host.typesOf('microphone-open').length, 0);
    assert.equal(
      service.requests.filter((request) => request.path === '/audio/input').length,
      0,
      'no window captures before a call exists',
    );
  });

  test('Call in one window opens only that window’s microphone', async () => {
    await pressCall(A);
    assert.ok(A.host.typesOf('microphone-open').length >= 1, 'the calling window opened its own device');
    assert.equal(B.host.typesOf('microphone-open').length, 0, 'the other window did not');
    assert.equal(ownContext(service, B.panelId).call.callId, null);
  });

  test('focus is not consent: a focus event starts nothing', async () => {
    const bMic = B.host.typesOf('microphone-open').length;
    B.host.dispatch('focus');
    A.host.dispatch('focus');
    await settle(4);
    assert.equal(B.host.typesOf('microphone-open').length, bMic, 'no device opened on focus');
    assert.equal(ownContext(service, B.panelId).call.callId, null, 'no call started on focus');
    assert.equal(
      service.requests.filter((request) => request.query?.panel === B.panelId && request.body?.action === 'connect-confirmed').length,
      0,
      'focus never connects a call',
    );
  });
});


/**
 * A line that outlived the call it was queued for must not be handed to
 * whatever call is still open, if that call is a different project. Being the
 * only voice left is not ownership.
 */
describe('a held line does not fall into another project', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: B is busy in beta when beta’s failure is queued', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'session-created', sessionTitle: 'beta-notes' },
    });
    // A turn in flight: the announcer holds a line while the model is speaking.
    providers[1].emit('transcript', {
      role: 'assistant', text: 'still talking', turnId: 'turn-busy', final: false, timestamp: 3,
    });
    await waitFor('B to be marked as speaking', () => ownContext(service, B.panelId).assistantSpeaking === true);
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('B hangs up while beta’s failure is still queued, and A is never told', async () => {
    const aBefore = providers[0].sentText.length;
    const bBefore = providers[1].sentText.length;

    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'turn-failed', error: { message: 'synthetic explosion' } },
    });
    await settle(4);
    assert.equal(providers[1].sentText.length, bBefore, 'B was busy, so nothing was said yet');

    await pressHangUp(B);
    assert.equal(ownContext(service, B.panelId).call.phase, 'closed');

    // Several announcer polls: the line is re-routed on every one of them.
    await waitForWall('the announcer to give up on a wrong destination', () => false, 1_600).catch(
      () => undefined,
    );

    assert.equal(providers[0].sentText.length, aBefore, 'A, in alpha, was not told about beta');
    assert.equal(providers[1].sentText.length, bBefore, 'the closed call said nothing');
    assert.equal(ownContext(service, A.panelId).call.phase, 'ready', 'A is untouched');
  });
});

/**
 * `supervision.resolve` is narrowed by the call's scope: a name is only ever
 * answered from sessions that scope covers. A name that exists only elsewhere
 * is refused, not guessed — and that includes an exact id or a folder name,
 * because a locator identifies a session but never authorizes reaching it. Only
 * a `workspace` scope may select across projects.
 */
describe('a name outside the call’s scope is refused, even when it is qualified', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: two live calls, a session in each project, and one unowned session', async () => {
    ({ service, providers } = await boot({
      sessions: {
        // Four distinct answers: a wrong target names itself in the failure,
        // instead of looking like another session's reply.
        reply: (sessionId) =>
          sessionId === 's-beta'
            ? 'beta-only-reply'
            : sessionId === 's-alpha'
              ? 'alpha-only-reply'
              : sessionId === 's-local'
                ? 'local-title-reply'
                : 'unowned-reply',
      },
    }));
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-alpha',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'alpha-notes' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'session-created', sessionTitle: 'beta-notes' },
    });
    // Unowned: outside every project scope. A call may not reach it by name,
    // and its title cannot make another call's local title ambiguous.
    const loose = await sessionEventRequest(service, 'session-created', {
      sessionId: 's-loose',
      projectDirectory: null,
      content: { type: 'session-created', sessionTitle: 'notes' },
    });
    assert.equal(loose.status, 200, loose.text);
    const local = await sessionEventRequest(service, 'session-created', {
      sessionId: 's-local',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'notes' },
    });
    assert.equal(local.status, 200, local.text);
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  /** Reads already recorded, so one test cannot inherit another's host calls. */
  function readMark() {
    return service.hostCalls.filter((call) => call.name === 'sessions.lastReply').length;
  }
  function readsSince(mark) {
    return service.hostCalls
      .filter((call) => call.name === 'sessions.lastReply')
      .slice(mark)
      .map((call) => call.payload.sessionId);
  }

  test('A’s unqualified read of a beta title is refused, and beta is never asked', async () => {
    const mark = readMark();
    providers[0].emit('toolCall', { callId: 'read-foreign', name: 'read_reply', args: { session: 'beta-notes' } });
    await waitFor('A’s refused read', () => providers[0].toolResults.length === 1);

    assert.match(
      JSON.stringify(providers[0].toolResults[0].output),
      /cannot find a session called/i,
      'the caller is told the session is not here',
    );
    assert.deepEqual(readsSince(mark), [], 'nothing in beta was read');
    assert.equal(providers[1].toolResults.length, 0, 'B’s adapter saw nothing');
  });

  test('the worktree name identifies beta, but a project scope does not reach it', async () => {
    const mark = readMark();
    providers[0].emit('toolCall', { callId: 'read-qualified', name: 'read_reply', args: { session: 'beta' } });
    await waitFor('A’s refused worktree read', () => providers[0].toolResults.length === 2);

    assert.match(JSON.stringify(providers[0].toolResults[1].output), /cannot find a session called/i);
    assert.deepEqual(readsSince(mark), [], 'a locator identifies; it does not authorize');
    assert.equal(providers[1].toolResults.length, 0);
  });

  test('a local title resolves even when an unowned session shares it', async () => {
    const mark = readMark();
    providers[0].emit('toolCall', { callId: 'read-local', name: 'read_reply', args: { session: 'notes' } });
    await waitFor('A’s local read', () => providers[0].toolResults.length === 3);

    assert.match(JSON.stringify(providers[0].toolResults[2].output), /local-title-reply/);
    assert.deepEqual(readsSince(mark), ['s-local'], 'the unowned session is outside a project scope');
  });
});


/**
 * The news carries the project it was queued for. Archiving or deleting the
 * session while the line waits removes it from the roster; that must not turn
 * the line into "belongs to no project" and hand it to whichever call is left.
 * And the line that *does* belong to the surviving call must not wait behind
 * the held one.
 */
describe('a queued line keeps the project it was queued for', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: A in alpha, B in beta and speaking, so a beta line is held', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  /** Create a beta session, hold its line behind B's live turn, fail it. */
  async function queueBetaFailure(sessionId, title) {
    const adapter = providers.at(-1);
    await sessionEventRequest(service, 'session-created', {
      sessionId,
      projectDirectory: PROJECT_B,
      content: { type: 'session-created', sessionTitle: title },
    });
    adapter.emit('transcript', {
      role: 'assistant', text: 'still talking', turnId: `turn-${sessionId}`, final: false, timestamp: 3,
    });
    await waitFor('B to be marked as speaking', () =>
      ownContext(service, B.panelId).assistantSpeaking === true);
    await sessionEventRequest(service, 'turn-failed', {
      sessionId,
      projectDirectory: PROJECT_B,
      content: { type: 'turn-failed', error: { message: 'beta explosion' } },
    });
    await settle(4);
    return adapter;
  }

  test('archiving the session while its line waits does not hand it to A', async () => {
    const adapter = await queueBetaFailure('s-beta-archived', 'beta-archived');
    assert.equal(adapter.sentText.length, 0, 'B was busy, so nothing was said yet');

    const archived = await sessionEventRequest(service, 'session-archived', {
      sessionId: 's-beta-archived',
      projectDirectory: PROJECT_B,
      content: { type: 'session-archived' },
    });
    assert.equal(archived.status, 200, archived.text);

    await pressHangUp(B);
    // Several announcer polls while the only call left is in alpha.
    await waitForWall('the announcer to stop looking for a beta owner', () => false, 1_600).catch(
      () => undefined,
    );

    assert.equal(providers[0].sentText.length, 0, 'A in alpha never heard beta');
    assert.equal(adapter.sentText.length, 0, 'the closed call never spoke');
    assert.equal(ownContext(service, A.panelId).call.phase, 'ready', 'A is untouched');
  });

  let deleteAdapter;

  test('deleting the session is the same: no foreign delivery', async () => {
    await pressCall(B);
    deleteAdapter = await queueBetaFailure('s-beta-deleted', 'beta-deleted');
    assert.equal(deleteAdapter.sentText.length, 0, 'B was busy, so nothing was said yet');

    const deleted = await sessionEventRequest(service, 'session-deleted', {
      sessionId: 's-beta-deleted',
      projectDirectory: PROJECT_B,
      content: { type: 'session-deleted' },
    });
    assert.equal(deleted.status, 200, deleted.text);

    await pressHangUp(B);
    await waitForWall('the announcer to stop looking for a beta owner', () => false, 1_600).catch(
      () => undefined,
    );

    assert.equal(providers[0].sentText.length, 0, 'A in alpha never heard beta');
    assert.equal(deleteAdapter.sentText.length, 0, 'the closed call never spoke');
    assert.equal(ownContext(service, A.panelId).call.phase, 'ready');
  });

  test('alpha’s own failure still reaches A, past the held beta line', async () => {
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-alpha',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'alpha-notes' },
    });
    const before = providers[0].sentText.length;

    // The beta line is still queued: its call is gone and its project does not
    // match A. A held foreign line must not starve A's own news.
    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-alpha',
      projectDirectory: PROJECT_A,
      content: { type: 'turn-failed', error: { message: 'alpha collapse' } },
    });
    await waitForWall('A to speak its own failure', () => providers[0].sentText.length > before);

    assert.match(providers[0].sentText.at(-1).text, /alpha-notes/);
    assert.equal(
      providers[0].sentText.some((entry) => /beta/.test(entry.text)),
      false,
      'the held beta line was never spoken into A',
    );
  });
});


/**
 * A line the announcer must hold — one call's news while that call is speaking
 * — must not delay another call's line, and must not reorder its own project's
 * queue behind it.
 */
describe('a held line does not starve another project’s line', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: two live calls, B busy, alpha’s own sessions waiting', async () => {
    ({ service, providers } = await boot());
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'session-created', sessionTitle: 'beta-notes' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-alpha-one',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'alpha-one' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-alpha-two',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'alpha-two' },
    });
    // B's turn is in flight, so a beta line must wait for it. A is not busy.
    providers[1].emit('transcript', {
      role: 'assistant', text: 'still talking', turnId: 'turn-busy', final: false, timestamp: 3,
    });
    await waitFor('B to be marked as speaking', () =>
      ownContext(service, B.panelId).assistantSpeaking === true);
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('alpha’s lines are spoken, in order, while beta’s line is still held', async () => {
    // Beta first, then the two alpha lines, with the held beta line between
    // them in the queue. A must hear alpha-one, then alpha-two; B must hear
    // nothing, because it is still speaking and the beta line still waits.
    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'turn-failed', error: { message: 'beta explosion' } },
    });
    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-alpha-one',
      projectDirectory: PROJECT_A,
      content: { type: 'turn-failed', error: { message: 'first alpha failure' } },
    });
    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-alpha-two',
      projectDirectory: PROJECT_A,
      content: { type: 'turn-failed', error: { message: 'second alpha failure' } },
    });

    await waitForWall('A to hear both of its own failures', () =>
      providers[0].sentText.filter((entry) => /alpha-/.test(entry.text)).length === 2);

    const heard = providers[0].sentText
      .map((entry) => entry.text)
      .filter((text) => /alpha-/.test(text));
    assert.match(heard[0], /alpha-one/, 'the first alpha line was not overtaken');
    assert.match(heard[1], /alpha-two/, 'the second alpha line kept its order');
    assert.equal(
      providers[0].sentText.some((entry) => /beta/.test(entry.text)),
      false,
      'the held beta line was never spoken into A',
    );
    assert.equal(providers[1].sentText.length, 0, 'B, still speaking, was told nothing');
    assert.equal(ownContext(service, B.panelId).assistantSpeaking, true, 'B is still in its turn');
  });
});


/**
 * A session whose project the host never named has no owner this call may act
 * for. Its title is not a selector: a read, a message or a permission answer
 * must reach no host, while the call's own sessions keep working.
 */
describe('a session with no known project is not selectable by title', () => {
  let service;
  let providers;
  let A;

  test('setup: A in alpha, an unowned session, and one of A’s own', async () => {
    ({ service, providers } = await boot({
      sessions: {
        reply: (sessionId) => (sessionId === 's-alpha' ? 'alpha-only-reply' : 'unowned-reply'),
      },
    }));
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    await chooseScope(A, 'project');
    await pressCall(A);
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-loose',
      projectDirectory: null,
      content: { type: 'session-created', sessionTitle: 'unowned-notes' },
    });
    await sessionEventRequest(service, 'permission-asked', {
      sessionId: 's-loose',
      projectDirectory: null,
      permission: { requestId: 'perm-loose' },
      content: {
        type: 'permission-asked',
        action: 'run the test suite',
        resources: ['Bash'],
        message: null,
      },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-alpha',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'alpha-notes' },
    });
  });

  after(async () => {
    await A.host.dispose();
    await service.server.stop();
  });

  function hostCalls(name) {
    return service.hostCalls.filter((call) => call.name === name);
  }

  test('reading it by title dispatches nothing', async () => {
    providers[0].emit('toolCall', {
      callId: 'read-unowned', name: 'read_reply', args: { session: 'unowned-notes' },
    });
    await waitFor('A’s refused read', () => providers[0].toolResults.length === 1);

    assert.match(JSON.stringify(providers[0].toolResults[0].output), /cannot find a session called/i);
    assert.deepEqual(hostCalls('sessions.lastReply'), [], 'the host was never asked for it');
  });

  test('telling it by title dispatches nothing', async () => {
    providers[0].emit('toolCall', {
      callId: 'tell-unowned', name: 'tell', args: { session: 'unowned-notes', message: 'hello' },
    });
    await waitFor('A’s refused tell', () => providers[0].toolResults.length === 2);

    assert.match(JSON.stringify(providers[0].toolResults[1].output), /cannot find a session called/i);
    assert.deepEqual(hostCalls('sessions.send'), [], 'no message was sent');
  });

  test('allowing its permission by title dispatches nothing', async () => {
    providers[0].emit('toolCall', {
      callId: 'perm-unowned', name: 'permission', args: { session: 'unowned-notes', decision: 'allow' },
    });
    await waitFor('A’s refused permission', () => providers[0].toolResults.length === 3);

    assert.match(JSON.stringify(providers[0].toolResults[2].output), /cannot find a session called/i);
    assert.deepEqual(hostCalls('sessions.answerPermission'), [], 'no permission was answered');
  });

  test('a valid local action still dispatches', async () => {
    providers[0].emit('toolCall', {
      callId: 'tell-alpha', name: 'tell', args: { session: 'alpha-notes', message: 'run the tests' },
    });
    await waitFor('A’s own tell', () => providers[0].toolResults.length === 4);

    assert.match(JSON.stringify(providers[0].toolResults[3].output), /Sent to/);
    const sent = hostCalls('sessions.send');
    assert.equal(sent.length, 1, 'exactly one message left the service');
    assert.equal(sent[0].payload.sessionId, 's-alpha');
  });
});


/**
 * A worktree name is a locator, not an authorization. In a project scope, a
 * name that only matches another project is refused even when said exactly;
 * the call's own session whose title contains the word is what resolves.
 */
describe('a worktree name never widens the scope it is said in', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: local “beta report” in alpha, the beta worktree in beta', async () => {
    ({ service, providers } = await boot({
      sessions: {
        reply: (sessionId) =>
          sessionId === 's-beta' ? 'beta-only-reply' : sessionId === 's-local' ? 'local-substring-reply' : 'other',
      },
    }));
    A = { ...(await openWindow(service, PROJECT_A)), label: 'A' };
    B = { ...(await openWindow(service, PROJECT_B)), label: 'B' };
    // Each window's user picks Project: these cases are about a call's own
    // project, and widening is a visible action, never a fixture default.
    await chooseScope(A, 'project');
    await chooseScope(B, 'project');
    await pressCall(A);
    await pressCall(B);
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-local',
      projectDirectory: PROJECT_A,
      content: { type: 'session-created', sessionTitle: 'beta report' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-beta',
      projectDirectory: PROJECT_B,
      content: { type: 'session-created', sessionTitle: 'beta-notes' },
    });
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });

  test('“beta” stays inside alpha: the local title answers, beta is not read', async () => {
    providers[0].emit('toolCall', { callId: 'read-worktree', name: 'read_reply', args: { session: 'beta' } });
    await waitFor('A’s local read', () => providers[0].toolResults.length === 1);

    assert.match(JSON.stringify(providers[0].toolResults[0].output), /local-substring-reply/);
    const reads = service.hostCalls
      .filter((call) => call.name === 'sessions.lastReply')
      .map((call) => call.payload.sessionId);
    assert.deepEqual(reads, ['s-local'], 'beta is outside this call’s project scope');
  });

  test('the local title still resolves when it is said in full', async () => {
    providers[0].emit('toolCall', {
      callId: 'read-local', name: 'read_reply', args: { session: 'beta report' },
    });
    await waitFor('A’s local read', () => providers[0].toolResults.length === 2);

    assert.match(JSON.stringify(providers[0].toolResults[1].output), /local-substring-reply/);
  });
});


/**
 * Two different projects whose folders share a name. A project scope reaches
 * only its own one, so the folder name is unambiguous *there*: the other
 * project's session is never a candidate, and no ambiguity is invented from a
 * session this call cannot see.
 */
describe('a same-named folder in another project is out of scope', () => {
  let service;
  let providers;
  let A;

  test('setup: a call in gamma with a session in gamma and one in another gamma', async () => {
    ({ service, providers } = await boot({
      sessions: { reply: (sessionId) => `${sessionId}-reply` },
    }));
    A = { ...(await openWindow(service, '/workspace/code/gamma')), label: 'A' };
    await chooseScope(A, 'project');
    await pressCall(A);
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-here',
      projectDirectory: '/workspace/code/gamma',
      content: { type: 'session-created', sessionTitle: 'here-notes' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-elsewhere',
      projectDirectory: '/workspace/code/other/gamma',
      content: { type: 'session-created', sessionTitle: 'elsewhere-notes' },
    });
  });

  after(async () => {
    await A.host.dispose();
    await service.server.stop();
  });

  test('the folder resolves to the call’s own project, and the other gamma is never read', async () => {
    providers[0].emit('toolCall', { callId: 'read-collision', name: 'read_reply', args: { session: 'gamma' } });
    await waitFor('A’s local folder read', () => providers[0].toolResults.length === 1);

    assert.match(JSON.stringify(providers[0].toolResults[0].output), /s-here-reply/);
    assert.deepEqual(
      service.hostCalls
        .filter((call) => call.name === 'sessions.lastReply')
        .map((call) => call.payload.sessionId),
      ['s-here'],
      'the other project’s same-named folder is outside the scope',
    );
  });
});


/**
 * One controller window, built the way the shipped panel builds it: the real
 * `CallSession`, a fake device, a fake view. Two of these can be pointed at one
 * capture context, which is how a single physical input looks from the frame
 * layer — the host captures, and both frames are fed the same source.
 */
async function startController(service, { panelId, directory, capture }) {
  const view = makeView();
  const playback = makePlayback();
  const microphone = makeMicHandle();
  const api = new PanelApi(service.transport({}));
  const session = new CallSession({
    api,
    view,
    openMicrophone: async () => microphone.handle,
    storage: { get: async () => undefined, set: async () => {} },
    openSession: async () => {},
    createCaptureContext: () => capture.context,
    createPlaybackContext: () => playback.context,
    panelId,
    pollTimeoutMs: 1,
    pollBackoffMs: 1,
    statusIntervalMs: 3_600_000,
    retryDelaysMs: [2_000, 4_000, 8_000],
    interruptRetryMs: 1,
  });
  await session.start(directory);
  await session.connect();
  return { session, view, microphone };
}

/** Ten capture frames from one device. */
async function feed(capture, frames = 10) {
  for (let i = 0; i < frames; i += 1) {
    capture.frame(new Float32Array(4_096).fill(0.002));
    await tick(1);
  }
  await settle(8);
}

/**
 * One physical input, two frames. `microphone-open` carries no device identity
 * (the SDK's own note: the host captures and posts samples), so the service
 * cannot tell one input from two. The safe default is that the second call
 * starts muted and says why; unmuting is the person's explicit choice. This
 * proves which adapter receives frames. It does not prove what a physical
 * device does — that needs a real host, and is reported as unverified.
 */
describe('one microphone source, two calls', () => {
  let service;
  let providers;
  let device;
  let A;
  let B;

  test('setup: two live calls on one device; the second is live but not capturing', async () => {
    ({ service, providers } = await boot());
    device = makeCapture(48_000);
    A = await startController(service, { panelId: 'panel-device-a', directory: PROJECT_A, capture: device });
    B = await startController(service, { panelId: 'panel-device-b', directory: PROJECT_B, capture: device });

    assert.equal(providers.length, 2, 'two calls, two adapters');
    assert.equal(A.session.isConnected, true, 'A is live');
    assert.equal(B.session.isConnected, true, 'B is live');
    assert.equal(ownContext(service, 'panel-device-a').call.micGate, 'open');
    assert.equal(ownContext(service, 'panel-device-b').call.micGate, 'muted');
    assert.equal(B.view.micGate, 'muted', 'the panel renders the held gate');
    assert.deepEqual(
      B.view.notices.map((entry) => entry.text),
      [PANEL_COPY.microphoneShared],
      'B is told once why its microphone is held',
    );
    assert.notEqual(
      ownContext(service, 'panel-device-a').call.callId,
      ownContext(service, 'panel-device-b').call.callId,
      'two distinct calls, two distinct projects',
    );
  });

  after(async () => {
    A.session.dispose();
    B.session.dispose();
    await service.server.stop();
  });

  test('before the choice, only A’s adapter receives the device', async () => {
    await feed(device);

    assert.ok(providers[0].sentAudio.length > 0, 'A’s adapter received the device');
    assert.equal(providers[1].sentAudio.length, 0, 'B’s adapter never saw the same samples');
    assert.equal(ownContext(service, 'panel-device-b').call.phase, 'ready', 'B’s call is live, not ended');
    assert.equal(B.view.micGate, 'muted', 'B’s capture stayed held');
  });

  test('the service itself refuses a raw uplink into a held call', async () => {
    // The panel's gate is a courtesy: a frame that skipped it, or a stale one
    // still posting, must not reach a second project. This posts directly to
    // `/audio/input`, so no panel-side filtering runs.
    const ctx = ownContext(service, 'panel-device-b');
    const before = providers[1].sentAudio.length;
    const reply = await service.request({
      method: 'POST',
      path: '/audio/input',
      query: { panel: 'panel-device-b' },
      body: {
        v: 2,
        callId: ctx.call.callId,
        seq: 0,
        sampleRate: 16_000,
        samples: 3_200,
        pcmBase64: pcm(3_200),
      },
    });

    assert.equal(reply.status, 200, 'a refusal is a 200 with accepted:false, not an error');
    assert.equal(reply.body.accepted, false, 'the service refused the chunk');
    assert.equal(reply.body.reason, 'not-ready', 'the reason names the gate, not silence');
    assert.equal(reply.body.forwarded, false, 'nothing was forwarded');
    assert.equal(providers[1].sentAudio.length, before, 'no samples reached the held adapter');
    assert.equal(ownContext(service, 'panel-device-b').call.micGate, 'muted', 'the gate did not move');
  });

  test('the explicit Unmute puts B on the device, with no second, duplicate warning', async () => {
    // The same controller call the rendered Unmute button makes. The panel
    // already carried the sentence when the call was created; repeating it on
    // the press would be noise, not information.
    await B.session.setMuted(false);
    await waitFor('B’s gate to open', () => ownContext(service, 'panel-device-b').call.micGate === 'open');
    await settle(8);

    assert.deepEqual(
      B.view.notices.map((entry) => entry.text),
      [PANEL_COPY.microphoneShared],
      'the held-call line is the only warning B received',
    );

    const aBefore = providers[0].sentAudio.length;
    await feed(device);

    assert.ok(providers[1].sentAudio.length > 0, 'B’s adapter now receives the device');
    assert.ok(providers[0].sentAudio.length > aBefore, 'A’s adapter keeps receiving');
    assert.equal(ownContext(service, 'panel-device-a').call.phase, 'ready', 'A is untouched');
    assert.equal(ownContext(service, 'panel-device-b').call.phase, 'ready', 'B is untouched');
  });

  test('a later Unmute is announced by the service, because no line warned about it', async () => {
    // A person who muted and comes back to the microphone has not necessarily
    // seen anything since; the service says what an open gate means now.
    await B.session.setMuted(true);
    await waitFor('B’s gate to close', () => ownContext(service, 'panel-device-b').call.micGate === 'muted');
    await B.session.setMuted(false);
    await waitFor('B’s gate to reopen', () => ownContext(service, 'panel-device-b').call.micGate === 'open');
    await waitFor('B to be told the input is shared', () =>
      B.view.notices.some((entry) => entry.text === 'Another call has its microphone on. A shared input reaches both calls.'));

    const aBefore = providers[0].sentAudio.length;
    const bBefore = providers[1].sentAudio.length;
    await feed(device);

    assert.ok(providers[0].sentAudio.length > aBefore, 'A’s adapter still receives the device');
    assert.ok(providers[1].sentAudio.length > bBefore, 'B’s adapter still receives the device');
  });

  test('hanging up B releases the device and leaves A receiving', async () => {
    // Hang up posts the tail once (§7.6), so the count to hold is the one after
    // the close, not before it.
    await B.session.disconnect();
    const bClosed = providers[1].sentAudio.length;
    const aBefore = providers[0].sentAudio.length;

    await feed(device);

    assert.equal(providers[1].sentAudio.length, bClosed, 'nothing more reached B’s closed adapter');
    assert.ok(providers[0].sentAudio.length > aBefore, 'A keeps capturing and forwarding');
    assert.equal(ownContext(service, 'panel-device-a').call.phase, 'ready');
  });
});

/**
 * Two windows, two different devices. The service cannot know they are
 * different, so the second call still starts muted (one Unmute, no ended call);
 * routing afterwards is what must stay independent: each device reaches only
 * the adapter of the call that opened it.
 */
describe('two microphone sources, two calls', () => {
  let service;
  let providers;
  let deviceA;
  let deviceB;
  let A;
  let B;

  test('setup: two devices, and each call starts on its own', async () => {
    ({ service, providers } = await boot());
    deviceA = makeCapture(48_000);
    deviceB = makeCapture(44_100);
    A = await startController(service, { panelId: 'panel-two-dev-a', directory: PROJECT_A, capture: deviceA });
    B = await startController(service, { panelId: 'panel-two-dev-b', directory: PROJECT_B, capture: deviceB });
    await B.session.setMuted(false);
    await waitFor('B’s gate to open', () => ownContext(service, 'panel-two-dev-b').call.micGate === 'open');
  });

  after(async () => {
    A.session.dispose();
    B.session.dispose();
    await service.server.stop();
  });

  test('device A reaches only A’s adapter, device B only B’s', async () => {
    await feed(deviceA);
    assert.ok(providers[0].sentAudio.length > 0, 'A heard its own device');
    assert.equal(providers[1].sentAudio.length, 0, 'B did not hear A’s device');

    const bBefore = providers[1].sentAudio.length;
    await feed(deviceB);
    assert.ok(providers[1].sentAudio.length > bBefore, 'B heard its own device');
    assert.equal(providers[1].sentAudio.length > 0, true);
  });
});
