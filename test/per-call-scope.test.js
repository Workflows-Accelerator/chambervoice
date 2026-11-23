/**
 * Per-call scope: what one call may reach, chosen in its own window.
 *
 * The contract lives in `shared/protocol.ts` (`CallScope`) and the enforcement
 * in `service/supervision.ts` (`scopeCoversTarget`). These cases drive the
 * shipped panel twice against the real service, so the statements are about
 * what a window does: the default is the session that window has open, Project
 * and Workspace are explicit choices, and a new call starts again at the
 * session. The controller-level cases pin the two things a frame cannot show
 * deterministically: a `show` stranded under a boundary the person left, and a
 * `start_work` that a session scope must refuse.
 *
 * Synthetic data only: fake host, fake provider, fake devices. Nothing here is
 * live evidence about a real OpenChamber host.
 */

import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { makeHost } from './helpers/frame.js';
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

const { CallSession, PanelApi, PANEL_COPY } = await loadPanelBundle();
const { announcements, createToolExecutor } = await loadServerModule();

const PROJECT = '/workspace/code/demo';
const OTHER = '/workspace/code/other';
const settle = (turns = 8) => tick(turns);

async function waitFor(description, predicate, turns = 800) {
  for (let turn = 0; turn < turns; turn += 1) {
    if (predicate()) return;
    await tick(1);
  }
  throw new Error(`timed out waiting for ${description}`);
}

async function waitForWall(description, predicate, budgetMs = 8_000) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`timed out waiting for ${description}`);
}

function ownContext(service, panelId) {
  return service.server.byOwner.get(panelId) ?? null;
}

/** One host session event in the SDK's v1 body shape, over the real route. */
function sessionEventRequest(service, type, options) {
  return service.request({ method: 'POST', path: '/session-events', body: sessionEvent(type, options) });
}

async function openWindow(service, directory, session) {
  const host = makeHost({ service, directory, session });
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

async function press(frame, elementId, expectedLabel) {
  const button = frame.host.dom.element(elementId);
  assert.equal(button.disabled, false, `pressed a disabled ${elementId}`);
  if (expectedLabel !== undefined) {
    assert.equal(frame.host.dom.element('connectLabel').textContent, expectedLabel);
  }
  button.onclick();
  await tick(2);
}

async function pressCall(frame) {
  await press(frame, 'btnConnect', 'Call');
  await waitFor('a live call', () =>
    frame.host.dom.element('connectLabel').textContent === 'Hang up');
  await settle(6);
}

async function pressHangUp(frame) {
  await press(frame, 'btnConnect', 'Hang up');
  await waitFor('Call again', () =>
    frame.host.dom.element('connectLabel').textContent === 'Call');
  await settle(6);
}

async function chooseScope(frame, mode) {
  const select = frame.host.dom.element('scopeSelect');
  select.value = mode;
  select.onchange();
  await settle(12);
}

const scopeOf = (service, panelId) => ownContext(service, panelId)?.scope ?? null;

/** One service, one fake adapter per connect. */
async function boot() {
  const providers = [];
  const service = await bootService({
    createProvider: () => {
      const provider = fakeProvider();
      providers.push(provider);
      return provider;
    },
  });
  return { service, providers };
}

describe('the default scope is the session this window has open', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: two windows in one project, two different open sessions', async () => {
    ({ service, providers } = await boot());
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-one',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'one-notes' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-two',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'two-notes' },
    });

    A = { ...(await openWindow(service, PROJECT, { id: 's-one', title: 'one-notes' })), label: 'A' };
    B = { ...(await openWindow(service, PROJECT, { id: 's-two', title: 'two-notes' })), label: 'B' };
    await pressCall(A);
    await pressCall(B);
  });

  test('each call holds its own session id, never the most recent global one', () => {
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'session',
      sessionId: 's-one',
      directory: PROJECT,
    });
    assert.deepEqual(scopeOf(service, B.panelId), {
      mode: 'session',
      sessionId: 's-two',
      directory: PROJECT,
    });
    assert.notEqual(scopeOf(service, A.panelId).sessionId, scopeOf(service, B.panelId).sessionId);
  });

  test('each call reads its own session and is refused the other one', async () => {
    providers[0].emit('toolCall', {
      callId: 'read-own', name: 'read_reply', args: { session: 'one-notes' },
    });
    await waitFor('A’s own read', () => providers[0].toolResults.length === 1);
    assert.match(JSON.stringify(providers[0].toolResults[0].output), /All nine tools ran/);

    providers[0].emit('toolCall', {
      callId: 'read-neighbour', name: 'read_reply', args: { session: 'two-notes' },
    });
    await waitFor('A’s refused read', () => providers[0].toolResults.length === 2);
    assert.match(JSON.stringify(providers[0].toolResults[1].output), /cannot find a session called/i);

    const reads = service.hostCalls
      .filter((call) => call.name === 'sessions.lastReply')
      .map((call) => call.payload.sessionId);
    assert.deepEqual(reads, ['s-one'], 'only A’s own session reached the host');
    assert.equal(providers[1].toolResults.length, 0);
  });

  test('a write and a permission decision for the neighbour reach no host', async () => {
    await sessionEventRequest(service, 'permission-asked', {
      sessionId: 's-two',
      projectDirectory: PROJECT,
      permission: { requestId: 'perm-two' },
      content: {
        type: 'permission-asked',
        action: 'run the test suite',
        resources: ['Bash'],
        message: null,
      },
    });
    const sendsBefore = service.hostCalls.filter((call) => call.name === 'sessions.send').length;
    const answersBefore = service.hostCalls.filter(
      (call) => call.name === 'sessions.answerPermission',
    ).length;

    providers[0].emit('toolCall', {
      callId: 'tell-neighbour', name: 'tell', args: { session: 'two-notes', message: 'hello' },
    });
    await waitFor('A’s refused tell', () => providers[0].toolResults.length === 3);
    assert.match(JSON.stringify(providers[0].toolResults[2].output), /cannot find a session called/i);

    providers[0].emit('toolCall', {
      callId: 'permit-neighbour',
      name: 'permission',
      args: { session: 'two-notes', decision: 'allow' },
    });
    await waitFor('A’s refused permission', () => providers[0].toolResults.length === 4);
    assert.match(JSON.stringify(providers[0].toolResults[3].output), /cannot find a session called/i);

    assert.equal(
      service.hostCalls.filter((call) => call.name === 'sessions.send').length,
      sendsBefore,
      'no message left the service',
    );
    assert.equal(
      service.hostCalls.filter((call) => call.name === 'sessions.answerPermission').length,
      answersBefore,
      'no permission was answered',
    );
  });

  test('the window shows which session the call reaches', () => {
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'one-notes');
    assert.equal(B.host.dom.element('scopeTarget').textContent, 'two-notes');
  });

  test('a null session is no access, not the whole project', async () => {
    const C = { ...(await openWindow(service, PROJECT, null)), label: 'C' };
    try {
      await pressCall(C);
      assert.deepEqual(scopeOf(service, C.panelId), {
        mode: 'session',
        sessionId: null,
        directory: PROJECT,
      });
      assert.equal(C.host.dom.element('scopeTarget').textContent, PANEL_COPY.scopeNoSession);

      const before = service.hostCalls.filter((call) => call.name === 'sessions.lastReply').length;
      providers[2].emit('toolCall', {
        callId: 'read-null', name: 'read_reply', args: { session: 'one-notes' },
      });
      await waitFor('C’s refused read', () => providers[2].toolResults.length === 1);
      assert.match(JSON.stringify(providers[2].toolResults[0].output), /cannot find a session called/i);
      assert.equal(
        service.hostCalls.filter((call) => call.name === 'sessions.lastReply').length,
        before,
        'a null session reached nothing in the project',
      );
    } finally {
      await C.host.dispose();
    }
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });
});

describe('widening is one call, chosen by the person, and never survives it', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: a call in one session, with a neighbour session in scope only by project', async () => {
    ({ service, providers } = await boot());
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-wide-one',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'wide-one' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-wide-two',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'wide-two' },
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-wide-b',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'wide-b' },
    });
    A = { ...(await openWindow(service, PROJECT, { id: 's-wide-one', title: 'wide-one' })), label: 'A' };
    B = { ...(await openWindow(service, PROJECT, { id: 's-wide-b', title: 'wide-b' })), label: 'B' };
    await pressCall(A);
    await pressCall(B);
  });

  test('Project is a user action, shown in the window, and reaches the whole project', async () => {
    await chooseScope(A, 'project');
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'project',
      sessionId: null,
      directory: PROJECT,
    });
    assert.equal(A.host.dom.element('scopeSelect').value, 'project');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'demo');

    providers[0].emit('toolCall', {
      callId: 'read-project', name: 'read_reply', args: { session: 'wide-two' },
    });
    await waitFor('A’s project read', () => providers[0].toolResults.length === 1);
    assert.match(JSON.stringify(providers[0].toolResults[0].output), /All nine tools ran/);
  });

  test('Workspace is explicit, covers another project, and is this call only', async () => {
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-elsewhere',
      projectDirectory: OTHER,
      content: { type: 'session-created', sessionTitle: 'elsewhere-notes' },
    });
    await chooseScope(A, 'workspace');
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'workspace',
      sessionId: null,
      directory: PROJECT,
    });
    assert.equal(A.host.dom.element('scopeSelect').value, 'workspace');
    assert.equal(A.host.dom.element('scopeTarget').textContent, PANEL_COPY.scopeEverything);

    providers[0].emit('toolCall', {
      callId: 'read-elsewhere', name: 'read_reply', args: { session: 'elsewhere-notes' },
    });
    await waitFor('A’s workspace read', () => providers[0].toolResults.length === 2);
    assert.match(JSON.stringify(providers[0].toolResults[1].output), /All nine tools ran/);

    // B, in the same project, is still session-scoped: A's widening did not
    // widen its neighbour, and the foreign session stays out of B's reach.
    assert.deepEqual(scopeOf(service, B.panelId), {
      mode: 'session',
      sessionId: 's-wide-b',
      directory: PROJECT,
    });
    providers[1].emit('toolCall', {
      callId: 'read-b-elsewhere', name: 'read_reply', args: { session: 'elsewhere-notes' },
    });
    await waitFor('B’s refused read', () => providers[1].toolResults.length === 1);
    assert.match(JSON.stringify(providers[1].toolResults[0].output), /cannot find a session called/i);
  });

  test('a new call starts again at the session, not at the widened scope', async () => {
    await pressHangUp(A);
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'wide-one');

    await pressCall(A);
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'session',
      sessionId: 's-wide-one',
      directory: PROJECT,
    });

    providers[2].emit('toolCall', {
      callId: 'read-after-reset', name: 'read_reply', args: { session: 'elsewhere-notes' },
    });
    await waitFor('the new call’s refused read', () => providers[2].toolResults.length === 1);
    assert.match(JSON.stringify(providers[2].toolResults[0].output), /cannot find a session called/i);
  });

  test('a scope write that names a replaced call is refused, and changes nothing', async () => {
    const before = scopeOf(service, A.panelId);
    const reply = await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: A.panelId },
      body: {
        v: 2,
        action: 'scope',
        payload: {
          callId: 'call-that-is-gone',
          scope: { mode: 'workspace', sessionId: null, directory: null },
        },
      },
    });
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    assert.deepEqual(scopeOf(service, A.panelId), before, 'a stale write did not widen the new call');
  });

  after(async () => {
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });
});

/**
 * News crosses the same boundary as a tool: a session-scoped call hears only
 * its own session, a project-scoped call its project, and a line that no scope
 * covers waits instead of falling into whichever call is left.
 */
describe('announcements follow the same boundary as the tools', () => {
  let service;
  let providers;
  let A;
  let B;

  test('setup: A in one session, B in another, and a third session nobody holds', async () => {
    ({ service, providers } = await boot());
    announcements.clear();
    for (const [sessionId, title] of [
      ['s-ann-one', 'ann-one'],
      ['s-ann-two', 'ann-two'],
      ['s-ann-three', 'ann-three'],
      ['s-ann-four', 'ann-four'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId,
        projectDirectory: PROJECT,
        content: { type: 'session-created', sessionTitle: title },
      });
    }
    A = { ...(await openWindow(service, PROJECT, { id: 's-ann-one', title: 'ann-one' })), label: 'A' };
    B = { ...(await openWindow(service, PROJECT, { id: 's-ann-two', title: 'ann-two' })), label: 'B' };
    await pressCall(A);
    await pressCall(B);
  });

  test('a session-scoped call hears its own session’s news, never its neighbour’s', async () => {
    const aBefore = providers[0].sentText.length;
    const bBefore = providers[1].sentText.length;

    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-ann-two',
      projectDirectory: PROJECT,
      content: { type: 'turn-failed', error: { message: 'synthetic neighbour failure' } },
    });
    await waitForWall('B to speak its own failure', () => providers[1].sentText.length > bBefore);
    assert.match(providers[1].sentText.at(-1).text, /ann-two/);
    assert.equal(providers[0].sentText.length, aBefore, 'A heard nothing about B’s session');
  });

  test('a line outside the scope waits, and arrives when the person widens', async () => {
    const aBefore = providers[0].sentText.length;
    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-ann-three',
      projectDirectory: PROJECT,
      content: { type: 'turn-failed', error: { message: 'unheld session failure' } },
    });

    // The announcer retries on its own clock: give a wrong delivery every
    // chance before asserting the line was held.
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    assert.equal(providers[0].sentText.length, aBefore, 'a session scope did not take the neighbour line');
    assert.equal(providers[1].sentText.length, 1, 'and B, in its own session, did not take it either');

    await chooseScope(A, 'project');
    await waitForWall('A to speak the line its project scope now covers', () =>
      providers[0].sentText.length > aBefore);
    assert.match(providers[0].sentText.at(-1).text, /ann-three/);
  });

  test('narrowing before a held line is spoken keeps holding it', async () => {
    // A is in Project scope. Its own turn is in flight, so a new line is held.
    providers[0].emit('transcript', {
      role: 'assistant', text: 'still talking', turnId: 'turn-held', final: false, timestamp: 5,
    });
    await waitFor('A to be marked as speaking', () => ownContext(service, A.panelId).assistantSpeaking === true);

    const aBefore = providers[0].sentText.length;
    await sessionEventRequest(service, 'turn-failed', {
      sessionId: 's-ann-four',
      projectDirectory: PROJECT,
      content: { type: 'turn-failed', error: { message: 'held while speaking' } },
    });
    await settle(6);
    assert.equal(providers[0].sentText.length, aBefore, 'a busy call holds its own line');

    // The person narrows to the session before the model finishes: the line is
    // re-routed under the new boundary and has no owner, so it stays held.
    await chooseScope(A, 'session');
    providers[0].emit('transcript', {
      role: 'assistant', text: 'still talking', turnId: 'turn-held', final: true, timestamp: 6,
    });
    providers[0].emit('turnComplete', { role: 'assistant', turnId: 'turn-held' });
    await settle(8);
    await new Promise((resolve) => setTimeout(resolve, 1_200));

    assert.equal(providers[0].sentText.length, aBefore, 'the narrowed call did not speak the held line');
    assert.equal(providers[1].sentText.length, 1, 'the other session-scoped call did not take it');
  });

  after(async () => {
    announcements.clear();
    await A.host.dispose();
    await B.host.dispose();
    await service.server.stop();
  });
});

