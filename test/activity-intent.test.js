/**
 * Incident 1849, explicit activity intent.
 *
 * `read_reply` answers a last-reply request. It answers an activity question
 * only when the call asks for activity, so the ordinary no-name call keeps the
 * 14:42 guard: under Project or Workspace it still reaches nothing and speaks
 * no neighbour and no count.
 *
 * Activity is roster-only. It reads the sessions the service was last told
 * about, filtered by the call's current scope, and never a reply body, a host
 * list, a path or a neighbour outside that scope. Absence of events is unknown,
 * never "none".
 *
 * Synthetic host, fake provider, no real session, microphone or network.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeHost } from './helpers/frame.js';
import { bootService, fakeProvider, sessionEvent, tick } from './helpers/inprocess.js';
import { loadServerModule } from './helpers/build-service-server.js';

const { supervision, createToolExecutor, TOOL_DECLARATIONS } = await loadServerModule();

const PROJECT = '/workspace/code/demo';
const OTHER = '/workspace/code/other';
const settle = (turns = 10) => tick(turns);

const GUARD_SESSION =
  'Say which session you mean. This window has no session open, and this call can reach no session until it has one.';
const GUARD_PROJECT =
  'Say which session you mean. With no name I can only read the session this window has open, and this call can reach this project.';
const GUARD_WORKSPACE =
  'Say which session you mean. With no name I can only read the session this window has open, and this call can reach this workspace.';
const COLD =
  'I have not been told of any sessions here, so I cannot tell you whether any are active.';

async function waitFor(description, predicate, turns = 800) {
  for (let turn = 0; turn < turns; turn += 1) {
    if (predicate()) return;
    await tick(1);
  }
  throw new Error(`timed out waiting for ${description}`);
}

const hostCallsOf = (service, name) => service.hostCalls.filter((call) => call.name === name);

async function boot() {
  supervision.clear();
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

async function openWindow(service, session) {
  const host = makeHost({ service, directory: PROJECT, session });
  const before = service.requests.length;
  host.start();
  await waitFor('attach', () =>
    service.requests.slice(before).some((request) => request.body?.action === 'attach-confirmed'));
  await settle(12);
  return host;
}

async function pressCall(host) {
  host.dom.element('btnConnect').onclick();
  await waitFor('a live call', () => host.dom.element('connectLabel').textContent === 'Hang up');
  await settle(8);
}

async function pressHangUp(host) {
  host.dom.element('btnConnect').onclick();
  await waitFor('Call again', () => host.dom.element('connectLabel').textContent === 'Call');
  await settle(8);
}

async function chooseScope(host, mode) {
  const select = host.dom.element('scopeSelect');
  select.value = mode;
  select.onchange();
  await settle(14);
}

async function callTool(provider, callId, name, args) {
  const before = provider.toolResults.length;
  provider.emit('toolCall', { callId, name, args });
  await waitFor(`${name} result`, () => provider.toolResults.length > before);
  return provider.toolResults[provider.toolResults.length - 1].output;
}

async function post(service, type, options) {
  const response = await service.request({
    method: 'POST',
    path: '/session-events',
    body: sessionEvent(type, options),
  });
  assert.equal(response.status, 200, response.text);
}

/**
 * Six sessions, four of them working or blocked. `idle-notes` is an idle
 * decoy in this project; `far-notes` is idle elsewhere. A workspace overview
 * must count four and name four; a project overview must count two.
 */
async function seedSix(service) {
  for (const [sessionId, title, directory] of [
    ['s-alpha', 'alpha-notes', PROJECT],
    ['s-beta', 'beta-notes', PROJECT],
    ['s-gamma', 'gamma-notes', OTHER],
    ['s-delta', 'delta-notes', OTHER],
    ['s-idle', 'idle-notes', PROJECT],
    ['s-far', 'far-notes', OTHER],
  ]) {
    await post(service, 'session-created', {
      sessionId,
      projectDirectory: directory,
      content: { type: 'session-created', sessionTitle: title },
    });
  }

  await post(service, 'turn-started', {
    sessionId: 's-alpha',
    projectDirectory: PROJECT,
    content: { type: 'turn-started', sessionTitle: 'alpha-notes' },
  });
  await post(service, 'permission-asked', {
    sessionId: 's-beta',
    projectDirectory: PROJECT,
    permission: { requestId: 'perm-beta' },
    content: {
      type: 'permission-asked',
      sessionTitle: 'beta-notes',
      action: 'run the test suite',
      resources: ['Bash'],
      message: null,
    },
  });
  await post(service, 'question-asked', {
    sessionId: 's-gamma',
    projectDirectory: OTHER,
    question: { kind: 'form', id: 'form-gamma' },
    content: {
      type: 'question-asked',
      sessionTitle: 'gamma-notes',
      ask: {
        kind: 'form',
        id: 'form-gamma',
        title: 'Which branch?',
        fields: [
          { key: 'branch', type: 'string', title: 'Branch', description: null, required: true },
        ],
      },
    },
  });
  await post(service, 'turn-started', {
    sessionId: 's-delta',
    projectDirectory: OTHER,
    content: { type: 'turn-started', sessionTitle: 'delta-notes' },
  });
}

