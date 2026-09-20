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

  test('getPendingPermission finds permission from /api/sessions/status', async () => {
    const mockStatusResponse = {
      sessions: {
        ses_perm: { status: 'waiting-permission', lastUpdateAt: 1000 },
      },
      pending: {
        ses_perm: {
          permissions: [
            {
              id: 'perm_999',
              sessionID: 'ses_perm',
              permission: 'bash',
              patterns: ['npm run lint'],
              metadata: { command: 'npm run lint' },
            },
          ],
          questions: [],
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

    const pending = await client.getPendingPermission('ses_perm');
    assert.ok(pending);
    assert.equal(pending.requestId, 'perm_999');
    assert.equal(pending.sessionId, 'ses_perm');
    assert.equal(pending.permission, 'bash');
    assert.deepEqual(pending.patterns, ['npm run lint']);
  });

  test('replyPermission sends reply to /api/permission/:id/reply', async () => {
    let capturedUrl = null;
    let capturedBody = null;

    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).includes('/api/permission/perm_abc/reply')) {
        capturedUrl = String(url);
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

    const res = await client.replyPermission('perm_abc', 'always', '/workspace/repo');
    assert.equal(res.ok, true);
    assert.match(capturedUrl, /\/api\/permission\/perm_abc\/reply/);
    assert.equal(capturedBody.reply, 'always');
  });

  test('setSessionAutoAccept and getSessionAutoAccept interact with policy API', async () => {
    let capturedPutBody = null;

    const fetchImpl = async (url, opts) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).includes('/api/permission-auto-accept/sessions/ses_auto') && opts?.method === 'PUT') {
        capturedPutBody = JSON.parse(opts?.body || '{}');
        return new Response('{"sessions":{"ses_auto":true}}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (String(url).endsWith('/api/permission-auto-accept') && (!opts?.method || opts.method === 'GET')) {
        return new Response('{"sessions":{"ses_auto":true}}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (String(url).endsWith('/api/notifications/auto-accept')) {
        return new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const setRes = await client.setSessionAutoAccept('ses_auto', true, '/workspace/repo');
    assert.equal(setRes.ok, true);
    assert.equal(capturedPutBody.enabled, true);

    const isAuto = await client.getSessionAutoAccept('ses_auto');
    assert.equal(isAuto, true);
  });

  test('getSessionActivity enriches activity with pending permissions and questions', async () => {
    const fetchImpl = async (url) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/session-activity')) {
        return new Response(JSON.stringify({
          s1: { type: 'busy' },
          s2: { type: 'busy' },
          s3: { type: 'idle' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('/api/sessions/status')) {
        return new Response(JSON.stringify({
          sessions: {},
          pending: {
            s1: { permissions: [{ id: 'p1', permission: 'bash' }] },
            s2: { questions: [{ id: 'q1' }] },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).includes('/api/permission')) {
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).includes('/api/question')) {
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const activity = await client.getSessionActivity();
    assert.equal(activity['s1'], 'waiting-permission');
    assert.equal(activity['s2'], 'waiting-question');
    assert.equal(activity['s3'], 'idle');
  });

  test('getSessionActivity suppresses waiting-permission for auto-accepted sessions', async () => {
    const fetchImpl = async (url) => {
      if (String(url).endsWith('/auth/session')) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'set-cookie': 'openchamber_session=valid-cookie; Path=/' },
        });
      }
      if (String(url).endsWith('/api/session-activity')) {
        return new Response(JSON.stringify({
          s1: { type: 'busy' },
          s2: { type: 'busy' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('/api/sessions/status')) {
        return new Response(JSON.stringify({
          sessions: {},
          pending: {
            s1: { permissions: [{ id: 'p1', permission: 'bash' }] },
            s2: { permissions: [{ id: 'p2', permission: 'edit' }] },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('/api/permission-auto-accept')) {
        return new Response(JSON.stringify({
          sessions: { s1: true },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).includes('/api/permission')) {
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).includes('/api/question')) {
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HostClient({
      origin: 'http://127.0.0.1:3000',
      password: 'test-password',
      fetchImpl,
    });

    const activity = await client.getSessionActivity();
    assert.equal(activity['s1'], 'busy', 'Auto-accepted session s1 must stay busy, not waiting-permission');
    assert.equal(activity['s2'], 'waiting-permission', 'Non-auto-accepted session s2 must report waiting-permission');
  });
});
