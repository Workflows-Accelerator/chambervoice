import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { ChamberVoiceLiveServer, renderLivePage, renderWebManifest } from '../service/main.js';
import { liveSurface } from './helpers/live-surface.js';

describe('PWA & Live Voice Enhancements', () => {
  let server;
  let port;

  before(async () => {
    server = new ChamberVoiceLiveServer({
      port: 0,
      host: '127.0.0.1',
      onAudioChunk: () => {},
      verifyPassword: async (pwd) => pwd === 'secret-host-pass',
      listProjects: async () => [
        { id: 'proj-1', label: 'opencode-config', path: '/workspace/opencode-config' },
        { id: 'proj-2', label: 'cmp', path: '/workspace/clients/PARRIS/cmp' },
      ],
      listTasks: async () => ({
        enabled: true,
        repo: 'test/repo',
        tasks: [{ number: 1, title: 'Fix auth', state: 'open', labels: ['bug'] }],
      }),
      onStartCall: async () => ({ ok: true }),
    });
    port = await server.start();
  });

  after(async () => {
    if (server) await server.stop();
  });

  test('renderWebManifest includes start_url and scope for standalone PWA', () => {
    const manifest = JSON.parse(renderWebManifest());
    assert.equal(manifest.start_url, '/live');
    assert.equal(manifest.scope, '/live');
    assert.equal(manifest.display, 'standalone');
  });

  test('renderLivePage includes project selector, resume control, taskboard link, and close button', () => {
    const html = liveSurface();
    assert.ok(html.includes('projectSelect'), 'HTML should contain project selector');
    assert.ok(html.includes('btnResume'), 'HTML should contain resume call control');
    assert.ok(html.includes('linkTaskboard'), 'HTML should contain taskboard link');
    assert.ok(html.includes('btnCloseWindow'), 'HTML should contain close window button');
  });

  test('POST /live/auth rejects invalid password', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/live/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong-pass' }),
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.ok, false);
  });

  test('POST /live/auth accepts valid password and returns token & projects', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/live/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-host-pass' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(typeof body.token === 'string' && body.token.length > 0);
    assert.equal(body.projects?.length, 2);
  });

  test('POST /live/session/start generates fresh token for authenticated session', async () => {
    const authRes = await fetch(`http://127.0.0.1:${port}/live/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-host-pass' }),
    });
    const authData = await authRes.json();

    const res = await fetch(`http://127.0.0.1:${port}/live/session/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authData.token}`,
      },
      body: JSON.stringify({ projectId: 'proj-1' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.token);
  });

  test('GET /live/tasks returns taskboard items for authenticated client', async () => {
    const authRes = await fetch(`http://127.0.0.1:${port}/live/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'secret-host-pass' }),
    });
    const authData = await authRes.json();

    const res = await fetch(`http://127.0.0.1:${port}/live/tasks`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${authData.token}`,
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.enabled, true);
    assert.equal(body.tasks?.length, 1);
    assert.equal(body.tasks[0].title, 'Fix auth');
  });

  test('renderLivePage defines full-height responsive sheet and taskSheet', () => {
    const html = liveSurface();
    assert.ok(html.includes('taskSheet'), 'HTML should contain taskSheet');
    assert.ok(html.includes('height: 75vh') || html.includes('height: 75dvh'), 'Sheet must have explicit height for full opening');
  });

  test('renderLivePage includes enhanced visual mute state with mic-slash', () => {
    const html = liveSurface();
    assert.ok(html.includes('mic-slash') || html.includes('line-strike'), 'Mute icon must include visual slash/strike element');
    assert.ok(html.includes('muted-active') || html.includes('cbtn.muted'), 'Mute button must have dedicated muted style state');
  });

  test('renderLivePage includes responsive error card with copy button and dismiss action', () => {
    const html = liveSurface();
    assert.ok(html.includes('id="errorCard"'), 'HTML must contain errorCard element');
    assert.ok(html.includes('id="btnCopyError"'), 'HTML must contain copy error button');
    assert.ok(html.includes('id="btnDismissError"'), 'HTML must contain dismiss error button');
    assert.ok(html.includes('.error-card {'), 'CSS must define error-card layout');
    assert.ok(html.includes('.error-card.visible'), 'CSS must define visible state for error-card');
  });
});

