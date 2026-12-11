/** D: real OS host. No Vitest/module registry transfer, no model/bus/store doubles.
 * This Electron-free shell reproduces bootstrap's tsx CJS+ESM loader. Only the
 * desktop surface is inert; all providers and peers use fixture loopback HTTP.
 * Commands/results are disk files. No parent JS objects enter this process. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const [root, control, mode] = process.argv.slice(2);
assert(root && control && fs.existsSync(root));
assert(root.startsWith(require('node:os').tmpdir()) || root.startsWith('/private/var/'));
const repo = '/Users/sudai/cogseed-bot';
assert.equal(process.cwd(), repo);
const config = JSON.parse(fs.readFileSync(path.join(control, 'fixture.json'), 'utf8'));
Object.assign(process.env, {
  NODE_ENV: 'test', COGSEED_WORKSPACE_ROOT: path.join(root, 'data'), COGSEED_VARIANT_BASE_DIR: root,
  COGSEED_RUNTIME_VARIANT: 'cogseed', COGSEED_P3394_WAKE_GATE: '0',
  COGSEED_P3394_PORT: String(config.port), COGSEED_P3394_TOKEN: 'd-fixture-token',
  CORE_AGENT_AUTH_DIR: path.join(root, 'unactivated-auth'),
});
const originalLoad = Module._load;
class InertWindow { static getAllWindows() { return []; } static fromWebContents() { return null; } }
const desktop = {
  app: { isPackaged: false, getPath: () => path.join(root, 'desktop'), getVersion: () => 'fixture', on() {}, once() {} },
  BrowserWindow: InertWindow, ipcMain: { handle() {}, on() {} },
  shell: { openExternal() { throw new Error('D forbids external navigation'); } },
  dialog: {}, nativeTheme: { shouldUseDarkColors: false },
};
Module._load = function(request, ...args) {
  if (request === 'electron') return desktop;
  return originalLoad.call(this, request, ...args);
};
require('tsx/cjs');
const src = name => require(path.join(repo, 'src/main', name));
const put = (name, data) => {
  const file = path.join(control, name); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2)); fs.renameSync(file + '.tmp', file);
};
let handle, modules;
const watches = [];
let revokeWriteDirectory;
async function main() {
  const users = src('features/users.ts'); users.activateUser(config.uid);
  const sessions = src('model/core-agent/session-store.ts');
  const { pathToFileURL } = require('node:url');
  const imported = await import(pathToFileURL(path.join(repo, 'src/main/model/core-agent/session-store.ts')).href);
  const guard = sessions.captureSessionAccountGuard(config.uid);
  users.activateUser(config.uid + '-away');
  let wrongUid = false; try { guard(); } catch { wrongUid = true; }
  users.activateUser(config.uid);
  let generation = false; try { guard(); } catch (error) { generation = /generation changed/.test(String(error)); }
  const identity = imported.captureSessionAccountGuard === sessions.captureSessionAccountGuard
    || imported.default?.captureSessionAccountGuard === sessions.captureSessionAccountGuard;
  put('account.json', { pid: process.pid, loader: 'tsx/cjs + --import tsx', identity, wrongUid, generation,
    noManualEviction: true, cacheSize: sessions._cacheSize() });
  assert(identity && wrongUid && generation, 'actual production account module/generation guard missing');
  if (mode === 'account') return;
  const paths = src('paths.ts');
  if (mode === 'initial') {
    // Fixture profile only: real auth reader, no mocked auth/provider APIs.
    fs.writeFileSync(paths.userAuthProfilesFile(config.uid), JSON.stringify({ version: 4,
      profiles: { 'openai-compatible:d': { type: 'api_key', provider: 'openai-compatible', key: 'synthetic-d',
        label: 'D loopback', baseUrl: config.provider + '/v1', createdAt: 1 } },
      entries: [{ entryId: 'd-entry', profileId: 'openai-compatible:d', provider: 'openai-compatible', model: 'd-script', createdAt: 1 }] }));
    for (const id of ['owner', 'first', 'second']) {
      const dir = paths.agentDir(config.uid, id); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({ agent_id: id, name: 'D ' + id,
        workflow: 'D fixture assistant', created_at: 't', updated_at: 't',
        ...(id === 'owner' ? {} : { runtime: { kind: 'p3394-gateway', cli: id + '-node' } }) }));
    }
    const chats = src('features/chats.ts');
    await chats.createConversation(config.uid, { conversationId: config.cid, personalBotAgentId: 'owner' });
    await chats.updateConversation(config.uid, config.cid, { title: 'D fixture', title_manually_set: true });
    const state = src('features/group_chat/state.ts');
    for (const id of ['owner', 'first', 'second']) await state.addMember(config.uid, config.cid, { kind: 'agent', id, name: 'D ' + id });
    fs.writeFileSync(path.join(paths.userLocalConfigDir(config.uid), 'launch-permissions.json'),
      JSON.stringify({ version: 1, sessions: { [config.cid]: { 'first:first-node': 'allow', 'second:second-node': 'allow' } } }));
  }
  const bus = src('features/group_chat/bus.ts'), facade = src('features/group_chat/index.ts');
  const store = src('features/group_chat/run_store.ts'), wiring = src('features/p3394_bridge/app-wiring.ts');
  modules = { users, sessions, paths, bus, facade, store, wiring };
  put('fresh.json', { pid: process.pid, registrySize: globalThis[Symbol.for('cogseed.group_chat.bus._cids')]?.size ?? 0,
    cacheSize: sessions._cacheSize(), mode });
  if (mode !== 'initial') {
    put('before-boot.json', await snapshot());
    put('boot.json', await src('features/cogseed_backend/boot-recovery.ts').recoverCogSeedTasksAtBoot(config.uid));
    put('after-boot.json', await snapshot());
  }
  if(mode==='recover-hold-h2') {
    // Hold only the real filesystem temp-write return, AFTER the existing H2
    // final authorization and BEFORE writeJson's synchronous current fence and
    // atomic rename. No producer/store/bus/consumer is replaced or synthesized.
    const fsp=require('node:fs/promises'),write=fsp.writeFile;
    let held=false;
    fsp.writeFile=async function(file,data,...args) {
      const result=await write.call(this,file,data,...args);
      if(!held&&String(file).endsWith('.tmp')&&typeof data==='string') {
        let row;try{row=JSON.parse(data);}catch{}
        const call=row?.execution_ledger?.executions?.find(e=>e.owner.actorId==='first'&&e.retainedOutcome?.source.kind==='foreground');
        if(call&&row.execution_ledger.parentResults.some(r=>r.invocation.toolUseId===call.owner.parentInvocation.toolUseId)) {
          const runFile=src('features/group_chat/run_store.ts').runFileOf(config.uid,config.cid,row.run_id);
          const current=JSON.parse(fs.readFileSync(runFile,'utf8'));
          if(!current.execution_ledger.parentResults.some(r=>r.invocation.toolUseId===call.owner.parentInvocation.toolUseId)) {
            held=true;put('held-h2-final-write.json',{pid:process.pid,file:String(file),runFile,runId:row.run_id,owner:call.owner,candidateCanonical:row.execution_ledger.parentResults.find(r=>r.invocation.toolUseId===call.owner.parentInvocation.toolUseId)});
            while(!fs.existsSync(path.join(control,'release-h2-final-write')))await new Promise(r=>setTimeout(r,5));
            put('released-h2-final-write.json',{pid:process.pid});
            fsp.writeFile=write;
          }
        }
      }
      return result;
    };
  }
  handle = await wiring.maybeStartP3394Bridge(); assert(handle, 'bridge failed');
  const { buildP3394BridgeManifest } = src('features/p3394_bridge/manifest.ts');
  for (const id of ['first', 'second']) {
    const node = id + '-node'; const manifest = buildP3394BridgeManifest({ agent_id: node, name: node, workflow: '', category: 'general', description_zh: '', description_en: '' });
    assert(manifest.ok);
    fs.writeFileSync(path.join(root, 'd-peer-' + id + '.json'), JSON.stringify(manifest.manifest));
    assert(handle.registry.register({ identity: { agent_id: node, display_name: node }, manifest: manifest.manifest,
      endpoints: [config.peers[id]] }).ok);
  }
  put('ready.json', { endpoint: handle.endpoint, pid: process.pid, mode });
  let next = 1;
  while (true) {
    const file = path.join(control, 'command-' + next + '.json');
    if (!fs.existsSync(file)) { await new Promise(r => setTimeout(r, 10)); continue; }
    const command = JSON.parse(fs.readFileSync(file, 'utf8'));
    try { put('result-' + next + '.json', { ok: true, value: await execute(command) }); }
    catch (error) { put('result-' + next + '.json', { ok: false, error: error.stack || String(error) }); }
    if (command.op === 'quit') break;
    next++;
  }
}
async function snapshot() {
  const { store, sessions, bus } = modules;
  const ids = await store.listRunIds(config.uid, config.cid);
  const runs = await Promise.all(ids.map(id => store.readRun(config.uid, config.cid, id)));
  const layout = src('util/project-layout.ts').conversationLayout(config.uid, config.cid);
  const raw = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const sdk = {};
  for (const run of runs) for (const e of run.execution_ledger?.executions || []) {
    const sid = e.owner.parentInvocation?.sessionId;
    if (sid) sdk[sid] = raw(sessions.resolveSessionPath(config.uid, sid));
  }
  let tasks, taskReadError;
  try { tasks = await src('features/cogseed_backend/task-store.ts').listCogSeedTasks(config.uid); }
  catch(error) { tasks = null; taskReadError = String(error); }
  const workflows = {};
  for (const run of runs) for (const e of run.execution_ledger?.executions || []) {
    if (e.owner.workflowRunId) workflows[e.owner.workflowRunId] = raw(src('features/group_chat/collaboration.ts').collaborationPaths(config.uid, config.cid).runFile(e.owner.workflowRunId));
  }
  const jobs = src('features/p3394_bridge/background-job-store.ts').loadBackgroundJobs(config.uid);
  return { runs, tasks, taskReadError, workflows, jobs, sdk, messages: raw(layout.messageFile), meta: raw(layout.metaFile),
    quiescent: bus.isQuiescent(config.uid, config.cid), cacheSize: sessions._cacheSize() };
}
async function execute(c) {
  const { facade, bus, wiring, users, sessions } = modules;
  if(c.op==='peer') {
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(c.endpoint));
    const id=c.id,node=id+'-node';assert(['first','second'].includes(id));
    const manifest=src('features/p3394_bridge/manifest.ts').buildP3394BridgeManifest({agent_id:node,name:node,workflow:'',category:'general',description_zh:'',description_en:''});
    return handle.registry.register({identity:{agent_id:node,display_name:node},manifest:manifest.manifest,endpoints:[c.endpoint]});
  }
  if(c.op==='bootstrap')return wiring.captureManagedBackgroundBootstrap(config.uid,c.peer).then(b=>{b.isCurrent();return{associations:b.associations,endpoint:handle.endpoint};});
  if (c.op === 'send') return facade.send({ userId: config.uid, cid: config.cid, text: 'D original personal request',
    recipient_agent_id: 'owner', member_agent_ids: ['first', 'second'], mention_agent_ids: ['first', 'second'], submit_request_id: 'd-original-submit' });
  if (c.op === 'snapshot') return snapshot();
  if (c.op === 'arm-crash') {
    const run=(await snapshot()).runs[0];
    const file=c.at==='internal-message' ? src('util/project-layout.ts').conversationLayout(config.uid,config.cid).messageFile
      : src('features/group_chat/run_store.ts').runFileOf(config.uid,config.cid,run.run_id);
    const observe=(mechanism)=>{
      try {
        const raw=fs.readFileSync(file,'utf8');
        const state=bus._cidStateForTest(config.uid,config.cid);
        let reached=false, detail;
        if(c.at==='internal-message') {
          const rows=raw.trim().split('\n').map(l=>JSON.parse(l));
          const internal=rows.find(m=>m.id?.startsWith('internal-')&&m.dispatch===true);
          const current=JSON.parse(fs.readFileSync(src('features/group_chat/run_store.ts').runFileOf(config.uid,config.cid,run.run_id),'utf8'));
          const claim=current.execution_ledger.continuations.find(x=>x.messageId===internal?.id);
          const admitted=claim&&[...state.workers.values()].some(w=>w.currentTurnId===claim.dispatchTurnId||w.queue.some(q=>q.turnId===claim.dispatchTurnId));
          reached=!!claim&&!admitted; detail={internal,claim,admitted};
        } else {
          const current=JSON.parse(raw),e=current.execution_ledger.executions.find(e=>e.owner.actorId==='first');
          const canonical=current.execution_ledger.parentResults.some(r=>r.invocation.toolUseId===e?.owner.parentInvocation.toolUseId);
          reached=!!e?.settlement&&(c.at==='foreground-before-policy' ? !!e.retainedOutcome&&!canonical : canonical);
          detail={execution:e,claims:current.execution_ledger.continuations};
        }
        if(reached){put('crash-observation.json',{at:c.at,pid:process.pid,mechanism,detail});process.kill(process.pid,'SIGKILL');}
      } catch {}
    };
    const watch=fs.watch(path.dirname(file),(_event,name)=>{if(String(name)===path.basename(file))observe('fs-watch');});
    if(c.at==='foreground-before-policy') {
      // fs.watch can coalesce settlement and canonical rename events. Observe
      // the actual committed settlement immediately after its real OS rename,
      // before returning to production writeJson/readback. This only injects
      // the crash; it never manufactures or alters the committed Run bytes.
      const fsp=require('node:fs/promises'),rename=fsp.rename;
      fsp.rename=async function(source,target) {
        const result=await rename.call(this,source,target);
        if(String(target)===file)observe('post-actual-rename');
        return result;
      };
    }
    watches.push(watch);return{armed:true,file};
  }
  if (c.op === 'tamper') {
    const saved=await snapshot(),run=saved.runs[0],e=run.execution_ledger.executions.find(e=>e.owner.actorId==='first');
    const layout=src('util/project-layout.ts').conversationLayout(config.uid,config.cid);
    const json=(file,change)=>{const row=JSON.parse(fs.readFileSync(file,'utf8'));change(row);fs.writeFileSync(file,JSON.stringify(row));};
    if(c.kind==='wrong-uid')users.activateUser(config.uid+'-foreign');
    else if(c.kind==='generation-away-back'){users.activateUser(config.uid+'-away');users.activateUser(config.uid);}
    else if(c.kind==='source') {
      const rows=fs.readFileSync(layout.messageFile,'utf8').trim().split('\n').map(l=>JSON.parse(l));
      rows.find(r=>r.id===e.owner.parentInvocation.sourceMessageId).deleted_at='D deleted source';
      fs.writeFileSync(layout.messageFile,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
    } else if(c.kind==='member')json(layout.membersFile,r=>{r.actors=r.actors.filter(a=>a.id!=='first');});
    else if(c.kind==='owner') {
      for(const file of [layout.metaFile,layout.indexFile])json(file,r=>{
        const rows=Array.isArray(r)?r:r.items||r.conversations||[r];
        for(const row of rows)if(row.conversation_id===config.cid||file===layout.metaFile)row.personal_bot_agent_id='second';
      });
    } else if(c.kind==='space') {
      const result=await src('features/spaces.ts').createSpace(config.uid,{name:'D denied space',extra_agents:['owner','second']});assert(result.ok);
      await src('features/chats.ts').updateConversation(config.uid,config.cid,{space_id:result.space.space_id});
    } else if(c.kind==='permission')src('features/agents.ts').setAgentEnabledForUser(config.uid,'first',false);
    else if(c.kind==='latest-attempt')json(src('features/group_chat/collaboration.ts').collaborationPaths(config.uid,config.cid).runFile(e.owner.workflowRunId),r=>{
      const step=r.steps.find(s=>s.id===e.owner.workflowStepId);step.attempts.push({...step.attempts.at(-1),attempt:step.attempts.at(-1).attempt+1});
    });
    else if(c.kind==='observed-task')json(src('features/cogseed_backend/paths.ts').cogseedTaskFile(config.uid,e.owner.observedTaskId),r=>{r.ownerId='foreign-uid';});
    else if(c.kind==='malformed')json(src('features/p3394_bridge/background-job-store.ts').backgroundJobsFile(config.uid),r=>{
      const job=r.jobs.find(j=>j.hostBinding?.executionId===e.owner.executionId);job.hostBinding.parentInvocation.toolUseId=7;
    });
    else if(c.kind==='host-write-fail') {
      const file=src('features/group_chat/run_store.ts').runFileOf(config.uid,config.cid,run.run_id);
      revokeWriteDirectory=path.dirname(file);fs.chmodSync(revokeWriteDirectory,0o555);
    } else throw new Error('unknown tamper '+c.kind);
    return{kind:c.kind,runId:run.run_id};
  }
  if(c.op==='probe-contexts') {
    const saved=await snapshot(),run=saved.runs[0],claim=run.execution_ledger.continuations[0];
    const receipts=src('features/group_chat/execution-receipts.ts');
    const runFile=src('features/group_chat/run_store.ts').runFileOf(config.uid,config.cid,run.run_id);
    const messages=src('util/project-layout.ts').conversationLayout(config.uid,config.cid).messageFile;
    const next=run.execution_ledger.policyBatches.find(b=>b.context.uiTurnId===claim.dispatchTurnId);
    const taskFile=src('features/cogseed_backend/paths.ts').cogseedTaskFile(config.uid,next.context.observedTaskId);
    const originals=new Map([runFile,messages,taskFile].map(f=>[f,fs.readFileSync(f)]));
    const result=[];
    for(const kind of ['claim-id','internal-action','internal-audience','task-request','task-ui']) {
      try {
        if(kind==='claim-id'){const raw=JSON.parse(originals.get(runFile));raw.execution_ledger.continuations[0].id+='-foreign';fs.writeFileSync(runFile,JSON.stringify(raw));}
        if(kind==='internal-action'||kind==='internal-audience'){
          const rows=originals.get(messages).toString().trim().split('\n').map(l=>JSON.parse(l));
          const row=rows.find(r=>r.id===claim.messageId);if(kind==='internal-action')row.action_request_id='foreign-claim';else row.to=['owner'];
          fs.writeFileSync(messages,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
        }
        if(kind==='task-request'||kind==='task-ui'){const raw=JSON.parse(originals.get(taskFile));if(kind==='task-request')raw.requestId='foreign-request';else raw.groupChatTurnId='foreign-ui';fs.writeFileSync(taskFile,JSON.stringify(raw));}
        let denied=false,error;try{await receipts.prepareRunContinuation(config.uid,config.cid,run.run_id,claim.parent);}catch(e){denied=true;error=String(e);}
        result.push({kind,denied,error});
      }finally{for(const [file,bytes] of originals)fs.writeFileSync(file,bytes);}
    }
    return result;
  }
  if(c.op==='verify-claims') {
    const saved=await snapshot();const result=[];
    for(const run of saved.runs)for(const claim of run.execution_ledger.continuations)result.push(await bus.recoverOwedRunContinuation(config.uid,config.cid,run.run_id,claim.id));
    return result;
  }

  if (c.op === 'stop') { await facade.abort(config.uid, config.cid); return snapshot(); }
  if (c.op === 'reads') {
    const before = await snapshot();
    await facade.readMessages(config.uid, config.cid);
    await src('features/chats.ts').listConversations(config.uid);
    await src('features/cogseed_backend/task-store.ts').listCogSeedTasks(config.uid);
    for (const run of before.runs) await src('features/group_chat/run_store.ts').readRun(config.uid, config.cid, run.run_id);
    return snapshot();
  }
  if (c.op === 'account') {
    const guard = sessions.captureSessionAccountGuard(config.uid);
    users.activateUser(config.uid + '-away'); users.activateUser(config.uid);
    let rejected = false; try { guard(); } catch { rejected = true; } return { rejected };
  }
  if (c.op === 'quit') { for(const w of watches)w.close();if(revokeWriteDirectory)fs.chmodSync(revokeWriteDirectory,0o755);await wiring.stopP3394Bridge(); return { stopped: !wiring.getP3394OutboundHub() }; }
  throw new Error('unsupported fixture command ' + c.op);
}
main().then(() => process.exit(0)).catch(error => { put('fatal.json', { error: error.stack || String(error) }); process.exit(1); });
