/** Owning fresh user selection → real Main/bus/SDK → first kstar_task(open).
 * Separate OS child per case; no model/client, membership, Run or bus mock. */
import { it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
const REPO='/Users/sudai/cogseed-bot';
async function until(read:()=>any,accept:(x:any)=>boolean,label:string){
  const end=Date.now()+10_000;let last;
  do{last=await read();if(accept(last))return last;await new Promise(r=>setTimeout(r,10));}while(Date.now()<end);
  throw new Error(label+': '+JSON.stringify(last));
}
async function fixture(name:string){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fresh-personal-members-')),requests:any[]=[];
  const server=http.createServer((req,res)=>{let raw='';req.on('data',d=>raw+=d);req.on('end',async()=>{
    const body=JSON.parse(raw);requests.push(body);
    const title=JSON.stringify(body.messages?.[0]).includes('对话命名助手');
    if(title&&name.startsWith('semantic-'))await until(()=>fs.existsSync(path.join(root,'held-member.json')),Boolean,'auto-title waiting for member write');
    const retry=JSON.stringify(body.messages).includes('<collaboration-run-retry');
    const callId=retry?'fresh-retry-open':'fresh-open';
    const hadOpen=body.messages?.some((m:any)=>m.role==='assistant'&&m.tool_calls?.some((c:any)=>c.id===callId));
    const calls=title||hadOpen?undefined:[{index:0,id:callId,type:'function',function:{name:'kstar_task',arguments:JSON.stringify({action:'open',goal:'Synthetic collaboration admission'})}}];
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const [delta,finish] of [[calls?{role:'assistant',tool_calls:calls}:{role:'assistant',content:title?'Semantic generated title':'Synthetic fixture complete'},null],[{},calls?'tool_calls':'stop']])
      res.write('data: '+JSON.stringify({id:'fresh-'+requests.length,object:'chat.completion.chunk',model:'fresh-script',choices:[{index:0,delta,finish_reason:finish}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}})+'\n\n');
    res.end('data: [DONE]\n\n');
  });});
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const child=spawn(process.env.COGSEED_TEST_NODE||process.execPath,['--import','tsx',path.join(REPO,'test/main/features/group_chat/fixtures/fresh-personal-members.cjs'),root,'http://127.0.0.1:'+(server.address() as any).port,name],{
    cwd:REPO,env:{...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_ENV:'test',OPENAI_API_KEY:'',ANTHROPIC_API_KEY:''},stdio:['ignore','pipe','pipe']});
  let out='',err='',exit:any;child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
  const done=new Promise<void>(r=>child.on('close',(code,signal)=>{exit={code,signal};r();}));
  const read=(file:string)=>{if(fs.existsSync(path.join(root,'fatal.json')))throw new Error(fs.readFileSync(path.join(root,'fatal.json'),'utf8'));if(exit)throw new Error('host exit '+JSON.stringify(exit)+err);return fs.existsSync(path.join(root,file))?JSON.parse(fs.readFileSync(path.join(root,file),'utf8')):null;};
  let n=0;
  const f={root,requests,initial:null as any,
    async command(c:any){const id=++n;const file=path.join(root,'command-'+id+'.json');fs.writeFileSync(file+'.tmp',JSON.stringify(c));fs.renameSync(file+'.tmp',file);const v=await until(()=>read('result-'+id+'.json'),Boolean,c.op);if(!v.ok)throw new Error(v.error);return v.value;},
    async settled(){return until(()=>f.command({op:'snapshot'}),s=>s.quiescent&&s.messages.some((m:any)=>m.from==='commander'&&!m.dispatch),'settled Commander');},
    async cleanup(){if(!exit)child.kill('SIGKILL');await done;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
      if(process.env.COGSEED_FRESH_MEMBERS_RECEIPTS){const dest=path.join(process.env.COGSEED_FRESH_MEMBERS_RECEIPTS,name);fs.mkdirSync(dest,{recursive:true});fs.cpSync(root,path.join(dest,'disk'),{recursive:true});fs.writeFileSync(path.join(dest,'host.json'),JSON.stringify({pid:child.pid,exit,out,err,requests},null,2));}
      fs.rmSync(root,{recursive:true,force:true});}
  };
  f.initial=await until(()=>read('ready.json'),Boolean,'fresh host');return f;
}
const agentIds=(s:any)=>s.members.actors.filter((a:any)=>a.kind==='agent').map((a:any)=>a.id).sort();
it('fresh personal new conversation admits primary plus two before the first real Commander tool',async()=>{
  const f=await fixture('fresh-first-tool');try{
    expect(agentIds(f.initial)).toEqual([]);expect(f.requests).toHaveLength(0);
    const result=await f.command({op:'send',key:'fresh-one'});expect(result.ok).toBe(true);
    const s=await f.settled();
    expect(agentIds(s)).toEqual(['first','owner','second']);
    expect(s.runs).toHaveLength(1);expect(s.runs[0].input_snapshot.member_agent_ids).toEqual(['owner','first','second']);
    expect(s.messages.filter((m:any)=>m.from==='user')).toHaveLength(1);
    expect(s.messages.some((m:any)=>m.failure_code||/collaboration member unavailable/.test(m.text))).toBe(false);
    expect(f.requests[0].messages.some((m:any)=>m.role==='assistant'&&m.tool_calls)).toBe(false);
    expect(f.requests.length).toBeGreaterThanOrEqual(2);
    const tools=f.requests[1].messages.filter((m:any)=>m.role==='tool');expect(tools.length).toBeGreaterThan(0);
    expect(JSON.stringify(tools)).not.toMatch(/collaboration member unavailable|isError.*true/);
    expect(s.runs[0].execution_ledger?.policyBatches?.length).toBeGreaterThan(0);
  }finally{await f.cleanup();}
},20_000);
it('new explicit selection can add members in an existing personal conversation',async()=>{
  const f=await fixture('existing-new-selection');try{
    expect((await f.command({op:'send',key:'first-only',ids:['first']})).ok).toBe(true);await f.settled();
    expect(agentIds(await f.command({op:'snapshot'}))).toEqual(['first','owner']);
    expect((await f.command({op:'send',key:'new-selection'})).ok).toBe(true);const s=await f.settled();
    expect(agentIds(s)).toEqual(['first','owner','second']);expect(s.runs).toHaveLength(2);
  }finally{await f.cleanup();}
},20_000);
it.each(['removed','disabled','stopped'])('old accepted submit and retry cannot re-enroll after %s',async kind=>{
  const f=await fixture('replay-'+kind);try{
    const first=await f.command({op:'send',key:'original'});expect(first.ok).toBe(true);await f.settled();
    await f.command({op:'remove',id:'first'});
    if(kind==='disabled')await f.command({op:'disable',id:'first'});
    if(kind==='stopped')await f.command({op:'stop'});
    const before=f.requests.length;
    const replay=await f.command({op:'send',key:'original'});expect(replay.ok).toBe(true);expect(replay.msg.id).toBe(first.msg.id);
    expect(f.requests).toHaveLength(before); // replay is delivery-only
    expect(await f.command({op:'assert-access',id:'first'})).toMatchObject({allowed:false});
    const retry=await f.command({op:'retry'});
    const s=retry.ok?await f.settled():await f.command({op:'snapshot'});
    expect(agentIds(s)).not.toContain('first');expect(s.runs).toHaveLength(1);
    expect(await f.command({op:'assert-access',id:'first'})).toMatchObject({allowed:false});
    expect(s.runs[0].actors.find((a:any)=>a.agent_id==='first').dispatched).toEqual([]);
  }finally{await f.cleanup();}
},20_000);
it('preparing submit replay cannot restore a member removed after the original selection',async()=>{
  const f=await fixture('preparing-replay');try{
    expect((await f.command({op:'fail-before-run',key:'interrupted'})).ok).toBe(false);
    await f.command({op:'remove',id:'first'});
    const replay=await f.command({op:'send',key:'interrupted'});expect(replay.ok).toBe(false);
    expect(agentIds(await f.command({op:'snapshot'}))).not.toContain('first');expect(f.requests).toHaveLength(0);
  }finally{await f.cleanup();}
},20_000);
it('revocation between selection validation and locked admission denies membership and dispatch',async()=>{
  const f=await fixture('admission-revoked');try{
    expect((await f.command({op:'revoke-before-claim',key:'revoked'})).ok).toBe(false);
    const s=await f.command({op:'snapshot'});expect(agentIds(s)).toEqual([]);expect(s.runs).toHaveLength(0);expect(f.requests).toHaveLength(0);
  }finally{await f.cleanup();}
},20_000);

