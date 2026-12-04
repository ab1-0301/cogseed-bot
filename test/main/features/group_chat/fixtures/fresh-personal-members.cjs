/** Real Main/bus/SDK fixture. Only Electron UI is inert and provider is loopback.
 * No roster is injected before openPersonalBotConversation(new) / send. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const Module = require('node:module');
const [root, endpoint, scenario] = process.argv.slice(2);
const repo = '/Users/sudai/cogseed-bot'; assert.equal(process.cwd(), repo);
assert(root.startsWith(require('node:os').tmpdir()) || root.startsWith('/private/var/'));
Object.assign(process.env, { NODE_ENV:'test', COGSEED_WORKSPACE_ROOT:path.join(root,'data'), COGSEED_VARIANT_BASE_DIR:root,
  CORE_AGENT_AUTH_DIR:path.join(root,'auth'), COGSEED_RUNTIME_VARIANT:'cogseed', COGSEED_P3394_WAKE_GATE:'0' });
const load = Module._load;
Module._load = function(name, ...rest) {
  if (name === 'electron') return { app:{isPackaged:false,getPath:()=>path.join(root,'desktop'),getVersion:()=> 'fixture',on(){},once(){}},
    BrowserWindow:class { static getAllWindows(){return [];} }, ipcMain:{handle(){},on(){}}, nativeTheme:{shouldUseDarkColors:false} };
  return load.call(this,name,...rest);
};
require('tsx/cjs');
const src = name => require(path.join(repo,'src/main',name));
const uid = 'fresh-members-user'; let cid;
const put=(name,value)=>{fs.writeFileSync(path.join(root,name)+'.tmp',JSON.stringify(value,null,2));fs.renameSync(path.join(root,name)+'.tmp',path.join(root,name));};
async function main(){
  src('features/users.ts').activateUser(uid);
  const paths=src('paths.ts');
  fs.writeFileSync(paths.userAuthProfilesFile(uid),JSON.stringify({version:4,profiles:{'openai-compatible:fresh':{type:'api_key',provider:'openai-compatible',key:'fixture',baseUrl:endpoint+'/v1',createdAt:1}},entries:[{entryId:'fresh-entry',profileId:'openai-compatible:fresh',provider:'openai-compatible',model:'fresh-script',createdAt:1}]}));
  for(const id of ['owner','first','second']){
    const dir=paths.agentDir(uid,id);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'agent.json'),JSON.stringify({agent_id:id,name:id,workflow:'Synthetic bounded fixture',created_at:'t',updated_at:'t'}));
  }
  const facade=src('features/group_chat/index.ts'), bus=src('features/group_chat/bus.ts'), store=src('features/group_chat/run_store.ts');
  const opened=await src('features/personal_bot.ts').openPersonalBotConversation(uid,{agentId:'owner',mode:'new'});cid=opened.conversation_id;
  if(!scenario?.startsWith('semantic-')) await src('features/chats.ts').updateConversation(uid,cid,{title:'Fixture',title_manually_set:true});
  const sibling=scenario?.startsWith('semantic-')?(await src('features/personal_bot.ts').openPersonalBotConversation(uid,{agentId:'owner',mode:'new'})).conversation_id:null;
  const layout=()=>src('util/project-layout.ts').conversationLayout(uid,cid);
  const snapshot=async()=>({cid,meta:fs.existsSync(layout().metaFile)?JSON.parse(fs.readFileSync(layout().metaFile,'utf8')):null,members:await src('features/group_chat/state.ts').readMembers(uid,cid),
    runs:await Promise.all((await store.listRunIds(uid,cid)).map(id=>store.readRun(uid,cid,id))),
    messages:fs.existsSync(layout().messageFile)?fs.readFileSync(layout().messageFile,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[],
    quiescent:bus.isQuiescent(uid,cid)});
  const input=(key,ids)=>({userId:uid,cid,text:'Synthetic collaboration request '+key,recipient_agent_id:'owner',member_agent_ids:ids,mention_agent_ids:ids,submit_request_id:key});
  put('ready.json',await snapshot());
  for(let n=1;;n++){
    while(!fs.existsSync(path.join(root,'command-'+n+'.json')))await new Promise(r=>setTimeout(r,5));
    const c=JSON.parse(fs.readFileSync(path.join(root,'command-'+n+'.json'),'utf8'));
    try{
      let value;
      if(c.op==='send') value=await facade.send(input(c.key,c.ids||['first','second']));
      else if(c.op==='snapshot')value=await snapshot();
      else if(c.op==='remove'){
        // Test-only user removal of a temp roster; no production remove facade exists.
        const file=layout().membersFile,row=JSON.parse(fs.readFileSync(file,'utf8'));row.actors=row.actors.filter(a=>a.id!==c.id);fs.writeFileSync(file,JSON.stringify(row));value=true;
      }else if(c.op==='disable')value=src('features/component_enabled.ts').setAgentEnabled(uid,c.id,false);
      else if(c.op==='stop')value=await facade.abort(uid,cid);
      else if(c.op==='assert-access'){
        try{const run=(await snapshot()).runs[0];const guard=await src('features/personal_bot_collaboration.ts').capturePersonalBotCollaborationAccess(uid,cid,run,[c.id]);guard();value={allowed:true};}
        catch(error){value={allowed:false,error:String(error)};}
      }
      else if(c.op==='retry')value=await facade.retryRun({userId:uid,cid,runId:(await snapshot()).runs[0].run_id,agentIds:['first'],requestId:'fixture-retry'});
      else if(c.op==='fail-before-run'){
        facade._setSubmitPersistenceHooksForTest({beforeRunWrite(){throw new Error('fixture interrupted before Run');}});
        value=await facade.send(input(c.key,['first','second']));facade._setSubmitPersistenceHooksForTest(null);
      }else if(c.op==='semantic-window'){
        const fsp=require('node:fs/promises'),write=fsp.writeFile;let reached=false;
        const raw=file=>JSON.parse(fs.readFileSync(file,'utf8'));
        fsp.writeFile=async function(file,data,...rest){
          const result=await write.call(this,file,data,...rest);
          if(!reached&&String(file).startsWith(layout().membersFile)&&String(file).endsWith('.tmp')&&String(data).includes('"kind": "agent"')){
            reached=true;put('held-member.json',{file:String(file),meta:raw(layout().metaFile),index:raw(layout().indexFile)});
            // The real async auto-title SDK request is released by the provider
            // only after this actual member write is held. No runner is mocked.
            const end=Date.now()+6000;
            while(raw(layout().metaFile).title!=='Semantic generated title'){
              if(Date.now()>end)throw new Error('actual auto-title did not reach held member window');
              await new Promise(r=>setTimeout(r,5));
            }
            const chats=src('features/chats.ts');
            if(c.kind==='activity'){
              await chats.bumpConversationActivity(uid,cid,'2030-01-01T00:00:00',{senderKind:'commander',senderId:'commander',agentIds:['owner']});
              await chats.updateConversation(uid,sibling,{title:'Sibling activity during admission'});
            }else{
              // Temp-only invalid authority/source controls. Never used to
              // construct a valid roster, user message, Run or permission.
              const meta=raw(layout().metaFile),index=raw(layout().indexFile),rows=Array.isArray(index)?index:index.items;
              const selected=rows.find(row=>row.conversation_id===cid);
              if(c.kind==='owner'){meta.personal_bot_agent_id='first';selected.personal_bot_agent_id='first';}
              else if(c.kind==='space'){meta.space_id='changed-space';selected.space_id='changed-space';}
              else if(c.kind==='deleted'){meta.deleted_at='2030-01-01T00:00:00';selected.deleted_at=meta.deleted_at;}
              else if(c.kind==='ambiguous')selected.personal_bot_agent_id='first';
              else if(c.kind==='duplicate')rows.push({...selected});
              if(!['missing-meta','missing-index','path'].includes(c.kind)){
                fs.writeFileSync(layout().metaFile,JSON.stringify(meta));fs.writeFileSync(layout().indexFile,JSON.stringify(index));
              }else if(c.kind==='missing-meta')fs.unlinkSync(layout().metaFile);
              else if(c.kind==='missing-index')fs.unlinkSync(layout().indexFile);
              else{const target=path.join(root,'relocated-meta.json');fs.renameSync(layout().metaFile,target);fs.symlinkSync(target,layout().metaFile);}
            }
            put('changed-member-window.json',{kind:c.kind,meta:fs.existsSync(layout().metaFile)?raw(layout().metaFile):null,index:fs.existsSync(layout().indexFile)?raw(layout().indexFile):null});
          }
          return result;
        };
        try{value={result:await facade.send(input(c.key,['first','second'])),reached};}finally{fsp.writeFile=write;}
      }else if(c.op==='revoke-at-member-write'){
        const fsp=require('node:fs/promises'),write=fsp.writeFile;let reached=false;
        fsp.writeFile=async function(file,data,...rest){
          const result=await write.call(this,file,data,...rest);
          if(!reached&&String(file).startsWith(layout().membersFile)&&String(file).endsWith('.tmp')&&String(data).includes('"kind": "agent"')){
            reached=true;src('features/component_enabled.ts').setAgentEnabled(uid,'second',false);
          }
          return result;
        };
        try{value={result:await facade.send(input(c.key,['first','second'])),reached};}finally{fsp.writeFile=write;}
      }else if(c.op==='revoke-before-claim'){
        facade._setSubmitPersistenceHooksForTest({beforeClaimWrite(){src('features/component_enabled.ts').setAgentEnabled(uid,'second',false);}});
        value=await facade.send(input(c.key,['first','second']));facade._setSubmitPersistenceHooksForTest(null);
      }else if(c.op==='quit'){put('result-'+n+'.json',{ok:true,value:true});break;}
      else throw new Error('unknown command');
      put('result-'+n+'.json',{ok:true,value});
    }catch(e){put('result-'+n+'.json',{ok:false,error:e.stack});}
  }
}
main().then(()=>process.exit(0)).catch(e=>{put('fatal.json',{error:e.stack});process.exit(1);});
