/**
 * Acceptance tests for the 14:42 tool repair.
 *
 * Source base: `50a54c9`, with the final audio changes on top. The installed
 * build is `f00e875`, and that is what the `red` cases are written against: on
 * it the no-name read does not exist, a show that ran is reported as "did not
 * move", and an earlier call's panel action can open a session in its
 * replacement. The `guard` cases pass on the installed build and must keep
 * passing. The mixed-pair cases run the pinned `f00e875` panels and service,
 * and the matching pair runs this build on both sides.
 *
 * Hands-free navigation is preserved: no case here expects a new click or any
 * other confirming interaction. The repair is read-only orientation, a truthful
 * outcome for a move that already happened, and a per-call boundary that a
 * panel cannot carry into the next call.
 *
 * Synthetic only: fake host, fake provider, fake devices. No network, no real
 * session content, no provider call.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadPanelBundle } from './helpers/load-panel.js';
import { loadServerModule } from './helpers/build-service-server.js';
import {
  bootService,
  fakeProvider,
  makeCapture,
  makeMicHandle,
  makePlayback,
  makeView,
  sessionEvent,
  tick,
} from './helpers/inprocess.js';

const { CallSession, PanelApi, ApiError } = await loadPanelBundle();
const { supervision } = await loadServerModule();

const settle = (turns = 8) => tick(turns);

const PROJECT = '/workspace/code/demo';
const OTHER = '/workspace/code/other';
const A = { id: 's-alpha-status', title: 'status-notes' };
const B = { id: 's-beta-switch', title: 'switch-notes' };
const C = { id: 's-alpha-alt', title: 'alt-notes' };

async function waitFor(description, predicate, turns = 400) {
  for (let turn = 0; turn < turns; turn += 1) {
    if (predicate()) return;
    await tick(1);
  }
  throw new Error(`timed out waiting for ${description}`);
}

function sessionEventRequest(service, type, options) {
  return service.request({
    method: 'POST',
    path: '/session-events',
    body: sessionEvent(type, options),
  });
}

function ownContext(service, panelId) {
  return service.server.byOwner.get(panelId) ?? null;
}

function resultsFor(provider, callId) {
  return provider.toolResults.filter((entry) => entry.callId === callId);
}

function startController(service, { panelId, directory, sessionId, openSession }) {
  const view = makeView();
  const capture = makeCapture(48_000);
  const playback = makePlayback();
  const microphone = makeMicHandle();
  const api = new PanelApi(service.transport({}));
  const session = new CallSession({
    api,
    view,
    openMicrophone: async () => microphone.handle,
    storage: { get: async () => undefined, set: async () => {} },
    openSession,
    createCaptureContext: () => capture.context,
    createPlaybackContext: () => playback.context,
    panelId,
    pollTimeoutMs: 1,
    pollBackoffMs: 1,
    statusIntervalMs: 3_600_000,
    retryDelaysMs: [2_000, 4_000, 8_000],
    interruptRetryMs: 1,
  });
  return { session, view, api };
}

/** One controller on a real service; optional roster events. */
async function boot({ panelId, sessionId = A.id, directory = PROJECT, roster = [], openSession }) {
  // The roster is one module singleton per process, and `node --test` runs this
  // file's cases one after another in it. Each case states its own roster, so
  // the service under test starts empty; otherwise an earlier case's turn
  // answer would stand in for a cold cache and hide the host read.
  supervision.clear();
  const provider = fakeProvider();
  const service = await bootService({ provider });
  for (const entry of roster) {
    await sessionEventRequest(service, 'session-created', {
      sessionId: entry.id,
      projectDirectory: entry.directory ?? PROJECT,
      content: { type: 'session-created', sessionTitle: entry.title },
    });
  }
  const opens = [];
  const controller = startController(service, {
    panelId,
    directory,
    sessionId,
    openSession:
      openSession ??
      (async (id) => {
        opens.push(id);
      }),
  });
  await controller.session.start({ directory, sessionId, sessionTitle: A.title });
  await settle(6);
  await controller.session.connect();
  await settle(8);
  return { service, provider, ...controller, opens };
}

