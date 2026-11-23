import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootService, fakeProvider, tick } from './helpers/inprocess.js';
import { makeHost } from './helpers/frame.js';

const config = provider => ({ provider, model: provider === 'openai-realtime' ? 'gpt-realtime' : 'models/gemini-3.8-live', voice: null });
const key = 'chambervoice.config';
async function fixture(t, seed) {
  const dials = [];
  const service = await bootService({ config: config(seed), createProvider(id) { dials.push(id); return fakeProvider({ id }); } });
  const host = makeHost({ service });
  t.after(async () => { await host.dispose(); await service.server.stop(); });
  return { service, host, dials, mic: () => host.typesOf('microphone-open').length,
    click: async id => { host.dom.element(id).onclick(); await tick(20); } };
}

for (const [choice, other] of [['openai-realtime', 'gemini-live'], ['gemini-live', 'openai-realtime']]) {
  test(`saved ${choice} binds Call despite keyed ${other} and a failed restore`, async t => {
    const { service, host, dials, mic, click } = await fixture(t, other);
    host.storage.set(key, config(choice)); host.storage.set(`key:${choice}`, 'synthetic-key');
    const request = service.request.bind(service);
    let fail = true, restores = 0;
    service.request = call => {
      if (call.path === '/control' && JSON.parse(call.body).action === 'config') {
        restores++;
        if (fail) return { status: 503, text: JSON.stringify({ v: 2, ok: false, code: 'SERVICE_UNAVAILABLE', retryable: true, message: 'synthetic outage' }) };
      }
      return request(call);
    };
    host.start(); await tick(20); assert.equal(restores, 1);
    await click('btnConnect');
    assert.deepEqual({ mic: mic(), dials }, { mic: 0, dials: [] });
    fail = false;
    await click('btnConnect');
    assert.deepEqual({ mic: mic(), dials }, { mic: 1, dials: [choice] });
  });
}

for (const failedKey of [key, 'key:openai-realtime']) {
  test(`deliberate Save reports storage failure at ${failedKey} and requires recovery`, async t => {
    const { host, mic, dials, click } = await fixture(t, 'gemini-live');
    host.storage.set(key, { ...config('gemini-live'), provider: 'composed' });
    host.start(); await tick(20); await click('btnConnect');
    const el = id => host.dom.element(id);
    const select = el('settingProvider'); select.value = 'openai-realtime'; select.dispatchEvent({ type: 'change' });
    el('settingModel').value = 'gpt-realtime'; el('settingKey').value = 'synthetic-key';
    const write = host.storage.set.bind(host.storage);
    host.storage.set = (id, value) => { if (id === failedKey) throw Error('synthetic storage refusal'); return write(id, value); };
    await click('btnSaveSettings');
    assert.match(el('noticeLine').textContent, /not saved|could not.*save/i);
    await click('btnConnect'); assert.deepEqual({ mic: mic(), dials }, { mic: 0, dials: [] });
    host.storage.set = write;
    await click('btnSaveSettings');
    assert.match(el('noticeLine').textContent, /settings saved/i);
    assert.doesNotMatch(el('liveStatus').textContent, /unavailable|not saved|could not.*save/i);
    assert.equal(host.storage.get(key).provider, 'openai-realtime'); assert.deepEqual(dials, []);
    await click('btnConnect'); assert.deepEqual({ mic: mic(), dials }, { mic: 1, dials: ['openai-realtime'] });
  });
}

// The device can open before the confirmed control arrives. A different
// window saving another seed in that interval cannot redirect this request.
test('service seed changes after preflight: refuse the bound provider rather than substitute', async t => {
  const { service, host, dials, mic, click } = await fixture(t, 'gemini-live');
  host.start(); await tick(20);
  const request = service.request.bind(service);
  let named;
  service.request = async call => {
    if (call.path === '/control') {
      const body = JSON.parse(call.body);
      if (body.action === 'connect-confirmed') {
        named = body.payload.provider;
        const changed = await request({ method: 'POST', path: '/control', body: { v: 2, action: 'config',
          payload: { ...config('openai-realtime'), apiKey: 'synthetic-key' } } });
        assert.equal(changed.status, 200);
      }
    }
    return request(call);
  };
  await click('btnConnect');
  assert.equal(named, 'gemini-live'); assert.deepEqual(dials, []);
  assert.equal(mic(), 1); assert.equal(host.typesOf('microphone-close').length, 1);
  assert.equal(service.requests.find(r => r.body?.action === 'connect-confirmed').responseBody.code, 'CONFIG_FIELD_REFUSED');
});
