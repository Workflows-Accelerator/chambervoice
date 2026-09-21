import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  synthesizeSessionPrompt,
  ToolExecutor,
  HostClient,
} from '../service/main.js';

const mockHostClient = (overrides = {}) => {
  const calls = [];
  const host = new HostClient({
    password: 'test-password',
    fetchImpl: async () => {
      throw new Error('no test should reach the network');
    },
  });

  host.generateSmallModelText = async (opts) => {
    calls.push({ method: 'generateSmallModelText', opts });
    if (overrides.smallModelThrows) {
      throw new Error('Small model generation failed');
    }
    if (overrides.smallModelResponse !== undefined) {
      return overrides.smallModelResponse;
    }
    // Default simulated small-model behavior based on prompt content
    const prompt = opts.prompt || '';
    if (!prompt.trim() || prompt.toLowerCase().includes('fix bug') || prompt.toLowerCase().includes('change things')) {
      return {
        text: JSON.stringify({
          valid: false,
          error: 'The prompt is too vague. Please specify which bug, affected files, or steps to reproduce.',
        }),
        providerID: '9router',
        modelID: 'intern',
      };
    }

    return {
      text: JSON.stringify({
        valid: true,
        model: '9router/engineer',
        skills: ['test-driven-development', 'surgical-patch'],
        snippets: [
          'Please ask me questions with your question tool to make sure we fully align.',
          'Please commit at every checkpoint to ensure easy rollback at every milestone where tests are green.',
        ],
        synthesizedPrompt: `## Objective\n${prompt}\n\n## Acceptance Criteria\n- Tests pass\n- Clean git diff`,
      }),
      providerID: '9router',
      modelID: 'intern',
    };
  };

  host.createSession = async (opts) => {
    calls.push({ method: 'createSession', opts });
    if (overrides.createSessionThrows) {
      throw new Error('createSession failed');
    }
    return {
      sessionId: 'ses_mock_123',
      directory: opts.directory || '/workspace/test',
      worktree: opts.worktree || null,
      promptDispatched: true,
    };
  };

  host.calls = calls;
  return host;
};

const makeContext = (overrides = {}) => ({
  directory: '/workspace/test',
  panelAttached: false,
  ...overrides,
});