it('actual member atomic write fence rejects revocation after temp write before rename',async()=>{
  const f=await fixture('member-final-write-revoked');try{
    const receipt=await f.command({op:'revoke-at-member-write',key:'write-revoked'});
    expect(receipt.reached).toBe(true);expect(receipt.result.ok).toBe(false);
    const s=await f.command({op:'snapshot'});expect(agentIds(s)).toEqual([]);expect(s.runs).toHaveLength(0);expect(f.requests).toHaveLength(0);
  }finally{await f.cleanup();}
},20_000);


it('semantic fresh admission accepts actual async title activity and sibling index during member write',async()=>{
  const f=await fixture('semantic-activity');try{
    expect(f.initial.meta.title_manually_set).not.toBe(true);expect(agentIds(f.initial)).toEqual([]);
    const receipt=await f.command({op:'semantic-window',kind:'activity',key:'semantic-normal'});
    expect(receipt.reached).toBe(true);expect(receipt.result.ok,JSON.stringify(receipt)).toBe(true);
    const s=await f.settled();expect(agentIds(s)).toEqual(['first','owner','second']);
    expect(s.meta.title).toBe('Semantic generated title');expect(s.meta.title_manually_set).not.toBe(true);
    expect(s.meta.personal_bot_agent_id).toBe('owner');expect(s.meta.space_id).toBeUndefined();expect(s.meta.deleted_at).toBeUndefined();
    const changed=JSON.parse(fs.readFileSync(path.join(f.root,'changed-member-window.json'),'utf8'));
    const rows=Array.isArray(changed.index)?changed.index:changed.index.items;
    expect(rows.some((r:any)=>r.conversation_id!==s.cid&&r.title==='Sibling activity during admission')).toBe(true);
    expect(changed.meta.updated_at).toBe('2030-01-01T00:00:00');
    expect(changed.meta.commander_in_chat).toBe(true);
    expect(changed.meta.participant_summary_updated_at).toBe('2030-01-01T00:00:00');
    expect(s.runs).toHaveLength(1);expect(s.runs[0].input_snapshot.member_agent_ids).toEqual(['owner','first','second']);
    expect(s.messages.filter((m:any)=>m.from==='user')).toHaveLength(1);
    expect(s.messages.some((m:any)=>m.failure_code)).toBe(false);
    const commander=f.requests.filter(r=>r.tools?.some((t:any)=>t.function?.name==='kstar_task'));
    const results=commander.flatMap(r=>r.messages.filter((m:any)=>m.role==='tool'));
    expect(results.some((m:any)=>{try{return JSON.parse(m.content).ok===true&&JSON.parse(m.content).action==='open';}catch{return false;}})).toBe(true);
  }finally{await f.cleanup();}
},20_000);
it.each(['owner','space','deleted','missing-meta','missing-index','ambiguous','duplicate','path'])(
  'semantic fresh admission rejects authority/source change %s at actual member write',async kind=>{
    const f=await fixture('semantic-'+kind);try{
      expect(f.initial.meta.title_manually_set).not.toBe(true);
      const receipt=await f.command({op:'semantic-window',kind,key:'semantic-denied'});
      expect(receipt.reached).toBe(true);expect(receipt.result.ok).toBe(false);
      expect(receipt.result.error).toMatch(/collaboration (authority changed|scope ambiguous|ownership unavailable|index ambiguous)/);
      const s=await f.command({op:'snapshot'});expect(agentIds(s)).toEqual([]);expect(s.runs).toHaveLength(0);
      expect(f.requests.filter(r=>r.tools?.some((t:any)=>t.function?.name==='kstar_task'))).toHaveLength(0);
    }finally{await f.cleanup();}
  },20_000);
