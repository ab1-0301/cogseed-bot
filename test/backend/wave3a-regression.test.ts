import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import Database from 'better-sqlite3';
import type { Api, AssistantMessage, Context, Message, Model } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { capture } from '../../src/main/infra/child';
import { indexMigrations } from '../../src/main/infra/schema';
import { assessBashRisk, wrapOsSandbox } from '../../src/main/infra/sandbox';
import { textSearch } from '../../src/main/infra/records';
import { completions, type GatewayEvent } from '../../src/main/llm/completions';
import { LlmGateway, type GatewayAuth } from '../../src/main/llm/gateway';
import { summarizeCompact, tokens } from '../../src/main/runtime/context';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { LocalCliExecutor } from '../../src/main/runtime/executors/cli';
import type { ToolContext, ToolRegistry } from '../../src/main/tools/registry';
import { describeModel, catalog } from '../../src/main/llm/catalog';
import type { LlmGateway as GatewayType } from '../../src/main/llm/gateway';

const emptyUsage: AssistantMessage['usage'] = {
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
};
const model: Model<'openai-completions'> = {
  id: 'test-model', name: 'Test model', provider: 'openai-compatible', api: 'openai-completions',
  baseUrl: 'http://127.0.0.1:4321/v1', reasoning: false, input: ['text'], contextWindow: 8192, maxTokens: 1024,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
};

function assistant(content: AssistantMessage['content'], stopReason: AssistantMessage['stopReason'] = 'stop'): AssistantMessage {
  return { role: 'assistant', content, api: model.api, provider: model.provider, model: model.id, timestamp: 1, stopReason, usage: emptyUsage };
}

function toolContext(workspace: string): ToolContext {
  return {
    runId: 'run', cid: 'conversation', botId: 'bot', spaceId: null, workspace, attachmentFiles: [], protectedRoots: [],
    mode: 'all_files_auto', commander: true, signal: new AbortController().signal, ask: async () => { throw new Error('Unexpected approval'); }
  };
}

function createKernel(answer: (context: Context, step: number) => AssistantMessage, maxSteps = 8) {
  const state = { contexts: [] as Context[], step: 0 };
  const auth = { select: () => model };
  const stream = async function* (_model: Model<Api>, context: Context): AsyncGenerator<GatewayEvent> {
    state.contexts.push(context);
    state.step++;
    yield { type: 'final', message: answer(context, state.step) };
  };
  const gateway = { auth, stream } as unknown as Pick<GatewayType, 'auth' | 'stream'>;
  const tools: Pick<ToolRegistry, 'models' | 'readOnly' | 'execute'> = {
    models: () => [], readOnly: () => true, execute: async () => ({ text: 'tool output', isError: false })
  };
  return { kernel: new ExecutionKernel(gateway, tools, 2, maxSteps), state };
}

it('counts image parts and truncates oversized tool output without breaking tool pairing', async () => {
  const image: Message = { role: 'user', content: [{ type: 'image', data: 'AQID', mimeType: 'image/png' }], timestamp: 1 };
  const empty: Message = { role: 'user', content: '', timestamp: 1 };
  expect(tokens(image) - tokens(empty)).toBeGreaterThanOrEqual(1024);

  const messages: Message[] = [
    { role: 'user', content: 'Earlier request', timestamp: 1 },
    assistant([{ type: 'text', text: 'Earlier answer' }]),
    { role: 'user', content: 'Read the report', timestamp: 2 },
    assistant([{ type: 'toolCall', id: 'call-1', name: 'read_file', arguments: { path: 'report.txt' } }], 'toolUse'),
    { role: 'toolResult', toolCallId: 'call-1', toolName: 'read_file', content: [{ type: 'text', text: 'detail '.repeat(20_000) }], isError: false, timestamp: 3 },
    { role: 'user', content: 'Continue with the result', timestamp: 4 }
  ];
  const { messages: compacted } = await summarizeCompact(messages, 2600);
  const call = compacted.find(message => message.role === 'assistant' && message.content.some(part => part.type === 'toolCall'));
  const result = compacted.find(message => message.role === 'toolResult');
  expect(call?.role).toBe('assistant');
  expect(result?.role).toBe('toolResult');
  if (call?.role !== 'assistant' || result?.role !== 'toolResult') throw new Error('Expected a complete tool pair');
  expect(call.content[0]?.type === 'toolCall' && call.content[0].id).toBe(result.toolCallId);
  expect(tokens(result)).toBeLessThan(2600);

  const { messages: summarized } = await summarizeCompact(messages, 160, async evicted => `Retained ${evicted.length} older messages`);
  expect(summarized[0]?.role).toBe('user');
  if (summarized[0]?.role === 'user' && typeof summarized[0].content === 'string')
    expect(summarized[0].content).toContain('<conversation_summary>');
});

