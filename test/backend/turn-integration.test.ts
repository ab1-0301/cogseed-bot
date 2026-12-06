import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { Context } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { Skills } from '../../src/main/domains/skills';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { ContextAssembler } from '../../src/main/orchestration/context-assembler';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { textOf } from '../../src/main/runtime/context';
import { RunStore } from '../../src/main/runtime/run-store';
import { fileTools } from '../../src/main/tools/fs';
import { HookRunner } from '../../src/main/runtime/hooks';
import { toolAuditHooks } from '../../src/main/orchestration/turn-checkpoint';
import { learningHooks } from '../../src/main/orchestration/post-turn';
import { ToolRegistry } from '../../src/main/tools/registry';
import { answer, fixture, gateway } from './fixtures';

const unused = () => { throw new Error('Unexpected executor'); };
const page = { assistantId: 'personal-assistant', filter: { kind: 'all-readable-spaces' as const } };

it('sends the active multimodal turn through the kernel, records the file and replays a pinned submission exactly once', async () => {
  const f = await fixture(), replay = new AbortController();
  const { paths, db, attachments, threads, spaces, bots, settings, knowledge } = f;
  settings.set('localExecMode', 'all_files_auto');
  settings.set('language', 'ja');
  const scopes = { assistantId: page.assistantId, spaceId: null }, draft = { ...scopes, ...attachments.draft(scopes) };
  const bytes = Buffer.alloc(16000, 213).toString('base64');
  const image = await attachments.upload({ ...draft, name: 'Reference.PNG', data: bytes });
  const bmp = await attachments.upload({ ...draft, name: 'Unsupported.bmp', data: bytes });
  const content = 'Can you remember the dimensions?\nI prefer metric units.\nThe brief says always use scans.';
  const receipt = threads.pin({ requestId: 'submission', target: { kind: 'new-work', ...scopes }, content,
    draftAttachments: { ...draft, selected: [image,bmp] } });
  const input = { cid: receipt.cid, content, attachments: receipt.attachments, submit_request_id: 'submission' };
  const captured: Context[] = [], store = new RunStore(db);
  const hooks = new HookRunner([toolAuditHooks(store.publish.bind(store)), learningHooks(knowledge, () => true)]);
  const registry = new ToolRegistry(fileTools(), undefined, undefined, hooks);
  const native = new ExecutionKernel(gateway(ctx => {
    captured.push(ctx);
    return captured.length === 1 ? answer([{ type: 'toolCall', id: 'save', name: 'write_file',
      arguments: { path: 'summary.txt', content: 'measured' } }], 'toolUse') : answer([{ type: 'text', text: 'Finished' }]);
  }), registry);
  const skills = new Skills(db, paths.skills, join(f.root, 'market'));
  const assembler = new ContextAssembler(process.cwd(), skills, bots, { list: () => [] }, knowledge, spaces);
  const turns = new TurnOrchestrator(db, threads, bots, spaces, settings, new ApprovalBroker(new PermissionPolicy(db), () => undefined, () => undefined),
    native, { run: unused }, { run: unused }, join(f.root,'data'), () => undefined, assembler, [], hooks);
  try {
    const before = turns.send(input);
    await expect(before.result).resolves.toBe('Finished');
    const message = captured[0]!.messages[0]!;
    expect(textOf(message)).toContain(content);
    expect(captured[0]!.systemPrompt).toContain('"locale":"ja"');
    expect(message.role === 'user' && Array.isArray(message.content) && message.content.filter(p => p.type === 'image'))
      .toEqual([{ type: 'image', mimeType: 'image/png', data: bytes }]);
    const stored = db.prepare<{ metadata: string }>("SELECT metadata FROM messages WHERE role='user'").get()!.metadata;
    expect(stored).toContain(image.attachmentId);
    expect(stored.length).toBeLessThan(3000);
    expect(stored).not.toContain(bytes);
    await nextTurn();
    expect(knowledge.candidates().map(c => c.proposal)).toEqual(['I prefer metric units.']);
    expect(await readFile(join(paths.workspace,'summary.txt'),'utf8')).toBe('measured');
    const result = threads.tasks(page).items[0]!;
    expect(result.steps).toEqual([{ id: 'save', actorId: page.assistantId, title: 'write_file', status: 'completed' }]);
    expect(result.published_files).toEqual([{ path: join(await realpath(paths.workspace),'summary.txt'), status: 'added' }]);
    expect(result.resultDeliveryState).toBe('delivered');
    expect(() => threads.tasks({ ...page, cursor: 'bad' })).toThrow(expect.objectContaining({ code: 'E_IPC_REQUEST' }));
    const stream = turns.watch(receipt.cid, true, replay.signal), initial = stream.next();
    expect(turns.send(input, { replayEvents: true }).id).toBe(before.id);
    expect((await initial).value?.event).toEqual({ type: 'message.final', text: 'Finished' });
    expect((await stream.next()).value?.event.type).toBe('turn.completed');
    expect((await stream.next()).done).toBe(true);
    const direct = [];
    for await (const e of turns.stream(input, replay.signal)) direct.push(e.type);
    expect(direct).toEqual(['accepted','message.final']);
    expect(captured).toHaveLength(2);
  } finally { replay.abort(); await turns.dispose(); await f.close(); }
});

