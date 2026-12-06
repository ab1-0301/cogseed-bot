import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Context } from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';
import { openStateDb } from '../../src/main/infra/db';
import { stateMigrations } from '../../src/main/infra/schema';
import { Conversations } from '../../src/main/orchestration/conversations';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { summarizeCompact, textOf } from '../../src/main/runtime/context';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { RunStore } from '../../src/main/runtime/run-store';
import { answer, fixture, gateway, model, scope } from './fixtures';

const bot = 'personal-assistant';
const page = { assistantId: bot, filter: { kind: 'all-readable-spaces' as const }, limit: 1 };
const unused = () => { throw new Error('Unexpected executor'); };

function start(store: RunStore, cid: string, id: string, content: string) {
  store.reserve(id, cid, bot);
  const run = store.get(id);
  store.start(run, id + '-user', content, content, []);
  return run;
}
function finish(store: RunStore, run: ReturnType<typeof start>, text: string) {
  store.finish(run, { type: 'turn.completed' }, { type: 'message.final', text });
  return store.activeBranchIds(run.cid).at(-1)!;
}
function openPrevious(path: string, version: number) {
  const db = new Database(path);
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL) STRICT');
  for (const [i, sql] of stateMigrations.slice(0, version).entries()) {
    db.exec(sql);
    db.prepare("INSERT INTO schema_migrations VALUES (?,'2026-12-01')").run(i + 1);
  }
  return db;
}

it('migrates out-of-order v3 rows and keeps the two branch projections and timestamp cursor consistent', async () => {
  const f = await fixture(), path = join(f.root, 'v3.db'), v3 = openPrevious(path, 3);
  try {
    v3.exec(`INSERT INTO conversations(id,assistant_id) VALUES ('thread','${bot}'),('other','${bot}'),('empty','${bot}');
      INSERT INTO messages (id,conversation_id,seq,role,text,created_at) VALUES
        ('a2','thread',8,'assistant','original reply','2026-12-01'),('other1','other',1,'user','other thread','2026-12-01'),
        ('a1','thread',2,'user','original request','2026-12-01');`);
  } finally { v3.close(); }
  const db = openStateDb(path);
  try {
    expect(db.prepare('SELECT id,parent_id FROM messages ORDER BY id').all()).toEqual([
      { id: 'a1', parent_id: null }, { id: 'a2', parent_id: 'a1' }, { id: 'other1', parent_id: null }]);
    expect(db.prepare('SELECT id,active_leaf_id FROM conversations ORDER BY id').all()).toEqual([
      { id: 'empty', active_leaf_id: null }, { id: 'other', active_leaf_id: 'other1' }, { id: 'thread', active_leaf_id: 'a2' }]);
    const threads = new Conversations(db, f.attachments);
    const runs = new RunStore(db);
    runs.recordCompaction('thread', 'a2', 'original summary', 20);
    expect(() => threads.checkout('thread', 'other1')).toThrow(expect.objectContaining({ code: 'E_NOT_FOUND' }));
    threads.checkout('thread', 'a1');
    const leaf = finish(runs, start(runs, 'thread', 'branch', 'new request'), 'new reply');
    expect(threads.branches('thread')).toMatchObject({ activeLeafId: leaf, nodes: [
      { id: 'a1', parentId: null }, { id: 'a2', parentId: 'a1' }, { id: 'branch-user', parentId: 'a1' }, { id: leaf, parentId: 'branch-user' }
    ] });
    expect(runs.activeBranchIds('thread')).toEqual(['a1', 'branch-user', leaf]);
    expect((await runs.history('thread')).map(textOf)).toEqual(['original request\n\n\nnew request', 'new reply']);
    db.prepare("UPDATE messages SET created_at='2026-12-01'").run();
    const seen = [];
    for (let cursor: string | null = ''; cursor !== null;) {
      const result: ReturnType<Conversations['page']> = threads.page({ ...page, ...(cursor && { cursor }) });
      seen.push(...result.items.map(m => m.key));
      cursor = result.nextCursor;
    }
    expect(seen).toEqual(['a1', 'other1', 'branch-user', leaf].sort().reverse());
    const search = (query: string) => threads.search({ assistantId: bot, query }).map(row => row.snippet);
    expect(search('reply')).toEqual(['new reply']);
    expect(search('other')).toEqual(['other thread']);
    runs.recordCompaction('thread', 'a1', 'later ancestor summary', 20);
    threads.checkout('thread', 'a2');
    expect(search('reply')).toEqual(['original reply']);
    expect((await runs.history('thread')).map(textOf)).toEqual(['<conversation_summary>\noriginal summary\n</conversation_summary>']);
  } finally { db.close(); await f.close(); }
});

