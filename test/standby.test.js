/**
 * Standby in v2 is one microphone gate, not a second call.
 *
 * The 1.x version disconnected Gemini to stop billing and reconnected on wake,
 * with a page full of countdown timers and a wake chime. The phone page is
 * gone (§13.2 G5) and the adapter owns its socket, so what remains is:
 *
 *   - the model can call `standby { on, minutes }`;
 *   - the panel can send `/control { action: 'standby', payload: { on, minutes } }`;
 *   - the gate is `standby` (or `open`), and audio is refused as not-ready
 *     while it is closed, without tearing the call down.
 *
 * The queue-and-flush announcement behaviour this file used to pin now lives
 * in `service/announcements.ts` and `service/supervision.ts`; it is not this
 * gate's job and is not tested here.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSource } from './helpers/load.js';
import { CONFIG, TOKEN, installFakeCall, makeHost, pcm } from './helpers/service.js';

const { ChamberVoiceServiceServer } = await loadSource('service/server.ts');
const { ChamberVoiceLogger } = await loadSource('service/logger.ts');
const { TOOL_DECLARATIONS } = await loadSource('service/tools.ts');

describe('the standby tool declaration', () => {
  test('is one tool with an explicit direction, not two tools', () => {
    const names = TOOL_DECLARATIONS.map((tool) => tool.name);
    assert.ok(names.includes('standby'), 'the model needs a standby tool');
    // 1.x had enter_standby/resume_standby; the v2 tool is a single switch.
    assert.equal(names.includes('enter_standby'), false);
    assert.equal(names.includes('resume_standby'), false);
  });

  test('declares `on` as required and `minutes` as optional', () => {
    const tool = TOOL_DECLARATIONS.find((candidate) => candidate.name === 'standby');
    assert.ok(tool);
    assert.equal(tool.parameters.required.includes('on'), true);
    assert.equal(tool.parameters.properties.on.type, 'boolean');
    assert.equal(tool.parameters.properties.minutes.type, 'number');
    assert.match(tool.description, /wakes on any session event/i);
  });
});

describe('the standby gate on an open call', () => {
  let server;
  let port;
  let base;
  let logDir;
  const now = 1_800_000_000_000;

  const control = (action, payload) =>
    fetch(`${base}/control`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ v: 2, action, payload }),
    });
  const status = async () => (await fetch(`${base}/status`, { headers: { authorization: `Bearer ${TOKEN}` } })).json();
  const audio = (seq) =>
    fetch(`${base}/audio/input`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        v: 2,
        callId: 'call-1',
        seq,
        sampleRate: 16_000,
        samples: 1,
        pcmBase64: pcm(1),
      }),
    });

  before(async () => {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chambervoice-standby-'));
    const host = makeHost();
    const log = new ChamberVoiceLogger({ dir: logDir, level: 'debug' });
    server = new ChamberVoiceServiceServer({
      config: { ...CONFIG },
      host,
      log,
      now: () => now,
    });
    port = await server.start();
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (server) await server.stop();
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  test('an untimed standby closes the gate with no deadline', async () => {
    installFakeCall(server);
    const res = await control('standby', { on: true });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.action, 'standby');
    assert.equal(body.micGate, 'standby');
    assert.equal(body.deadline, null, 'no minutes means wait for an event');

    const state = await status();
    assert.equal(state.call.micGate, 'standby');
    assert.equal(state.call.standbyDeadline, null);
  });

  test('a timed standby reports the deadline it will wake at', async () => {
    installFakeCall(server);
    const res = await control('standby', { on: true, minutes: 2 });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.micGate, 'standby');
    assert.equal(body.deadline, now + 2 * 60_000);
    assert.equal((await status()).call.standbyDeadline, now + 2 * 60_000);

    // Clear the real 2-minute timer this armed; leaving it pending would let
    // it fire into a later case's call in a slow run.
    await control('standby', { on: false });
  });

  test('audio during standby is refused as not-ready, never as an error', async () => {
    const { sent } = installFakeCall(server, { call: { micGate: 'standby' } });
    const res = await audio(0);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.accepted, false);
    assert.equal(body.reason, 'not-ready');
    assert.equal(sent.length, 0, 'nothing may reach the adapter while quiet');
    assert.equal((await status()).call.phase, 'ready', 'standby is not a disconnect');
  });

  test('muting from standby settles on muted, and unmuting opens the gate', async () => {
    installFakeCall(server);
    await control('standby', { on: true });
    assert.equal((await (await control('mute', { muted: true })).json()).micGate, 'muted');
    assert.equal((await (await control('mute', { muted: false })).json()).micGate, 'open');
  });

  test('standby { on:false } restores listening from any gate', async () => {
    installFakeCall(server);
    await control('mute', { muted: true });
    const res = await control('standby', { on: false });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.micGate, 'open');
    assert.equal(body.deadline, null);
    assert.equal((await status()).call.micGate, 'open');
  });
});