function assertNoOverviewLeak(output, titles) {
  const serialized = JSON.stringify(output);
  for (const title of titles) {
    assert.equal(serialized.includes(title), false, `${title} is not disclosed`);
  }
}

test('Workspace activity counts and names the four working or blocked sessions only', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-workspace', 'read_reply', {
    purpose: 'activity',
  });

  assert.equal(output.ok, true, output.say);
  assert.match(output.say, /The last I was told of 4 sessions across the workspace working or blocked/);
  for (const title of ['alpha-notes', 'beta-notes', 'gamma-notes', 'delta-notes']) {
    assert.match(output.say, new RegExp(title), `${title} is named`);
  }
  assert.equal(output.say.includes('idle-notes'), false, 'an idle session is not an active one');
  assert.equal(output.say.includes('far-notes'), false, 'an idle session is not an active one');
  assert.match(output.say, /working/);
  assert.match(output.say, /waiting on a permission/);
  assert.match(output.say, /waiting on a question/);
  assert.equal(output.data?.active, 4, 'the count is the active count, not the roster size');
  assert.equal(JSON.stringify(output.data ?? {}).includes('alpha-notes'), false, 'no title in metadata');

  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0, 'no reply is read');
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0, 'no status is read');
  assert.equal(host.typesOf('open-session').length, 0, 'nothing navigated');
  assert.equal(providers.length, 1, 'no extra provider was created');
  assert.deepEqual(providers[0].sentText, [], 'the service sent no text of its own');
  assert.deepEqual(providers[0].sentAudio, [], 'the service sent no audio of its own');
});

test('a call without the scope confirmation cannot run an activity read', async () => {
  const { service, providers } = await boot();

  const refused = await service.request({
    method: 'POST',
    path: '/control',
    body: {
      v: 2,
      action: 'connect',
      payload: {
        directory: PROJECT,
        scope: { mode: 'workspace', sessionId: null, directory: PROJECT },
      },
    },
  });

  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.body.code, 'PANEL_UPDATE_REQUIRED');
  assert.equal(refused.body.field, 'scopeConfirmation');
  assert.equal(providers.length, 0, 'no call was created, so no activity could run');
  assert.deepEqual(
    service.hostCalls.filter((call) => call.name.startsWith('sessions.')),
    [],
    'no host session call was made',
  );
});

test('Project activity filters before counting, so a neighbour project is invisible', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'project');
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-project', 'read_reply', {
    purpose: 'activity',
  });

  assert.equal(output.ok, true, output.say);
  assert.match(output.say, /The last I was told of 2 sessions in this project working or blocked/);
  assert.match(output.say, /alpha-notes/);
  assert.match(output.say, /beta-notes/);
  for (const outside of ['gamma-notes', 'delta-notes', 'idle-notes', 'far-notes']) {
    assert.equal(output.say.includes(outside), false, `${outside} is outside this project`);
  }
  assert.equal(output.data?.active, 2);
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);
});

test('duplicate titles are told apart without a folder or a path', async (t) => {
  const { service, providers } = await boot();
  const LEFT = '/workspace/code/left';
  const RIGHT = '/workspace/code/right';
  for (const [sessionId, directory] of [
    ['s-dup-a', LEFT],
    ['s-dup-b', RIGHT],
  ]) {
    await post(service, 'session-created', {
      sessionId,
      projectDirectory: directory,
      content: { type: 'session-created', sessionTitle: 'same-notes' },
    });
    await post(service, 'turn-started', {
      sessionId,
      projectDirectory: directory,
      content: { type: 'turn-started', sessionTitle: 'same-notes' },
    });
  }
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-duplicates', 'read_reply', {
    purpose: 'activity',
  });

  assert.equal(output.ok, true, output.say);
  assert.match(output.say, /"same-notes" ending /, 'a short id separates the two');
  assert.equal(output.say.includes('left'), false, 'no folder is spoken');
  assert.equal(output.say.includes('right'), false, 'no folder is spoken');
  assert.equal(output.data?.active, 2);
});

