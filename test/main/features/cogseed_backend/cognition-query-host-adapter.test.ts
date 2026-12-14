import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { userRoot } from '../../../../src/main/paths';

let userId: string;

const baseTask = {
  taskId: 'cogseed-task-query1',
  sessionId: 'cogseed-session-query1',
  runtimeSessionId: 'mruntime-query1',
  requestId: 'req-query1',
  executionId: 'cogseed-exec-query1',
  task: 'Use the cognition query host tools',
};
const baseSession = {
  lifecycleState: 'active',
  runtimeSessionId: 'mruntime-query1',
  activeTaskId: 'cogseed-task-query1',
};
const baseConversation = {
  conversation_id: 'conv-query1',
  project_id: 'project-a',
  space_id: '',
  kind: 'task' as const,
};

const { readTask, readSession, getConversation, reception } = vi.hoisted(() => ({
  readTask: vi.fn(),
  readSession: vi.fn(),
  getConversation: vi.fn(),
  reception: vi.fn(),
}));

vi.mock('../../../../src/main/features/cogseed_backend/task-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/main/features/cogseed_backend/task-store')>(),
  readCogSeedTaskByRequestId: readTask,
}));
vi.mock('../../../../src/main/features/cogseed_backend/session-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/main/features/cogseed_backend/session-store')>(),
  readCogSeedSession: readSession,
}));
vi.mock('../../../../src/main/features/chats', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/main/features/chats')>(),
  getConversation,
}));
vi.mock('../../../../src/main/features/cogseed_backend/runtime-tool-policy', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/main/features/cogseed_backend/runtime-tool-policy')>(),
  isA2AReceptionRequest: reception,
}));

import { localCalendarDay } from '../../../../src/main/features/cognition/ontology/calendar-day';
import { boundCognitionQueryResult, runCognitionQueryHostTool } from '../../../../src/main/features/cogseed_backend/cognition-query-host-adapter';
import { createCogSeedHostToolRouter } from '../../../../src/main/features/cogseed_backend/host-tool-router';
import { authorizeRuntimeResultRecord } from '../../../../src/main/features/cogseed_backend/result-source-authorization';
import { COGSEED_AGENT_RUNTIME_PROTOCOL_VERSION, isRuntimeHostToolName, type RuntimeHostToolCall, type RuntimeRunRequest } from '../../../../src/main/features/cogseed_runtime/protocol';
import { runtimeKernelRequestFromProtocol } from '../../../../src/main/features/cogseed_runtime/runtime-executor';
import { promptScopeHash } from '../../../../src/main/features/cogseed_runtime/kernel/prompt-checkpoint';
import type { NativeRuntimeTurnRecord } from '../../../../src/main/features/cogseed_runtime/kernel/session-store';
import { filterRuntimeToolCatalogByCapabilities, getRuntimeToolCatalog } from '../../../../src/main/features/cogseed_runtime/kernel/tools/catalog';
import type { OntologyTaskQueryResult } from '../../../../src/main/features/cognition/ontology/task-query';
import type { CogSeedHostToolScope } from '../../../../src/main/features/cogseed_backend/office-adapter';

let scope: CogSeedHostToolScope;

beforeEach(() => {
  userId = `cognition-query-host-${randomUUID()}`;
  scope = { userId, requestId: 'req-query1', runtimeSessionId: 'mruntime-query1', readOnlyRoots: [], writableRoots: [] };
  readTask.mockReset().mockResolvedValue({ ...baseTask, conversationId: 'conv-query1' });
  readSession.mockReset().mockResolvedValue({ ...baseSession, ownerId: userId });
  getConversation.mockReset().mockResolvedValue({ ...baseConversation });
  reception.mockReset().mockResolvedValue(false);
});

afterEach(() => {
  fs.rmSync(userRoot(userId), { recursive: true, force: true });
});

