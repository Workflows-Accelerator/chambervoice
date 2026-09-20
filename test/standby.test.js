import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  ChamberVoiceServer,
  GeminiLiveSession,
  renderLivePage,
  renderAudioScript,
  TOOL_DECLARATIONS,
} from '../service/main.js';

describe('Voice standby surface', () => {
  test('declares the enter_standby and resume_standby tools', () => {
    const names = TOOL_DECLARATIONS.map((t) => t.name);
    assert.ok(names.includes('enter_standby'), 'agent needs an enter_standby tool');
    assert.ok(names.includes('resume_standby'), 'agent needs a resume_standby tool');
  });

  test('live page exposes standby and wake controls with wiring', () => {
    const html = renderLivePage({ token: 'standby-token' });
    assert.ok(html.includes('id="btnStandby"'), 'standby button must exist');
    assert.ok(html.includes('id="btnWake"'), 'wake button must exist');
    assert.ok(html.includes('function enterStandby'), 'page must define enterStandby');
    assert.ok(html.includes('function wakeFromStandby'), 'page must define wakeFromStandby');
    assert.ok(html.includes("msg.type === 'sessionAlert'"), 'page must react to session alerts');
    assert.ok(html.includes("msg.action === 'standby'"), 'page must react to a standby control');
    assert.ok(html.includes("msg.action === 'wake'"), 'page must react to a wake control');
  });

  test('audio engine synthesizes a wake chime', () => {
    const script = renderAudioScript();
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
});