it('uses a no-tool wrap-up on the final step and corrects repeated calls once before failing', async () => {
  const call = (id: string) => ({ type: 'toolCall' as const, id, name: 'read_file', arguments: { path: 'x', offset: 1 } });
  const wrap = createKernel((_context, step) => step === 1 ? assistant([call('first')], 'toolUse') : assistant([{ type: 'text', text: 'finished' }]), 2);
  const emitted: unknown[] = [];
  await expect(wrap.kernel.run({ prompt: 'Work', messages: [{ role: 'user', content: 'Do it', timestamp: 1 }], config: {}, ctx: toolContext('/tmp') },
    event => emitted.push(event), () => {})).resolves.toBe('finished');
  expect(wrap.state.contexts[1]?.tools).toEqual([]);
  expect(wrap.state.contexts[1]?.systemPrompt).toContain('remaining gaps');

  const loop = createKernel((_context, step) => assistant([call(`call-${step}`)], 'toolUse'));
  await expect(loop.kernel.run({ prompt: 'Work', messages: [{ role: 'user', content: 'Do it', timestamp: 1 }], config: {}, ctx: toolContext('/tmp') },
    () => {}, () => {})).rejects.toMatchObject({ code: 'E_TOOL_LOOP' });
  expect(loop.state.contexts[3]?.systemPrompt).toContain('repeated without progress');
});

it('searches unspaced CJK text through the trigram index and short-query fallback', () => {
  const db = new Database(':memory:');
  try {
    for (const migration of indexMigrations) db.exec(migration);
    const file = db.prepare("INSERT INTO kb_files(path,digest,size,indexed_at) VALUES ('notes.md','digest',12,'now')").run();
    db.prepare('INSERT INTO kb_chunks(file_id,seq,text) VALUES (?,?,?)').run(Number(file.lastInsertRowid), 0, '人工智能正在改变知识检索');
    const phrase = textSearch('kb_chunks_fts', ['c.text'], '知识检索');
    const short = textSearch('kb_chunks_fts', ['c.text'], '智能');
    const found = (query: typeof phrase) => db.prepare<{ id: number }>(`SELECT c.id FROM kb_chunks_fts JOIN kb_chunks c ON c.id=kb_chunks_fts.rowid WHERE ${query.where}`).all(...query.args);
    expect(found(phrase)).toHaveLength(1);
    expect(found(short)).toHaveLength(1);
  } finally { db.close(); }
});

it('preserves bounded stdout and stderr when a child exits unsuccessfully', async () => {
  if (process.platform === 'win32') return;
  await expect(capture('/bin/sh', ['-c', "printf 'compiler output'; printf 'compiler warning' >&2; exit 2"], process.cwd(), new AbortController().signal))
    .rejects.toMatchObject({ code: 'E_PROCESS_EXIT', details: { exitCode: 2, stdout: 'compiler output', stderr: 'compiler warning' } });
});

it('uses OpenCode stdin for the latest prompt and resumes the recorded session', async () => {
  if (process.platform === 'win32') return;
  const directory = await mkdtemp(join(tmpdir(), 'wave3a-cli-'));
  const originalPath = process.env.PATH ?? '';
  try {
    const executable = join(directory, 'opencode');
    const source = `#!/usr/bin/env node\nlet input = '';\nprocess.stdin.setEncoding('utf8');\nprocess.stdin.on('data', part => input += part);\nprocess.stdin.on('end', () => {\n  process.stdout.write(JSON.stringify({type:'text',session_id:'session-next',part:{text:input + '|' + process.argv.slice(2).join(' ') + '|' + process.env.OPENCODE_CONFIG_CONTENT}}) + '\\n');\n  process.stdout.write(JSON.stringify({type:'step_finish'}) + '\\n');\n});\n`;
    await writeFile(executable, source, { mode: 0o755 });
    process.env.PATH = directory + delimiter + originalPath;
    const executor = new LocalCliExecutor(process.execPath), events: string[] = [], sessions: string[] = [];
    for await (const event of executor.run('opencode', 'latest user turn', toolContext(directory), undefined, 'session-existing', id => sessions.push(id)))
      if (event.type === 'text.delta') events.push(event.text);
    expect(events.join('')).toContain('latest user turn|run --dir');
    expect(events.join('')).toContain('--session session-existing');
    expect(events.join('')).toContain('"*":"allow"');
    expect(sessions).toEqual(['session-next']);
  } finally {
    process.env.PATH = originalPath;
    await rm(directory, { recursive: true, force: true });
  }
});

