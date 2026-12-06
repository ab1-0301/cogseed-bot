import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';
import { Artifacts } from '../../src/main/domains/artifacts';
import { Connectors } from '../../src/main/domains/connectors';
import { Library } from '../../src/main/domains/library';
import { McpClient } from '../../src/main/domains/mcp-client';
import { projectMcpTools } from '../../src/main/domains/mcp-tools';
import { TaskEvidence } from '../../src/main/domains/task-evidence';
import { completions } from '../../src/main/llm/completions';
import { OAuthManager } from '../../src/main/llm/oauth';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { RunStore } from '../../src/main/runtime/run-store';
import { domainTools } from '../../src/main/tools/domain-tools';
import { ToolRegistry } from '../../src/main/tools/registry';
import { answer, fixture, fixtureVault, gateway, model, scope } from './fixtures';

const data = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEElEQVR4nGP4w8AARAwQCgAfjgPxzzTeXgAAAABJRU5ErkJggg==';
const schema = { type: 'object', additionalProperties: false, required: ['page'], properties: {
  page: { type: 'object', required: ['format'], properties: { format: { enum: ['screen', 'print'] } } }
} };

// A separate stdio process exercises the MCP handshake, catalog and result validation.
const server = [
  "const lines = require('node:readline').createInterface({input:process.stdin});",
  "const fs = require('node:fs'), [calls, schemas, image] = process.argv.slice(2);",
  "let changed = false;",
  "const send = message => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...message})+'\\n');",
  "lines.on('line', line => {",
  "  const {id, method, params} = JSON.parse(line);",
  "  if (method === 'initialize') send({id,result:{protocolVersion:params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:{name:'fixture',version:'1'}}});",
  "  if (method === 'tools/list') {",
  "    const tools = JSON.parse(schemas);",
  "    if (changed) tools.push({name:'refreshed',inputSchema:{type:'object'}});",
  "    send({id,result:{tools}});",
  "  }",
  "  if (method === 'tools/call') {",
  "    fs.appendFileSync(calls, JSON.stringify(params)+'\\n');",
  "    const error = params.arguments.page?.format !== 'screen';",
  "    send({id,result:{isError:error,content:error ? [{type:'text',text:'Unsupported page'}] : [{type:'text',text:'Captured page'}, {type:'image',mimeType:'image/png',data:image}],",
  "      structuredContent:{evidence:{pages:[{url:'https://example.org/report',at:'2026-01-01T00:00:00Z'}]}}}});",
  "    if (!changed) { changed = true; send({method:'notifications/tools/list_changed'}); }",
  "  }",
  "});",
].join('\n');

