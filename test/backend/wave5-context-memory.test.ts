import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';
import { Skills } from '../../src/main/domains/skills';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { ContextAssembler } from '../../src/main/orchestration/context-assembler';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { learningHooks, learningProposals } from '../../src/main/orchestration/post-turn';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { microCompact, summarizeCompact, textOf, tokens, type HistoryMessage } from '../../src/main/runtime/context';
import type { LocalCliExecutor } from '../../src/main/runtime/executors/cli';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { RunStore } from '../../src/main/runtime/run-store';
import { ToolRegistry } from '../../src/main/tools/registry';
import { answer, fixture, gateway, model, scope } from './fixtures';

const user = (content: string): HistoryMessage => ({ role: 'user', content, timestamp: 1 });
const assistant = (text: string, messageId: string): HistoryMessage => ({ ...answer([{ type: 'text', text }]), messageId });
const botId = 'personal-assistant';

it('keeps persona, rules and sorted authorized catalogs stable while returning only prompt-specific knowledge', async () => {
  const f = await fixture(), skills = new Skills(f.db, f.paths.skills, join(f.root, 'market'));
  const connected = (id: string, enabled = true) => ({ id, enabled, display_name: id, status: { kind: 'connected' as const } });
  const connectors = [connected('z-service'), connected('a-service'), connected('disabled', false),
    { ...connected('offline'), status: { kind: 'disconnected' as const } }];
  try {
    for (const id of ['z-skill', 'a-skill', 'h-skill']) await skills.save({ id, name: id, content: '---\nname: ' + id + '\n---\nSkill' });
    await skills.setEnabled('h-skill', false);
    f.bots.create({ name: 'Analyst' }); f.bots.create({ name: 'Researcher' });
    const spaceId = (await f.spaces.create({ name: 'Measurements' })).space_id;
    const assembler = new ContextAssembler(process.cwd(), skills, f.bots, { list: () => connectors.reverse() }, f.knowledge, f.spaces);
    const input = { botId, commander: true, workspace: f.paths.workspace, mode: 'workspace_approval', locale: 'en', spaceId };
    const empty = await assembler.build({ ...input, prompt: 'Nothing' });
    expect(empty).not.toHaveProperty('dynamicContext');
    for (const [id, body] of [['quartzite', 'first excerpt'], ['neutrino', 'second excerpt']] as const)
      await f.knowledge.upsert({ id, title: id, body, kind: 'fact', spaceId });
    const first = await assembler.build({ ...input, prompt: 'quartzite' }), second = await assembler.build({ ...input, prompt: 'neutrino' });
    expect(first.system).toBe(empty.system); expect(second.system).toBe(first.system);
    const section = (title: string) => JSON.parse(first.system.split(title + '\n')[1]!.split('\n')[0]!);
    expect(section('Enabled skills').map((s: { id: string }) => s.id)).toEqual(['a-skill', 'z-skill']);
    expect(section('Connected connectors').map((c: { id: string }) => c.id)).toEqual(['a-service', 'z-service']);
    expect(section('Delegatable peers').map((p: { agentId: string }) => p.agentId))
      .toEqual(f.bots.peers().map(p => p.agentId).filter(id => id !== botId).sort((a, b) => a.localeCompare(b, 'en')));
    expect(first.system).not.toMatch(/relevant_knowledge|first excerpt|second excerpt/);
    expect(first.dynamicContext).toMatch(/^<relevant_knowledge>\n.*first excerpt.*\n<\/relevant_knowledge>$/);
    expect(second.dynamicContext).toContain('second excerpt');
    expect(first.dynamicContext).not.toContain('second excerpt'); expect(second.dynamicContext).not.toContain('first excerpt');
  } finally { await f.close(); }
});

