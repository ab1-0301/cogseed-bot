/** Native joint-v1 consumer contracts: public controller -> actual run context.
 * Original human_instruction scoped creation/approval is real temp-store authority.
 * No new originless nightly write or fabricated sourceContract/turn is used.
 * Only Runtime transport and optional semantic ranking are deterministic seams.
 * No successful source/approval/admission callback is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { drainMainRuntimeForTest } from '../../../helpers/drain-main-runtime';
import type { CogSeedAgentRuntimeFacade } from '../../../../src/main/features/cogseed_runtime';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/features/recall/capture-model-routing', () => ({
  runRecallCaptureModel: async () => { throw new Error('No model in native pointer source fixture'); },
}));
vi.mock('../../../../src/main/features/kb_embed', () => ({
  embedQuery: async () => { throw new Error('Real embedding forbidden in native pointer fixture'); },
  embedTexts: async () => { throw new Error('Real embedding forbidden in native pointer fixture'); },
  closeEmbedder: () => undefined,
}));
const uid = 'native-pointer-owner', assistantId = 'native-source-assistant';
const recordId = 'native-approved-budget-rule', moduleId = 'native-approved-budget-module';
const body = 'NATIVE_POINTER_PRIVATE_BODY_MUST_BE_READ_WITH_A_TOOL';
const lexicalText = '请按预算核对规范整理本月支出';
const semanticText = '请安排一次春季野外摄影活动';
let root: string, previous: string | undefined;
let controllers: Array<{ shutdown(): Promise<void> }>;
beforeEach(async () => {
  vi.resetModules(); controllers = [];
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-pointer-consumer-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT; process.env.COGSEED_WORKSPACE_ROOT = root;
  (await import('../../../../src/main/features/users')).activateUser(uid);
});
afterEach(async () => {
  await Promise.allSettled(controllers.map(controller => controller.shutdown()));
  await drainMainRuntimeForTest(uid);
  vi.restoreAllMocks();
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});
function captureRuntime() {
  const inputs: any[] = [];
  const runtime = {
    async *run(_uid: string, input: unknown, options?: { signal?: AbortSignal | null }) {
      inputs.push(input);
      // Keep the actual task/session live while the test inspects host scope.
      // shutdown cancels this deterministic transport; no Worker is started.
      if (!options?.signal?.aborted) await new Promise<void>(resolve => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
    },
    async shutdown() {},
  } as unknown as CogSeedAgentRuntimeFacade;
  return { inputs, runtime };
}
async function approvedScope(crowded = false) {
  const bridge = await import('../../../../src/main/features/cognition_bridge');
  await bridge.replaceCognitionSources(uid, { mode: 'unified', revision: 1, records: { 'ability-assets': {}, candidates: {} },
    po: { groups: [], trash: [] }, pendingProjection: false, migratedAt: new Date().toISOString() });
  const spaces = await import('../../../../src/main/features/spaces');
  const sourceSpace = (await spaces.createSpace(uid, { name: 'Synthetic approved source scope' })).space.space_id;
  const ontology = await import('../../../../src/main/features/cognition/ontology/service');
  await ontology.commitOntologyCommand(uid, { commandId: 'native-pointer-module', expectedRevision: 0, actions: [{
    intent: 'create', recordId: moduleId, sourceLabel: 'Synthetic original user scope',
    record: { kind: 'module', name: '预算核对规范', description: '', scope: { kind: 'workspace', id: sourceSpace } },
  }] });
  const cid = 'native-human-source-chat', mid = 'native-human-source-instruction';
  const instruction = '请创建预算核对本体规范，保留我明确指定的助手及当前空间范围。';
  await (await import('../../../../src/main/features/chats')).createConversation(uid,
    { conversationId: cid, title: 'Synthetic original human instruction', kind: 'normal', spaceId: sourceSpace });
  const storage = await import('../../../../src/main/storage');
  const layout = await import('../../../../src/main/util/project-layout');
  await storage.appendJsonlAtomic(layout.conversationMessageFile(uid, cid),
    { id: mid, from: 'user', to: ['commander'], text: instruction, ts: new Date().toISOString() });
  const target = { intent: 'create' as const, recordId, sourceLabel: 'Synthetic original human scope',
    record: { kind: 'rule', moduleId, name: '预算核对规范', requirement: body,
      strength: 'suggestion', condition: null, effect: { kind: 'note' }, exception: '' } };
  // These real approved rules precede the target in the old strength/citation
  // ordering, exceeding the actual host maxRules=20. No source is bypassed.
  const distractions = crowded ? Array.from({ length: 24 }, (_, index) => ({
    intent: 'create' as const, recordId: `aaa-unrelated-rule-${String(index).padStart(2, '0')}`,
    sourceLabel: 'Synthetic original human instruction', record: { kind: 'rule', moduleId,
      name: `独立保管条款${index}`, requirement: `OTHER_APPROVED_RULE_${index}`,
      strength: 'required', condition: null, effect: { kind: 'note' }, exception: '' },
  })) : [];
  const service = await import('../../../../src/main/features/cognition/create-service');
  const result = await service.createCognition(uid, { cid, turnId: 'native-human-source-turn', sourceMessageId: mid,
    sourceMessageFromUser: true, taskText: instruction }, { target: 'ontology', reason: 'Explicit original human instruction',
    explanation: { title: '预算核对规范', description: body, value: '保留原批准助手和空间范围', scope: 'general',
      scopePolicy: { agentIds: [assistantId], workspaceIds: [sourceSpace] } },
    ontologyChanges: { reason: 'User requested the complete scoped ontology rule set', actions: [target, ...distractions] } });
  expect(result.status, 'Original human creation/approval must succeed before consumer assertions').toBe('applied');
  const candidates = await import('../../../../src/main/features/recall/candidate-service');
  const candidate = await candidates.readRecallCandidate(uid, result.candidateId!);
  const proof = await import('../../../../src/main/features/cognition/human-instruction-provenance');
  const humanProof = await proof.verifyHumanInstructionCandidate(uid, candidate, { committed: true });
  await expect(proof.verifyCandidateFormationForCommittedRead(uid, candidate)).resolves.toBeUndefined();
  expect(candidate.captureProvenance).toBeUndefined(); expect(candidate.kstarProvenance).toBeUndefined();
  expect(candidate.scopePolicy).toEqual({ agentIds: [assistantId], workspaceIds: [sourceSpace] });
  const journal = await import('../../../../src/main/features/cognition/review-decision');
  const creation = await journal.readReviewDecision(uid, `cognition_creation:${humanProof.requestId}`, humanProof.decisionId);
  const original = JSON.parse(creation!.modified_content!);
  expect(creation).toMatchObject({ actor: 'user', decision: 'direct_task_write' });
  expect(original.input.scopePolicy).toEqual(candidate.scopePolicy);
  expect(original.provenance.contractHash).toBe(proof.humanInstructionContractHash(original.input));
  expect(await journal.readReviewDecision(uid, `recall_candidate:${candidate.id}`, candidate.reviewDecisionId!))
    .toMatchObject({ actor: 'user', decision: 'integrate_to_ontology' });
  const doc = ontology.readOntologyDocument(uid);
  expect(doc.receipts[candidate.ontologyHandoff!.commandId].changedIds).toEqual(candidate.ontologyHandoff!.recordIds);
  expect(candidate.ontologyHandoff!.recordIds).toEqual(expect.arrayContaining([recordId, ...distractions.map(row => row.recordId)]));
  const pointers = await import('../../../../src/main/features/cognition/ontology/rule-pointers');
  const scope = { agentId: assistantId, workspaceId: sourceSpace, resolvedWorkspaceId: sourceSpace };
  expect((await pointers.selectSourceAdmittedRulePointers(uid, lexicalText, scope)).pointers.map(pointer => pointer.recordId)).toContain(recordId);
  return { sourceSpace, candidate, pointers, recordVersion: doc.records[recordId].version, distractions };
}
async function conversation(cid: string, spaceId?: string) {
  await (await import('../../../../src/main/features/chats')).createConversation(uid,
    { conversationId: cid, title: 'Synthetic native pointer reader', ...(spaceId ? { spaceId } : {}) });
}
async function start(cid: string, text: string, agent = assistantId, spaceId?: string) {
  const captured = captureRuntime();
  const { createCogSeedRuntimeController } = await import('../../../../src/main/features/cogseed_backend/runtime-controller');
  const controller = createCogSeedRuntimeController({ runtime: captured.runtime, runtimeHealthWatchdog: false });
  controllers.push(controller);
  const task = await controller.startCogSeedTask(uid, { requestId: `req-${cid}`, conversationId: cid, agentId: agent,
    executionKind: 'cogseed-native', executionRoute: 'joint-v1', task: text, ...(spaceId ? { spaceId } : {}) });
  expect(task.executionRoute).toBe('joint-v1');
  await vi.waitFor(() => expect(captured.inputs).toHaveLength(1));
  expect(captured.inputs[0].execution_route).toBe('joint-v1');
  return { ...captured, task };
}
const textContext = (input: any) => (input.context || []).filter((item: any) => item.type === 'text').map((item: any) => item.content).join('\n');
async function assertNoReadReceipt(taskId: string) {
  const store = await import('../../../../src/main/features/recall/store');
  const receipts = await store.listRecallJsonlRecords(uid, 'ontology-query-receipts', 'events', 0);
  expect(receipts.filter(row => row.taskRunId === taskId)).toEqual([]);
}

describe('native joint-v1 source-admitted rule pointer consumer', () => {
  it('passes only admissible Markdown pointers and reads the exact version from the Native host', async () => {
    const spaces = await import('../../../../src/main/features/spaces');
    const spaceId = (await spaces.createSpace(uid, { name: 'Synthetic budget workspace' })).space.space_id;
    const { createOntologyMd, mutateOntologyMd } =
      await import('../../../../src/main/features/cognition/ontology-md/store');
    const title = '预算核对标记';
    const mdBody = 'MARKDOWN_TARGET_BODY_CHECK_ORIGINAL_RECEIPT';
    const cid = 'native-markdown-pointer-reader';
    const unrelated = Array.from({ length: 28 }, (_, index) => ({
      title: `无关的一般条款 ${index}`, condition: '', body: `OTHER_MARKDOWN_RULE_${index}`,
    }));
    const { formatRuleMarkdown } = await import('../../../../src/main/features/cognition/ontology-md/model');
    const sourceDoc = await createOntologyMd(uid, {
      id: 'native-budget', title: '预算本体', scope: 'workspace', scopeId: spaceId,
      markdown: `# 预算本体\n\n## 规则\n\n${unrelated.map(formatRuleMarkdown).join('\n\n')}`,
    });
    const written = await mutateOntologyMd(uid, sourceDoc.id, {
      kind: 'upsertRule', title, condition: '核对预算支出时', body: mdBody,
    });
    const hidden = await createOntologyMd(uid, { id: 'native-private-budget', title: '私人预算', access: 'owner_only' });
    await mutateOntologyMd(uid, hidden.id, { kind: 'upsertRule', title: '私人预算核对', condition: '核对预算支出时', body: 'HIDDEN_MD_BODY_MARKER' });
    await conversation(cid, spaceId);
    const run = await start(cid, '帮我核对预算支出', assistantId, spaceId);
    const context = textContext(run.inputs[0]);
    const mdRecordId = `md-rule:${sourceDoc.id}:${title}`;
    expect(context).toContain(`recordId: ${mdRecordId}; module: md:${sourceDoc.id}`);
    expect(context).not.toContain(mdBody);
    expect(context).not.toContain('私人预算核对');
    expect(written.parsed.rules).toHaveLength(29);
    await assertNoReadReceipt(run.task.taskId);

    const host = await import('../../../../src/main/features/cogseed_backend/cognition-query-host-adapter');
    const scope = { userId: uid, requestId: run.task.requestId, runtimeSessionId: run.task.runtimeSessionId,
      readOnlyRoots: [], writableRoots: [] };
    const response = await host.runCognitionQueryHostTool('ontology_task_query',
      { query: mdRecordId, module_id: `md:${sourceDoc.id}` }, scope);
    expect(JSON.parse(response.content)).toMatchObject({ readReceipt: 'recorded',
      rules: [expect.objectContaining({ body: mdBody, recordId: mdRecordId, version: written.parsed.meta.version })],
    });
    const { listOntologyQueryReadReceipts } = await import('../../../../src/main/features/cognition/ontology/query-receipt');
    expect(await listOntologyQueryReadReceipts(uid, run.task.taskId)).toEqual([expect.objectContaining({
      executionId: run.task.executionId,
      recordRefs: [expect.objectContaining({ recordId: mdRecordId, recordVersion: written.parsed.meta.version })],
    })]);
    const defaultCid = 'native-markdown-no-space';
    await conversation(defaultCid);
    const defaultRun = await start(defaultCid, '帮我核对预算支出');
    expect(textContext(defaultRun.inputs[0])).not.toContain(mdRecordId);
  });

  it('adds only a pointer to actual request.context for the original assistant and approved space', async () => {
    const f = await approvedScope();
    await conversation('native-reader-positive', f.sourceSpace);
    const run = await start('native-reader-positive', lexicalText, assistantId, f.sourceSpace);
    const text = textContext(run.inputs[0]);
    expect(text).toContain(recordId); expect(text).toContain('预算核对规范');
    expect(text).not.toContain(body); expect(text).not.toContain('<task-ontology');
    // Native reads must use its advertised host tool, not the SDK-only name.
    expect(text).toContain('ontology_task_query'); expect(text).not.toContain('cognition_ontology_query');
    await assertNoReadReceipt(run.task.taskId);
  });
  it('gives a public planned joint-v1 launch the same pointer-only context as direct start', async () => {
    const f = await approvedScope();
    const selected = vi.spyOn(f.pointers, 'selectSourceAdmittedRulePointers');
    await conversation('native-planned-direct-control', f.sourceSpace);
    const direct = await start('native-planned-direct-control', lexicalText, assistantId, f.sourceSpace);
    const pointerItem = (input: any) => (input.context || []).find((item: any) => item.label === 'Stored rule pointers');
    expect(pointerItem(direct.inputs[0])).toBeDefined();
    expect(textContext(direct.inputs[0])).toContain(recordId);
    expect(textContext(direct.inputs[0])).not.toContain(body);
    await assertNoReadReceipt(direct.task.taskId);
    expect(selected).toHaveBeenCalledTimes(1);

    const cid = 'native-planned-pointer-reader', requestId = 'req-native-planned-pointer-reader';
    await conversation(cid, f.sourceSpace);
    const tasks = await import('../../../../src/main/features/cogseed_backend/task-store');
    const created = await tasks.createCogSeedTask(uid, { requestId, conversationId: cid, agentId: assistantId,
      initialStatus: 'planned', executionKind: 'cogseed-native', executionRoute: 'joint-v1', task: lexicalText,
      spaceId: f.sourceSpace });
    expect(created.task.status).toBe('planned');
    const sessions = await import('../../../../src/main/features/cogseed_backend/session-store');
    expect((await sessions.readCogSeedSession(uid, created.task.sessionId))?.activeTaskId).not.toBe(created.task.taskId);
    const captured = captureRuntime();
    const { createCogSeedRuntimeController } = await import('../../../../src/main/features/cogseed_backend/runtime-controller');
    const controller = createCogSeedRuntimeController({ runtime: captured.runtime, runtimeHealthWatchdog: false });
    controllers.push(controller);
    // Reuse the saved request to isolate planned admission/context timing from
    // the separate fresh-request correlation contract. Route/agent are persisted.
    const launched = await controller.startPlannedCogSeedTask(uid, created.task.taskId,
      { requestId, conversationId: cid, task: lexicalText });
    expect(launched.taskId).toBe(created.task.taskId);
    await vi.waitFor(() => expect(captured.inputs).toHaveLength(1));
    expect(captured.inputs[0].execution_route).toBe('joint-v1');
    expect((await sessions.readCogSeedSession(uid, created.task.sessionId))?.activeTaskId).toBe(launched.taskId);
    expect((await tasks.readCogSeedTask(uid, launched.taskId))?.executionId).toBe(launched.executionId);
    expect.soft(selected).toHaveBeenCalledTimes(2);
    expect.soft(pointerItem(captured.inputs[0])).toEqual(pointerItem(direct.inputs[0]));
    expect.soft(textContext(captured.inputs[0])).toContain(recordId);
    expect.soft(textContext(captured.inputs[0])).not.toContain(body);
    expect.soft(textContext(captured.inputs[0])).not.toContain('<task-ontology');
    await assertNoReadReceipt(launched.taskId);
  });
  it('reads the hinted exact rule and version through actual host query despite the multi-rule cap', async () => {
    const f = await approvedScope(true);
    await conversation('native-reader-exact-host', f.sourceSpace);
    const run = await start('native-reader-exact-host', lexicalText, assistantId, f.sourceSpace);
    const text = textContext(run.inputs[0]);
    expect(text).toContain('ontology_task_query'); expect(text).not.toContain(body);
    const hint = [...text.matchAll(/recordId: ([A-Za-z0-9_-]+); module: ([A-Za-z0-9_-]+)/g)]
      .find(match => match[1] === recordId);
    expect(hint, 'The actual native context must provide the tested hint').toBeDefined();
    await assertNoReadReceipt(run.task.taskId);
    const host = await import('../../../../src/main/features/cogseed_backend/cognition-query-host-adapter');
    const scope = { userId: uid, requestId: run.task.requestId, runtimeSessionId: run.task.runtimeSessionId,
      readOnlyRoots: [], writableRoots: [] };
    // Keep the real owner/source/scope precondition separate from retrieval RED.
    const { assessOntologySources } = await import('../../../../src/main/features/cognition/ontology/source-admission');
    const doc = (await import('../../../../src/main/features/cognition/ontology/service')).readOntologyDocument(uid);
    const admission = await assessOntologySources(uid, doc,
      { agentId: assistantId, workspaceId: f.sourceSpace, resolvedWorkspaceId: f.sourceSpace });
    expect([recordId, ...f.distractions.map(row => row.recordId)].every(id => admission.get(id) === 'allowed')).toBe(true);
    const queried = await host.runCognitionQueryHostTool('ontology_task_query',
      { query: hint![1], module_id: hint![2] }, scope);
    expect(queried.isError, queried.content).not.toBe(true);
    const returned = JSON.parse(queried.content);
    const expectedRef = { moduleId, recordId, recordVersion: f.recordVersion, kind: 'rule', sourceKind: 'candidate' };
    const receipts = await (await import('../../../../src/main/features/cognition/ontology/query-receipt'))
      .listOntologyQueryReadReceipts(uid, run.task.taskId);
    // Soft assertions expose body, returned ref and actual persisted evidence
    // independently; no read/adoption success is seeded or mocked.
    expect.soft(returned.rules).toEqual(expect.arrayContaining([expect.objectContaining({
      requirement: body, source: expect.objectContaining({ recordId, version: f.recordVersion }) })]));
    expect.soft(returned.readRefs).toContainEqual(expectedRef);
    expect.soft(returned.readReceipt).toBe('recorded');
    expect.soft(receipts.some(row => row.executionId === run.task.executionId
      && row.recordRefs.some(ref => ref.recordId === recordId && ref.moduleId === moduleId
        && ref.recordVersion === f.recordVersion && ref.kind === 'rule' && ref.sourceKind === 'candidate'))).toBe(true);
  });
  it.each(['other-assistant', 'default-reader'] as const)('withholds the exact-space approved pointer from %s', async denied => {
    const f = await approvedScope();
    const cid = `native-reader-${denied}`;
    const spaceId = denied === 'default-reader' ? undefined : f.sourceSpace;
    await conversation(cid, spaceId);
    const contexts: any[] = [];
    const original = f.pointers.selectSourceAdmittedRulePointers;
    vi.spyOn(f.pointers, 'selectSourceAdmittedRulePointers').mockImplementation(async (owner, text, scope, deps) => {
      contexts.push(scope); return original(owner, text, scope, deps);
    });
    const run = await start(cid, lexicalText, denied === 'other-assistant' ? 'different-assistant' : assistantId, spaceId);
    // Until the consumer exists, a missing helper call is functional RED only;
    // an empty prompt alone cannot establish the ACL denial was exercised.
    expect(contexts).toHaveLength(1);
    expect(contexts[0]).toMatchObject({ agentId: denied === 'other-assistant' ? 'different-assistant' : assistantId,
      resolvedWorkspaceId: denied === 'default-reader' ? null : f.sourceSpace });
    expect(textContext(run.inputs[0])).not.toContain(recordId); expect(textContext(run.inputs[0])).not.toContain(body);
    await assertNoReadReceipt(run.task.taskId);
  });
  it('keeps lexical-zero semantic candidates unconfirmed in actual native context', async () => {
    const f = await approvedScope(); await conversation('native-reader-semantic', f.sourceSpace);
    const original = f.pointers.selectSourceAdmittedRulePointers;
    const rank = vi.fn(async (_owner: string, _query: string, rows: ReadonlyArray<{ id: string }>) => {
      expect(rows.map(row => row.id)).toEqual([recordId]);
      return { status: 'ok' as const, method: 'embedding' as const, scores: new Map([[recordId, 0.9]]) };
    });
    vi.spyOn(f.pointers, 'selectSourceAdmittedRulePointers').mockImplementation((owner, text, scope, deps) => original(owner, text, scope, { ...deps, rank }));
    const run = await start('native-reader-semantic', semanticText, assistantId, f.sourceSpace);
    expect(rank).toHaveBeenCalledOnce();
    const text = textContext(run.inputs[0]);
    expect(text).toContain(recordId); expect(text).toMatch(/unconfirmed|unknown|未确认/i);
    expect(text).not.toContain('### Applicable stored rules'); expect(text).not.toContain(body);
    await assertNoReadReceipt(run.task.taskId);
  });
  it.each(['source-pause', 'space-move', 'account-generation'] as const)('rechecks %s after async ranking before native context can escape', async change => {
    const f = await approvedScope(); const cid = `native-reader-await-${change}`;
    await conversation(cid, f.sourceSpace);
    const original = f.pointers.selectSourceAdmittedRulePointers;
    const rank = vi.fn(async () => {
      if (change === 'source-pause') await (await import('../../../../src/main/features/recall/source-control'))
        .pauseCognitionSource(uid, f.candidate.sourceRefs.find(ref => ref.kind === 'conversation' && ref.subtype === 'session')!);
      if (change === 'space-move') {
        const chats = await import('../../../../src/main/features/chats');
        await chats.setConversationSpace(uid, cid, null);
        expect((await chats.getConversation(uid, cid))?.space_id).toBeUndefined();
      }
      if (change === 'account-generation') {
        const users = await import('../../../../src/main/features/users');
        users.activateUser('different-native-pointer-user'); users.activateUser(uid);
      }
      return { status: 'ok' as const, method: 'embedding' as const, scores: new Map([[recordId, 0.9]]) };
    });
    vi.spyOn(f.pointers, 'selectSourceAdmittedRulePointers').mockImplementation((owner, text, scope, deps) => original(owner, text, scope, { ...deps, rank }));
    const outcome = await start(cid, semanticText, assistantId, f.sourceSpace).then(run => ({ run }), error => ({ error }));
    expect(rank).toHaveBeenCalledOnce();
    if ('run' in outcome) {
      expect(change).not.toBe('account-generation');
      expect(textContext(outcome.run.inputs[0])).not.toContain(recordId);
      expect(textContext(outcome.run.inputs[0])).not.toContain(body);
      await assertNoReadReceipt(outcome.run.task.taskId);
    } else expect(outcome.error).toBeTruthy();
  });
});
