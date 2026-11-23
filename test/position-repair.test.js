/**
 * Position repair: the only automatic recovery, and it moves no boundary.
 *
 * A window can lose a scope write and its repair read, or lose only the
 * acknowledgement of a write the service applied — including a narrowing. The
 * earlier recovery re-sent the window's cached boundary as a scope write, so a
 * window whose cache was wider than what the service enforced widened access
 * the person had already given up.
 *
 * The repair here is `position`: it names no boundary, no intent and no
 * authorization, and the service answers with the boundary, epoch and ordered
 * intent it already enforces. These cases pin both halves:
 *
 *  - the service moves only the position, never the scope, and never replays a
 *    refused choice;
 *  - the window adopts the service's own boundary after a lost
 *    acknowledgement, so an applied narrowing survives;
 *  - unavailable or incompatible repair evidence fails closed, with no scope
 *    write and no replayed open;
 *  - a newer human choice wins whichever of the two answers arrives first.
 *
 * Synthetic data only: fake host, fake provider, fake devices. The last case
 * checks the shipped bundles against the committed Git blobs, which is a local
 * identity check and not a signature.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPanelBundle } from './helpers/load-panel.js';
import {
  bootService,
  fakeProvider,
  makeCapture,
  makeMicHandle,
  makePlayback,
  makeView,
  sessionEvent,
  tick,
} from './helpers/inprocess.js';

const { CallSession, PanelApi } = await loadPanelBundle();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = '/workspace/code/demo';
const SESSION = { id: 's-repair-a', title: 'alpha-notes' };
const NEIGHBOUR = { id: 's-repair-b', title: 'beta-notes' };

const settle = (turns = 8) => tick(turns);

async function waitFor(description, predicate, turns = 800) {
  for (let turn = 0; turn < turns; turn += 1) {
    if (predicate()) return;
    await tick(1);
  }
  throw new Error(`timed out waiting for ${description}`);
}

function ownContext(service, panelId) {
  return service.server.byOwner.get(panelId) ?? null;
}

function sessionEventRequest(service, type, options) {
  return service.request({
    method: 'POST',
    path: '/session-events',
    body: sessionEvent(type, options),
  });
}

const sessionScope = (id) => ({ mode: 'session', sessionId: id, directory: PROJECT });
const projectScope = () => ({ mode: 'project', sessionId: null, directory: PROJECT });
const workspaceScope = () => ({ mode: 'workspace', sessionId: null, directory: PROJECT });

/**
 * A transport that can lose a reply, lose a record, or answer as an older
 * service would. The base transport is the real service, so every case that is
 * not scripted is the shipped behaviour.
 */
function scripted(base) {
  const state = {
    scopeCalls: [],
    positionCalls: [],
    scopePlan: [],
    positionPlan: [],
    statusPlan: [],
    /** Drop the service's own `scope` downlink record. */
    dropScopeEvents: false,
  };
  const transport = async (call) => {
    if (call.method === 'GET' && call.path === '/audio/events') {
      const answer = await base(call);
      if (!state.dropScopeEvents) return answer;
      try {
        const batch = JSON.parse(answer.body);
        if (batch.events?.some((event) => event.type === 'scope')) {
          batch.events = batch.events.filter((event) => event.type !== 'scope');
          answer.body = JSON.stringify(batch);
        }
      } catch {
        // A body this test cannot read is left as the service sent it.
      }
      return answer;
    }
    if (call.method === 'POST' && call.path === '/control') {
      let body = {};
      try {
        body = JSON.parse(call.body ?? '{}');
      } catch {
        body = {};
      }
      if (body.action === 'scope') {
        const entry = {
          scope: body.payload?.scope ?? null,
          intent: body.payload?.intent,
          navRevision: body.payload?.navRevision,
          callId: body.payload?.callId,
        };
        state.scopeCalls.push(entry);
        const step = state.scopePlan.shift();
        if (step) return step({ call, entry, forward: () => base(call) });
        return base(call);
      }
      if (body.action === 'position') {
        const entry = {
          keys: Object.keys(body.payload ?? {}).sort(),
          navRevision: body.payload?.navRevision,
          callId: body.payload?.callId,
        };
        state.positionCalls.push(entry);
        const step = state.positionPlan.shift();
        if (step) return step({ call, entry, forward: () => base(call) });
        return base(call);
      }
    }
    if (call.method === 'GET' && call.path === '/status') {
      const step = state.statusPlan.shift();
      if (step) return step({ call, forward: () => base(call) });
      return base(call);
    }
    return base(call);
  };
  return { transport, state };
}

