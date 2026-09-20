import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { HostClient } from '../service/main.js';

describe('HostClient project and session creation', () => {
  test('listProjects fetches /api/config/settings and maps projects cleanly', async () => {
    const mockProjects = [
      { id: 'proj-1', label: 'opencode-config', path: '/workspace/opencode-config' },
      { id: 'proj-2', label: 'cmp', path: '/workspace/clients/PARRIS/cmp' },
    ];

    const requestedUrls = [];
    const fetchImpl = async (url, opts) => {
      requestedUrls.push({ url: String(url), method: opts?.method });
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/config/settings')) {
        return new Response(JSON.stringify({ projects: mockProjects }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const projects = await client.listProjects();
    assert.equal(projects.length, 2);
    assert.equal(projects[0].id, 'proj-1');
    assert.equal(projects[0].label, 'opencode-config');
    assert.equal(projects[0].path, '/workspace/opencode-config');
  });

  test('createSession calls /api/openchamber/sessions with proper payload', async () => {
    let capturedBody = null;
    let capturedMethod = null;

    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/openchamber/sessions')) {
        capturedMethod = opts?.method;
        capturedBody = JSON.parse(opts?.body || '{}');
        return new Response(
          JSON.stringify({
            sessionId: 'ses_123',
            directory: '/workspace/worktrees/feat-voice',
            worktree: { name: 'feat-voice' },
            promptDispatched: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const result = await client.createSession({
      directory: '/workspace/repo',
      projectId: 'proj-1',
      prompt: 'Implement feature',
      worktree: { name: 'feat-voice' },
      title: 'Voice: feat-voice',
    });

    assert.equal(capturedMethod, 'POST');
    assert.equal(capturedBody.directory, '/workspace/repo');
    assert.equal(capturedBody.projectId, 'proj-1');
    assert.equal(capturedBody.prompt, 'Implement feature');
    assert.deepEqual(capturedBody.worktree, { name: 'feat-voice' });
    assert.equal(result.sessionId, 'ses_123');
    assert.equal(result.promptDispatched, true);
  });

  test('getPendingQuestion finds pending question from /api/sessions/status', async () => {
    const mockStatusResponse = {
      sessions: {
        ses_abc: { status: 'waiting-question', lastUpdateAt: 1000 },
      },
      pending: {
        ses_abc: {
          permissions: [],
          questions: [
            {
              id: 'que_456',
              sessionID: 'ses_abc',
              questions: [
                {
                  header: 'Confirm',
                  question: 'Proceed with migration?',
                  options: [{ label: 'Yes (Recommended)', description: 'Migrate now' }],
                  multiple: false,
                },
              ],
            },
          ],
        },
      },
    };

    const fetchImpl = async (url) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/sessions/status')) {
        return new Response(JSON.stringify(mockStatusResponse), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const pending = await client.getPendingQuestion('ses_abc');
    assert.ok(pending);
    assert.equal(pending.requestId, 'que_456');
    assert.equal(pending.sessionId, 'ses_abc');
    assert.equal(pending.questions[0].header, 'Confirm');
    assert.equal(pending.questions[0].options[0].label, 'Yes (Recommended)');
  });

  test('getPendingQuestion matches a question from the live question list', async () => {
    const mockQuestionsList = [
      {
        id: 'que_matched_88',
        sessionID: 'ses_msg_scan',
        questions: [{ header: 'Database Choice', question: 'Which database?' }],
      },
    ];

    const fetchImpl = async (url) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/sessions/status')) {
        return new Response(JSON.stringify({ sessions: {}, pending: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (String(url).includes('/api/question')) {
        return new Response(JSON.stringify(mockQuestionsList), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const pending = await client.getPendingQuestion('ses_msg_scan', '/workspace/repo');
    assert.ok(pending);
    assert.equal(pending.requestId, 'que_matched_88');
    assert.equal(pending.sessionId, 'ses_msg_scan');
    assert.equal(pending.questions[0].header, 'Database Choice');
  });

  test('getPendingQuestion falls back to scanning recent messages', async () => {
    const mockMessages = [
      {
        info: { id: 'msg_1', role: 'assistant' },
        parts: [
          {
            id: 'prt_q1',
            type: 'tool',
            tool: 'question',
            callID: 'call_q1',
            state: {
              status: 'running',
              input: {
                questions: [
                  {
                    header: 'Database Choice',
                    question: 'Which database?',
                    options: [{ label: 'PostgreSQL', description: 'Relational' }],
                  },
                ],
              },
            },
          },
        ],
      },
    ];

    const fetchImpl = async (url) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/sessions/status')) {
        return new Response(JSON.stringify({ sessions: {}, pending: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (String(url).includes('/api/question')) {
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).includes('/api/session/ses_msg_scan/message')) {
        return new Response(JSON.stringify(mockMessages), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const pending = await client.getPendingQuestion('ses_msg_scan', '/workspace/repo');
    assert.ok(pending);
    assert.equal(pending.requestId, 'call_q1');
    assert.equal(pending.sessionId, 'ses_msg_scan');
    assert.equal(pending.questions[0].options[0].label, 'PostgreSQL');
  });

  test('replyQuestion posts to /api/question/:requestId/reply', async () => {
    let capturedUrl = null;
    let capturedBody = null;

    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).includes('/api/question/que_999/reply')) {
        capturedUrl = String(url);
        capturedBody = JSON.parse(opts?.body || '{}');
        return new Response('true', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const result = await client.replyQuestion('que_999', ['GitHub OAuth (Recommended)']);
    assert.equal(result.ok, true);
    assert.ok(capturedUrl.endsWith('/api/question/que_999/reply'));
    assert.deepEqual(capturedBody, { answers: [['GitHub OAuth (Recommended)']] });
  });

  test('queueSessionMessage posts a deliverable item to /api/message-queue', async () => {
    let capturedUrl = null;
    let capturedBody = null;

    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).includes('/api/message-queue/sessions/ses_q1/items')) {
        capturedUrl = String(url);
        capturedBody = JSON.parse(opts?.body || '{}');
        return new Response(JSON.stringify({ revision: 1, itemId: 'queued-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const result = await client.queueSessionMessage(
      'ses_q1',
      'continue with option B',
      '/workspace/repo',
      { providerID: '9router', modelID: 'engineer' },
    );

    assert.equal(result.ok, true);
    assert.equal(result.itemId, 'queued-1');
    assert.ok(capturedUrl.includes('/api/message-queue/sessions/ses_q1/items'));
    assert.equal(capturedBody.directory, '/workspace/repo');
    assert.equal(capturedBody.item.content, 'continue with option B');
    assert.equal(capturedBody.item.text, 'continue with option B');
    assert.deepEqual(capturedBody.item.sendConfig, { providerID: '9router', modelID: 'engineer' });
  });

  test('queueSessionMessage falls back to the auto sentinel when the model is unknown', async () => {
    let capturedBody = null;

    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).includes('/api/message-queue/sessions/ses_q2/items')) {
        capturedBody = JSON.parse(opts?.body || '{}');
        return new Response(JSON.stringify({ revision: 1, itemId: 'queued-2' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    await client.queueSessionMessage('ses_q2', 'queued note', '/workspace/repo', null);

    assert.deepEqual(capturedBody.item.sendConfig, { providerID: 'openchamber', modelID: 'auto' });
  });

  test('sendSessionMessage keeps agent top-level rather than polluting model', async () => {
    let capturedBody = null;

    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).includes('/api/session/ses_p1/prompt_async')) {
        capturedBody = JSON.parse(opts?.body || '{}');
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    await client.sendSessionMessage('ses_p1', 'prompt text', '/workspace/repo', {
      providerID: '9router',
      modelID: 'engineer',
      agent: 'solo',
    });

    assert.deepEqual(capturedBody.model, { providerID: '9router', modelID: 'engineer' });
    assert.equal(capturedBody.agent, 'solo');
    assert.equal(capturedBody.model.agent, undefined);
  });
});
