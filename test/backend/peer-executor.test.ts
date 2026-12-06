import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PeerExecutor } from '../../src/main/runtime/executors/peer';
import type { PeerTask } from '../../src/main/runtime/executors/peer-protocol';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { fixture, fixtureVault } from './fixtures';

vi.mock('electron', () => ({utilityProcess:{}}));
it('sends the assembled brief to localhost, persists peer metrics and sends authenticated HTTP cancellation', async () => {
  const f = await fixture(), vault = await fixtureVault(f.paths.local);
  const grant = 'peer-fixture', calls: PeerTask[] = [], cancels:string[] = [];
  let admitted!: () => void;
  const waiting = new Promise<void>(resolve => { admitted = resolve; });
  const server = createServer(async (req,res) => {
    if (req.headers.authorization !== 'Bearer '+grant) { res.writeHead(401).end(); return; }
    let bytes = ''; for await (const part of req) bytes+=part;
    const payload: {envelope:PeerTask;action?:string;message_id?:string} = JSON.parse(bytes);
    if (payload.action === 'cancel') { cancels.push(payload.message_id!); res.end('{"ok":true}'); return; }
    calls.push(payload.envelope);
    if (calls.length === 2) { admitted(); return; }
    res.end(JSON.stringify({ok:true,task_id:payload.envelope.task_id,text:'reviewed'}));
  });
  const bot = f.bots.create({name:'Remote reviewer',system_prompt:'Check the evidence.',runtime:{kind:'peer'}});
  const cid = f.threads.create(bot.agent_id,null,'Review'), peers = new PeerExecutor(f.db,vault,fetch);
  const unused = () => { throw Error('Unexpected executor'); };
  const turns = new TurnOrchestrator(f.db,f.threads,f.bots,f.spaces,f.settings,new ApprovalBroker(new PermissionPolicy(f.db), unused,unused),
    {run:unused},{run:unused},peers,join(f.root,'data'),()=>undefined);
  try {
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    await peers.register(bot.agent_id,'http://localhost:'+(server.address() as AddressInfo).port,grant);
    const first = turns.send({cid,content:'Please review.'});
    await expect(first.result).resolves.toBe('reviewed');
    expect(calls[0]?.payload.parts[0]?.text).toBe('Check the evidence.\n\nPlease review.');
    const second = turns.send({cid,content:'Wait for the document'});
    await waiting; turns.abort(cid);
    await expect(second.result).rejects.toBeDefined();
    expect(cancels).toEqual([calls[1]!.message_id]);
    expect(f.db.prepare('SELECT model,step_count,status,error_code FROM runs ORDER BY rowid').all()).toEqual([
      {model:bot.agent_id,step_count:1,status:'completed',error_code:null},{model:bot.agent_id,step_count:1,status:'aborted',error_code:'E_ABORT'}
    ]);
  } finally {
    await turns.dispose(); peers.dispose(); server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve()));
    vault.dispose(); await f.close();
  }
});