/** One live call in a window, over the real service. */
async function bootPanel(t, { panelId, session = SESSION, roster = [] }) {
  const provider = fakeProvider();
  const service = await bootService({ createProvider: () => provider });
  for (const entry of roster) {
    await sessionEventRequest(service, 'session-created', {
      sessionId: entry.id,
      projectDirectory: PROJECT,
      content: { type: 'session-created', sessionTitle: entry.title },
    });
  }

  const wire = scripted(service.transport({}));
  const view = makeView();
  const opens = [];
  const others = [];
  const panel = new CallSession({
    api: new PanelApi(wire.transport),
    view,
    openMicrophone: async () => makeMicHandle().handle,
    storage: { get: async () => undefined, set: async () => {} },
    openSession: async (id) => {
      opens.push(id);
    },
    createCaptureContext: () => makeCapture(48_000).context,
    createPlaybackContext: () => makePlayback().context,
    panelId,
    pollTimeoutMs: 1,
    pollBackoffMs: 1,
    statusIntervalMs: 3_600_000,
    retryDelaysMs: [2_000],
    interruptRetryMs: 1,
  });
  others.push(panel);
  t.after(async () => {
    for (const entry of others) {
      try {
        entry.dispose();
      } catch {
        // already gone
      }
    }
    await service.server.stop();
  });

  await panel.start({ directory: PROJECT, sessionId: session.id, sessionTitle: session.title });
  await settle(10);
  await panel.connect();
  await settle(14);
  return { service, panel, view, panelId, wire, provider, opens };
}

const CONTROL = (service, panelId, body) =>
  service.request({
    method: 'POST',
    path: '/control',
    query: { panel: panelId },
    body: { v: 2, ...body },
  });

const ATTACH_CAPABILITIES = {
  scopeConfirmation: 'scope-confirmation.v1',
  toolSettlement: 'tool-settlement.v1',
  positionRepair: 'position-repair.v2',
  safeSpeechStop: 'safe-speech-stop.v7',
};

