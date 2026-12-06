import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListPromptsRequestSchema, ListResourcesRequestSchema, GetPromptRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { Connectors } from '../../src/main/domains/connectors';
import { McpClient } from '../../src/main/domains/mcp-client';
import { AppError } from '../../src/main/infra/errors';
import { OAuthManager } from '../../src/main/llm/oauth';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { HookRunner, type RuntimeHooks } from '../../src/main/runtime/hooks';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { tool, ToolRegistry } from '../../src/main/tools/registry';
import { invokeChannels } from '../../src/shared/ipc-contract';
import { answer, fixture, fixtureVault, gateway, scope } from './fixtures';

it('exchanges paged resources, prompt messages, list notifications and bounded form approvals with an MCP server', async () => {
  const f = await fixture(), vault = await fixtureVault(f.paths.local), oauth = new OAuthManager(fetch);
  const push = vi.fn(), show = vi.fn(), signal = new AbortController().signal;
  let interactive = true, cycle = false;
  const clients: McpClient[] = [];
  const broker = new ApprovalBroker(new PermissionPolicy(f.db), show, vi.fn(), undefined, () => interactive);
  const server = new Server({ name: 'local', version: '1' }, { capabilities: {
    tools: { listChanged: true }, resources: { listChanged: true }, prompts: { listChanged: true }
  } });
  server.setRequestHandler(ListResourcesRequestSchema, ({ params }) => ({
    resources: [{ name: params?.cursor ?? 'first', uri: 'memo://' + (params?.cursor ?? 'first') }],
    ...((!params?.cursor || cycle) && { nextCursor: 'second' })
  }));
  server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => ({ contents: [{ uri: params.uri, text: 'field notes', mimeType: 'text/plain' }] }));
  server.setRequestHandler(ListPromptsRequestSchema, ({ params }) => ({ prompts: [{ name: params?.cursor ?? 'intro' }],
    ...((!params?.cursor || cycle) && { nextCursor: 'review' }) }));
  server.setRequestHandler(GetPromptRequestSchema, ({ params }) => ({ messages: [{ role: 'user', content: { type: 'text', text: params.arguments!.topic! } }] }));
  const transport = vi.spyOn(McpClient.prototype, 'connect').mockImplementation(async function (this: McpClient, config) {
    if (config.kind !== 'stdio' || config.command !== 'memory') throw new Error('offline');
    clients.push(this);
    const [host, peer] = InMemoryTransport.createLinkedPair();
    await server.connect(peer);
    await this.client.connect(host);
  });
  const connectors = new Connectors(f.db, vault, oauth, fetch, 'node', push, broker.elicit.bind(broker));
  const elicit = () => server.elicitInput({ message: 'Destination', requestedSchema: { type: 'object',
    properties: { city: { type: 'string' } }, required: ['city'] } });
  try {
    await connectors.add({ display_name: 'Offline', transport: { kind: 'stdio', command: 'offline', args: [] } });
    const { id } = await connectors.add({ display_name: 'Local server', transport: { kind: 'stdio', command: 'memory', args: [] } });
    expect(server.getClientCapabilities()?.elicitation).toMatchObject({ form: {} });
    const resources = await connectors.resources(signal);
    expect(invokeChannels['connectors.resources.list'].output.parse({ resources }).resources.map(r => [r.connector_id, r.uri])).toEqual([[id, 'memo://first'], [id, 'memo://second']]);
    expect(await connectors.readResource(id, 'memo://first', signal)).toMatchObject({ contents: [{ uri: 'memo://first', text: 'field notes' }] });
    expect((await connectors.prompts(signal)).map(p => p.name)).toEqual(['intro', 'review']);
    expect(await connectors.getPrompt(id, 'review', { topic: 'energy' }, signal)).toMatchObject({ messages: [{ content: { text: 'energy' } }] });
    cycle = true;
    for (const list of ['resources', 'prompts'] as const) await expect(clients[0]![list](signal)).rejects.toMatchObject({ code: 'E_MCP_CURSOR' });
    await server.sendToolListChanged(); await server.sendResourceListChanged(); await server.sendPromptListChanged();
    await vi.waitFor(() => expect(push.mock.calls).toEqual(['tools', 'resources', 'prompts'].map(kind => ['connectors:changed', { id, kind }])));
    for (const decision of ['allow_once', 'deny'] as const) {
      show.mockClear();
      const response = elicit();
      await vi.waitFor(() => expect(show.mock.calls[0]?.[0]).toBe('action-approval:request'));
      broker.respond(show.mock.calls[0]![1].request_id, 'action', decision, { city: 'Oslo' });
      expect(await response).toEqual(decision === 'deny' ? { action: 'decline' } : { action: 'accept', content: { city: 'Oslo' } });
    }
    interactive = false; show.mockClear();
    expect(await elicit()).toEqual({ action: 'decline' });
    expect(show).not.toHaveBeenCalled();
    interactive = true;
    const abandoned = elicit();
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    broker.dispose();
    expect(await abandoned).toEqual({ action: 'cancel' });
  } finally { await connectors.dispose(); await server.close(); transport.mockRestore(); broker.dispose(); oauth.dispose(); vault.dispose(); await f.close(); }
});