it('injects retrieval only into the current native model view and the current external input, including resumed sessions', async () => {
  const f = await fixture(), contexts: Context[] = [], cliInputs: string[] = [];
  const skills = new Skills(f.db, f.paths.skills, join(f.root, 'market'));
  const assembler = new ContextAssembler(process.cwd(), skills, f.bots, { list: () => [] }, f.knowledge, f.spaces);
  const approvals = new ApprovalBroker(new PermissionPolicy(f.db), vi.fn(), vi.fn());
  const kernel = new ExecutionKernel(gateway(ctx => { contexts.push(ctx); return answer([{ type: 'text', text: 'recorded' }]); },
    { ...model, contextWindow: 128000 }), new ToolRegistry([]));
  const cli: Pick<LocalCliExecutor, 'run'> = { async *run(_kind, text, _ctx, _model, _resume, onSession) {
    cliInputs.push(text); onSession?.('saved-cli'); yield { type: 'message.final', text: 'finished' };
  } };
  const turns = new TurnOrchestrator(f.db, f.threads, f.bots, f.spaces, f.settings, approvals, kernel, cli, { run: vi.fn() },
    join(f.root, 'data'), vi.fn(), assembler);
  try {
    const cid = f.threads.create(botId, null, 'Native');
    const cliBot = f.bots.create({ name: 'CLI', system_prompt: 'External persona', runtime: { kind: 'codex' } });
    const external = f.threads.create(cliBot.agent_id, null, 'CLI');
    f.db.prepare('INSERT INTO rules VALUES (?,?,?,?,?,NULL,?,NULL)').run(botId, 'static', 'asset', '1', 'House style', new Date().toISOString());
    for (const id of ['quartzite', 'neutrino']) await f.knowledge.upsert({ id, title: id, kind: 'fact', body: 'retrieved-' + id });
    const file = join(f.root, 'pixel.png'), image = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEElEQVR4nGP4w8AARAwQCgAfjgPxzzTeXgAAAABJRU5ErkJggg==';
    await writeFile(file, Buffer.from(image, 'base64'));
    await f.attachments.import(cid, [{ path: file, name: 'pixel.png' }]);
    for (const content of ['quartzite', 'neutrino']) {
      await turns.send({ cid, content, ...(content === 'neutrino' && { attachments: [f.attachments.files(cid)[0]!.attachmentId] }) }).result;
      await turns.send({ cid: external, content }).result;
    }
    expect(contexts[0]!.systemPrompt).toBe(contexts[1]!.systemPrompt);
    expect(contexts[0]!.systemPrompt).toContain('House style');
    expect(contexts[0]!.systemPrompt).not.toContain('retrieved-');
    expect(textOf(contexts[0]!.messages.at(-1)!)).toContain('retrieved-quartzite');
    expect(textOf(contexts[1]!.messages[0]!)).toBe('quartzite');
    expect(textOf(contexts[1]!.messages.at(-1)!)).toContain('retrieved-neutrino');
    expect(contexts[1]!.messages.at(-1)!.content).toContainEqual({ type: 'image', data: image, mimeType: 'image/png' });
    expect(cliInputs[0]).toContain('External persona'); expect(cliInputs[0]).toContain('retrieved-quartzite');
    expect(cliInputs[1]).toMatch(/^<relevant_knowledge>\n.*retrieved-neutrino.*\n<\/relevant_knowledge>\n\nneutrino$/);
    const rows = f.db.prepare<{ text: string; metadata: string }>("SELECT text,metadata FROM messages WHERE role='user' ORDER BY rowid").all();
    expect(rows.map(r => r.text)).toEqual(['quartzite', 'quartzite', 'neutrino', 'neutrino']);
    expect(rows.map(r => r.metadata).join('')).not.toMatch(/retrieved-|<relevant_knowledge>/);
  } finally { await turns.dispose(); approvals.dispose(); await f.close(); }
});

it('masks only older large tool bodies under pressure and keeps their images, call pairs and original history', async () => {
  const image = { type: 'image' as const, mimeType: 'image/png', data: 'AQID' };
  const messages: HistoryMessage[] = [user('Inspect results')];
  for (let i = 0; i < 6; i++) {
    const id = 'call-' + i, output = i === 0 ? 'a'.repeat(10000) : i === 1 ? 'small' : 'b'.repeat(1600);
    messages.push(answer([{ type: 'toolCall', name: 'read_file', id, arguments: { path: id } }], 'toolUse'),
      { role: 'toolResult', toolName: 'read_file', toolCallId: id, isError: i === 0, timestamp: 2,
        content: [{ type: 'text', text: output }, ...(i === 0 ? [image] : [])] });
  }
  messages.push(assistant('Finished inspecting', 'anchor'), user('Continue'));
  const compacted = microCompact(messages), budget = compacted.reduce((sum, m) => sum + tokens(m), 0);
  const summarize = vi.fn(async () => 'summary'), boundary = vi.fn(async () => {});
  const fits = await summarizeCompact(messages, budget, summarize);
  expect(fits).not.toHaveProperty('compacted');
  expect(fits.messages[2]).toEqual({ ...messages[2], content: [
    { type: 'text', text: '[earlier read_file output omitted (10000 chars); re-run if needed]' }, image] });
  expect(fits.messages.slice(3)).toEqual(messages.slice(3));
  expect(textOf(messages[2]!)).toContain('a'.repeat(10000));
  expect((await summarizeCompact(messages, budget + 10000, summarize)).messages).toBe(messages);
  const ctxs: Context[] = [];
  const kernel = new ExecutionKernel(gateway(ctx => { ctxs.push(ctx); return answer([{ type: 'text', text: 'done' }]); },
    { ...model, contextWindow: 8000, maxTokens: 1800 }), new ToolRegistry([]), 4, 32, summarize);
  await kernel.run({ messages, prompt: '', config: {}, ctx: scope(process.cwd()), onCompact: boundary }, vi.fn(), vi.fn());
  expect(ctxs[0]!.messages).toEqual(compacted);
  expect(summarize).not.toHaveBeenCalled(); expect(boundary).not.toHaveBeenCalled();
  expect((await summarizeCompact(messages, budget, summarize, true)).compacted?.anchorIndex).toBe(messages.length - 2);
  expect(summarize).toHaveBeenCalledOnce();
});