describe('the service repairs a position and nothing else', () => {
  test('position raises the revision and answers with the boundary already enforced', async () => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    try {
      const attach = await CONTROL(service, 'p-position-protocol', {
        action: 'attach-confirmed',
        payload: {
          panelId: 'p-position-protocol',
          appVersion: '2.1.0',
          directory: PROJECT,
          scope: sessionScope(SESSION.id),
          ...ATTACH_CAPABILITIES,
        },
      });
      assert.equal(attach.status, 200);
      const ctx = ownContext(service, 'p-position-protocol');
      const before = {
        scope: ctx.scope,
        scopeEpoch: ctx.scopeEpoch,
        scopeIntent: ctx.scopeIntent,
      };

      const reply = await CONTROL(service, 'p-position-protocol', {
        action: 'position',
        payload: { navRevision: 5 },
      });
      assert.equal(reply.status, 200);
      assert.equal(reply.body.action, 'position');
      assert.deepEqual(reply.body.scope, before.scope, 'the boundary is the service one');
      assert.equal(reply.body.scopeEpoch, before.scopeEpoch, 'the reach epoch did not move');
      assert.equal(reply.body.scopeIntent, before.scopeIntent, 'no intent was overwritten');
      assert.equal(reply.body.navRevision, 5, 'the position was raised');
      assert.deepEqual(ctx.scope, before.scope, 'the enforced boundary is untouched');
      assert.equal(ctx.scopeEpoch, before.scopeEpoch);

      const positions = service.requests.filter((request) => request.body?.action === 'position');
      assert.equal(positions.length, 1);
      assert.deepEqual(
        Object.keys(positions[0].body.payload).sort(),
        ['navRevision'],
        'the request carries no boundary, no intent and no call id here',
      );
    } finally {
      await service.server.stop();
    }
  });

  test('position never lowers the revision and refuses what is not a position', async () => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    try {
      const attach = await CONTROL(service, 'p-position-limits', {
        action: 'attach-confirmed',
        payload: {
          panelId: 'p-position-limits',
          appVersion: '2.1.0',
          directory: PROJECT,
          scope: workspaceScope(),
          ...ATTACH_CAPABILITIES,
        },
      });
      assert.equal(attach.status, 200);

      const raised = await CONTROL(service, 'p-position-limits', {
        action: 'position',
        payload: { navRevision: 9 },
      });
      assert.equal(raised.body.navRevision, 9);

      const lowered = await CONTROL(service, 'p-position-limits', {
        action: 'position',
        payload: { navRevision: 2 },
      });
      assert.equal(lowered.status, 200);
      assert.equal(lowered.body.navRevision, 9, 'a late repair cannot make a newer decision stale');

      for (const navRevision of [-1, 1.5, '7', null, undefined]) {
        const bad = await CONTROL(service, 'p-position-limits', { action: 'position', payload: { navRevision } });
        assert.equal(bad.status, 400, `navRevision ${String(navRevision)} is refused`);
        assert.equal(bad.body.code, 'BAD_REQUEST');
        assert.equal(bad.body.field, 'navRevision');
      }
      assert.equal(ownContext(service, 'p-position-limits').navRevision, 9, 'a refusal moved nothing');

      const stranger = await CONTROL(service, 'p-position-limits', {
        action: 'position',
        payload: { navRevision: 4 },
      });
      assert.equal(stranger.status, 200);
    } finally {
      await service.server.stop();
    }
  });

  test('a scope write that lands after a repair cannot lower the position', async () => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    try {
      const attach = await CONTROL(service, 'p-position-high-water', {
        action: 'attach-confirmed',
        payload: {
          panelId: 'p-position-high-water',
          appVersion: '2.1.0',
          directory: PROJECT,
          scope: sessionScope(SESSION.id),
          ...ATTACH_CAPABILITIES,
        },
      });
      assert.equal(attach.status, 200);
      const raised = await CONTROL(service, 'p-position-high-water', {
        action: 'position',
        payload: { navRevision: 5 },
      });
      assert.equal(raised.body.navRevision, 5);

      // A delayed write from before the repair passes the intent ordering and
      // applies its boundary; its older position must not roll the call back.
      const delayed = await CONTROL(service, 'p-position-high-water', {
        action: 'scope',
        payload: { scope: sessionScope(SESSION.id), intent: 1, navRevision: 2 },
      });
      assert.equal(delayed.status, 200);
      assert.equal(delayed.body.navRevision, 5, 'the accepted write did not lower the position');
      assert.equal(ownContext(service, 'p-position-high-water').navRevision, 5);

      // A later decision still moves it forward.
      const moved = await CONTROL(service, 'p-position-high-water', {
        action: 'scope',
        payload: { scope: workspaceScope(), intent: 2, navRevision: 9 },
      });
      assert.equal(moved.body.navRevision, 9);
      assert.equal(ownContext(service, 'p-position-high-water').scope.mode, 'workspace');
    } finally {
      await service.server.stop();
    }
  });

  test('a position from a replaced call is refused, not applied to the replacement', async () => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    try {
      await CONTROL(service, 'p-position-call', {
        action: 'attach-confirmed',
        payload: {
          panelId: 'p-position-call',
          appVersion: '2.1.0',
          directory: PROJECT,
          scope: sessionScope(SESSION.id),
          ...ATTACH_CAPABILITIES,
        },
      });
      const connected = await CONTROL(service, 'p-position-call', {
        action: 'connect-confirmed',
        payload: {
          directory: PROJECT,
          scope: sessionScope(SESSION.id),
          ...ATTACH_CAPABILITIES,
        },
      });
      assert.equal(connected.status, 200);
      const callId = connected.body.call.callId;
      assert.equal(typeof callId, 'string');

      const current = await CONTROL(service, 'p-position-call', {
        action: 'position',
        payload: { navRevision: 6, callId },
      });
      assert.equal(current.status, 200);
      assert.equal(current.body.callId, callId);
      assert.equal(current.body.navRevision, 6);

      const stale = await CONTROL(service, 'p-position-call', {
        action: 'position',
        payload: { navRevision: 11, callId: 'call-that-ended' },
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, 'NO_CALL');
      assert.equal(
        ownContext(service, 'p-position-call').navRevision,
        6,
        'a late repair did not restamp the replacement',
      );

      const noCall = await CONTROL(service, 'p-position-call', {
        action: 'position',
        payload: { navRevision: 3 },
      });
      // The window still holds a call, so a position with no binding applies to
      // it only because the caller is that window. An unknown window has none.
      assert.equal(noCall.status, 200);
      const unattached = await service.request({
        method: 'POST',
        path: '/control',
        query: { panel: 'p-no-window' },
        body: { v: 2, action: 'position', payload: { navRevision: 1 } },
      });
      assert.equal(unattached.status, 409);
      assert.equal(unattached.body.code, 'NO_CALL');
    } finally {
      await service.server.stop();
    }
  });
});

