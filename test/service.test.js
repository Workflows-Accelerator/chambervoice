import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ChamberVoiceServer, GeminiLiveSession } from '../service/main.js';

const waitFor = async (predicate, timeoutMs = 3000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return predicate();
};

describe('ChamberVoice Companion Service', () => {
  let server;
  let testPort = 0;
  const testToken = 'test-secret-token-12345';

  before(async () => {
    const config = {
      port: testPort,
      token: testToken,
      geminiApiKey: null,
      model: 'models/gemini-3.8-live',
      voice: 'Puck',
      systemPromptContext: '',
    };
    server = new ChamberVoiceServer(config);
    const geminiSession = new GeminiLiveSession({
      apiKey: '',
      model: config.model,
      voice: config.voice,
    });
    server.setGeminiSession(geminiSession);
    testPort = await server.start();
  });

  after(async () => {
    if (server) {
      await server.stop();
    }
  });

  test('GET /health returns 401 when unauthenticated', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/health`);
    assert.equal(res.status, 401);
  });

  test('GET /health returns 200 with Bearer token', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/health`, {
      headers: {
        Authorization: `Bearer ${testToken}`,
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'chambervoice-live');
  });

  test('POST /audio/input accepts PCM base64 data', async () => {
    const fakePcm = Buffer.alloc(320).toString('base64'); // 10ms of 16kHz 16-bit
    const res = await fetch(`http://127.0.0.1:${testPort}/audio/input`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${testToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pcmBase64: fakePcm }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
  });

  test('POST /control accepts config and updates in-memory options', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/control`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${testToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'config',
        payload: {
          model: 'models/gemini-3.8-live',
          voice: 'Aoede',
          apiKey: 'test-key-override',
        },
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.config.voice, 'Aoede');
    assert.equal(body.config.hasKey, true);
  });

  test('GET /status reports server details', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/status`, {
      headers: {
        Authorization: `Bearer ${testToken}`,
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.voice, 'Aoede');
    assert.equal(body.hasApiKey, true);
  });

  test('GET /status and GET /audio/events include real-time usage and cost telemetry with duration', async () => {
    // Check initial /status has usage and cost fields
    const statusRes = await fetch(`http://127.0.0.1:${testPort}/status`, {
      headers: {
        Authorization: `Bearer ${testToken}`,
      },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.ok('usage' in statusBody);
    assert.ok('cost' in statusBody);
    assert.ok(statusBody.cost && typeof statusBody.cost.callDurationSeconds === 'number', 'cost must include callDurationSeconds');

    // Check /audio/events has usage and cost fields
    const eventsRes = await fetch(`http://127.0.0.1:${testPort}/audio/events`, {
      headers: {
        Authorization: `Bearer ${testToken}`,
      },
    });
    assert.equal(eventsRes.status, 200);
    const eventsBody = await eventsRes.json();
    assert.ok('usage' in eventsBody);
    assert.ok('cost' in eventsBody);
    assert.ok(eventsBody.cost && typeof eventsBody.cost.callDurationSeconds === 'number', 'events cost must include callDurationSeconds');
  });

  test('POST /control action: get_session_details returns session details', async () => {
    // First push an in-memory session snapshot
    await fetch(`http://127.0.0.1:${testPort}/control`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${testToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'session_snapshot',
        payload: {
          sessions: [
            {
              id: 'ses_test_snap',
              title: 'Build feature X',
              activity: 'idle',
              worktree: 'feat-x',
              createdAt: Date.now() - 300_000,
              updatedAt: Date.now() - 60_000,
            },
          ],
        },
      }),
    });

    const res = await fetch(`http://127.0.0.1:${testPort}/control`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${testToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'get_session_details',
        payload: {
          sessionId: 'ses_test_snap',
        },
      }),
    });

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.ok(body.details);
    assert.equal(body.details.id, 'ses_test_snap');
    assert.equal(body.details.title, 'Build feature X');
    assert.ok(body.details.runningDuration);
    assert.ok(body.details.idleDuration);
    assert.ok(body.details.runningSince.startsWith('running since'));
    assert.ok(body.details.lastActive.startsWith('last active'));
  });

  test('session_snapshot triggers proactive alerts for finished and waiting-question transitions', async () => {
    const alerts = [];
    const origSendProactivePrompt = server.geminiSession?.sendProactivePrompt;
    server.geminiSession.sendProactivePrompt = (text) => {
      alerts.push(text);
      return true;
    };
    const origConnected = server.geminiSession.getConnected;
    server.geminiSession.getConnected = () => true;

    try {
      // 1. Initial snapshot: session is busy
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_flow', title: 'Task Flow', activity: 'busy', worktree: 'feat-flow' }],
          },
        }),
      });

      // 2. Next snapshot: session transitioned from busy to idle (finished!)
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_flow', title: 'Task Flow', activity: 'idle', worktree: 'feat-flow' }],
          },
        }),
      });

      // Initially zero alerts: quiet settling window is running
      assert.equal(alerts.length, 0, 'Must not alert immediately on idle to debounce turn fluctuations');

      // Wait for settling window (3000ms + buffer)
      await new Promise((r) => setTimeout(r, 3200));

      assert.equal(alerts.length, 1);
      assert.match(alerts[0], /finished working and is now idle/);
      assert.match(alerts[0], /Task Flow/);

      // 3. Test that brief idle before question cancels premature finished alert
      alerts.length = 0;
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_rapid', title: 'Rapid Flow', activity: 'busy', worktree: 'feat-rapid' }],
          },
        }),
      });

      // Touches idle briefly...
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_rapid', title: 'Rapid Flow', activity: 'idle', worktree: 'feat-rapid' }],
          },
        }),
      });

      // ...and enters waiting-question 300ms later
      await new Promise((r) => setTimeout(r, 300));
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_rapid', title: 'Rapid Flow', activity: 'waiting-question', worktree: 'feat-rapid' }],
          },
        }),
      });

      // Wait past the idle timer to prove finished alert was cancelled
      await new Promise((r) => setTimeout(r, 3000));
      assert.equal(alerts.length, 1, 'Only waiting-question alert should fire; false finished alert was cancelled');
      assert.match(alerts[0], /waiting-question/);
    } finally {
      server.geminiSession.sendProactivePrompt = origSendProactivePrompt;
      server.geminiSession.getConnected = origConnected;
    }
  });

  test('session_snapshot does not repeatedly alert for waiting-permission while still waiting', async () => {
    const alerts = [];
    const origConnected = server.geminiSession.getConnected;
    const origSendProactivePrompt = server.geminiSession.sendProactivePrompt;
    server.geminiSession.getConnected = () => true;
    server.geminiSession.sendProactivePrompt = (text) => {
      alerts.push(text);
    };

    try {
      // 1. Initial busy state
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_perm_test', title: 'Perm Task', activity: 'busy', worktree: 'feat-perm' }],
          },
        }),
      });

      // 2. Enters waiting-permission
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_perm_test', title: 'Perm Task', activity: 'waiting-permission', worktree: 'feat-perm' }],
          },
        }),
      });

      // Wait for the permission settling window using waitFor
      await waitFor(() => alerts.length >= 1, 3000);

      assert.equal(alerts.length, 1);
      assert.match(alerts[0], /waiting-permission/);

      // 3. Subsequent snapshot while still in waiting-permission must NOT fire another alert
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_perm_test', title: 'Perm Task', activity: 'waiting-permission', worktree: 'feat-perm' }],
          },
        }),
      });

      // Wait again to ensure debounce does not fire duplicate
      await new Promise((r) => setTimeout(r, 700));

      assert.equal(alerts.length, 1, 'Must not duplicate alert while session remains in waiting-permission');
    } finally {
      server.geminiSession.sendProactivePrompt = origSendProactivePrompt;
      server.geminiSession.getConnected = origConnected;
    }
  });

  test('session_snapshot alerts failure when session finishes with outcome: failed', async () => {
    const alerts = [];
    const origConnected = server.geminiSession.getConnected;
    const origSendProactivePrompt = server.geminiSession.sendProactivePrompt;
    server.geminiSession.getConnected = () => true;
    server.geminiSession.sendProactivePrompt = (text) => {
      alerts.push(text);
    };

    try {
      // 1. Initial busy state
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_fail_test', title: 'Failing Job', activity: 'busy', worktree: 'feat-fail' }],
          },
        }),
      });

      // 2. Enters idle with outcome: failed
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_fail_test', title: 'Failing Job', activity: 'idle', worktree: 'feat-fail', outcome: 'failed' }],
          },
        }),
      });

      await waitFor(() => alerts.length >= 1, 4000);
      assert.equal(alerts.length, 1);
      assert.match(alerts[0], /stopped with an error or failure/);
      assert.match(alerts[0], /Failing Job/);
    } finally {
      server.geminiSession.sendProactivePrompt = origSendProactivePrompt;
      server.geminiSession.getConnected = origConnected;
    }
  });

  test('session_snapshot does not automatically dial Gemini Live when no voice call is active', async () => {
    let connectCalled = false;
    const origConnect = server.geminiSession.connect;
    const origConnected = server.geminiSession.getConnected;
    server.geminiSession.connect = () => { connectCalled = true; };
    server.geminiSession.getConnected = () => false;

    try {
      // 1. Initial snapshot: session is busy
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_inactive_test', title: 'Background Job', activity: 'busy', worktree: 'feat-bg' }],
          },
        }),
      });

      // 2. Transition to waiting-question
      await fetch(`http://127.0.0.1:${testPort}/control`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'session_snapshot',
          payload: {
            sessions: [{ id: 'ses_inactive_test', title: 'Background Job', activity: 'waiting-question', worktree: 'feat-bg' }],
          },
        }),
      });

      await new Promise((r) => setTimeout(r, 200));
      assert.equal(connectCalled, false, 'Must not dial Gemini Live when voice call is not started');
    } finally {
      server.geminiSession.connect = origConnect;
      server.geminiSession.getConnected = origConnected;
    }
  });

  test('POST /control action: connect rejects in-app desktop start when no live window is linked', async () => {
    const res = await fetch(`http://127.0.0.1:${testPort}/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'connect',
        payload: { model: 'models/gemini-3.8-live' },
      }),
    });

    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.reason, 'mic-unsupported-in-app');
    assert.match(body.error, /In-app microphone is not supported in the OpenChamber desktop app/);
  });

  test('pollSessionActivity suppresses background poll overwrite when panel is attached', async () => {
    // 1. Panel pushes authoritative session snapshot
    await fetch(`http://127.0.0.1:${testPort}/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${testToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'session_snapshot',
        payload: {
          directory: '/workspace/project-alpha',
          sessions: [{ id: 'panel_ses_1', title: 'Panel Task', activity: 'busy', worktree: 'feat-panel' }],
        },
      }),
    });

    assert.equal(server.isPanelAttached(), true);

    // Mock hostClient to return completely different sessions from background poll
    const origListSessions = server.hostClient.listSessions;
    server.hostClient.listSessions = async () => [
      { id: 'bg_old_ses', title: 'Old Background Task', directory: '/workspace/project-alpha', updatedAt: 1000 },
    ];

    try {
      await server.pollSessionActivity();
      // Panel session must NOT be clobbered by background poll
      assert.equal(server.latestSessions.length, 1);
      assert.equal(server.latestSessions[0].id, 'panel_ses_1', 'Must retain panel session, not background poll');
    } finally {
      server.hostClient.listSessions = origListSessions;
    }
  });

  test('pollSessionActivity filters out unrelated global sessions and sorts blocked first', async () => {
    // Reset panel contact time so poll runs
    server.lastPanelContactAt = 0;
    assert.equal(server.isPanelAttached(), false);

    const origListSessions = server.hostClient.listSessions;
    const origListGlobal = server.hostClient.listGlobalSessions;
    const origGetActivity = server.hostClient.getSessionActivity;

    server.hostClient.listSessions = async () => [
      { id: 'ses_idle_recent', title: 'Recent Idle', directory: '/workspace/project-alpha', updatedAt: 50000 },
    ];
    server.hostClient.listGlobalSessions = async () => [
      { id: 'ses_unrelated', title: 'Unrelated Chat', directory: '/workspace/.config/openchamber/chat', updatedAt: 99999 },
      { id: 'ses_worktree_blocked', title: 'Worktree Blocked', directory: '/workspace/project-alpha/.worktrees/feat-x', updatedAt: 40000 },
      { id: 'ses_archived', title: 'Old Archived', directory: '/workspace/project-alpha', updatedAt: 1000, archived: true },
    ];
    server.hostClient.getSessionActivity = async () => ({
      ses_idle_recent: 'idle',
      ses_worktree_blocked: 'waiting-question',
    });

    try {
      await server.pollSessionActivity({ force: true });
      const ids = server.latestSessions.map((s) => s.id);
      assert.ok(!ids.includes('ses_unrelated'), 'Unrelated session must be excluded');
      assert.ok(!ids.includes('ses_archived'), 'Archived session must be excluded');
      assert.ok(ids.includes('ses_idle_recent'), 'Active project session must be included');
      assert.ok(ids.includes('ses_worktree_blocked'), 'Project worktree session must be included');

      // Blocked session must be sorted first
      assert.equal(server.latestSessions[0].id, 'ses_worktree_blocked', 'Blocked session must be ordered first');
      assert.equal(server.latestSessions[1].id, 'ses_idle_recent', 'Recent idle must follow blocked');
    } finally {
      server.hostClient.listSessions = origListSessions;
      server.hostClient.listGlobalSessions = origListGlobal;
      server.hostClient.getSessionActivity = origGetActivity;
    }
  });

  test('alert cooldown prevents repeated alerts within cooldown window for the same session and activity', async () => {
    const alerts = [];
    const origSendProactivePrompt = server.geminiSession.sendProactivePrompt;
    const origConnected = server.geminiSession.getConnected;
    server.geminiSession.getConnected = () => true;
    server.geminiSession.sendProactivePrompt = (text) => {
      alerts.push(text);
      return true;
    };

    try {
      server.checkSessionTransitions([{ id: 'ses_cool_test', title: 'Cooldown Task', activity: 'busy' }]);
      server.checkSessionTransitions([{ id: 'ses_cool_test', title: 'Cooldown Task', activity: 'waiting-question' }]);

      assert.equal(alerts.length, 1, 'First waiting-question alert must fire');

      // Immediately send another snapshot with waiting-question
      server.checkSessionTransitions([{ id: 'ses_cool_test', title: 'Cooldown Task', activity: 'waiting-question' }]);
      assert.equal(alerts.length, 1, 'Duplicate alert must be suppressed');

      // Simulate transient status fluctuation: returns busy briefly then returns waiting-question
      server.checkSessionTransitions([{ id: 'ses_cool_test', title: 'Cooldown Task', activity: 'busy' }]);
      server.checkSessionTransitions([{ id: 'ses_cool_test', title: 'Cooldown Task', activity: 'waiting-question' }]);
      assert.equal(alerts.length, 1, 'Fluctuation within cooldown window must not re-alert');
    } finally {
      server.geminiSession.sendProactivePrompt = origSendProactivePrompt;
      server.geminiSession.getConnected = origConnected;
    }
  });

  test('session idle double-check verifies with host probe and cancels false finished alert if session resumed work', async () => {
    const alerts = [];
    const origSendProactivePrompt = server.geminiSession.sendProactivePrompt;
    const origConnected = server.geminiSession.getConnected;
    const origGetActivity = server.hostClient.getSessionActivity;
    server.geminiSession.getConnected = () => true;
    server.geminiSession.sendProactivePrompt = (text) => {
      alerts.push(text);
      return true;
    };

    // Host reports session as busy when probed, simulating an agent that temporarily touched idle between tool calls
    server.hostClient.getSessionActivity = async () => ({
      ses_probe_test: 'busy',
    });

    try {
      // 1. Session is busy
      server.checkSessionTransitions([{ id: 'ses_probe_test', title: 'Probed Task', activity: 'busy' }]);
      // 2. Touches idle (e.g. between tool calls or during turn transition)
      server.checkSessionTransitions([{ id: 'ses_probe_test', title: 'Probed Task', activity: 'idle' }]);

      // Wait for settling timer (3000ms + buffer)
      await new Promise((r) => setTimeout(r, 3200));

      // Because host probe detected the session is live and busy, false finished alert must be cancelled!
      assert.equal(alerts.length, 0, 'Must cancel finished alert when live host probe reveals session is busy');
    } finally {
      server.geminiSession.sendProactivePrompt = origSendProactivePrompt;
      server.geminiSession.getConnected = origConnected;
      server.hostClient.getSessionActivity = origGetActivity;
    }
  });
});