test('an ambiguous activity name never answers with a folder', async (t) => {
  const { service, providers } = await boot();
  const LEFT = '/workspace/code/left';
  const RIGHT = '/workspace/code/right';
  for (const [sessionId, directory] of [
    ['s-dup-a', LEFT],
    ['s-dup-b', RIGHT],
  ]) {
    await post(service, 'session-created', {
      sessionId,
      projectDirectory: directory,
      content: { type: 'session-created', sessionTitle: 'same-notes' },
    });
    await post(service, 'turn-started', {
      sessionId,
      projectDirectory: directory,
      content: { type: 'turn-started', sessionTitle: 'same-notes' },
    });
  }
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-ambiguous', 'read_reply', {
    session: 'same-notes',
    purpose: 'activity',
  });

  assert.equal(output.ok, false, output.say);
  assert.match(output.say, /Which one\?/);
  assert.match(output.say, /"same-notes" ending /, 'a short id separates the two');
  assert.equal(output.say.includes('left'), false, 'no folder is spoken');
  assert.equal(output.say.includes('right'), false, 'no folder is spoken');
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);
});

test('a cold roster is unknown, never "none are active"', async (t) => {
  const { service, providers } = await boot();
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-cold', 'read_reply', {
    purpose: 'activity',
  });

  assert.equal(output.say, COLD);
  assert.doesNotMatch(output.say, /no active sessions|none are active|no sessions are|0 sessions/i);
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);
  assert.equal(host.typesOf('open-session').length, 0);
});

test('a known but idle roster says none are working or blocked', async (t) => {
  const { service, providers } = await boot();
  for (const [sessionId, title] of [
    ['s-idle-1', 'idle-one'],
    ['s-idle-2', 'idle-two'],
  ]) {
    await post(service, 'session-created', {
      sessionId,
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: title },
    });
    await post(service, 'turn-started', {
      sessionId,
      projectDirectory: PROJECT,
      content: { type: 'turn-started', sessionTitle: title },
    });
    await post(service, 'turn-finished', {
      sessionId,
      projectDirectory: PROJECT,
      content: { type: 'turn-finished', sessionTitle: title, reply: 'done' },
    });
  }
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-idle', 'read_reply', {
    purpose: 'activity',
  });

  assert.equal(output.say, 'The last I was told of 2 sessions across the workspace: none of them are working or blocked.');
  assert.equal(output.data?.active, 0);
  assert.doesNotMatch(output.say, /\b0 sessions|no active sessions|none are active/i);
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);
});

test('Session activity names the open session, its status, and no neighbour', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, { id: 's-beta', title: 'beta-notes' });
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-session', 'read_reply', {
    purpose: 'activity',
  });

  assert.match(output.say, /The last I was told: "beta-notes" is waiting on a permission\./);
  assertNoOverviewLeak(output, ['alpha-notes', 'gamma-notes', 'delta-notes', 'idle-notes', 'far-notes']);
  assert.equal(output.data?.session, 'beta-notes');
  assert.equal(output.data?.status, 'waiting on a permission');
  assert.equal('active' in (output.data ?? {}), false, 'a session answer carries no count');
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);

  const foreign = await callTool(providers[0], 'activity-session-foreign', 'read_reply', {
    session: 'alpha-notes',
    purpose: 'activity',
  });
  assert.equal(foreign.say, 'I cannot find a session called "alpha-notes".');
  assert.equal(foreign.say.includes('working'), false, 'a neighbour title is not resolved or described');
});

test('a cold Session id asks the host about that one id only, and reads no reply', async (t) => {
  const { service, providers } = await boot();
  const host = await openWindow(service, { id: 's-ghost', title: 'ghost-notes' });
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await pressCall(host);

  const asked = { status: [], lastReply: [] };
  service.host.sessions.status = async (sessionId) => {
    asked.status.push(sessionId);
    return { status: 'busy' };
  };
  service.host.sessions.lastReply = async (sessionId) => {
    asked.lastReply.push(sessionId);
    return { reply: 'Ghost answer.' };
  };

  const output = await callTool(providers[0], 'activity-ghost', 'read_reply', {
    purpose: 'activity',
  });

  assert.equal(output.say, 'This session is working.');
  assert.equal(output.say.includes('ghost-notes'), false, 'the panel title is not re-authorized');
  assert.deepEqual(asked.status, ['s-ghost'], 'only the confirmed id was asked');
  assert.deepEqual(asked.lastReply, [], 'activity never reads a reply');
  assert.equal(JSON.stringify(output).includes('Ghost answer.'), false, 'no reply body');
});

