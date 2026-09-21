import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  isTaskboardInstalled,
  getToolDeclarations,
  buildLiveSystemPrompt,
  TaskboardManager,
  TaskboardReader,
  TASKBOARD_TOOL_DECLARATION,
  ToolExecutor,
  HostClient,
} from '../service/main.js';

test('Task Board Integration Isolation & Zero Token Overhead', async (t) => {
  await t.test('getToolDeclarations includes taskboard only when enabled', () => {
    const disabledTools = getToolDeclarations({ taskboardEnabled: false });
    const disabledNames = disabledTools.map((t) => t.name);
    assert.ok(!disabledNames.includes('taskboard'), 'Must NOT include taskboard when disabled');
    assert.ok(!disabledNames.includes('list_task_board_tasks'), 'Must NOT include list_task_board_tasks when disabled');

    const defaultTools = getToolDeclarations();
    const defaultNames = defaultTools.map((t) => t.name);
    assert.ok(!defaultNames.includes('taskboard'), 'Must NOT include taskboard by default without enabled flag');

    const enabledTools = getToolDeclarations({ taskboardEnabled: true });
    const enabledNames = enabledTools.map((t) => t.name);
    assert.ok(enabledNames.includes('taskboard'), 'Must include taskboard when enabled');
  });

  await t.test('TASKBOARD_TOOL_DECLARATION matches contract specification', () => {
    assert.equal(TASKBOARD_TOOL_DECLARATION.name, 'taskboard');
    assert.equal(
      TASKBOARD_TOOL_DECLARATION.description,
      'Inspect and manage tasks, issues, and raw ideas on the GitHub Task Board',
    );

    const actionProp = TASKBOARD_TOOL_DECLARATION.parameters.properties.action;
    assert.equal(actionProp.type, 'string');
    assert.deepEqual(actionProp.enum, [
      'tasks.list',
      'tasks.get',
      'tasks.create',
      'tasks.update',
      'tasks.close',
      'scratchpad.read',
      'scratchpad.append',
      'scratchpad.replace',
    ]);

    const paramsProps = TASKBOARD_TOOL_DECLARATION.parameters.properties.parameters.properties;
    assert.ok(paramsProps.status, 'status parameter must exist');
    assert.ok(paramsProps.label, 'label parameter must exist');
    assert.ok(paramsProps.number, 'number parameter must exist');
    assert.ok(paramsProps.title, 'title parameter must exist');
    assert.ok(paramsProps.body, 'body parameter must exist');
    assert.ok(paramsProps.state, 'state parameter must exist');
    assert.ok(paramsProps.idea, 'idea parameter must exist');
    assert.ok(paramsProps.theme, 'theme parameter must exist');
    assert.ok(paramsProps.content, 'content parameter must exist');
  });

  await t.test('buildLiveSystemPrompt includes task board guidance and scratchpad workflow only when enabled', () => {
    const disabledPrompt = buildLiveSystemPrompt({ taskboardEnabled: false });
    assert.ok(!disabledPrompt.includes('taskboard'), 'Prompt must NOT mention taskboard when disabled');
    assert.ok(!disabledPrompt.includes('task board'), 'Prompt must NOT contain task board words when disabled');

    const defaultPrompt = buildLiveSystemPrompt();
    assert.ok(!defaultPrompt.includes('taskboard'));
    assert.ok(!defaultPrompt.includes('task board'));

    const enabledPrompt = buildLiveSystemPrompt({ taskboardEnabled: true });
    assert.ok(enabledPrompt.includes('taskboard'), 'Enabled prompt must include taskboard tool declaration');
    assert.ok(enabledPrompt.includes('GitHub Task Board & Scratchpad Workflow'), 'Must include taskboard workflow section');
    assert.ok(enabledPrompt.includes('scratchpad.append'), 'Must instruct on scratchpad.append for raw thoughts');
    assert.ok(enabledPrompt.includes('tasks.create'), 'Must instruct on tasks.create for formal issues');
    assert.ok(enabledPrompt.includes('## [Theme: <theme>]'), 'Must instruct on theme grouping');
  });

  await t.test('isTaskboardInstalled detects extension presence in extensions.json', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-tb-test-'));
    const extensionsJson = path.join(tmpDir, 'extensions.json');

    // Case 1: missing extensions.json
    assert.equal(isTaskboardInstalled({ dataDir: tmpDir, searchDir: path.join(tmpDir, 'exts') }), false);

    // Case 2: extensions.json without github-task-board
    fs.writeFileSync(extensionsJson, JSON.stringify({ paths: ['/some/other/path'] }));
    assert.equal(isTaskboardInstalled({ dataDir: tmpDir, searchDir: path.join(tmpDir, 'exts') }), false);

    // Case 3: extensions.json with github-task-board
    fs.writeFileSync(extensionsJson, JSON.stringify({ paths: ['/workspace/extensions/github-task-board'] }));
    assert.equal(isTaskboardInstalled({ dataDir: tmpDir, searchDir: path.join(tmpDir, 'exts') }), true);

    // Clean up
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await t.test('TaskboardManager returns safe response when disabled or unconfigured', async () => {
    const manager = new TaskboardManager({
      enabled: false,
    });

    const result = await manager.getTasks();
    assert.equal(result.enabled, false);
    assert.equal(result.ok, false);
    assert.deepEqual(result.tasks, []);
    assert.ok(result.message);

    const getRes = await manager.getTask(123);
    assert.equal(getRes.ok, false);

    const createRes = await manager.createTask({ title: 'New Task' });
    assert.equal(createRes.ok, false);

    const updateRes = await manager.updateTask({ number: 123, title: 'Updated' });
    assert.equal(updateRes.ok, false);

    const closeRes = await manager.closeTask({ number: 123 });
    assert.equal(closeRes.ok, false);

    const readScratch = await manager.readScratchpad();
    assert.equal(readScratch.ok, false);

    const appendScratch = await manager.appendToScratchpad({ idea: 'Some idea' });
    assert.equal(appendScratch.ok, false);

    const replaceScratch = await manager.replaceScratchpad({ content: 'new content' });
    assert.equal(replaceScratch.ok, false);
  });
});

test('TaskboardManager GitHub Issues CRUD', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-tb-crud-'));
  const guestDir = path.join(tmpDir, 'guest-storage');
  fs.mkdirSync(guestDir, { recursive: true });
  fs.writeFileSync(
    path.join(guestDir, 'github-task-board.json'),
    JSON.stringify({ selected_repo: 'test-owner/test-repo' }),
  );

  const credsFile = path.join(tmpDir, '.git-credentials');
  fs.writeFileSync(credsFile, 'https://testuser:ghp_mocktoken123@github.com\n');

  await t.test('getTasks queries GitHub issues and applies status and label filters', async () => {
    let capturedUrl = '';
    let capturedHeaders = {};

    const mockFetch = async (url, opts) => {
      capturedUrl = String(url);
      capturedHeaders = opts?.headers || {};
      return {
        ok: true,
        json: async () => [
          { number: 101, title: 'Fix auth bug', state: 'open', labels: [{ name: 'bug' }, { name: 'auth' }], html_url: 'https://github.com/test-owner/test-repo/issues/101' },
          { number: 102, title: 'Add dark mode', state: 'open', labels: [{ name: 'enhancement' }, { name: 'ui' }], html_url: 'https://github.com/test-owner/test-repo/issues/102' },
          { number: 103, title: 'Closed issue', state: 'closed', labels: [{ name: 'done' }], html_url: 'https://github.com/test-owner/test-repo/issues/103' },
          { number: 104, title: 'PR item', pull_request: {}, state: 'open', labels: [] },
        ],
      };
    };

    const manager = new TaskboardManager({
      enabled: true,
      dataDir: tmpDir,
      gitCredentialsPath: credsFile,
      fetchImpl: mockFetch,
    });

    const allRes = await manager.getTasks();
    assert.equal(allRes.ok, true);
    assert.equal(allRes.repo, 'test-owner/test-repo');
    assert.equal(allRes.tasks.length, 3, 'Should filter out PR item');
    assert.equal(capturedHeaders['Authorization'], 'Bearer ghp_mocktoken123');

    // Filter by status 'bug' (matches label)
    const bugRes = await manager.getTasks('bug');
    assert.equal(bugRes.tasks.length, 1);
    assert.equal(bugRes.tasks[0].number, 101);

    // Filter by label 'ui'
    const uiRes = await manager.getTasks(undefined, 'ui');
    assert.equal(uiRes.tasks.length, 1);
    assert.equal(uiRes.tasks[0].number, 102);
  });

  await t.test('getTask fetches single issue details', async () => {
    let requestedUrl = '';
    const mockFetch = async (url) => {
      requestedUrl = String(url);
      return {
        ok: true,
        json: async () => ({
          number: 101,
          title: 'Fix auth bug',
          body: 'Detailed description of the auth bug',
          state: 'open',
          labels: [{ name: 'bug' }],
          html_url: 'https://github.com/test-owner/test-repo/issues/101',
        }),
      };
    };

    const manager = new TaskboardManager({
      enabled: true,
      dataDir: tmpDir,
      gitCredentialsPath: credsFile,
      fetchImpl: mockFetch,
    });

    const res = await manager.getTask(101);
    assert.equal(res.ok, true);
    assert.equal(res.repo, 'test-owner/test-repo');
    assert.equal(res.task.number, 101);
    assert.equal(res.task.title, 'Fix auth bug');
    assert.equal(res.task.body, 'Detailed description of the auth bug');
    assert.ok(requestedUrl.includes('/repos/test-owner/test-repo/issues/101'));
  });

  await t.test('createTask creates issue via POST /repos/:owner/:repo/issues', async () => {
    let capturedMethod = '';
    let capturedBody = null;

    const mockFetch = async (url, opts) => {
      capturedMethod = opts?.method;
      capturedBody = JSON.parse(opts?.body);
      return {
        ok: true,
        json: async () => ({
          number: 201,
          title: capturedBody.title,
          body: capturedBody.body,
          state: 'open',
          labels: capturedBody.labels?.map((l) => ({ name: l })) || [],
          html_url: 'https://github.com/test-owner/test-repo/issues/201',
        }),
      };
    };

    const manager = new TaskboardManager({
      enabled: true,
      dataDir: tmpDir,
      gitCredentialsPath: credsFile,
      fetchImpl: mockFetch,
    });

    const res = await manager.createTask({
      title: 'feat(auth): add OAuth provider',
      body: 'Implement GitHub and Google OAuth login flows.',
      labels: ['auth', 'enhancement'],
    });

    assert.equal(res.ok, true);
    assert.equal(capturedMethod, 'POST');
    assert.equal(capturedBody.title, 'feat(auth): add OAuth provider');
    assert.deepEqual(capturedBody.labels, ['auth', 'enhancement']);
    assert.equal(res.task.number, 201);
  });

  await t.test('updateTask updates issue via PATCH /repos/:owner/:repo/issues/:number', async () => {
    let capturedMethod = '';
    let capturedUrl = '';
    let capturedBody = null;

    const mockFetch = async (url, opts) => {
      capturedMethod = opts?.method;
      capturedUrl = String(url);
      capturedBody = JSON.parse(opts?.body);
      return {
        ok: true,
        json: async () => ({
          number: 201,
          title: capturedBody.title || 'Existing title',
          body: capturedBody.body || 'Existing body',
          state: capturedBody.state || 'open',
          labels: capturedBody.labels?.map((l) => ({ name: l })) || [],
          html_url: 'https://github.com/test-owner/test-repo/issues/201',
        }),
      };
    };

    const manager = new TaskboardManager({
      enabled: true,
      dataDir: tmpDir,
      gitCredentialsPath: credsFile,
      fetchImpl: mockFetch,
    });

    const res = await manager.updateTask({
      number: 201,
      title: 'feat(auth): OAuth provider updated',
      state: 'open',
      labels: ['auth'],
    });

    assert.equal(res.ok, true);
    assert.equal(capturedMethod, 'PATCH');
    assert.ok(capturedUrl.endsWith('/issues/201'));
    assert.equal(capturedBody.title, 'feat(auth): OAuth provider updated');
    assert.deepEqual(capturedBody.labels, ['auth']);
  });

  await t.test('closeTask closes issue via PATCH { state: "closed" }', async () => {
    let capturedMethod = '';
    let capturedBody = null;

    const mockFetch = async (url, opts) => {
      capturedMethod = opts?.method;
      capturedBody = JSON.parse(opts?.body);
      return {
        ok: true,
        json: async () => ({
          number: 201,
          title: 'Closed title',
          state: 'closed',
          labels: [],
          html_url: 'https://github.com/test-owner/test-repo/issues/201',
        }),
      };
    };

    const manager = new TaskboardManager({
      enabled: true,
      dataDir: tmpDir,
      gitCredentialsPath: credsFile,
      fetchImpl: mockFetch,
    });

    const res = await manager.closeTask({
      number: 201,
      reason: 'completed',
    });

    assert.equal(res.ok, true);
    assert.equal(capturedMethod, 'PATCH');
    assert.equal(capturedBody.state, 'closed');
    assert.equal(capturedBody.state_reason, 'completed');
    assert.equal(res.task.state, 'closed');
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('TaskboardManager Scratchpad Operations', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-tb-scratch-'));
  const guestDir = path.join(tmpDir, 'guest-storage');
  fs.mkdirSync(guestDir, { recursive: true });
  fs.writeFileSync(
    path.join(guestDir, 'github-task-board.json'),
    JSON.stringify({
      selected_repo: 'my-org/my-project',
      'scratchpad_my-org/my-project': '',
    }),
  );

  const manager = new TaskboardManager({
    enabled: true,
    dataDir: tmpDir,
  });

  await t.test('readScratchpad reads existing scratchpad text', async () => {
    const res = await manager.readScratchpad();
    assert.equal(res.ok, true);
    assert.equal(res.repo, 'my-org/my-project');
    assert.equal(res.content, '');
  });

  await t.test('appendToScratchpad creates theme header and appends idea', async () => {
    const res1 = await manager.appendToScratchpad({
      idea: 'Implement PKCE flow for mobile auth',
      theme: 'Security',
    });

    assert.equal(res1.ok, true);
    assert.equal(res1.theme, 'Security');
    assert.ok(res1.content.includes('## [Theme: Security]'));
    assert.ok(res1.content.includes('- Implement PKCE flow for mobile auth'));

    // Append another idea to the SAME theme
    const res2 = await manager.appendToScratchpad({
      idea: 'Add refresh token rotation',
      theme: 'Security',
    });

    assert.equal(res2.ok, true);
    // Should only have ONE ## [Theme: Security] header
    const securityHeaderCount = (res2.content.match(/##\s*\[Theme:\s*Security\]/gi) || []).length;
    assert.equal(securityHeaderCount, 1, 'Must NOT duplicate theme header');
    assert.ok(res2.content.includes('- Implement PKCE flow for mobile auth'));
    assert.ok(res2.content.includes('- Add refresh token rotation'));

    // Append to a DIFFERENT theme
    const res3 = await manager.appendToScratchpad({
      idea: 'Support system dark mode preference',
      theme: 'UI',
    });

    assert.equal(res3.ok, true);
    assert.ok(res3.content.includes('## [Theme: UI]'));
    assert.ok(res3.content.includes('- Support system dark mode preference'));
    // Security theme must still be intact
    assert.ok(res3.content.includes('## [Theme: Security]'));
    assert.ok(res3.content.includes('- Add refresh token rotation'));

    // Append back to Security theme when multiple themes exist
    const res4 = await manager.appendToScratchpad({
      idea: '- Strip double dash and add CSRF guard',
      theme: 'Security',
    });

    assert.equal(res4.ok, true);
    assert.ok(res4.content.includes('- Strip double dash and add CSRF guard'));
    assert.ok(!res4.content.includes('- - Strip double dash'), 'Must strip leading bullet from idea');
  });

  await t.test('replaceScratchpad updates full content and persists on disk', async () => {
    const newMarkdown = '# Notes\n\n- Fresh start';
    const replaceRes = await manager.replaceScratchpad({ content: newMarkdown });
    assert.equal(replaceRes.ok, true);
    assert.equal(replaceRes.content, newMarkdown);

    // Read back to confirm persistence
    const readRes = await manager.readScratchpad();
    assert.equal(readRes.content, newMarkdown);

    // Raw file check
    const raw = JSON.parse(fs.readFileSync(path.join(guestDir, 'github-task-board.json'), 'utf8'));
    assert.equal(raw['scratchpad_my-org/my-project'], newMarkdown);
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('ToolExecutor unified taskboard routing', async (t) => {
  const host = new HostClient({ origin: 'http://127.0.0.1:0', password: 'test' });
  const manager = new TaskboardManager({ enabled: true, repo: 'test-org/test-repo' });

  // Stub manager methods
  manager.getTasks = async (status, label) => ({
    enabled: true,
    ok: true,
    repo: 'test-org/test-repo',
    tasks: [
      { number: 1, title: 'Issue 1', state: 'open', labels: ['bug'] },
      { number: 2, title: 'Issue 2', state: 'open', labels: ['enhancement'] },
    ],
  });

  manager.getTask = async (num) => ({
    ok: true,
    repo: 'test-org/test-repo',
    task: { number: num, title: `Task #${num}`, state: 'open', labels: [] },
  });

  manager.createTask = async (p) => ({
    ok: true,
    repo: 'test-org/test-repo',
    task: { number: 42, title: p.title, body: p.body, state: 'open', labels: p.labels || [] },
  });

  manager.updateTask = async (p) => ({
    ok: true,
    repo: 'test-org/test-repo',
    task: { number: p.number, title: p.title || 'Updated', state: p.state || 'open', labels: p.labels || [] },
  });

  manager.closeTask = async (p) => ({
    ok: true,
    repo: 'test-org/test-repo',
    task: { number: p.number, title: 'Closed', state: 'closed', labels: [] },
  });

  manager.readScratchpad = async () => ({
    ok: true,
    repo: 'test-org/test-repo',
    content: '## [Theme: Test]\n- Idea 1',
  });

  manager.appendToScratchpad = async (p) => ({
    ok: true,
    repo: 'test-org/test-repo',
    theme: p.theme || 'General',
    idea: p.idea,
    content: `## [Theme: ${p.theme || 'General'}]\n- ${p.idea}`,
  });

  manager.replaceScratchpad = async (p) => ({
    ok: true,
    repo: 'test-org/test-repo',
    content: p.content,
  });

  const executor = new ToolExecutor(host, manager);
  const context = { directory: '/workspace', panelAttached: false };

  await t.test('executes taskboard tasks.list', async () => {
    const res = await executor.execute('taskboard', { action: 'tasks.list' }, context, 'call-1');
    assert.equal(res.delegated, false);
    assert.equal(res.result.action, 'tasks.list');
    assert.equal(res.result.ok, true);
    assert.equal(res.result.tasksCount, 2);
  });

  await t.test('executes taskboard tasks.get', async () => {
    const res = await executor.execute('taskboard', { action: 'tasks.get', parameters: { number: 10 } }, context, 'call-2');
    assert.equal(res.delegated, false);
    assert.equal(res.result.action, 'tasks.get');
    assert.equal(res.result.ok, true);
    assert.equal(res.result.task.number, 10);
  });

  await t.test('executes taskboard tasks.create', async () => {
    const res = await executor.execute(
      'taskboard',
      { action: 'tasks.create', parameters: { title: 'New issue', body: 'body test' } },
      context,
      'call-3',
    );
    assert.equal(res.delegated, false);
    assert.equal(res.result.action, 'tasks.create');
    assert.equal(res.result.ok, true);
    assert.equal(res.result.task.number, 42);
    assert.equal(res.result.task.title, 'New issue');
  });

  await t.test('executes taskboard tasks.update', async () => {
    const res = await executor.execute(
      'taskboard',
      { action: 'tasks.update', parameters: { number: 42, title: 'Changed title' } },
      context,
      'call-4',
    );
    assert.equal(res.delegated, false);
    assert.equal(res.result.action, 'tasks.update');
    assert.equal(res.result.ok, true);
    assert.equal(res.result.task.title, 'Changed title');
  });

  await t.test('executes taskboard tasks.close', async () => {
    const res = await executor.execute(
      'taskboard',
      { action: 'tasks.close', parameters: { number: 42, reason: 'completed' } },
      context,
      'call-5',
    );
    assert.equal(res.delegated, false);
    assert.equal(res.result.action, 'tasks.close');
    assert.equal(res.result.ok, true);
    assert.equal(res.result.task.state, 'closed');
  });

  await t.test('executes taskboard scratchpad.read', async () => {
    const res = await executor.execute('taskboard', { action: 'scratchpad.read' }, context, 'call-6');
    assert.equal(res.delegated, false);
    assert.equal(res.result.action, 'scratchpad.read');
    assert.equal(res.result.ok, true);
    assert.ok(res.result.content.includes('## [Theme: Test]'));
  });

  await t.test('executes taskboard scratchpad.append', async () => {
    const res = await executor.execute(
      'taskboard',
      { action: 'scratchpad.append', parameters: { idea: 'Great idea', theme: 'Brainstorm' } },
      context,
      'call-7',
    );
    assert.equal(res.delegated, false);
    assert.equal(res.result.action, 'scratchpad.append');
    assert.equal(res.result.ok, true);
    assert.equal(res.result.theme, 'Brainstorm');
  });

  await t.test('executes taskboard scratchpad.replace', async () => {
    const res = await executor.execute(
      'taskboard',
      { action: 'scratchpad.replace', parameters: { content: 'Replaced text' } },
      context,
      'call-8',
    );
    assert.equal(res.delegated, false);
    assert.equal(res.result.action, 'scratchpad.replace');
    assert.equal(res.result.ok, true);
    assert.equal(res.result.content, 'Replaced text');
  });

  await t.test('rejects unknown taskboard action', async () => {
    const res = await executor.execute('taskboard', { action: 'unknown.action' }, context, 'call-9');
    assert.equal(res.delegated, false);
    assert.ok(res.result.error.includes('Unsupported taskboard action'));
  });

  await t.test('legacy openchamber tasks.list and list_task_board_tasks still work', async () => {
    const outcome1 = await executor.execute('list_task_board_tasks', {}, context, 'c-legacy1');
    assert.equal(outcome1.delegated, false);
    assert.equal(outcome1.result.status, 'ok');
    assert.equal(outcome1.result.tasksCount, 2);

    const outcome2 = await executor.execute('openchamber', { action: 'tasks.list' }, context, 'c-legacy2');
    assert.equal(outcome2.delegated, false);
    assert.equal(outcome2.result.action, 'tasks.list');
    assert.equal(outcome2.result.ok, true);
    assert.equal(outcome2.result.tasksCount, 2);
  });
});