/**
 * The controller-level seam: a `show` the panel is slow to answer, and a
 * verdict the window no longer holds.
 */
function startController(service, { panelId, directory, sessionId, openSession, transport }) {
  const view = makeView();
  const capture = makeCapture(48_000);
  const playback = makePlayback();
  const microphone = makeMicHandle();
  const session = new CallSession({
    api: new PanelApi(transport ?? service.transport({})),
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
  return { session, view };
}

describe('a boundary that moves while an answer is in flight', () => {
  let service;
  let provider;

  async function bootScopeController() {
    provider = fakeProvider();
    service = await bootService({ provider });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-move',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'move-notes' },
    });
  }

  test('a show the panel already holds answers with what happened, once', async () => {
    await bootScopeController();
    const gate = { held: [], release: null };
    const { session } = startController(service, {
      panelId: 'panel-move',
      directory: PROJECT,
      sessionId: 's-move',
      openSession: (sessionId) =>
        new Promise((resolve) => {
          gate.held.push(sessionId);
          gate.release = resolve;
        }),
    });

    await session.start({ directory: PROJECT, sessionId: 's-move', sessionTitle: 'move-notes' });
    await settle(6);
    await session.connect();
    await settle(8);

    provider.emit('toolCall', { callId: 'show-move', name: 'show', args: { session: 'move-notes' } });
    await waitFor('the panel to hold the move', () => gate.held.length === 1);
    assert.equal(gate.held[0], 's-move', 'the show resolved inside the call’s session');

    await session.setScopeMode('workspace');
    await settle(8);
    assert.equal(
      provider.toolResults.filter((entry) => entry.callId === 'show-move').length,
      0,
      'the model is not told the screen stayed still while the window holds the move',
    );
    assert.equal(ownContext(service, 'panel-move').scope.mode, 'workspace');

    // The panel finally answers the record it was holding. The move happened,
    // so the answer says so, and it is the only verdict for this call.
    gate.release();
    await settle(12);
    const verdicts = provider.toolResults.filter((entry) => entry.callId === 'show-move');
    assert.equal(verdicts.length, 1, 'one verdict per tool call');
    assert.doesNotMatch(verdicts[0].output.say, /did not move/i);
    assert.match(verdicts[0].output.say, /screen moved before/i);
    assert.doesNotMatch(verdicts[0].output.say, /move-notes/, 'the widened call does not repeat the old title');

    session.dispose();
    await service.server.stop();
  });

  test('a navigation pushes the new session id and bumps the epoch', async () => {
    await bootScopeController();
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-next',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'next-notes' },
    });
    const { session } = startController(service, {
      panelId: 'panel-nav',
      directory: PROJECT,
      sessionId: 's-move',
      openSession: async () => {},
    });
    await session.start({ directory: PROJECT, sessionId: 's-move', sessionTitle: 'move-notes' });
    await settle(6);
    await session.connect();
    await settle(8);

    const epochBefore = ownContext(service, 'panel-nav').scopeEpoch;
    await session.applyHostContext({ directory: PROJECT, sessionId: 's-next', sessionTitle: 'next-notes' });
    await settle(10);

    assert.deepEqual(ownContext(service, 'panel-nav').scope, {
      mode: 'session',
      sessionId: 's-next',
      directory: PROJECT,
    });
    assert.ok(
      ownContext(service, 'panel-nav').scopeEpoch > epochBefore,
      'the epoch moved with the boundary',
    );

    provider.emit('toolCall', {
      callId: 'read-next', name: 'read_reply', args: { session: 'next-notes' },
    });
    await waitFor('the read after navigation', () => provider.toolResults.length === 1);
    assert.match(JSON.stringify(provider.toolResults[0].output), /All nine tools ran/);

    session.dispose();
    await service.server.stop();
  });

  test('a navigation that lands during connect is pushed when the call goes live', async () => {
    await bootScopeController();
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-second',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'second-notes' },
    });

    // Hold the connect reply the way a slow network does, navigate in the
    // window meanwhile, and let the reply land afterwards.
    const base = service.transport({});
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const transport = async (call) => {
      if (call.body?.action === 'connect-confirmed') await gate;
      return base(call);
    };
    const { session } = startController(service, {
      panelId: 'panel-race',
      directory: PROJECT,
      sessionId: 's-move',
      openSession: async () => {},
      transport,
    });
    await session.start({ directory: PROJECT, sessionId: 's-move', sessionTitle: 'move-notes' });
    await settle(6);
    const connecting = session.connect();
    await settle(4);
    await session.applyHostContext({
      directory: PROJECT,
      sessionId: 's-second',
      sessionTitle: 'second-notes',
    });
    release();
    await connecting;
    await settle(10);

    assert.deepEqual(
      scopeOf(service, 'panel-race'),
      { mode: 'session', sessionId: 's-second', directory: PROJECT },
      'the live call follows the window it belongs to, not the session it dialled',
    );

    session.dispose();
    await service.server.stop();
  });

  test('start_work in session scope is refused, with the choice that would allow it', async () => {
    await bootScopeController();
    const { session } = startController(service, {
      panelId: 'panel-start',
      directory: PROJECT,
      sessionId: 's-move',
      openSession: async () => {},
    });
    await session.start({ directory: PROJECT, sessionId: 's-move', sessionTitle: 'move-notes' });
    await settle(6);
    await session.connect();
    await settle(8);

    provider.emit('toolCall', {
      callId: 'start-blocked', name: 'start_work', args: { task: 'add a test' },
    });
    await waitFor('the refused start', () => provider.toolResults.length === 1);
    const output = provider.toolResults[0].output;
    assert.equal(output.ok, false);
    assert.match(output.say, /choose project or workspace/i);
    assert.equal(
      service.hostCalls.filter((call) => call.name === 'sessions.start').length,
      0,
      'no session was created outside the call’s scope',
    );

    session.dispose();
    await service.server.stop();
  });
});

/**
 * Three regressions reported after the per-call scope revision. Each one is a
 * boundary that did not hold: an idle status read that restored the previous
 * call's scope, a window that stated no scope and still got Project, and a host
 * read whose result outlived the boundary that allowed it.
 *
 * The panel case drives the committed frame bundle so the real 15 s interval is
 * the thing advanced, not a controller method standing in for it.
 */
describe('an idle status read cannot restore the previous call’s scope', () => {
  test('the panel’s own 15 s poll between Hang up and Call cannot re-widen the next call', async (t) => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-reset',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'reset-notes' },
    });
    const A = await openWindow(service, PROJECT, { id: 's-reset', title: 'reset-notes' });
    t.after(async () => {
      await A.host.dispose();
      await service.server.stop();
    });
    await pressCall(A);
    await chooseScope(A, 'workspace');
    assert.equal(scopeOf(service, A.panelId).mode, 'workspace');

    await pressHangUp(A);
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'reset-notes');

    // The frame records intervals instead of scheduling them; run the callback
    // the browser would run 15 s after attach.
    const statusTimer = A.host.intervals.find((entry) => entry.ms === 15_000);
    assert.ok(statusTimer, 'the panel scheduled its status read');
    const statusReads = () =>
      service.requests.filter((request) => request.method === 'GET' && request.path === '/status').length;
    const before = statusReads();
    statusTimer.fn();
    await waitFor('the idle status read', () => statusReads() > before);
    await settle(20);

    assert.equal(
      A.host.dom.element('scopeSelect').value,
      'session',
      'the idle status read did not restore the old call’s scope',
    );
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'reset-notes');

    await pressCall(A);
    assert.deepEqual(
      scopeOf(service, A.panelId),
      { mode: 'session', sessionId: 's-reset', directory: PROJECT },
      'the next call started at the open session, not at the last call’s Workspace',
    );
  });
});

describe('a window that states no scope is not given Project', () => {
  const control = (service, action, payload, panel) =>
    service.request({
      method: 'POST',
      path: '/control',
      ...(panel ? { query: { panel } } : {}),
      body: { v: 2, action, payload },
    });

  test('attach and connect without scope are refused with actionable reload guidance', async (t) => {
    const service = await bootService({ provider: fakeProvider() });
    t.after(() => service.server.stop());
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-legacy-a',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'legacy-alpha' },
    });

    // Exactly what a cached 2.0.0 panel sends: a named directory, no scope.
    const attach = await control(
      service,
      'attach',
      { panelId: 'old-panel', appVersion: '2.0.0', directory: PROJECT },
      'old-panel',
    );
    assert.notEqual(attach.status, 200, 'an unscoped attach is refused, not served as Project');
    assert.equal(attach.body.code, 'PANEL_UPDATE_REQUIRED');
    assert.match(attach.body.message, /reload/i, 'the refusal says what to do');
    assert.equal(ownContext(service, 'old-panel'), null, 'a refused window owns no project context');

    const status = await service.request({
      method: 'GET',
      path: '/status',
      query: { panel: 'old-panel' },
    });
    assert.deepEqual(status.body.scope, { mode: 'session', sessionId: null, directory: null });

    // A service restart can leave a cached panel that skips attach: connect is
    // the same handshake and must not be the wider path back in.
    const connect = await control(service, 'connect', { directory: PROJECT }, 'old-panel');
    assert.notEqual(connect.status, 200, 'an unscoped connect is refused, not served as Project');
    assert.equal(connect.body.code, 'PANEL_UPDATE_REQUIRED');
    assert.match(connect.body.message, /reload/i);
  });

  test('a current panel’s explicit Project choice still reaches the project', async (t) => {
    const service = await bootService({ provider: fakeProvider() });
    t.after(() => service.server.stop());
    for (const [id, title] of [
      ['s-current-a', 'current-alpha'],
      ['s-current-b', 'current-beta'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId: id,
        projectDirectory: PROJECT,
        content: { type: 'session-created', sessionTitle: title },
      });
    }
    const scope = { mode: 'project', sessionId: null, directory: PROJECT };
    const attached = await control(
      service,
      'attach',
      { panelId: 'project-panel', appVersion: '2.1.0', directory: PROJECT, scope, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      'project-panel',
    );
    assert.equal(attached.status, 200, attached.text);
    const connected = await control(
      service,
      'connect',
      { directory: PROJECT, scope, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      'project-panel',
    );
    assert.equal(connected.status, 200, connected.text);
    assert.deepEqual(scopeOf(service, 'project-panel'), scope);

    const provider = service.provider;
    provider.emit('toolCall', {
      callId: 'project-neighbour', name: 'read_reply', args: { session: 'current-beta' },
    });
    await waitFor('the project read', () => provider.toolResults.length === 1);
    assert.equal(provider.toolResults[0].output.ok, true, JSON.stringify(provider.toolResults[0].output));
    assert.match(JSON.stringify(provider.toolResults[0].output), /current-beta/);
  });
});

