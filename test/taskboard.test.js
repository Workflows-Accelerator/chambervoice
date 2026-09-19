import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  isTaskboardInstalled,
  getToolDeclarations,
  buildLiveSystemPrompt,
  TaskboardReader,
} from '../service/taskboard.js';

test('Task Board Integration Isolation & Zero Token Overhead', async (t) => {
  await t.test('getToolDeclarations includes list_task_board_tasks only when enabled', () => {
    const disabledTools = getToolDeclarations({ taskboardEnabled: false });
    const disabledNames = disabledTools.map((t) => t.name);
    assert.ok(!disabledNames.includes('list_task_board_tasks'), 'Must NOT include list_task_board_tasks when disabled');

    const defaultTools = getToolDeclarations();
    const defaultNames = defaultTools.map((t) => t.name);
    assert.ok(!defaultNames.includes('list_task_board_tasks'), 'Must NOT include list_task_board_tasks by default without enabled flag');

    const enabledTools = getToolDeclarations({ taskboardEnabled: true });
    const enabledNames = enabledTools.map((t) => t.name);
    assert.ok(enabledNames.includes('list_task_board_tasks'), 'Must include list_task_board_tasks when enabled');
  });

  await t.test('buildLiveSystemPrompt includes task board guidance only when enabled', () => {
    const disabledPrompt = buildLiveSystemPrompt({ taskboardEnabled: false });
    assert.ok(!disabledPrompt.includes('list_task_board_tasks'), 'Prompt must NOT mention task board when disabled');
    assert.ok(!disabledPrompt.includes('task board'), 'Prompt must NOT contain task board words when disabled');

    const defaultPrompt = buildLiveSystemPrompt();
    assert.ok(!defaultPrompt.includes('list_task_board_tasks'));
    assert.ok(!defaultPrompt.includes('task board'));

    const enabledPrompt = buildLiveSystemPrompt({ taskboardEnabled: true });
    assert.ok(enabledPrompt.includes('list_task_board_tasks'));
    assert.ok(enabledPrompt.includes('task board'));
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

  await t.test('TaskboardReader returns safe response when disabled or unconfigured', async () => {
    const reader = new TaskboardReader({
      enabled: false,
    });

    const result = await reader.getTasks();
    assert.equal(result.enabled, false);
    assert.deepEqual(result.tasks, []);
    assert.ok(result.message);
  });
});
