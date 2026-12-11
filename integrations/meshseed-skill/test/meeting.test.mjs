import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {query,create}=require(path.resolve(process.env.MESHSEED_TEST_SKILL,'scripts/lib/meeting.js'));
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'meshseed-meeting-test-'));
  const previous={fetch:globalThis.fetch,root:process.env.COGSEED_WORKSPACE_ROOT,uid:process.env.COGSEED_UID};
  process.env.COGSEED_WORKSPACE_ROOT=dir; process.env.COGSEED_UID='test-user';
  const state={actor:7,stages:[{id:1,name:'会议阶段'}],members:[{userId:7,name:'成员'}],tasks:[],writes:0,reads:[],loseResponse:false,rename:false};
  async function api(url,init={}) {
    if(init.method==='POST') {
      assert.equal(url,'/api/projects/11/tasks');
      state.writes++;
      const body=JSON.parse(init.body);
      const task={...body,id:1000,taskKey:'DEMO-1000',assignee:body.assigneeId?{id:body.assigneeId,name:'成员'}:null,participants:[],status:1};
      state.tasks.push(task);
      if(state.loseResponse) throw new Error('fixture response lost');
      return Response.json({code:0,data:{id:1000}});
    }
    assert.equal(init.method,'GET');state.reads.push(url);
    let data;
    if(url==='/api/auth/profile') data={id:state.actor,name:'成员'};
    else if(url.endsWith('/stages')) data=state.stages;
    else if(url.endsWith('/members')) data=state.members;
    else if(url.endsWith('/modules')) data=[];
    else if(url.includes('/tasks?')) {
      const page=Number(new URL(url,'http://fixture').searchParams.get('page'));
      data={list:state.tasks.slice((page-1)*100,page*100),total:state.tasks.length};
    } else if(/^\/api\/tasks\/\d+$/.test(url)) data=state.tasks.find(t=>t.id===Number(url.split('/').at(-1)));
    else throw new Error('unexpected endpoint: '+url);
    return Response.json({code:0,data});
  }
  globalThis.fetch=async (url,init)=> {
    if(String(url).endsWith('/status')) return Response.json({ok:true,daemonVersion:'1.8.6',extensionConnected:true,profiles:[{contextId:'fixture',extensionConnected:true}]});
    const c=JSON.parse(init.body);
    if(c.action==='bind') return Response.json({ok:true,page:'page-fixture',data:{url:'http://172.16.81.120:3000/task'}});
    assert.equal(c.action,'exec');assert.equal(c.page,'page-fixture');
    if(c.code.includes('document.readyState')) return Response.json({ok:true,data:{ready:true}});
    const data=await vm.runInNewContext(c.code,{location:{origin:state.origin ?? 'http://172.16.81.120:3000'},localStorage:{getItem:()=>null},fetch:api});
    return Response.json({ok:true,data});
  };
  t.after(()=>{ globalThis.fetch=previous.fetch; for(const [key,value] of [['COGSEED_WORKSPACE_ROOT',previous.root],['COGSEED_UID',previous.uid]]) { if(value===undefined) delete process.env[key]; else process.env[key]=value; } fs.rmSync(dir,{recursive:true,force:true}); });
  const call=(fn,input)=>fn({args:[JSON.stringify(input)],skillId:'meshseed-account',skillDir:'/unused'});
  return {state,dir,query:input=>call(query,input),create:input=>call(create,input)};
}
const input={title:'会议行动项',stage:'1',assignee:'7',description:'验收：完成验证',end_date:'2026-10-20'};
test('project queries traverse all pages, filter children and verify detail project membership',async t=>{
  const f=fixture(t);
  f.state.tasks=Array.from({length:101},(_,i)=>({id:i+1,taskKey:`DEMO-${i+1}`,title:`任务${i}`,stageId:1,assignee:{id:7,name:'成员'},status:1}));
  f.state.tasks[100].subtasks=[{id:200,taskKey:'DEMO-101.1',title:'会议子任务',stageId:1,assignee:{id:7,name:'成员'}}];
  const context=await f.query({operation:'context'});assert.equal(context.stages[0].name,'会议阶段');assert.equal(context.members[0].id,7);
  const tasks=await f.query({operation:'tasks',stage:'1',assignee:'7',search:'会议',limit:10});
  assert.equal(tasks.ok,true,tasks.error);assert.equal(tasks.total,1);assert.equal(tasks.tasks[0].task_key,'DEMO-101.1');
  assert.ok(f.state.reads.some(p=>p.includes('page=2')));
  const detail=await f.query({operation:'task',task_key:'DEMO-101'});assert.equal(detail.ok,true,detail.error);
  assert.equal((await f.query({operation:'task',task_key:'OTHER-999'})).ok,false);
  assert.equal(f.state.writes,0);
});
test('preview is read-only; explicit acknowledgement plus bound preview creates once and verifies fields',async t=>{
  const f=fixture(t);const preview=await f.create(input);
  assert.equal(preview.ok,true,preview.error);assert.equal(preview.mode,'preview');assert.equal(f.state.writes,0);
  const execute={mode:'execute',preview_id:preview.preview_id};
  assert.equal((await f.create(execute)).ok,false);assert.equal(f.state.writes,0);
  assert.equal((await f.create({...execute,confirmed:true,title:'changed'})).ok,false);
  const result=await f.create({...execute,confirmed:true});assert.equal(result.ok,true,result.error);assert.equal(result.verified,true);assert.equal(f.state.writes,1);
  const replay=await f.create({...execute,confirmed:true});assert.equal(replay.replayed,true);assert.equal(f.state.writes,1);
});
test('changed identity, changed stage label, duplicate title and invalid dates never POST',async t=>{
  const f=fixture(t);const preview=await f.create(input);assert.equal(preview.ok,true,preview.error);
  const execute={mode:'execute',preview_id:preview.preview_id,confirmed:true};
  f.state.actor=8;assert.equal((await f.create(execute)).ok,false);f.state.actor=7;
  f.state.stages[0].name='改名';assert.equal((await f.create(execute)).ok,false);f.state.stages[0].name='会议阶段';
  f.state.tasks=[{id:1,taskKey:'DEMO-1',stageId:1,title:input.title}];
  assert.equal((await f.create(execute)).ok,false);assert.equal((await f.create(input)).ok,false);
  assert.equal((await f.create({...input,title:'日期错误',end_date:'2026-02-30'})).ok,false);
  assert.equal(f.state.writes,0);
});
test('lost POST response stays uncertain across calls and cannot repeat write',async t=>{
  const f=fixture(t);const p=await f.create(input);const a={mode:'execute',preview_id:p.preview_id,confirmed:true};
  f.state.loseResponse=true;assert.equal((await f.create(a)).ok,false);assert.equal(f.state.writes,1);
  const retry=await f.create(a);assert.equal(retry.ok,false);assert.match(retry.error,/待核实/);assert.equal(f.state.writes,1);
});
test('expiry, wrong project, wrong user and missing user environment fail closed',async t=>{
  const f=fixture(t);const p=await f.create(input);const a={mode:'execute',preview_id:p.preview_id,confirmed:true};
  assert.equal((await f.create({...a,project_id:12})).ok,false);
  process.env.COGSEED_UID='other-user';assert.equal((await f.create(a)).ok,false);process.env.COGSEED_UID='test-user';
  const record=path.join(f.dir,'test-user/local/skill-state/meshseed-account',p.preview_id+'.json');
  const value=JSON.parse(fs.readFileSync(record));value.expires=0;fs.writeFileSync(record,JSON.stringify(value));
  assert.equal((await f.create(a)).ok,false);
  delete process.env.COGSEED_UID;assert.equal((await f.create(input)).ok,false);assert.equal(f.state.writes,0);
});
test('a bound tab changing origin cannot access the adapter API',async t=>{
  const f=fixture(t);f.state.origin='https://other.example';
  const result=await f.query({operation:'context'});
  assert.equal(result.ok,false);assert.match(result.error,/origin changed/);
  assert.equal(f.state.reads.length,0);assert.equal(f.state.writes,0);
});
