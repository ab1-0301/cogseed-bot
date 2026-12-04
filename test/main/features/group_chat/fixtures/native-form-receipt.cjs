/** Actual Main/SDK/bus in a fresh OS process; temp-only synthetic account. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const [root,endpoint,mode]=process.argv.slice(2),repo='/Users/sudai/cogseed-bot';
if(process.cwd()!==repo||!root.startsWith(require('node:os').tmpdir()))throw new Error('fixture scope');
Object.assign(process.env,{NODE_ENV:'test',COGSEED_WORKSPACE_ROOT:path.join(root,'data'),COGSEED_VARIANT_BASE_DIR:root,CORE_AGENT_AUTH_DIR:path.join(root,'auth'),COGSEED_RUNTIME_VARIANT:'cogseed',COGSEED_P3394_WAKE_GATE:'0'});
const load=Module._load;Module._load=function(name,...rest){if(name==='electron')return{app:{isPackaged:false,getPath:()=>path.join(root,'desktop'),getVersion:()=> 'fixture',on(){},once(){}},BrowserWindow:class{static getAllWindows(){return[];}},ipcMain:{handle(){},on(){}},nativeTheme:{shouldUseDarkColors:false}};return load.call(this,name,...rest);};
require('tsx/cjs');const sourceRepo=process.env.COGSEED_NATIVE_FORM_SOURCE||repo;const src=n=>require(path.join(sourceRepo,'src/main',n)),uid='native-form-fixture';
const put=(n,v)=>{const p=path.join(root,n+'.json');fs.writeFileSync(p+'.tmp',JSON.stringify(v,null,2));fs.renameSync(p+'.tmp',p);};
async function main(){
 src('features/users.ts').activateUser(uid);const paths=src('paths.ts');let cid;
 if(mode==='new'){
  fs.writeFileSync(paths.userAuthProfilesFile(uid),JSON.stringify({version:4,profiles:{'openai-compatible:form':{type:'api_key',provider:'openai-compatible',key:'fixture',baseUrl:endpoint+'/v1',createdAt:1}},entries:[{entryId:'form-entry',profileId:'openai-compatible:form',provider:'openai-compatible',model:'form-script',createdAt:1}]}));
  for(const id of ['owner','math','policy']){const d=paths.agentDir(uid,id);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'agent.json'),JSON.stringify({agent_id:id,name:id,workflow:'NATIVE_FORM_FIXTURE_'+id,created_at:'t',updated_at:'t'}));}
  cid=(await src('features/personal_bot.ts').openPersonalBotConversation(uid,{agentId:'owner',mode:'new'})).conversation_id;
  await src('features/chats.ts').updateConversation(uid,cid,{title:'Native form fixture',title_manually_set:true});put('identity',{cid});
 }else cid=JSON.parse(fs.readFileSync(path.join(root,'identity.json'))).cid;
 const facade=src('features/group_chat/index.ts'),bus=src('features/group_chat/bus.ts'),store=src('features/group_chat/run_store.ts');
 if(mode!=='new')await src('features/cogseed_backend/boot-recovery.ts').recoverCogSeedTasksAtBoot(uid);
 const snapshot=async()=>{
  const layout=src('util/project-layout.ts').conversationLayout(uid,cid),runs=await Promise.all((await store.listRunIds(uid,cid)).map(id=>store.readRun(uid,cid,id)));
  const tasks=(await src('features/cogseed_backend/task-store.ts').listCogSeedTasks(uid)).filter(t=>t.conversationId===cid);
  return{pid:process.pid,cid,runs,tasks,workflow:await src('features/group_chat/collaboration.ts').readActiveWorkflowRun(uid,cid),state:await src('features/group_chat/state.ts').readState(uid,cid),messages:fs.existsSync(layout.messageFile)?fs.readFileSync(layout.messageFile,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[],quiescent:bus.isQuiescent(uid,cid)};
 };
 let releaseFinal,heldFinal,releaseEventFailure;
 put('ready-'+mode,await snapshot());
 for(let n=1;;n++){
  const file=path.join(root,'command-'+mode+'-'+n+'.json');while(!fs.existsSync(file))await new Promise(r=>setTimeout(r,5));
  const c=JSON.parse(fs.readFileSync(file));try{let value;
   if(c.op==='send')value=await facade.send({userId:uid,cid,text:'Synthetic native form: math then policy asks month; owner delivers after answer.'+(c.produced?' After the original form answer, policy may write and publish only spec-fixture/result.txt containing the synthetic fixture payload.':''),recipient_agent_id:'owner',member_agent_ids:['math','policy'],mention_agent_ids:['math','policy'],submit_request_id:'initial-form-request'});
   else if(c.op==='snapshot')value=await snapshot();
   else if(c.op==='disable-policy'){src('features/component_enabled.ts').setAgentEnabled(uid,'policy',false);value=true;}
   else if(c.op==='confirm'){const s=await snapshot(),m=s.messages.find(m=>m.form);value=await facade.markFormSubmittedAndDispatch({userId:uid,cid,msgId:m.id,formId:m.form.form_id,values:{month:'2026-11'}});put('confirmed',value);}
   else if(c.op==='answer'){const answer=JSON.parse(fs.readFileSync(path.join(root,'confirmed.json'))).submission;value=await facade.send({userId:uid,cid,text:answer.text,recipient_agent_id:'policy',recipient_origin:'user_selection',submit_request_id:answer.submit_request_id});}
   else if(c.op==='hold-final-append'){
    const messageFile=src('util/project-layout.ts').conversationLayout(uid,cid).messageFile;
    const prototype=require('async-mutex').Mutex.prototype,original=prototype.runExclusive;let selected,select=true,held=false;
    prototype.runExclusive=function(fn,...args){
      if(select){selected=this;select=false;}
      else if(this===selected&&held){const stack=new Error().stack;
        if(stack.includes('appendJsonlAtomic'))put('held-final-append',{stage:'actual-main-line-lock-wait',stack});}
      return original.call(this,fn,...args);
    };
    let acquired;const ready=new Promise(r=>acquired=r);
    heldFinal=src('storage.ts').withJsonlLineLock(messageFile,async()=>{
      held=true;put('final-lock-held',{stage:'main-line-lock-held'});acquired();
      await new Promise(r=>releaseFinal=r);
    });await ready;
    const fsp=require('node:fs/promises'),append=fsp.appendFile;
    fsp.appendFile=async function(file,data,...rest){const value=await append.call(this,file,data,...rest);
      if(String(file)===messageFile){const row=JSON.parse(String(data));if(row.from==='policy'&&row.terminal_status==='completed'&&!row.form)put('published-native-result',{row});}
      return value;};
    value=true;
   }else if(c.op==='release-final-append'){
    if(c.revoke==='disable')src('features/component_enabled.ts').setAgentEnabled(uid,'policy',false);
    if(c.revoke==='form'){
      const layout=src('util/project-layout.ts').conversationLayout(uid,cid),rows=fs.readFileSync(layout.messageFile,'utf8').trim().split('\n').map(JSON.parse);
      rows.find(m=>m.form).form.values.month='2026-12';fs.writeFileSync(layout.messageFile,rows.map(m=>JSON.stringify(m)).join('\n')+'\n');
    }
    if(!releaseFinal)throw new Error('final append not held');releaseFinal();await heldFinal;value=true;
   }
   else if(c.op==='arm-raw-result-change'){
    const run=(await snapshot()).runs[0],e=run.execution_ledger.executions.find(e=>e.owner.actorId==='policy');
    const layout=src('util/project-layout.ts').conversationLayout(uid,cid),target=src('features/group_chat/collaboration.ts').collaborationPaths(uid,cid).runFile(e.owner.workflowRunId);
    const fsp=require('node:fs/promises'),rename=fsp.rename;let fired=false;
    fsp.rename=async function(from,to,...rest){const result=await rename.call(this,from,to,...rest);
      if(!fired&&String(to)===target){
        const step=JSON.parse(fs.readFileSync(to,'utf8')).steps.find(s=>s.id===e.owner.workflowStepId);
        if(step.status==='completed'){
          fired=true;const rows=fs.readFileSync(layout.messageFile,'utf8').trim().split('\n').map(JSON.parse);
          const admission=JSON.parse(fs.readFileSync(path.join(layout.groupDir,'runs',run.run_id+'.json'),'utf8')).execution_ledger.executions.find(x=>x.owner.executionId===e.owner.executionId).nativeForm.admission;
          const m=rows.find(m=>m.from==='policy'&&m.turn_id===admission.turnId&&m.turn_end&&!m.form);
          if(!m||m.text!=='')throw new Error('expected actual produced-only empty result before tamper');
          m.text=' ';fs.writeFileSync(layout.messageFile,rows.map(m=>JSON.stringify(m)).join('\n')+'\n');put('raw-result-changed',{before:'',after:m.text,summary:step.result_summary});
        }
      }return result;};value=true;
   }
   else if(c.op==='arm-ordinary-boot-uncertainty'){
    const paths=src('features/cogseed_backend/paths.ts'),fsp=require('node:fs/promises'),append=fsp.appendFile;let fired=false;
    fsp.appendFile=async function(file,data,...rest){
      let row;try{row=JSON.parse(String(data));}catch{}
      if(!fired&&row?.type==='task.completed'&&row.agentId==='math'&&row.payload?.source==='group-chat'
        &&String(file)===paths.cogseedTaskEventsFile(uid,row.taskId)){
        fired=true;const task=JSON.parse(fs.readFileSync(paths.cogseedTaskFile(uid,row.taskId),'utf8')),prior=fs.readFileSync(file);
        if(task.status!=='completed')throw new Error('ordinary real terminal JSON missing');
        try{await append.call(this,file,data,{encoding:'utf8',flag:'r'});throw new Error('expected actual ordinary OS append failure');}
        catch(error){if(error.code!=='EBADF')throw error;if(!fs.readFileSync(file).equals(prior))throw new Error('ordinary prior events changed');
          put('ordinary-event-append-uncertain',{pid:process.pid,osCode:error.code,realAppendDelegated:true,taskId:task.taskId,terminalJsonStatus:task.status,runId:task.groupChatRunId,eventFile:String(file)});
          // Crash at the actual event boundary; no terminal event or owning
          // completion authority has returned to the real native dispatch.
          process.exit(79);
        }
      }
      return append.call(this,file,data,...rest);
    };value=true;
   }
   else if(c.op==='prepare-unrelated-catalog'){
    const agentId='unrelated-catalog-agent',skillId='unrelated-catalog-skill',agentDir=paths.userMarketplaceAgentDir(uid,agentId),skillDir=paths.userMarketplaceSkillDir(uid,skillId);
    fs.mkdirSync(agentDir,{recursive:true});fs.mkdirSync(skillDir,{recursive:true});
    fs.writeFileSync(path.join(agentDir,'agent.json'),JSON.stringify({agent_id:agentId,name:'Unrelated synthetic catalog entry',workflow:'Never dispatched.',skill_list:[skillId],created_at:'t',updated_at:'t'}));
    fs.writeFileSync(path.join(skillDir,'SKILL.md'),'---\nname: unrelated-catalog-skill\ndescription: Synthetic never executed dependency.\n---\nNo execution.\n');
    const common={version:'1.0.0',published_at:1,updated_at:1,installed_at:1,create_uid:'',min_app_version:'',seed_source:'resource'};
    const agentRow={id:agentId,...common,agent_json_url:''},skillRow={id:skillId,...common,bundle_url:''};
    fs.writeFileSync(path.join(agentDir,'_install.json'),JSON.stringify(agentRow));fs.writeFileSync(path.join(skillDir,'_install.json'),JSON.stringify(skillRow));
    const installs=src('features/marketplace_installs.ts');await installs.addAgentInstall(uid,agentRow);await installs.addSkillInstall(uid,skillRow);
    const setup=await src('features/marketplace_reconcile.ts').reconcileInstalls(uid);
    if(setup.pulled_agents||setup.pulled_skills||setup.failed.length)throw new Error('catalog setup must stay local');
    put('catalog-fixture',{agentId,skillId,skillRow,target:path.join(skillDir,'_install.json')});value=true;
   }
   else if(c.op==='arm-catalog-reconcile'){
    const catalog=JSON.parse(fs.readFileSync(path.join(root,'catalog-fixture.json'),'utf8')),fsp=require('node:fs/promises'),write=fsp.writeFile,read=fs.readFileSync;
    const original=(await snapshot()).runs[0],execution=original.execution_ledger.executions.find(e=>e.owner.actorId==='policy');
    const readHashes=[];let fired=false;
    fs.readFileSync=function(file,...rest){const result=read.call(this,file,...rest);
      if(String(file)===catalog.target&&new Error().stack.includes('read-input-proof')){
        const hash=require('node:crypto').createHash('sha256').update(result).digest('hex');
        if(!readHashes.includes(hash))readHashes.push(hash);
        put('catalog-proof-input',{relativePath:path.relative(root,catalog.target),hashes:readHashes,distinctReads:readHashes.length});
      }return result;
    };
    fsp.writeFile=async function(file,data,...rest){const result=await write.call(this,file,data,...rest);
      if(!fired&&String(file).includes(original.run_id)&&String(data).includes('"resultSha256"')){
        fired=true;
        // The real receipt temporary write is durable, but storage has not
        // run its final synchronous fence/rename. Read the actual prior event.
        const eventFile=src('features/cogseed_backend/paths.ts').cogseedTaskEventsFile(uid,execution.owner.observedTaskId);
        const row=read.call(fs,eventFile,'utf8').trim().split('\n').map(JSON.parse).filter(e=>e.type==='task.completed').at(-1);
        if(!row?.payload?.formRequestId)throw new Error('exact owning terminal event must already exist');
        const before=JSON.parse(read.call(fs,catalog.target,'utf8'));
        await src('features/marketplace_installs.ts').addSkillInstall(uid,{...catalog.skillRow,installed_at:2});
        const reconciled=await src('features/marketplace_reconcile.ts').reconcileInstalls(uid);
        const after=JSON.parse(read.call(fs,catalog.target,'utf8'));
        if(c.disable)src('features/component_enabled.ts').setAgentEnabled(uid,'policy',false);
        put('catalog-reconciled',{stage:'actual-native-receipt-temp-write-before-final-fence',taskId:row.taskId,event:row,relativePath:path.relative(root,catalog.target),before,after,reconciled,disabled:!!c.disable});
      }return result;
    };value=true;
   }
   else if(c.op==='native-events'){
    const snapshotValue=await snapshot(),run=snapshotValue.runs[0],e=run.execution_ledger.executions.find(e=>e.owner.actorId==='policy');
    const file=src('features/cogseed_backend/paths.ts').cogseedTaskEventsFile(uid,e.owner.observedTaskId);
    value={pid:process.pid,quiescent:snapshotValue.quiescent,runId:run.run_id,owner:e.owner,form:e.nativeForm,
      actor:run.actors.find(a=>a.agent_id==='policy'),task:snapshotValue.tasks.find(t=>t.taskId===e.owner.observedTaskId),
      events:fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[]};
   }else if(c.op==='arm-event-append-uncertainty'){
    const run=(await snapshot()).runs[0],e=run.execution_ledger.executions.find(e=>e.owner.actorId==='policy');
    const paths=src('features/cogseed_backend/paths.ts'),target=paths.cogseedTaskEventsFile(uid,e.owner.observedTaskId),taskFile=paths.cogseedTaskFile(uid,e.owner.observedTaskId);
    const requestId=JSON.parse(fs.readFileSync(path.join(root,'confirmed.json'),'utf8')).submission.submit_request_id;
    const fsp=require('node:fs/promises'),append=fsp.appendFile,read=fsp.readFile;let fired=false,held=false;
    fsp.readFile=async function(file,...rest){
      // The failed native settlement has released its workflow/task locks.
      // Pause the existing generic failure projection's actual read, before
      // it can return and let worker failure accounting close the actor.
      if(fired&&!held&&String(file)===taskFile&&new Error().stack.includes('finishTask')){
        held=true;put('event-failure-held',{pid:process.pid,stage:'generic-failure-task-read-after-owning-uncertainty'});
        await new Promise(r=>releaseEventFailure=r);
      }
      return read.call(this,file,...rest);
    };
    fsp.appendFile=async function(file,data,...rest){
      if(!fired&&String(file)===target){const row=JSON.parse(String(data));
        if(row.type==='task.completed'&&row.taskId===e.owner.observedTaskId&&row.payload.formRequestId===requestId){
          fired=true;const task=JSON.parse(fs.readFileSync(taskFile,'utf8')),prior=fs.readFileSync(target);
          if(task.status!=='completed'||!task.groupChatMessageId)throw new Error('terminal JSON must exist before actual append fault');
          try{
            // Delegate to Node's real append on the real owning path. Its
            // read-only descriptor makes the actual OS write fail with EBADF.
            await append.call(this,file,data,{encoding:'utf8',flag:'r'});
            throw new Error('expected actual OS append failure');
          }catch(error){
            if(error.code!=='EBADF')throw error;
            if(!fs.readFileSync(target).equals(prior))throw new Error('fault unexpectedly changed prior event bytes');
            put('event-append-uncertain',{pid:process.pid,osCode:error.code,realAppendDelegated:true,terminalJsonStatus:task.status,
              taskId:task.taskId,messageId:task.groupChatMessageId,formRequestId:requestId,eventType:row.type});throw error;
          }
        }
      }return append.call(this,file,data,...rest);
    };value=true;
   }
   else if(c.op==='release-event-failure'){if(!releaseEventFailure)throw new Error('failure read not held');releaseEventFailure();value=true;}
   else if(c.op==='arm'){
    const fsp=require('node:fs/promises'),rename=fsp.rename,write=fsp.writeFile,append=fsp.appendFile;let fired=false;
    const run=(await snapshot()).runs[0],messageFile=src('util/project-layout.ts').conversationLayout(uid,cid).messageFile;
    fsp.writeFile=async function(file,data,...rest){const result=await write.call(this,file,data,...rest);
      if(!fired&&c.kind==='revoke-receipt'&&String(file).includes(run.run_id)&&String(data).includes('"resumeText"')){
        fired=true;src('features/component_enabled.ts').setAgentEnabled(uid,'policy',false);put('checkpoint',{kind:c.kind});
      }return result;};
    fsp.appendFile=async function(file,data,...rest){const result=await append.call(this,file,data,...rest);
      if(!fired&&['crash-result','crash-resume'].includes(c.kind)&&String(file)===messageFile){
        const m=JSON.parse(String(data));if(c.kind==='crash-result'&&m.from==='policy'&&m.turn_end&&m.terminal_status==='completed'&&!m.form
          || c.kind==='crash-resume'&&m.from==='policy'&&m.dispatch&&m.id.startsWith('form-resume-')){fired=true;put('checkpoint',{kind:c.kind});process.exit(79);}
      }return result;};
    fsp.rename=async function(from,to,...rest){const result=await rename.call(this,from,to,...rest);if(fired)return result;
      let hit=false;
      if(c.kind==='crash-receipt'&&String(to).endsWith('/runs/'+run.run_id+'.json'))hit=JSON.parse(fs.readFileSync(to)).execution_ledger.executions.some(e=>e.owner.actorId==='policy'&&e.nativeForm?.receipt);
      if(hit){fired=true;put('checkpoint',{kind:c.kind});process.exit(79);}return result;};value=true;
   }else if(c.op==='deny-proof'){
    const run=(await snapshot()).runs[0],e=run.execution_ledger.executions.find(e=>e.owner.actorId==='policy'),layout=src('util/project-layout.ts').conversationLayout(uid,cid);
    let file,change;
    if(c.kind==='task'){file=src('features/cogseed_backend/paths.ts').cogseedTaskFile(uid,e.owner.observedTaskId);change=d=>{d.groupChatWorkflowStepId='wrong-step';};}
    else if(['attempt','attempt-terminal','step-terminal'].includes(c.kind)){file=src('features/group_chat/collaboration.ts').collaborationPaths(uid,cid).runFile(e.owner.workflowRunId);change=d=>{const step=d.steps.find(s=>s.id===e.owner.workflowStepId);if(c.kind==='attempt')step.attempts.at(-1).attempt++;else if(c.kind==='attempt-terminal'){step.attempts.at(-1).status='failed';step.attempts.at(-1).completed_at='2030-01-01T00:00:00';}else{step.status='completed';step.result_summary='(empty result)';}};}
    else if(c.kind==='claim'){file=path.join(layout.groupDir,'submit-claims',e.nativeForm.admission.requestId+'.json');change=d=>{d.dispatch_turn_ids.policy='wrong-turn';};}
    else{file=layout.messageFile;change=d=>{const m=d.find(m=>m.id===e.nativeForm.messageId);if(c.kind==='form')m.form.form_id='wrong-form';else m.form.values.month='2026-12';};}
    const before=fs.readFileSync(file),jsonl=file===layout.messageFile,d=jsonl?before.toString().trim().split('\n').map(JSON.parse):JSON.parse(before);change(d);
    fs.writeFileSync(file,jsonl?d.map(r=>JSON.stringify(r)).join('\n')+'\n':JSON.stringify(d));
    try{const guard=await src('features/group_chat/form-continuation.ts').captureNativeFormProof(uid,e.owner,e.nativeForm);guard();value={denied:false};}catch(error){value={denied:true,error:String(error)};}finally{fs.writeFileSync(file,before);}
   }
   else if(c.op==='stop')value=await facade.abort(uid,cid);
   else if(c.op==='quit'){put('result-'+mode+'-'+n,{ok:true,value:true});break;}
   else throw new Error('unknown op');put('result-'+mode+'-'+n,{ok:true,value});
  }catch(e){put('result-'+mode+'-'+n,{ok:false,error:e.stack});}
 }
}
main().then(()=>process.exit(0)).catch(e=>{put('fatal-'+mode,{error:e.stack});process.exit(1);});
