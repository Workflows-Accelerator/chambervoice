import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ChamberVoiceServer,
  GeminiLiveSession,
  ChamberVoiceLogger,
  setLogger,
} from '../service/main.js';

/**
 * These tests pin the diagnostic record the service leaves behind, because the
 * failure they exist for is invisible by construction: a tool call that never
 * returns produces no error, no crash, and no output. The only way to tell
 * afterwards that a mobile call hung on a panel that was never attached is for
 * the service to have written it down at the time.
 */
describe('Service logging wiring', () => {
  let server;
  let gemini;
  let logDir;
  let logger;
  let port = 33991;
  const token = 'logging-wiring-token';

  const records = () =>
    logger
      .tail(500)
      .map((line) => JSON.parse(line));

  const eventsNamed = (name) => records().filter((r) => r.event === name);

  before(async () => {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-wiring-'));
    logger = new ChamberVoiceLogger({ dir: logDir, level: 'debug' });
    setLogger(logger);

    server = new ChamberVoiceServer({
      port,
      token,
      geminiApiKey: null,
      model: 'models/gemini-3.8-live',
      voice: 'Puck',
      systemPromptContext: '',
      livePort: 39119,
      livePublicOrigin: null,
      taskboardEnabled: false,
    });
    gemini = new GeminiLiveSession({ apiKey: '', model: 'models/gemini-3.8-live', voice: 'Puck' });
    server.setGeminiSession(gemini);
    port = await server.start();
  });

  after(async () => {
    if (server) await server.stop();
    setLogger(null);
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  test('service start is recorded with its configuration', () => {
    const started = eventsNamed('service.start');
    assert.equal(started.length, 1);
    assert.equal(started[0].data.model, 'models/gemini-3.8-live');
    assert.equal(started[0].data.livePort, 39119);
    assert.equal(started[0].data.liveOriginConfigured, false);
  });

  /**
   * The mobile hang: Gemini asks for a tool, the service queues it for a panel
   * frame that does not exist on a phone, and nothing ever answers. The record
   * must name the executor and the fact that no panel was attached.
   */
  test('a panel-executed tool call records its executor and panel absence', () => {
    gemini.emit('toolCall', { callId: 'call-1', name: 'get_session_details', args: { session_id: 'ses_x' } });

    const requested = eventsNamed('tool.requested').filter((r) => r.data.callId === 'call-1');
    assert.equal(requested.length, 1);
    assert.equal(requested[0].data.name, 'get_session_details');
    assert.equal(requested[0].data.executor, 'panel');
    assert.equal(requested[0].data.panelAttached, false);
  });

  test('a service-executed tool call completes immediately and flags an empty roster', () => {
    gemini.emit('toolCall', { callId: 'call-2', name: 'list_active_sessions', args: {} });

    const completed = eventsNamed('tool.completed').filter((r) => r.data.callId === 'call-2');
    assert.equal(completed.length, 1);
    assert.equal(completed[0].data.executor, 'service');
    // No panel ever pushed a roster, so the supervisor answered from nothing.
    assert.equal(completed[0].data.sessionCount, 0);
    assert.equal(completed[0].data.rosterStale, true);
  });

  test('a tool result records how long the call waited', async () => {
    gemini.emit('toolCall', { callId: 'call-3', name: 'teleport_to_session', args: { session_id: 's' } });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const res = await fetch(`http://127.0.0.1:${port}/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'tool_result', payload: { callId: 'call-3', output: { status: 'success' } } }),
    });
    assert.equal(res.status, 200);

    const completed = eventsNamed('tool.completed').filter((r) => r.data.callId === 'call-3');
    assert.equal(completed.length, 1);
    assert.equal(completed[0].data.executor, 'panel');
    assert.equal(completed[0].data.name, 'teleport_to_session');
    assert.ok(completed[0].data.durationMs >= 15, 'duration should reflect the real wait');
    assert.equal(completed[0].data.orphaned, false);
  });

  test('a failed tool result is recorded as failed with its error', async () => {
    gemini.emit('toolCall', { callId: 'call-4', name: 'start_task_worktree', args: { branch_name: 'b' } });
    await fetch(`http://127.0.0.1:${port}/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'tool_result', payload: { callId: 'call-4', output: { error: 'worktree exists' } } }),
    });

    const completed = eventsNamed('tool.completed').filter((r) => r.data.callId === 'call-4');
    assert.equal(completed[0].data.failed, true);
    assert.equal(completed[0].data.error, 'worktree exists');
  });

  /**
   * A result for a call this process never dispatched means a second panel or
   * a reconnect answered it. Without the flag it reads as a healthy reply.
   */
  test('an unmatched tool result is flagged as orphaned', async () => {
    await fetch(`http://127.0.0.1:${port}/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'tool_result', payload: { callId: 'never-dispatched', output: {} } }),
    });

    const completed = eventsNamed('tool.completed').filter((r) => r.data.callId === 'never-dispatched');
    assert.equal(completed[0].data.orphaned, true);
  });

  test('tools still outstanding at disconnect are recorded as abandoned', () => {
    gemini.emit('toolCall', { callId: 'call-5', name: 'send_session_message', args: {} });
    gemini.emit('disconnected', { code: 1006, reason: 'socket closed' });

    const events = eventsNamed('gemini.disconnected');
    const last = events[events.length - 1];
    assert.equal(last.data.clean, false);
    assert.equal(last.data.code, 1006);
    const abandoned = last.data.abandonedTools.map((t) => t.name);
    assert.ok(abandoned.includes('send_session_message'), 'outstanding tool must be named');
  });

  test('transcripts are recorded so a call can be replayed', () => {
    gemini.emit('transcript', { role: 'user', text: 'what sessions are running', timestamp: Date.now() });
    gemini.emit('transcript', { role: 'model', text: 'checking now', timestamp: Date.now(), final: true });

    const transcripts = eventsNamed('transcript');
    assert.ok(transcripts.length >= 2);
    assert.equal(transcripts[transcripts.length - 2].data.role, 'user');
    assert.equal(transcripts[transcripts.length - 1].data.text, 'checking now');
  });

  test('the roster push records its source and size', async () => {
    await fetch(`http://127.0.0.1:${port}/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'session_snapshot',
        payload: { sessions: [{ id: 'a', title: 'one' }, { id: 'b', title: 'two' }] },
      }),
    });

    const updates = eventsNamed('roster.updated');
    const last = updates[updates.length - 1];
    assert.equal(last.data.source, 'panel');
    assert.equal(last.data.count, 2);
  });

  test('a stall in the microphone stream is recorded as a gap', () => {
    server.handleLiveAudioChunk('AAAA');
    // Rewind the last-chunk clock to simulate a phone that stopped sending
    // while the screen was off, without waiting in real time.
    server.audioWindow.lastChunkAt = Date.now() - 9000;
    server.handleLiveAudioChunk('BBBB');

    const gaps = eventsNamed('audio.gap');
    assert.ok(gaps.length >= 1, 'a long silence between chunks must be recorded');
    assert.ok(gaps[gaps.length - 1].data.gapMs >= 8000);
  });

  test('GET /logs returns recent lines and the retained files', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/logs?limit=5`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.enabled, true);
    assert.equal(body.lines.length, 5);
    assert.ok(body.files.some((f) => f.name === 'chambervoice.log'));
    assert.doesNotThrow(() => JSON.parse(body.lines[0]));
  });

  test('GET /logs requires authentication', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/logs`);
    assert.equal(res.status, 401);
  });
});