function stop(t, session, service) {
  t.after(async () => {
    try {
      session.dispose();
    } catch {
      /* already gone */
    }
    try {
      await Promise.race([
        service.server.stop(),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    } catch {
      /* stopping twice is safe */
    }
  });
}

// ---------------------------------------------------------------------------
// Read-only orientation: `read_reply` with no session name.
// ---------------------------------------------------------------------------

describe('read_reply without a session name is a scoped read', () => {
  test('red: reports the attached session label and status, and moves no screen', async (t) => {
    const frame = await boot({ panelId: 'p-orient', roster: [A, B] });
    stop(t, frame.session, frame.service);

    const before = ownContext(frame.service, 'p-orient').scope;
    frame.provider.emit('toolCall', { callId: 'c-read', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-read').length > 0);
    const [answer] = resultsFor(frame.provider, 'c-read');

    assert.equal(answer.output.ok, true, `expected a read, got: ${answer.output.say}`);
    assert.match(answer.output.say, /status-notes/, 'the attached session is named by its title');
    assert.match(answer.output.say, /not running a turn|working|waiting/i, 'current status is reported');
    assert.deepEqual(ownContext(frame.service, 'p-orient').scope, before, 'a read never changes the boundary');
    assert.equal(frame.opens.length, 0, 'a read never opens a session');
  });

  test('red: a cold roster asks the host about the confirmed session id', async (t) => {
    const frame = await boot({ panelId: 'p-cold', sessionId: 's-cold-101' });
    stop(t, frame.session, frame.service);

    const asked = { status: [], lastReply: [] };
    frame.service.host.sessions.status = async (sessionId) => {
      asked.status.push(sessionId);
      return { status: 'waiting' };
    };
    frame.service.host.sessions.lastReply = async (sessionId) => {
      asked.lastReply.push(sessionId);
      return { reply: null };
    };

    frame.provider.emit('toolCall', { callId: 'c-cold', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-cold').length > 0);
    const [answer] = resultsFor(frame.provider, 'c-cold');

    assert.equal(answer.output.ok, true, `expected a read, got: ${answer.output.say}`);
    assert.deepEqual(asked.status, ['s-cold-101'], 'the read asked the host about the confirmed id');
    assert.deepEqual(asked.lastReply, ['s-cold-101'], 'the read asked for that id’s last reply');
    assert.match(answer.output.say, /waiting/i, 'the host status is spoken');
    assert.equal(frame.opens.length, 0, 'no navigation');
  });

  test('red: no answer available is distinct from “no sessions”', async (t) => {
    const frame = await boot({ panelId: 'p-cold-empty', sessionId: 's-cold-102' });
    stop(t, frame.session, frame.service);

    frame.service.host.sessions.status = async () => ({ status: 'idle' });
    frame.service.host.sessions.lastReply = async () => ({ reply: null });

    frame.provider.emit('toolCall', { callId: 'c-cold-empty', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-cold-empty').length > 0);
    const say = resultsFor(frame.provider, 'c-cold-empty')[0].output.say;

    assert.match(say, /do not have an answer from/i);
    assert.doesNotMatch(say, /has not answered|hasn’t answered|hasn't answered/i, 'absence is not proof it never answered');
    assert.doesNotMatch(say, /no sessions?|nothing to read|no session is open/i);
  });

  test('red: status and the last answer are not conflated', async (t) => {
    const frame = await boot({ panelId: 'p-mixed', roster: [A] });
    stop(t, frame.session, frame.service);

    await sessionEventRequest(frame.service, 'turn-finished', {
      sessionId: A.id,
      projectDirectory: PROJECT,
      content: { type: 'turn-finished', reply: 'The tests pass.' },
    });
    await sessionEventRequest(frame.service, 'turn-started', {
      sessionId: A.id,
      projectDirectory: PROJECT,
    });

    frame.provider.emit('toolCall', { callId: 'c-mixed', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-mixed').length > 0);
    const say = resultsFor(frame.provider, 'c-mixed')[0].output.say;

    assert.match(say, /last (answer|reply)/i, 'the old reply is labelled as the last one');
    assert.match(say, /not running a turn|working|waiting/i, 'current status is also present');
    assert.match(say, /\d{1,2}:\d{2}/, 'the reply carries the event time the roster recorded');
  });

  test('red: two windows on a cold roster each read only their own session', async (t) => {
    // One provider per call, as the service builds one per call: two windows
    // are two calls, and each tool event belongs to the call that raised it.
    const providers = [];
    const service = await bootService({
      createProvider: () => {
        const provider = fakeProvider();
        providers.push(provider);
        return provider;
      },
    });
    const replies = {
      's-win-201': 'Alpha window answer.',
      's-win-202': 'Beta window answer.',
    };
    service.host.sessions.status = async () => ({ status: 'idle' });
    service.host.sessions.lastReply = async (sessionId) => ({ reply: replies[sessionId] ?? null });

    const one = startController(service, {
      panelId: 'p-win-a',
      directory: PROJECT,
      sessionId: 's-win-201',
      openSession: async () => {},
    });
    const two = startController(service, {
      panelId: 'p-win-b',
      directory: OTHER,
      sessionId: 's-win-202',
      openSession: async () => {},
    });
    await one.session.start({ directory: PROJECT, sessionId: 's-win-201', sessionTitle: A.title });
    await two.session.start({ directory: OTHER, sessionId: 's-win-202', sessionTitle: B.title });
    await settle(6);
    await one.session.connect();
    await settle(6);
    await two.session.connect();
    await settle(8);
    t.after(async () => {
      one.session.dispose();
      two.session.dispose();
      await Promise.race([
        service.server.stop(),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    });

    await waitFor('two calls', () => providers.length === 2);
    const [providerA, providerB] = providers;
    providerA.emit('toolCall', { callId: 'c-win-a', name: 'read_reply', args: {} });
    providerB.emit('toolCall', { callId: 'c-win-b', name: 'read_reply', args: {} });
    await waitFor(
      'two answers',
      () =>
        resultsFor(providerA, 'c-win-a').length > 0 && resultsFor(providerB, 'c-win-b').length > 0,
    );

    const sayA = resultsFor(providerA, 'c-win-a')[0].output.say;
    const sayB = resultsFor(providerB, 'c-win-b')[0].output.say;

    assert.match(sayA, /Alpha window answer\./);
    assert.doesNotMatch(sayA, /Beta window answer\./);
    assert.match(sayB, /Beta window answer\./);
    assert.doesNotMatch(sayB, /Alpha window answer\./);
  });

  test('red: a read held across a boundary change exposes nothing', async (t) => {
    const frame = await boot({ panelId: 'p-late-read', sessionId: 's-late-301', roster: [B] });
    stop(t, frame.session, frame.service);

    let release;
    let held = false;
    frame.service.host.sessions.status = async () => ({ status: 'idle' });
    frame.service.host.sessions.lastReply = async () => {
      held = true;
      await new Promise((resolve) => {
        release = resolve;
      });
      return { reply: 'Alpha secret answer.' };
    };

    frame.provider.emit('toolCall', { callId: 'c-late-read', name: 'read_reply', args: {} });
    await waitFor(
      'the read to reach the host',
      () => held || resultsFor(frame.provider, 'c-late-read').length > 0,
    );
    const early = resultsFor(frame.provider, 'c-late-read');
    assert.equal(
      early.length,
      0,
      `the read must reach the host before it can be held; got: ${early[0]?.output.say ?? ''}`,
    );
    await frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: B.id,
      sessionTitle: B.title,
    });
    await settle(10);
    release();
    await settle(60);

    const answers = resultsFor(frame.provider, 'c-late-read');
    assert.equal(answers.length, 1, 'one answer for the call');
    assert.doesNotMatch(answers[0].output.say, /Alpha secret answer\./, 'no content from the old boundary');
    assert.doesNotMatch(JSON.stringify(answers[0].output.data ?? {}), /Alpha secret answer\./);
  });

  test('red: an unavailable target is reported as unread, not as no sessions', async (t) => {
    const frame = await boot({ panelId: 'p-unavailable', sessionId: 's-gone-401' });
    stop(t, frame.session, frame.service);

    frame.service.host.sessions.status = async () => {
      throw new Error('host refused');
    };
    frame.service.host.sessions.lastReply = async () => ({ reply: null });

    frame.provider.emit('toolCall', { callId: 'c-unavailable', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-unavailable').length > 0);
    const answer = resultsFor(frame.provider, 'c-unavailable')[0].output;

    assert.equal(answer.ok, false);
    assert.doesNotMatch(answer.say, /no sessions?/i);
    assert.match(answer.say, /could not read|unavailable|not able to read/i);
  });

  test('red: a long reply is clipped and flagged, never delivered whole', async (t) => {
    const frame = await boot({ panelId: 'p-long', sessionId: 's-long-501' });
    stop(t, frame.session, frame.service);

    const long = 'x'.repeat(900);
    frame.service.host.sessions.status = async () => ({ status: 'idle' });
    frame.service.host.sessions.lastReply = async () => ({ reply: long });

    frame.provider.emit('toolCall', { callId: 'c-long', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-long').length > 0);
    const answer = resultsFor(frame.provider, 'c-long')[0].output;

    assert.equal(answer.ok, true);
    assert.ok(answer.say.length <= 400, `say was ${answer.say.length} chars`);
    assert.equal(answer.data?.truncated, true, 'the truncation is admitted');
    assert.doesNotMatch(JSON.stringify(answer.data ?? {}), new RegExp('x{500}'), 'no full contents in data');
  });

  test('guard: with no name under project scope, no neighbour and no count is spoken', async (t) => {
    const frame = await boot({ panelId: 'p-project-read', roster: [A, B, C] });
    stop(t, frame.session, frame.service);
    await frame.session.setScopeMode('project');
    await settle(10);

    frame.provider.emit('toolCall', { callId: 'c-project-read', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-project-read').length > 0);
    const say = resultsFor(frame.provider, 'c-project-read')[0].output.say;

    for (const entry of [A, B, C]) assert.doesNotMatch(say, new RegExp(entry.title));
    assert.doesNotMatch(say, /\b\d+\b/, 'no count is spoken');
    assert.equal(frame.opens.length, 0);
  });

  test('guard: a named read still returns that session’s reply and opens nothing', async (t) => {
    const frame = await boot({ panelId: 'p-named-read', roster: [A, B] });
    stop(t, frame.session, frame.service);

    frame.service.host.sessions.lastReply = async (sessionId) => ({
      reply: sessionId === A.id ? 'Named alpha reply.' : 'Named beta reply.',
    });

    frame.provider.emit('toolCall', { callId: 'c-named', name: 'read_reply', args: { session: A.title } });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-named').length > 0);
    const [answer] = resultsFor(frame.provider, 'c-named');

    assert.equal(answer.output.ok, true);
    assert.match(answer.output.say, /Named alpha reply\./);
    assert.equal(frame.opens.length, 0);
  });

  test('guard: a read approves no pending permission', async (t) => {
    const frame = await boot({ panelId: 'p-perm', roster: [A] });
    stop(t, frame.session, frame.service);

    let answered = 0;
    frame.service.host.sessions.answerPermission = async () => {
      answered += 1;
      return { answered: true };
    };

    await sessionEventRequest(frame.service, 'permission-asked', {
      sessionId: A.id,
      projectDirectory: PROJECT,
      permission: { requestId: 'perm-1', title: 'Run tests', detail: 'synthetic' },
    });
    frame.provider.emit('toolCall', { callId: 'c-perm-read', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-perm-read').length > 0);
    await frame.session.setScopeMode('workspace');
    await settle(10);

    assert.equal(answered, 0, 'a read or scope change answered a permission');
  });
});

// ---------------------------------------------------------------------------
// A show that ran reports what happened; no new interaction is introduced.
// ---------------------------------------------------------------------------

describe('show stays hands-free and reports the truth', () => {
  test('guard: a named show moves the screen with no extra interaction', async (t) => {
    const frame = await boot({ panelId: 'p-hands-free', roster: [A] });
    stop(t, frame.session, frame.service);

    frame.provider.emit('toolCall', { callId: 'c-hands-free', name: 'show', args: { session: A.title } });
    await waitFor('the move', () => frame.opens.length === 1);
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-hands-free').length > 0);

    assert.deepEqual(frame.opens, [A.id]);
    assert.match(resultsFor(frame.provider, 'c-hands-free')[0].output.say, /Moved to "status-notes"\./);
  });

  test('red: a show that ran is never reported as “did not move”', async (t) => {
    let releaseOpen;
    const frame = await boot({
      panelId: 'p-ran',
      roster: [A, B],
      openSession: (id) =>
        new Promise((resolve) => {
          frame.opens.push(id);
          releaseOpen = resolve;
        }),
    });
    stop(t, frame.session, frame.service);

    frame.provider.emit('toolCall', { callId: 'c-ran', name: 'show', args: { session: A.title } });
    await waitFor('the dispatched move', () => frame.opens.length === 1);

    await frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: B.id,
      sessionTitle: B.title,
    });
    await settle(10);
    releaseOpen();
    await settle(60);

    const answers = resultsFor(frame.provider, 'c-ran');
    assert.equal(answers.length, 1, 'one answer');
    assert.doesNotMatch(answers[0].output.say, /did not move/i, 'the screen had been asked to move');
    assert.equal(answers[0].output.ok, true, 'an authorized open that ran is a success');
    assert.match(answers[0].output.say, /screen moved before the window changed what this call can reach/i);
    assert.doesNotMatch(answers[0].output.say, /status-notes/, 'no out-of-scope title is repeated');
    assert.equal(frame.opens.length, 1, 'the open is never retried');
  });

});

// ---------------------------------------------------------------------------
// Standby: one answer, bound to the call that asked.
// ---------------------------------------------------------------------------

describe('standby answers exactly once', () => {
  test('red: an unrelated scope change does not lose the answer', async (t) => {
    const frame = await boot({ panelId: 'p-standby', roster: [A] });
    stop(t, frame.session, frame.service);

    let release;
    let held = false;
    const original = frame.api.control.bind(frame.api);
    frame.api.control = async (request) => {
      if (request.action === 'standby') {
        held = true;
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      return original(request);
    };

    frame.provider.emit('toolCall', { callId: 'c-standby', name: 'standby', args: { on: true } });
    await waitFor('the held standby', () => held);
    await frame.session.setScopeMode('workspace');
    await settle(10);
    release();
    await settle(60);

    const answers = resultsFor(frame.provider, 'c-standby');
    assert.equal(answers.length, 1, 'the action happened; the model is told once');
    assert.equal(answers[0].output.ok, true);
    assert.match(answers[0].output.say, /Standing by\./);
  });

  test('guard: without a scope change it answers once', async (t) => {
    const frame = await boot({ panelId: 'p-standby-ok', roster: [A] });
    stop(t, frame.session, frame.service);

    frame.provider.emit('toolCall', { callId: 'c-standby-ok', name: 'standby', args: { on: true } });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-standby-ok').length > 0);
    await settle(20);

    assert.equal(resultsFor(frame.provider, 'c-standby-ok').length, 1);
    assert.match(resultsFor(frame.provider, 'c-standby-ok')[0].output.say, /Standing by\./);
  });
});

// ---------------------------------------------------------------------------
// Surface guard.
// ---------------------------------------------------------------------------

describe('the surface stays what 2.1.0 shipped', () => {
  test('guard: version is 2.1.0', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(pkg.version, '2.1.0');
  });
});

// ---------------------------------------------------------------------------
// Delivery edges: one record, one action; an unanswered move is not claimed.
// ---------------------------------------------------------------------------

/** Wrap the panel's poll so a test can hold, duplicate, or drop a tool record. */
function wrapEvents(api, transform) {
  const original = api.events.bind(api);
  api.events = async (since, timeout) => {
    const batch = await original(since, timeout);
    return transform(batch);
  };
}

/** Hold the next poll batch that carries one tool call, until released. */
function holdPoll(frame, callId) {
  const state = { batch: null, release: null };
  const original = frame.api.events.bind(frame.api);
  frame.api.events = (cursor, timeout) =>
    original(cursor, timeout).then((batch) => {
      if (
        state.batch === null &&
        batch.events?.some((event) => event.type === 'tool_call' && event.callId === callId)
      ) {
        state.batch = batch;
        return new Promise((resolve) => {
          state.release = () => resolve(batch);
        });
      }
      return batch;
    });
  return state;
}

/** Hold each `scope` write until released, so its reply is a round trip in flight. */
function holdScopeAcks(frame) {
  const gates = [];
  const original = frame.api.control.bind(frame.api);
  frame.api.control = async (request) => {
    if (request.action === 'scope') {
      await new Promise((resolve) => gates.push(resolve));
    }
    return original(request);
  };
  return {
    gates,
    release(index) {
      const release = gates[index];
      if (release) release();
    },
  };
}

describe('a panel record acts once and never overclaims', () => {
  test('red: a show delivered after the boundary moved says it did not run', async (t) => {
    const frame = await boot({ panelId: 'p-not-run', roster: [A, B] });
    stop(t, frame.session, frame.service);

    let release = null;
    let held = false;
    wrapEvents(frame.api, async (batch) => {
      if (!held && batch.events.some((event) => event.type === 'tool_call' && event.name === 'show')) {
        held = true;
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      return batch;
    });

    frame.provider.emit('toolCall', { callId: 'c-not-run', name: 'show', args: { session: A.title } });
    await waitFor('the held record', () => held);

    await frame.session.setScopeMode('workspace');
    await settle(10);
    release();
    await settle(60);

    const answers = resultsFor(frame.provider, 'c-not-run');
    assert.equal(answers.length, 1, 'one answer for the call');
    assert.equal(frame.opens.length, 0, 'a record from an older boundary never opens');
    assert.match(answers[0].output.say, /changed what (this call|it) can reach/i);
    assert.doesNotMatch(answers[0].output.say, /did not move|was not opened/i);
  });


  test('red: a move that failed before the host answered is not claimed as unmoved', async (t) => {
    const frame = await boot({
      panelId: 'p-open-failed',
      roster: [A],
      openSession: async () => {
        throw new Error('host refused');
      },
    });
    stop(t, frame.session, frame.service);

    frame.provider.emit('toolCall', { callId: 'c-open-failed', name: 'show', args: { session: A.title } });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-open-failed').length > 0);
    await settle(20);

    const answers = resultsFor(frame.provider, 'c-open-failed');
    assert.equal(answers.length, 1);
    assert.doesNotMatch(answers[0].output.say, /did not move|was not opened/i);
    assert.match(answers[0].output.say, /could not confirm/i);
  });

  test('guard: a duplicated show record opens once and answers once', async (t) => {
    const frame = await boot({ panelId: 'p-dup-show', roster: [A] });
    stop(t, frame.session, frame.service);

    let duplicated = false;
    wrapEvents(frame.api, (batch) => {
      if (!duplicated && batch.events.some((event) => event.type === 'tool_call' && event.name === 'show')) {
        duplicated = true;
        const records = batch.events.filter((event) => event.type === 'tool_call');
        batch.events = [...batch.events, ...records];
      }
      return batch;
    });

    frame.provider.emit('toolCall', { callId: 'c-dup-show', name: 'show', args: { session: A.title } });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-dup-show').length > 0);
    await settle(30);

    assert.deepEqual(frame.opens, [A.id], 'one navigation for one record');
    assert.equal(resultsFor(frame.provider, 'c-dup-show').length, 1, 'one answer');
  });

  test('guard: a duplicated standby record answers once', async (t) => {
    const frame = await boot({ panelId: 'p-dup-standby', roster: [A] });
    stop(t, frame.session, frame.service);

    let standbyCalls = 0;
    const control = frame.api.control.bind(frame.api);
    frame.api.control = async (request) => {
      if (request.action === 'standby') standbyCalls += 1;
      return control(request);
    };

    let duplicated = false;
    wrapEvents(frame.api, (batch) => {
      if (!duplicated && batch.events.some((event) => event.type === 'tool_call' && event.name === 'standby')) {
        duplicated = true;
        const records = batch.events.filter((event) => event.type === 'tool_call');
        batch.events = [...batch.events, ...records];
      }
      return batch;
    });

    frame.provider.emit('toolCall', { callId: 'c-dup-standby', name: 'standby', args: { on: true } });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-dup-standby').length > 0);
    await settle(30);

    assert.equal(standbyCalls, 1, 'the microphone changed once');
    assert.equal(resultsFor(frame.provider, 'c-dup-standby').length, 1, 'one answer');
    assert.match(resultsFor(frame.provider, 'c-dup-standby')[0].output.say, /Standing by\./);
  });

  test('red: a show the window never answered is not reported as unmoved', async (t) => {
    const frame = await boot({ panelId: 'p-timeout-show', roster: [A] });
    stop(t, frame.session, frame.service);

    // The record never reaches the panel; the window stays connected.
    wrapEvents(frame.api, (batch) => ({
      ...batch,
      events: batch.events.filter((event) => event.type !== 'tool_call'),
    }));

    frame.provider.emit('toolCall', { callId: 'c-timeout-show', name: 'show', args: { session: A.title } });
    await new Promise((resolve) => setTimeout(resolve, 4_600));
    await settle(20);

    const answers = resultsFor(frame.provider, 'c-timeout-show');
    assert.equal(answers.length, 1, 'the model is answered, not left waiting');
    assert.doesNotMatch(answers[0].output.say, /did not move|was not opened/i);
    assert.match(answers[0].output.say, /cannot tell whether your screen moved|may have opened/i);
    assert.equal(frame.opens.length, 0);
  });

  test('red: a standby the window never answered does not claim the microphone stayed', async (t) => {
    const frame = await boot({ panelId: 'p-timeout-standby', roster: [A] });
    stop(t, frame.session, frame.service);

    wrapEvents(frame.api, (batch) => ({
      ...batch,
      events: batch.events.filter((event) => event.type !== 'tool_call'),
    }));

    frame.provider.emit('toolCall', { callId: 'c-timeout-standby', name: 'standby', args: { on: true } });
    await new Promise((resolve) => setTimeout(resolve, 4_600));
    await settle(20);

    const answers = resultsFor(frame.provider, 'c-timeout-standby');
    assert.equal(answers.length, 1);
    assert.doesNotMatch(answers[0].output.say, /was not changed/i);
    assert.match(answers[0].output.say, /cannot tell whether the microphone changed/i);
  });
});

// ---------------------------------------------------------------------------
// History after a restart, call incarnations, and boundary-safe outcomes.
// ---------------------------------------------------------------------------

describe('a restart does not turn unknown history into “never answered”', () => {
  // A session no other case touches: the supervision roster is a module
  // singleton, so a shared id would let one case's turn-finished answer stand
  // in for a cold cache and hide the host read under test.
  const HISTORY = { id: 's-history-701', title: 'history-notes' };

  test('red: the host’s earlier reply survives a session-created and a turn-started', async (t) => {
    const frame = await boot({ panelId: 'p-restart', sessionId: HISTORY.id, roster: [HISTORY] });
    stop(t, frame.session, frame.service);

    // What a service sees after a restart for a session already in progress:
    // a title event and a turn start, but no turn-finished, so the cache has
    // no answer. The host still has the earlier one.
    await sessionEventRequest(frame.service, 'turn-started', {
      sessionId: HISTORY.id,
      projectDirectory: PROJECT,
    });
    const asked = [];
    frame.service.host.sessions.status = async (sessionId) => {
      asked.push(['status', sessionId]);
      return { status: 'idle' };
    };
    frame.service.host.sessions.lastReply = async (sessionId) => {
      asked.push(['lastReply', sessionId]);
      return { reply: 'The earlier answer survives.' };
    };

    frame.provider.emit('toolCall', { callId: 'c-restart', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-restart').length > 0);
    const say = resultsFor(frame.provider, 'c-restart')[0].output.say;

    assert.match(say, /The earlier answer survives\./, 'the host’s history is read, not the empty cache');
    assert.doesNotMatch(say, /has not answered|no answer/i);
    assert.deepEqual(asked, [
      ['status', HISTORY.id],
      ['lastReply', HISTORY.id],
    ], 'only the confirmed own id was queried');
  });

  test('red: a host with no answer is spoken as absent, not as never having answered', async (t) => {
    const frame = await boot({ panelId: 'p-absent', sessionId: HISTORY.id, roster: [HISTORY] });
    stop(t, frame.session, frame.service);

    await sessionEventRequest(frame.service, 'turn-failed', {
      sessionId: HISTORY.id,
      projectDirectory: PROJECT,
      content: { type: 'turn-failed', error: { message: 'synthetic' } },
    });
    frame.service.host.sessions.status = async () => ({ status: 'idle' });
    frame.service.host.sessions.lastReply = async () => ({ reply: null });

    frame.provider.emit('toolCall', { callId: 'c-absent', name: 'read_reply', args: {} });
    await waitFor('an answer', () => resultsFor(frame.provider, 'c-absent').length > 0);
    const say = resultsFor(frame.provider, 'c-absent')[0].output.say;

    assert.match(say, /do not have an answer from it/i);
    assert.doesNotMatch(say, /has not answered|hasn’t answered|hasn't answered/i, 'absence is not proof');
    // `idle` is a status, not the meaning or outcome of the task.
    assert.match(say, /not running a turn/i);
    assert.doesNotMatch(say, /finished|succeeded|completed|done/i, 'a status is not a task verdict');
  });
});

describe('a panel record belongs to one call incarnation', () => {
  test('red: an earlier call’s show cannot open in the replacement, and a reused tool id can', async (t) => {
    const frame = await boot({ panelId: 'p-incarnation', roster: [A] });
    stop(t, frame.session, frame.service);

    const first = ownContext(frame.service, 'p-incarnation').call.callId;
    assert.ok(first, 'the first call has an id');
    await frame.session.disconnect();
    await settle(12);
    await frame.session.connect();
    await settle(12);
    const second = ownContext(frame.service, 'p-incarnation').call.callId;
    assert.ok(second && second !== first, 'the replacement call is a new incarnation');
    const epoch = ownContext(frame.service, 'p-incarnation').scopeEpoch;

    const record = (incarnation) => ({
      type: 'tool_call',
      callId: 'reused-tool',
      callIncarnation: incarnation,
      name: 'show',
      args: { session: A.title },
      executor: 'panel',
      resolved: { sessionId: A.id, title: A.title },
      scopeEpoch: epoch,
      navRevision: 0,
    });

    let injected = [record(first), record(first)];
    wrapEvents(frame.api, (batch) => ({ ...batch, events: [...batch.events, ...injected] }));
    await settle(40);
    assert.deepEqual(frame.opens, [], 'the earlier call’s action opened nothing, even twice');

    // The provider may reuse a tool id in the fresh call. That is a new
    // decision, not a duplicate of the old one.
    injected = [record(second), record(second)];
    await settle(40);
    assert.deepEqual(frame.opens, [A.id], 'the same tool id in the fresh call opens exactly once');
  });

  test('red: a show held across a project change names nothing and opens nothing', async (t) => {
    const frame = await boot({ panelId: 'p-project-show', roster: [A], openSession: async (id) => {
      frame.opens.push(id);
    } });
    stop(t, frame.session, frame.service);
    await frame.session.setScopeMode('workspace');
    await settle(10);

    let release = null;
    let held = false;
    wrapEvents(frame.api, async (batch) => {
      if (!held && batch.events.some((event) => event.type === 'tool_call' && event.name === 'show')) {
        held = true;
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      return batch;
    });

    frame.provider.emit('toolCall', { callId: 'c-project-show', name: 'show', args: { session: A.title } });
    await waitFor('the held record', () => held);
    await frame.session.setScopeMode('project');
    await settle(10);
    release();
    await settle(60);

    const answers = resultsFor(frame.provider, 'c-project-show');
    assert.equal(answers.length, 1);
    assert.equal(frame.opens.length, 0, 'a record from another boundary did not open');
    assert.doesNotMatch(answers[0].output.say, /status-notes/, 'no out-of-scope title');
    assert.match(answers[0].output.say, /changed what (this call|it) can reach/i);
  });

  test('red: a show held across away-and-back names nothing and opens nothing', async (t) => {
    const frame = await boot({ panelId: 'p-away-back', roster: [A], openSession: async (id) => {
      frame.opens.push(id);
    } });
    stop(t, frame.session, frame.service);

    let release = null;
    let held = false;
    wrapEvents(frame.api, async (batch) => {
      if (!held && batch.events.some((event) => event.type === 'tool_call' && event.name === 'show')) {
        held = true;
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      return batch;
    });

    frame.provider.emit('toolCall', { callId: 'c-away-back', name: 'show', args: { session: A.title } });
    await waitFor('the held record', () => held);
    await frame.session.setScopeMode('workspace');
    await settle(8);
    await frame.session.setScopeMode('session');
    await settle(8);
    release();
    await settle(60);

    const answers = resultsFor(frame.provider, 'c-away-back');
    assert.equal(answers.length, 1);
    assert.equal(frame.opens.length, 0, 'the record is old even though the same session is back');
    assert.doesNotMatch(answers[0].output.say, /status-notes/);
  });
});

describe('a held standby cannot reach another call', () => {
  test('red: a standby held through a replacement call does not change the new microphone', async (t) => {
    const frame = await boot({ panelId: 'p-standby-replaced', roster: [A] });
    stop(t, frame.session, frame.service);

    let release;
    let held = false;
    const control = frame.api.control.bind(frame.api);
    frame.api.control = async (request) => {
      if (request.action === 'standby' && !held) {
        held = true;
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      return control(request);
    };

    frame.provider.emit('toolCall', { callId: 'c-standby-replaced', name: 'standby', args: { on: true } });
    await waitFor('the held standby', () => held);
    await frame.session.disconnect();
    await settle(12);
    await frame.session.connect();
    await settle(12);
    const replacement = ownContext(frame.service, 'p-standby-replaced');
    assert.ok(replacement && replacement.call.callId, 'the replacement call exists');
    release();
    await settle(40);

    assert.equal(replacement.call.micGate, 'open', 'the stale standby did not close the new microphone');
    const answers = resultsFor(frame.provider, 'c-standby-replaced');
    assert.equal(answers.length, 0, 'the old call’s model is not handed a new call’s outcome');
  });

  test('red: a standby for a hung-up call is refused, not applied to a neighbour', async (t) => {
    const frame = await boot({ panelId: 'p-standby-hangup', roster: [A] });
    stop(t, frame.session, frame.service);

    const oldCall = ownContext(frame.service, 'p-standby-hangup').call.callId;
    await frame.session.disconnect();
    await settle(12);

    const res = await frame.service.request({
      method: 'POST',
      path: '/control',
      query: { panel: 'p-standby-hangup' },
      body: { v: 2, action: 'standby', payload: { on: true, callId: oldCall } },
    });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.code, 'NO_CALL');
  });
});

// ---------------------------------------------------------------------------
// A genuine held poll: the record exists before the person's action, and the
// panel learns about that action locally before any acknowledgement.
// ---------------------------------------------------------------------------

describe('a record held in the poll loses to the person’s own navigation', () => {
  test('red: a show released before the navigation ack does not open, and a fresh one does', async (t) => {
    const frame = await boot({ panelId: 'p-nav-race', roster: [A, B] });
    stop(t, frame.session, frame.service);

    const poll = holdPoll(frame, 'c-nav-race');
    const acks = holdScopeAcks(frame);
    frame.provider.emit('toolCall', { callId: 'c-nav-race', name: 'show', args: { session: A.title } });
    await waitFor('the held record', () => poll.batch !== null);

    // The person navigates to B in this window. The service will apply it, but
    // this panel has not adopted the reply yet.
    const navigation = frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: B.id,
      sessionTitle: B.title,
    });
    await waitFor('the scope write in flight', () => acks.gates.length === 1);
    if (A.id === B.id) throw new Error('test sessions must differ');
    assert.equal(frame.session.scopeEpoch, 1, 'the panel is still on the old epoch');

    poll.release();
    await settle(40);
    assert.deepEqual(frame.opens, [], 'the old record did not move the screen to A');
    assert.equal(frame.session.scopeEpoch, 1, 'the refusal did not depend on a remote ack');

    acks.release(0);
    await navigation;
    await settle(12);
    assert.equal(frame.session.scopeEpoch, 2, 'the acknowledged boundary is adopted');

    // Positive control: with no navigation in flight, an explicit show of the
    // current target is still hands-free and moves exactly once.
    frame.provider.emit('toolCall', { callId: 'c-nav-stable', name: 'show', args: { session: B.title } });
    await waitFor('the fresh show', () => resultsFor(frame.provider, 'c-nav-stable').length > 0);
    assert.deepEqual(frame.opens, [B.id], 'the stable current target still opens');
    assert.match(
      resultsFor(frame.provider, 'c-nav-stable')[0].output.say,
      new RegExp(`Moved to "${B.title}"\\.`),
    );
  });

  test('red: away-and-back before the ack still invalidates the old record', async (t) => {
    const frame = await boot({ panelId: 'p-nav-back', roster: [A, B] });
    stop(t, frame.session, frame.service);

    const poll = holdPoll(frame, 'c-nav-back');
    const acks = holdScopeAcks(frame);
    frame.provider.emit('toolCall', { callId: 'c-nav-back', name: 'show', args: { session: A.title } });
    await waitFor('the held record', () => poll.batch !== null);

    const away = frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: B.id,
      sessionTitle: B.title,
    });
    await waitFor('the away write', () => acks.gates.length === 1);
    // Back to A before the first reply lands. A round trip is not a reason to
    // honour a record that predates the person's movement.
    const back = frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: A.id,
      sessionTitle: A.title,
    });
    await settle(8);

    poll.release();
    await settle(40);
    assert.deepEqual(frame.opens, [], 'the record from before away-and-back opened nothing');

    // The return is a position change of its own: it writes even though the
    // boundary value is the one the panel painted before the away. Releasing
    // only the away would leave the call on the session the person left.
    await waitFor('the return write', () => acks.gates.length === 2);
    acks.release(0);
    acks.release(1);
    await Promise.all([away, back]);
    await settle(12);
    assert.equal(frame.session.scope.sessionId, A.id, 'the call ends where the person is');
    assert.equal(ownContext(frame.service, 'p-nav-back').scope.sessionId, A.id, 'the service ends there too');
  });

  test('red: a poll held across Hang up produces no host side effect', async (t) => {
    const frame = await boot({ panelId: 'p-nav-hangup', roster: [A] });
    stop(t, frame.session, frame.service);

    const poll = holdPoll(frame, 'c-nav-hangup');
    frame.provider.emit('toolCall', { callId: 'c-nav-hangup', name: 'show', args: { session: A.title } });
    await waitFor('the held record', () => poll.batch !== null);

    await frame.session.disconnect();
    await settle(8);
    assert.equal(frame.session.connected, false, 'the call is over');

    poll.release();
    await settle(40);
    assert.deepEqual(frame.opens, [], 'the ended call moved no screen');
    assert.equal(
      resultsFor(frame.provider, 'c-nav-hangup').length,
      0,
      'the ended call was handed no outcome',
    );
  });
});

// ---------------------------------------------------------------------------
// Where the window is, not only what it may read.
//
// The scope epoch answers "what may this call reach". It cannot answer "is this
// move still the one the person asked for": a Project or Workspace window keeps
// the same reach when the person switches session. A per-window position
// revision travels with the scope write and is stamped on each decision, so a
// move decided before the person moved is refused even when the reach matches.
// ---------------------------------------------------------------------------

describe('a move is current only under the window’s own position', () => {
  /** Count the scope writes a window makes. */
  function countScopeWrites(frame) {
    const state = { count: 0 };
    const original = frame.api.control.bind(frame.api);
    frame.api.control = async (request) => {
      if (request.action === 'scope') state.count += 1;
      return original(request);
    };
    return state;
  }

  /** A reply lookup that can tell the two synthetic sessions apart. */
  async function identity(frame) {
    await sessionEventRequest(frame.service, 'turn-finished', {
      sessionId: A.id,
      projectDirectory: PROJECT,
      content: { type: 'turn-finished', reply: 'Alpha-only answer.' },
    });
    await sessionEventRequest(frame.service, 'turn-finished', {
      sessionId: B.id,
      projectDirectory: PROJECT,
      content: { type: 'turn-finished', reply: 'Beta-only answer.' },
    });
  }

  for (const [label, order] of [
    ['first answered first', [0, 1]],
    ['last answered first', [1, 0]],
  ]) {
    test(`red: away-and-back settles to the person’s session, ${label}`, async (t) => {
      const panelId = `p-order-${order.join('')}`;
      const frame = await boot({ panelId, roster: [A, B] });
      stop(t, frame.session, frame.service);
      await identity(frame);

      const acks = holdScopeAcks(frame);
      const away = frame.session.applyHostContext({
        directory: PROJECT,
        sessionId: B.id,
        sessionTitle: B.title,
      });
      await waitFor('the away write', () => acks.gates.length === 1);
      const back = frame.session.applyHostContext({
        directory: PROJECT,
        sessionId: A.id,
        sessionTitle: A.title,
      });
      await waitFor('the return write', () => acks.gates.length === 2);

      for (const index of order) acks.release(index);
      await Promise.all([away, back]);
      await settle(12);

      assert.equal(frame.session.hostSessionId, A.id, 'the window is where the person is');
      assert.equal(frame.session.scope.sessionId, A.id, 'the panel paints the return');
      assert.equal(
        ownContext(frame.service, panelId).scope.sessionId,
        A.id,
        'the service ends on the session the person is on',
      );
      const settledRevision = frame.session.navRevision;
      assert.ok(settledRevision > 0, 'the window holds a position after navigating');
      assert.equal(
        ownContext(frame.service, panelId).navRevision,
        settledRevision,
        'the service learned the return position, not the one its last reply described',
      );

      frame.provider.emit('toolCall', { callId: 'c-order-read', name: 'read_reply', args: {} });
      await waitFor('the own read', () => resultsFor(frame.provider, 'c-order-read').length > 0);
      const say = resultsFor(frame.provider, 'c-order-read')[0].output.say;
      assert.match(say, /Alpha-only answer\./, 'the own read returns the session the person is on');
      assert.doesNotMatch(say, /Beta-only answer\./, 'never the session they left');

      // A move decided after the settling is still hands-free.
      const showId = `c-order-show-${order.join('')}`;
      frame.provider.emit('toolCall', { callId: showId, name: 'show', args: { session: A.title } });
      await waitFor('the fresh show', () => resultsFor(frame.provider, showId).length > 0);
      assert.deepEqual(frame.opens, [A.id], 'the settled target still opens exactly once');
      assert.match(
        resultsFor(frame.provider, showId)[0].output.say,
        /Moved to "status-notes"\./,
      );
    });
  }

  test('red: a ready that repeats the same window writes no navigation', async (t) => {
    const frame = await boot({ panelId: 'p-theme-only', roster: [A] });
    stop(t, frame.session, frame.service);

    const writes = countScopeWrites(frame);
    const beforeEpoch = frame.session.scopeEpoch;

    // A theme change repaints with the same directory and session: not a move.
    await frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: A.id,
      sessionTitle: A.title,
    });
    await settle(12);

    assert.equal(writes.count, 0, 'a theme-only ready issues no scope write');
    assert.equal(frame.session.scopeEpoch, beforeEpoch, 'and moves no reach');

    // Hands-free is untouched: an explicit show with the same context runs.
    frame.provider.emit('toolCall', { callId: 'c-theme', name: 'show', args: { session: A.title } });
    await waitFor('the show', () => resultsFor(frame.provider, 'c-theme').length > 0);
    assert.deepEqual(frame.opens, [A.id], 'the explicit show still opens once');
  });

  for (const mode of ['project', 'workspace']) {
    test(`red: a ${mode}-scope show held across a session move is stale, and a fresh one opens`, async (t) => {
      const panelId = `p-reach-${mode}`;
      const frame = await boot({ panelId, roster: [A, B] });
      stop(t, frame.session, frame.service);
      await frame.session.setScopeMode(mode);
      await settle(12);

      const epochBefore = frame.session.scopeEpoch;
      const scopeBefore = ownContext(frame.service, panelId).scope;

      const poll = holdPoll(frame, 'c-reach-old');
      frame.provider.emit('toolCall', {
        callId: 'c-reach-old',
        name: 'show',
        args: { session: A.title },
      });
      await waitFor('the held record', () => poll.batch !== null);

      // The person moves to B inside the same reach: the scope value and its
      // epoch do not change, so only the position can see the move.
      await frame.session.applyHostContext({
        directory: PROJECT,
        sessionId: B.id,
        sessionTitle: B.title,
      });
      await settle(12);
      assert.deepEqual(
        ownContext(frame.service, panelId).scope,
        scopeBefore,
        'the reach is identical, so the epoch cannot decide this',
      );
      assert.equal(frame.session.scopeEpoch, epochBefore, 'the epoch did not move');

      poll.release();
      await settle(40);
      assert.deepEqual(frame.opens, [], 'the record from before the move opened nothing');
      const [refused] = resultsFor(frame.provider, 'c-reach-old');
      assert.equal(refused.output.ok, false);
      assert.match(refused.output.say, /window moved/i, 'the refusal names the move, not the reach');
      assert.doesNotMatch(refused.output.say, /status-notes|switch-notes/, 'and leaks no title');

      // A fresh explicit move under the settled current window is hands-free.
      frame.provider.emit('toolCall', {
        callId: 'c-reach-fresh',
        name: 'show',
        args: { session: B.title },
      });
      await waitFor('the fresh show', () => resultsFor(frame.provider, 'c-reach-fresh').length > 0);
      assert.deepEqual(frame.opens, [B.id], 'the current target still opens exactly once');
      assert.match(
        resultsFor(frame.provider, 'c-reach-fresh')[0].output.say,
        /Moved to "switch-notes"\./,
      );
    });
  }

  test('red: a refused navigation neither resumes an older show nor wedges a fresh one', async (t) => {
    const frame = await boot({ panelId: 'p-refused-nav', roster: [A, B] });
    stop(t, frame.session, frame.service);

    const poll = holdPoll(frame, 'c-refused-old');
    frame.provider.emit('toolCall', {
      callId: 'c-refused-old',
      name: 'show',
      args: { session: A.title },
    });
    await waitFor('the held record', () => poll.batch !== null);

    // The service answers no to the first position write. The refused change
    // is not applied, but the person did move: the panel must not leave every
    // later decision stamped with the position they left.
    let refused = 0;
    const original = frame.api.control.bind(frame.api);
    frame.api.control = async (request) => {
      if (request.action === 'scope' && refused === 0) {
        refused += 1;
        throw new ApiError('BAD_REQUEST', 'the scope change was refused for this call', false, 409);
      }
      return original(request);
    };

    await frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: B.id,
      sessionTitle: B.title,
    });
    await settle(24);
    assert.equal(refused, 1, 'the first navigation write was refused');

    poll.release();
    await settle(40);
    assert.deepEqual(frame.opens, [], 'the pre-move record was not resurrected');
    const [held] = resultsFor(frame.provider, 'c-refused-old');
    assert.equal(held.output.ok, false);
    assert.match(held.output.say, /window moved/i);

    // The call kept the session the service enforces; a legitimate explicit
    // move to it is no longer refused by a stuck position.
    frame.provider.emit('toolCall', {
      callId: 'c-refused-fresh',
      name: 'show',
      args: { session: A.title },
    });
    await waitFor('the fresh show', () => resultsFor(frame.provider, 'c-refused-fresh').length > 0);
    assert.deepEqual(frame.opens, [A.id], 'a legitimate show still runs after a refused write');
  });

  test('red: a host ready during the authorized open reports the done move, not a stale one', async (t) => {
    let frameRef = null;
    const opened = [];
    const frame = await boot({
      panelId: 'p-open-ready',
      roster: [A, B],
      openSession: async (id) => {
        opened.push(id);
        // The host switches the window and the panel hears its own `ready`
        // before the open promise resolves. In Project scope the reach is the
        // same, so only the position moved.
        await frameRef.session.applyHostContext({
          directory: PROJECT,
          sessionId: id,
          sessionTitle: id === B.id ? B.title : A.title,
        });
      },
    });
    frameRef = frame;
    stop(t, frame.session, frame.service);
    await frame.session.setScopeMode('project');
    await settle(12);

    frame.provider.emit('toolCall', {
      callId: 'c-open-ready',
      name: 'show',
      args: { session: B.title },
    });
    await waitFor('the answer', () => resultsFor(frame.provider, 'c-open-ready').length > 0);

    assert.deepEqual(opened, [B.id], 'the authorized open ran exactly once');
    const [answer] = resultsFor(frame.provider, 'c-open-ready');
    assert.equal(answer.output.ok, true, 'the authorized open succeeded');
    assert.match(
      answer.output.say,
      /Moved to "switch-notes"\./,
      'the screen is on the requested, still-covered target, so it is named',
    );
    assert.doesNotMatch(answer.output.say, /screen moved before|did not move/i, 'not the stale verdict');
    assert.doesNotMatch(answer.output.say, /the call changed what it can reach/i, 'no reach change is claimed');
  });

  test('red: a manual move elsewhere during the open reports the open without a title', async (t) => {
    let frameRef = null;
    const opened = [];
    const frame = await boot({
      panelId: 'p-open-elsewhere',
      roster: [A, B, C],
      openSession: async (id) => {
        opened.push(id);
        // The person moves to a different session while the host opens B. The
        // reach is unchanged, so only the position and the final session differ.
        await frameRef.session.applyHostContext({
          directory: PROJECT,
          sessionId: C.id,
          sessionTitle: C.title,
        });
      },
    });
    frameRef = frame;
    stop(t, frame.session, frame.service);
    await frame.session.setScopeMode('project');
    await settle(12);

    frame.provider.emit('toolCall', {
      callId: 'c-open-elsewhere',
      name: 'show',
      args: { session: B.title },
    });
    await waitFor('the answer', () => resultsFor(frame.provider, 'c-open-elsewhere').length > 0);

    assert.deepEqual(opened, [B.id], 'the authorized open ran exactly once');
    const [answer] = resultsFor(frame.provider, 'c-open-elsewhere');
    assert.equal(answer.output.ok, true, 'the open succeeded');
    assert.match(answer.output.say, /requested session was opened/i);
    assert.doesNotMatch(answer.output.say, /switch-notes|Moved to/, 'the screen is elsewhere; no title is named');
  });

  test('guard: a host ready after the open resolved still names the covered target', async (t) => {
    const frame = await boot({ panelId: 'p-open-after', roster: [A, B] });
    stop(t, frame.session, frame.service);
    await frame.session.setScopeMode('project');
    await settle(12);

    frame.provider.emit('toolCall', {
      callId: 'c-open-after',
      name: 'show',
      args: { session: B.title },
    });
    await waitFor('the answer', () => resultsFor(frame.provider, 'c-open-after').length > 0);
    assert.match(
      resultsFor(frame.provider, 'c-open-after')[0].output.say,
      /Moved to "switch-notes"\./,
      'nothing had moved when the open resolved, so the target is still named',
    );

    // The host's `ready` for that same move arrives after the open resolved.
    await frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: B.id,
      sessionTitle: B.title,
    });
    await settle(12);
    assert.equal(resultsFor(frame.provider, 'c-open-after').length, 1, 'the outcome is reported once');
    assert.equal(frame.opens.length, 1, 'and never reopened');
  });

  test('guard: a narrowing during the authorized open does not name the old target', async (t) => {
    let frameRef = null;
    const opened = [];
    const frame = await boot({
      panelId: 'p-open-narrow',
      roster: [A, B],
      openSession: async (id) => {
        opened.push(id);
        // The person narrows to this window's session while the host opens B.
        await frameRef.session.setScopeMode('session');
      },
    });
    frameRef = frame;
    stop(t, frame.session, frame.service);
    await frame.session.setScopeMode('project');
    await settle(12);

    frame.provider.emit('toolCall', {
      callId: 'c-open-narrow',
      name: 'show',
      args: { session: B.title },
    });
    await waitFor('the answer', () => resultsFor(frame.provider, 'c-open-narrow').length > 0);

    assert.deepEqual(opened, [B.id], 'the authorized open ran exactly once');
    const [answer] = resultsFor(frame.provider, 'c-open-narrow');
    assert.equal(answer.output.ok, true, 'the open happened, so the report is a success');
    assert.doesNotMatch(answer.output.say, /did not move/i);
    assert.doesNotMatch(answer.output.say, /switch-notes|Moved to/, 'the out-of-reach title is not repeated');
    assert.match(answer.output.say, /screen moved before/i, 'the service observed the narrowing');
  });

  test('red: a refused write while an earlier fate is unknown still recovers the position', async (t) => {
    const panelId = 'p-doubt-resync';
    const frame = await boot({ panelId, roster: [A, B] });
    stop(t, frame.session, frame.service);

    let scopeWrites = 0;
    let positionWrites = 0;
    const positionPayloads = [];
    const originalControl = frame.api.control.bind(frame.api);
    frame.api.control = async (request) => {
      if (request.action === 'position') {
        positionWrites += 1;
        positionPayloads.push(request.payload);
        return originalControl(request);
      }
      if (request.action !== 'scope') return originalControl(request);
      scopeWrites += 1;
      if (scopeWrites === 1) throw new Error('the position write never reached the service');
      if (scopeWrites === 2) {
        throw new ApiError('BAD_REQUEST', 'the scope change was refused for this call', false, 409);
      }
      return originalControl(request);
    };
    let statusCalls = 0;
    const originalStatus = frame.api.status.bind(frame.api);
    frame.api.status = async (...args) => {
      statusCalls += 1;
      if (statusCalls === 1) throw new Error('the repair read was lost');
      return originalStatus(...args);
    };

    // The navigation write is lost and so is its repair read, so its fate is
    // unknown. The next choice is then refused outright.
    await frame.session.applyHostContext({
      directory: PROJECT,
      sessionId: B.id,
      sessionTitle: B.title,
    });
    await settle(30);
    await frame.session.setScopeMode('project');
    await settle(40);

    const ctx = ownContext(frame.service, panelId);
    assert.equal(ctx.scope.mode, 'session', 'the refused choice was not applied');
    assert.equal(frame.session.navRevision, ctx.navRevision, 'the service learned where the window is');
    assert.equal(frame.session.confirmedNavRevision, frame.session.navRevision, 'and it is confirmed');
    assert.equal(
      frame.session.scopeDoubtIntent !== null,
      true,
      'the repair moves the position but cannot prove the unknown write will not land',
    );
    assert.equal(scopeWrites, 2, 'the refused choice was never re-sent as a scope write');
    assert.equal(positionWrites, 1, 'exactly one position-only repair was sent');
    assert.deepEqual(
      Object.keys(positionPayloads[0]).filter((key) => key !== 'callId').sort(),
      ['navRevision'],
      'the repair names a position and no boundary',
    );
    assert.ok(!('scope' in positionPayloads[0]), 'the repair carries no scope at all');
    assert.ok(!('intent' in positionPayloads[0]), 'the repair derives no authorization from an intent');

    // A legitimate move under the boundary the service enforces is hands-free.
    frame.provider.emit('toolCall', {
      callId: 'c-doubt-fresh',
      name: 'show',
      args: { session: A.title },
    });
    await waitFor('the fresh show', () => resultsFor(frame.provider, 'c-doubt-fresh').length > 0);
    assert.deepEqual(frame.opens, [A.id], 'the legitimate show runs exactly once');
    assert.match(
      resultsFor(frame.provider, 'c-doubt-fresh')[0].output.say,
      /Moved to "status-notes"\./,
    );
  });

  test('red: a record with an unconfirmed reach epoch opens nothing', async (t) => {
    const frame = await boot({ panelId: 'p-future-epoch', roster: [A] });
    stop(t, frame.session, frame.service);

    wrapEvents(frame.api, (batch) => ({
      ...batch,
      events: batch.events.map((event) =>
        event.type === 'tool_call' && event.callId === 'c-future-epoch'
          ? { ...event, scopeEpoch: frame.session.scopeEpoch + 1 }
          : event,
      ),
    }));

    frame.provider.emit('toolCall', {
      callId: 'c-future-epoch',
      name: 'show',
      args: { session: A.title },
    });
    await waitFor('the refusal', () => resultsFor(frame.provider, 'c-future-epoch').length > 0);

    assert.deepEqual(frame.opens, [], 'an unconfirmed reach cannot move the screen');
    const [answer] = resultsFor(frame.provider, 'c-future-epoch');
    assert.equal(answer.output.ok, false);
    assert.match(answer.output.say, /could not confirm this request still matches your window/i);
    assert.doesNotMatch(answer.output.say, /window moved/i, 'a future epoch is not a move the person made');
  });

  test('red: a malformed position proves nothing and is not called a move', async (t) => {
    const frame = await boot({ panelId: 'p-bad-revision', roster: [A] });
    stop(t, frame.session, frame.service);

    wrapEvents(frame.api, (batch) => ({
      ...batch,
      events: batch.events.map((event) =>
        event.type === 'tool_call' && event.callId === 'c-bad-revision'
          ? { ...event, navRevision: -1 }
          : event,
      ),
    }));

    frame.provider.emit('toolCall', {
      callId: 'c-bad-revision',
      name: 'show',
      args: { session: A.title },
    });
    await waitFor('the refusal', () => resultsFor(frame.provider, 'c-bad-revision').length > 0);

    assert.deepEqual(frame.opens, [], 'an invalid position cannot move the screen');
    const [answer] = resultsFor(frame.provider, 'c-bad-revision');
    assert.equal(answer.output.ok, false);
    assert.match(answer.output.say, /could not confirm this request still matches your window/i);
    assert.doesNotMatch(answer.output.say, /window moved/i, 'an invalid position is not proof of a move');
  });

  test('red: a show with no navigation revision opens nothing', async (t) => {
    const frame = await boot({ panelId: 'p-no-revision', roster: [A] });
    stop(t, frame.session, frame.service);

    // The person asks for the move; the record that reaches this window lost
    // its position on the way. It is the same live tool call, not a forgery,
    // so the answer belongs to it; the missing revision is what proves nothing.
    wrapEvents(frame.api, (batch) => ({
      ...batch,
      events: batch.events.map((event) => {
        if (event.type !== 'tool_call' || event.callId !== 'c-no-revision') return event;
        const { navRevision, ...withoutPosition } = event;
        return withoutPosition;
      }),
    }));

    frame.provider.emit('toolCall', {
      callId: 'c-no-revision',
      name: 'show',
      args: { session: A.title },
    });
    await waitFor('the refusal', () => resultsFor(frame.provider, 'c-no-revision').length > 0);

    assert.deepEqual(frame.opens, [], 'a record with no position proves nothing and opens nothing');
    const answers = resultsFor(frame.provider, 'c-no-revision');
    assert.equal(answers.length, 1, 'the call is answered exactly once');
    assert.equal(answers[0].output.ok, false);
    assert.match(answers[0].output.say, /could not confirm this request still matches your window/i);
    assert.doesNotMatch(answers[0].output.say, /window moved/i, 'a missing position is not proof of a move');
    assert.doesNotMatch(answers[0].output.say, /status-notes/, 'and names no session');
  });

  test('red: an unnamed read with no session claims no workspace', async (t) => {
    const frame = await boot({ panelId: 'p-no-session', sessionId: null, roster: [] });
    stop(t, frame.session, frame.service);

    const scope = ownContext(frame.service, 'p-no-session').scope;
    assert.equal(scope.mode, 'session');
    assert.equal(scope.sessionId, null, 'the call holds no session');

    frame.provider.emit('toolCall', { callId: 'c-no-session', name: 'read_reply', args: {} });
    await waitFor('the answer', () => resultsFor(frame.provider, 'c-no-session').length > 0);
    const [answer] = resultsFor(frame.provider, 'c-no-session');

    assert.equal(answer.output.ok, false);
    assert.match(answer.output.say, /no session/i);
    assert.doesNotMatch(answer.output.say, /this workspace|this project/i, 'no reach is claimed');
    assert.equal(frame.opens.length, 0);
  });
});