describe('ChamberVoice call controls, sheet gestures, and task cards', () => {
  test('control row drops the ghost Stop button and stays centered', () => {
    const html = liveSurface();
    assert.ok(!html.includes('btnStopAudio'), 'Stop button must be removed entirely');
    assert.ok(!html.includes('stopLabel'), 'Stop label must be removed entirely');
    assert.match(html, /\.control-row\s*\{[^}]*justify-content:\s*center/, '.control-row must center its visible children');
  });

  test('renderLivePage includes Reset Conversation and Resume Call controls', () => {
    const html = liveSurface();
    assert.ok(html.includes('id="btnReset"'), 'HTML must contain reset button');
    assert.ok(html.includes('id="btnResume"'), 'HTML must contain resume button');
    assert.ok(html.includes('Reset Conversation'), 'Reset button must be labelled');
    assert.ok(html.includes('Resume Call'), 'Resume button must be labelled');
  });

  test('renderLivePage reset control clears the transcript and reconnects fresh', () => {
    const html = liveSurface();
    assert.ok(html.includes('function resetTranscript'), 'must define resetTranscript');
    assert.ok(html.includes("btnReset.addEventListener"), 'reset button needs a click handler');
    assert.ok(html.includes('setCallControls'), 'controls must switch between active and stopped states');
  });

  test('renderLivePage keeps full-height sheet and adds touch snap gestures', () => {
    const html = liveSurface();
    assert.ok(html.includes('height: 75vh') || html.includes('height: 75dvh'), 'Sheet must keep an explicit default height');
    assert.ok(html.includes('35dvh'), 'must define a compact snap point');
    assert.ok(html.includes('95dvh'), 'must define an expanded snap point');
    // Event names survive minification; the quote style doesn't.
    assert.match(html, /addEventListener\(['"]touchstart['"]/);
    assert.match(html, /addEventListener\(['"]touchmove['"]/);
    assert.match(html, /addEventListener\(['"]touchend['"]/);
  });

  test('renderLivePage styles rich task cards with repo, state, and colored labels', () => {
    const html = liveSurface();
    assert.ok(html.includes('.task-card'), 'task card container must be styled');
    assert.ok(html.includes('.task-repo'), 'repo tag must be styled');
    assert.ok(html.includes('.task-state'), 'state pill must be styled');
    assert.ok(html.includes('.task-label'), 'label chip must be styled');
    assert.ok(html.includes('function taskLabelColor'), 'label colors must be derived client-side');
  });

  test('renderLivePage includes cost telemetry bottom sheet and clickable pill', () => {
    const html = liveSurface();
    assert.ok(html.includes('id="btnCostDetails"'), 'must have clickable cost pill button');
    assert.ok(html.includes('id="costSheet"'), 'must have cost bottom sheet');
    assert.ok(html.includes('id="csTotalCost"'), 'must show total cost in sheet');
    assert.ok(html.includes('id="csAudioInVal"'), 'must show audio in breakdown in sheet');
    assert.ok(html.includes('id="csStandbySaved"'), 'must show standby saved in sheet');
    assert.ok(html.includes('id="callDuration"'), 'must have live call duration timer in header pill');
    assert.ok(html.includes('id="csCallDurationVal"'), 'must show call duration in cost sheet');
    assert.ok(html.includes('function openCostSheet'), 'must define openCostSheet');
    assert.ok(html.includes('function closeCostSheet'), 'must define closeCostSheet');
  });

  test('renderLivePage guards standby state so cold-disconnect does not end call or show error', () => {
    const html = liveSurface();
    assert.ok(html.includes('msg.standby === true'), 'must check msg.standby on status messages');
    // Quote style varies with minification; the comparison itself is the invariant.
    assert.match(
      html,
      /msg\.reason\s*!==\s*['"]Client requested disconnect['"]/,
      'must not treat requested disconnect as error'
    );
  });

  test('renderLivePage integrates tabbed desktop sidebar for Sessions and Tasks without mobile bottom-sheet leak', () => {
    const html = liveSurface();
    assert.ok(html.includes('class="sidebar-tabs"'), 'HTML must declare sidebar-tabs container');
    assert.ok(html.includes('id="tabSessions"'), 'must declare Sessions tab button');
    assert.ok(html.includes('id="tabTasks"'), 'must declare Tasks tab button');
    assert.ok(html.includes('show-tasks-tab'), 'must support switching to tasks tab on desktop');
    assert.ok(html.includes('function showSessionsTab'), 'must define showSessionsTab function');
    assert.ok(html.includes('function showTasksTab'), 'must define showTasksTab function');
    assert.match(html, /\.sheet-handle\s*\{[^}]*display:\s*none\s*!important/, 'must hide mobile sheet handle on desktop');
    assert.match(html, /#sheet\s*\.\s*sheet-grip,\s*#taskSheet\s*\.\s*sheet-grip\s*\{[^}]*display:\s*none\s*!important/, 'must hide mobile sheet grip on desktop');
    assert.match(html, /#sheet\s*\.\s*sheet-close,\s*#taskSheet\s*\.\s*sheet-close\s*\{[^}]*display:\s*none\s*!important/, 'must hide mobile close button on desktop');
    assert.ok(html.includes('.task-list::-webkit-scrollbar'), 'task list must have styled desktop scrollbar');
  });

  test('status pill is hidden on mobile and kept on desktop since the orb visualizes state', () => {
    const html = liveSurface();
    assert.match(html, /\.pill\s*\{[^}]*display:\s*none/, 'Status pill must be hidden on mobile');
    assert.match(html, /@media\s*\(min-width:\s*900px\)[^{]*\{[\s\S]*?\.pill\s*\{[^}]*display:\s*inline-flex/, 'Status pill must be visible on desktop');
  });
});
