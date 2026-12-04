/** Host scope semantics only. Persisted-domain reads are synthetic fixtures;
 * real native adapter / SDK kernel bridge / ontology tool execution remain.
 * No source authorization, original approval, model or user-store claim. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ task: null as any, session: null as any, conversation: null as any,
  query: vi.fn(), getConversation: vi.fn(), record: vi.fn(), inventory: vi.fn() }));
vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/i18n', () => ({ t: (key: string) => key }));
vi.mock('../../../../src/main/features/cogseed_backend/task-store', () => ({ readCogSeedTaskByRequestId: async () => state.task }));
vi.mock('../../../../src/main/features/cogseed_backend/session-store', () => ({ readCogSeedSession: async () => state.session }));
vi.mock('../../../../src/main/features/cogseed_backend/runtime-tool-policy', () => ({ isA2AReceptionRequest: async () => false }));
vi.mock('../../../../src/main/features/chats', () => ({ getConversation: state.getConversation }));
vi.mock('../../../../src/main/features/cognition/ontology/task-query', () => ({
  runOntologyTaskQuery: state.query, ONTOLOGY_TASK_USAGE_RECEIPT_POLICY: 'synthetic policy',
}));
vi.mock('../../../../src/main/features/cognition/ontology/query-receipt', () => ({ recordOntologyQueryReadReceipt: async () => undefined,
  recordOntologyQueryEmptyResult: async () => undefined }));
vi.mock('../../../../src/main/features/cognition/ontology/inventory', () => ({
  readOntologyManagementRecord: state.record, readOntologyInventory: state.inventory,
}));
vi.mock('../../../../src/main/features/cognition/ontology/record-ref', () => ({ resolveOntologyRecordRefForUser: async () => ({ recordId: 'synthetic-record' }) }));
vi.mock('../../../../src/main/features/cognition_kernel', () => ({ checkTaskFields: vi.fn(), getTaskFieldPack: vi.fn(),
  recordCognitionBoundReceipt: vi.fn(), TASK_FIELD_PACKS: {} }));
vi.mock('../../../../src/main/features/recall/agent-read-accounting', () => ({ recordAssetAgentReads: vi.fn() }));
vi.mock('../../../../src/main/model/core-agent/transcript-memory-tools', () => ({ createTranscriptMemoryTools: () => [] }));
vi.mock('../../../../src/main/model/core-agent/cognition-status-tools', () => ({ createCognitionStatusTools: () => [] }));
import { deriveRuntimeTaskScope, runCognitionQueryHostTool } from '../../../../src/main/features/cogseed_backend/cognition-query-host-adapter';
import { createCognitionKernelTools } from '../../../../src/main/model/core-agent/cognition-kernel-tools';
import { createOntologyTools } from '../../../../src/main/model/core-agent/ontology-tools';
const userId = 'host-fixture-owner';
const hostScope = { userId, requestId: 'request-a', runtimeSessionId: 'runtime-a', readOnlyRoots: [], writableRoots: [] };
const emptyResult = () => ({ revision: 1, modules: [], records: [], facts: [], uncertainFacts: [], rules: [], conflicts: [],
  readRefs: [], sourceCoverage: { complete: true }, scopeExcluded: { ownerOnly: { modules: 0, records: 0 }, otherScope: { modules: 0, records: 0 } },
  truncated: { modules: 0, records: 0, rules: 0 }, searchTruncated: false });
beforeEach(() => {
  state.task = { taskId: 'task-a', requestId: 'request-a', sessionId: 'session-a', runtimeSessionId: 'runtime-a',
    conversationId: 'conversation-a', agentId: 'assistant-a', task: 'synthetic read' };
  state.session = { ownerId: userId, lifecycleState: 'active', runtimeSessionId: 'runtime-a', activeTaskId: 'task-a' };
  state.conversation = { ownerId: userId, conversation_id: 'conversation-a', kind: 'normal', personal_bot_agent_id: 'assistant-a' };
  state.getConversation.mockReset().mockImplementation(async () => state.conversation);
  state.query.mockReset().mockImplementation(async () => emptyResult());
  state.record.mockReset().mockResolvedValue({ doc: { revision: 1 }, record: undefined, content: { mode: 'manage', synthetic: true } });
  state.inventory.mockReset().mockResolvedValue({ records: [] });
});
function sdkTool(cid: string | undefined = 'conversation-a', context: Record<string, unknown> = { agentId: 'assistant-a' }) {
  return createCognitionKernelTools({ userId, cid, context: context as any, allowTranscriptRead: false })
    .find(tool => tool.name === 'cognition_ontology_query')!;
}

describe('host resolved workspace contract', () => {
  it('native derives explicit default space only from a successfully loaded current conversation', async () => {
    const derived = await deriveRuntimeTaskScope(hostScope);
    expect(derived).not.toHaveProperty('error');
    expect(derived).toHaveProperty('resolvedWorkspaceId', null);
    await runCognitionQueryHostTool('ontology_task_query', { query: '排版' }, hostScope);
    expect(state.query.mock.calls[0][0].context).toHaveProperty('resolvedWorkspaceId', null);
  });
  it('native carries a resolved exact space independently of the optional legacy workspace field', async () => {
    state.task.spaceId = 'space-a'; state.conversation.space_id = 'space-a';
    const derived = await deriveRuntimeTaskScope(hostScope);
    expect(derived).toMatchObject({ workspaceId: 'space-a', resolvedWorkspaceId: 'space-a' });
  });
  it('native task-only missing space stays unknown rather than becoming default space', async () => {
    delete state.task.conversationId;
    const derived = await deriveRuntimeTaskScope(hostScope);
    expect(derived).not.toHaveProperty('error');
    expect((derived as any).resolvedWorkspaceId).toBeUndefined();
    expect(state.getConversation).not.toHaveBeenCalled();
  });
  it('native inconsistent task and conversation cannot mint a resolved space for private reads', async () => {
    state.task.spaceId = 'space-a'; state.conversation.space_id = 'space-b';
    const derived = await deriveRuntimeTaskScope(hostScope);
    expect('error' in derived || (derived as any).resolvedWorkspaceId === undefined).toBe(true);
  });
  it('native rejects model input claiming a resolved default space before scope resolution', async () => {
    const result = await runCognitionQueryHostTool('ontology_task_query', { query: '排版', resolvedWorkspaceId: null }, hostScope);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('E_COGNITION_QUERY_INPUT_REJECTED');
    expect(state.getConversation).not.toHaveBeenCalled(); expect(state.query).not.toHaveBeenCalled();
  });
  it('SDK bridge re-resolves current conversation for each execute including record and inventory branches', async () => {
    const tool = sdkTool();
    await tool.execute({ query: '排版' });
    expect(state.query.mock.calls[0][0].context).toHaveProperty('resolvedWorkspaceId', null);
    state.conversation.space_id = 'space-b';
    await tool.execute({ recordId: 'synthetic-record', contentCursor: 0 });
    expect(state.record.mock.calls[0][4]).toMatchObject({ resolvedWorkspaceId: 'space-b' });
    await tool.execute({ kind: 'rule' });
    expect(state.inventory.mock.calls[0][2]).toMatchObject({ resolvedWorkspaceId: 'space-b' });
    expect(state.getConversation).toHaveBeenCalledTimes(3);
  });
  it.each(['no-cid', 'missing-conversation', 'scope-conflict'])('SDK %s leaves new-private default scope unproved', async mode => {
    if (mode === 'missing-conversation') state.conversation = null;
    if (mode === 'scope-conflict') state.conversation.space_id = 'space-b';
    const tool = mode === 'no-cid'
      ? createCognitionKernelTools({ userId, context: { agentId: 'assistant-a' }, allowTranscriptRead: false }).find(t => t.name === 'cognition_ontology_query')!
      : sdkTool('conversation-a', { agentId: 'assistant-a', ...(mode === 'scope-conflict' ? { workspaceId: 'space-a' } : {}) });
    await tool.execute({ query: '排版' });
    expect(state.query.mock.calls[0][0].context.resolvedWorkspaceId).toBeUndefined();
  });
  it('SDK host resolver is called again for later chunk reads rather than caching default-space proof', async () => {
    const resolveContext = vi.fn().mockResolvedValueOnce({ agentId: 'assistant-a', resolvedWorkspaceId: null })
      .mockResolvedValueOnce({ agentId: 'assistant-a', workspaceId: 'space-b', resolvedWorkspaceId: 'space-b' });
    const tool = createOntologyTools({ userId, resolveContext } as any)[0];
    await tool.execute({ recordId: 'synthetic-record', contentCursor: 0 });
    await tool.execute({ recordId: 'synthetic-record', contentCursor: 'previous-host-cursor' });
    expect(resolveContext).toHaveBeenCalledTimes(2);
    expect(state.record.mock.calls[0][4]).toHaveProperty('resolvedWorkspaceId', null);
    expect(state.record.mock.calls[1][4]).toHaveProperty('resolvedWorkspaceId', 'space-b');
  });
});