test('Session activity with no id refuses, names nobody, and asks the host nothing', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-no-id', 'read_reply', {
    purpose: 'activity',
  });

  assert.equal(output.say, GUARD_SESSION);
  assertNoOverviewLeak(output, ['alpha-notes', 'beta-notes', 'gamma-notes', 'delta-notes']);
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);
});

test('a named activity read resolves inside the scope and never returns a reply', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-named', 'read_reply', {
    session: 'alpha-notes',
    purpose: 'activity',
  });

  assert.match(output.say, /"alpha-notes" is working\./);
  assert.equal(output.say.includes('beta-notes'), false);
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0, 'activity reads no reply');
  assert.equal(output.data?.session, 'alpha-notes');
});

test('the ordinary no-name read still refuses under Project and Workspace', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'project');
  await pressCall(host);

  const project = await callTool(providers[0], 'reply-project', 'read_reply', {});
  assert.equal(project.say, GUARD_PROJECT);
  assertNoOverviewLeak(project, ['alpha-notes', 'beta-notes', 'gamma-notes', 'delta-notes']);
  assert.doesNotMatch(project.say, /\b\d+\b/, 'no count is spoken');

  const explicit = await callTool(providers[0], 'reply-project-explicit', 'read_reply', {
    purpose: 'reply',
  });
  assert.equal(explicit.say, GUARD_PROJECT, 'reply is the default, stated or omitted');

  await chooseScope(host, 'workspace');
  const workspace = await callTool(providers[0], 'reply-workspace', 'read_reply', {});
  assert.equal(workspace.say, GUARD_WORKSPACE);
  assertNoOverviewLeak(workspace, ['alpha-notes', 'beta-notes', 'gamma-notes', 'delta-notes']);

  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);
});

test('an unknown purpose is refused before the roster or the host is touched', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const output = await callTool(providers[0], 'activity-unknown-purpose', 'read_reply', {
    purpose: 'overview',
  });

  assert.equal(output.ok, false);
  assert.equal(output.say, 'Say reply or activity.');
  assert.equal(output.say.includes('alpha-notes'), false);
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);

  const numeric = await callTool(providers[0], 'activity-numeric-purpose', 'read_reply', {
    purpose: 123,
  });
  assert.equal(numeric.ok, false, 'a non-string purpose is not the default reply');
  assert.equal(numeric.say, 'Say reply or activity.');
  assert.equal(hostCallsOf(service, 'sessions.lastReply').length, 0);
  assert.equal(hostCallsOf(service, 'sessions.status').length, 0);
});

test('a scope change is respected by the next activity read', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, null);
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const wide = await callTool(providers[0], 'activity-wide', 'read_reply', { purpose: 'activity' });
  assert.match(wide.say, /4 sessions across the workspace/);

  await chooseScope(host, 'project');
  const narrow = await callTool(providers[0], 'activity-narrow', 'read_reply', {
    purpose: 'activity',
  });
  assert.match(narrow.say, /2 sessions in this project/);
  assert.equal(narrow.say.includes('gamma-notes'), false);
  assert.equal(narrow.say.includes('delta-notes'), false);
});

test('a redial at its session does not replay the ended call’s workspace overview', async (t) => {
  const { service, providers } = await boot();
  await seedSix(service);
  const host = await openWindow(service, { id: 's-alpha', title: 'alpha-notes' });
  t.after(async () => {
    await host.dispose();
    await service.server.stop();
  });
  await chooseScope(host, 'workspace');
  await pressCall(host);

  const wide = await callTool(providers[0], 'activity-redial-wide', 'read_reply', {
    purpose: 'activity',
  });
  assert.match(wide.say, /4 sessions across the workspace/);

  await pressHangUp(host);
  await pressCall(host);
  await waitFor('two calls', () => providers.length === 2);

  const narrow = await callTool(providers[1], 'activity-redial-narrow', 'read_reply', {
    purpose: 'activity',
  });
  assert.match(narrow.say, /"alpha-notes" is working\./);
  assertNoOverviewLeak(narrow, ['beta-notes', 'gamma-notes', 'delta-notes', 'idle-notes', 'far-notes']);
  assert.equal('active' in (narrow.data ?? {}), false, 'the new call carries no old count');
});