it('exposes live stdio MCP schemas, stable unique names and images through approval and evidence, without reconnecting offline services', async () => {
  const f = await fixture(), vault = await fixtureVault(f.paths.local), oauth = new OAuthManager(fetch);
  const connectors = new Connectors(f.db, vault, oauth, fetch, 'node'), evidence = new TaskEvidence(f.db);
  const cid = f.threads.create('personal-assistant', null, 'MCP'), store = new RunStore(f.db);
  store.reserve('mcp-run', cid, 'personal-assistant');
  const push = vi.fn(), approvals = new ApprovalBroker(new PermissionPolicy(f.db), push, vi.fn());
  const ctx = { ...scope(f.paths.workspace), cid, runId: 'mcp-run' };
  ctx.ask = (request, signal) => approvals.request({ cid, runId: ctx.runId, botId: ctx.botId, botName: 'Inspector' }, request, signal);
  const approve = async (decision: 'allow_once' | 'deny') => {
    await vi.waitFor(() => expect(push.mock.calls.some(([channel]) => channel === 'bridge:permission')).toBe(true));
    const request = push.mock.calls.find(([channel]) => channel === 'bridge:permission')![1];
    approvals.respond(request.request_id, 'bridge', decision);
    push.mockClear();
    return request;
  };
  const script = join(f.root, 'server.cjs'), receipt = join(f.root, 'calls.jsonl');
  const tools = ['capture', 'a.b', 'a/b', 'x'.repeat(80) + 'a', 'x'.repeat(80) + 'b'].map(name => ({
    name, description: 'Inspect ' + name, inputSchema: { $schema: 'https://json-schema.org/draft/2020-12/schema', ...schema },
    ...(name === 'capture' && { annotations: { readOnlyHint: true } }),
  }));
  const base = domainTools(f.knowledge, new Library(f.db, f.paths.contexts, { available: vi.fn(), vectors: vi.fn(), dispose: vi.fn() }),
    connectors, new Artifacts(f.db, f.paths.artifacts, vi.fn(), vi.fn()), evidence, vi.fn());
  const dynamic = vi.fn((signal: AbortSignal) => projectMcpTools(connectors, evidence, signal));
  const registry = new ToolRegistry(base, undefined, undefined, undefined, dynamic);
  try {
    await writeFile(script, server); await writeFile(receipt, '');
    const offline = await connectors.add({ display_name: 'Offline', transport: { kind: 'stdio', command: 'node', args: [join(f.root, 'absent.cjs')] } });
    expect(offline.status.kind).toBe('error');
    const live = await connectors.add({ display_name: 'Local inspector', transport: { kind: 'stdio', command: 'node', args: [script, receipt, JSON.stringify(tools), data] } });
    expect(live.status.kind).toBe('connected');
    const connect = vi.spyOn(McpClient.prototype, 'connect'), list = vi.spyOn(McpClient.prototype, 'tools');
    const snapshot = await registry.snapshot(ctx.signal);
    const models = snapshot.models(true), projected = models.filter(t => t.name.startsWith('mcp__'));
    const names = projected.map(t => t.name), name = 'mcp__Local_inspector__capture';
    expect(projected.find(t => t.name === name)).toEqual({ name, description: '[MCP: Local inspector] Inspect capture', parameters: schema });
    expect(names).toHaveLength(5); expect(new Set(names).size).toBe(5);
    for (const tool of projected) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      if (tool.name !== name) expect(tool.name).toMatch(/_[0-9a-f]{8}$/);
      expect(snapshot.readOnly(tool.name)).toBe(tool.name === name);
    }
    expect(models.map(t => t.name)).toEqual(expect.arrayContaining(['call_connector_tool', 'list_connector_tools']));
    expect((await registry.snapshot(ctx.signal)).models(true)).toEqual(models);
    expect(connect).not.toHaveBeenCalled(); expect(list).not.toHaveBeenCalled();

    const args = { page: { format: 'screen' } };
    const denied = snapshot.execute(name, args, ctx);
    expect(await approve('deny')).toMatchObject({ connector_id: live.id, connector_name: live.display_name, tool_name: 'capture', arguments: args });
    expect(JSON.parse((await denied).text).code).toBe('E_APPROVAL_DENIED');
    expect(await readFile(receipt, 'utf8')).toBe('');
    expect((await evidence.get(ctx.runId)).pages).toEqual([]);

    dynamic.mockClear();
    const contexts: Context[] = [], kernel = new ExecutionKernel(gateway(context => {
      contexts.push(context);
      return contexts.length === 1 ? answer([{ type: 'toolCall', name, id: 'snap', arguments: args }], 'toolUse')
        : answer([{ type: 'text', text: 'seen' }]);
    }), registry);
    const running = kernel.run({ prompt: '', messages: [{ role: 'user', content: 'Inspect page', timestamp: 0 }], ctx, config: {} }, vi.fn(), vi.fn());
    await approve('allow_once');
    await expect(running).resolves.toBe('seen');
    expect(dynamic).toHaveBeenCalledOnce();
    expect(contexts[0]!.tools).toEqual(models);
    expect(contexts[1]!.messages.at(-1)).toMatchObject({ role: 'toolResult', toolCallId: 'snap', isError: false,
      content: [{ type: 'text', text: 'Captured page' }, { type: 'image', mimeType: 'image/png', data }] });
    expect(JSON.parse((await readFile(receipt, 'utf8')).trim())).toEqual({ name: 'capture', arguments: args });
    expect((await evidence.get(ctx.runId)).pages).toEqual([{ url: 'https://example.org/report', at: '2026-01-01T00:00:00Z' }]);
    await vi.waitFor(() => expect(connectors.connectedTools(ctx.signal).map(t => t.name)).toContain('refreshed'));
    expect((await registry.snapshot(ctx.signal)).models(true).length).toBe(models.length + 1);
    expect(snapshot.models(true)).toEqual(models);

    const failure = snapshot.execute(name, { page: { format: 'print' } }, ctx);
    await approve('allow_once');
    expect(await failure).toEqual({ isError: true, images: [], text: 'Unsupported page' });
    await connectors.enable(live.id, false);
    expect((await registry.snapshot(ctx.signal)).models(true).map(t => t.name)).not.toContain(name);
    const disabled = snapshot.execute(name, args, ctx);
    await approve('allow_once');
    expect(JSON.parse((await disabled).text).code).toBe('E_MCP_DISABLED');
    expect(connect).not.toHaveBeenCalled();
    await connectors.add({ display_name: 'long'.repeat(40), transport: { kind: 'stdio', command: 'node', args: [script, receipt, JSON.stringify(tools), data] } });
    const longNames = (await registry.snapshot(ctx.signal)).models(true).filter(t => t.name.startsWith('mcp__')).map(t => t.name);
    expect(new Set(longNames).size).toBe(5);
    for (const name of longNames) {
      expect(name).toMatch(/^mcp__[a-z]+__[a-z_]+_[0-9a-f]{8}$/);
      expect(name.length).toBeLessThanOrEqual(64);
    }
  } finally {
    vi.restoreAllMocks(); approvals.dispose(); await connectors.dispose(); oauth.dispose(); vault.dispose(); await f.close();
  }
});

