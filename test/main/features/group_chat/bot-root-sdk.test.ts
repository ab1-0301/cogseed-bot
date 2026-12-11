/** SDK transport is deterministic; Main, bus, SDK and receipt stores are real. */
import { expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
const repo='/Users/sudai/cogseed-bot';
async function until(read:()=>any,accept:(value:any)=>boolean,label:string){const end=Date.now()+12000;let value;do{value=await read();if(accept(value))return value;await new Promise(r=>setTimeout(r,10));}while(Date.now()<end);throw new Error(label+': '+JSON.stringify(value));}
async function fixture(mode='complete'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bot-root-sdk-')),requests:any[]=[];let policyFinished=false;
 const server=http.createServer((req,res)=>{let raw='';req.on('data',d=>raw+=d);req.on('end',()=>{
  const body=JSON.parse(raw);requests.push(body);const all=JSON.stringify(body.messages),submitted=body.messages.some((m:any)=>m.role==='user'&&JSON.stringify(m.content).includes('<agent-input-submission')),owner=all.includes('BOT_ROOT_WORKFLOW_owner'),child=all.includes('BOT_ROOT_WORKFLOW_policy');
  let content='Unexpected role';let calls;
  if(child){policyFinished=submitted;content=['wait','resume'].includes(mode)&&!policyFinished?'<agent-result status="waiting_input" />\n<agent-input-form>\n{"fields":[{"id":"month","label":"Month","type":"text","required":true}]}\n</agent-input-form>':'Policy contribution <agent-result status="success" />';}
  else if(owner){
   if(mode==='root-form-tool') {
    if(!submitted)content='<agent-result status="waiting_input" />\n<agent-input-form>\n{"fields":[{"id":"month","label":"Month","type":"text","required":true}]}\n</agent-input-form>';
    else if(!body.messages.some((m:any)=>m.role==='user'&&JSON.stringify(m.content).includes('<agent-input-submission')&&JSON.stringify(m.content).includes('review_ready')))content='<agent-result status="waiting_input" />\n<agent-input-form>\n{"fields":[{"id":"review_ready","label":"Ready","type":"text","required":true}]}\n</agent-input-form>';
    else if(!all.includes('root-resume-plan'))calls=[{index:0,id:'root-resume-plan',type:'function',function:{name:'manage_execution_plan',arguments:JSON.stringify({action:'update',plan:[{step:'Use the confirmed month',status:'completed'}]})}}];
    else content='Bound BOT used confirmed input and its real plan tool <agent-result status="success" />';
   }
   else if(mode==='root-form')content=submitted?'Bound BOT answered its original form <agent-result status="success" />':'<agent-result status="waiting_input" />\n<agent-input-form>\n{"fields":[{"id":"month","label":"Month","type":"text","required":true}]}\n</agent-input-form>';
   else if(!all.includes('root-policy-dispatch'))calls=[{index:0,id:'root-policy-dispatch',type:'function',function:{name:'dispatch_to',arguments:JSON.stringify({to:mode==='outside'?'uninvited':'policy',message:'Check the synthetic policy.'})}}];
   else content=['wait','resume'].includes(mode)&&!policyFinished?'Waiting for the original policy form. <agent-result status="waiting_input" />':'Bound BOT final delivery <agent-result status="success" />';
  }
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  for(const [delta,finish]of[[calls?{role:'assistant',tool_calls:calls}:{role:'assistant',content},null],[{},calls?'tool_calls':'stop']])res.write('data: '+JSON.stringify({id:'root-'+requests.length,object:'chat.completion.chunk',model:'root-script',choices:[{index:0,delta,finish_reason:finish}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const child=spawn(process.env.COGSEED_TEST_NODE||process.execPath,['--import','tsx',path.join(repo,'test/main/features/group_chat/fixtures/bot-root.cjs'),root,'http://127.0.0.1:'+(server.address() as any).port],{cwd:repo,env:{...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_ENV:'test',OPENAI_API_KEY:'',ANTHROPIC_API_KEY:''},stdio:['ignore','pipe','pipe']});
 let out='',err='',exit:any,n=0;child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);const done=new Promise<void>(r=>child.on('close',(code,signal)=>{exit={code,signal};r();}));
 const read=(name:string)=>{const fatal=path.join(root,'fatal.json');if(fs.existsSync(fatal))throw new Error(fs.readFileSync(fatal,'utf8'));if(exit)throw new Error(err);const f=path.join(root,name+'.json');return fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):null;};
 await until(()=>read('ready'),Boolean,'ready');
 const f={requests,async command(c:any){const id=++n;const file=path.join(root,'command-'+id+'.json');fs.writeFileSync(file+'.tmp',JSON.stringify(c));fs.renameSync(file+'.tmp',file);const r=await until(()=>read('result-'+id),Boolean,c.op);if(!r.ok)throw new Error(r.error);return r.value;},async settled(){return until(()=>f.command({op:'snapshot'}),s=>s.quiescent&&s.runs.length&&s.runs[0].status!=='running','root settled');},async cleanup(){if(!exit)child.kill('SIGKILL');await done;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));const evidence=process.env.COGSEED_BOT_ROOT_EVIDENCE;if(evidence){const dest=path.join(evidence,mode);fs.mkdirSync(dest,{recursive:true});fs.cpSync(root,path.join(dest,'disk'),{recursive:true});fs.writeFileSync(path.join(dest,'host.json'),JSON.stringify({requests,out,err,exit},null,2));}fs.rmSync(root,{recursive:true,force:true});}};return f;
}
it('bound BOT proactively dispatches and delivers through real SDK receipts without Commander',async()=>{
 const f=await fixture();try{
  const sent=await f.command({op:'send'});expect(sent.ok).toBe(true);expect(sent.msg.to).toEqual(['owner']);
  const s=await f.settled(),run=s.runs[0];
  expect(s.messages.some((m:any)=>m.from==='commander')).toBe(false);
  const roots=f.requests.filter(r=>JSON.stringify(r.messages).includes('BOT_ROOT_WORKFLOW_owner'));
  const children=f.requests.filter(r=>JSON.stringify(r.messages).includes('BOT_ROOT_WORKFLOW_policy'));
  expect(roots.length).toBeGreaterThanOrEqual(2);expect(children).toHaveLength(1);
  expect(roots[0].tools.some((t:any)=>t.function.name==='dispatch_to')).toBe(true);
  expect(roots[0].tools.some((t:any)=>['hand_off_to','run_worker'].includes(t.function.name))).toBe(false);
  expect(children[0].tools.some((t:any)=>['dispatch_to','hand_off_to','run_worker'].includes(t.function.name))).toBe(false);
  expect(run.status).toBe('completed');expect(run.owner_final_delivery_step_id).toBeTruthy();
  expect(run.execution_ledger.executions[0].owner).toMatchObject({actorId:'policy',fromActorId:'owner',parentInvocation:{actorId:'owner'}});
  expect(s.messages.find((m:any)=>m.id===run.owner_final_delivery_step_id)).toMatchObject({from:'owner',run_id:run.run_id,turn_end:true});
  const count=f.requests.length;expect((await f.command({op:'send'})).msg.id).toBe(sent.msg.id);expect(f.requests).toHaveLength(count);
 }finally{await f.cleanup();}
},25000);
it('a collaborator waiting for user input retains the original BOT root and prevents final delivery',async()=>{
 const f=await fixture('wait');try{
  expect((await f.command({op:'send'})).ok).toBe(true);const s=await f.settled(),run=s.runs[0];
  expect(s.messages.some((m:any)=>m.from==='commander')).toBe(false);expect(s.messages.filter((m:any)=>m.form)).toHaveLength(1);
  expect(run.status).toBe('blocked');expect(run.owner_final_delivery_step_id).toBeUndefined();
  expect(run.actors.find((a:any)=>a.agent_id==='policy')).toMatchObject({terminal:'blocked',reason:'waiting_user'});
  await f.command({op:'stop'});const stopped=await f.command({op:'snapshot'});expect(stopped.runs[0].status).toBe('stopped');
 }finally{await f.cleanup();}
},25000);

it('confirmed collaborator form resumes its original task and returns delivery to the original BOT root',async()=>{
 const f=await fixture('resume');try{
  expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled(),run=waiting.runs[0];
  const execution=run.execution_ledger.executions[0],root=waiting.tasks.find((t:any)=>!t.parentTaskId&&t.groupChatRunId===run.run_id);
  expect(root.agentId).toBe('owner');
  expect((await f.command({op:'confirm'})).ok).toBe(true);expect((await f.command({op:'answer'})).ok).toBe(true);
  const final=await f.settled(),end=final.runs[0],e=end.execution_ledger.executions[0];
  expect(end.status).toBe('completed');expect(e.owner).toEqual(execution.owner);expect(e.nativeForm.receipt.status).toBe('completed');
  expect(final.tasks.find((t:any)=>t.taskId===execution.owner.observedTaskId).status).toBe('completed');
  expect(final.tasks.find((t:any)=>t.taskId===root.taskId).status).toBe('completed');
  expect(final.messages.find((m:any)=>m.id===end.owner_final_delivery_step_id).from).toBe('owner');
  expect(final.messages.some((m:any)=>m.from==='commander')).toBe(false);
  const count=f.requests.length;expect((await f.command({op:'answer'})).ok).toBe(true);expect(f.requests).toHaveLength(count);
 }finally{await f.cleanup();}
},25000);
it('the bound root itself can ask and answer a form within its original Run',async()=>{
 const f=await fixture('root-form');try{
  expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled(),run=waiting.runs[0];
  expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);expect(run.status).toBe('blocked');
  expect((await f.command({op:'confirm',values:{}})).ok).toBe(false);
  expect((await f.command({op:'confirm'})).ok).toBe(true);expect((await f.command({op:'answer'})).ok).toBe(true);
  const final=await f.settled();expect(final.runs).toHaveLength(1);expect(final.runs[0].run_id).toBe(run.run_id);expect(final.runs[0].status).toBe('completed');
  expect(final.messages.some((m:any)=>m.from==='commander')).toBe(false);
 }finally{await f.cleanup();}
},25000);

it('the resumed bound root executes a policy-instrumented SDK tool using the current confirmed source',async()=>{
 const f=await fixture('root-form-tool');try{
  expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled(),run=waiting.runs[0];
  const original=waiting.tasks.find((t:any)=>t.parentTaskId&&t.groupChatRunId===run.run_id);
  const root=waiting.tasks.find((t:any)=>!t.parentTaskId&&t.groupChatRunId===run.run_id);
  expect((await f.command({op:'confirm'})).ok).toBe(true);expect((await f.command({op:'answer'})).ok).toBe(true);
  const second=await f.settled();expect(second.runs[0].status).toBe('blocked');
  expect(second.messages.filter((m:any)=>m.form)).toHaveLength(2);
  expect((await f.command({op:'confirm',values:{review_ready:'confirmed'}})).ok).toBe(true);expect((await f.command({op:'answer'})).ok).toBe(true);
  const final=await f.settled(),end=final.runs[0];expect(end.status).toBe('completed');
  const child=final.tasks.find((t:any)=>t.taskId===original.taskId);
  expect(child.requestId).toBe(original.requestId);expect(child.requestFingerprint).toBe(original.requestFingerprint);expect(child.parentTaskId).toBe(root.taskId);
  expect(final.tasks.find((t:any)=>t.taskId===root.taskId).groupChatSourceMessageId).toBe(root.groupChatSourceMessageId);
  const answer=final.messages.filter((m:any)=>m.from==='user'&&m.text.includes('<agent-input-submission')).at(-1);
  expect(child.groupChatSourceMessageId).toBe(answer.id);
  expect(child.groupChatTurnId).not.toBe(original.groupChatTurnId);
  expect(f.requests.some((q:any)=>q.messages.some((m:any)=>m.role==='tool'&&m.tool_call_id==='root-resume-plan'))).toBe(true);
  const batch=end.execution_ledger.policyBatches.find((b:any)=>b.plan.cluster.calls.some((c:any)=>c.toolName==='manage_execution_plan'));
  expect(batch.context).toMatchObject({sourceMessageId:answer.id,uiTurnId:child.groupChatTurnId,observedTaskId:child.taskId,rootTaskId:root.taskId});
  expect(batch.captures).toHaveLength(1);expect(batch.chain).toHaveLength(1);
  expect(batch.chain[0].canonical.content).toBe(batch.chain[0].raw.content);
  expect(final.messages.some((m:any)=>String(m.text).includes('policy original parent task proof unavailable'))).toBe(false);
 }finally{await f.cleanup();}
},25000);