describe('a lost write or lost acknowledgement is repaired without a boundary', () => {
  test('a lost navigation write plus a lost read ends in a position repair, not a scope replay', async (t) => {
    const { service, panel, view, panelId, wire, provider, opens } = await bootPanel(t, {
      panelId: 'p-lost-write',
      roster: [SESSION, NEIGHBOUR],
    });

    // The navigation write never reaches the service; its repair read is lost.
    wire.state.scopePlan.push(async () => {
      throw new Error('the navigation write never reached the service');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its repair read was lost');
    });
    await panel.applyHostContext({
      directory: PROJECT,
      sessionId: NEIGHBOUR.id,
      sessionTitle: NEIGHBOUR.title,
    });
    await settle(24);
    assert.deepEqual(ownContext(service, panelId).scope, sessionScope(SESSION.id));

    // Every later boundary choice is refused outright.
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await panel.setScopeMode('project');
    await settle(40);

    const ctx = ownContext(service, panelId);
    assert.deepEqual(ctx.scope, sessionScope(SESSION.id), 'no boundary moved');
    assert.equal(view.scope.mode, 'session', 'the window paints the service boundary');
    assert.equal(panel.navRevision, ctx.navRevision, 'the service learned the position');
    assert.equal(
      panel.scopeDoubtIntent !== null,
      true,
      'the repair moves the position but cannot prove the unknown write will not land',
    );
    assert.equal(wire.state.positionCalls.length, 1, 'exactly one repair');
    assert.deepEqual(
      wire.state.positionCalls[0].keys.filter((key) => key !== 'callId'),
      ['navRevision'],
      'the repair names a position and nothing else',
    );
    // No scope write after the refusal replayed a cached boundary.
    assert.equal(wire.state.scopeCalls.length, 2, 'the refused choice was never re-sent');

    provider.emit('toolCall', {
      callId: 'show-after-lost-write',
      name: 'show',
      args: { session: NEIGHBOUR.title },
    });
    await waitFor('the refused out-of-scope show', () =>
      provider.toolResults.some((result) => result.callId === 'show-after-lost-write'),
    );
    const answer = provider.toolResults.find(
      (result) => result.callId === 'show-after-lost-write',
    );
    assert.equal(answer.output.ok, false, 'a session outside the enforced scope is not opened');
    assert.deepEqual(opens, [], 'nothing was opened outside the boundary');
  });

  test('a narrowing whose reply and record were lost survives the repair', async (t) => {
    const { service, panel, view, panelId, wire } = await bootPanel(t, {
      panelId: 'p-lost-ack',
      roster: [SESSION, NEIGHBOUR],
    });

    await panel.setScopeMode('workspace');
    await settle(16);
    assert.deepEqual(ownContext(service, panelId).scope, workspaceScope(), 'confirmed wide');

    // The narrowing is applied, but its reply, its broadcast and its repair
    // read are all lost: the window still holds the wider boundary.
    const narrowingIndex = wire.state.scopeCalls.length;
    wire.state.dropScopeEvents = true;
    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      throw new Error('the reply was lost after the service applied it');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('the repair read was lost too');
    });
    await panel.setScopeMode('session');
    await settle(28);
    assert.deepEqual(ownContext(service, panelId).scope, sessionScope(SESSION.id), 'the service narrowed');
    assert.equal(view.scope.mode, 'workspace', 'the window still believes it is wide');
    assert.equal(view.pendingUnconfirmed, true, 'and says the boundary is not guaranteed');

    // Any later choice is definitely refused.
    wire.state.dropScopeEvents = false;
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await panel.setScopeMode('session');
    await settle(40);

    const ctx = ownContext(service, panelId);
    assert.deepEqual(
      ctx.scope,
      sessionScope(SESSION.id),
      'the repair must not re-widen access the person narrowed away from',
    );
    assert.deepEqual(view.scope, sessionScope(SESSION.id), 'the window adopts the service boundary');
    assert.equal(view.pendingUnconfirmed, false);
    assert.equal(wire.state.positionCalls.length, 1);
    assert.deepEqual(
      wire.state.positionCalls[0].keys.filter((key) => key !== 'callId'),
      ['navRevision'],
    );
    const afterNarrowing = wire.state.scopeCalls.slice(narrowingIndex);
    assert.deepEqual(
      afterNarrowing.map((entry) => entry.scope.mode),
      ['session', 'session'],
      'the narrowing and the refused choice, and no replay of the wide boundary',
    );
    assert.equal(
      afterNarrowing.some((entry) => entry.scope.mode === 'workspace'),
      false,
      'no write after the narrowing named the wider boundary',
    );
  });
});