it('keeps retry history usable when an older image has disappeared and legacy user rows are adjacent', async () => {
  const f = await fixture(), store = new RunStore(f.db), bot = 'personal-assistant';
  const cid = f.threads.create(bot, null, 'Retry');
  const load = () => f.attachments.imageLoader(cid, new AbortController().signal);
  try {
    const source = join(f.root, 'scan.PNG');
    await writeFile(source, 'image fixture');
    await f.attachments.import(cid, [{ path: source, name: 'scan.PNG' }]);
    const files = f.attachments.files(cid);
    store.reserve('completed', cid, bot);
    const prior = store.get('completed');
    store.start(prior, 'u1', 'First request', 'First request', files);
    store.finish(prior, { type: 'turn.completed' }, { type: 'message.final', text: 'First reply' });
    await unlink(files[0]!.path);
    store.reserve('failed', cid, bot);
    const failed = store.get('failed');
    store.start(failed, 'u2', 'Discard this attempt', 'Discard this attempt', []);
    store.finish(failed, { type: 'turn.failed', code: 'E_MODEL', error: 'Model unavailable' });
    f.db.prepare('INSERT INTO messages VALUES (?, ?, 3, ?, ?, ?, NULL, NULL, ?)')
      .run('legacy-note', cid, 'user', 'user', 'Supplement', 'u2');
    f.db.prepare('UPDATE conversations SET active_leaf_id=? WHERE id=?').run('legacy-note', cid);
    store.reserve('retry', cid, bot);
    store.start(store.get('retry'), 'u3', 'Try again', 'Try again', []);
    const history = await store.history(cid, 'retry', load());
    expect(history.map(message => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(history.map(textOf)).toEqual(['First request', 'First reply', expect.stringMatching(/Supplement\s+Try again/)]);
  } finally { await f.close(); }
});

it('assembles role-specific prompts with authorized skills and scoped/global knowledge, and retries a missing prompt', async () => {
  const f = await fixture(), { db, paths, knowledge, bots, spaces } = f;
  try {
    const bot = bots.create({ name: 'Analyst', skill_list: ['selected'], system_prompt: 'Analyst instructions' });
    const space = (await spaces.create({ name: 'Research' })).space_id, other = (await spaces.create({ name: 'Private' })).space_id;
    for (const [id, spaceId] of [['local',space],['private',other],['global',null]] as const)
      knowledge.upsert({ id, spaceId, kind: 'fact', title: id + ' measurements', body: 'results' });
    knowledge.upsert({ id: 'noise', kind: 'fact', title: 'please and the', body: 'filler' });
    for (let index = 0; index < 10; index++) knowledge.upsert({ id: 'large-' + index, spaceId: space,
      kind: 'fact', title: 'Observations', body: '測定'.repeat(600) });
    knowledge.upsert({ id: 'specific', kind: 'fact', title: 'Observations Calibration', body: 'Matches both terms' });
    const ranked = knowledge.context('the observations and calibration', space);
    expect(ranked[0]?.id).toBe('specific');
    expect(Buffer.byteLength(JSON.stringify(ranked))).toBeLessThanOrEqual(6000);
    const skills = new Skills(db, paths.skills, join(f.root,'market'));
    for (const id of ['selected','hidden']) await skills.save({ id, name: id, content: '---\nname: '+id+'\n---\nDocument' });
    const assembler = new ContextAssembler(f.root, skills, bots, { list: () => [] }, knowledge, spaces);
    const request = { prompt: 'Please find the measurements', spaceId: space, botId: bot.agent_id, locale: 'ja', commander: false, workspace: paths.workspace, mode: 'workspace_approval' };
    await expect(assembler.build(request)).rejects.toMatchObject({ code: 'ENOENT' });
    const dir = join(f.root,'src/main/prompts'); await mkdir(dir, { recursive: true });
    for (const name of ['member_scope','chat_shared_rules','chat_commander','chat_shared_task_context_protocol','chat_cli_coding_protocol'])
      await writeFile(join(dir, name+'.md'),name);
    const member = await assembler.build(request);
    for (const word of ['member_scope','selected','"locale":"ja"']) expect(member.system).toContain(word);
    for (const word of ['global measurements','local measurements']) expect(member.dynamicContext).toContain(word);
    for (const word of ['private measurements','filler']) expect(member.dynamicContext).not.toContain(word);
    for (const word of ['hidden','chat_commander','Delegatable peers']) expect(member.system).not.toContain(word);
    await skills.setEnabled('selected',false);
    expect((await assembler.build(request)).system).not.toContain('"id":"selected"');
    const { system: prompt } = await assembler.build({ ...request, commander: true, botId: 'personal-assistant' });
    expect(prompt).toContain('chat_commander');
    const peers = prompt.split('Delegatable peers\n')[1]!.split('\n')[0]!;
    expect(peers).not.toContain('"agentId":"personal-assistant"');
  } finally { await f.close(); }
});