describe('a service tool cannot outlive the boundary that allowed it', () => {
  const control = (service, action, payload, panel) =>
    service.request({
      method: 'POST',
      path: '/control',
      ...(panel ? { query: { panel } } : {}),
      body: { v: 2, action, payload },
    });
  const WIDE = { mode: 'workspace', sessionId: null, directory: PROJECT };

  async function bootWide(panelId) {
    const { service, providers } = await boot();
    for (const [id, directory, title] of [
      ['s-late-a', PROJECT, 'late-alpha'],
      ['s-late-b', OTHER, 'late-beta'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId: id,
        projectDirectory: directory,
        content: { type: 'session-created', sessionTitle: title },
      });
    }
    const attached = await control(
      service,
      'attach',
      { panelId, appVersion: '2.1.0', directory: PROJECT, scope: WIDE, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      panelId,
    );
    assert.equal(attached.status, 200, attached.text);
    const connected = await control(service, 'connect', { directory: PROJECT, scope: WIDE, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' }, panelId);
    assert.equal(connected.status, 200, connected.text);
    assert.equal(providers.length, 1);
    return { service, providers, provider: providers[0] };
  }

  test('a foreign read that completes after narrowing delivers no foreign content', async (t) => {
    const { service, provider } = await bootWide('late-read');
    t.after(() => service.server.stop());
    const callId = ownContext(service, 'late-read').call.callId;

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let parked = false;
    const original = service.host.sessions.lastReply;
    service.host.sessions.lastReply = async (sessionId) => {
      if (sessionId === 's-late-b') {
        parked = true;
        await gate;
      }
      return original(sessionId);
    };

    provider.emit('toolCall', {
      callId: 'late-foreign', name: 'read_reply', args: { session: 'late-beta' },
    });
    await waitFor('the parked foreign read', () => parked);

    const narrowed = await control(
      service,
      'scope',
      {
        scope: { mode: 'session', sessionId: 's-late-a', directory: PROJECT },
        callId,
        intent: 1,
      },
      'late-read',
    );
    assert.equal(narrowed.status, 200, narrowed.text);
    release();
    await waitFor('the stale settlement', () =>
      provider.toolResults.some((entry) => entry.callId === 'late-foreign'));

    const stale = provider.toolResults.find((entry) => entry.callId === 'late-foreign').output;
    assert.equal(stale.ok, false);
    assert.match(stale.say, /changed what this call can reach/i);
    const staleWire = JSON.stringify(stale);
    assert.equal(staleWire.includes('late-beta'), false, 'the foreign title never reached the provider');
    assert.equal(staleWire.includes('All nine tools ran'), false, 'the foreign reply never reached the provider');

    // The narrowed call can still read the session it does hold.
    provider.emit('toolCall', {
      callId: 'current-read', name: 'read_reply', args: { session: 'late-alpha' },
    });
    await waitFor('the current read', () =>
      provider.toolResults.some((entry) => entry.callId === 'current-read'));
    const current = provider.toolResults.find((entry) => entry.callId === 'current-read').output;
    assert.equal(current.ok, true);
    assert.match(JSON.stringify(current), /late-alpha/);
  });

  test('a read that completes after its call was replaced is not delivered', async (t) => {
    const { service, providers, provider } = await bootWide('late-replaced');
    t.after(() => service.server.stop());

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let parked = false;
    const original = service.host.sessions.lastReply;
    service.host.sessions.lastReply = async (sessionId) => {
      if (sessionId === 's-late-b') {
        parked = true;
        await gate;
      }
      return original(sessionId);
    };

    provider.emit('toolCall', {
      callId: 'late-replaced-read', name: 'read_reply', args: { session: 'late-beta' },
    });
    await waitFor('the parked read', () => parked);

    const oldCallId = ownContext(service, 'late-replaced').call.callId;
    const ended = await control(service, 'disconnect', {}, 'late-replaced');
    assert.equal(ended.status, 200, ended.text);
    const next = await control(
      service,
      'connect',
      { directory: PROJECT, scope: { mode: 'session', sessionId: 's-late-a', directory: PROJECT }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      'late-replaced',
    );
    assert.equal(next.status, 200, next.text);
    assert.equal(typeof ownContext(service, 'late-replaced').call.callId, 'string');
    assert.notEqual(ownContext(service, 'late-replaced').call.callId, oldCallId);

    release();
    await settle(30);

    const delivered = [provider, ...providers.slice(1)].some((entry) =>
      entry.toolResults.some((result) => result.callId === 'late-replaced-read'));
    assert.equal(delivered, false, 'a replaced call received no result from the old boundary');
  });

  test('two windows stay independent through one window’s widening and narrowing', async (t) => {
    const { service, providers } = await boot();
    t.after(() => service.server.stop());
    for (const [id, title] of [
      ['s-ind-a', 'ind-alpha'],
      ['s-ind-b', 'ind-beta'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId: id,
        projectDirectory: PROJECT,
        content: { type: 'session-created', sessionTitle: title },
      });
    }
    const open = async (panelId, sessionId, title) => {
      const scope = { mode: 'session', sessionId, directory: PROJECT };
      const attached = await control(
        service,
        'attach',
        { panelId, appVersion: '2.1.0', directory: PROJECT, scope, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
        panelId,
      );
      assert.equal(attached.status, 200, attached.text);
      const connected = await control(service, 'connect', { directory: PROJECT, scope, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' }, panelId);
      assert.equal(connected.status, 200, connected.text);
    };
    await open('ind-a', 's-ind-a', 'ind-alpha');
    await open('ind-b', 's-ind-b', 'ind-beta');

    const widened = await control(
      service,
      'scope',
      {
        scope: { mode: 'workspace', sessionId: null, directory: PROJECT },
        callId: ownContext(service, 'ind-a').call.callId,
        intent: 1,
      },
      'ind-a',
    );
    assert.equal(widened.status, 200, widened.text);
    assert.equal(scopeOf(service, 'ind-a').mode, 'workspace');
    assert.deepEqual(
      scopeOf(service, 'ind-b'),
      { mode: 'session', sessionId: 's-ind-b', directory: PROJECT },
      'the neighbour did not inherit the widening',
    );

    const narrowed = await control(
      service,
      'scope',
      {
        scope: { mode: 'session', sessionId: 's-ind-a', directory: PROJECT },
        callId: ownContext(service, 'ind-a').call.callId,
        intent: 2,
      },
      'ind-a',
    );
    assert.equal(narrowed.status, 200, narrowed.text);
    assert.deepEqual(scopeOf(service, 'ind-b'), {
      mode: 'session',
      sessionId: 's-ind-b',
      directory: PROJECT,
    });

    providers[1].emit('toolCall', {
      callId: 'ind-b-own', name: 'read_reply', args: { session: 'ind-beta' },
    });
    await waitFor('B’s own read', () => providers[1].toolResults.length === 1);
    assert.equal(providers[1].toolResults[0].output.ok, true);

    providers[1].emit('toolCall', {
      callId: 'ind-b-foreign', name: 'read_reply', args: { session: 'ind-alpha' },
    });
    await waitFor('B’s refused read', () => providers[1].toolResults.length === 2);
    assert.match(providers[1].toolResults[1].output.say, /cannot find a session called/i);
  });
});

/**
 * A `/status` reply describes the call the service computed it for. After a
 * redial that call no longer exists: adopting its scope repaints access the new
 * call never had, and the next navigation pushes the repainted boundary to the
 * service. The epoch closes the same-call version — a reply computed before a
 * newer choice is older truth. A fresh reply still lands.
 */
describe('a delayed status reply cannot repaint a live call’s scope', () => {
  async function bootPanel(t, { sessionId, sessionTitle, directory = PROJECT }) {
    const service = await bootService({ createProvider: () => fakeProvider() });
    await sessionEventRequest(service, 'session-created', {
      sessionId,
      projectDirectory: directory,
      content: { type: 'session-created', sessionTitle },
    });

    const base = service.transport({});
    const hold = {
      wanted: false,
      parked: false,
      scopeWanted: false,
      scopeParked: false,
    };
    let release = null;
    let releaseScope = null;
    const transport = async (call) => {
      if (hold.wanted && call.method === 'GET' && call.path === '/status') {
        hold.wanted = false;
        const answer = await base(call);
        hold.parked = true;
        await new Promise((resolve) => {
          release = resolve;
        });
        return answer;
      }
      if (hold.scopeWanted && call.method === 'POST' && call.path === '/control') {
        const action = JSON.parse(call.body ?? '{}').action;
        if (action === 'scope') {
          hold.scopeWanted = false;
          const answer = await base(call);
          hold.scopeParked = true;
          await new Promise((resolve) => {
            releaseScope = resolve;
          });
          return answer;
        }
      }
      return base(call);
    };

    const panelId = `delayed-status-${sessionId}`;
    const view = makeView();
    const session = new CallSession({
      api: new PanelApi(transport),
      view,
      openMicrophone: async () => makeMicHandle().handle,
      storage: { get: async () => undefined, set: async () => {} },
      openSession: async () => {},
      createCaptureContext: () => makeCapture(48_000).context,
      createPlaybackContext: () => makePlayback().context,
      panelId,
      pollTimeoutMs: 1,
      pollBackoffMs: 1,
      statusIntervalMs: 3_600_000,
      retryDelaysMs: [2_000],
      interruptRetryMs: 1,
    });
    t.after(async () => {
      session.dispose();
      await service.server.stop();
    });

    await session.start({ directory, sessionId, sessionTitle });
    await settle(8);
    return {
      service,
      session,
      view,
      panelId,
      hold,
      releaseHeld: () => release?.(),
      releaseScopeHeld: () => releaseScope?.(),
    };
  }

  const WIDE = { mode: 'workspace', sessionId: null, directory: PROJECT };

  test('a reply from the ended call is not adopted after redial, and navigation sends only the new session', async (t) => {
    const { service, session, view, panelId, hold, releaseHeld } = await bootPanel(t, {
      sessionId: 's-redial-a',
      sessionTitle: 'redial-alpha',
    });

    await session.connect();
    await settle(12);
    await session.setScopeMode('workspace');
    await settle(12);
    assert.deepEqual(view.scope, WIDE);
    assert.deepEqual(scopeOf(service, panelId), WIDE);

    hold.wanted = true;
    const stale = session.refreshStatus();
    await waitFor('the parked status', () => hold.parked);

    await session.disconnect();
    await settle(8);
    await session.connect();
    await settle(12);
    assert.deepEqual(
      view.scope,
      { mode: 'session', sessionId: 's-redial-a', directory: PROJECT },
      'the new call started at its session',
    );
    assert.deepEqual(scopeOf(service, panelId), {
      mode: 'session',
      sessionId: 's-redial-a',
      directory: PROJECT,
    });

    releaseHeld();
    await stale;
    await settle(12);
    assert.deepEqual(
      view.scope,
      { mode: 'session', sessionId: 's-redial-a', directory: PROJECT },
      'the ended call’s reply did not repaint access',
    );
    assert.deepEqual(
      scopeOf(service, panelId),
      { mode: 'session', sessionId: 's-redial-a', directory: PROJECT },
      'the service was not reissued the old boundary',
    );

    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-redial-b',
      projectDirectory: OTHER,
      content: { type: 'session-created', sessionTitle: 'redial-beta' },
    });
    await session.applyHostContext({ directory: OTHER, sessionId: 's-redial-b', sessionTitle: 'redial-beta' });
    await settle(12);
    assert.deepEqual(
      view.scope,
      { mode: 'session', sessionId: 's-redial-b', directory: OTHER },
      'navigation kept the call at the session, not at the stale Workspace',
    );
    assert.deepEqual(
      scopeOf(service, panelId),
      { mode: 'session', sessionId: 's-redial-b', directory: OTHER },
      'the stale Workspace was not reissued to the service on navigation',
    );
  });

  test('an older status within one call does not undo a narrowing, and a fresh readback still lands', async (t) => {
    const { service, session, view, panelId, hold, releaseHeld } = await bootPanel(t, {
      sessionId: 's-narrow-a',
      sessionTitle: 'narrow-alpha',
    });

    await session.connect();
    await settle(12);
    await session.setScopeMode('workspace');
    await settle(12);
    assert.equal(view.scope.mode, 'workspace');

    hold.wanted = true;
    const stale = session.refreshStatus();
    await waitFor('the parked widening', () => hold.parked);

    await session.setScopeMode('session');
    await settle(12);
    assert.deepEqual(view.scope, {
      mode: 'session',
      sessionId: 's-narrow-a',
      directory: PROJECT,
    });

    releaseHeld();
    await stale;
    await settle(12);
    assert.deepEqual(
      view.scope,
      { mode: 'session', sessionId: 's-narrow-a', directory: PROJECT },
      'the reply computed before the narrowing did not restore Workspace',
    );
    assert.equal(scopeOf(service, panelId).mode, 'session');

    // A newer reply still lands: the service now holds Project, and a fresh
    // read adopts it rather than freezing the panel on its last choice.
    const direct = await service.request({
      method: 'POST',
      path: '/control',
      query: { panel: panelId },
      body: {
        v: 2,
        action: 'scope',
        payload: {
          scope: { mode: 'project', sessionId: null, directory: PROJECT },
          callId: ownContext(service, panelId).call.callId,
          intent: (ownContext(service, panelId)?.scopeIntent ?? 0) + 1,
        },
      },
    });
    assert.equal(direct.status, 200, direct.text);
    await session.refreshStatus();
    await settle(12);
    assert.deepEqual(view.scope, { mode: 'project', sessionId: null, directory: PROJECT });
    assert.equal(scopeOf(service, panelId).mode, 'project');
  });

  test('a scope push parked across a redial cannot repaint the new call', async (t) => {
    const { service, session, view, panelId, hold, releaseScopeHeld } = await bootPanel(t, {
      sessionId: 's-push-a',
      sessionTitle: 'push-alpha',
    });

    await session.connect();
    await settle(12);
    await session.setScopeMode('workspace');
    await settle(12);

    hold.scopeWanted = true;
    const parkedPush = session.setScopeMode('project');
    await waitFor('the parked scope push', () => hold.scopeParked);

    await session.disconnect();
    await settle(8);
    await session.connect();
    await settle(12);
    assert.equal(view.scope.mode, 'session');

    releaseScopeHeld();
    await parkedPush;
    await settle(12);
    assert.deepEqual(
      view.scope,
      { mode: 'session', sessionId: 's-push-a', directory: PROJECT },
      'the ended call’s scope reply did not repaint the new call',
    );
    assert.deepEqual(scopeOf(service, panelId), {
      mode: 'session',
      sessionId: 's-push-a',
      directory: PROJECT,
    });
  });
});

/**
 * Settlement after the boundary moved. A read is content and can be dropped. An
 * action that already reached the host cannot be retracted: saying it failed
 * invites a second send, and saying it was "left out" claims a cancellation
 * that did not happen. A worktree made just before a narrowing is a side effect
 * too; it stays on disk and is reported for cleanup, never removed under the
 * new boundary.
 */
describe('a late action is settled by what actually happened', () => {
  const WIDE = { mode: 'workspace', sessionId: null, directory: PROJECT };
  const SESSION = { mode: 'session', sessionId: 's-settle-a', directory: PROJECT };
  const control = (service, action, payload, panel) =>
    service.request({
      method: 'POST',
      path: '/control',
      ...(panel ? { query: { panel } } : {}),
      body: { v: 2, action, payload },
    });

  async function bootAction(panelId) {
    const { service, providers } = await boot();
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-settle-a',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'settle-alpha' },
    });
    const attached = await control(
      service,
      'attach',
      { panelId, appVersion: '2.1.0', directory: PROJECT, scope: WIDE, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      panelId,
    );
    assert.equal(attached.status, 200, attached.text);
    const connected = await control(service, 'connect', { directory: PROJECT, scope: WIDE, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' }, panelId);
    assert.equal(connected.status, 200, connected.text);
    return { service, provider: providers[0], callId: ownContext(service, panelId).call.callId };
  }

  function parkSend(service, outcome) {
    const state = { parked: false, release: null, calls: 0 };
    const gate = new Promise((resolve) => {
      state.release = resolve;
    });
    service.host.sessions.send = async () => {
      state.calls += 1;
      state.parked = true;
      await gate;
      if (outcome === 'reject') throw new Error('the host socket reset');
      return { sent: true };
    };
    return state;
  }

  /** A permission decision the host answers with a refusal or a lost socket. */
  function parkPermission(service, outcome) {
    const state = { parked: false, release: null, calls: 0 };
    const gate = new Promise((resolve) => {
      state.release = resolve;
    });
    service.host.sessions.answerPermission = async () => {
      state.calls += 1;
      state.parked = true;
      await gate;
      if (outcome === 'not-found') {
        const error = new Error('that permission is gone');
        error.code = 'NOT_FOUND';
        throw error;
      }
      throw new Error('the host socket reset');
    };
    return state;
  }

  test('a tell that reached the host is reported as done once, without its content or a retry', async (t) => {
    const { service, provider, callId } = await bootAction('settle-tell');
    t.after(() => service.server.stop());
    const send = parkSend(service, 'ok');

    provider.emit('toolCall', {
      callId: 'settle-tell-1',
      name: 'tell',
      args: { session: 'settle-alpha', message: 'ship it quietly' },
    });
    await waitFor('the parked tell', () => send.parked);

    const narrowed = await control(service, 'scope', { scope: SESSION, callId, intent: 1 }, 'settle-tell');
    assert.equal(narrowed.status, 200, narrowed.text);
    send.release();

    await waitFor('the settlement', () =>
      provider.toolResults.some((entry) => entry.callId === 'settle-tell-1'));
    const output = provider.toolResults.find((entry) => entry.callId === 'settle-tell-1').output;
    assert.equal(output.ok, true, 'a side effect that happened is not reported as a failure');
    assert.doesNotMatch(output.say, /retry|try again|left that out/i);
    const wire = JSON.stringify(output);
    assert.equal(wire.includes('settle-alpha'), false, 'the stale session title never reached the provider');
    assert.equal(wire.includes('ship it quietly'), false, 'the stale message never reached the provider');
    assert.equal(send.calls, 1, 'one dispatch, no duplicate');
  });

  test('a tell whose outcome is unknown is neither success nor an invitation to retry', async (t) => {
    const { service, provider, callId } = await bootAction('settle-unknown');
    t.after(() => service.server.stop());
    const send = parkSend(service, 'reject');

    provider.emit('toolCall', {
      callId: 'settle-unknown-1',
      name: 'tell',
      args: { session: 'settle-alpha', message: 'ship it quietly' },
    });
    await waitFor('the parked tell', () => send.parked);

    const narrowed = await control(service, 'scope', { scope: SESSION, callId, intent: 1 }, 'settle-unknown');
    assert.equal(narrowed.status, 200, narrowed.text);
    send.release();

    await waitFor('the settlement', () =>
      provider.toolResults.some((entry) => entry.callId === 'settle-unknown-1'));
    const output = provider.toolResults.find((entry) => entry.callId === 'settle-unknown-1').output;
    assert.equal(output.ok, false);
    assert.match(output.say, /cannot confirm/i, 'an unknown outcome is stated as unknown');
    assert.doesNotMatch(output.say, /went through|finished|sent to|retry|try again/i);
    const wire = JSON.stringify(output);
    assert.equal(wire.includes('settle-alpha'), false);
    assert.equal(wire.includes('ship it quietly'), false);
    assert.equal(send.calls, 1, 'one dispatch, no duplicate');
  });

  test('a permission the host says was already answered is reported as the non-action it was', async (t) => {
    const { service, provider, callId } = await bootAction('settle-perm-answered');
    t.after(() => service.server.stop());
    await sessionEventRequest(service, 'permission-asked', {
      sessionId: 's-settle-a',
      projectDirectory: PROJECT,
      permission: { requestId: 'perm-settle' },
      content: {
        type: 'permission-asked',
        action: 'run the test suite',
        resources: ['Bash'],
        message: null,
      },
    });
    const answer = parkPermission(service, 'not-found');

    provider.emit('toolCall', {
      callId: 'settle-perm-1',
      name: 'permission',
      args: { session: 'settle-alpha', decision: 'allow' },
    });
    await waitFor('the parked permission', () => answer.parked);

    const narrowed = await control(
      service,
      'scope',
      { scope: SESSION, callId, intent: 1 },
      'settle-perm-answered',
    );
    assert.equal(narrowed.status, 200, narrowed.text);
    answer.release();

    await waitFor('the settlement', () =>
      provider.toolResults.some((entry) => entry.callId === 'settle-perm-1'));
    const output = provider.toolResults.find((entry) => entry.callId === 'settle-perm-1').output;
    assert.equal(output.ok, false, 'a permission nobody answered here is not a success');
    assert.match(output.say, /already answered/i, 'the host-confirmed refusal is stated as definite');
    assert.doesNotMatch(
      output.say,
      /cannot confirm|went through|retry|try again/i,
      'a confirmed non-action implies neither success, nor doubt, nor a retry',
    );
    assert.equal(JSON.stringify(output).includes('settle-alpha'), false);
    assert.equal(JSON.stringify(output).includes('run the test suite'), false);
    assert.equal(answer.calls, 1, 'one dispatch, no duplicate');
  });

  test('a stop the host found nothing running for is reported as the non-action it was', async (t) => {
    const { service, provider, callId } = await bootAction('settle-stop-idle');
    t.after(() => service.server.stop());
    const state = { parked: false, release: null, calls: 0 };
    const gate = new Promise((resolve) => {
      state.release = resolve;
    });
    service.host.sessions.stop = async () => {
      state.calls += 1;
      state.parked = true;
      await gate;
      return { stopped: false };
    };

    provider.emit('toolCall', {
      callId: 'settle-stop-1',
      name: 'turn',
      args: { session: 'settle-alpha', action: 'stop' },
    });
    await waitFor('the parked stop', () => state.parked);

    const narrowed = await control(
      service,
      'scope',
      { scope: SESSION, callId, intent: 1 },
      'settle-stop-idle',
    );
    assert.equal(narrowed.status, 200, narrowed.text);
    state.release();

    await waitFor('the settlement', () =>
      provider.toolResults.some((entry) => entry.callId === 'settle-stop-1'));
    const output = provider.toolResults.find((entry) => entry.callId === 'settle-stop-1').output;
    assert.equal(output.ok, false, 'a stop that stopped nothing is not a success');
    assert.match(output.say, /nothing was running/i, 'the host-confirmed non-action is stated as definite');
    assert.doesNotMatch(output.say, /cannot confirm|went through|retry|try again/i);
    assert.equal(JSON.stringify(output).includes('settle-alpha'), false);
    assert.equal(state.calls, 1, 'one dispatch, no duplicate');
  });

  test('a permission whose reply never arrived stays unknown after the boundary moved', async (t) => {
    const { service, provider, callId } = await bootAction('settle-perm-unknown');
    t.after(() => service.server.stop());
    await sessionEventRequest(service, 'permission-asked', {
      sessionId: 's-settle-a',
      projectDirectory: PROJECT,
      permission: { requestId: 'perm-unknown' },
      content: {
        type: 'permission-asked',
        action: 'run the test suite',
        resources: ['Bash'],
        message: null,
      },
    });
    const answer = parkPermission(service, 'lost');

    provider.emit('toolCall', {
      callId: 'settle-perm-2',
      name: 'permission',
      args: { session: 'settle-alpha', decision: 'allow' },
    });
    await waitFor('the parked permission', () => answer.parked);

    const narrowed = await control(
      service,
      'scope',
      { scope: SESSION, callId, intent: 1 },
      'settle-perm-unknown',
    );
    assert.equal(narrowed.status, 200, narrowed.text);
    answer.release();

    await waitFor('the settlement', () =>
      provider.toolResults.some((entry) => entry.callId === 'settle-perm-2'));
    const output = provider.toolResults.find((entry) => entry.callId === 'settle-perm-2').output;
    assert.equal(output.ok, false);
    assert.match(output.say, /cannot confirm/i, 'a lost reply is still unknown, not a non-action');
    assert.doesNotMatch(output.say, /already answered|nothing was running|went through|retry|try again/i);
    assert.equal(answer.calls, 1, 'one dispatch, no duplicate');
  });

  test('a worktree made just before a narrowing is preserved and reported for cleanup', async () => {
    const state = {
      scope: { mode: 'project', sessionId: null, directory: PROJECT },
      epoch: 1,
    };
    const calls = { add: 0, remove: 0, start: 0 };
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const results = [];

    const executor = createToolExecutor({
      host: {
        sessions: {
          start: async () => {
            calls.start += 1;
            return { sessionId: 's-new', directory: `${PROJECT}/.worktrees/fix-thing`, title: 'Voice' };
          },
          send: async () => ({ sent: true }),
        },
      },
      transport: {
        panelAvailable: () => false,
        emitToolCall: () => {},
        sendToolResult: async (callId, output) => {
          results.push({ callId, output });
        },
        emitToolTranscript: () => {},
        emitToolError: () => {},
      },
      provider: () => null,
      directory: () => PROJECT,
      scope: () => state.scope,
      scopeEpoch: () => state.epoch,
      stillCurrent: () => true,
      gate: () => ({ on: 'open', deadline: null }),
      worktree: {
        add: async () => {
          calls.add += 1;
          await gate;
          return { kind: 'made', directory: `${PROJECT}/.worktrees/fix-thing` };
        },
        remove: async () => {
          calls.remove += 1;
          return true;
        },
      },
    });

    const running = executor.execute({
      callId: 'settle-worktree',
      name: 'start_work',
      args: { task: 'do the thing', worktree: 'fix-thing' },
    });
    await waitFor('the parked worktree', () => calls.add === 1);

    state.scope = { mode: 'session', sessionId: 's-settle-a', directory: PROJECT };
    state.epoch = 2;
    release();
    await running;

    assert.equal(calls.remove, 0, 'no worktree or branch was deleted under the new boundary');
    assert.equal(calls.start, 0, 'no session was started after the narrowing');
    assert.equal(results.length, 1);
    const output = results[0].output;
    assert.equal(output.ok, false);
    assert.match(output.say, /worktree/i, 'the pending cleanup is reported');
    assert.match(output.say, /clean/i);
    const wire = JSON.stringify(output);
    assert.equal(wire.includes('fix-thing'), false, 'the caller’s worktree name did not leak');
    assert.equal(wire.includes('do the thing'), false, 'the caller’s task did not leak');
  });

  test('a start that reached the host is reported as done once, without its task or a retry', async () => {
    const state = {
      scope: { mode: 'project', sessionId: null, directory: PROJECT },
      epoch: 1,
    };
    const calls = { start: 0, remove: 0 };
    const results = [];
    let parked = false;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });

    const executor = createToolExecutor({
      host: {
        sessions: {
          start: async (input) => {
            calls.start += 1;
            parked = true;
            await gate;
            return { sessionId: 's-new', directory: PROJECT, title: input.title };
          },
        },
      },
      transport: {
        panelAvailable: () => false,
        emitToolCall: () => {},
        sendToolResult: async (callId, output) => {
          results.push({ callId, output });
        },
        emitToolTranscript: () => {},
        emitToolError: () => {},
      },
      provider: () => null,
      directory: () => PROJECT,
      scope: () => state.scope,
      scopeEpoch: () => state.epoch,
      stillCurrent: () => true,
      gate: () => ({ on: 'open', deadline: null }),
      worktree: {
        add: async () => ({ kind: 'made', directory: `${PROJECT}/.worktrees/fix-thing` }),
        remove: async () => {
          calls.remove += 1;
          return true;
        },
      },
    });

    const running = executor.execute({
      callId: 'settle-start',
      name: 'start_work',
      args: { task: 'do the thing', worktree: 'fix-thing' },
    });
    await waitFor('the parked start', () => parked);

    state.scope = { mode: 'session', sessionId: 's-settle-a', directory: PROJECT };
    state.epoch = 2;
    release();
    await running;

    assert.equal(calls.start, 1, 'one host start, no duplicate');
    assert.equal(calls.remove, 0, 'the worktree was preserved');
    assert.equal(results.length, 1);
    const output = results[0].output;
    assert.equal(output.ok, true, 'a session that started is not reported as a failure');
    assert.doesNotMatch(output.say, /retry|try again|left that out/i);
    const wire = JSON.stringify(output);
    assert.equal(wire.includes('do the thing'), false, 'the caller’s task did not leak');
    assert.equal(wire.includes('fix-thing'), false, 'the caller’s worktree name did not leak');
  });

  test('a window that never sent a position is not stamped as position zero', async () => {
    const records = [];
    const executor = createToolExecutor({
      host: {},
      transport: {
        panelAvailable: () => true,
        emitToolCall: (record) => records.push(record),
        sendToolResult: async () => {},
        emitToolTranscript: () => {},
        emitToolError: () => {},
      },
      provider: () => null,
      directory: () => PROJECT,
      scope: () => ({ mode: 'project', sessionId: null, directory: PROJECT }),
      scopeEpoch: () => 1,
      stillCurrent: () => true,
      gate: () => ({ on: 'open', deadline: null }),
    });

    await executor.execute({ callId: 'no-position', name: 'standby', args: { on: true } });

    assert.equal(records.length, 1);
    assert.notEqual(records[0].navRevision, 0, 'a missing position is never a valid zero');
    assert.ok(records[0].navRevision < 0, 'the record carries a position the panel always refuses');
  });
});

/**
 * A refused scope change. The service keeps the boundary it had, so the window
 * must show that one: a narrower request is never painted as if it were already
 * in force, because the screen would then promise less access than the service
 * still allows. Two failure timings are different facts — a request the service
 * never saw, and a reply lost after it applied the change — and only the repair
 * read can tell them apart.
 */
describe('a refused scope change leaves the enforced boundary on screen', () => {
  const WIDE = { mode: 'workspace', sessionId: null, directory: PROJECT };
  const NARROW = { mode: 'session', sessionId: 's-refuse-a', directory: PROJECT };

  async function bootRefusal(t) {
    const service = await bootService({ createProvider: () => fakeProvider() });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-refuse-a',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'refuse-alpha' },
    });
    const base = service.transport({});
    const state = {
      /**
       * 'drop' (never reached the service, fate unknown to the panel),
       * 'lost' (applied, reply gone), 'refuse' (the service answered no), and
       * 'hold' (parked, then answered no).
       */
      scope: null,
      /** Consecutive scope writes that vanish before reaching the service. */
      dropCount: 0,
      held: false,
      release: null,
      parkStatus: false,
      statusParked: false,
      releaseStatus: null,
      /** A refusal every scope write meets, however often it is asked. */
      persistentRefusal: false,
      refusalCode: 'BAD_REQUEST',
      refusalStatus: 409,
      /** Scope writes that reached this transport, refused or not. */
      scopeWrites: 0,
    };
    const refusal = () => ({
      status: state.refusalStatus,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: state.refusalCode,
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    });
    const transport = async (call) => {
      if (call.method === 'POST' && call.path === '/control' && state.scope !== null) {
        let action = null;
        try {
          action = JSON.parse(call.body ?? '{}').action;
        } catch {
          action = null;
        }
        if (action === 'scope') {
          state.scopeWrites += 1;
          if (state.dropCount > 0) {
            state.dropCount -= 1;
            throw new Error('the window’s request never reached the service');
          }
          const mode = state.scope;
          state.scope = null;
          if (mode === 'drop') throw new Error('the window’s request never reached the service');
          if (mode === 'lost') {
            await base(call);
            throw new Error('the reply was lost on the way back');
          }
          if (mode === 'hold') {
            state.held = true;
            await new Promise((resolve) => {
              state.release = resolve;
            });
          }
          // A service that answers and says no: a non-200 `ErrorResponse`, not
          // a transport failure. The panel must call that a refusal.
          return refusal();
        }
      }
      if (state.persistentRefusal && call.method === 'POST' && call.path === '/control') {
        let action = null;
        try {
          action = JSON.parse(call.body ?? '{}').action;
        } catch {
          action = null;
        }
        if (action === 'scope') {
          state.scopeWrites += 1;
          return refusal();
        }
      }
      if (state.parkStatus && call.method === 'GET' && call.path === '/status') {
        state.parkStatus = false;
        const answer = await base(call);
        state.statusParked = true;
        await new Promise((resolve) => {
          state.releaseStatus = resolve;
        });
        return answer;
      }
      return base(call);
    };

    const panelId = 'refuse-a';
    const view = makeView();
    const session = new CallSession({
      api: new PanelApi(transport),
      view,
      openMicrophone: async () => makeMicHandle().handle,
      storage: { get: async () => undefined, set: async () => {} },
      openSession: async () => {},
      createCaptureContext: () => makeCapture(48_000).context,
      createPlaybackContext: () => makePlayback().context,
      panelId,
      pollTimeoutMs: 1,
      pollBackoffMs: 1,
      statusIntervalMs: 3_600_000,
      retryDelaysMs: [2_000],
      interruptRetryMs: 1,
    });
    t.after(async () => {
      session.dispose();
      await service.server.stop();
    });

    await session.start({ directory: PROJECT, sessionId: 's-refuse-a', sessionTitle: 'refuse-alpha' });
    await settle(8);
    await session.connect();
    await settle(12);
    return { service, session, view, state, panelId };
  }

  const lastNotice = (view) => view.notices.at(-1)?.text ?? '';

  test('a widening the service never saw leaves the session boundary on screen', async (t) => {
    const { service, session, view, state, panelId } = await bootRefusal(t);
    state.scope = 'drop';
    state.dropCount = 2;

    await session.setScopeMode('workspace');
    await settle(24);

    assert.deepEqual(scopeOf(service, panelId), NARROW, 'the service kept the session');
    assert.deepEqual(view.scope, NARROW, 'the window shows the enforced boundary, not the request');
    assert.equal(view.pendingMode, undefined, 'nothing is left marked as still being asked');
    assert.equal(
      view.pendingUnconfirmed,
      true,
      'the read carries the old intent, so it cannot prove the request will never land',
    );
    // A request that never arrived and a reply that was lost look the same from
    // this window; the read, not the failure, decides. So this is not a refusal.
    assert.doesNotMatch(lastNotice(view), /kept its previous scope/i);
  });

  test('a narrowing in flight is shown as a request, never as enforced, while the service still holds the wider boundary', async (t) => {
    const { service, session, view, state, panelId } = await bootRefusal(t);
    await session.setScopeMode('workspace');
    await settle(12);
    assert.deepEqual(view.scope, WIDE);

    state.scope = 'hold';
    const narrowing = session.setScopeMode('session');
    await waitFor('the parked narrowing', () => state.held);

    assert.deepEqual(scopeOf(service, panelId), WIDE, 'the service still holds the wider boundary');
    assert.deepEqual(view.scope, WIDE, 'the narrower request is not presented as the enforced boundary');
    assert.equal(view.pendingMode, 'session', 'the request is visible, and marked as a request');

    state.release();
    await narrowing;
    await settle(16);

    assert.deepEqual(scopeOf(service, panelId), WIDE, 'the refusal changed nothing');
    assert.deepEqual(view.scope, WIDE);
    assert.equal(view.pendingMode, undefined);
    assert.match(lastNotice(view), /kept its previous scope/i);
  });

  test('a narrowing the service applied but whose reply was lost ends at the narrower boundary', async (t) => {
    const { service, session, view, state, panelId } = await bootRefusal(t);
    await session.setScopeMode('workspace');
    await settle(12);

    state.scope = 'lost';
    await session.setScopeMode('session');
    await settle(24);

    assert.deepEqual(scopeOf(service, panelId), NARROW, 'the service applied the narrowing');
    assert.deepEqual(view.scope, NARROW, 'the repair read adopted what the service holds');
    assert.equal(view.pendingMode, undefined);
  });

  test('a widening the service applied but whose reply was lost ends at the wider boundary', async (t) => {
    const { service, session, view, state, panelId } = await bootRefusal(t);
    state.scope = 'lost';

    await session.setScopeMode('workspace');
    await settle(24);

    assert.deepEqual(scopeOf(service, panelId), WIDE, 'the service applied the widening');
    assert.deepEqual(view.scope, WIDE, 'the repair read adopted what the service holds');
    assert.equal(view.pendingMode, undefined);
  });

  test('an older repair does not repaint a choice made while it was still in flight', async (t) => {
    const { service, session, view, state, panelId } = await bootRefusal(t);
    await session.setScopeMode('workspace');
    await settle(12);

    state.parkStatus = true;
    state.scope = 'drop';
    const refused = session.setScopeMode('session');
    await waitFor('the parked repair read', () => state.statusParked);

    const newer = session.setScopeMode('project');
    await newer;
    await settle(8);
    assert.deepEqual(view.scope, { mode: 'project', sessionId: null, directory: PROJECT });

    state.releaseStatus();
    await refused;
    await settle(16);

    assert.deepEqual(
      view.scope,
      { mode: 'project', sessionId: null, directory: PROJECT },
      'the older repair did not undo the newer choice',
    );
    assert.deepEqual(scopeOf(service, panelId), {
      mode: 'project',
      sessionId: null,
      directory: PROJECT,
    });
  });

  test('an update-required refusal is definitive: it is not retried or treated as doubt', async (t) => {
    const { service, session, view, state, panelId } = await bootRefusal(t);
    state.persistentRefusal = true;
    state.refusalStatus = 400;
    state.refusalCode = 'PANEL_UPDATE_REQUIRED';

    await session.setScopeMode('workspace');
    await settle(24);

    assert.equal(state.scopeWrites, 1, 'a definitively refused write was not sent again');
    assert.deepEqual(scopeOf(service, panelId), NARROW, 'the service kept its boundary');
    assert.deepEqual(view.scope, NARROW, 'the window shows the enforced boundary');
    assert.equal(view.pendingUnconfirmed, false, 'a refusal is not ambiguous access');
    assert.match(lastNotice(view), /out of date.*reload/i, 'the refusal names the update, not a generic scope line');
  });
});

/**
 * The same refusal through the shipped frame and DOM, with a second window
 * beside it: the person reads the select and the target, and the neighbour's
 * window and service state must not move because another window's request was
 * refused.
 */
describe('the window’s scope control after a refusal, with a neighbour window', () => {
  test('a refused narrowing shows the boundary the service kept and leaves the neighbour alone', async (t) => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    for (const [id, title] of [
      ['s-dom-a', 'dom-alpha'],
      ['s-dom-b', 'dom-beta'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId: id,
        projectDirectory: PROJECT,
        content: { type: 'session-created', sessionTitle: title },
      });
    }
    const state = { failScope: false };
    const facade = {
      request: async (call) => {
        if (state.failScope && call.method === 'POST' && call.path === '/control') {
          const action = JSON.parse(call.body ?? '{}').action;
          if (action === 'scope') {
            state.failScope = false;
            // The service answers no: a definite refusal, not a lost request.
            // The frame reads `text`, the raw reply body; an absent body would
            // be a broken answer, which this test is not about.
            return {
              status: 409,
              text: JSON.stringify({
                ok: false,
                v: 2,
                code: 'BAD_REQUEST',
                message: 'the scope change was refused for this call',
                retryable: false,
              }),
            };
          }
        }
        return service.request(call);
      },
    };

    const frames = [];
    const open = async (sessionId, title) => {
      const host = makeHost({ service: facade, directory: PROJECT, session: { id: sessionId, title } });
      const before = service.requests.length;
      host.start();
      await waitFor(`${title} attach`, () =>
        service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
      const attach = service.requests
        .slice(before)
        .find((request) => request.body?.action === 'attach-confirmed');
      await settle(12);
      frames.push(host);
      return { host, panelId: attach.body.payload.panelId };
    };
    t.after(async () => {
      for (const host of frames) await host.dispose();
      await service.server.stop();
    });

    const A = await open('s-dom-a', 'dom-alpha');
    const B = await open('s-dom-b', 'dom-beta');
    await pressCall({ host: A.host });
    await pressCall({ host: B.host });

    await chooseScope({ host: A.host }, 'workspace');
    assert.equal(scopeOf(service, A.panelId).mode, 'workspace');
    assert.equal(B.host.dom.element('scopeSelect').value, 'session');
    const neighbourTarget = B.host.dom.element('scopeTarget').textContent;

    state.failScope = true;
    await chooseScope({ host: A.host }, 'session');
    await waitFor('the refusal notice', () =>
      A.host.dom.element('noticeLine').textContent.includes('kept its previous scope'));

    assert.equal(
      A.host.dom.element('scopeSelect').value,
      'workspace',
      'the select shows the boundary the service kept',
    );
    assert.equal(A.host.dom.element('scopeTarget').textContent, PANEL_COPY.scopeEverything);
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'workspace',
      sessionId: null,
      directory: PROJECT,
    });

    assert.equal(B.host.dom.element('scopeSelect').value, 'session');
    assert.equal(B.host.dom.element('scopeTarget').textContent, neighbourTarget);
    assert.deepEqual(scopeOf(service, B.panelId), {
      mode: 'session',
      sessionId: 's-dom-b',
      directory: PROJECT,
    });
    assert.equal(B.host.unknown.length, 0, 'no undeclared host call');
  });
});

