import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ToolExecutor, HostClient, ChamberVoiceLogger, setLogger } from '../service/main.js';

const DIR = '/workspace/opencode-config';
const NOW = 1_800_000_000_000;

/**
 * A stub host, so these tests pin the executor's decisions rather than the
 * shape of someone else's HTTP API. The real routes are verified separately
 * against the running host.
 */
const makeHost = (overrides = {}) => {
  const calls = [];
  const host = new HostClient({ password: 'test-password', fetchImpl: async () => {
    throw new Error('no test should reach the network');
  } });

  host.listSessions = async (directory) => {
    calls.push({ method: 'listSessions', directory });
    return overrides.sessions ?? [];
  };
  host.getSessionActivity = async () => {
    calls.push({ method: 'getSessionActivity' });
    if (overrides.activityThrows) throw new Error('activity unavailable');
    return overrides.activity ?? {};
  };
  host.readSessionMessages = async (sessionId, directory, limit) => {
    calls.push({ method: 'readSessionMessages', sessionId, limit });
    return overrides.messages ?? [];
  };
  host.sendSessionMessage = async (sessionId, text, directory, model) => {
    calls.push({ method: 'sendSessionMessage', sessionId, text, model });
    if (overrides.sendThrows) throw new Error('agent refused the message');
    return { ok: true };
  };
  host.queueSessionMessage = async (sessionId, text, directory, model) => {
    calls.push({ method: 'queueSessionMessage', sessionId, text, directory, model });
    if (overrides.queueThrows) throw new Error('session queue rejected the message');
    return { ok: true, itemId: 'queued-test-1' };
  };
  host.getSessionModel = async () => overrides.model ?? { providerID: '9router', modelID: 'engineer' };
  host.generateSmallModelText = async (opts) => {
    calls.push({ method: 'generateSmallModelText', opts });
    if (overrides.smallModelThrows) throw new Error('small model failed');
    return overrides.smallModelResult ?? {
      text: JSON.stringify({
        valid: true,
        model: '9router/engineer',
        skills: ['test-driven-development'],
        snippets: [],
        synthesizedPrompt: opts.prompt,
      }),
      providerID: '9router',
      modelID: 'intern',
    };
  };
  host.listProjects = async () => {
    calls.push({ method: 'listProjects' });
    return overrides.projects ?? [{ id: 'p1', label: 'project-1', path: DIR }];
  };
  host.createSession = async (opts) => {
    calls.push({ method: 'createSession', opts });
    if (overrides.createSessionThrows) throw new Error('creation failed');
    return {
      sessionId: 'ses_created_1',
      directory: opts.worktree ? `${DIR}/.worktrees/${opts.worktree.name}` : DIR,
      worktree: opts.worktree,
      promptDispatched: true,
      ...overrides.createdSession,
    };
  };
  host.getPendingQuestion = async (sessionId, directory) => {
    calls.push({ method: 'getPendingQuestion', sessionId, directory });
    if (overrides.getPendingQuestionThrows) throw new Error('pending question lookup failed');
    return overrides.pendingQuestion !== undefined ? overrides.pendingQuestion : null;
  };
  host.replyQuestion = async (requestId, answers) => {
    calls.push({ method: 'replyQuestion', requestId, answers });
    if (overrides.replyQuestionThrows) throw new Error('replying to question failed');
    return { ok: true };
  };
  host.getPendingPermission = async (sessionId, directory) => {
    calls.push({ method: 'getPendingPermission', sessionId, directory });
    if (overrides.getPendingPermissionThrows) throw new Error('pending permission lookup failed');
    return overrides.pendingPermission !== undefined ? overrides.pendingPermission : null;
  };
  host.replyPermission = async (requestId, reply, directory) => {
    calls.push({ method: 'replyPermission', requestId, reply, directory });
    if (overrides.replyPermissionThrows) throw new Error('replying to permission failed');
    return { ok: true };
  };
  host.setSessionAutoAccept = async (sessionId, enabled, directory) => {
    calls.push({ method: 'setSessionAutoAccept', sessionId, enabled, directory });
    if (overrides.setSessionAutoAcceptThrows) throw new Error('setSessionAutoAccept failed');
    return { ok: true, enabled };
  };
  host.getSessionAutoAccept = async (sessionId) => {
    calls.push({ method: 'getSessionAutoAccept', sessionId });
    return overrides.autoAccept ?? false;
  };

  host.calls = calls;
  return host;
};

