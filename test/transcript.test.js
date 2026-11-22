import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './helpers/load.js';

const { TranscriptLog } = await loadSource('shared/transcript.ts');

describe('TranscriptLog', () => {
  test('joins streamed fragments of one turn into a single entry', () => {
    const log = new TranscriptLog();
    // Captured from a real Gemini 3.8 Live response.
    const fragments = ['One... two... ', 'three...', ' four...', ' five...', ' six...', ' seven...', ' eight.'];
    for (const text of fragments) {
      log.apply({ role: 'model', text, turnId: 'model-1' });
    }

    const entries = log.all();
    assert.equal(entries.length, 1, 'seven fragments must not become seven messages');
    assert.equal(entries[0].text, 'One... two... three... four... five... six... seven... eight.');
    assert.equal(entries[0].complete, false);
  });

  test('seals a turn when the completion marker arrives', () => {
    const log = new TranscriptLog();
    log.apply({ role: 'model', text: 'Hello', turnId: 'model-1' });
    log.apply({ role: 'model', text: '', turnId: 'model-1', final: true });

    const entries = log.all();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].complete, true);
  });

  test('starts a new entry for the next turn', () => {
    const log = new TranscriptLog();
    log.apply({ role: 'model', text: 'First', turnId: 'model-1' });
    log.apply({ role: 'model', text: '', turnId: 'model-1', final: true });
    log.apply({ role: 'model', text: 'Second', turnId: 'model-2' });

    const entries = log.all();
    assert.equal(entries.length, 2);
    assert.equal(entries[0].text, 'First');
    assert.equal(entries[1].text, 'Second');
  });

  test('keeps user and model turns separate', () => {
    const log = new TranscriptLog();
    log.apply({ role: 'user', text: 'what is ', turnId: 'user-1' });
    log.apply({ role: 'model', text: 'It is ', turnId: 'model-2' });
    log.apply({ role: 'user', text: 'the status', turnId: 'user-1' });
    log.apply({ role: 'model', text: 'running', turnId: 'model-2' });

    const entries = log.all();
    assert.equal(entries.length, 2);
    assert.equal(entries[0].role, 'user');
    assert.equal(entries[0].text, 'what is the status');
    assert.equal(entries[1].role, 'model');
    assert.equal(entries[1].text, 'It is running');
  });

  test('notices without a turn id stay standalone', () => {
    const log = new TranscriptLog();
    log.apply({ role: 'tool', text: '[Notice] Connected.' });
    log.apply({ role: 'tool', text: '[Notice] Microphone live.' });

    const entries = log.all();
    assert.equal(entries.length, 2);
    assert.equal(entries[0].complete, true);
  });

  test('ignores empty fragments that carry no turn', () => {
    const log = new TranscriptLog();
    assert.equal(log.apply({ role: 'model', text: '' }), null);
    assert.equal(log.all().length, 0);
  });

  test('a sealing marker for an unknown turn is harmless', () => {
    const log = new TranscriptLog();
    assert.equal(log.apply({ role: 'model', text: '', turnId: 'ghost', final: true }), null);
    assert.equal(log.all().length, 0);
  });

  test('returns the affected entry so a caller can update in place', () => {
    const log = new TranscriptLog();
    const first = log.apply({ role: 'model', text: 'Hel', turnId: 'model-1' });
    const second = log.apply({ role: 'model', text: 'lo', turnId: 'model-1' });
    assert.equal(first.id, second.id);
    assert.equal(second.text, 'Hello');
  });

  test('sealAll closes turns left open when a call ends mid sentence', () => {
    const log = new TranscriptLog();
    log.apply({ role: 'model', text: 'I was saying', turnId: 'model-1' });
    log.sealAll();
    assert.equal(log.all()[0].complete, true);

    // A late fragment must not reopen the sealed turn.
    log.apply({ role: 'model', text: 'ignored', turnId: 'model-1' });
    assert.equal(log.all().length, 2);
  });

  test('trims to the configured limit', () => {
    const log = new TranscriptLog({ limit: 3 });
    for (let i = 0; i < 6; i++) log.apply({ role: 'tool', text: `line ${i}` });
    const entries = log.all();
    assert.equal(entries.length, 3);
    assert.equal(entries[0].text, 'line 3');
  });

  test('clear empties the log', () => {
    const log = new TranscriptLog();
    log.apply({ role: 'model', text: 'x', turnId: 'model-1' });
    log.clear();
    assert.equal(log.all().length, 0);
  });
});