test('a Project scope with no directory says no project is open, not "none active"', async () => {
  supervision.clear();
  supervision.register({ id: 's-alpha', title: 'alpha-notes', directory: PROJECT });
  const results = [];
  const hostCalls = [];
  const executor = createToolExecutor({
    host: {
      sessions: {
        status: async (sessionId) => {
          hostCalls.push(['status', sessionId]);
          return { status: 'idle' };
        },
        lastReply: async (sessionId) => {
          hostCalls.push(['lastReply', sessionId]);
          return { reply: null };
        },
      },
    },
    transport: {
      panelAvailable: () => false,
      emitToolCall: () => {},
      sendToolResult: async (callId, output) => results.push({ callId, output }),
      emitToolTranscript: () => {},
      emitToolError: () => {},
    },
    provider: () => null,
    directory: () => null,
    scope: () => ({ mode: 'project', sessionId: null, directory: null }),
    scopeEpoch: () => 1,
    stillCurrent: () => true,
  });

  await executor.execute({
    callId: 'activity-no-project',
    name: 'read_reply',
    args: { purpose: 'activity' },
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].output.ok, false);
  assert.equal(
    results[0].output.say,
    'No project is open, so I cannot tell you what is active.',
  );
  assert.equal(results[0].output.say.includes('alpha-notes'), false);
  assert.deepEqual(hostCalls, []);
});

test('a cold session status that resolves after the scope moved is not delivered', async () => {
  supervision.clear();
  let scope = { mode: 'session', sessionId: 's-ghost', directory: PROJECT };
  let epoch = 1;
  let live = true;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let asked = null;
  let replyAsked = false;
  const results = [];
  const executor = createToolExecutor({
    host: {
      sessions: {
        status: async (sessionId) => {
          asked = sessionId;
          await gate;
          return { status: 'busy' };
        },
        lastReply: async () => {
          replyAsked = true;
          return { reply: 'must not be read' };
        },
      },
    },
    transport: {
      panelAvailable: () => false,
      emitToolCall: () => {},
      sendToolResult: async (callId, output) => results.push({ callId, output }),
      emitToolTranscript: () => {},
      emitToolError: () => {},
    },
    provider: () => null,
    directory: () => PROJECT,
    scope: () => scope,
    scopeEpoch: () => epoch,
    stillCurrent: () => live,
  });

  const pending = executor.execute({
    callId: 'activity-race',
    name: 'read_reply',
    args: { purpose: 'activity' },
  });

  await waitFor('the parked status read', () => asked === 's-ghost');

  // The window moves after the status read left but before it answers.
  scope = { mode: 'workspace', sessionId: null, directory: PROJECT };
  epoch = 2;
  release();
  await pending;

  assert.equal(results.length, 1);
  const output = results[0].output;
  assert.equal(output.ok, false);
  const wire = JSON.stringify(output);
  assert.equal(wire.includes('working'), false, 'the stale status is not spoken');
  assert.equal(wire.includes('busy'), false, 'the stale status is not spoken');
  assert.equal(wire.includes('s-ghost'), false, 'the stale id is not spoken');
  assert.equal(replyAsked, false, 'activity never reads a reply, even after a race');
});

test('the declaration adds an optional activity purpose and stays JSON-clean', () => {
  const read = TOOL_DECLARATIONS.find((declaration) => declaration.name === 'read_reply');
  assert.ok(read, 'read_reply is declared');
  const purpose = read.parameters.properties.purpose;
  assert.ok(purpose, 'the purpose property is declared');
  assert.deepEqual(purpose.enum, ['reply', 'activity']);
  assert.equal(read.parameters.required.includes('purpose'), false, 'the purpose is optional');
  assert.match(read.description, /activity/i);
  assert.match(read.description, /working or blocked|active/i);
  assert.match(read.description, /never their replies|never a reply/i);

  const serialized = JSON.stringify(read);
  assert.deepEqual(JSON.parse(serialized), read, 'the declaration survives a JSON round trip');
  assert.equal(serialized.includes(PROJECT), false, 'no workspace path is in the declaration');
  assert.equal(serialized.includes('undefined'), false, 'no undefined value is in the declaration');
});