describe('the repaired call stays usable and keeps the neighbour out', () => {
  test('a neighbour read is refused with no title or content, and one fresh show runs once', async (t) => {
    const { service, panel, panelId, wire, provider, opens } = await bootPanel(t, {
      panelId: 'p-repair-usable',
      roster: [SESSION, NEIGHBOUR],
    });

    await panel.setScopeMode('project');
    await settle(16);
    // An applied narrowing whose acknowledgement is lost, then a refusal.
    const beforeNarrowing = wire.state.scopeCalls.length;
    wire.state.dropScopeEvents = true;
    wire.state.scopePlan.push(async ({ forward }) => {
      await forward();
      throw new Error('the reply was lost after the service applied it');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('the repair read was lost too');
    });
    await panel.setScopeMode('session');
    await settle(28);
    wire.state.dropScopeEvents = false;
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await panel.setScopeMode('session');
    await settle(40);
    assert.deepEqual(ownContext(service, panelId).scope, sessionScope(SESSION.id));
    assert.equal(wire.state.positionCalls.length, 1);

    const readsBefore = service.hostCalls.filter((call) => call.name === 'sessions.lastReply').length;
    provider.emit('toolCall', {
      callId: 'read-neighbour-after-repair',
      name: 'read_reply',
      args: { session: NEIGHBOUR.title },
    });
    await waitFor('the refused neighbour read', () =>
      provider.toolResults.some((result) => result.callId === 'read-neighbour-after-repair'),
    );
    const refusedRead = provider.toolResults.find(
      (result) => result.callId === 'read-neighbour-after-repair',
    );
    assert.match(JSON.stringify(refusedRead.output), /cannot find a session called/i);
    // The model named the session it asked for, so the refusal may repeat that
    // request. What must not appear is anything the service knows about the
    // neighbour: its reply, its content, or any read of it.
    assert.doesNotMatch(JSON.stringify(refusedRead.output), /All nine tools ran/);
    assert.doesNotMatch(JSON.stringify(refusedRead.output), /\/workspace\/code/);
    assert.equal(
      service.hostCalls.filter((call) => call.name === 'sessions.lastReply').length,
      readsBefore,
      'the neighbour read reached no host',
    );

    provider.emit('toolCall', {
      callId: 'show-own-after-repair',
      name: 'show',
      args: { session: SESSION.title },
    });
    await waitFor('the authorized show', () =>
      provider.toolResults.some((result) => result.callId === 'show-own-after-repair'),
    );
    const shown = provider.toolResults.find((result) => result.callId === 'show-own-after-repair');
    assert.equal(shown.output.ok, true);
    assert.match(shown.output.say, new RegExp(`Moved to "${SESSION.title}"`));
    assert.deepEqual(opens, [SESSION.id], 'the show opened exactly once');
  });
});