it('allocates the six-percent summary budget to the model and persists the summary at the original turn boundary', async () => {
  const messages = [user('Exact path /work/src/a.ts. Symbol getView. ' + 'history '.repeat(18000)), assistant('Edited getView', 'anchor'), user('Next')];
  for (const [budget, cap] of [[10000, 600], [20000, 1200], [40000, 2048]] as const) {
    const summarize = vi.fn(async () => 'Keep /work/src/a.ts and getView');
    const result = await summarizeCompact(messages, budget, summarize);
    expect(summarize).toHaveBeenCalledWith(messages.slice(0, 2), cap);
    expect(result.compacted?.anchorIndex).toBe(1);
  }
  const limits: number[] = [], systems: string[] = [], boundary = vi.fn(async () => {});
  const kernel = new ExecutionKernel(gateway((context, selected) => {
    limits.push(selected.maxTokens); systems.push(context.systemPrompt ?? '');
    return answer([{ type: 'text', text: 'Keep /work/src/a.ts and getView' }]);
  }, { ...model, contextWindow: 40000 }), new ToolRegistry([]));
  await kernel.run({ prompt: '', messages, config: {}, ctx: scope(process.cwd()), onCompact: boundary }, vi.fn(), vi.fn());
  expect(limits[0]).toBe(1909);
  expect(systems[0]).toMatch(/constraints and preferences.*exact file paths and symbol names.*completed edits.*tool findings.*blockers/);
  expect(boundary).toHaveBeenCalledWith('anchor', 'Keep /work/src/a.ts and getView', expect.any(Number));
});

it('captures negative preferences and rules into the learning inbox, including cues after a clause boundary', async () => {
  const f = await fixture();
  const cases = [['rule', '以后请不要写防御性代码'], ['profile', '我习惯用 pnpm，不要用 npm'],
    ['rule', 'From now on, never use any'], ['rule', "Always prefer strict types, don't add fallback shims"]] as const;
  try {
    const cid = f.threads.create(botId, null, 'Memory'), store = new RunStore(f.db);
    store.reserve('source', cid, botId);
    const run = store.get('source');
    const hook = learningHooks(f.knowledge, () => true);
    for (const [kind, proposal] of cases) {
      const content = 'For this project; ' + proposal;
      expect(learningProposals(content)).toEqual([{ kind, proposal }]);
      await hook.onTurnEnd!({ run, workspace: f.paths.workspace, status: 'completed', content });
    }
    expect(f.knowledge.candidates().map(c => c.proposal).sort()).toEqual(cases.map(c => c[1].normalize('NFKC')).sort());
    expect(learningProposals('Agreed, I prefer pnpm; from now on, reject npm.')).toEqual([
      { kind: 'profile', proposal: 'I prefer pnpm' }, { kind: 'rule', proposal: 'from now on, reject npm.' }]);
    for (const text of ['How should I prefer pnpm?', '以后请用哪个工具。', '默认用中文吗！', '别记住，我喜欢红色。', '不要记住：默认中文。',
      '不用记，我习惯用 npm', "Don't remember, I prefer pnpm", 'Never remember my preference is tea', 'I prefer tea, don’t save it',
      'Do not save, always use tea', 'API key = hidden, I prefer this key.', '默认保存我的密码。', 'I prefer ' + 'x'.repeat(500)])
      expect(learningProposals(text), text).toEqual([]);
  } finally { await f.close(); }
});
