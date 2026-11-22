import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './helpers/load.js';

const { formatTranscriptForClipboard } = await loadSource('shared/transcript-export.ts');

test('formatTranscriptForClipboard formats transcript entries cleanly', () => {
  const items = [
    { time: '00:57', role: 'tool', text: '[Notice] Connecting to Gemini 3.8 Live...' },
    { time: '00:57', role: 'user', text: "I'd like you to help me out. To improve you." },
    { time: '00:57', role: 'model', text: "I'm ready to learn. What kind of improvements are you thinking about?" },
    { time: '00:58', role: 'tool', text: '[Tool] Executing: start_task_worktree({"branch_name":"align"})' },
    { time: '00:58', role: 'tool', text: '[Error] Tool failure: Cannot read properties of undefined' },
  ];

  const formatted = formatTranscriptForClipboard(items);
  assert.ok(formatted.includes('[00:57] [Notice] Connecting to Gemini 3.8 Live...'));
  assert.ok(formatted.includes("[00:57] User: I'd like you to help me out. To improve you."));
  assert.ok(formatted.includes("[00:57] ChamberVoice: I'm ready to learn. What kind of improvements are you thinking about?"));
  assert.ok(formatted.includes('[00:58] [Error] Tool failure: Cannot read properties of undefined'));

  // Handles empty list
  assert.equal(formatTranscriptForClipboard([]), '');

  // Ignores blank lines
  assert.equal(formatTranscriptForClipboard([{ text: '   ' }]), '');
});
