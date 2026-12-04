/** Actual native form admission/SDK canonical/receipt regression; no product mocks. */
import {it,expect} from 'vitest';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';import {spawn} from 'node:child_process';
const REPO='/Users/sudai/cogseed-bot';
async function until(read:()=>any,accept:(s:any)=>boolean,label:string){const end=Date.now()+12000;let last;do{last=await read();if(accept(last))return last;await new Promise(r=>setTimeout(r,10));}while(Date.now()<end);throw new Error(label+': '+JSON.stringify(last).slice(0,3000));}
async function fixture(name:string,before=false){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'native-form-receipt-')),requests:any[]=[];let policyResponses=0,policyDone=false;
 let sourceRepo=REPO;
 if(before){
  sourceRepo=path.join(root,'before-source');fs.mkdirSync(sourceRepo);
  fs.cpSync(path.join(REPO,'src'),path.join(sourceRepo,'src'),{recursive:true});
  for(const file of ['package.json','tsconfig.json'])fs.copyFileSync(path.join(REPO,file),path.join(sourceRepo,file));
  for(const directory of ['node_modules','resources','bin'])fs.symlinkSync(path.join(REPO,directory),path.join(sourceRepo,directory));
  const evidence=path.join(REPO,'docs/superpowers/evidence/2026-11-28-finance-collaboration-closure/actual-client/native-form-receipt-revision');
  const manifest=JSON.parse(fs.readFileSync(path.join(evidence,'before.json'),'utf8'));
  for(const file of Object.keys(manifest))fs.copyFileSync(path.join(evidence,'before',file),path.join(sourceRepo,file));
  fs.writeFileSync(path.join(root,'before-source-control.json'),JSON.stringify({sourceRepo,manifest},null,2));
 }
 const server=http.createServer((req,res)=>{let raw='';req.on('data',d=>raw+=d);req.on('end',async()=>{
  const body=JSON.parse(raw);requests.push(body);const system=JSON.stringify(body.messages.filter((m:any)=>m.role==='system')),all=JSON.stringify(body.messages);
  let content='',calls:any[]|undefined;
  const produced=name.startsWith('spec-summary-file');
  const call=(id:string,to:string,tool='dispatch_to')=>({index:0,id,type:'function',function:{name:tool,arguments:JSON.stringify({to,message:'Synthetic bounded contribution; policy asks month first.'+(produced&&to==='policy'?' After the answer write and publish spec-fixture/result.txt as authorized by the user.':''),access_mode:produced&&to==='policy'?'write':'read',...(produced&&to==='policy'?{write_scopes:['spec-fixture/']}:{}),kstar:'skip',...(to==='policy'?{resume:'Continue original task after month answer.'}:{})})}});
  const businessCall=(id:string,name:string,input:object)=>({index:0,id,type:'function',function:{name,arguments:JSON.stringify(input)}});
  if(all.includes('NATIVE_FORM_FIXTURE_policy')){
   if(policyResponses++===0)content='<agent-input-form>\n'+JSON.stringify({fields:[{id:'month',label:'Month',type:'text',required:true}]})+'\n</agent-input-form>';
   else if(produced&&!all.includes('native-spec-file-write'))calls=[businessCall('native-spec-file-write','write_file',{path:'spec-fixture/result.txt',content:'Synthetic fixture payload.\n'})];
   else if(produced&&!all.includes('native-spec-file-publish'))calls=[businessCall('native-spec-file-publish','publish_outputs',{paths:['spec-fixture/result.txt']})];
   else{
    policyDone=true;content=produced?(name==='spec-summary-file-failure'?'<agent-result status="failure" />':'<agent-result status="success" />'):name==='spec-summary-padded'?'  Policy checked month 2026-11.  \n':'Policy checked month 2026-11.';
    if(name.startsWith('spec-final-append'))await until(()=>fs.existsSync(path.join(root,'final-lock-held.json')),Boolean,'final provider waiting for actual line lock');
   }
  }
  else if(all.includes('NATIVE_FORM_FIXTURE_math'))content='Math complete: 2 + 2 = 4.';
  else if(all.includes('NATIVE_FORM_FIXTURE_owner')&&!body.tools?.some((t:any)=>t.function?.name==='dispatch_to'))content='Owner final delivery after policy and math.';
  else if(policyDone){if(system.includes('NATIVE_FORM_FIXTURE_owner'))content='Owner final delivery after policy and math.';else if(!all.includes('native-owner-final'))calls=[call('native-owner-final','owner','hand_off_to')];}
  else if(!all.includes('native-math-call'))calls=[call('native-math-call','math')];
  else if(!all.includes('native-policy-call'))calls=[call('native-policy-call','policy')];
  else content='Waiting for the original form.';
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  for(const [delta,finish]of[[calls?{role:'assistant',tool_calls:calls}:{role:'assistant',content},null],[{},calls?'tool_calls':'stop']])res.write('data: '+JSON.stringify({id:'form-'+requests.length,object:'chat.completion.chunk',model:'form-script',choices:[{index:0,delta,finish_reason:finish}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 let host:any,n=0,mode='new';const logs:any[]=[];
 const read=(name:string)=>fs.existsSync(path.join(root,name+'.json'))?JSON.parse(fs.readFileSync(path.join(root,name+'.json'),'utf8')):null;
 const start=async(next:string)=>{mode=next;n=0;const child=spawn(process.env.COGSEED_TEST_NODE||process.execPath,['--import','tsx',path.join(REPO,'test/main/features/group_chat/fixtures/native-form-receipt.cjs'),root,'http://127.0.0.1:'+(server.address() as any).port,mode],{cwd:REPO,env:{...process.env,NODE_ENV:'test',COGSEED_NATIVE_FORM_SOURCE:sourceRepo,ELECTRON_RUN_AS_NODE:'1',OPENAI_API_KEY:'',ANTHROPIC_API_KEY:''},stdio:['ignore','pipe','pipe']});
  const h={child,out:'',err:'',exit:null as any,done:Promise.resolve()};h.done=new Promise<void>(r=>child.on('close',(code,signal)=>{h.exit={code,signal};r();}));child.stdout.on('data',d=>h.out+=d);child.stderr.on('data',d=>h.err+=d);host=h;logs.push(h);
  return until(()=>{const fatal=read('fatal-'+mode);if(fatal)throw new Error(fatal.error);if(h.exit)throw new Error('host exit '+h.err);return read('ready-'+mode);},Boolean,'host ready');};
 const command=async(c:any)=>{const id=++n;const commandFile=path.join(root,`command-${mode}-${id}.json`);fs.writeFileSync(commandFile+'.tmp',JSON.stringify(c));fs.renameSync(commandFile+'.tmp',commandFile);const r=await until(()=>{const fatal=read('fatal-'+mode);if(fatal)throw new Error(fatal.error);const result=read(`result-${mode}-${id}`);if(!result&&host.exit&&c.allowCrash)return {ok:true,value:{hostExit:host.exit}};return result;},Boolean,c.op);if(!r.ok)throw new Error(r.error);return r.value;};
 const stop=async()=>{if(!host.exit)host.child.kill('SIGKILL');await host.done;};
 const f={root,requests,command,start,stop,checkpoint:()=>read('checkpoint'),heldFinal:()=>read('held-final-append'),publishedFinal:()=>read('published-native-result'),rawChanged:()=>read('raw-result-changed'),eventFault:()=>read('event-append-uncertain'),catalogReconciled:()=>read('catalog-reconciled'),catalogProofInput:()=>read('catalog-proof-input'),ordinaryFault:()=>read('ordinary-event-append-uncertain'),eventFailureHeld:()=>read('event-failure-held'),waitExit:()=>until(()=>host.exit,Boolean,'host crash'),initial:null as any,settled:()=>until(()=>command({op:'snapshot'}),s=>s.quiescent&&s.runs.length>0&&s.runs[0].status!=='running','quiescence'),async cleanup(){await stop();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));if(process.env.COGSEED_NATIVE_FORM_RECEIPTS){const dest=path.join(process.env.COGSEED_NATIVE_FORM_RECEIPTS,name);fs.mkdirSync(dest,{recursive:true});fs.cpSync(root,path.join(dest,'disk'),{recursive:true,filter:file=>!file.startsWith(path.join(root,'before-source'))});fs.writeFileSync(path.join(dest,'host.json'),JSON.stringify({requests,hosts:logs.map(h=>({pid:h.child.pid,out:h.out,err:h.err,exit:h.exit}))},null,2));}fs.rmSync(root,{recursive:true,force:true});}};
 f.initial=await start('new');return f;
}
it('cold native form preserves original task/step and immutable waiting canonical through final receipt',async()=>{
 const f=await fixture('cold-original');try{
  expect(f.initial.runs).toEqual([]);expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled();
  expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);expect(waiting.runs[0].actors.find((a:any)=>a.agent_id==='policy')).toMatchObject({terminal:'blocked',reason:'waiting_user'});
  const run=waiting.runs[0],execution=run.execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy'),step=waiting.workflow.steps.find((s:any)=>s.id===execution.owner.workflowStepId);
  expect(step.status).toBe('blocked');expect(step.completed_at).toBeUndefined();expect(step.attempts.at(-1).status).toBe('running');
  const originalCanonical=run.execution_ledger.parentResults.find((r:any)=>r.invocation.toolUseId==='native-policy-call');expect(originalCanonical.result.content).toContain('blocked-on-form');
  expect(execution.nativeForm.formId).toBe(waiting.messages.find((m:any)=>m.form).form.form_id);
  await f.stop();const boot=await f.start('restart');expect(boot.runs[0].actors.find((a:any)=>a.agent_id==='policy').reason).toBe('waiting_user');
  expect((await f.command({op:'confirm'})).ok).toBe(true);expect((await f.command({op:'answer'})).ok).toBe(true);const final=await f.settled();
  const end=final.runs[0],receipt=end.execution_ledger.executions.find((e:any)=>e.owner.executionId===execution.owner.executionId);
  expect(end.status).toBe('completed');expect(receipt.owner).toEqual(execution.owner);expect(receipt.nativeForm.receipt.status).toBe('completed');
  expect(end.execution_ledger.parentResults.find((r:any)=>r.invocation.toolUseId==='native-policy-call')).toEqual(originalCanonical);
  expect(final.tasks.find((t:any)=>t.taskId===execution.owner.observedTaskId).status).toBe('completed');expect(final.workflow.steps.find((s:any)=>s.id===step.id).result_summary).toContain('Policy checked');
  expect(final.workflow.status).toBe('running');expect(end.owner_final_delivery_step_id).toBeTruthy();expect(end.actors.find((a:any)=>a.agent_id==='math').attempts).toBe(1);
  const count=f.requests.length;expect((await f.command({op:'answer'})).ok).toBe(true);expect(f.requests).toHaveLength(count);
 }finally{await f.cleanup();}
},30000);

it.each(['crash-result','crash-receipt','crash-resume'])('repairs only the original durable native result after %s',async kind=>{
 const f=await fixture(kind);try{
  expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled();expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);
  const original=waiting.runs[0],execution=original.execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy');
  expect((await f.command({op:'confirm'})).ok).toBe(true);await f.command({op:'arm',kind});await f.command({op:'answer',allowCrash:true});
  expect((await f.waitExit()).code).toBe(79);expect(f.checkpoint()).toMatchObject({kind});
  const boot=await f.start('recover-'+kind);expect(boot.runs[0].actors.find((a:any)=>a.agent_id==='owner').terminal).toBe('pending');
  if(kind==='crash-result')for(const kind of ['form','values','task','attempt','attempt-terminal','step-terminal','claim'])expect(await f.command({op:'deny-proof',kind})).toMatchObject({denied:true});
  const policyCount=()=>f.requests.filter(r=>JSON.stringify(r.messages).includes('NATIVE_FORM_FIXTURE_policy')).length;
  const before=policyCount();expect(before).toBe(2);
  expect((await f.command({op:'answer'})).ok).toBe(true);const final=await f.settled(),run=final.runs[0];expect(run.status).toBe('completed');expect(policyCount()).toBe(before);
  const e=run.execution_ledger.executions.find((e:any)=>e.owner.executionId===execution.owner.executionId);expect(e.owner).toEqual(execution.owner);expect(e.nativeForm.receipt.status).toBe('completed');
  expect(final.tasks.filter((t:any)=>t.taskId===execution.owner.observedTaskId)).toHaveLength(1);expect(final.tasks.find((t:any)=>t.taskId===execution.owner.observedTaskId).status).toBe('completed');
  expect(final.messages.filter((m:any)=>m.id===e.nativeForm.receipt.resumeMessageId)).toHaveLength(1);expect(run.actors.find((a:any)=>a.agent_id==='math').attempts).toBe(1);
 }finally{await f.cleanup();}
},30000);
it('revocation at the native receipt temporary write prevents accounting and parent resume',async()=>{
 const f=await fixture('revoke-receipt');try{
  expect((await f.command({op:'send'})).ok).toBe(true);await f.settled();expect((await f.command({op:'confirm'})).ok).toBe(true);await f.command({op:'arm',kind:'revoke-receipt'});
  expect((await f.command({op:'answer'})).ok).toBe(true);const end=await f.settled(),run=end.runs[0];expect(f.checkpoint()).toMatchObject({kind:'revoke-receipt'});
  expect(run.execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy').nativeForm.receipt).toBeUndefined();expect(run.actors.find((a:any)=>a.agent_id==='policy').terminal).not.toBe('done');
  expect(run.owner_final_delivery_step_id).toBeUndefined();expect(end.messages.some((m:any)=>m.id.startsWith('form-resume-'))).toBe(false);
 }finally{await f.cleanup();}
},20000);
it('stopping the newly nonterminal native form preserves the sibling and rejects late confirmation',async()=>{
 const f=await fixture('stop-waiting');try{
  expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled();expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);
  await f.command({op:'stop'});const before=f.requests.length;expect((await f.command({op:'confirm'})).ok).toBe(false);const end=await f.command({op:'snapshot'});
  expect(end.runs[0].status).toBe('stopped');expect(end.runs[0].actors.find((a:any)=>a.agent_id==='math').terminal).toBe('done');expect(end.messages.find((m:any)=>m.form).form.submitted).toBe(false);expect(f.requests).toHaveLength(before);
 }finally{await f.cleanup();}
},20000);

// Deliberately failing historical control. Opt-in only; current candidate runs
// never execute old source or count this expected failure as a green test.
it.skipIf(process.env.COGSEED_NATIVE_FORM_OLD_CONTROL!=='1')('before-source control reaches a real waiting form and reproduces premature completed step',async()=>{
 const f=await fixture('before-source-control',true);try{
  expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled();
  expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);expect(waiting.runs[0].actors.find((a:any)=>a.agent_id==='policy')).toMatchObject({terminal:'blocked',reason:'waiting_user'});
  const e=waiting.runs[0].execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy');
  expect(waiting.runs[0].execution_ledger.parentResults.find((r:any)=>r.invocation.toolUseId==='native-policy-call').result.content).toContain('blocked-on-form');
  expect(waiting.workflow.steps.find((s:any)=>s.id===e.owner.workflowStepId).status).toBe('blocked');
 }finally{await f.cleanup();}
},20000);


it.each(['disable','unchanged'])('SPEC final-append authority prevents revoked publication: %s',async action=>{
 const f=await fixture('spec-final-append-'+action);try{
  expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled();expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);
  expect((await f.command({op:'confirm'})).ok).toBe(true);expect((await f.command({op:'answer'})).ok).toBe(true);
  await until(()=>f.requests.filter(r=>JSON.stringify(r.messages).includes('NATIVE_FORM_FIXTURE_policy')).length,n=>n===2,'policy final request');
  await f.command({op:'hold-final-append'});expect(await until(()=>f.heldFinal(),Boolean,'actual final append waiting')).toMatchObject({stage:'actual-main-line-lock-wait'});
  const held=await f.command({op:'snapshot'}),owner=held.runs[0].execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy').owner;
  expect(held.messages.some((m:any)=>m.turn_id===held.runs[0].execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy').nativeForm.admission.turnId&&m.terminal_status==='completed')).toBe(false);
  await f.command({op:'release-final-append',revoke:action==='unchanged'?undefined:action});
  const final=await f.settled(),run=final.runs[0],execution=run.execution_ledger.executions.find((e:any)=>e.owner.executionId===owner.executionId);
  if(action==='disable'){
    expect(f.publishedFinal()).toBeNull();expect(final.messages.filter((m:any)=>m.turn_id===execution.nativeForm.admission.turnId&&m.terminal_status==='completed')).toEqual([]);
    expect(execution.nativeForm.receipt).toBeUndefined();expect(run.owner_final_delivery_step_id).toBeUndefined();
  }else{
    expect(f.publishedFinal().row.terminal_status).toBe('completed');expect(execution.nativeForm.receipt.status).toBe('completed');expect(run.status).toBe('completed');
    expect(run.owner_final_delivery_step_id).toBeTruthy();expect(execution.owner).toEqual(owner);
  }
 }finally{await f.cleanup();}
},20000);

it.each(['padded','file'])('SPEC canonical summary preserves raw native result and closes receipt: %s',async kind=>{
 const f=await fixture('spec-summary-'+kind);try{
  expect((await f.command({op:'send',produced:kind==='file'})).ok).toBe(true);const waiting=await f.settled();expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);
  const original=waiting.runs[0].execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy');
  expect((await f.command({op:'confirm'})).ok).toBe(true);expect((await f.command({op:'answer'})).ok).toBe(true);const final=await f.settled();
  const execution=final.runs[0].execution_ledger.executions.find((e:any)=>e.owner.executionId===original.owner.executionId),admission=execution.nativeForm.admission;
  const message=final.messages.find((m:any)=>m.from==='policy'&&m.turn_id===admission.turnId&&m.turn_end&&!m.form);
  expect(message.terminal_status).toBe('completed');
  // The real upstream path trims the provider padding before this durable DTO.
  if(kind==='padded')expect(message.text).toBe('Policy checked month 2026-11.');
  else{
    expect(message.text).toBe('');expect(message.produced).toHaveLength(1);expect(fs.readFileSync(message.produced[0],'utf8')).toBe('Synthetic fixture payload.\n');
    const publication=f.requests.flatMap(r=>r.messages).find((m:any)=>m.role==='tool'&&m.tool_call_id==='native-spec-file-publish');
    expect(JSON.parse(publication.content)).toEqual({published:1,requested:1});
  }
  const step=final.workflow.steps.find((s:any)=>s.id===original.owner.workflowStepId);expect(step.result_summary).toBe(kind==='padded'?message.text.trim():'(empty result)');
  expect(execution.nativeForm.receipt).toMatchObject({messageId:message.id,status:'completed'});expect(execution.owner).toEqual(original.owner);expect(final.runs[0].status).toBe('completed');
  const count=f.requests.length;expect((await f.command({op:'answer'})).ok).toBe(true);expect(f.requests).toHaveLength(count);
 }finally{await f.cleanup();}
},20000);

it('SPEC canonical summary never substitutes for exact raw native result authority',async()=>{
 const f=await fixture('spec-summary-file-raw-change');try{
  expect((await f.command({op:'send',produced:true})).ok).toBe(true);const waiting=await f.settled();expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);
  expect((await f.command({op:'confirm'})).ok).toBe(true);await f.command({op:'arm-raw-result-change'});expect((await f.command({op:'answer'})).ok).toBe(true);
  const final=await f.settled(),run=final.runs[0],e=run.execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy');
  expect(f.rawChanged()).toEqual({before:'',after:' ',summary:'(empty result)'});expect(e.nativeForm.receipt).toBeUndefined();expect(run.owner_final_delivery_step_id).toBeUndefined();
  expect(run.actors.find((a:any)=>a.agent_id==='policy').terminal).not.toBe('done');
  const m=final.messages.find((m:any)=>m.turn_id===e.nativeForm.admission.turnId&&m.from==='policy'&&m.turn_end);expect(m.text).toBe(' ');
  expect(fs.readFileSync(m.produced[0],'utf8')).toBe('Synthetic fixture payload.\n');
 }finally{await f.cleanup();}
},20000);

it('SPEC explicit failed native form with real produced file and empty body closes as failed',async()=>{
 const f=await fixture('spec-summary-file-failure');try{
  expect((await f.command({op:'send',produced:true})).ok).toBe(true);const waiting=await f.settled();expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);
  const original=waiting.runs[0].execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy');
  const canonical=waiting.runs[0].execution_ledger.parentResults.find((r:any)=>r.invocation.toolUseId==='native-policy-call');
  expect(canonical.result.content).toContain('blocked-on-form');
  expect((await f.command({op:'confirm'})).ok).toBe(true);expect((await f.command({op:'answer'})).ok).toBe(true);const final=await f.settled(),run=final.runs[0];
  const execution=run.execution_ledger.executions.find((e:any)=>e.owner.executionId===original.owner.executionId),admission=execution.nativeForm.admission;
  const message=final.messages.find((m:any)=>m.from==='policy'&&m.turn_id===admission.turnId&&m.turn_end&&!m.form);
  // Establish actual host semantics and actual file receipts BEFORE the status assertion.
  expect(message.terminal_status).toBe('failed');expect(message.text).toBe('');expect(message.produced).toHaveLength(1);
  expect(fs.readFileSync(message.produced[0],'utf8')).toBe('Synthetic fixture payload.\n');
  const publication=f.requests.flatMap(r=>r.messages).find((m:any)=>m.role==='tool'&&m.tool_call_id==='native-spec-file-publish');
  expect(JSON.parse(publication.content)).toEqual({published:1,requested:1});
  const step=final.workflow.steps.find((s:any)=>s.id===original.owner.workflowStepId);
  expect(step.status).toBe('failed');expect(step.result_summary).toBe('(empty result)');expect(step.attempts.at(-1).status).toBe('failed');
  expect(final.tasks.find((t:any)=>t.taskId===original.owner.observedTaskId).status).toBe('failed');
  expect(execution.nativeForm.receipt).toMatchObject({messageId:message.id,status:'failed'});expect(execution.owner).toEqual(original.owner);
  expect(run.actors.find((a:any)=>a.agent_id==='policy')).toMatchObject({terminal:'failed',produced:{artifacts:message.produced}});
  expect(run.status).not.toBe('completed');expect(run.execution_ledger.parentResults.find((r:any)=>r.invocation.toolUseId==='native-policy-call')).toEqual(canonical);
  const count=f.requests.length;expect((await f.command({op:'answer'})).ok).toBe(true);expect(f.requests).toHaveLength(count);
 }finally{await f.cleanup();}
},20000);