it('repairs v4 returned steering chains and keeps the original rows, receipt and surviving branches across reopen', async () => {
  const f = await fixture(), path = join(f.root, 'v4.db'), old = openPrevious(path, 4);
  let reply: string;
  const returned = [{ id: 'first', content: 'Returned instruction one' }, { id: 'second', content: 'Returned instruction two' }];
  try {
    const threads = new Conversations(old, f.attachments), runs = new RunStore(old);
    const cid = threads.create(bot, null, 'Steering', 'thread'), run = start(runs, cid, 'working', 'Original request');
    runs.steer(run, 'consumed', 'Applied instruction');
    for (const { id, content } of returned) runs.steer(run, id, content);
    reply = finish(runs, run, 'Reply to the applied instruction');
    runs.event(run.id, { type: 'turn.unconsumed', steering: returned, followUps: [{ id: 'later', content: 'Next turn' }] });
    threads.checkout(cid, 'first');
    const branch = start(runs, cid, 'fork', 'Forked request');
    finish(runs, branch, 'Forked reply');
    threads.checkout(cid, 'second');
    old.exec(`INSERT INTO permission_rules VALUES
      ('live','session','thread','file','*','ask',0,'2026'),('old-space','space','removed','file','*','allow',0,'2026'),
      ('old-thread','session','removed','skill','*','allow',0,'2026'),('global','global',NULL,'bash','pwd','allow',0,'2026');`);
  } finally { old.close(); }
  try {
    for (let open = 0; open < 2; open++) {
      const db = openStateDb(path);
      try {
        const threads = new Conversations(db, f.attachments), runs = new RunStore(db);
        const { nodes, activeLeafId } = threads.branches('thread');
        expect(activeLeafId).toBe('consumed');
        expect(nodes.filter(n => n.id === 'first' || n.id === 'second')).toEqual([]);
        expect(nodes.filter(n => n.parentId === 'consumed').map(n => n.id)).toEqual([reply, 'fork-user']);
        expect(runs.activeBranchIds('thread')).toEqual(['working-user','consumed']);
        expect(threads.search({ assistantId: bot, query: 'Returned' })).toEqual([]);
        expect(db.prepare('SELECT id,text content FROM returned_steering_v4 ORDER BY seq').all()).toEqual(returned);
        expect(db.prepare("SELECT json_extract(payload,'$.steering') items FROM run_events WHERE type='turn.unconsumed'").get()?.items)
          .toBe(JSON.stringify(returned));
        expect(db.prepare('SELECT id FROM permission_rules ORDER BY id').all()).toEqual([{ id: 'global' }, { id: 'live' }]);
      } finally { db.close(); }
    }
  } finally { await f.close(); }
});

it('persists an automatic compaction at its evicted reply and reuses the exact prefix on subsequent runs', async () => {
  const f = await fixture(), cid = f.threads.create(bot, null, 'Compaction'), store = new RunStore(f.db);
  const anchor = finish(store, start(store, cid, 'old', 'Prior goals '.repeat(2500)), 'Old response');
  const summary = vi.fn(async () => 'Previous findings and choices');
  const contexts: Context[] = [];
  const kernel = new ExecutionKernel(gateway(ctx => {
    contexts.push(ctx);
    return answer([{ type: 'text', text: 'Next answer' }]);
  }, { ...model, contextWindow: 2600 }), { models: () => [], readOnly: () => true, execute: unused }, 4, 32, summary);
  const approvals = new ApprovalBroker(new PermissionPolicy(f.db), () => undefined, unused);
  const turns = new TurnOrchestrator(f.db, f.threads, f.bots, f.spaces, f.settings, approvals, kernel,
    { run: unused }, { run: unused }, join(f.root, 'data'), () => undefined);
  try {
    await turns.send({ cid, content: 'current request' }).result;
    await turns.send({ cid, content: 'a new request' }).result;
    expect(summary).toHaveBeenCalledOnce();
    expect(f.db.prepare('SELECT anchor_message_id,summary FROM compactions').all()).toEqual([
      { anchor_message_id: anchor, summary: 'Previous findings and choices' }]);
    expect(contexts[0]!.messages[0]).toEqual(contexts[1]!.messages[0]);
    expect(contexts[1]!.messages.map(textOf)).toEqual([
      '<conversation_summary>\nPrevious findings and choices\n</conversation_summary>', 'current request', 'Next answer', 'a new request'
    ]);
    expect((await new RunStore(f.db).history(cid))[0]).toEqual(contexts[0]!.messages[0]);
    await expect(turns.compact(cid)).resolves.toMatchObject({ compacted: true });
    await expect(turns.compact(cid)).resolves.toEqual({ compacted: false });
    expect(summary).toHaveBeenCalledOnce();
  } finally { await turns.dispose(); approvals.dispose(); await f.close(); }
});

it('uses steering that arrives during compaction before invoking the model for the active turn', async () => {
  const events: string[] = [], first = { role: 'user' as const, content: 'Old input '.repeat(4000), timestamp: 0 };
  const steer: { id: string; content: string }[] = [];
  const kernel = new ExecutionKernel(gateway(ctx => {
    events.push(textOf(ctx.messages.at(-1)!));
    return answer([{ type: 'text', text: 'Done' }]);
  }, { ...model, contextWindow: 2600 }), { models: () => [], readOnly: () => true, execute: unused }, 4, 32, async () => {
    steer.push({ id: 'steer', content: 'Change the focus' });
    return 'Old notes';
  });
  await kernel.run({ prompt: '', config: {}, ctx: scope('/tmp'), drainSteer: () => steer.splice(0),
    messages: [first, { ...answer([{ type: 'text', text: 'Old answer' }]), messageId: 'anchor' }, { ...first, content: 'New input' }]
  }, () => undefined, () => undefined);
  expect(events).toEqual(['Change the focus']);
});

it('retains the carried digest when a second compaction evicts more than 32 messages', async () => {
  const pairs = (n: number) => Array.from({ length: n }, (_, i) => [
    { role: 'user' as const, content: 'Goal ' + i, timestamp: i },
    { ...answer([{ type: 'text', text: 'Agreed ' + i }]), messageId: 'reply-' + i }
  ]).flat();
  const first = await summarizeCompact(pairs(1), 2048, async () => 'Keep the original delivery date.', true);
  const second = await summarizeCompact([...first.messages, ...pairs(24)], 2048, undefined, true);
  expect(second.compacted?.summary).toContain('Keep the original delivery date.');
  expect(second.compacted?.summary).toContain('Goal 23');
  expect(textOf(second.messages[0]!).match(/<conversation_summary>/g)).toHaveLength(1);
});