describe('a newer human choice wins in either delivery order', () => {
  test('a repair reply that arrives before a newer choice does not outrank it', async (t) => {
    const { service, panel, view, panelId, wire } = await bootPanel(t, {
      panelId: 'p-order-repair-first',
      roster: [SESSION, NEIGHBOUR],
    });

    // Lose the first navigation, then reach the refusal path with the repair
    // parked so a newer choice can land first.
    wire.state.scopePlan.push(async () => {
      throw new Error('the navigation write never reached the service');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its repair read was lost');
    });
    await panel.applyHostContext({
      directory: PROJECT,
      sessionId: NEIGHBOUR.id,
      sessionTitle: NEIGHBOUR.title,
    });
    await settle(24);

    let releaseRepair;
    const repairHeld = new Promise((resolve) => {
      releaseRepair = resolve;
    });
    wire.state.positionPlan.push(async ({ forward }) => {
      await repairHeld;
      return forward();
    });
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    const refused = panel.setScopeMode('project');
    t.after(() => releaseRepair());
    await waitFor('the parked repair', () => wire.state.positionCalls.length === 1);

    // The person chooses a different boundary while the repair is parked.
    await panel.setScopeMode('workspace');
    await settle(16);
    assert.deepEqual(ownContext(service, panelId).scope, workspaceScope());

    releaseRepair();
    await refused;
    await settle(20);
    assert.deepEqual(ownContext(service, panelId).scope, workspaceScope(), 'the newer choice stands');
    assert.deepEqual(view.scope, workspaceScope(), 'and the window still paints it');
    assert.equal(wire.state.positionCalls.length, 1);
  });

  test('a repair that starts after a newer choice adopts that choice’s boundary', async (t) => {
    const { service, panel, view, panelId, wire } = await bootPanel(t, {
      panelId: 'p-order-choice-first',
      roster: [SESSION, NEIGHBOUR],
    });

    wire.state.scopePlan.push(async () => {
      throw new Error('the navigation write never reached the service');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its repair read was lost');
    });
    await panel.applyHostContext({
      directory: PROJECT,
      sessionId: NEIGHBOUR.id,
      sessionTitle: NEIGHBOUR.title,
    });
    await settle(24);

    // The newer choice lands first and is confirmed.
    await panel.setScopeMode('project');
    await settle(16);
    assert.deepEqual(ownContext(service, panelId).scope, projectScope());

    // A later, different choice is refused; the repair that follows must answer
    // with project, and the window must not fall back to the boundary it cached
    // earlier.
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await panel.setScopeMode('workspace');
    await settle(40);

    assert.deepEqual(ownContext(service, panelId).scope, projectScope());
    assert.deepEqual(view.scope, projectScope(), 'the repair paints the service boundary');
    assert.equal(wire.state.positionCalls.length, 1);
  });

  test('a lost write that lands after the repair is fenced by the next explicit choice', async (t) => {
    const { service, panel, view, panelId, wire, provider, opens } = await bootPanel(t, {
      panelId: 'p-late-fence',
      roster: [SESSION, NEIGHBOUR],
    });

    // The widening is captured before it reaches the service; the panel is told
    // it failed and its read fails too, so its fate is unknown.
    let late = null;
    wire.state.scopePlan.push(async ({ entry }) => {
      late = entry;
      throw new Error('the request is stuck on the wire');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its repair read was lost');
    });
    void panel.setScopeMode('workspace');
    await settle(24);
    assert.equal(late.intent, 1);

    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await panel.setScopeMode('project');
    await settle(40);

    assert.equal(wire.state.positionCalls.length, 1);
    assert.notEqual(
      panel.scopeDoubtIntent,
      null,
      'a position reply does not prove the unknown write will not land',
    );
    assert.equal(view.pendingUnconfirmed, true);

    // The person's next choice is sent while the doubt is open. It must be a
    // write even though it names the boundary already on screen, because it is
    // how the older pending write is overruled.
    const beforeChoice = wire.state.scopeCalls.length;
    await panel.setScopeMode('session');
    await settle(16);
    assert.equal(
      wire.state.scopeCalls.length,
      beforeChoice + 1,
      'the same-value choice was sent, not dropped',
    );
    assert.equal(panel.scopeDoubtIntent, null, 'the newer intent covers the doubt');

    // The delayed write now reaches the service and is answered as stale.
    const delivered = await CONTROL(service, panelId, {
      action: 'scope',
      payload: { scope: late.scope, intent: late.intent, navRevision: late.navRevision },
    });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.body.scopeIntent, panel.scopeSeq, 'the older intent did not apply');
    const ctx = ownContext(service, panelId);
    assert.deepEqual(ctx.scope, sessionScope(SESSION.id), 'the delayed write did not widen');
    assert.equal(ctx.navRevision, panel.navRevision, 'the delayed write did not lower the position');

    provider.emit('toolCall', {
      callId: 'show-after-late-fence',
      name: 'show',
      args: { session: SESSION.title },
    });
    await waitFor('the authorized show', () =>
      provider.toolResults.some((result) => result.callId === 'show-after-late-fence'),
    );
    const shown = provider.toolResults.find(
      (result) => result.callId === 'show-after-late-fence',
    );
    assert.equal(shown.output.ok, true);
    assert.deepEqual(opens, [SESSION.id]);
  });

  test('a lost write that lands before the next choice is still superseded by it', async (t) => {
    const { service, panel, view, panelId, wire, provider, opens } = await bootPanel(t, {
      panelId: 'p-late-first',
      roster: [SESSION, NEIGHBOUR],
    });

    let late = null;
    wire.state.scopePlan.push(async ({ entry }) => {
      late = entry;
      throw new Error('the request is stuck on the wire');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its repair read was lost');
    });
    void panel.setScopeMode('workspace');
    await settle(24);

    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await panel.setScopeMode('project');
    await settle(40);
    assert.notEqual(panel.scopeDoubtIntent, null);

    // The delayed write lands first and applies: it is the newest intent the
    // service has seen. It also proves what it is, so the doubt can clear.
    await CONTROL(service, panelId, {
      action: 'scope',
      payload: { scope: late.scope, intent: late.intent, navRevision: late.navRevision },
    });
    const applied = ownContext(service, panelId);
    assert.deepEqual(applied.scope, workspaceScope());
    assert.equal(applied.navRevision, panel.navRevision, 'the repaired position is not lowered');
    await settle(24);
    assert.deepEqual(view.scope, workspaceScope(), 'the window adopts what the service now enforces');
    assert.equal(view.pendingUnconfirmed, false);

    // The person's next explicit choice still wins, whichever order it lands in.
    await panel.setScopeMode('session');
    await settle(20);
    assert.deepEqual(
      ownContext(service, panelId).scope,
      sessionScope(SESSION.id),
      'the newer explicit choice narrowed after the late write',
    );

    provider.emit('toolCall', {
      callId: 'show-after-late-first',
      name: 'show',
      args: { session: SESSION.title },
    });
    await waitFor('the authorized show', () =>
      provider.toolResults.some((result) => result.callId === 'show-after-late-first'),
    );
    const shown = provider.toolResults.find(
      (result) => result.callId === 'show-after-late-first',
    );
    assert.equal(shown.output.ok, true);
    assert.deepEqual(opens, [SESSION.id]);
  });
});