/**
 * The newest choice is the one that holds, however the answers travel.
 *
 * Two writes can reach the service in the opposite order from the one they
 * were made in, one reply can vanish after the service applied it, and even the
 * repair read can vanish. The contract these cases pin is about facts, not
 * paint order: the service keeps the newest intent, the window never presents a
 * boundary it has not confirmed, and a recovery read replaces doubt without
 * silently re-sending an older choice.
 */
describe('the newest scope choice wins across reordered, lost, and delayed answers', () => {
  const sessionScope = (sessionId) => ({ mode: 'session', sessionId, directory: PROJECT });
  const WIDE = { mode: 'workspace', sessionId: null, directory: PROJECT };
  const PROJ = { mode: 'project', sessionId: null, directory: PROJECT };

  /**
   * A transport with one-shot scripts in front of the real service. Each scope
   * write and each status read consumes the next scripted step, if any; a step
   * decides when (and whether) to forward, and what to answer.
   */
  function scripted(base) {
    const state = {
      scopeCalls: [],
      scopePlan: [],
      /**
       * Position repairs, which name no boundary. Kept apart from `scopeCalls`
       * on purpose: a repair must never appear as a boundary write.
       */
      positionCalls: [],
      positionPlan: [],
      statusPlan: [],
      /** Drop the service's own `scope` downlink record, a lost confirmation. */
      dropScopeEvents: false,
      /**
       * Park the downlink batch that carries a `scope` record. A poll is one at
       * a time, so the batch stays pending while the window redials, and its
       * release is the delayed record from the call that ended.
       */
      parkScopeEvents: false,
      scopeEventParked: false,
      releaseScopeEvent: null,
    };
    const transport = async (call) => {
      if (call.method === 'GET' && call.path === '/audio/events') {
        const answer = await base(call);
        if (state.parkScopeEvents) {
          let carriesScope = false;
          try {
            const batch = JSON.parse(answer.body);
            carriesScope = batch.events.some((event) => event.type === 'scope');
          } catch {
            carriesScope = false;
          }
          if (carriesScope) {
            state.parkScopeEvents = false;
            state.scopeEventParked = true;
            await new Promise((resolve) => {
              state.releaseScopeEvent = resolve;
            });
          }
        }
        if (state.dropScopeEvents) {
          try {
            const batch = JSON.parse(answer.body);
            const kept = batch.events.filter((event) => event.type !== 'scope');
            if (kept.length !== batch.events.length) {
              batch.events = kept;
              answer.body = JSON.stringify(batch);
            }
          } catch {
            // A body this test cannot read is left as the service sent it.
          }
        }
        return answer;
      }
      if (call.method === 'POST' && call.path === '/control') {
        let body = {};
        try {
          body = JSON.parse(call.body ?? '{}');
        } catch {
          body = {};
        }
        if (body.action === 'scope') {
          const entry = {
            panel: call.query?.panel ?? null,
            scope: body.payload?.scope ?? null,
            intent: body.payload?.intent,
          };
          state.scopeCalls.push(entry);
          const step = state.scopePlan.shift();
          if (step) return step({ call, entry, forward: () => base(call) });
          return base(call);
        }
        if (body.action === 'position') {
          const entry = {
            panel: call.query?.panel ?? null,
            payloadKeys: Object.keys(body.payload ?? {}).sort(),
            navRevision: body.payload?.navRevision,
            callId: body.payload?.callId,
            // A repair that names a boundary is a failure of the protocol, so
            // the field is recorded for a test to assert on.
            scope: body.payload?.scope ?? null,
          };
          state.positionCalls.push(entry);
          const step = state.positionPlan.shift();
          if (step) return step({ call, entry, forward: () => base(call) });
          return base(call);
        }
      }
      if (call.method === 'GET' && call.path === '/status') {
        const step = state.statusPlan.shift();
        if (step) return step({ call, forward: () => base(call) });
        return base(call);
      }
      return base(call);
    };
    return { transport, state };
  }

  async function bootChoice(t, { sessionId, sessionTitle }) {
    const service = await bootService({ createProvider: () => fakeProvider() });
    await sessionEventRequest(service, 'session-created', {
      sessionId,
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle },
    });

    const base = service.transport({});
    const wire = scripted(base);
    const panelId = `choice-${sessionId}`;
    const view = makeView();
    const session = new CallSession({
      api: new PanelApi(wire.transport),
      view,
      openMicrophone: async () => makeMicHandle().handle,
      storage: { get: async () => undefined, set: async () => {} },
      openSession: async () => {},
      createCaptureContext: () => makeCapture(48_000).context,
      createPlaybackContext: () => makePlayback().context,
      panelId,
      pollTimeoutMs: 1,
      pollBackoffMs: 1,
      statusIntervalMs: 3_600_000,
      retryDelaysMs: [2_000],
      interruptRetryMs: 1,
    });
    t.after(async () => {
      session.dispose();
      await service.server.stop();
    });

    await session.start({ directory: PROJECT, sessionId, sessionTitle });
    await settle(8);
    await session.connect();
    await settle(12);
    return { service, session, view, panelId, wire };
  }

  const paintedScopes = (view) =>
    view.calls.filter((call) => call.name === 'setScope').map((call) => call.scope);

  test('a widening that arrives after its replacement cannot move the service back', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-order-a',
      sessionTitle: 'order-alpha',
    });

    let releaseWidening;
    const holdWidening = new Promise((resolve) => {
      releaseWidening = resolve;
    });
    wire.state.scopePlan.push(async ({ forward }) => {
      await holdWidening;
      return forward();
    });

    const widening = session.setScopeMode('workspace');
    await waitFor('the widening on the wire', () => wire.state.scopeCalls.length === 1);
    const narrowing = session.setScopeMode('session');
    await narrowing;
    await settle(12);

    assert.equal(wire.state.scopeCalls.length, 2, 'the replacement was not dropped');
    assert.ok(
      wire.state.scopeCalls[1].intent > wire.state.scopeCalls[0].intent,
      'the replacement carries the newer intent',
    );
    assert.deepEqual(
      scopeOf(service, panelId),
      sessionScope('s-order-a'),
      'the service already holds the newer choice',
    );

    releaseWidening();
    await widening;
    await settle(16);

    assert.deepEqual(
      scopeOf(service, panelId),
      sessionScope('s-order-a'),
      'the late older intent did not widen the call again',
    );
    assert.deepEqual(view.scope, sessionScope('s-order-a'));
    assert.equal(view.pendingMode, undefined, 'no request is left marked in flight');
    assert.equal(view.pendingUnconfirmed, false);
    for (const painted of paintedScopes(view)) {
      assert.deepEqual(painted, sessionScope('s-order-a'), 'the wider boundary was never painted as in force');
    }
  });

  test('a rapid workspace-then-session reversal from the session boundary ends at the session', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-reverse-a',
      sessionTitle: 'reverse-alpha',
    });

    const widening = session.setScopeMode('workspace');
    const narrowing = session.setScopeMode('session');
    await Promise.all([widening, narrowing]);
    await settle(16);

    assert.equal(wire.state.scopeCalls.length, 2);
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-reverse-a'));
    assert.deepEqual(view.scope, sessionScope('s-reverse-a'));
    assert.equal(view.pendingMode, undefined);
    assert.equal(view.pendingUnconfirmed, false);
    for (const painted of paintedScopes(view)) {
      assert.deepEqual(painted, sessionScope('s-reverse-a'), 'access was never painted wider than the last choice');
    }
  });

  test('a rapid session-then-workspace reversal from the project boundary ends at the workspace', async (t) => {
    const { service, session, view, panelId } = await bootChoice(t, {
      sessionId: 's-reverse-b',
      sessionTitle: 'reverse-beta',
    });

    await session.setScopeMode('workspace');
    await settle(12);
    assert.deepEqual(scopeOf(service, panelId), WIDE);
    const from = view.calls.length;

    const narrowing = session.setScopeMode('session');
    const widening = session.setScopeMode('workspace');
    await Promise.all([narrowing, widening]);
    await settle(16);

    assert.deepEqual(scopeOf(service, panelId), WIDE);
    assert.deepEqual(view.scope, WIDE);
    assert.equal(view.pendingMode, undefined);
    for (const painted of view.calls
      .slice(from)
      .filter((call) => call.name === 'setScope')
      .map((call) => call.scope)) {
      assert.deepEqual(painted, WIDE, 'the narrower boundary was never painted as the service boundary');
    }
  });

  test('choosing the confirmed boundary while a widening is unanswered still overrules it', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-hold-a',
      sessionTitle: 'hold-alpha',
    });

    let releaseWidening;
    const holdWidening = new Promise((resolve) => {
      releaseWidening = resolve;
    });
    wire.state.scopePlan.push(async ({ forward }) => {
      await holdWidening;
      return forward();
    });

    const widening = session.setScopeMode('workspace');
    await waitFor('the parked widening', () => wire.state.scopeCalls.length === 1);

    // The person picks the boundary that was already confirmed. It is not a
    // no-op: an older write is still out there, and only a newer write overrules
    // it. Dropping this choice would let the widening win by default.
    const holding = session.setScopeMode('session');
    await holding;
    await settle(12);

    assert.equal(wire.state.scopeCalls.length, 2, 'the re-selection was written, not dropped');
    assert.deepEqual(wire.state.scopeCalls[1].scope, sessionScope('s-hold-a'));
    assert.ok(wire.state.scopeCalls[1].intent > wire.state.scopeCalls[0].intent);
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-hold-a'));

    releaseWidening();
    await widening;
    await settle(16);

    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-hold-a'), 'the widening stayed superseded');
    assert.deepEqual(view.scope, sessionScope('s-hold-a'));
    assert.equal(view.pendingMode, undefined);
  });

  test('a widening that may have applied is shown as unconfirmed, then the recovery read settles it', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-unconfirmed-a',
      sessionTitle: 'unconfirmed-alpha',
    });
    wire.state.dropScopeEvents = true;

    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      throw new Error('the reply was lost on the way back');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('the repair read was lost too');
    });

    await session.setScopeMode('workspace');
    await settle(16);

    assert.deepEqual(scopeOf(service, panelId), WIDE, 'the service did apply the widening');
    assert.deepEqual(view.scope, sessionScope('s-unconfirmed-a'), 'the last confirmed boundary is still the session');
    assert.equal(view.pendingUnconfirmed, true, 'the bar says the boundary is not guaranteed');
    assert.equal(view.pendingMode, undefined, 'nothing is presented as a request still being made');
    // The fixture is the view, not the DOM: it gets the confirmed target plus
    // the flag, and `main.ts` is what renders "not confirmed" (pinned in the
    // frame case below). Here the fact that matters is the flag, not the word.
    assert.equal(view.scopeTarget, 'unconfirmed-alpha');
    assert.match(view.notices.at(-1)?.text ?? '', /could not confirm/i);
    assert.equal(wire.state.scopeCalls.length, 1, 'an unknown outcome is not retried blind');

    await session.refreshStatus();
    await settle(16);

    assert.deepEqual(view.scope, WIDE, 'the recovery read adopted what the service enforces');
    assert.equal(view.pendingUnconfirmed, false);
    assert.equal(wire.state.scopeCalls.length, 1, 'recovery did not re-send the older intent');
    assert.deepEqual(scopeOf(service, panelId), WIDE);
  });

  test('a read that shows the newest choice did not land re-sends it once, with a newer intent', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-retry-a',
      sessionTitle: 'retry-alpha',
    });

    wire.state.scopePlan.push(async () => {
      throw new Error('the request never reached the service');
    });

    await session.setScopeMode('workspace');
    await settle(20);

    assert.equal(wire.state.scopeCalls.length, 2, 'the newest choice was sent again once');
    assert.ok(
      wire.state.scopeCalls[1].intent > wire.state.scopeCalls[0].intent,
      'the corrective write carries a newer intent',
    );
    assert.deepEqual(scopeOf(service, panelId), WIDE);
    assert.deepEqual(view.scope, WIDE);
    assert.equal(view.pendingUnconfirmed, false);
    assert.equal(view.pendingMode, undefined);
  });

  test('a lost widening whose read also failed stays unconfirmed and is not reissued on recovery', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-noreissue-a',
      sessionTitle: 'noreissue-alpha',
    });
    wire.state.dropScopeEvents = true;

    wire.state.scopePlan.push(async () => {
      throw new Error('the request never reached the service');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('the repair read was lost too');
    });

    await session.setScopeMode('workspace');
    await settle(16);

    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-noreissue-a'), 'the service never moved');
    assert.equal(view.pendingUnconfirmed, true);
    assert.deepEqual(view.scope, sessionScope('s-noreissue-a'));

    await session.refreshStatus();
    await settle(16);

    assert.deepEqual(view.scope, sessionScope('s-noreissue-a'));
    assert.equal(
      view.pendingUnconfirmed,
      true,
      'a read that does not cover the lost intent cannot prove it will never land',
    );
    assert.equal(wire.state.scopeCalls.length, 1, 'an intent that never landed is not replayed after the fact');
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-noreissue-a'));

    // The person's same choice again is a newer intent: the service answers it,
    // and that answer is the evidence the lost write never had.
    await session.setScopeMode('workspace');
    await settle(16);
    assert.deepEqual(view.scope, WIDE);
    assert.equal(view.pendingUnconfirmed, false);
    assert.equal(wire.state.scopeCalls.length, 2);
    assert.deepEqual(scopeOf(service, panelId), WIDE);
  });

  test('a delayed repair does not undo a choice made while it was parked', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-delayed-a',
      sessionTitle: 'delayed-alpha',
    });
    wire.state.dropScopeEvents = true;

    let releaseStatus;
    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      throw new Error('the reply was lost on the way back');
    });
    wire.state.statusPlan.push(async ({ forward }) => {
      const answer = await forward();
      await new Promise((resolve) => {
        releaseStatus = resolve;
      });
      return answer;
    });

    const pending = session.setScopeMode('workspace');
    await waitFor('the parked repair read', () => releaseStatus !== undefined);

    await session.setScopeMode('project');
    await settle(12);
    assert.deepEqual(view.scope, PROJ);
    assert.deepEqual(scopeOf(service, panelId), PROJ);

    releaseStatus();
    await pending;
    await settle(16);

    assert.deepEqual(view.scope, PROJ, 'the older repair did not repaint the boundary');
    assert.equal(view.pendingUnconfirmed, false);
    assert.deepEqual(scopeOf(service, panelId), PROJ);
    assert.equal(wire.state.scopeCalls.length, 2, 'the older intent was not re-sent');
  });

  test('a redial while the repair is parked starts clean and cannot adopt the old call’s answer', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-redial-unconfirmed-a',
      sessionTitle: 'redial-unconfirmed-alpha',
    });
    wire.state.dropScopeEvents = true;

    let releaseStatus;
    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      throw new Error('the reply was lost on the way back');
    });
    wire.state.statusPlan.push(async ({ forward }) => {
      const answer = await forward();
      await new Promise((resolve) => {
        releaseStatus = resolve;
      });
      return answer;
    });

    const pending = session.setScopeMode('workspace');
    await waitFor('the parked repair read', () => releaseStatus !== undefined);
    assert.equal(view.pendingUnconfirmed, true);

    await session.disconnect();
    await settle(8);
    await session.connect();
    await settle(12);

    assert.deepEqual(view.scope, sessionScope('s-redial-unconfirmed-a'));
    assert.equal(view.pendingMode, undefined);
    assert.equal(view.pendingUnconfirmed, false, 'the doubt belonged to the call that ended');
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-redial-unconfirmed-a'));

    releaseStatus();
    await pending;
    await settle(16);

    assert.deepEqual(view.scope, sessionScope('s-redial-unconfirmed-a'), 'the old call’s snapshot did not repaint');
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-redial-unconfirmed-a'));
    assert.equal(wire.state.scopeCalls.length, 1);
  });

  test('a scope record from the ended call cannot repaint the replacement', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-redial-event-a',
      sessionTitle: 'redial-event-alpha',
    });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-redial-event-b',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'redial-event-beta' },
    });
    const B = startController(service, {
      panelId: 'event-neighbour-b',
      directory: PROJECT,
      sessionId: 's-redial-event-b',
      openSession: async () => {},
    });
    t.after(() => {
      B.session.dispose();
    });
    await B.session.start({
      directory: PROJECT,
      sessionId: 's-redial-event-b',
      sessionTitle: 'redial-event-beta',
    });
    await B.session.connect();
    await settle(12);

    // The widening's downlink record is produced, but its batch is held while
    // the call ends and a new one starts at the session.
    const oldCallId = ownContext(service, panelId).call.callId;
    wire.state.parkScopeEvents = true;
    await session.setScopeMode('workspace');
    await waitFor('the parked scope record', () => wire.state.scopeEventParked);
    assert.deepEqual(scopeOf(service, panelId), WIDE, 'the ended call really was wide');

    await session.disconnect();
    await settle(12);
    await session.connect();
    await settle(16);
    const newCallId = ownContext(service, panelId).call.callId;
    assert.notEqual(newCallId, oldCallId, 'the replacement is a new call');
    assert.deepEqual(view.scope, sessionScope('s-redial-event-a'));
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-redial-event-a'));
    const posts = wire.state.scopeCalls.length;

    // Releasing the older call's record must change neither the screen nor the
    // service's enforced boundary.
    wire.state.releaseScopeEvent();
    await settle(20);
    assert.deepEqual(
      view.scope,
      sessionScope('s-redial-event-a'),
      'the ended call’s scope record did not repaint the replacement',
    );
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-redial-event-a'));

    // A fresh read of the replacement still names the session; the old record
    // did not leave the controller claiming more than the service allows.
    await session.refreshStatus();
    await settle(12);
    assert.deepEqual(view.scope, sessionScope('s-redial-event-a'));

    // Navigation within the new call must not resend the ended call's scope.
    await session.applyHostContext({
      directory: PROJECT,
      sessionId: 's-redial-event-a',
      sessionTitle: 'redial-event-alpha',
    });
    await settle(12);
    assert.equal(wire.state.scopeCalls.length, posts, 'navigation did not resend the ended scope');

    // A record produced by the live call is still accepted, so ownership did
    // not turn into "ignore every scope record".
    await session.setScopeMode('workspace');
    await settle(16);
    assert.deepEqual(view.scope, WIDE, 'the replacement’s own widening is adopted');
    assert.deepEqual(scopeOf(service, panelId), WIDE);

    assert.deepEqual(B.view.scope, sessionScope('s-redial-event-b'), 'the neighbour never moved');
    assert.deepEqual(scopeOf(service, 'event-neighbour-b'), sessionScope('s-redial-event-b'));
  });

  test('another window keeps its own boundary while this one cannot confirm a change', async (t) => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    for (const [id, title] of [
      ['s-neighbour-a', 'neighbour-alpha'],
      ['s-neighbour-b', 'neighbour-beta'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId: id,
        projectDirectory: PROJECT,
        content: { type: 'session-created', sessionTitle: title },
      });
    }

    const base = service.transport({});
    const wire = scripted(base);
    const A = startController(service, {
      panelId: 'neighbour-a',
      directory: PROJECT,
      sessionId: 's-neighbour-a',
      openSession: async () => {},
      transport: wire.transport,
    });
    const B = startController(service, {
      panelId: 'neighbour-b',
      directory: PROJECT,
      sessionId: 's-neighbour-b',
      openSession: async () => {},
    });
    t.after(async () => {
      A.session.dispose();
      B.session.dispose();
      await service.server.stop();
    });

    await A.session.start({ directory: PROJECT, sessionId: 's-neighbour-a', sessionTitle: 'neighbour-alpha' });
    await B.session.start({ directory: PROJECT, sessionId: 's-neighbour-b', sessionTitle: 'neighbour-beta' });
    await settle(8);
    await A.session.connect();
    await B.session.connect();
    await settle(12);
    wire.state.dropScopeEvents = true;

    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      throw new Error('the reply was lost on the way back');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('the repair read was lost too');
    });

    await A.session.setScopeMode('workspace');
    await settle(16);

    assert.deepEqual(scopeOf(service, 'neighbour-a'), WIDE);
    assert.equal(A.view.pendingUnconfirmed, true);
    assert.deepEqual(A.view.scope, sessionScope('s-neighbour-a'));

    assert.deepEqual(scopeOf(service, 'neighbour-b'), sessionScope('s-neighbour-b'));
    assert.deepEqual(B.view.scope, sessionScope('s-neighbour-b'));
    assert.equal(B.view.pendingMode, undefined);
    assert.equal(B.view.pendingUnconfirmed, false);
    assert.ok(
      wire.state.scopeCalls.every((entry) => entry.panel === 'neighbour-a'),
      'only the window whose control moved wrote a scope',
    );
  });

  test('a successful status computed before the write cannot settle it', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-stale-ok-a',
      sessionTitle: 'stale-ok-alpha',
    });
    wire.state.dropScopeEvents = true;

    // A snapshot taken while the boundary is still the session, delivered after
    // the widening applied and both of its live answers were lost.
    let releaseStale;
    wire.state.statusPlan.push(async ({ forward }) => {
      const answer = await forward();
      await new Promise((resolve) => {
        releaseStale = resolve;
      });
      return answer;
    });
    const stale = session.refreshStatus();
    await waitFor('the parked pre-write status', () => releaseStale !== undefined);

    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      throw new Error('the scope reply was lost');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('the repair read was lost too');
    });

    const pending = session.setScopeMode('workspace');
    await waitFor('the unconfirmed marker', () => view.pendingUnconfirmed === true);
    await pending;
    await settle(16);
    assert.deepEqual(scopeOf(service, panelId), WIDE, 'the service did apply the widening');

    releaseStale();
    await stale;
    await settle(16);

    assert.deepEqual(scopeOf(service, panelId), WIDE);
    assert.deepEqual(
      view.scope,
      sessionScope('s-stale-ok-a'),
      'the pre-write snapshot is still only the last confirmed boundary',
    );
    assert.equal(
      view.pendingUnconfirmed,
      true,
      'the snapshot does not cover the intent, so it cannot clear the doubt',
    );

    await session.refreshStatus();
    await settle(16);
    assert.deepEqual(view.scope, WIDE, 'a read that covers the intent settles it');
    assert.equal(view.pendingUnconfirmed, false);
    assert.deepEqual(scopeOf(service, panelId), WIDE);
  });

  test('an ambiguous 500 after a write applied is unknown, not a refusal', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-bridge-a',
      sessionTitle: 'bridge-alpha',
    });
    wire.state.dropScopeEvents = true;

    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      // An intermediary answered 500 after the service applied the widening:
      // the write may be in force even though the panel saw no success.
      return {
        status: 500,
        body: JSON.stringify({
          ok: false,
          v: 2,
          code: 'INTERNAL',
          message: 'the bridge failed after the service applied it',
          retryable: false,
        }),
      };
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('the repair read was lost too');
    });

    await session.setScopeMode('workspace');
    await settle(20);

    assert.deepEqual(scopeOf(service, panelId), WIDE);
    assert.deepEqual(view.scope, sessionScope('s-bridge-a'), 'nothing promises the wider boundary');
    assert.equal(view.pendingUnconfirmed, true, 'the write may have applied, so it is unknown');
    assert.doesNotMatch(
      view.notices.at(-1)?.text ?? '',
      /kept its previous scope/i,
      'an ambiguous 500 is not proof the service refused',
    );

    await session.refreshStatus();
    await settle(16);
    assert.deepEqual(view.scope, WIDE, 'the covering read recovers without another click');
    assert.equal(view.pendingUnconfirmed, false);
    assert.deepEqual(scopeOf(service, panelId), WIDE);
  });

  test('a refusal of a newer write recovers the position without applying an older unknown write', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-overlap-a',
      sessionTitle: 'overlap-alpha',
    });
    wire.state.dropScopeEvents = true;

    // The first choice never reached the service, and its repair read failed:
    // its fate is unknown, so it may still land.
    wire.state.scopePlan.push(async () => {
      throw new Error('the first request never reached the service');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its repair read was lost too');
    });
    await session.setScopeMode('workspace');
    await settle(16);
    assert.equal(view.pendingUnconfirmed, true);
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-overlap-a'));

    // A later, unrelated choice is refused.
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await session.setScopeMode('project');
    await settle(16);

    assert.match(view.notices.at(-1)?.text ?? '', /kept its previous scope/i);
    assert.deepEqual(view.scope, sessionScope('s-overlap-a'));
    // The refusal settled the later write; the earlier write's *value* is still
    // not adopted. The position is repaired once, without a boundary: the
    // service raises the revision it stamps and answers with the boundary it
    // already enforces. The repair moves the position but proves nothing about
    // the earlier write, which may still be on the wire, so the boundary stays
    // marked as not guaranteed until an intent covers it.
    assert.equal(view.pendingUnconfirmed, true, 'the position repair cannot settle an earlier unknown write');
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-overlap-a'));
    assert.equal(
      ownContext(service, panelId).navRevision,
      session.navRevision,
      'the service learned where the window is',
    );
    assert.equal(wire.state.scopeCalls.length, 2, 'the repair sent no scope write');
    // The repair carries the position the window holds after the refused
    // write. The later safety choice moves it again, so read it now.
    const repairedRevision = session.navRevision;

    // Choosing the boundary already confirmed is still a write while the
    // unknown write may land: it is how the person overrules it.
    await session.setScopeMode('session');
    await settle(16);
    assert.deepEqual(view.scope, sessionScope('s-overlap-a'));
    assert.equal(view.pendingUnconfirmed, false, 'the explicit choice covered the doubt');
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-overlap-a'));
    assert.equal(wire.state.scopeCalls.length, 3, 'the safety choice was sent, not dropped');
    assert.equal(wire.state.positionCalls.length, 1, 'one position repair, not a retry loop');
    assert.deepEqual(
      wire.state.positionCalls[0].payloadKeys.filter((key) => key !== 'callId'),
      ['navRevision'],
      'the repair names a position and nothing else',
    );
    assert.equal(wire.state.positionCalls[0].navRevision, repairedRevision);
  });

  test('a later-requested status that overtakes a delayed write is not proof', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-overtake-a',
      sessionTitle: 'overtake-alpha',
    });
    wire.state.dropScopeEvents = true;

    let releaseWrite;
    wire.state.scopePlan.push(async ({ forward }) => {
      // The request is held before it reaches the service.
      await new Promise((resolve) => {
        releaseWrite = resolve;
      });
      await forward();
      throw new Error('the reply was lost after it applied');
    });

    const widening = session.setScopeMode('workspace');
    await waitFor('the held write', () => releaseWrite !== undefined);

    // Requested after the write, but answered before it arrives: it carries the
    // old intent and says nothing about whether the write can still land. It is
    // delivered only after the write has landed, so its arrival is the trap.
    let releaseRead;
    wire.state.statusPlan.push(async ({ forward }) => {
      const answer = await forward();
      await new Promise((resolve) => {
        releaseRead = resolve;
      });
      return answer;
    });
    const overtaking = session.refreshStatus();
    await waitFor('the overtaking read', () => releaseRead !== undefined);
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-overtake-a'));
    assert.equal(view.pendingUnconfirmed, false, 'the write is still in flight, not unknown');
    assert.equal(view.pendingMode, 'workspace');

    wire.state.statusPlan.push(async () => {
      throw new Error('the repair read was lost too');
    });
    releaseWrite();
    await widening;
    await settle(16);

    assert.deepEqual(scopeOf(service, panelId), WIDE, 'the held write did land');
    assert.deepEqual(view.scope, sessionScope('s-overtake-a'));
    assert.equal(view.pendingUnconfirmed, true, 'the reply was lost');

    releaseRead();
    await overtaking;
    await settle(16);
    assert.deepEqual(
      view.scope,
      sessionScope('s-overtake-a'),
      'a snapshot computed before the write is still only the last confirmed boundary',
    );
    assert.equal(view.pendingUnconfirmed, true, 'the overtaking read is not evidence');

    await session.refreshStatus();
    await settle(16);
    assert.deepEqual(view.scope, WIDE, 'the covering read settles it without another click');
    assert.equal(view.pendingUnconfirmed, false);
    assert.deepEqual(scopeOf(service, panelId), WIDE);
  });

  test('a covering status mid-write confirms nothing until its value is adopted', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-adopt-wide',
      sessionTitle: 'adopt-wide',
    });
    wire.state.dropScopeEvents = true;

    // The service applies the widening, then the reply is held by the bridge.
    let releaseWrite;
    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      await new Promise((resolve) => {
        releaseWrite = resolve;
      });
      throw new Error('the scope reply was lost');
    });

    const widening = session.setScopeMode('workspace');
    await waitFor('the parked widening', () => releaseWrite !== undefined);
    assert.deepEqual(scopeOf(service, panelId), WIDE, 'the service applied the choice');

    // A read computed after the write reached the service resolves while the
    // push is still on the wire. It carries the covering intent and the applied
    // value; neither may settle the write until the value itself is adoptable.
    await session.refreshStatus();
    await settle(8);
    assert.deepEqual(
      view.scope,
      sessionScope('s-adopt-wide'),
      'a read inside the write window cannot paint a confirmation',
    );
    assert.equal(view.pendingMode, 'workspace', 'the request is still the pending one');
    assert.equal(view.pendingUnconfirmed, false, 'the write is in flight, not unknown');

    releaseWrite();
    await widening;
    await settle(20);

    assert.deepEqual(scopeOf(service, panelId), WIDE);
    assert.deepEqual(
      view.scope,
      WIDE,
      'the confirmed boundary must be the value the service enforces',
    );
    assert.equal(view.pendingUnconfirmed, false, 'the repair read settles the write');
    const painted = view.calls.filter((call) => call.name === 'setScope').at(-1);
    assert.deepEqual(painted.scope, WIDE);
    assert.equal(painted.unconfirmed, false);
  });

  test('the same rule holds against the wider boundary after a narrowing', async (t) => {
    const { service, session, view, panelId, wire } = await bootChoice(t, {
      sessionId: 's-adopt-narrow',
      sessionTitle: 'adopt-narrow',
    });
    await session.setScopeMode('workspace');
    await settle(16);
    assert.deepEqual(scopeOf(service, panelId), WIDE);
    assert.deepEqual(view.scope, WIDE);
    assert.equal(view.pendingUnconfirmed, false);

    wire.state.dropScopeEvents = true;
    let releaseWrite;
    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      await new Promise((resolve) => {
        releaseWrite = resolve;
      });
      throw new Error('the narrowing reply was lost');
    });

    const narrowing = session.setScopeMode('session');
    await waitFor('the parked narrowing', () => releaseWrite !== undefined);
    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-adopt-narrow'));

    await session.refreshStatus();
    await settle(8);
    assert.deepEqual(view.scope, WIDE, 'the read cannot confirm the narrow choice mid-write');
    assert.equal(view.pendingMode, 'session');

    releaseWrite();
    await narrowing;
    await settle(20);

    assert.deepEqual(scopeOf(service, panelId), sessionScope('s-adopt-narrow'));
    assert.deepEqual(
      view.scope,
      sessionScope('s-adopt-narrow'),
      'the wider boundary must not stay confirmed once the service narrowed',
    );
    assert.equal(view.pendingUnconfirmed, false);
  });
});

