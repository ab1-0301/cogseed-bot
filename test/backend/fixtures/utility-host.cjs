// Electron owns the utility processes and MessageChannels. The model endpoint and host tool are local fixtures.
const { app, utilityProcess } = require('electron');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { rename, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const [root, workspace] = process.argv.slice(-2);
const { KernelHost, ToolRegistry, tool, z } = require(join(root, 'host.cjs'));
const token = '1'.repeat(64);
async function main() {
  const ready = Promise.withResolvers(), cancel = Promise.withResolvers(), admitted = Promise.withResolvers();
  const atTool = Promise.withResolvers(), releaseTool = Promise.withResolvers();
  const steering = [], fastRequests = [], modelCalls = [], output = [];
  const bridge = utilityProcess.fork(join(root,'bridge.cjs'));
  const server = createServer(async (req,res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw), first = body.messages[0].content;
    if (first === 'fast') fastRequests.push(body.messages.map(m => m.content));
    const needTool = first === 'slow' && !body.messages.some(m => m.role === 'tool');
    const tail = body.messages.findLast(m => m.role === 'user').content;
    const delta = needTool ? {tool_calls:[{index:0,id:'gate',function:{name:'gate',arguments:'{}'}}]} : {content:tail+' finished'};
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:needTool?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  const auth = {
    keys: () => [],
    select: () => ({ id:'fixture', name:'fixture', api:'openai-completions', provider:'ollama',
      baseUrl:'http://127.0.0.1:'+server.address().port, reasoning:false, input:['text'], contextWindow:8192,
      maxTokens:1024, cost:{input:0,output:0,cacheRead:0,cacheWrite:0} })
  };
  const registry = new ToolRegistry([], undefined, undefined, undefined, async () => [tool({
    name:'gate',description:'fixture',input:z.strictObject({}),risk:'safe',readOnly:true,
    async execute(_args, ctx) {
      ctx.onOutput('stdout','waiting');
      atTool.resolve();
      await releaseTool.promise;
      if (!kernel.steer(ctx.runId, 'direction', 'revised')) throw Error('Missing active run port');
      return 'completed';
    }
  })]);
  const kernel = new KernelHost(join(root,'kernel.cjs'), auth, registry);
  bridge.on('message', m => {
    if (m.type === 'ready') ready.resolve(m.port);
    if (m.type === 'task') admitted.resolve(m.task);
    if (m.type === 'cancel') { cancel.resolve(m.id); bridge.postMessage({id:m.id,error:'cancelled'}); }
  });
  server.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    function turn(text, buffered = []) {
      return kernel.run({prompt:'', messages:[{role:'user',content:text,timestamp:0}], config:{},
        ctx:{runId:text,cid:text,botId:'bot',mode:'workspace_approval',workspace,spaceId:null,attachmentFiles:[],protectedRoots:[],
          commander:false,signal:new AbortController().signal,ask:() => { throw Error('Unexpected approval'); }},
        drainSteer:() => buffered.splice(0), beforeModelCall:async call => { modelCalls.push([text, call.purpose]); }
      }, event => {
        if (event.type === 'turn.steered') steering.push(event);
        if (event.type === 'tool.output') output.push([text, event]);
      }, () => {});
    }
    const slow = turn('slow');
    await Promise.race([atTool.promise, slow.then(() => { throw Error('Missing tool request'); })]);
    const fast = await turn('fast', [{id:'initial',content:'before step one'}]);
    releaseTool.resolve();
    const after = await slow;
    bridge.postMessage({token,roots:[workspace],port:0});
    const url = 'http://localhost:'+(await ready.promise)+'/p3394/envelope';
    const send = (body,credential=token) => fetch(url,{method:'POST',headers:{authorization:'Bearer '+credential,'content-type':'application/json'},body:JSON.stringify(body)});
    const task = {spec_version:'p3394/1.0',kind:'task',role:'requester',performative:'request',message_id:'peer-identifier',
      session_id:'conversation',task_id:'run',idempotency_key:'once',sender:{agent_id:'sender'},recipients:[{agent_id:'peer'}],
      created_at:new Date().toISOString(),payload:{parts:[{type:'text',text:'Review the document'}]}};
    const unauthorized = await send({envelope:task},'incorrect');
    const rejected = await send({envelope:{...task,extensions:{working_dir:root}}});
    const active = send({envelope:task});
    await Promise.race([admitted.promise,active.then(r => { throw Error('Peer was rejected: '+r.status); })]);
    const duplicate = await send({envelope:task});
    const cancelled = await send({action:'cancel',message_id:task.message_id});
    const result = {fast,after,steering,output,fastRequests,modelCalls,peer:[unauthorized.status,rejected.status,duplicate.status,cancelled.status,(await active).status],
      cancelId:await cancel.promise};
    const marker = join(root,'observed.json');
    await writeFile(marker+'.tmp',JSON.stringify(result)); await rename(marker+'.tmp',marker);
  } finally { releaseTool.resolve(); await kernel.dispose(); bridge.kill(); server.closeAllConnections(); server.close(); }
}
app.whenReady().then(main).then(()=>app.exit(0),err=>{process.stderr.write(String(err.stack)+'\n');app.exit(1);});
