import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  ChamberVoiceServer,
  GeminiLiveSession,
  renderLivePage,
  TOOL_DECLARATIONS,
} from '../service/main.js';
import { liveSurface, liveClientSource } from './helpers/live-surface.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const liveAudioSource = () => fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'live', 'audio.ts'),
  'utf8',
);

describe('Voice standby surface', () => {
  test('declares the enter_standby and resume_standby tools', () => {
    const names = TOOL_DECLARATIONS.map((t) => t.name);
    assert.ok(names.includes('enter_standby'), 'agent needs an enter_standby tool');
    assert.ok(names.includes('resume_standby'), 'agent needs a resume_standby tool');
  });

  test('live page exposes standby and wake controls with wiring', () => {
    // Client wiring and constants live in the bundle/source, not the markup.
    const html = liveSurface();
    assert.ok(html.includes('id="btnStandby"'), 'standby button must exist');
    assert.ok(html.includes('id="btnWake"'), 'wake button must exist');
    const client = liveClientSource();
    assert.ok(client.includes('function enterStandby'), 'page must define enterStandby');
    assert.ok(client.includes('function wakeFromStandby'), 'page must define wakeFromStandby');
    assert.match(client, /msg\.type\s*===\s*['"]sessionAlert['"]/, 'page must react to session alerts');
    assert.match(client, /msg\.action\s*===\s*['"]standby['"]/, 'page must react to a standby control');
    assert.match(client, /msg\.action\s*===\s*['"]wake['"]/, 'page must react to a wake control');
  });

  test('live page sets up 90-second inactivity auto-standby and heartbeat keepalive', () => {
    // Client wiring and constants live in the bundle/source, not the markup.
    const client = liveClientSource();
    assert.match(client, /INACTIVITY_STANDBY_MS\s*=\s*90000/, 'inactivity must be 90s');
    assert.ok(client.includes('startHeartbeat'), 'page must keep the socket alive');
    assert.match(client, /type:\s*['"]heartbeat['"]/, 'heartbeat must be sent on the socket');
  });

  test('live page uses beforeunload rather than pagehide to avoid dropping background calls', () => {
    // Client wiring and constants live in the bundle/source, not the markup.
    const client = liveClientSource();
    assert.ok(/addEventListener\(['"]beforeunload['"]/.test(client), 'must use beforeunload');
    assert.ok(!/addEventListener\(['"]pagehide['"]/.test(client), 'must not drop calls on pagehide');
  });

  test('audio engine synthesizes a wake chime', () => {
    // The audio engine is live/audio.ts now; assert against its source.
    const script = liveAudioSource();
    assert.ok(script.includes('function playWakeChime'), 'audio engine must define playWakeChime');
    assert.match(script, /playWakeChime:\s*playWakeChime/, 'playWakeChime must be exposed on the API');
  });
});

describe('Server standby holds spoken alerts until wake', () => {
  let server;
  let gemini;
  let port;
  const sent = [];

  before(async () => {
    server = new ChamberVoiceServer({
      port: 0,
      token: 'standby-token',
      geminiApiKey: null,
      model: 'models/gemini-3.8-live',
      voice: 'Puck',
      systemPromptContext: '',
      livePort: 0,
      livePublicOrigin: null,
      taskboardEnabled: false,
    });
    gemini = new GeminiLiveSession({ apiKey: '', model: 'models/gemini-3.8-live', voice: 'Puck' });
    gemini.getConnected = () => true;
    gemini.sendProactivePrompt = (text) => {
      sent.push(text);
      return true;
    };
    gemini.sendToolResponse = () => true;
    server.setGeminiSession(gemini);
    port = await server.start();
  });

  after(async () => {
    if (server) await server.stop();
  });

  test('holds an alert while standby and flushes it on wake', () => {
    sent.length = 0;
    server.checkSessionTransitions([{ id: 'sb1', title: 'Alpha', activity: 'busy' }]);
    server.handleLiveControl('standby', {});
    server.checkSessionTransitions([{ id: 'sb1', title: 'Alpha', activity: 'waiting-question' }]);
    assert.equal(sent.length, 0, 'alert must be held while the call is in standby');
    server.handleLiveControl('wake', {});
    assert.equal(sent.length, 1, 'held alert must flush once the call wakes');
    assert.match(sent[0], /waiting-question/);
  });

  test('dispatches immediately when the call is not in standby', () => {
    sent.length = 0;
    server.checkSessionTransitions([{ id: 'sb2', title: 'Beta', activity: 'busy' }]);
    server.checkSessionTransitions([{ id: 'sb2', title: 'Beta', activity: 'waiting-question' }]);
    assert.equal(sent.length, 1, 'a live call must be alerted straight away');
  });

  test('ending the call clears standby so alerts cannot pile up forever', () => {
    sent.length = 0;
    server.handleLiveControl('standby', {});
    // The window is gone; it can never send 'wake'.
    server.handleLiveLinkChange(false);
    server.checkSessionTransitions([{ id: 'sb3', title: 'Gamma', activity: 'busy' }]);
    server.checkSessionTransitions([{ id: 'sb3', title: 'Gamma', activity: 'waiting-question' }]);
    assert.equal(sent.length, 1, 'alerts must flow again once the window unlinks');
  });

  test('reconcileSessionsOnConnect notifies blocked and finished-while-away sessions upon connect', async () => {
    sent.length = 0;
    // Host has ongoing sessions: one was busy and finished, one is currently in waiting-question
    server.hostClient.listSessions = async () => [
      { id: 'reconcile_done', title: 'Task Done', directory: '/workspace', createdAt: Date.now() - 60000, updatedAt: Date.now() },
      { id: 'reconcile_blocked', title: 'Task Blocked', directory: '/workspace', createdAt: Date.now() - 60000, updatedAt: Date.now() },
    ];
    server.hostClient.getSessionActivity = async () => ({
      reconcile_done: 'idle',
      reconcile_blocked: 'waiting-question',
    });

    // Set pre-connection state for reconcile_done so it is recognized as finished while away
    server.previousSessionStates.set('reconcile_done', {
      activity: 'busy',
      title: 'Task Done',
      worktree: null,
      outcome: null,
    });

    await server.reconcileSessionsOnConnect();

    assert.ok(sent.length >= 2, 'Must alert for both finished-while-away and currently blocked sessions');
    assert.ok(sent.some((text) => text.includes('Task Done') && text.includes('finished working and is now idle')));
    assert.ok(sent.some((text) => text.includes('Task Blocked') && text.includes('waiting for your answer to a question')));
  });

  test('reconcileSessionsOnConnect initiates conversation with proactive greeting when no session blockers exist', async () => {
    sent.length = 0;
    server.hostClient.listSessions = async () => [];
    server.hostClient.getSessionActivity = async () => ({});
    server.previousSessionStates.clear();
    server.latestSessions = [];

    await server.reconcileSessionsOnConnect({ isFreshConnect: true });

    assert.equal(sent.length, 1, 'Must proactively greet the user so the model starts the talking');
    assert.match(sent[0], /Start the conversation yourself by greeting them/);
  });

  test('cold standby disconnects Gemini session to stop token billing and reconnects on wake', async () => {
    let disconnected = false;
    let connected = false;
    let isConn = true;

    gemini.disconnect = () => {
      disconnected = true;
      isConn = false;
    };
    gemini.connect = () => {
      connected = true;
      isConn = true;
    };
    gemini.getConnected = () => isConn;

    server.handleLiveControl('standby', {});
    // Wait for the compaction promise and cold disconnect to settle
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(disconnected, true, 'Gemini session must disconnect during cold standby');

    server.handleLiveControl('wake', {});
    assert.equal(connected, true, 'Gemini session must reconnect upon wake');

    const hello = server.buildLiveHello();
    assert.ok(hello.compaction, 'buildLiveHello must report compaction telemetry');
    assert.equal(typeof hello.compaction.standbySavedSeconds, 'number');
  });

  test('notifies when session transitions from waiting-permission or waiting-question to idle', async () => {
    sent.length = 0;
    server.handleLiveLinkChange(true);
    server.handleLiveControl('wake', {});

    // Session was waiting for permission, now idle (completed)
    server.checkSessionTransitions([{ id: 'sb_perm', title: 'Perm Task', activity: 'waiting-permission' }]);
    server.checkSessionTransitions([{ id: 'sb_perm', title: 'Perm Task', activity: 'idle' }]);

    // Wait for the settling timer (3000ms + buffer)
    await new Promise((r) => setTimeout(r, 3200));

    assert.ok(sent.some((text) => text.includes('Perm Task') && text.includes('has finished working')), 'Must alert when session finishes after waiting-permission');
  });

  test('session monitor keeps polling while in standby even if Gemini is disconnected', async () => {
    server.handleLiveControl('standby', {});
    const hasListener = (server.geminiSession?.getConnected() || server.liveServer?.isLinked() || server.clientStandby) === true;
    assert.equal(hasListener, true, 'hasListener must be true during standby');
  });
});
