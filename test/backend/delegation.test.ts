import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import type { ExecutionKernel } from '../../src/main/runtime/kernel';
import { fixture } from './fixtures';

it('forwards multi-hop tool and approval events in order with the original actor and enforces depth and cycles', async () => {
  const f = await fixture(), root = 'personal-assistant';
  const [middle, leaf, last] = ['Editor','Reviewer','Formatter'].map(name => f.bots.create({name}).agent_id) as [string,string,string];
  const cid = f.threads.create(root,null,'Delegation');
  const broker = new ApprovalBroker(new PermissionPolicy(f.db), () => undefined, (scope, requestId) => {
    turns.approvalRequested(scope.runId,requestId);
    queueMicrotask(() => broker.respond(requestId,'action','allow_once'));
  });
  const task = (parentTaskId: string, peerId: string) => ({parentTaskId,peerId,message:'Review the draft',purpose:'Review'});
  const reply = 'Review finished\n```cogseed-result\n'+JSON.stringify({status:'completed',summary:'Reviewed',files:[],open_questions:[]})+'\n```';
  const native: Pick<ExecutionKernel,'run'> = {
    async run({ctx}, emit) {
      if (ctx.botId === root) await turns.delegate(task(ctx.runId,middle),ctx.signal,true);
      if (ctx.botId === middle) {
        expect(ctx.commander).toBe(true);
        await expect(turns.delegate(task(ctx.runId,root),ctx.signal,true)).rejects.toMatchObject({code:'E_DELEGATION_LOOP'});
        await turns.delegate(task(ctx.runId,leaf),ctx.signal,true);
      }
      if (ctx.botId === leaf) {
        emit({type:'tool.start',id:'review',name:'review'});
        await ctx.ask({kind:'action',title:'Review',summary:'Read the draft'},ctx.signal);
        emit({type:'tool.result',id:'review',name:'review',text:'done',isError:false});
        await turns.delegate(task(ctx.runId,last),ctx.signal,true);
      }
      if (ctx.botId === last) {
        expect(ctx.commander).toBe(false);
        await expect(turns.delegate(task(ctx.runId,root),ctx.signal,true)).rejects.toMatchObject({code:'E_DELEGATION_SCOPE'});
      }
      emit({type:'message.final',text:reply});
      return reply;
    }
  };
  const unused = () => { throw new Error('Unexpected executor'); };
  const turns = new TurnOrchestrator(f.db,f.threads,f.bots,f.spaces,f.settings,broker,native,{run:unused},{run:unused},join(f.root,'data'),()=>undefined);
  try {
    const run = turns.send({cid,content:'Start'}); await run.result;
    expect(f.db.prepare('SELECT parent_depth,trace_id FROM runs ORDER BY parent_depth').all())
      .toEqual([0,1,2,3].map(parent_depth=>({parent_depth,trace_id:run.id})));
    const forwarded = f.db.prepare('SELECT type,json_extract(payload,\'$.actorId\') actor FROM run_events WHERE run_id=? ORDER BY seq').all(run.id);
    expect(forwarded).toEqual([...['tool.start','approval.requested','tool.result'].map(type=>({type,actor:leaf})),{type:'turn.completed',actor:null}]);
    expect(f.threads.tasks({assistantId:root,filter:{kind:'all-readable-spaces'}}).items[0]?.steps)
      .toEqual([{id:'review',actorId:leaf,title:'review',status:'completed'}]);
  } finally { await turns.dispose(); broker.dispose(); await f.close(); }
});