describe('Prompt Synthesis and Clarity Validation (Issue #3)', () => {
  describe('synthesizeSessionPrompt', () => {
    test('returns valid: false with actionable explanation for vague prompts', async () => {
      const host = mockHostClient();
      const result = await synthesizeSessionPrompt(host, {
        prompt: 'fix bug',
        directory: '/workspace/test',
      });

      assert.equal(result.valid, false);
      assert.ok('error' in result);
      assert.ok(result.error.length > 0);
      assert.match(result.error, /vague|specify|detail/i);

      const genCall = host.calls.find((c) => c.method === 'generateSmallModelText');
      assert.ok(genCall);
      assert.equal(genCall.opts.model, '9router/intern');
      assert.match(genCall.opts.system, /evaluator|synthesizer|clarity/i);
    });

    test('returns valid: false for empty or whitespace prompts', async () => {
      const host = mockHostClient();
      const result = await synthesizeSessionPrompt(host, {
        prompt: '   ',
        directory: '/workspace/test',
      });

      assert.equal(result.valid, false);
      assert.ok('error' in result);
      assert.ok(result.error.length > 0);
    });

    test('returns valid: true with model tier, skills, snippets, and synthesized brief for actionable prompts', async () => {
      const host = mockHostClient();
      const result = await synthesizeSessionPrompt(host, {
        prompt: 'Fix login button not submitting form on mobile Safari in src/auth/login.ts',
        directory: '/workspace/test',
      });

      assert.equal(result.valid, true);
      assert.equal(result.model, '9router/engineer');
      assert.ok(Array.isArray(result.skills));
      assert.ok(result.skills.includes('test-driven-development'));
      assert.ok(Array.isArray(result.snippets));
      assert.ok(result.snippets.some((s) => s.includes('question tool')));
      assert.ok(result.snippets.some((s) => s.includes('commit at every checkpoint')));
      assert.ok(typeof result.synthesizedPrompt === 'string');
      assert.match(result.synthesizedPrompt, /Objective|Criteria/i);
    });

    test('safely parses small model JSON wrapped in markdown code blocks', async () => {
      const host = mockHostClient({
        smallModelResponse: {
          text: '```json\n{\n  "valid": true,\n  "model": "9router/worker",\n  "skills": ["surgical-patch"],\n  "snippets": ["Please ask questions"],\n  "synthesizedPrompt": "Fix typo in readme"\n}\n```',
          providerID: '9router',
          modelID: 'intern',
        },
      });

      const result = await synthesizeSessionPrompt(host, {
        prompt: 'Fix typo in readme.md',
      });

      assert.equal(result.valid, true);
      assert.equal(result.model, '9router/worker');
      assert.deepEqual(result.skills, ['surgical-patch']);
      assert.equal(result.synthesizedPrompt, 'Fix typo in readme');
    });

    test('handles malformed JSON from small model without crashing', async () => {
      const host = mockHostClient({
        smallModelResponse: {
          text: 'Sorry, I could not parse this request.',
          providerID: '9router',
          modelID: 'intern',
        },
      });

      const result = await synthesizeSessionPrompt(host, {
        prompt: 'Do some work',
      });

      assert.equal(result.valid, false);
      assert.ok('error' in result);
    });

    test('handles small model execution failure gracefully without crashing', async () => {
      const host = mockHostClient({
        smallModelThrows: true,
      });

      const result = await synthesizeSessionPrompt(host, {
        prompt: 'Do something in auth',
      });

      assert.equal(result.valid, false);
      assert.ok('error' in result);
      assert.match(result.error, /failed|error/i);
    });
  });

  describe('ToolExecutor integration', () => {
    test('start_task_worktree returns helpful spoken error on vague prompt without starting session', async () => {
      const host = mockHostClient();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'start_task_worktree',
        {
          branch_name: 'fix-bug',
          prompt: 'fix bug',
        },
        makeContext(),
        'call-wt-vague',
      );

      assert.equal(outcome.delegated, false);
      assert.ok(outcome.result.error);
      assert.match(
        outcome.result.error,
        /^I need a bit more detail before starting this session:/,
      );
      assert.equal(
        host.calls.filter((c) => c.method === 'createSession').length,
        0,
        'createSession must not be called when synthesis is invalid',
      );
    });

    test('start_task_worktree dispatches with synthesis.model and synthesizedPrompt on actionable prompt', async () => {
      const host = mockHostClient();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'start_task_worktree',
        {
          branch_name: 'feat-login',
          prompt: 'Fix login button not submitting form on mobile Safari in src/auth/login.ts',
        },
        makeContext(),
        'call-wt-actionable',
      );

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.status, 'started');
      assert.equal(outcome.result.branch, 'feat-login');

      const createCall = host.calls.find((c) => c.method === 'createSession');
      assert.ok(createCall);
      assert.equal(createCall.opts.model, '9router/engineer');
      assert.match(createCall.opts.prompt, /## Objective/);
    });

    test('start_task_worktree bypasses synthesis when skip_enrichment is true', async () => {
      const host = mockHostClient();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'start_task_worktree',
        {
          branch_name: 'quick-fix',
          prompt: 'fix bug',
          skip_enrichment: true,
        },
        makeContext(),
        'call-wt-skip',
      );

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.status, 'started');
      assert.equal(
        host.calls.filter((c) => c.method === 'generateSmallModelText').length,
        0,
        'generateSmallModelText must not be called when skip_enrichment is true',
      );

      const createCall = host.calls.find((c) => c.method === 'createSession');
      assert.ok(createCall);
      assert.equal(createCall.opts.prompt, 'fix bug');
    });

    test('create_session returns helpful spoken error on vague prompt without starting session', async () => {
      const host = mockHostClient();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'create_session',
        {
          prompt: 'change things',
        },
        makeContext(),
        'call-cs-vague',
      );

      assert.equal(outcome.delegated, false);
      assert.ok(outcome.result.error);
      assert.match(
        outcome.result.error,
        /^I need a bit more detail before starting this session:/,
      );
      assert.equal(
        host.calls.filter((c) => c.method === 'createSession').length,
        0,
        'createSession must not be called when synthesis is invalid',
      );
    });

    test('create_session dispatches with synthesis.model and synthesizedPrompt on actionable prompt', async () => {
      const host = mockHostClient();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'create_session',
        {
          prompt: 'Refactor database queries in service/db.ts to use connection pooling',
        },
        makeContext(),
        'call-cs-actionable',
      );

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.status, 'started');

      const createCall = host.calls.find((c) => c.method === 'createSession');
      assert.ok(createCall);
      assert.equal(createCall.opts.model, '9router/engineer');
      assert.match(createCall.opts.prompt, /## Objective/);
    });

    test('create_session bypasses synthesis when skip_enrichment is true', async () => {
      const host = mockHostClient();
      const executor = new ToolExecutor(host);

      const outcome = await executor.execute(
        'create_session',
        {
          prompt: 'change things',
          skip_enrichment: true,
        },
        makeContext(),
        'call-cs-skip',
      );

      assert.equal(outcome.delegated, false);
      assert.equal(outcome.result.status, 'started');
      assert.equal(
        host.calls.filter((c) => c.method === 'generateSmallModelText').length,
        0,
        'generateSmallModelText must not be called when skip_enrichment is true',
      );

      const createCall = host.calls.find((c) => c.method === 'createSession');
      assert.ok(createCall);
      assert.equal(createCall.opts.prompt, 'change things');
    });
  });
});