async function seedOntology() {
  const { commitOntologyCommand } = await import('../../../../src/main/features/cognition/ontology/service');
  const action = (recordId: string, record: Record<string, unknown>) => ({
    intent: 'create', recordId, record, sourceLabel: '用户确认',
  });
  await commitOntologyCommand(userId, {
    commandId: 'cognition-query-seed',
    expectedRevision: 0,
    actions: [
      action('project-module', { kind: 'module', name: '研发项目', description: '', scope: { kind: 'project', id: 'project-a' } }),
      action('other-module', { kind: 'module', name: '另一个项目', description: '', scope: { kind: 'project', id: 'project-b' } }),
      action('project-type', { kind: 'definition', moduleId: 'project-module', name: '项目', description: '', definitionKind: 'type', subjectTypes: [], objectTypes: [], valueType: 'entity', cardinality: 'many', cardinalityAnchor: 'subject' }),
      action('person-type', { kind: 'definition', moduleId: 'project-module', name: '人物', description: '', definitionKind: 'type', subjectTypes: [], objectTypes: [], valueType: 'entity', cardinality: 'many', cardinalityAnchor: 'subject' }),
      action('owner-def', { kind: 'definition', moduleId: 'project-module', name: '负责人', description: '', definitionKind: 'relation', subjectTypes: ['project-type'], objectTypes: ['person-type'], valueType: 'entity', cardinality: 'one', cardinalityAnchor: 'subject' }),
      action('salary-def', { kind: 'definition', moduleId: 'project-module', name: '内部薪酬', description: '', definitionKind: 'attribute', subjectTypes: ['person-type'], objectTypes: [], valueType: 'text', cardinality: 'one', cardinalityAnchor: 'subject' }),
      action('other-project-type', { kind: 'definition', moduleId: 'other-module', name: '项目', description: '', definitionKind: 'type', subjectTypes: [], objectTypes: [], valueType: 'entity', cardinality: 'many', cardinalityAnchor: 'subject' }),
      action('project-a', { kind: 'entity', moduleId: 'project-module', typeId: 'project-type', name: 'CogSeed', description: '', aliases: [], identityStatus: 'confirmed' }),
      action('person-a', { kind: 'entity', moduleId: 'project-module', typeId: 'person-type', name: '王工', description: '', aliases: [], identityStatus: 'confirmed' }),
      action('other-project', { kind: 'entity', moduleId: 'other-module', typeId: 'other-project-type', name: 'CogSeed', description: '不得跨项目回传', aliases: [], identityStatus: 'confirmed' }),
      action('owner-fact', { kind: 'assertion', moduleId: 'project-module', subjectId: 'project-a', definitionId: 'owner-def', object: { kind: 'entity', id: 'person-a' }, validity: { from: '2026-09-01', until: null, precision: 'day', timezone: 'Asia/Shanghai' } }),
      action('private-fact', { kind: 'assertion', moduleId: 'project-module', subjectId: 'person-a', definitionId: 'salary-def', object: { kind: 'literal', valueType: 'text', value: 'private-salary-marker' }, validity: { from: '2026-09-01', until: null, precision: 'day', timezone: 'Asia/Shanghai' }, access: 'owner_only' }),
    ],
  });
}