it('routes vetoes, successful receipts and terminal states through the shared runner', async () => {
  const f = await fixture(), cid = f.threads.create('personal-assistant', null, 'Hooks');
  const runTool = vi.fn(async () => ({ path: 'report.txt' })), after = vi.fn<NonNullable<RuntimeHooks['afterToolCall']>>(async () => {});
  const ended = vi.fn<NonNullable<RuntimeHooks['onTurnEnd']>>(async () => {});
  const modelCalls = vi.fn<NonNullable<RuntimeHooks['beforeModelCall']>>(async () => {});
  const hooks = new HookRunner([{ async beforeToolCall({ input }) {
    if (input && typeof input === 'object' && 'blocked' in input) throw new AppError('E_VETO', 'Vetoed');
  } }, { beforeModelCall: modelCalls, afterToolCall: after, onTurnEnd: ended }]);
  const registry = new ToolRegistry([tool({ name: 'save', description: 'save', readOnly: false, risk: 'workspace',
    input: z.object({}), execute: runTool })], undefined, undefined, hooks);
  const ctx = scope(f.paths.workspace);
  const broker = new ApprovalBroker(new PermissionPolicy(f.db), vi.fn(), vi.fn());
  const native = new ExecutionKernel(gateway(() => answer([{ type: 'text', text: 'Done' }])), registry);
  const turns = new TurnOrchestrator(f.db, f.threads, f.bots, f.spaces, f.settings, broker, native,
    { run: vi.fn() }, { run: vi.fn() }, join(f.root, 'data'), vi.fn(), undefined, [], hooks);
  try {
    expect((await registry.execute('save', { blocked: true }, ctx)).text).toContain('E_VETO');
    expect(runTool).not.toHaveBeenCalled();
    await registry.execute('save', {}, ctx);
    expect(after.mock.calls.map(([call]) => call.result.isError)).toEqual([true, false]);
    expect(after.mock.calls[1]![0]).toMatchObject({ name: 'save', durationMs: expect.any(Number), result: { text: '{"path":"report.txt"}' } });
    await turns.send({ cid, content: 'run' }).result;
    expect(modelCalls.mock.calls[0]).toMatchObject([{ purpose: 'reply' }, { cid }]);
    const aborted = turns.send({ cid, content: 'cancel' }); turns.abort(cid);
    await expect(aborted.result).rejects.toMatchObject({ code: 'E_ABORT' });
    vi.spyOn(native, 'run').mockRejectedValueOnce(new Error('fixture failure'));
    await expect(turns.send({ cid, content: 'fail' }).result).rejects.toThrow('fixture failure');
    expect(ended.mock.calls.map(([info]) => info.status)).toEqual(['completed', 'aborted', 'failed']);
  } finally { await turns.dispose(); broker.dispose(); await f.close(); }
});