/**
 * The same contract through the shipped frame: what a person reads in the
 * select and the target after a reordered pair, and what the service actually
 * enforces beside a neighbour whose window never moved.
 */
describe('the shipped frame after a scope answer is reordered or lost', () => {
  async function openFrame(t, hostService, sessionId, title, recorder = hostService) {
    const host = makeHost({ service: hostService, directory: PROJECT, session: { id: sessionId, title } });
    const before = recorder.requests.length;
    host.start();
    await waitFor(`${title} attach`, () =>
      recorder.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
    const attach = recorder.requests
      .slice(before)
      .find((request) => request.body?.action === 'attach-confirmed');
    await settle(12);
    t.after(async () => {
      await host.dispose();
    });
    return { host, panelId: attach.body.payload.panelId };
  }

  test('a reordered pair leaves both the select and the service on the last choice', async (t) => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-frame-order',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'frame-order' },
    });
    const state = { release: null, scopePosts: [] };
    const facade = {
      request: async (call) => {
        if (call.method === 'POST' && call.path === '/control') {
          let body = {};
          try {
            body = JSON.parse(call.body ?? '{}');
          } catch {
            body = {};
          }
          if (body.action === 'scope') {
            state.scopePosts.push({
              panel: call.query?.panel,
              mode: body.payload?.scope?.mode,
              intent: body.payload?.intent,
            });
            if (body.payload?.scope?.mode === 'workspace' && state.release === null) {
              await new Promise((resolve) => {
                state.release = resolve;
              });
            }
          }
        }
        return service.request(call);
      },
    };

    const A = await openFrame(t, facade, 's-frame-order', 'frame-order', service);
    t.after(async () => {
      await service.server.stop();
    });
    await pressCall({ host: A.host });
    await chooseScope({ host: A.host }, 'workspace');
    await waitFor('the parked widening', () => state.release !== null);

    await chooseScope({ host: A.host }, 'session');
    await waitFor('the service on the newer choice', () => scopeOf(service, A.panelId)?.mode === 'session');
    assert.equal(state.scopePosts.length, 2, 'the replacement reached the service');
    assert.ok(state.scopePosts[1].intent > state.scopePosts[0].intent);

    state.release();
    await waitFor('the parked write to finish', () =>
      A.host.dom.element('scopeBar').classList.contains('pending') === false);
    await settle(12);

    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'session',
      sessionId: 's-frame-order',
      directory: PROJECT,
    });
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'frame-order');
    assert.equal(A.host.dom.element('scopeBar').classList.contains('unconfirmed'), false);
    assert.equal(A.host.unknown.length, 0, 'no undeclared host call');
  });

  test('a lost widening is marked unconfirmed, then recovery and a redial do not reissue it', async (t) => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    for (const [id, title] of [
      ['s-frame-lost', 'frame-lost'],
      ['s-frame-neighbour', 'frame-neighbour'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId: id,
        projectDirectory: PROJECT,
        content: { type: 'session-created', sessionTitle: title },
      });
    }
    const state = {
      failReply: false,
      failStatus: false,
      dropScopeEvents: false,
      scopePosts: [],
      statusPosts: [],
    };
    let panelA = null;
    const facade = {
      request: async (call) => {
        if (call.method === 'GET' && call.path === '/audio/events') {
          const result = await service.request(call);
          // Decide at delivery, not at issue: a long poll started before the
          // loss can be the one that carries the service's `scope` record.
          if (state.dropScopeEvents) {
            try {
              const batch = JSON.parse(result.text);
              const kept = batch.events.filter((event) => event.type !== 'scope');
              if (kept.length !== batch.events.length) {
                batch.events = kept;
                result.text = JSON.stringify(batch);
              }
            } catch {
              // A body this test cannot read is left as the service sent it.
            }
          }
          return result;
        }
        if (call.method === 'POST' && call.path === '/control') {
          let body = {};
          try {
            body = JSON.parse(call.body ?? '{}');
          } catch {
            body = {};
          }
          if (body.action === 'scope') {
            state.scopePosts.push({ panel: call.query?.panel, mode: body.payload?.scope?.mode });
            if (state.failReply) {
              state.failReply = false;
              await service.request(call);
              throw new Error('the reply was lost on the way back');
            }
          }
        }
        if (call.method === 'GET' && call.path === '/status') {
          const failing =
            state.failStatus && (panelA === null || call.query?.panel === panelA);
          state.statusPosts.push({ panel: call.query?.panel ?? null, failing });
          if (failing) {
            state.failStatus = false;
            throw new Error('the repair read was lost too');
          }
        }
        return service.request(call);
      },
    };

    const A = await openFrame(t, facade, 's-frame-lost', 'frame-lost', service);
    panelA = A.panelId;
    const B = await openFrame(t, facade, 's-frame-neighbour', 'frame-neighbour', service);
    t.after(async () => {
      await service.server.stop();
    });
    await pressCall({ host: A.host });
    await pressCall({ host: B.host });
    const neighbourTarget = B.host.dom.element('scopeTarget').textContent;

    state.failReply = true;
    state.failStatus = true;
    state.dropScopeEvents = true;
    await chooseScope({ host: A.host }, 'workspace');
    await waitForWall('the unconfirmed marker', () =>
      A.host.dom.element('scopeTarget').textContent.includes('not confirmed'));

    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'workspace',
      sessionId: null,
      directory: PROJECT,
    });
    assert.equal(A.host.dom.element('scopeSelect').value, 'session', 'the select falls back to the last confirmed mode');
    assert.equal(A.host.dom.element('scopeBar').classList.contains('unconfirmed'), true);
    assert.equal(A.host.dom.element('scopeBar').classList.contains('pending'), false);
    assert.match(A.host.dom.element('noticeLine').textContent, /could not confirm/i);

    assert.equal(B.host.dom.element('scopeSelect').value, 'session');
    assert.equal(B.host.dom.element('scopeTarget').textContent, neighbourTarget);
    assert.deepEqual(scopeOf(service, B.panelId), {
      mode: 'session',
      sessionId: 's-frame-neighbour',
      directory: PROJECT,
    });
    assert.ok(state.scopePosts.every((entry) => entry.panel === A.panelId), 'the neighbour never wrote a scope');

    // Recovery: the panel's own status interval, not a re-sent choice.
    const interval = A.host.intervals.find(({ ms }) => ms === 15_000);
    assert.ok(interval, 'the panel registered its status interval');
    interval.fn();
    await waitForWall('the recovery read', () =>
      A.host.dom.element('scopeSelect').value === 'workspace' &&
      A.host.dom.element('scopeBar').classList.contains('unconfirmed') === false);
    assert.equal(A.host.dom.element('scopeTarget').textContent, PANEL_COPY.scopeEverything);
    assert.equal(state.scopePosts.length, 1, 'recovery adopted the answer instead of re-sending the choice');

    // A redial starts at the session; the ended call's scope must not return.
    // The frame's two poll loops starve `tick`, so these waits are wall-clock.
    await press({ host: A.host }, 'btnConnect', 'Hang up');
    await waitForWall('Call again', () => A.host.dom.element('connectLabel').textContent === 'Call');
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    await press({ host: A.host }, 'btnConnect', 'Call');
    await waitForWall('the new call', () => A.host.dom.element('connectLabel').textContent === 'Hang up');
    await waitForWall('the new call at its session', () => scopeOf(service, A.panelId)?.mode === 'session');
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'frame-lost');
    assert.equal(A.host.dom.element('scopeBar').classList.contains('unconfirmed'), false);
    assert.equal(state.scopePosts.length, 1, 'the redial did not replay the ended call’s choice');

    assert.equal(B.host.dom.element('scopeSelect').value, 'session');
    assert.equal(B.host.dom.element('scopeTarget').textContent, neighbourTarget);
    assert.deepEqual(scopeOf(service, B.panelId), {
      mode: 'session',
      sessionId: 's-frame-neighbour',
      directory: PROJECT,
    });
    assert.equal(
      state.statusPosts.filter((entry) => entry.panel === A.panelId && entry.failing).length,
      1,
      'the window whose write was lost asked the service once what it enforces',
    );
    assert.equal(B.host.unknown.length, 0, 'no undeclared host call');
  });

  test('a repeated Workspace choice settles only when the service value is adopted', async (t) => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    await sessionEventRequest(service, 'session-created', {
      sessionId: 's-frame-same',
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: 'frame-same' },
    });

    const state = {
      failFirstReply: false,
      failFirstRepair: false,
      holdSameValue: false,
      sameValueApplied: false,
      releaseSameValue: null,
      releasedSameValue: false,
      coveringRead: 0,
      repairRead: 0,
      scopePosts: [],
      scopeEvents: 0,
    };

    const facade = {
      request: async (call) => {
        if (call.method === 'GET' && call.path === '/audio/events') {
          const result = await service.request(call);
          // The first widening queues a scope record; a same-value write queues
          // none. Dropping any record keeps this case about the reply and read.
          try {
            const batch = JSON.parse(result.text);
            const kept = batch.events.filter((event) => event.type !== 'scope');
            if (kept.length !== batch.events.length) {
              state.scopeEvents += batch.events.length - kept.length;
              batch.events = kept;
              result.text = JSON.stringify(batch);
            }
          } catch {
            // A body this test cannot read is left as the service sent it.
          }
          return result;
        }
        if (call.method === 'POST' && call.path === '/control') {
          let body = {};
          try {
            body = JSON.parse(call.body ?? '{}');
          } catch {
            body = {};
          }
          if (body.action === 'scope') {
            state.scopePosts.push({
              panel: call.query?.panel ?? null,
              mode: body.payload?.scope?.mode,
              intent: body.payload?.intent,
            });
            if (state.failFirstReply) {
              state.failFirstReply = false;
              await service.request(call);
              throw new Error('the first scope reply was lost');
            }
            if (state.holdSameValue) {
              // The service already enforces Workspace, so this write advances
              // its intent without moving the boundary or queueing an event.
              // The reply is held while a covering status is read, then lost.
              await service.request(call);
              state.sameValueApplied = true;
              await new Promise((resolve) => {
                state.releaseSameValue = resolve;
              });
              state.releasedSameValue = true;
              throw new Error('the repeated scope reply was lost');
            }
          }
        }
        if (call.method === 'GET' && call.path === '/status') {
          if (state.failFirstRepair) {
            state.failFirstRepair = false;
            throw new Error('the first repair read was lost too');
          }
          if (state.holdSameValue && state.sameValueApplied && !state.releasedSameValue) {
            state.coveringRead += 1;
          } else if (state.releasedSameValue) {
            state.repairRead += 1;
          }
        }
        return service.request(call);
      },
    };

    const A = await openFrame(t, facade, 's-frame-same', 'frame-same', service);
    t.after(async () => {
      await service.server.stop();
    });
    await pressCall({ host: A.host });

    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'frame-same');

    // The first widening is applied but neither answer reaches the panel: the
    // direct reply is lost and the repair read fails. The select falls back to
    // the session and the target says the boundary is not guaranteed.
    state.failFirstReply = true;
    state.failFirstRepair = true;
    await chooseScope({ host: A.host }, 'workspace');
    await waitForWall('the unconfirmed marker', () =>
      A.host.dom.element('scopeTarget').textContent.includes('not confirmed'));

    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'workspace',
      sessionId: null,
      directory: PROJECT,
    });
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(A.host.dom.element('scopeBar').classList.contains('unconfirmed'), true);
    assert.equal(A.host.dom.element('scopeBar').classList.contains('pending'), false);
    await waitForWall('the dropped scope record', () => state.scopeEvents === 1);

    // Choose Workspace again. At the service this is a same-value write: the
    // intent advances, the epoch does not, and no scope event is produced.
    state.holdSameValue = true;
    await chooseScope({ host: A.host }, 'workspace');
    await waitForWall('the repeated write applied', () => state.sameValueApplied);

    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'workspace',
      sessionId: null,
      directory: PROJECT,
    });
    assert.equal(A.host.dom.element('scopeSelect').value, 'workspace', 'the request is shown');
    assert.equal(A.host.dom.element('scopeBar').classList.contains('pending'), true);
    assert.equal(A.host.dom.element('scopeBar').classList.contains('unconfirmed'), false);
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'frame-same', 'the target still names the confirmed boundary');

    // A covering status resolves while the repeated write is parked. Its intent
    // covers the write; its value is what the panel must actually adopt.
    const interval = A.host.intervals.find(({ ms }) => ms === 15_000);
    assert.ok(interval, 'the panel registered its status interval');
    interval.fn();
    await waitForWall('the covering status', () => state.coveringRead === 1);
    await settle(12);
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'workspace',
      sessionId: null,
      directory: PROJECT,
    });

    // Lose the reply. The immediate reconcile read must settle the write; the
    // 15 s timer has not run again.
    state.releaseSameValue();
    await waitForWall('the write to stop being in flight', () =>
      A.host.dom.element('scopeBar').classList.contains('pending') === false);
    await settle(8);

    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'workspace',
      sessionId: null,
      directory: PROJECT,
    });
    assert.equal(A.host.dom.element('scopeSelect').value, 'workspace');
    assert.equal(A.host.dom.element('scopeTarget').textContent, PANEL_COPY.scopeEverything);
    assert.equal(A.host.dom.element('scopeBar').classList.contains('unconfirmed'), false);
    assert.equal(A.host.dom.element('scopeBar').classList.contains('pending'), false);
    assert.equal(state.repairRead, 1, 'the lost reply was settled by its own read');
    assert.equal(state.coveringRead, 1, 'the covering read happened while the write was parked');
    assert.equal(state.scopePosts.length, 2);
    assert.equal(state.scopeEvents, 1, 'no scope-change event confirmed the repeated write');
    assert.equal(A.host.unknown.length, 0, 'no undeclared host call');
  });

  test('a scope record parked across a redial cannot repaint the replacement call', async (t) => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    for (const [id, title] of [
      ['s-frame-event', 'frame-event'],
      ['s-frame-event-b', 'frame-event-b'],
    ]) {
      await sessionEventRequest(service, 'session-created', {
        sessionId: id,
        projectDirectory: PROJECT,
        content: { type: 'session-created', sessionTitle: title },
      });
    }
    const state = {
      parkBatch: true,
      batchParked: false,
      releaseBatch: null,
      batches: 0,
      statusReads: 0,
      scopePosts: [],
    };
    const facade = {
      request: async (call) => {
        if (call.method === 'POST' && call.path === '/control') {
          let body = {};
          try {
            body = JSON.parse(call.body ?? '{}');
          } catch {
            body = {};
          }
          if (body.action === 'scope') {
            state.scopePosts.push({ panel: call.query?.panel, scope: body.payload?.scope });
          }
        }
        if (call.method === 'GET' && call.path === '/audio/events') {
          const result = await service.request(call);
          // The batch is computed now and delivered later: the probe's single
          // delayed poll, not a lost one.
          if (state.parkBatch) {
            let carriesScope = false;
            try {
              carriesScope = JSON.parse(result.text).events.some((event) => event.type === 'scope');
            } catch {
              carriesScope = false;
            }
            if (carriesScope) {
              state.parkBatch = false;
              state.batchParked = true;
              await new Promise((resolve) => {
                state.releaseBatch = resolve;
              });
            }
          }
          state.batches += 1;
          return result;
        }
        if (call.method === 'GET' && call.path === '/status') {
          state.statusReads += 1;
        }
        return service.request(call);
      },
    };

    const A = await openFrame(t, facade, 's-frame-event', 'frame-event', service);
    const B = await openFrame(t, facade, 's-frame-event-b', 'frame-event-b', service);
    t.after(async () => {
      await service.server.stop();
    });
    await pressCall({ host: A.host });
    await pressCall({ host: B.host });

    // A widens: the service applies it and queues the record, which the next
    // poll carries into a parked batch.
    await chooseScope({ host: A.host }, 'workspace');
    await waitForWall('the parked scope record', () => state.batchParked);
    await waitForWall('the service on the wider boundary', () => scopeOf(service, A.panelId)?.mode === 'workspace');

    // A redials. The replacement call starts at its session, one revision below
    // the ended call's Workspace.
    await press({ host: A.host }, 'btnConnect', 'Hang up');
    await waitForWall('Call again', () => A.host.dom.element('connectLabel').textContent === 'Call');
    await press({ host: A.host }, 'btnConnect', 'Call');
    await waitForWall('the new call', () => A.host.dom.element('connectLabel').textContent === 'Hang up');
    await waitForWall('the new call at its session', () => scopeOf(service, A.panelId)?.mode === 'session');
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'frame-event');
    const beforeRelease = state.batches;

    // Release the ended call's record. It belongs to that call, so the
    // replacement must not adopt its Workspace.
    state.releaseBatch();
    await waitForWall('the delayed batch', () => state.batches > beforeRelease);
    assert.equal(A.host.dom.element('scopeSelect').value, 'session', 'the ended call’s record did not repaint the select');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'frame-event');
    assert.equal(A.host.dom.element('scopeBar').classList.contains('unconfirmed'), false);
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'session',
      sessionId: 's-frame-event',
      directory: PROJECT,
    });

    // A fresh status for the replacement agrees, and navigation does not resend
    // the ended call's choice.
    const beforeStatus = state.statusReads;
    const interval = A.host.intervals.find(({ ms }) => ms === 15_000);
    assert.ok(interval, 'the panel registered its status interval');
    interval.fn();
    await waitForWall('the fresh status', () => state.statusReads > beforeStatus);
    assert.equal(A.host.dom.element('scopeSelect').value, 'session');
    assert.equal(state.scopePosts.length, 1, 'the redial did not replay the ended call’s choice');

    // A record from the live call is still accepted.
    await chooseScope({ host: A.host }, 'workspace');
    await waitForWall('the live call on the wider boundary', () => scopeOf(service, A.panelId)?.mode === 'workspace');
    assert.equal(A.host.dom.element('scopeSelect').value, 'workspace');
    assert.equal(A.host.dom.element('scopeTarget').textContent, PANEL_COPY.scopeEverything);

    // The other direction: the ended call narrows to its project before it
    // ends, and that record is released after the replacement starts.
    state.parkBatch = true;
    await chooseScope({ host: A.host }, 'project');
    await waitForWall('the parked narrowing record', () => state.batchParked);
    await waitForWall('the service on the project', () => scopeOf(service, A.panelId)?.mode === 'project');
    await press({ host: A.host }, 'btnConnect', 'Hang up');
    await waitForWall('Call again after the narrowing', () => A.host.dom.element('connectLabel').textContent === 'Call');
    await press({ host: A.host }, 'btnConnect', 'Call');
    await waitForWall('the call after the narrowing', () => A.host.dom.element('connectLabel').textContent === 'Hang up');
    await waitForWall('the call after the narrowing at its session', () => scopeOf(service, A.panelId)?.mode === 'session');
    const beforeNarrowingRelease = state.batches;
    state.releaseBatch();
    await waitForWall('the delayed narrowing batch', () => state.batches > beforeNarrowingRelease);
    assert.equal(A.host.dom.element('scopeSelect').value, 'session', 'the ended call’s narrowing did not repaint the select');
    assert.equal(A.host.dom.element('scopeTarget').textContent, 'frame-event');
    assert.deepEqual(scopeOf(service, A.panelId), {
      mode: 'session',
      sessionId: 's-frame-event',
      directory: PROJECT,
    });

    // The neighbouring window never moved.
    assert.equal(B.host.dom.element('scopeSelect').value, 'session');
    assert.equal(B.host.dom.element('scopeTarget').textContent, 'frame-event-b');
    assert.deepEqual(scopeOf(service, B.panelId), {
      mode: 'session',
      sessionId: 's-frame-event-b',
      directory: PROJECT,
    });
    assert.equal(B.host.unknown.length, 0, 'no undeclared host call');
  });
});