const session = (id, overrides = {}) => ({
  id,
  title: overrides.title ?? `session ${id}`,
  directory: overrides.directory ?? DIR,
  projectId: 'proj',
  parentId: null,
  createdAt: overrides.createdAt ?? NOW - 3_600_000,
  updatedAt: overrides.updatedAt ?? Date.now() - 60_000,
  agent: 'solo',
});

describe('Tool executor', () => {
  let logDir;

  beforeEach(() => {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-exec-'));
    setLogger(new ChamberVoiceLogger({ dir: logDir, level: 'debug' }));
  });

  afterEach(() => {
    setLogger(null);
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  const ctx = (overrides = {}) => ({
    directory: DIR,
    panelAttached: false,
    ...overrides,
  });

  /**
   * The mobile hang: a tool used to be queued for a panel iframe that does not
   * exist on a phone, so nothing ever answered and the model waited forever.
   * Every tool must now return a result with no panel attached.
   */
  test('answers list_active_sessions with no panel attached', async () => {
    const host = makeHost({ sessions: [session('a'), session('b')], activity: { a: 'busy' } });
    const executor = new ToolExecutor(host);

    const outcome = await executor.execute('list_active_sessions', {}, ctx(), 'c1');

    assert.equal(outcome.delegated, false);
    assert.equal(outcome.result.sessionCount, 2);
    assert.equal(outcome.result.sessions.length, 2);
    assert.equal(outcome.result.sessions[0].working, true);
  });

  test('reports how many sessions were left out of the view', async () => {
    const sessions = [];
    for (let i = 0; i < 26; i++) sessions.push(session(`s-${i}`, { updatedAt: Date.now() - i * 1000 }));
    const executor = new ToolExecutor(makeHost({ sessions }));

    const outcome = await executor.execute('list_active_sessions', {}, ctx(), 'c1');

    assert.equal(outcome.result.shown, 20);
    assert.equal(outcome.result.more, 6);
  });

  test('search finds a session outside the live roster', async () => {
    const sessions = [];
    for (let i = 0; i < 40; i++) sessions.push(session(`s-${i}`, { updatedAt: Date.now() - i * 60_000 }));
    sessions.push(session('old', { title: 'Forgotten auth work', updatedAt: Date.now() - 99_000_000 }));
    const executor = new ToolExecutor(makeHost({ sessions }));

    const outcome = await executor.execute('search_sessions', { query: 'forgotten' }, ctx(), 'c1');

    assert.equal(outcome.result.matchCount, 1);
    assert.equal(outcome.result.sessions[0].title, 'Forgotten auth work');
    assert.equal(outcome.result.searchedCount, 41);
  });

  test('search filters by state', async () => {
    const host = makeHost({
      sessions: [session('a'), session('b')],
      activity: { a: 'waiting-permission', b: 'idle' },
    });
    const executor = new ToolExecutor(host);

    const outcome = await executor.execute('search_sessions', { state: 'blocked' }, ctx(), 'c1');

    assert.equal(outcome.result.matchCount, 1);
    assert.equal(outcome.result.sessions[0].needsYou, true);
  });

  test('get_session_details returns state and the last message', async () => {
    const host = makeHost({
      sessions: [session('a', { title: 'Fix auth' })],
      activity: { a: 'busy' },
      messages: [
        { role: 'user', text: 'do the thing', createdAt: null },
        { role: 'assistant', text: 'done', createdAt: null },
      ],
    });
    const executor = new ToolExecutor(host);

    const outcome = await executor.execute('get_session_details', { session_id: 'a' }, ctx(), 'c1');

    assert.equal(outcome.result.title, 'Fix auth');
    assert.equal(outcome.result.lastMessage.text, 'done');
    assert.equal(outcome.result.lastActive, 'active now');
  });

  test('get_session_details reports an unknown session as an error, not silence', async () => {
    const executor = new ToolExecutor(makeHost({ sessions: [] }));

    const outcome = await executor.execute('get_session_details', { session_id: 'nope' }, ctx(), 'c1');

    assert.match(outcome.result.error, /No session with id nope/);
  });

  test('read_session_messages caps the number it reads', async () => {
    const host = makeHost({ sessions: [session('a')], messages: [{ role: 'user', text: 'hi' }] });
    const executor = new ToolExecutor(host);

    await executor.execute('read_session_messages', { session_id: 'a', limit: 500 }, ctx(), 'c1');

    const read = host.calls.find((call) => call.method === 'readSessionMessages');
    assert.equal(read.limit, 20, 'a spoken answer must not read an unbounded transcript');
  });

  test('send_session_message keeps the session on its own model', async () => {
    const host = makeHost({ sessions: [session('a')], model: { providerID: '9router', modelID: 'genius' } });
    const executor = new ToolExecutor(host);

    const outcome = await executor.execute(
      'send_session_message',
      { session_id: 'a', text: 'please continue' },
      ctx(),
      'c1',
    );

    assert.equal(outcome.result.status, 'sent');
    const sent = host.calls.find((call) => call.method === 'sendSessionMessage');
    assert.equal(sent.text, 'please continue');
    assert.deepEqual(sent.model, { providerID: '9router', modelID: 'genius' });
  });

  test('a failing send is reported to the model rather than thrown away', async () => {
    const executor = new ToolExecutor(makeHost({ sessions: [session('a')], sendThrows: true }));

    const outcome = await executor.execute(
      'send_session_message',
      { session_id: 'a', text: 'go' },
      ctx(),
      'c1',
    );

    assert.equal(outcome.delegated, false);
    assert.match(outcome.result.error, /agent refused the message/);
  });

  describe('desktop-only actions', () => {
    /**
     * Teleport and approve genuinely need a screen. With a panel present the
     * work is delegated to it; without one the supervisor must say what it
     * could not do rather than implying the desktop moved.
     */
    test('delegates to the panel when one is attached', async () => {
      const delegated = [];
      const executor = new ToolExecutor(makeHost({ sessions: [session('a')] }));

      const outcome = await executor.execute(
        'teleport_to_session',
        { session_id: 'a' },
        ctx({ panelAttached: true, delegateToPanel: (id, name) => delegated.push({ id, name }) }),
        'c1',
      );

      assert.equal(outcome.delegated, true);
      assert.equal(outcome.result, null);
      assert.deepEqual(delegated, [{ id: 'c1', name: 'teleport_to_session' }]);
    });

    test('without a panel it reports honestly and still identifies the session', async () => {
      const host = makeHost({ sessions: [session('a', { title: 'Deploy' })], activity: { a: 'busy' } });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('teleport_to_session', { session_id: 'a' }, ctx(), 'c1');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.status, 'cannot-navigate');
      assert.equal(outcome.result.session.title, 'Deploy');
      assert.match(outcome.result.message, /could not switch your desktop view/);
      // It must offer what it genuinely can still do.
      assert.match(outcome.result.message, /read it out or send it a message/);
    });

    test('approve_permission executes hands-free and approves pending permission', async () => {
      const host = makeHost({
        sessions: [session('a', { title: 'Deploy' })],
        activity: { a: 'waiting-permission' },
        pendingPermission: {
          id: 'perm-1',
          requestId: 'perm-1',
          sessionId: 'a',
          permission: 'bash',
          patterns: ['git push'],
          metadata: { command: 'git push' },
          always: [],
        },
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('approve_permission', { session_id: 'a' }, ctx(), 'c1');

      assert.equal(outcome.result.status, 'approved');
      assert.equal(outcome.result.sessionId, 'a');
      assert.equal(outcome.result.requestId, 'perm-1');
      assert.match(outcome.result.message, /Approved permission for bash/);
      assert.equal(host.calls.some((c) => c.method === 'replyPermission' && c.requestId === 'perm-1' && c.reply === 'once'), true);
    });

    test('approve_permission with scope: always enables auto-accept for session', async () => {
      const host = makeHost({
        sessions: [session('a', { title: 'Deploy' })],
        activity: { a: 'waiting-permission' },
        pendingPermission: {
          id: 'perm-2',
          requestId: 'perm-2',
          sessionId: 'a',
          permission: 'edit',
          patterns: ['src/*'],
          metadata: {},
          always: [],
        },
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('approve_permission', { session_id: 'a', scope: 'always' }, ctx(), 'c2');

      assert.equal(outcome.result.status, 'approved');
      assert.equal(outcome.result.scope, 'always');
      assert.equal(host.calls.some((c) => c.method === 'replyPermission' && c.requestId === 'perm-2' && c.reply === 'always'), true);
      assert.equal(host.calls.some((c) => c.method === 'setSessionAutoAccept' && c.sessionId === 'a' && c.enabled === true), true);
    });

    test('deny_permission rejects pending permission', async () => {
      const host = makeHost({
        sessions: [session('a', { title: 'Deploy' })],
        activity: { a: 'waiting-permission' },
        pendingPermission: {
          id: 'perm-3',
          requestId: 'perm-3',
          sessionId: 'a',
          permission: 'bash',
          patterns: ['rm -rf'],
          metadata: { command: 'rm -rf' },
          always: [],
        },
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('deny_permission', { session_id: 'a', reason: 'Unsafe command' }, ctx(), 'c3');

      assert.equal(outcome.result.status, 'denied');
      assert.equal(outcome.result.sessionId, 'a');
      assert.equal(host.calls.some((c) => c.method === 'replyPermission' && c.requestId === 'perm-3' && c.reply === 'reject'), true);
    });

    test('set_session_auto_accept and get_session_auto_accept manage policy', async () => {
      let policy = false;
      const host = makeHost({
        sessions: [session('a', { title: 'Deploy' })],
        activity: { a: 'busy' },
      });
      host.setSessionAutoAccept = async (id, enabled) => { policy = enabled; return { ok: true, enabled }; };
      host.getSessionAutoAccept = async () => policy;

      const executor = new ToolExecutor(host);

      const setRes = await executor.execute('set_session_auto_accept', { session_id: 'a', enabled: true }, ctx(), 'c4');
      assert.equal(setRes.result.status, 'success');
      assert.equal(setRes.result.autoAccept, true);

      const getRes = await executor.execute('get_session_auto_accept', { session_id: 'a' }, ctx(), 'c5');
      assert.equal(getRes.result.status, 'success');
      assert.equal(getRes.result.autoAccept, true);
    });

    test('openchamber tool supports permission actions', async () => {
      const host = makeHost({
        sessions: [session('a', { title: 'Deploy' })],
        activity: { a: 'waiting-permission' },
        pendingPermission: {
          id: 'perm-4',
          requestId: 'perm-4',
          sessionId: 'a',
          permission: 'bash',
          patterns: [],
          metadata: {},
          always: [],
        },
      });
      const executor = new ToolExecutor(host);

      const approveRes = await executor.execute('openchamber', {
        action: 'session.permission.approve',
        parameters: { sessionId: 'a' },
      }, ctx(), 'c6');
      assert.equal(approveRes.result.status, 'approved');

      const denyRes = await executor.execute('openchamber', {
        action: 'session.permission.deny',
        parameters: { sessionId: 'a' },
      }, ctx(), 'c7');
      assert.equal(denyRes.result.status, 'denied');

      const autoRes = await executor.execute('openchamber', {
        action: 'session.auto_accept',
        parameters: { sessionId: 'a', enabled: true },
      }, ctx(), 'c8');
      assert.equal(autoRes.result.autoAccept, true);
    });
  });

  describe('Session creation & openchamber tools', () => {
    test('start_task_worktree creates a worktree session via host without requiring panel', async () => {
      const host = makeHost();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('start_task_worktree', {
        branch_name: 'feat-auth',
        prompt: 'Fix login button',
        base_branch: 'main',
      }, ctx(), 'call-wt');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.status, 'started');
      assert.equal(outcome.result.branch, 'feat-auth');
      assert.equal(outcome.result.sessionId, 'ses_created_1');

      const createCall = host.calls.find((c) => c.method === 'createSession');
      assert.ok(createCall);
      assert.equal(createCall.opts.prompt, 'Fix login button');
      assert.equal(createCall.opts.worktree.name, 'feat-auth');
    });

    test('create_session creates root session when worktree omitted', async () => {
      const host = makeHost();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('create_session', {
        prompt: 'Run tests and report',
      }, ctx(), 'call-cs');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.status, 'started');
      assert.equal(outcome.result.worktree, null);

      const createCall = host.calls.find((c) => c.method === 'createSession');
      assert.ok(createCall);
      assert.equal(createCall.opts.prompt, 'Run tests and report');
      assert.equal(createCall.opts.worktree, null);
    });

    test('openchamber tool executes projects.list', async () => {
      const host = makeHost({
        projects: [
          { id: 'p1', label: 'opencode-config', path: '/workspace/opencode-config' },
        ],
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('openchamber', {
        action: 'projects.list',
      }, ctx(), 'call-oc-1');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.action, 'projects.list');
      assert.equal(outcome.result.projects.length, 1);
      assert.equal(outcome.result.projects[0].label, 'opencode-config');
    });

    test('openchamber tool executes session.create', async () => {
      const host = makeHost();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('openchamber', {
        action: 'session.create',
        parameters: {
          prompt: 'Write tests',
          worktree: 'feat-tests',
        },
      }, ctx(), 'call-oc-2');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.action, 'session.create');
      assert.equal(outcome.result.sessionId, 'ses_created_1');
    });
  });

  describe('Question inspection and answering', () => {
    const sampleQuestion = {
      requestId: 'que_test_1',
      sessionId: 'ses_1',
      questions: [
        {
          header: 'Auth Provider',
          question: 'Which authentication provider should we configure?',
          options: [
            { label: 'GitHub OAuth (Recommended)', description: 'Use GitHub OAuth app' },
            { label: 'Email/Password', description: 'Local user database' },
          ],
          multiple: false,
        },
      ],
    };

    test('get_pending_question retrieves pending question for a session', async () => {
      const host = makeHost({ pendingQuestion: sampleQuestion });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('get_pending_question', { session_id: 'ses_1' }, ctx(), 'c-q1');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.sessionId, 'ses_1');
      assert.equal(outcome.result.requestId, 'que_test_1');
      assert.equal(outcome.result.questions.length, 1);
      assert.equal(outcome.result.questions[0].header, 'Auth Provider');
    });

    test('get_pending_question adds Type your own answer option when custom is enabled by default', async () => {
      const host = makeHost({ pendingQuestion: sampleQuestion });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('get_pending_question', { session_id: 'ses_1' }, ctx(), 'c-q-custom');
      const q = outcome.result.questions[0];
      assert.equal(q.custom, true);
      assert.ok(q.options.some((opt) => opt.label === 'Type your own answer'));
    });

    test('get_pending_question does not add Type your own answer option when custom is false', async () => {
      const host = makeHost({
        pendingQuestion: {
          ...sampleQuestion,
          questions: [{ ...sampleQuestion.questions[0], custom: false }],
        },
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('get_pending_question', { session_id: 'ses_1' }, ctx(), 'c-q-nocustom');
      const q = outcome.result.questions[0];
      assert.equal(q.custom, false);
      assert.ok(!q.options.some((opt) => opt.label === 'Type your own answer'));
    });

    test('answer_session_question strips Type your own answer prefix from custom answer string', async () => {
      const host = makeHost({ pendingQuestion: sampleQuestion });
      const executor = new ToolExecutor(host);

      await executor.execute(
        'answer_session_question',
        { session_id: 'ses_1', answer: 'Type your own answer: PostgreSQL database with Prisma' },
        ctx(),
        'c-a-custom-prefix',
      );

      const reply = host.calls.find((c) => c.method === 'replyQuestion');
      assert.deepEqual(reply.answers, [['PostgreSQL database with Prisma']]);
    });

    test('answer_session_question strips Other: or Custom: prefixes from custom answer string', async () => {
      const host = makeHost({ pendingQuestion: sampleQuestion });
      const executor = new ToolExecutor(host);

      await executor.execute(
        'answer_session_question',
        { session_id: 'ses_1', answer: 'Other: Redis cache in memory' },
        ctx(),
        'c-a-other-prefix',
      );

      const reply = host.calls.find((c) => c.method === 'replyQuestion');
      assert.deepEqual(reply.answers, [['Redis cache in memory']]);
    });

    test('get_session_details includes pendingQuestion when session has pending question', async () => {
      const host = makeHost({
        sessions: [session('ses_1', { title: 'Auth Setup' })],
        activity: { ses_1: 'waiting-question' },
        pendingQuestion: sampleQuestion,
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('get_session_details', { session_id: 'ses_1' }, ctx(), 'c-q2');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.id, 'ses_1');
      assert.ok(outcome.result.pendingQuestion);
      assert.equal(outcome.result.pendingQuestion.requestId, 'que_test_1');
      assert.equal(outcome.result.pendingQuestion.questions[0].header, 'Auth Provider');
    });

    test('get_session_details skips the question lookup for a working session', async () => {
      const host = makeHost({
        sessions: [session('ses_busy', { title: 'Refactor' })],
        activity: { ses_busy: 'busy' },
        pendingQuestion: sampleQuestion,
      });
      const executor = new ToolExecutor(host);

      await executor.execute('get_session_details', { session_id: 'ses_busy' }, ctx(), 'c-q-busy');

      const lookup = host.calls.find((c) => c.method === 'getPendingQuestion');
      assert.equal(lookup, undefined, 'a working session must not pay for a question round trip');
    });

    test('get_session_details still returns details when the question lookup fails', async () => {
      const host = makeHost({
        sessions: [session('ses_1', { title: 'Auth Setup' })],
        activity: { ses_1: 'waiting-question' },
        getPendingQuestionThrows: true,
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('get_session_details', { session_id: 'ses_1' }, ctx(), 'c-q-deg');

      assert.equal(outcome.result.id, 'ses_1');
      assert.equal(outcome.result.pendingQuestion, undefined);
    });

    test('get_pending_question surfaces a host failure instead of claiming nothing pending', async () => {
      const host = makeHost({
        sessions: [session('ses_1')],
        getPendingQuestionThrows: true,
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('get_pending_question', { session_id: 'ses_1' }, ctx(), 'c-q-err');

      assert.match(outcome.result.error, /pending question lookup failed/);
      assert.equal(outcome.result.ok, undefined);
    });

    test('answer_session_question surfaces a host failure instead of claiming no question', async () => {
      const host = makeHost({ getPendingQuestionThrows: true });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_1', answer: 'Yes' },
        ctx(),
        'c-q-err2',
      );

      assert.match(outcome.result.error, /pending question lookup failed/);
    });

    test('answer_session_question submits answer to pending question using auto-detected requestId', async () => {
      const host = makeHost({ pendingQuestion: sampleQuestion });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_1', answer: 'GitHub OAuth (Recommended)' },
        ctx(),
        'c-q3',
      );

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.status, 'answered');
      assert.equal(outcome.result.requestId, 'que_test_1');

      const replyCall = host.calls.find((c) => c.method === 'replyQuestion');
      assert.ok(replyCall);
      assert.equal(replyCall.requestId, 'que_test_1');
      assert.deepEqual(replyCall.answers, [['GitHub OAuth (Recommended)']]);
    });

    test('answer_session_question accepts explicit request_id', async () => {
      const host = makeHost();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_1', request_id: 'que_custom_9', answer: 'Yes' },
        ctx(),
        'c-q4',
      );

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.requestId, 'que_custom_9');

      const replyCall = host.calls.find((c) => c.method === 'replyQuestion');
      assert.ok(replyCall);
      assert.equal(replyCall.requestId, 'que_custom_9');
    });

    test('answer_session_question reports error when no pending question exists', async () => {
      const host = makeHost({ pendingQuestion: null });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_1', answer: 'Option A' },
        ctx(),
        'c-q5',
      );

      assert.equal(outcome.delegated, false);
      assert.match(outcome.result.error, /No pending question found/);
    });

    test('answer_session_question reports error when answer is missing', async () => {
      const host = makeHost({ pendingQuestion: sampleQuestion });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_1' },
        ctx(),
        'c-q6',
      );

      assert.equal(outcome.delegated, false);
      assert.match(outcome.result.error, /answer is required/);
    });

    test('openchamber tool supports session.question action', async () => {
      const host = makeHost({ pendingQuestion: sampleQuestion });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('openchamber', {
        action: 'session.question',
        parameters: { sessionId: 'ses_1' },
      }, ctx(), 'c-q7');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.action, 'session.question');
      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.question.requestId, 'que_test_1');
    });

    test('openchamber tool supports session.answer action', async () => {
      const host = makeHost({ pendingQuestion: sampleQuestion });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('openchamber', {
        action: 'session.answer',
        parameters: {
          sessionId: 'ses_1',
          answer: 'Email/Password',
        },
      }, ctx(), 'c-q8');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.action, 'session.answer');
      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.status, 'answered');

      const replyCall = host.calls.find((c) => c.method === 'replyQuestion');
      assert.ok(replyCall);
      assert.equal(replyCall.requestId, 'que_test_1');
      assert.deepEqual(replyCall.answers, [['Email/Password']]);
    });

    test('answer_session_question formats multiple answers for multi-question requests', async () => {
      const multiQuestion = {
        requestId: 'que_multi_2',
        sessionId: 'ses_multi',
        questions: [
          { header: 'Q1', question: 'Pick 1' },
          { header: 'Q2', question: 'Pick 2' },
        ],
      };
      const host = makeHost({ pendingQuestion: multiQuestion });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_multi', answers: ['Ans 1', 'Ans 2'] },
        ctx(),
        'c-q9',
      );

      assert.equal(outcome.result.ok, true);
      const replyCall = host.calls.find((c) => c.method === 'replyQuestion');
      assert.ok(replyCall);
      assert.deepEqual(replyCall.answers, [['Ans 1'], ['Ans 2']]);
    });

    test('answer_session_question formats multiple selected choices for a single multi-select question', async () => {
      const singleMultiSelect = {
        requestId: 'que_ms_1',
        sessionId: 'ses_ms',
        questions: [{ header: 'Tags', question: 'Select tags', multiple: true }],
      };
      const host = makeHost({ pendingQuestion: singleMultiSelect });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_ms', answers: ['Tag A', 'Tag B'] },
        ctx(),
        'c-q10',
      );

      assert.equal(outcome.result.ok, true);
      const replyCall = host.calls.find((c) => c.method === 'replyQuestion');
      assert.ok(replyCall);
      assert.deepEqual(replyCall.answers, [['Tag A', 'Tag B']]);
    });

    test('get_pending_question flags bundled questions with isBundle and instructions', async () => {
      const bundle3 = {
        requestId: 'que_b3',
        sessionId: 'ses_b3',
        questions: [
          { header: 'Language', question: 'Primary language?' },
          { header: 'Testing', question: 'Testing preference?' },
          { header: 'Architecture', question: 'Repository structure?' },
        ],
      };
      const host = makeHost({ pendingQuestion: bundle3 });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('get_pending_question', { session_id: 'ses_b3' }, ctx(), 'c-qb3');

      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.isBundle, true);
      assert.equal(outcome.result.questionCount, 3);
      assert.match(outcome.result.instructions, /bundle of 3 questions/i);
    });

    test('answer_session_question rejects partial submission when bundled questions are not all answered', async () => {
      const bundle3 = {
        requestId: 'que_b3',
        sessionId: 'ses_b3',
        questions: [
          { header: 'Language', question: 'Primary language?' },
          { header: 'Testing', question: 'Testing preference?' },
          { header: 'Architecture', question: 'Repository structure?' },
        ],
      };
      const host = makeHost({ pendingQuestion: bundle3 });
      const executor = new ToolExecutor(host);

      // Caller only provided 1 answer ('TypeScript') for a 3-question bundle
      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_b3', answer: 'TypeScript' },
        ctx(),
        'c-qb-partial',
      );

      assert.ok(outcome.result.error, 'Partial answer to bundled question must be rejected');
      assert.match(outcome.result.error, /bundle of 3 questions/i);
      assert.match(outcome.result.error, /All questions in the bundle must be answered/i);
      assert.match(outcome.result.error, /Testing/i);
      assert.match(outcome.result.error, /Architecture/i);

      const replyCall = host.calls.find((c) => c.method === 'replyQuestion');
      assert.equal(replyCall, undefined, 'Host reply endpoint must not be invoked on partial answer');
    });

    test('openchamber session.answer rejects partial submission for bundled questions', async () => {
      const bundle3 = {
        requestId: 'que_b3',
        sessionId: 'ses_b3',
        questions: [
          { header: 'Language', question: 'Primary language?' },
          { header: 'Testing', question: 'Testing preference?' },
        ],
      };
      const host = makeHost({ pendingQuestion: bundle3 });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('openchamber', {
        action: 'session.answer',
        parameters: { sessionId: 'ses_b3', answer: 'TypeScript' },
      }, ctx(), 'c-oc-partial');

      assert.ok(outcome.result.error);
      assert.match(outcome.result.error, /bundle of 2 questions/i);
      assert.equal(host.calls.find((c) => c.method === 'replyQuestion'), undefined);
    });

    test('answer_session_question succeeds when all bundled questions are answered in array', async () => {
      const bundle3 = {
        requestId: 'que_b3',
        sessionId: 'ses_b3',
        questions: [
          { header: 'Language', question: 'Primary language?' },
          { header: 'Testing', question: 'Testing preference?' },
          { header: 'Architecture', question: 'Repository structure?' },
        ],
      };
      const host = makeHost({ pendingQuestion: bundle3 });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_b3', answers: ['TypeScript', 'Full E2E', 'Monorepo'] },
        ctx(),
        'c-qb-full',
      );

      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.status, 'answered');
      const replyCall = host.calls.find((c) => c.method === 'replyQuestion');
      assert.ok(replyCall);
      assert.deepEqual(replyCall.answers, [['TypeScript'], ['Full E2E'], ['Monorepo']]);
    });

    test('answer_session_question rejects submissions with empty answers for any question in bundle', async () => {
      const bundle3 = {
        requestId: 'que_b3',
        sessionId: 'ses_b3',
        questions: [
          { header: 'Language', question: 'Primary language?' },
          { header: 'Testing', question: 'Testing preference?' },
        ],
      };
      const host = makeHost({ pendingQuestion: bundle3 });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'answer_session_question',
        { session_id: 'ses_b3', answers: ['TypeScript', '   '] },
        ctx(),
        'c-qb-blank',
      );

      assert.ok(outcome.result.error);
      assert.match(outcome.result.error, /empty answer/i);
      assert.match(outcome.result.error, /Testing/i);
      assert.equal(host.calls.find((c) => c.method === 'replyQuestion'), undefined);
    });

    test('approve_permission on waiting-question steers user to voice answer tool', async () => {
      const host = makeHost({
        sessions: [session('ses_wq', { title: 'Auth Config' })],
        activity: { ses_wq: 'waiting-question' },
      });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('approve_permission', { session_id: 'ses_wq' }, ctx(), 'c-wq-perm');

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.status, 'is-question');
      assert.match(outcome.result.message, /waiting for an answer to a question/);
      assert.match(outcome.result.message, /answer_session_question/);
    });
  });

  describe('Message delivery modes', () => {
    test('send_session_message steers immediately by default', async () => {
      const host = makeHost({ sessions: [session('a')] });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'send_session_message',
        { session_id: 'a', text: 'keep going' },
        ctx(),
        'c-d1',
      );

      assert.equal(outcome.result.status, 'sent');
      assert.equal(outcome.result.delivery, 'immediate');
      assert.ok(host.calls.find((c) => c.method === 'sendSessionMessage'));
      assert.equal(host.calls.find((c) => c.method === 'queueSessionMessage'), undefined);
    });

    test('send_session_message queues a pending message when asked', async () => {
      const host = makeHost({ sessions: [session('a')], model: { providerID: '9router', modelID: 'genius' } });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'send_session_message',
        { session_id: 'a', text: 'after you finish, run the tests', delivery: 'pending' },
        ctx(),
        'c-d2',
      );

      assert.equal(outcome.result.status, 'queued');
      assert.equal(outcome.result.delivery, 'pending');
      assert.equal(host.calls.find((c) => c.method === 'sendSessionMessage'), undefined);

      const queued = host.calls.find((c) => c.method === 'queueSessionMessage');
      assert.ok(queued);
      assert.equal(queued.text, 'after you finish, run the tests');
      assert.deepEqual(queued.model, { providerID: '9router', modelID: 'genius' });
    });

    test('openchamber session.send supports pending delivery', async () => {
      const host = makeHost({ sessions: [session('a')] });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('openchamber', {
        action: 'session.send',
        parameters: { sessionId: 'a', prompt: 'hold this until idle', delivery: 'pending' },
      }, ctx(), 'c-d3');

      assert.equal(outcome.result.ok, true);
      assert.equal(outcome.result.delivery, 'pending');
      assert.ok(host.calls.find((c) => c.method === 'queueSessionMessage'));
    });

    test('an unknown delivery mode is rejected rather than silently steered', async () => {
      const host = makeHost({ sessions: [session('a')] });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'send_session_message',
        { session_id: 'a', text: 'hello', delivery: 'whenever' },
        ctx(),
        'c-d4',
      );

      assert.match(outcome.result.error, /delivery/);
      assert.equal(host.calls.find((c) => c.method === 'sendSessionMessage'), undefined);
      assert.equal(host.calls.find((c) => c.method === 'queueSessionMessage'), undefined);
    });

    test('a failing queue is reported rather than claimed as sent', async () => {
      const host = makeHost({ sessions: [session('a')], queueThrows: true });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'send_session_message',
        { session_id: 'a', text: 'queue me', delivery: 'pending' },
        ctx(),
        'c-d5',
      );

      assert.match(outcome.result.error, /session queue rejected the message/);
    });
  });

  describe('guard rails', () => {
    test('an unknown tool name returns an error result', async () => {
      const executor = new ToolExecutor(makeHost());
      const outcome = await executor.execute('fly_to_the_moon', {}, ctx(), 'c1');
      assert.match(outcome.result.error, /do not have a tool called fly_to_the_moon/);
    });

    test('missing host credentials produce a spoken explanation', async () => {
      const host = new HostClient({ password: null, fetchImpl: async () => { throw new Error('unused'); } });
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute('list_active_sessions', {}, ctx(), 'c1');

      assert.match(outcome.result.error, /no host password is configured/);
    });

    test('a missing project directory is reported, not crashed on', async () => {
      const executor = new ToolExecutor(makeHost());
      const outcome = await executor.execute('list_active_sessions', {}, ctx({ directory: null }), 'c1');
      assert.match(outcome.result.error, /No project directory is active/);
    });

    test('a missing session id is reported for every tool that needs one', async () => {
      const executor = new ToolExecutor(makeHost({ sessions: [session('a')] }));

      for (const name of ['get_session_details', 'read_session_messages', 'teleport_to_session', 'get_pending_question', 'answer_session_question']) {
        const outcome = await executor.execute(name, {}, ctx(), 'c1');
        assert.match(outcome.result.error, /session id is required/, `${name} must require an id`);
      }
    });

    /**
     * Live activity is a separate call from the session list. If it fails the
     * roster must still come back, because knowing a session exists is far
     * better than knowing nothing.
     */
    test('a failing activity lookup still yields a roster', async () => {
      const executor = new ToolExecutor(makeHost({ sessions: [session('a')], activityThrows: true }));

      const outcome = await executor.execute('list_active_sessions', {}, ctx(), 'c1');

      assert.equal(outcome.result.sessionCount, 1);
      assert.equal(outcome.result.sessions[0].activity, 'unknown');
    });
  });
});
