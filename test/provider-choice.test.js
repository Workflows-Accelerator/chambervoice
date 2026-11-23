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

const clickFrame = async (host, id) => { host.dom.element(id).onclick(); await tick(25); };
function chooseOpenAI(host) {
  const el = id => host.dom.element(id);
  el('settingProvider').value = 'openai-realtime'; el('settingProvider').dispatchEvent({ type: 'change' });
  el('settingModel').value = 'gpt-realtime'; el('settingKey').value = 'synthetic-key';
}
// New panelId and controller, same synthetic instance storage. Copy the map as
// opaque test data; never read a key back as proof of persistence.
async function reopen(t, host, service) {
  await host.dispose(); const next = makeHost({ service });
  for (const [id, value] of host.storage) next.storage.set(id, value);
  next.start(); await tick(25); t.after(() => next.dispose()); return next;
}
for (const failure of ['all writes', 'config only', 'key only']) {
  test(`failed Save survives a new frame: ${failure}`, async t => {
    const { service, host, dials } = await fixture(t, 'gemini-live');
    host.storage.set(key, config('gemini-live')); host.start(); await tick(25);
    await clickFrame(host, 'btnSettings'); chooseOpenAI(host);
    const set = host.storage.set.bind(host.storage);
    host.storage.set = (k,v) => {
      if (failure === 'all writes' || k === (failure === 'config only' ? key : 'key:openai-realtime')) throw Error('storage unavailable');
      return set(k,v);
    };
    await clickFrame(host, 'btnSaveSettings'); assert.match(host.dom.element('noticeLine').textContent,/not saved/i);
    const next = await reopen(t, host, service); await clickFrame(next,'btnConnect');
    assert.deepEqual([next.typesOf('microphone-open').length, dials],[0,[]]);
    assert.match(next.dom.element('liveStatus').textContent,/not saved/i);
    if (failure === 'key only') {
      await clickFrame(next,'btnSaveSettings'); assert.match(next.dom.element('noticeLine').textContent,/not saved.*key/i);
      await clickFrame(next,'btnCloseSettings'); await clickFrame(next,'btnConnect');
      assert.deepEqual([next.typesOf('microphone-open').length,dials],[0,[]]);
    }
    chooseOpenAI(next); await clickFrame(next,'btnSaveSettings'); assert.match(next.dom.element('noticeLine').textContent,/settings saved/i);
    const cold = await bootService({apiKey:null,createProvider(id){dials.push(id);return fakeProvider({id});}});
    t.after(()=>cold.server.stop()); const fresh = await reopen(t,next,cold); assert.deepEqual(dials,[]);
    await clickFrame(fresh,'btnConnect'); assert.deepEqual([fresh.typesOf('microphone-open').length,dials],[1,['openai-realtime']]);
  });
}
test('opening Settings again cannot acknowledge a lost key write with an empty field', async t => {
  const {host,dials,click,mic} = await fixture(t,'gemini-live'); host.start(); await tick(25);
  await click('btnSettings');chooseOpenAI(host);const set=host.storage.set.bind(host.storage);
  host.storage.set=(k,v)=>{if(k==='key:openai-realtime')throw Error('storage unavailable');return set(k,v)};
  await click('btnSaveSettings');host.storage.set=set;await click('btnCloseSettings');await click('btnSettings');
  await click('btnSaveSettings');assert.match(host.dom.element('noticeLine').textContent,/not saved.*key/i);
  await click('btnCloseSettings');await click('btnConnect');assert.deepEqual([mic(),dials],[0,[]]);
});
test('Retry after a preflight health failure belongs to this Call, not the previous provider',async t=>{
  const {service,host,dials,click,mic}=await fixture(t,'gemini-live');host.start();await tick(25);
  await click('btnConnect');await click('btnConnect');await click('btnSettings');chooseOpenAI(host);
  await click('btnSaveSettings');await click('btnCloseSettings');const request=service.request.bind(service);
  service.request=c=>{if(c.path==='/health'){service.request=request;return {status:503,text:JSON.stringify({v:2,ok:false,code:'SERVICE_UNAVAILABLE',retryable:true,message:'synthetic'})}}return request(c)};
  await click('btnConnect');await click('btnRetry');await new Promise(resolve=>setTimeout(resolve,2100));
  assert.deepEqual([mic(),dials],[2,['gemini-live','openai-realtime']]);
});
test('failed custom model restore is not permission to use the service model',async t=>{
  const {service,host,dials,click,mic}=await fixture(t,'openai-realtime');
  host.storage.set(key,{...config('openai-realtime'),model:'gpt-realtime-mini'});const request=service.request.bind(service);
  service.request=c=>c.path==='/control'&&JSON.parse(c.body).action==='config'?{status:503,text:JSON.stringify({v:2,ok:false,code:'SERVICE_UNAVAILABLE',retryable:true,message:'synthetic'})}:request(c);
  host.start();await tick(25);await click('btnConnect');assert.deepEqual([mic(),dials],[0,[]]);
  service.request=request;await click('btnConnect');assert.deepEqual([mic(),dials],[1,['openai-realtime']]);assert.equal(service.server.panelConfig.model,'gpt-realtime-mini');
});
for(const present of [false,true])test(`instance preference ${present?'is JSON null':'is absent'}`,async t=>{
  const {host,dials,click,mic}=await fixture(t,'gemini-live');if(present)host.storage.set(key,null);
  host.start();await tick(25);await click('btnConnect');assert.deepEqual([mic(),dials],present?[0,[]]:[1,['gemini-live']]);
});

// Acknowledging the host's marker write is distinct from retaining the service.
// Before repair, a cold service must still respect a successfully written marker.
test('fresh service refuses the previous durable choice after a failed config write', async t => {
  const {host, click} = await fixture(t, 'gemini-live');
  host.storage.set(key, config('gemini-live'));
  host.start(); await tick(25); await click('btnSettings'); chooseOpenAI(host);
  const set = host.storage.set.bind(host.storage);
  host.storage.set = (id, value) => { if (id === key) throw Error('storage unavailable'); return set(id,value); };
  await click('btnSaveSettings');
  const dials = [];
  const cold = await bootService({createProvider(id){ dials.push(id); return fakeProvider({id}); }});
  t.after(() => cold.server.stop()); const next = await reopen(t,host,cold);
  await clickFrame(next,'btnConnect');
  assert.match(next.dom.element('liveStatus').textContent,/not saved/i);
  assert.deepEqual([next.typesOf('microphone-open').length,dials],[0,[]]);
});
