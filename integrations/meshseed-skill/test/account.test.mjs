/** Exercise the packaged public entry with a fake transport, without touching
 * browser state. Assert no writes/commands on invalid input or ambiguous identity. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
const check = require(path.resolve(process.env.MESHSEED_TEST_SKILL, 'scripts/check.js')).default;
const ready = { ok: true, daemonVersion: '1.8.6', extensionConnected: true, profiles: [{contextId:'a', extensionConnected:true}] };

async function run(args, health, profileResponse) {
  const before = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({url:String(url),init});
    if (String(url).endsWith('/status')) return Response.json(health);
    const c=JSON.parse(init.body);
    assert.equal(c.contextId, args.length ? args[1] : 'a');
    if (c.action === 'bind') {
      return Response.json({ok:true,page:'target-1',data:{url:'http://172.16.81.120:3000/task'}});
    }
    assert.equal(c.action,'exec');
    assert.equal(c.page,'target-1');
    if (c.code.includes('document.readyState')) return Response.json({ok:true,data:{ready:true}});
    assert.match(c.code, /"path":"\/api\/auth\/profile","method":"GET"/);
    assert.doesNotMatch(c.code, /\/api\/tasks/);
    return Response.json({ok:true,data:profileResponse});
  };
  try { return { result: await check({args,skillId:'meshseed-account',skillDir:'/unused'}), requests }; }
  finally { globalThis.fetch = before; }
}

test('rejects arbitrary code, URLs and write arguments before any connection', async () => {
  for (const args of [['--execute'],['--url','https://example.com'],['--profile','x;echo'],['create','task']]) {
    const { result, requests } = await run(args,ready);
    assert.equal(result.state,'invalid_arguments'); assert.equal(requests.length,0);
  }
});
test('does not touch an incompatible daemon', async () => {
  const {result,requests}=await run([],{...ready,daemonVersion:'2.0.0'});
  assert.equal(result.state,'version_mismatch'); assert.equal(requests.length,1);
});
test('requires explicit selection for multiple profiles and refuses disconnected selections', async () => {
  const health={...ready,extensionConnected:false,profileRequired:true,profiles:[...ready.profiles,{contextId:'b',extensionConnected:true}]};
  assert.equal((await run([],health)).result.state,'profile_required');
  const x=await run(['--profile','missing'],health);
  assert.equal(x.result.state,'profile_disconnected');assert.equal(x.requests.length,1);
  const selected=await run(['--profile','b'],health,{ok:true,status:200,body:{code:0,data:{id:8,name:'Second'}}});
  assert.equal(selected.result.account.id,8);
});
test('only GETs profile and returns id/name, not other profile data', async () => {
  const {result,requests}=await run([],ready,{ok:true,status:200,body:{code:0,data:{id:7,name:'Demo',email:'not-returned'}}});
  assert.deepEqual(result.account,{id:7,name:'Demo'});assert.equal(requests.length,4);
  assert.equal(JSON.stringify(result).includes('not-returned'),false);
});
test('missing login and disconnected extension have actionable states', async () => {
  assert.equal((await run([],ready,{ok:false,status:401,tokenPresent:false})).result.state,'login_required');
  const x=await run([],{...ready,extensionConnected:false,profiles:[]});
  assert.equal(x.result.state,'extension_disconnected'); assert.equal(x.requests.length,1);
});