const signal = new AbortController().signal, context = { messages: [] };
const choice = (delta: object, finish_reason?: string) => ({ choices: [{ index: 0, delta, finish_reason }] });
const frame = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
const done = 'data: [DONE]\n\n';
async function collect<T>(stream: AsyncIterable<T>) {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}
const usage = { choices: [], usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17, prompt_tokens_details: { cached_tokens: 7 } } };

it('uses the configured token field, streams both reasoning spellings and accepts a usage-only tail and DONE after whitespace tool arguments', async () => {
  const body = [choice({ reasoning: 'first' }), choice({ reasoning_content: ' second' }), choice({}),
    choice({ tool_calls: [{ index: 0, id: 'zero', function: { name: 'clock', arguments: ' \t\n ' } }] }), usage].map(frame).join('') + done;
  const http: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    expect(request.max_completion_tokens).toBe(model.maxTokens);
    expect(request).not.toHaveProperty('max_tokens');
    return new Response(body);
  };
  const events = await collect(completions(http, { ...model, compat: { maxTokensField: 'max_completion_tokens' } }, context, undefined, signal));
  expect(events.slice(0, 3)).toEqual([{ type: 'thinking.delta', text: 'first' }, { type: 'thinking.delta', text: ' second' },
    { type: 'tool.call', call: { type: 'toolCall', name: 'clock', id: 'zero', arguments: {} } }]);
  expect(events.at(-1)).toMatchObject({ type: 'final', message: { stopReason: 'toolUse',
    usage: { input: 5, cacheRead: 7, output: 5, totalTokens: 17 }, content: [{ type: 'thinking', thinking: 'first second' }, { type: 'toolCall' }] } });
});

it.each([
  ['text and DONE', frame(choice({ content: 'answer' })) + done],
  ['reasoning and DONE', frame(choice({ reasoning: 'thinking' })) + done],
  ['explicit stop at EOF', frame(choice({ content: 'answer' }, 'stop'))],
])('finishes %s and preserves the default token field', async (_, body) => {
  const http: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    expect(request.max_tokens).toBe(model.maxTokens); expect(request).not.toHaveProperty('max_completion_tokens');
    return new Response(body);
  };
  expect((await collect(completions(http, model, context, undefined, signal))).at(-1)).toMatchObject({ type: 'final', message: { stopReason: 'stop' } });
});

it.each([
  ['empty EOF', ''], ['empty DONE', done], ['empty delta and usage', frame(choice({})) + frame(usage) + done],
  ['empty explicit stop', frame(choice({}, 'stop')) + done], ['truncated text', frame(choice({ content: 'partial' }))],
  ['truncated call', frame(choice({ tool_calls: [{ index: 0, id: 'a', function: { name: 'call', arguments: '{}' } }] }))],
  ['invalid arguments at DONE', frame(choice({ tool_calls: [{ index: 0, id: 'a', function: { name: 'call', arguments: '{' } }] })) + done],
  ['missing tool identity', frame(choice({ tool_calls: [{ index: 0, function: { arguments: ' ' } }] })) + done],
  ['malformed JSON after output', frame(choice({ content: 'partial' })) + 'data: {oops\n\n' + done],
])('rejects %s with the model protocol error', async (_, body) => {
  await expect(collect(completions(async () => new Response(body), model, context, undefined, signal))).rejects.toMatchObject({ code: 'E_MODEL_PROTOCOL' });
});

it('reports an interrupted SSE reader after a real delta', async () => {
  let sent = false;
  const stream = new ReadableStream<Uint8Array>({ pull(controller) {
    if (sent) controller.error(new TypeError('Connection closed'));
    else { sent = true; controller.enqueue(Buffer.from(frame(choice({ reasoning: 'partial' })))); }
  } });
  const events = completions(async () => new Response(stream), model, context, undefined, signal);
  expect((await events.next()).value).toEqual({ type: 'thinking.delta', text: 'partial' });
  await expect(events.next()).rejects.toMatchObject({ code: 'E_MODEL_PROTOCOL' });
});