async function seedProjectOntologies() {
  const { createOntologyMd, mutateOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
  const seeds = [
    { id: 'project-module', scopeId: 'project-a', access: 'task', owner: '王工' },
    { id: 'other-module', scopeId: 'project-b', access: 'task', owner: '另一位同事' },
    { id: 'private-module', scopeId: 'project-a', access: 'owner_only', owner: 'private-salary-marker' },
  ] as const;
  for (const seed of seeds) {
    await createOntologyMd(userId, {
      id: seed.id, title: '研发项目', scope: 'project', scopeId: seed.scopeId, access: seed.access,
      markdown: '# 研发项目\n',
    });
    await mutateOntologyMd(userId, seed.id, {
      kind: 'upsertEntity', name: 'CogSeed', entityType: '项目',
      facts: [{ key: '负责人', value: seed.owner, status: '当前', sources: [] }],
    });
  }
}

describe('native ability search host dispatch', () => {
  it('dispatches the advertised Personal Bot tool without Commander grants and keeps the task read gates', async () => {
    const task = { ...baseTask, conversationId: 'conv-query1', agentId: 'personal-bot' };
    readTask.mockResolvedValue(task);
    getConversation.mockResolvedValue({ ...baseConversation, personal_bot_agent_id: task.agentId });
    await seedOntology();
    const router = createCogSeedHostToolRouter();
    const call: RuntimeHostToolCall = {
      type: 'host_tool_call', request_id: scope.requestId, runtime_session_id: scope.runtimeSessionId,
      call_id: 'ability-search', name: 'search_ability_assets', input: { query: '负责人' },
    };
    const request: RuntimeRunRequest = {
      type: 'run', protocol_version: COGSEED_AGENT_RUNTIME_PROTOCOL_VERSION, execution_kind: 'cogseed-native',
      user_id: scope.userId, request_id: scope.requestId, runtime_session_id: scope.runtimeSessionId, capabilities: [],
      agent_id: task.agentId, task: task.task, attachments: [], context: [],
    };
    const context = { request, signal: new AbortController().signal };
    expect(isRuntimeHostToolName(call.name)).toBe(true);
    expect(filterRuntimeToolCatalogByCapabilities(getRuntimeToolCatalog(), [])).toContainEqual(
      expect.objectContaining({ name: call.name, kind: 'host' }),
    );
    const result = await router.handle(call, context);
    expect(result).toMatchObject({ content: expect.stringContaining('owner-fact') });
    expect(result.isError).toBeFalsy();
    const kernelRequest = runtimeKernelRequestFromProtocol(request);
    const row: NativeRuntimeTurnRecord = {
      type: 'turn', role: 'tool', request_id: request.request_id, created_at: '2026-11-02T00:00:00Z',
      content: result.content, prompt_scope_hash: promptScopeHash(kernelRequest),
      tool: { name: call.name, input: call.input, result },
    };
    const authorizeHistory = () => authorizeRuntimeResultRecord(userId, kernelRequest, row, [row], undefined, true);
    expect(await authorizeHistory()).not.toBeNull();
    const read = await router.handle({ ...call, input: { assetIds: ['owner-fact', 'private-fact'] } }, context);
    expect(JSON.parse(read.content).assets).toEqual([expect.objectContaining({ id: 'owner-fact', statement: expect.stringContaining('王工') })]);
    const { listInjectionReceipts } = await import('../../../../src/main/features/recall/injection-receipt');
    expect(await listInjectionReceipts(userId, task.taskId)).toEqual([
      expect.objectContaining({ channel: 'agent_read', assetId: 'owner-fact', assetVersion: '1' }),
    ]);

    getConversation.mockResolvedValue({ ...baseConversation, project_id: 'project-b', personal_bot_agent_id: task.agentId });
    const crossProject = await router.handle({ ...call, input: { assetIds: ['owner-fact'] } }, context);
    expect(JSON.parse(crossProject.content).assets).toEqual([]);

    readTask.mockResolvedValue({ ...task, parentTaskId: 'cogseed-task-parent' });
    const forbidden = { content: expect.stringContaining('E_COGNITION_QUERY_FORBIDDEN'), isError: true };
    await expect(router.handle(call, context)).resolves.toMatchObject(forbidden);
    readTask.mockResolvedValue(task);
    reception.mockResolvedValue(true);
    await expect(router.handle(call, context)).resolves.toMatchObject(forbidden);
    expect(await authorizeHistory()).toBeNull();
  });
});

describe('cognition query host adapter — input whitelist', () => {
  it('rejects scope-bearing and unknown fields for ontology_task_query', async () => {
    for (const extra of [
      { user_id: 'attacker' }, { userId: 'attacker' }, { project_id: 'project-b' }, { projectId: 'project-b' },
      { workspace_id: 'ws' }, { agent_id: 'agent-x' }, { agentId: 'agent-x' }, { mode: 'owner' },
      { ownerId: 'attacker' }, { scope: 'owner' }, { sessionId: 's' }, { conversationId: 'c' },
      { taskId: 't' }, { runtimeSessionId: 'r' }, { task_text: 'x' }, { file_kinds: ['pdf'] },
      { injected_asset_ids: ['a'] }, { unknown_field: 1 },
    ]) {
      const result = await runCognitionQueryHostTool('ontology_task_query',
        { query: 'CogSeed', ...extra }, scope);
      expect(result.isError, `field ${JSON.stringify(extra)} must be rejected`).toBe(true);
      expect(result.content).toContain('[E_COGNITION_QUERY_INPUT_REJECTED]');
    }
  });

  it('rejects unknown fields for search_ability_assets', async () => {
    for (const extra of [
      { mode: 'owner' }, { userId: 'attacker' }, { project_id: 'project-b' }, { agentId: 'agent-x' },
      { taskText: 'x' }, { unknown: true },
    ]) {
      const result = await runCognitionQueryHostTool('search_ability_assets',
        { query: '周报', ...extra }, scope);
      expect(result.isError, `field ${JSON.stringify(extra)} must be rejected`).toBe(true);
      expect(result.content).toContain('[E_COGNITION_QUERY_INPUT_REJECTED]');
    }
  });

  it('rejects an empty ontology query', async () => {
    const result = await runCognitionQueryHostTool('ontology_task_query', { query: '   ' }, scope);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('[E_COGNITION_QUERY_INVALID_INPUT]');
  });
});

describe('cognition query host adapter — host-side scope re-derivation', () => {
  it('records the actual Markdown version and drops old results after visibility changes', async () => {
    const spaceId = 'cognition-review-space';
    const task = { ...baseTask, taskId: 'cogseed-task-markdown-review', conversationId: 'conv-query1', spaceId, agentId: 'personal-bot' };
    readTask.mockResolvedValue(task);
    readSession.mockResolvedValue({ ...baseSession, ownerId: userId, activeTaskId: task.taskId });
    getConversation.mockResolvedValue({ ...baseConversation, space_id: spaceId });
    const { createOntologyMd, mutateOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    const { listOntologyQueryReadReceipts } = await import('../../../../src/main/features/cognition/ontology/query-receipt');
    await createOntologyMd(userId, {
      id: 'runtime-read', title: 'Runtime ownership', scope: 'workspace', scopeId: spaceId,
      markdown: '# Runtime ownership\n',
    });
    await mutateOntologyMd(userId, 'runtime-read', { kind: 'upsertRule', title: 'Runtime ownership', body: 'Check original owner scope.' });
    const input = { query: 'Runtime ownership', module_id: 'md:runtime-read' };
    const result = await runCognitionQueryHostTool('ontology_task_query', input, scope);
    expect(JSON.parse(result.content)).toMatchObject({
      source: 'ontology-md',
      rules: [expect.objectContaining({ body: 'Check original owner scope.', version: 2 })],
      readReceipt: 'recorded',
    });
    expect(await listOntologyQueryReadReceipts(userId, task.taskId)).toEqual([
      expect.objectContaining({
        executionId: task.executionId,
        recordRefs: [expect.objectContaining({ recordId: 'md-rule:runtime-read:Runtime ownership', recordVersion: 2 })],
      }),
    ]);
    const request = runtimeKernelRequestFromProtocol({
      type: 'run', protocol_version: COGSEED_AGENT_RUNTIME_PROTOCOL_VERSION, execution_kind: 'cogseed-native',
      user_id: userId, request_id: scope.requestId, runtime_session_id: scope.runtimeSessionId, capabilities: [],
      agent_id: task.agentId, task: task.task, attachments: [], context: [],
    });
    const row: NativeRuntimeTurnRecord = {
      type: 'turn', role: 'tool', request_id: request.requestId, created_at: '2026-11-02T00:00:00Z',
      content: result.content, prompt_scope_hash: promptScopeHash(request), tool: { name: 'ontology_task_query', input, result },
    };
    const authorizeHistory = () => authorizeRuntimeResultRecord(userId, request, row, [row], undefined, true);
    expect(await authorizeHistory()).not.toBeNull();

    getConversation.mockResolvedValue({ ...baseConversation, space_id: 'other-review-space' });
    expect(await authorizeHistory()).toBeNull();
    const denied = await runCognitionQueryHostTool('ontology_task_query', input, scope);
    expect(JSON.parse(denied.content)).toMatchObject({ emptyResult: true, rules: [], readReceipt: 'no_refs' });

    getConversation.mockResolvedValue({ ...baseConversation, space_id: spaceId });
    await mutateOntologyMd(userId, 'runtime-read', { kind: 'updateMeta', access: 'owner_only' });
    expect(await authorizeHistory()).toBeNull();
  });

  it('queries Markdown for plain and filtered reads after cutover even when no task-visible document matches', async () => {
    await seedOntology();
    const { createOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    await createOntologyMd(userId, { id: 'private-md', title: 'Private ontology', access: 'owner_only' });

    const plain = await runCognitionQueryHostTool('ontology_task_query', { query: 'CogSeed' }, scope);
    expect(JSON.parse(plain.content)).toMatchObject({ source: 'ontology-md', emptyResult: true, readReceipt: 'no_refs' });
    const filtered = await runCognitionQueryHostTool('ontology_task_query',
      { query: 'CogSeed', at: '2026-11-02', queries: ['private-salary-marker'] }, scope);
    expect(JSON.parse(filtered.content)).toMatchObject({ source: 'ontology-md', facts: [], readReceipt: 'no_refs' });
    expect(plain.content + filtered.content).not.toContain('owner-fact');
  });

  it('rejects when the persisted task is missing', async () => {
    readTask.mockResolvedValue(undefined);
    const result = await runCognitionQueryHostTool('ontology_task_query', { query: 'CogSeed' }, scope);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('[E_COGNITION_QUERY_SCOPE_UNAVAILABLE]');
  });

  it('rejects when task.runtimeSessionId does not match the runtime request', async () => {
    readTask.mockResolvedValue({ ...baseTask, runtimeSessionId: 'mruntime-other', conversationId: 'conv-query1' });
    const result = await runCognitionQueryHostTool('ontology_task_query', { query: 'CogSeed' }, scope);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('[E_COGNITION_QUERY_SCOPE_UNAVAILABLE]');
  });

  it('rejects when the session is missing, not owned, inactive, or not on this task', async () => {
    const variants = [
      undefined,
      { ...baseSession, ownerId: 'someone-else' },
      { ...baseSession, ownerId: userId, lifecycleState: 'ended' },
      { ...baseSession, ownerId: userId, activeTaskId: 'cogseed-task-other' },
    ];
    for (const session of variants) {
      readSession.mockResolvedValue(session);
      const result = await runCognitionQueryHostTool('ontology_task_query', { query: 'CogSeed' }, scope);
      expect(result.isError, `session ${JSON.stringify(session?.ownerId ?? session)} must be rejected`).toBe(true);
      expect(result.content).toContain('[E_COGNITION_QUERY_SCOPE_UNAVAILABLE]');
    }
  });

  it('rejects when the bound conversation is unavailable', async () => {
    getConversation.mockResolvedValue(null);
    const result = await runCognitionQueryHostTool('ontology_task_query', { query: 'CogSeed' }, scope);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('[E_COGNITION_QUERY_SCOPE_UNAVAILABLE]');
  });

  it('rejects delegated child tasks and A2A reception tasks', async () => {
    readTask.mockResolvedValue({ ...baseTask, conversationId: 'conv-query1', parentTaskId: 'cogseed-task-parent' });
    const child = await runCognitionQueryHostTool('ontology_task_query', { query: 'CogSeed' }, scope);
    expect(child).toEqual({ content: expect.stringMatching(/^\[E_COGNITION_QUERY_FORBIDDEN\]/), isError: true });

    readTask.mockResolvedValue({ ...baseTask, conversationId: 'conv-query1' });
    reception.mockResolvedValue(true);
    const receptionResult = await runCognitionQueryHostTool('search_ability_assets', {}, scope);
    expect(receptionResult).toEqual({ content: expect.stringMatching(/^\[E_COGNITION_QUERY_FORBIDDEN\]/), isError: true });
  });

  it('scopes the Markdown ontology query to the current conversation project', async () => {
    await seedProjectOntologies();
    const input = { query: 'CogSeed', at: localCalendarDay() };
    const result = await runCognitionQueryHostTool('ontology_task_query', input, scope);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content)).toMatchObject({
      source: 'ontology-md',
      facts: [{
        statement: 'CogSeed · 负责人 · 王工',
        citation: '[[ontology:project-module/md-entity:project-module:CogSeed@2]]',
      }],
    });
    expect(result.content).not.toContain('other-module');
    expect(result.content).not.toContain('private-salary-marker');

    getConversation.mockResolvedValue({ ...baseConversation, project_id: 'project-b' });
    const other = await runCognitionQueryHostTool('ontology_task_query', input, scope);
    expect(JSON.parse(other.content)).toMatchObject({ facts: [{ statement: 'CogSeed · 负责人 · 另一位同事' }] });
    expect(other.content).not.toContain('project-module');
    expect(other.content).not.toContain('private-salary-marker');
  });

  it('records a Markdown ontology query read receipt bound to the persisted task and execution', async () => {
    await seedProjectOntologies();
    const result = await runCognitionQueryHostTool('ontology_task_query',
      { query: 'CogSeed', at: localCalendarDay() }, scope);
    expect(JSON.parse(result.content)).toMatchObject({ readReceipt: 'recorded' });
    const { listOntologyQueryReadReceipts } = await import('../../../../src/main/features/cognition/ontology/query-receipt');
    const receipts = await listOntologyQueryReadReceipts(userId, baseTask.taskId);
    expect(receipts).toEqual([expect.objectContaining({
      executionId: baseTask.executionId,
      recordRefs: [expect.objectContaining({
        moduleId: 'project-module', recordId: 'md-entity:project-module:CogSeed', recordVersion: 2, kind: 'entity',
      })],
    })]);
  });
});

describe('cognition query host adapter — transport bounding', () => {
  const factRow = (index = 0) => ({
    match: 'matched' as const,
    statement: `事实 ${index}`,
    validity: { from: '2026-01-01', until: null, precision: 'day' as const, timezone: 'Asia/Shanghai' },
    module: { id: 'project-module', name: '研发项目' },
    citation: `[[ontology:project-module/fact-${index}@1]]`,
    source: { recordId: `fact-${index}`, version: 1, label: '用户确认', kind: 'user' as const },
  });
  const readRef = (index = 0) => ({
    moduleId: 'project-module', recordId: `fact-${index}`, recordVersion: 1,
    kind: 'assertion' as const, sourceKind: 'user' as const,
  });
  const queryResult = (overrides: Partial<OntologyTaskQueryResult> = {}): OntologyTaskQueryResult => ({
    query: 'CogSeed',
    at: '2026-10-05',
    modules: [],
    revision: 1,
    records: [],
    facts: [],
    uncertainFacts: [],
    rules: [],
    conflicts: [],
    conflictsComplete: true,
    searchTruncated: false,
    truncated: { facts: 0, uncertainFacts: 0, rules: 0, modules: 0, records: 0 },
    queryScope: 'task_topic_search_not_inventory',
    sourceCoverage: { complete: true },
    scopeExcluded: { ownerOnly: { modules: 0, records: 0 }, otherScope: { modules: 0, records: 0 } },
    useBoundary: '',
    readRefs: [],
    ...overrides,
  });

  it('drops oversized records before they cross the host transport', () => {
    const result = queryResult({
      records: Array.from({ length: 10 }, (_, index) => ({
        id: `record-${index}`, description: 'x'.repeat(2_000),
      })) as any,
      facts: [factRow()],
      readRefs: [readRef()],
    });
    const bounded = boundCognitionQueryResult(result, 4_000);
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(4_000);
    expect(bounded.records).toEqual([]);
    expect(bounded.truncated.records).toBe(10);
    expect(bounded.readRefs).toEqual([readRef()]);
  });

  it('keeps read refs aligned with the facts that survive trimming', () => {
    const facts = Array.from({ length: 20 }, (_, index) => ({
      ...factRow(index), statement: `事实 ${'x'.repeat(500)}`,
    }));
    const result = queryResult({
      facts,
      readRefs: facts.map((_, index) => readRef(index)),
    });
    const bounded = boundCognitionQueryResult(result, 2_000);
    expect(bounded.facts.length).toBeLessThan(20);
    expect(bounded.truncated.facts).toBeGreaterThan(0);
    expect(bounded.readRefs.every(ref => bounded.facts.some(row => row.source.recordId === ref.recordId))).toBe(true);
  });

  it('rejects an invalid at with a stable code', async () => {
    const result = await runCognitionQueryHostTool('ontology_task_query',
      { query: 'CogSeed', at: 'not-a-date' }, scope);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('[E_COGNITION_QUERY_INVALID_TIME]');
  });

  it('rejects oversized purpose and task_kind fields', async () => {
    const purpose = await runCognitionQueryHostTool('ontology_task_query',
      { query: 'CogSeed', purpose: 'x'.repeat(201) }, scope);
    expect(purpose.isError).toBe(true);
    expect(purpose.content).toContain('[E_COGNITION_QUERY_INVALID_INPUT]');
    const taskKind = await runCognitionQueryHostTool('ontology_task_query',
      { query: 'CogSeed', task_kind: 'x'.repeat(81) }, scope);
    expect(taskKind.isError).toBe(true);
    expect(taskKind.content).toContain('[E_COGNITION_QUERY_INVALID_INPUT]');
  });
});
