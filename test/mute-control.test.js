/**
 * Mute must reach the microphone, or not claim to.
 *
 * The microphone lives in the voice window: the panel runs in a sandboxed
 * iframe with an opaque origin where getUserMedia is refused outright. The
 * panel's mute button nevertheless toggled a local AudioRecorder that was
 * never started - `start()` had no callers anywhere - relabelled itself to
 * "Unmute", set the caption to "Microphone muted", and sent nothing to the
 * service or the window. The microphone stayed live while the UI said it was
 * off.
 *
 * On a tool for supervising agents by voice that is the worst class of defect:
 * someone trusts the indicator and keeps talking. These tests pin the control
 * path end to end.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChamberVoiceServer } from '../service/main.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Captures what the server relays to the voice window and to panel clients. */
function makeServer() {
  const relayedToWindow = [];
  const relayedToPanels = [];

  const server = new ChamberVoiceServer({
    port: 0,
    token: 'test-token',
    geminiApiKey: 'test-key',
    model: 'models/gemini-3.8-live',
    voice: 'Puck',
    systemPromptContext: '',
    livePort: 0,
    livePublicOrigin: null,
    taskboardEnabled: false,
  });

  server.setLiveServer({
    broadcast: (msg) => relayedToWindow.push(msg),
    endCall: () => {},
    activeCount: () => 1,
  });

  // Intercept the panel broadcast channel without opening real sockets.
  server.broadcastWs = (msg) => relayedToPanels.push(msg);

  return { server, relayedToWindow, relayedToPanels };
}

describe('mute control reaches the window that owns the microphone', () => {
  test('muting relays a mute control to the voice window', () => {
    const { server, relayedToWindow } = makeServer();

    server.handleLiveControl('mute', { muted: true });

    const muteMsgs = relayedToWindow.filter(
      (m) => m.type === 'control' && m.action === 'mute'
    );
    assert.equal(muteMsgs.length, 1, 'the window holding the mic must be told to mute');
    assert.equal(muteMsgs[0].payload.muted, true);

    server.stop?.();
  });

  test('unmuting relays the cleared state too', () => {
    const { server, relayedToWindow } = makeServer();

    server.handleLiveControl('mute', { muted: true });
    server.handleLiveControl('mute', { muted: false });

    const muteMsgs = relayedToWindow.filter(
      (m) => m.type === 'control' && m.action === 'mute'
    );
    assert.equal(muteMsgs.length, 2);
    assert.equal(muteMsgs[1].payload.muted, false, 'a stuck mute would silence the call for good');

    server.stop?.();
  });

  test('panel clients still receive the mic state so their indicator can follow', () => {
    const { server, relayedToPanels } = makeServer();

    server.handleLiveControl('mute', { muted: true });

    const state = relayedToPanels.filter((m) => m.type === 'micMuted');
    assert.equal(state.length, 1);
    assert.equal(state[0].muted, true);

    server.stop?.();
  });

  test('a missing muted flag is treated as unmuted rather than throwing', () => {
    const { server, relayedToWindow } = makeServer();

    server.handleLiveControl('mute', {});

    const muteMsgs = relayedToWindow.filter(
      (m) => m.type === 'control' && m.action === 'mute'
    );
    assert.equal(muteMsgs.length, 1);
    assert.equal(muteMsgs[0].payload.muted, false);

    server.stop?.();
  });
});

describe('the voice page acts on a relayed mute', () => {
  test('the page handles a mute control from the service', async () => {
    const { liveClientSource } = await import('./helpers/live-surface.js');
    const client = liveClientSource();

    // The page routes 'control' messages for standby and wake; mute must be
    // routed the same way or a panel-issued mute dies in transit. Checked in
    // the source: the bundle minifies quotes and property access.
    assert.match(
      client,
      /msg\.action\s*===\s*['"]mute['"]/,
      'the voice page must handle a relayed mute control'
    );
    assert.match(
      client,
      /applyMute\(/,
      'a relayed mute must go through the same path as a local one'
    );
  });
});

describe('the panel does not claim to mute a microphone it does not hold', () => {
  const panelSrc = () => fs.readFileSync(path.join(root, 'panel', 'main.ts'), 'utf8');

  test('the panel sends a mute control to the service', () => {
    assert.match(
      panelSrc(),
      /action:\s*'mute'/,
      'the panel mute button must send a control, not just change its own label'
    );
  });

  test('the panel no longer instantiates a recorder it can never start', () => {
    const src = panelSrc();
    assert.ok(
      !/new AudioRecorder\(/.test(src),
      'the panel cannot open a microphone, so an AudioRecorder there is dead code that misleads readers'
    );
  });

  test('the dead audio-recorder module is gone', () => {
    assert.ok(
      !fs.existsSync(path.join(root, 'panel', 'audio-recorder.ts')),
      'panel/audio-recorder.ts is unreachable: its start() had no callers'
    );
  });

  test('panel mute state is driven by the service, not assumed locally', () => {
    // The truth lives where the microphone lives. The panel must reflect the
    // micMuted state the service broadcasts rather than its own guess.
    assert.match(panelSrc(), /micMuted/, 'the panel must follow the broadcast mic state');
  });
});
