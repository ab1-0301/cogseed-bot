import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { LocalCliExecutor, type Cli } from '../../src/main/runtime/executors/cli';
import type { RunEvent } from '../../src/main/runtime/events';
import { fixture, scope } from './fixtures';

const unused = () => { throw new Error('Unexpected executor'); };

// The fixture binaries speak the vendors' stdout/stdin protocols, including ACP session/load.
async function binary(dir: string, name: Cli, source: string) {
  const entry = join(dir, name + '.cjs');
  await writeFile(entry, '#!/usr/bin/env node\n' + source);
  if (process.platform === 'win32') await writeFile(join(dir,name+'.cmd'), '@"%~dp0'+name+'.cjs" %*\r\n');
  else { await writeFile(join(dir,name), '#!/usr/bin/env node\n'+source); await chmod(join(dir,name),0o755); }
}
const eventsScript = "const send = frame => process.stdout.write(JSON.stringify(frame)+'\\n');\n";
it('resumes Codex with a single fresh user message, retries silent session loss, and preserves a visible failure', async () => {
  const f = await fixture(), dir = join(f.root,'bin'), dump = join(f.paths.workspace,'calls.jsonl');
  await mkdir(dir); vi.stubEnv('PATH',dir+delimiter+process.env.PATH);
  const bot = f.bots.create({ name:'Codex', system_prompt:'Use the project rules.', runtime:{kind:'codex'} });
  const cid = f.threads.create(bot.agent_id,null,'CLI continuity');
  const turns = new TurnOrchestrator(f.db,f.threads,f.bots,f.spaces,f.settings,new ApprovalBroker(new PermissionPolicy(f.db), unused,unused),
    {run:unused},new LocalCliExecutor('node'),{run:unused},join(f.root,'data'),()=>undefined);
  try {
    await binary(dir,'codex',eventsScript + `
      let prompt = '';
      process.stdin.on('data', s => prompt += s);
      process.stdin.on('end', () => {
        const args = process.argv.slice(2), resume = args.includes('resume');
        require('node:fs').appendFileSync('calls.jsonl',JSON.stringify({args,prompt})+'\\n');
        if (prompt === 'session missing' && resume) return process.exit(1);
        send({type:'thread.started', thread_id:'thread-7'});
        if (prompt === 'visible failure') {
          send({type:'item.completed',item:{id:'partial',type:'agent_message',text:'partial output'}});
          return process.exitCode = 1;
        }
        for (const [id,type,object] of [['command','command_execution',{exit_code:null}],['file','file_change',{changes:[]}],
          ['mcp','mcp_tool_call',{tool:'search',result:{content:[]}}],['web','web_search',{query:'example'}]]) {
          send({type:'item.started',item:{id,type,...object}});
          send({type:'item.completed',item:{id,type,...object,status:'completed'}});
        }
        send({type:'item.completed',item:{id:'answer',type:'agent_message',text:'finished'}});
        send({type:'turn.completed'});
      });`);
    const send = (content: string) => turns.send({cid,content,execution_config:{model:'cli-model'}});
    const first = send('first request'); await expect(first.result).resolves.toBe('finished');
    expect(f.threads.cliSession(cid,bot.agent_id,'codex')).toBe('thread-7');
    await expect(send('next request').result).resolves.toBe('finished');
    const expired = send('session missing'); await expect(expired.result).resolves.toBe('finished');
    const failed = send('visible failure'); await expect(failed.result).rejects.toMatchObject({code:'E_CLI_EXIT'});
    const calls = (await readFile(dump,'utf8')).trim().split('\n').map(s=>JSON.parse(s) as {args:string[]; prompt:string});
    expect(calls.map(c=>c.prompt)).toEqual(['Use the project rules.\n\nfirst request','next request','session missing','Use the project rules.\n\nsession missing','visible failure']);
    expect(calls[0]!.args).toContain('--sandbox');
    expect(calls[1]!.args).toEqual(['exec','--model','cli-model','resume','--json','--skip-git-repo-check','thread-7','-']);
    const metrics = (id:string) => f.db.prepare('SELECT model,step_count,tool_count,error_code,duration_ms FROM runs WHERE id=?').get(id);
    expect(metrics(first.id)).toMatchObject({model:'cli-model',step_count:1,tool_count:4,duration_ms:expect.any(Number)});
    expect(metrics(expired.id)).toMatchObject({step_count:2});
    expect(metrics(failed.id)).toMatchObject({model:'cli-model',step_count:1,error_code:'E_CLI_EXIT'});
  } finally { vi.unstubAllEnvs(); await turns.dispose(); await f.close(); }
});

it('decodes Claude error results, nullable OpenCode tools, and ACP replay boundaries', async () => {
  const f = await fixture(), dir = join(f.root,'bin');
  await mkdir(dir); vi.stubEnv('PATH',dir+delimiter+process.env.PATH);
  try {
    await binary(dir,'claude',eventsScript+`
      send({type:'assistant',message:{content:[{type:'tool_use',id:'c',name:'Read',input:{path:'a'}}]}});
      send({type:'user',message:{content:[{type:'tool_result',tool_use_id:'c',content:'missing',is_error:true}]}});
      send({type:'result',is_error:true,result:'turn failed'});`);
    await binary(dir,'opencode',eventsScript+`
      send({type:'tool_use',part:{tool:'read',callID:'o',text:null,state:{status:'running',output:null}}});
      send({type:'tool_use',part:{tool:'read',callID:'o',text:null,state:{status:'completed',output:null}}});
      send({type:'text',part:{text:'ok'}}); send({type:'step_finish'});`);
    await binary(dir,'hermes',eventsScript+`
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const r = JSON.parse(line);
        if (r.id === 1) return send({id:1,result:{protocolVersion:1}});
        if (r.id === 2 && r.method === 'session/load' && r.params.sessionId === 'saved') {
          send({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{text:'old'}}}});
          return send({id:2,result:{}});
        }
        if (r.id === 3 && r.params.prompt[0].text === 'latest') {
          send({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{text:'new'}}}});
          return send({id:3,result:{stopReason:'end_turn'}});
        }
        process.exit(1);
      });`);
    const executor = new LocalCliExecutor('node'), events: RunEvent[] = [];
    const collect = async (cli:Cli,id?:string) => {
      events.length = 0;
      for await (const event of executor.run(cli,'latest',scope(f.paths.workspace),undefined,id)) events.push(event);
    };
    await expect(collect('claude')).rejects.toMatchObject({code:'E_CLI',message:'turn failed'});
    expect(events).toEqual([{type:'tool.start',id:'c',name:'Read'},{type:'tool.result',id:'c',name:'Read',text:'missing',isError:true}]);
    await collect('opencode'); expect(events.map(e=>e.type)).toEqual(['tool.start','tool.result','text.delta','message.final']);
    expect(events[1]).toMatchObject({text:'',isError:false});
    await collect('hermes','saved'); expect(events).toEqual([{type:'text.delta',text:'new'},{type:'message.final',text:'new'}]);
  } finally { vi.unstubAllEnvs(); await f.close(); }
});
