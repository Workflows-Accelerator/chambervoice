/**
 * The declaration/executor seam.
 *
 * Wave 5 found three shapes whose declaration promised more than the executor
 * could honour: `answer` ignored `note` when answers were also sent, `turn`
 * offered `retry` with no condition, and `tell` offered an id the prompt told
 * the model never to hold. The declarations now say what happens, and the
 * executor rejects a shape it cannot honour before it touches the host.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { bootService, fakeProvider, sessionEvent, tick } from './helpers/inprocess.js';
import { loadServerModule } from './helpers/build-service-server.js';

const { TOOL_DECLARATIONS } = await loadServerModule();

const DIRECTORY = '/workspace/code/demo';

function declaration(name) {
  const found = TOOL_DECLARATIONS.find((entry) => entry.name === name);
  assert.ok(found, `no declaration named ${name}`);
  return found;
}

describe('declarations say what the executor does', () => {
  test('answer forbids answers and note together', () => {
    const answer = declaration('answer');
    assert.match(answer.description, /never both/i);
    assert.match(answer.parameters.properties.note.description, /instead of answers, never with them/i);
  });

  test('turn names the retry condition in the declaration', () => {
    const turn = declaration('turn');
    assert.match(
      turn.parameters.properties.action.description,
      /retry is only valid when the last turn failed/i,
    );
  });

  test('tell names an id only when the developer gives one', () => {
    const tell = declaration('tell');
    assert.match(tell.parameters.properties.session.description, /title or the worktree/i);
    assert.match(tell.parameters.properties.session.description, /id only if they say one/i);
  });
});

describe('the executor rejects a shape it cannot honour, before dispatch', () => {
  async function connected() {
    const provider = fakeProvider();
    const service = await bootService({ provider });
    const answer = await service.request({
      method: 'POST',
      path: '/control',
      body: {
        v: 2,
        action: 'connect',
        payload: { directory: DIRECTORY, scope: { mode: 'project', sessionId: null, directory: DIRECTORY }, scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1' },
      },
    });
    assert.equal(answer.status, 200, answer.text);

    // §13.2 G14: a session the roster has never seen folds to nothing, so the
    // form arrives after the session does, as the host delivers it.
    const created = await service.request({
      method: 'POST',
      path: '/session-events',
      body: sessionEvent('session-created', {
        sessionId: 'session-answer',
        content: { type: 'session-created', sessionTitle: 'parser fix' },
      }),
    });
    assert.equal(created.status, 200);

    const event = await service.request({
      method: 'POST',
      path: '/session-events',
      body: sessionEvent('question-asked', {
        sessionId: 'session-answer',
        question: { kind: 'form', id: 'form-1' },
        content: {
          type: 'question-asked',
          sessionTitle: 'parser fix',
          ask: {
            kind: 'form',
            id: 'form-1',
            title: 'Which branch?',
            fields: [
              { key: 'branch', type: 'string', title: 'Branch', description: null, required: true },
            ],
          },
        },
      }),
    });
    assert.equal(event.status, 200);

    return { service, provider };
  }

  async function callTool(provider, callId, name, args) {
    const before = provider.toolResults.length;
    provider.emit('toolCall', { callId, name, args });
    await tick(4);
    const result = provider.toolResults.slice(before).find((entry) => entry.callId === callId);
    assert.ok(result, `no tool result for ${name}`);
    return result.output;
  }

  const hostCalls = (service, name) => service.hostCalls.filter((entry) => entry.name === name).length;

  test('answer with both answers and a note is one spoken line, and no form is touched', async () => {
    const { service, provider } = await connected();
    const output = await callTool(provider, 'call-both', 'answer', {
      session: 'parser fix',
      answers: ['main'],
      note: 'use the release branch instead',
    });

    assert.equal(output.ok, false);
    assert.equal(output.say, 'Send the answers or a note, not both.');
    assert.equal(hostCalls(service, 'sessions.answerForm'), 0, 'nothing reached the host');
  });

  test('an invalid turn action is refused before stop or retry', async () => {
    const { service, provider } = await connected();
    const output = await callTool(provider, 'call-turn', 'turn', {
      session: 'parser fix',
      action: 'pause',
    });

    assert.equal(output.ok, false);
    assert.equal(output.say, 'Say stop or retry.');
    assert.equal(hostCalls(service, 'sessions.stop'), 0);
    assert.equal(hostCalls(service, 'sessions.retry'), 0);
  });

  test('start_work with no task never starts a session', async () => {
    const { service, provider } = await connected();
    const output = await callTool(provider, 'call-start', 'start_work', { task: '   ' });

    assert.equal(output.ok, false);
    assert.equal(output.say, 'Tell me what the agent should do.');
    assert.equal(hostCalls(service, 'sessions.start'), 0);
  });

  test('a valid answer still reaches the host', async () => {
    const { service, provider } = await connected();
    const output = await callTool(provider, 'call-answer', 'answer', {
      session: 'parser fix',
      answers: ['main'],
    });

    assert.equal(output.ok, true);
    assert.equal(hostCalls(service, 'sessions.answerForm'), 1);
  });
});
