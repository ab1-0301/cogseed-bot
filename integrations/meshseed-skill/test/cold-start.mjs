/** Test-only port remapping keeps the user's real OpenCLI daemon untouched.
 * The ZIP code is not patched: NODE_OPTIONS intercepts only its loopback port.
 * The bundled daemon and runner are real; Chrome is a protocol fixture. */
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const skill = path.resolve(process.argv[2]);
const tmp = await fs.mkdtemp('/private/tmp/meshseed-skill-cold-');
const reserve = net.createServer();
await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve));
const port = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const preload = path.join(tmp, 'test-port.cjs');
await fs.writeFile(preload, `
const net = require('node:net');
const originalListen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  if (args[0] === 19825 && args[1] === '127.0.0.1') args[0] = ${port};
  return originalListen.apply(this, args);
};
const originalFetch = globalThis.fetch;
globalThis.fetch = (url, init) => originalFetch(typeof url === 'string' ? url.replace('http://127.0.0.1:19825/', 'http://127.0.0.1:${port}/') : url, init);
// Keep upstream version-cache writes inside the temporary test root.
require('node:os').homedir = () => ${JSON.stringify(tmp)};
`);
const headers = { 'X-OpenCLI': '1' };
let ws, pid;
const seen = [];
try {
  const env = { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', COGSEED_PC_DIR: process.cwd(), COGSEED_RUN_SKILL_DIR: skill, NODE_OPTIONS: `--require=${preload}` };
  const running = exec(path.resolve('resources/runtime/node/darwin-arm64/bin/node'), ['bin/run-skill.cjs','meshseed-account','check'], { env, timeout:25000 });
  // Handle early failures while waiting for daemon startup.
  running.catch(()=>{});
  for (let i=0;i<40;i++) {
    try {
      const status = await (await fetch(`http://127.0.0.1:${port}/status`,{headers})).json();
      pid=status.pid; break;
    } catch { await new Promise(r=>setTimeout(r,150)); }
  }
  assert.ok(pid,'packaged bridge failed to start');
  assert.equal((await fetch(`http://127.0.0.1:${port}/command`,{method:'POST',headers:{...headers,Origin:'https://example.com'},body:'{}'})).status,403);
  assert.equal((await fetch(`http://127.0.0.1:${port}/status`)).status,403);
  ws = new WebSocket(`ws://127.0.0.1:${port}/ext`);
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  ws.send(JSON.stringify({type:'hello',contextId:'fixture',version:'1.0.24'}));
  ws.addEventListener('message', event => {
    const c=JSON.parse(event.data);seen.push(c);
    const response = c.action === 'bind'
      ? {ok:true,page:'fixture-page',data:{url:'http://172.16.81.120:3000/task'}}
      : c.code.includes('document.readyState') ? {ok:true,data:{ready:true}}
      : {ok:true,data:{ok:true,status:200,body:{code:0,data:{id:999,name:'Cold-start fixture'}}}};
    ws.send(JSON.stringify({id:c.id,...response}));
  });
  const result=JSON.parse((await running).stdout);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.account.id,999);
  assert.deepEqual(seen.map(c=>c.action),['bind','exec','exec']);
  assert.match(seen[2].code,/"path":"\/api\/auth\/profile","method":"GET"/);
  console.log(JSON.stringify({ok:true,scope:'bundled daemon cold-start with fixture Chrome',runner:true,originCheck:true,headerCheck:true,globalOpencliRequired:false}));
} finally {
  ws?.close();
  if (pid) {
    try { await fetch(`http://127.0.0.1:${port}/shutdown`,{method:'POST',headers}); } catch {}
    // Only this test's daemon is eligible for cleanup.
  }
}