it.each(['text','produced','missing-proof','unchanged'])('QUALITY stored receipt replay binds original exact wire result: %s',async mutation=>{
 const f=await fixture('spec-summary-file-quality-'+mutation);try{
  expect((await f.command({op:'send',produced:true})).ok).toBe(true);const waiting=await f.settled();expect(waiting.messages.filter((m:any)=>m.form)).toHaveLength(1);
  expect((await f.command({op:'confirm'})).ok).toBe(true);await f.command({op:'arm',kind:'crash-receipt'});await f.command({op:'answer',allowCrash:true});
  expect((await f.waitExit()).code).toBe(79);expect(f.checkpoint()).toMatchObject({kind:'crash-receipt'});
  const chats=path.join(f.root,'data/native-form-fixture/cloud/chats'),runFile=path.join(chats,waiting.cid,'runs',waiting.runs[0].run_id+'.json');
  const run=JSON.parse(fs.readFileSync(runFile,'utf8')),execution=run.execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy');
  const originalReceipt=structuredClone(execution.nativeForm.receipt);expect(originalReceipt.status).toBe('completed');expect(originalReceipt.resultSha256).toMatch(/^[a-f0-9]{64}$/);expect(execution.owner.observedTaskId).toBeTruthy();
  const messageFile=path.join(chats,waiting.cid+'.jsonl'),rows=fs.readFileSync(messageFile,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const message=rows.find((m:any)=>m.id===originalReceipt.messageId);expect(message.text).toBe('');expect(message.produced).toHaveLength(1);
  if(mutation==='text')message.text=' ';
  else if(mutation==='produced')message.produced=[];
  else if(mutation==='missing-proof'){delete execution.nativeForm.receipt.resultSha256;fs.writeFileSync(runFile,JSON.stringify(run,null,2));}
  if(mutation==='text'||mutation==='produced')fs.writeFileSync(messageFile,rows.map(m=>JSON.stringify(m)).join('\n')+'\n');
  const expectedReceipt=structuredClone(execution.nativeForm.receipt),beforeRequests=f.requests.length;
  const boot=await f.start('quality-recover-'+mutation);expect(boot.pid).not.toBe(f.initial.pid);expect(f.requests).toHaveLength(beforeRequests);
  const replay=await f.command({op:'answer'});
  if(mutation==='unchanged'){
    expect(replay.ok).toBe(true);const final=await f.settled(),end=final.runs[0].execution_ledger.executions.find((e:any)=>e.owner.executionId===execution.owner.executionId);
    expect(final.runs[0].status).toBe('completed');expect(end.nativeForm.receipt).toEqual(originalReceipt);expect(end.owner).toEqual(execution.owner);
    expect(final.messages.filter((m:any)=>m.id===originalReceipt.resumeMessageId)).toHaveLength(1);
    const events=await f.command({op:'native-events'});expect(events.events.filter((e:any)=>e.type==='task.completed')).toHaveLength(1);
    const afterRequests=f.requests.length;expect((await f.command({op:'answer'})).ok).toBe(true);expect(f.requests).toHaveLength(afterRequests);
  }else{
    expect(replay.ok).toBe(false);expect(f.requests).toHaveLength(beforeRequests);const final=await f.command({op:'snapshot'});
    expect(final.runs).toHaveLength(1);const end=final.runs[0].execution_ledger.executions.find((e:any)=>e.owner.executionId===execution.owner.executionId);
    expect(end.nativeForm.receipt).toEqual(expectedReceipt);expect(end.owner).toEqual(execution.owner);
    expect(final.runs[0].actors.find((a:any)=>a.agent_id==='policy').dispatched).toEqual(run.actors.find((a:any)=>a.agent_id==='policy').dispatched);
    expect(final.tasks.find((t:any)=>t.taskId===execution.owner.observedTaskId).status).toBe('completed');
    expect(final.messages.some((m:any)=>m.id===originalReceipt.resumeMessageId)).toBe(false);
    if(mutation==='missing-proof')expect(end.nativeForm.receipt.resultSha256).toBeUndefined();
  }
 }finally{await f.cleanup();}
},30000);

it('QUALITY same PID native retry repairs an uncertain terminal event before receipt and parent',async()=>{
 const f=await fixture('quality-same-pid-event');try{
  expect((await f.command({op:'send'})).ok).toBe(true);await f.settled();expect((await f.command({op:'confirm'})).ok).toBe(true);
  await f.command({op:'arm-event-append-uncertainty'});expect((await f.command({op:'answer'})).ok).toBe(true);
  const pending=await until(()=>f.command({op:'native-events'}),s=>s.task.status==='completed'&&!!f.eventFailureHeld()&&!!f.eventFault(),'actual append fault and generic failure read held');
  expect(f.eventFault()).toMatchObject({pid:f.initial.pid,osCode:'EBADF',realAppendDelegated:true,terminalJsonStatus:'completed',taskId:pending.task.taskId});
  expect(pending.pid).toBe(f.initial.pid);expect(pending.task.status).toBe('completed');expect(pending.form.receipt).toBeUndefined();
  expect(pending.events.filter((e:any)=>e.type==='task.completed')).toEqual([]);expect(pending.actor.terminal).toBe('pending');
  const beforePolicy=f.requests.filter(r=>JSON.stringify(r.messages).includes('NATIVE_FORM_FIXTURE_policy')).length;
  expect((await f.command({op:'answer'})).ok).toBe(true);const events=await f.command({op:'native-events'});
  expect(events.events.filter((e:any)=>e.type==='task.completed')).toHaveLength(1);
  await f.command({op:'release-event-failure'});const final=await f.settled();
  expect(events.pid).toBe(f.initial.pid);expect(events.events.filter((e:any)=>e.type==='task.completed')).toHaveLength(1);
  const event=events.events.find((e:any)=>e.type==='task.completed');expect(event.payload).toEqual({source:'group-chat',formRequestId:events.form.admission.requestId});
  expect(event).toMatchObject({taskId:pending.task.taskId,sessionId:pending.task.sessionId,conversationId:final.cid,agentId:'policy',runId:pending.runId});
  expect(final.runs[0].status).toBe('completed');expect(final.messages.filter((m:any)=>m.id===events.form.receipt.resumeMessageId)).toHaveLength(1);
  expect(events.form.receipt).toMatchObject({messageId:pending.task.groupChatMessageId,status:'completed'});expect(events.owner).toEqual(pending.owner);
  expect(f.requests.filter(r=>JSON.stringify(r.messages).includes('NATIVE_FORM_FIXTURE_policy'))).toHaveLength(beforePolicy);
  const beforeRequests=f.requests.length;expect((await f.command({op:'answer'})).ok).toBe(true);expect(f.requests).toHaveLength(beforeRequests);
  expect((await f.command({op:'native-events'})).events.filter((e:any)=>e.type==='task.completed')).toHaveLength(1);
 }finally{await f.cleanup();}
},30000);


it.each(['authorized','disabled'])('QUALITY SPEC boot does not poison owed native event: %s',async scope=>{
 const f=await fixture('quality-spec-boot-'+scope);try{
  expect((await f.command({op:'send'})).ok).toBe(true);await f.settled();expect((await f.command({op:'confirm'})).ok).toBe(true);
  await f.command({op:'arm-event-append-uncertainty'});expect((await f.command({op:'answer'})).ok).toBe(true);
  const pending=await until(()=>f.command({op:'native-events'}),s=>s.task.status==='completed'&&!!f.eventFailureHeld()&&!!f.eventFault(),'actual uncertainty before process death');
  expect(f.eventFault()).toMatchObject({pid:f.initial.pid,osCode:'EBADF',realAppendDelegated:true,terminalJsonStatus:'completed'});
  expect(pending.actor.terminal).toBe('pending');expect(pending.form.receipt).toBeUndefined();expect(pending.events.filter((e:any)=>e.type==='task.completed')).toEqual([]);
  if(scope==='disabled')await f.command({op:'disable-policy'});
  const before=f.requests.length,policyCount=f.requests.filter(r=>JSON.stringify(r.messages).includes('NATIVE_FORM_FIXTURE_policy')).length;
  await f.stop();const boot=await f.start('quality-spec-boot-'+scope);expect(boot.pid).not.toBe(pending.pid);expect(f.requests).toHaveLength(before);
  const bootEvents=await f.command({op:'native-events'});expect(bootEvents.form.receipt).toBeUndefined();expect(bootEvents.owner).toEqual(pending.owner);
  const replay=await f.command({op:'answer'});
  if(scope==='authorized'){
    // In RED the actual boot has appended {}, and this explicit owning retry
    // fails the existing exact lifecycle event conflict check.
    expect(replay.ok).toBe(true);expect(bootEvents.events.filter((e:any)=>e.type==='task.completed')).toEqual([]);
    expect(bootEvents.actor.terminal).toBe('pending');const final=await f.settled(),events=await f.command({op:'native-events'});
    expect(final.runs[0].status).toBe('completed');expect(events.owner).toEqual(pending.owner);
    expect(events.events.filter((e:any)=>e.type==='task.completed')).toEqual([expect.objectContaining({taskId:pending.task.taskId,sessionId:pending.task.sessionId,
      conversationId:final.cid,agentId:'policy',runId:pending.runId,payload:{source:'group-chat',formRequestId:pending.form.admission.requestId}})]);
    expect(events.form.receipt).toMatchObject({messageId:pending.task.groupChatMessageId,status:'completed',resultSha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(final.messages.filter((m:any)=>m.id===events.form.receipt.resumeMessageId)).toHaveLength(1);
    expect(f.requests.filter(r=>JSON.stringify(r.messages).includes('NATIVE_FORM_FIXTURE_policy'))).toHaveLength(policyCount);
    const count=f.requests.length;expect((await f.command({op:'answer'})).ok).toBe(true);expect(f.requests).toHaveLength(count);
    expect((await f.command({op:'native-events'})).events.filter((e:any)=>e.type==='task.completed')).toHaveLength(1);
  }else{
    expect(replay.ok).toBe(false);expect(f.requests).toHaveLength(before);
    const events=await f.command({op:'native-events'});expect(events.form.receipt).toBeUndefined();expect(events.actor.terminal).not.toBe('done');
    expect(events.events.filter((e:any)=>e.type==='task.completed')).toEqual([]);expect(events.owner).toEqual(pending.owner);
  }
 }finally{await f.cleanup();}
},30000);


it('QUALITY SPEC boot keeps ordinary non-form group-chat default event repair',async()=>{
 const f=await fixture('quality-spec-boot-ordinary');try{
  await f.command({op:'arm-ordinary-boot-uncertainty'});await f.command({op:'send',allowCrash:true});expect((await f.waitExit()).code).toBe(79);
  const fault=f.ordinaryFault();expect(fault).toMatchObject({pid:f.initial.pid,osCode:'EBADF',realAppendDelegated:true,terminalJsonStatus:'completed'});
  const chats=path.join(f.root,'data/native-form-fixture/cloud/chats'),runFile=path.join(chats,f.initial.cid,'runs',fault.runId+'.json');
  const run=JSON.parse(fs.readFileSync(runFile,'utf8')),execution=run.execution_ledger.executions.find((e:any)=>e.owner.observedTaskId===fault.taskId);
  expect(execution.kind).toBe('native');expect(execution.owner.actorId).toBe('math');expect(execution.nativeForm).toBeUndefined();
  expect(fault.eventFile.startsWith(f.root+path.sep)).toBe(true);
  const readEvents=()=>fs.readFileSync(fault.eventFile,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  expect(readEvents().filter((e:any)=>e.type==='task.completed')).toEqual([]);
  const count=f.requests.length;const boot=await f.start('quality-spec-ordinary');expect(boot.pid).not.toBe(fault.pid);expect(f.requests).toHaveLength(count);
  expect(readEvents().filter((e:any)=>e.type==='task.completed')).toEqual([expect.objectContaining({taskId:fault.taskId,type:'task.completed',payload:{},runId:fault.runId,agentId:'math'})]);
  const task=boot.tasks.find((t:any)=>t.taskId===fault.taskId);expect(task.status).toBe('completed');
 }finally{await f.cleanup();}
},30000);


it.each(['metadata','disabled'])('ACTUAL CLIENT native receipt excludes unrelated reconcile from authority: %s',async kind=>{
 const f=await fixture('actual-client-catalog-'+kind);try{
  await f.command({op:'prepare-unrelated-catalog'});expect((await f.command({op:'send'})).ok).toBe(true);const waiting=await f.settled();
  const original=waiting.runs[0].execution_ledger.executions.find((e:any)=>e.owner.actorId==='policy'),canonical=waiting.runs[0].execution_ledger.parentResults.find((r:any)=>r.invocation.toolUseId==='native-policy-call');
  expect((await f.command({op:'confirm'})).ok).toBe(true);await f.command({op:'arm-catalog-reconcile',disable:kind==='disabled'});
  expect((await f.command({op:'answer'})).ok).toBe(true);const final=await f.settled(),run=final.runs[0],e=run.execution_ledger.executions.find((e:any)=>e.owner.executionId===original.owner.executionId);
  const changed=f.catalogReconciled();expect(changed).toBeTruthy();expect(changed.reconciled).toMatchObject({pulled_agents:0,pulled_skills:0,patched_skills:1,failed:[]});
  expect(changed.before.installed_at).toBe(1);expect(changed.after.installed_at).toBe(2);
  const {installed_at:beforeTime,...beforeRest}=changed.before,{installed_at:afterTime,...afterRest}=changed.after;expect(afterRest).toEqual(beforeRest);
  const task=final.tasks.find((t:any)=>t.taskId===original.owner.observedTaskId);expect(task.status).toBe('completed');expect(changed.event.payload).toEqual({source:'group-chat',formRequestId:e.nativeForm.admission.requestId});
  const message=final.messages.find((m:any)=>m.id===task.groupChatMessageId);expect(message).toMatchObject({from:'policy',terminal_status:'completed',turn_end:true,text:'Policy checked month 2026-11.'});
  if(kind==='metadata'){
    // RED must first reach the same durable task+event/result but no receipt.
    expect(e.nativeForm.receipt).toMatchObject({messageId:message.id,status:'completed',resultSha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(run.status).toBe('completed');expect(final.messages.filter((m:any)=>m.id===e.nativeForm.receipt.resumeMessageId)).toHaveLength(1);
    expect(run.owner_final_delivery_step_id).toBeTruthy();const count=f.requests.length;expect((await f.command({op:'answer'})).ok).toBe(true);expect(f.requests).toHaveLength(count);
  }else{
    expect(e.nativeForm.receipt).toBeUndefined();expect(run.actors.find((a:any)=>a.agent_id==='policy').terminal).not.toBe('done');
    expect(run.owner_final_delivery_step_id).toBeUndefined();expect(final.messages.some((m:any)=>m.id.startsWith('form-resume-'))).toBe(false);
  }
  expect(e.owner).toEqual(original.owner);expect(run.execution_ledger.parentResults.find((r:any)=>r.invocation.toolUseId==='native-policy-call')).toEqual(canonical);
 }finally{await f.cleanup();}
},30000);