describe('a position reply cannot outlive the call that asked', () => {
  test('a redial while the repair is parked starts clean and drops the old reply', async (t) => {
    const { service, panel, view, panelId, wire } = await bootPanel(t, {
      panelId: 'p-redial-position',
      roster: [NEIGHBOUR],
    });

    const oldCallId = ownContext(service, panelId).call.callId;
    assert.ok(oldCallId, 'the first call exists');

    // An unknown write leaves the bar saying the boundary is not guaranteed.
    wire.state.scopePlan.push(async () => {
      throw new Error('the choice never reached the service');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its read was lost too');
    });
    await panel.setScopeMode('workspace');
    await settle(24);
    assert.equal(view.pendingUnconfirmed, true, 'the bar is truthful while the boundary is unknown');

    // The next write is refused, and its position repair is parked before the
    // request reaches the service. The doubt from the earlier write remains.
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    let releasePosition;
    const held = new Promise((resolve) => {
      releasePosition = resolve;
    });
    // The abandoned request is really sent to the service after the redial, so
    // its own call-identity refusal is exercised on the exact bytes the window
    // gave up. The window is then answered with a synthetic 200 that would
    // otherwise be admissible: it names the call that ends, and it claims a
    // broad boundary and a covering intent. Only the window's own staleness
    // guards can stop it from repainting the redial.
    let forwarded = null;
    wire.state.positionPlan.push(async ({ entry, forward }) => {
      await held;
      forwarded = await forward();
      return {
        status: 200,
        body: JSON.stringify({
          ok: true,
          v: 2,
          action: 'position',
          scope: workspaceScope(),
          scopeEpoch: 999,
          scopeIntent: 999,
          navRevision: entry.navRevision,
          callId: entry.callId,
        }),
      };
    });
    const pending = panel.setScopeMode('project');
    await waitFor('the parked position repair', () => wire.state.positionCalls.length === 1);
    assert.equal(view.pendingUnconfirmed, true, 'the earlier doubt is still on the bar');
    assert.equal(wire.state.positionCalls[0].callId, oldCallId, 'the repair names the live call');

    // Hang up and redial while the old repair is still in flight.
    await panel.disconnect();
    await settle(8);
    await panel.connect();
    await settle(12);
    const newCallId = ownContext(service, panelId).call.callId;
    assert.ok(newCallId, 'the redial created a call');
    assert.notEqual(newCallId, oldCallId, 'the redial created a different call');
    const newNavRevision = ownContext(service, panelId).navRevision;
    assert.equal(view.pendingUnconfirmed, false, 'the doubt belonged to the call that ended');
    assert.deepEqual(view.scope, sessionScope(SESSION.id), 'the new call starts on its own session');

    // The parked reply arrives after the redial. It describes the call that
    // ended, so neither the boundary nor the doubt may move. Lose the status
    // read that follows the repair, so it cannot mask an adoption: the bar
    // shows exactly what the repair reply did.
    wire.state.statusPlan.push(async () => {
      throw new Error('the post-redial read is lost');
    });
    releasePosition();
    await pending;
    await settle(20);

    assert.equal(ownContext(service, panelId).call.callId, newCallId, 'the new call survived');
    assert.deepEqual(view.scope, sessionScope(SESSION.id), 'the old reply did not repaint the new call');
    assert.equal(view.pendingUnconfirmed, false, 'the old reply did not resurrect doubt');
    assert.equal(wire.state.positionCalls.length, 1, 'the window sent no extra repair');

    // The abandoned request itself reached the service after the redial and
    // was refused by call identity, so a reordered network cannot restamp the
    // replacement even when the window is also sent a plausible snapshot.
    assert.ok(forwarded, 'the abandoned request reached the service');
    assert.equal(forwarded.status, 409, forwarded.body);
    const refused = JSON.parse(forwarded.body);
    assert.equal(refused.code, 'NO_CALL', 'the service refused the replaced call');
    const late = service.requests
      .filter((request) => request.body?.action === 'position')
      .at(-1);
    assert.equal(late.body.payload.callId, oldCallId, 'it still named the call that ended');
    assert.equal(late.status, 409, 'that one request is the refused one');
    assert.equal(ownContext(service, panelId).call.callId, newCallId);
    assert.equal(
      ownContext(service, panelId).navRevision,
      newNavRevision,
      'the old request did not restamp the new call',
    );
  });
});

