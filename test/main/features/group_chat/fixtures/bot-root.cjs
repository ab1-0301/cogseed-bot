/** Real send/bus/SDK with inert Electron and a deterministic loopback provider. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const [root,endpoint]=process.argv.slice(2),repo='/Users/sudai/cogseed-bot',uid='bot-root-sdk-user';
require('node:assert/strict').equal(process.cwd(),repo);
Object.assign(process.env,{NODE_ENV:'test',COGSEED_WORKSPACE_ROOT:path.join(root,'data'),COGSEED_VARIANT_BASE_DIR:root,CORE_AGENT_AUTH_DIR:path.join(root,'auth'),COGSEED_RUNTIME_VARIANT:'cogseed',COGSEED_P3394_WAKE_GATE:'0'});
const load=Module._load;
Module._load=function(name,...args){if(name==='electron')return{app:{isPackaged:false,getPath:()=>path.join(root,'desktop'),getVersion:()=> 'fixture',on(){},once(){}},BrowserWindow:class{static getAllWindows(){return[];}},ipcMain:{handle(){},on(){}},nativeTheme:{shouldUseDarkColors:false}};return load.call(this,name,...args);};
require('tsx/cjs');const src=name=>require(path.join(repo,'src/main',name));
const put=(name,value)=>{const f=path.join(root,name+'.json');fs.writeFileSync(f+'.tmp',JSON.stringify(value,null,2));fs.renameSync(f+'.tmp',f);};
async function main(){
 src('features/users.ts').activateUser(uid);const paths=src('paths.ts');
 fs.writeFileSync(paths.userAuthProfilesFile(uid),JSON.stringify({version:4,profiles:{'openai-compatible:root':{type:'api_key',provider:'openai-compatible',key:'synthetic',baseUrl:endpoint+'/v1',createdAt:1}},entries:[{entryId:'root-entry',profileId:'openai-compatible:root',provider:'openai-compatible',model:'root-script',createdAt:1}]}));
 for(const id of ['owner','policy','uninvited']){const d=paths.agentDir(uid,id);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'agent.json'),JSON.stringify({agent_id:id,name:id,workflow:'BOT_ROOT_WORKFLOW_'+id,interactive:true,created_at:'t',updated_at:'t'}));}
 const facade=src('features/group_chat/index.ts'),bus=src('features/group_chat/bus.ts'),store=src('features/group_chat/run_store.ts');
 const saved=path.join(root,'conversation.json');
 const cid=fs.existsSync(saved)?JSON.parse(fs.readFileSync(saved,'utf8')).cid:(await src('features/personal_bot.ts').openPersonalBotConversation(uid,{agentId:'owner',mode:'new'})).conversation_id;
 fs.writeFileSync(saved,JSON.stringify({cid}));
 await src('features/chats.ts').updateConversation(uid,cid,{title:'Synthetic root contract',title_manually_set:true});
 const snapshot=async()=>{const l=src('util/project-layout.ts').conversationLayout(uid,cid);return{cid,quiescent:bus.isQuiescent(uid,cid),runs:await Promise.all((await store.listRunIds(uid,cid)).map(id=>store.readRun(uid,cid,id))),messages:fs.existsSync(l.messageFile)?fs.readFileSync(l.messageFile,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[],tasks:await src('features/cogseed_backend/task-store.ts').listCogSeedTasks(uid)};};
 put('ready',await snapshot());
 for(let n=1;;n++){
  const f=path.join(root,'command-'+n+'.json');while(!fs.existsSync(f))await new Promise(r=>setTimeout(r,5));const c=JSON.parse(fs.readFileSync(f,'utf8'));
  try{let value;
   if(c.op==='send')value=await facade.send({userId:uid,cid,text:'Review the synthetic expense policy and deliver the result.',member_agent_ids:['policy'],...(c.mentions?{mention_agent_ids:['policy']}:{}),submit_request_id:'root-sdk-once'});
   else if(c.op==='snapshot')value=await snapshot();
   else if(c.op==='confirm'){const m=(await snapshot()).messages.find(m=>m.form&&!m.form.submitted);value=await facade.markFormSubmittedAndDispatch({userId:uid,cid,msgId:m.id,formId:m.form.form_id,values:c.values??{month:'2026-11'}});put('confirmed',value);}
   else if(c.op==='answer'){const a=JSON.parse(fs.readFileSync(path.join(root,'confirmed.json'),'utf8')).submission;value=await facade.send({userId:uid,cid,text:a.text,recipient_agent_id:a.agent_id,submit_request_id:a.submit_request_id});}

   else if(c.op==='stop')value=await facade.abort(uid,cid);
   else if(c.op==='rebind')value=await src('features/chats.ts').updateConversation(uid,cid,{personal_bot_agent_id:'policy'});
   else throw new Error('unknown command');
   put('result-'+n,{ok:true,value});
  }catch(e){put('result-'+n,{ok:false,error:e.stack});}
 }
}
main().catch(e=>{put('fatal',{error:e.stack});process.exit(1);});