it('rotates away from an unauthorized model key without retrying that key', async () => {
  const definition = catalog.find(provider => provider.providerId === 'openai-compatible')!;
  const selected = { ...describeModel(definition, 'local-test', new Map()), baseUrl: model.baseUrl };
  const calls: string[] = [], cooled: string[] = [];
  const auth: GatewayAuth<{ id: string }> = {
    select: () => selected, keys: () => [{ id: 'key-one' }, { id: 'key-two' }], token: async key => key.id,
    success: () => {}, cooldown: id => { cooled.push(id); }
  };
  const body = ['data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }), 'data: [DONE]', '', ''].join('\n\n');
  const http: typeof fetch = async (_input, init) => {
    const token = new Headers(init?.headers).get('authorization') ?? '';
    calls.push(token);
    return token.includes('key-one') ? new Response('invalid key', { status: 401 }) : new Response(body, { status: 200 });
  };
  const gateway = new LlmGateway(auth, http), controller = new AbortController();
  const events: GatewayEvent[] = [];
  for await (const event of gateway.stream(selected, { messages: [{ role: 'user', content: 'hello', timestamp: 1 }] }, {}, 'conversation', controller.signal)) events.push(event);
  expect(calls).toEqual(['Bearer key-one', 'Bearer key-two']);
  expect(cooled).toEqual(['key-one']);
  expect(events.at(-1)?.type).toBe('final');
});

it('accepts usage-only trailing chunks, sends image content, and wraps malformed arguments', async () => {
  let requestBody: Record<string, unknown> = {};
  const responseBody = [
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'Image received' } }] }),
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    'data: ' + JSON.stringify({ usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3, prompt_cache_hit_tokens: 4 } }),
    'data: [DONE]', '', ''
  ].join('\n\n');
  const http: typeof fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(responseBody, { status: 200 });
  };
  const context: Context = { messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', data: 'AQID', mimeType: 'image/png' }], timestamp: 1 }] };
  const events: GatewayEvent[] = [];
  for await (const event of completions(http, model, context, undefined, new AbortController().signal)) events.push(event);
  const requestMessages = requestBody.messages as { content: unknown }[];
  expect(JSON.stringify(requestMessages[0]?.content)).toContain('data:image/png;base64,AQID');
  expect(events.find(event => event.type === 'final')?.type).toBe('final');
  const final = events.find(event => event.type === 'final');
  if (final?.type === 'final') expect(final.message.usage.input).toBe(0);

  const broken: typeof fetch = async () => new Response('data: {bad json\n\n', { status: 200 });
  const consume = async () => {
    const received: GatewayEvent[] = [];
    for await (const event of completions(broken, model, { messages: [] }, undefined, new AbortController().signal)) received.push(event);
    return received;
  };
  await expect(consume()).rejects.toMatchObject({ code: 'E_MODEL_PROTOCOL' });
});

it('keeps the macOS sandbox roots and flags shell composition and credential paths', async () => {
  const risk = assessBashRisk('echo $(cat ~/.gnupg/key) | xargs cat');
  expect(risk.risky).toBe(true);
  expect(risk.reasons).toContain('shell_composition');
  expect(risk.reasons).toContain('sensitive_path');
  if (process.platform !== 'darwin') return;
  const directory = await mkdtemp(join(tmpdir(), 'wave3a-sandbox-'));
  try {
    const wrapped = await wrapOsSandbox('/bin/sh', ['-c', 'pwd'], { cwd: directory, writeRoots: [directory] });
    const profile = wrapped.args[1] ?? '';
    expect(profile).toContain('/opt/homebrew');
    expect(profile).toContain('/private/var/folders');
    expect(profile).toContain('.gnupg');
    expect(profile).toContain('data');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
