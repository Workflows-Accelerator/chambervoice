import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootService, fakeProvider, tick } from './helpers/inprocess.js';
import { makeHost } from './helpers/frame.js';
import { loadSource } from './helpers/load.js';

const { createProvider } = await loadSource('service/providers/registry.ts');
const { SAFE_SPEECH_STOP_CAPABILITY } = await loadSource('shared/protocol.ts');
const composed = { provider: 'composed', model: 'test-model', voice: null };
const proof = { scopeConfirmation: 'scope-confirmation.v1', toolSettlement: 'tool-settlement.v1',
  positionRepair: 'position-repair.v2', safeSpeechStop: SAFE_SPEECH_STOP_CAPABILITY,
  scope: { mode: 'session', sessionId: null, directory: null } };
const control = (service, action, payload) => service.request({ method: 'POST', path: '/control', body: { v: 2, action, payload } });

test('shipping registry refuses composed without constructing its adapter', () => {
  assert.throws(() => createProvider('composed', composed), /composed.*unavailable/i);
});

for (const action of ['connect', 'connect-confirmed']) {
  for (const route of ['explicit', 'configured']) {
    test(`${action} refuses ${route} composed before reading keys or calling a factory`, async () => {
      let reads = 0, factories = 0;
      const service = await bootService({ createProvider() { factories++; return fakeProvider(); } });
      try {
        const { server } = service;
        server.panelKeys = new Proxy(server.panelKeys, { get(target, prop) { reads++; return target[prop]; } });
        const save = await control(service, 'config', composed);
        assert.equal(save.status, 400);
        if (route === 'configured') server.panelConfig = composed; // Simulate a stale in-memory seed, not a public setter.
        const reply = await control(service, action, { ...proof, ...(route === 'explicit' ? { provider: 'composed' } : {}) });
        assert.deepEqual({ status: reply.status, reads, factories, contexts: server.byOwner.size },
          { status: 400, reads: 0, factories: 0, contexts: 0 });
        assert.match(reply.body.message, /composed.*unavailable/i);
      } finally { await service.server.stop(); }
    });
  }
}

for (const when of ['before attach', 'after attach']) {
  test(`shipped frame refuses saved composed ${when} even with a keyed Gemini fallback`, async () => {
    const built = [];
    const service = await bootService({ createProvider(id) { built.push(id); return fakeProvider(); } });
    const host = makeHost({ service });
    try {
      if (when === 'before attach') host.storage.set('chambervoice.config', composed);
      host.start(); await tick(20);
      host.storage.set('chambervoice.config', composed);
      host.dom.element('btnConnect').onclick(); await tick(20);
      assert.deepEqual(built, []);
      assert.equal(host.typesOf('microphone-open').length, 0);
      assert.equal(service.requests.some(r => r.body?.action.startsWith('connect')), false);
      assert.equal(host.typesOf('storage').some(m => m.payload?.key?.startsWith('key:')), false);
      assert.match(host.dom.element('liveStatus').textContent, /composed.*unavailable/i);
      // A deliberate Save repairs the selection; it does not itself dial.
      host.dom.element('btnSaveSettings').onclick(); await tick(12);
      assert.equal(host.storage.get('chambervoice.config').provider, 'gemini-live');
      assert.deepEqual(built, []);
      host.dom.element('btnConnect').onclick(); await tick(20);
      assert.deepEqual(built, ['gemini-live']);
    } finally { await host.dispose(); await service.server.stop(); }
  });
}