describe('unavailable or incompatible repair evidence fails closed', () => {
  test('an unreachable repair sends no scope and keeps the boundary unconfirmed', async (t) => {
    const { service, panel, view, panelId, wire } = await bootPanel(t, {
      panelId: 'p-repair-unavailable',
      roster: [SESSION, NEIGHBOUR],
    });

    wire.state.scopePlan.push(async () => {
      throw new Error('the navigation write never reached the service');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its repair read was lost');
    });
    await panel.applyHostContext({
      directory: PROJECT,
      sessionId: NEIGHBOUR.id,
      sessionTitle: NEIGHBOUR.title,
    });
    await settle(24);

    wire.state.positionPlan.push(async () => {
      throw new Error('the repair request itself was lost');
    });
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await panel.setScopeMode('project');
    await settle(40);

    const ctx = ownContext(service, panelId);
    assert.deepEqual(ctx.scope, sessionScope(SESSION.id), 'no boundary moved');
    assert.equal(wire.state.positionCalls.length, 1, 'one repair was attempted');
    assert.equal(wire.state.scopeCalls.length, 2, 'and no scope write replayed a choice');
    assert.equal(view.pendingUnconfirmed, true, 'the boundary is still not guaranteed');
    assert.equal(panel.scopeDoubtIntent !== null, true, 'the doubt is kept');
  });

  test('a service that does not know the repair action fails closed', async (t) => {
    const { service, panel, view, panelId, wire } = await bootPanel(t, {
      panelId: 'p-repair-incompatible',
      roster: [SESSION, NEIGHBOUR],
    });

    wire.state.scopePlan.push(async () => {
      throw new Error('the navigation write never reached the service');
    });
    wire.state.statusPlan.push(async () => {
      throw new Error('its repair read was lost');
    });
    await panel.applyHostContext({
      directory: PROJECT,
      sessionId: NEIGHBOUR.id,
      sessionTitle: NEIGHBOUR.title,
    });
    await settle(24);

    // An older service answers the unknown action with a plain 400.
    wire.state.positionPlan.push(async () => ({
      status: 400,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'unknown action',
        retryable: false,
      }),
    }));
    wire.state.scopePlan.push(async () => ({
      status: 409,
      body: JSON.stringify({
        ok: false,
        v: 2,
        code: 'BAD_REQUEST',
        message: 'the scope change was refused for this call',
        retryable: false,
      }),
    }));
    await panel.setScopeMode('project');
    await settle(40);

    assert.deepEqual(ownContext(service, panelId).scope, sessionScope(SESSION.id));
    assert.equal(wire.state.scopeCalls.length, 2, 'no fallback scope write');
    assert.equal(view.scope.mode, 'session', 'the window paints only the confirmed boundary');
    assert.equal(view.pendingUnconfirmed, true);
  });

  test('a service without the repair revision is refused before attach and before any key', async (t) => {
    const service = await bootService({ createProvider: () => fakeProvider() });
    const requestsBefore = service.requests.length;
    const base = service.transport({});
    const seen = [];
    const transport = async (call) => {
      seen.push(call.path);
      const answer = await base(call);
      if (call.method === 'GET' && call.path === '/health') {
        const body = JSON.parse(answer.body);
        delete body.positionRepair;
        answer.body = JSON.stringify(body);
      }
      return answer;
    };
    const view = makeView();
    const panel = new CallSession({
      api: new PanelApi(transport),
      view,
      openMicrophone: async () => makeMicHandle().handle,
      storage: { get: async () => undefined, set: async () => {} },
      openSession: async () => {},
      createCaptureContext: () => makeCapture(48_000).context,
      createPlaybackContext: () => makePlayback().context,
      panelId: 'p-no-repair-capability',
      pollTimeoutMs: 1,
      pollBackoffMs: 1,
      statusIntervalMs: 3_600_000,
      retryDelaysMs: [2_000],
      interruptRetryMs: 1,
    });
    t.after(async () => {
      panel.dispose();
      await service.server.stop();
    });

    await panel.start({ directory: PROJECT, sessionId: SESSION.id, sessionTitle: SESSION.title });
    await settle(16);

    assert.equal(service.server.byOwner.get('p-no-repair-capability') ?? null, null, 'nothing attached');
    const since = service.requests.slice(requestsBefore);
    assert.equal(
      since.some((request) => request.body?.action === 'attach-confirmed'),
      false,
      'the handshake was not sent',
    );
    assert.equal(
      since.some((request) => request.path === '/control' && request.body?.action === 'config'),
      false,
      'no key was uploaded',
    );
    assert.equal(
      since.some((request) => request.path === '/status'),
      false,
      'no context was adopted',
    );
    assert.equal(view.scope, null, 'no boundary is painted as confirmed');
    assert.ok(seen.includes('/health'));
  });
});

describe('the shipped bundles come from the committed source', () => {
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'buffer' });
  const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

  for (const relativePath of ['panel/main.js', 'panel/index.html', 'service/main.js']) {
    test(`${relativePath} matches its committed Git blob byte for byte`, () => {
      const onDisk = fs.readFileSync(path.join(ROOT, relativePath));
      const committed = git('show', `HEAD:${relativePath}`);
      assert.equal(
        onDisk.length,
        committed.length,
        `${relativePath} length differs from HEAD; rebuild and commit before verifying`,
      );
      assert.equal(sha256(onDisk), sha256(committed), `${relativePath} differs from HEAD`);
      const objectId = execFileSync('git', ['hash-object', relativePath], {
        cwd: ROOT,
        encoding: 'utf8',
      }).trim();
      const headId = execFileSync('git', ['rev-parse', `HEAD:${relativePath}`], {
        cwd: ROOT,
        encoding: 'utf8',
      }).trim();
      assert.equal(objectId, headId, `${relativePath} content hash differs from HEAD`);
    });
  }

  test('the version reported by the bundles is the one package.json states', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(version, '2.1.0');
    const panel = fs.readFileSync(path.join(ROOT, 'panel/main.js'), 'utf8');
    const service = fs.readFileSync(path.join(ROOT, 'service/main.js'), 'utf8');
    assert.ok(panel.includes(version), 'the panel bundle carries the package version');
    assert.ok(service.includes('position-repair.v2'), 'the service bundle speaks the repair revision');
  });
});
