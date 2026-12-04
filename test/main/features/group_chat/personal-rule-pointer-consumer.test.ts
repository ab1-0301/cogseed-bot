/** Real personal send -> actual model-transport systemPrompt, temporary data.
 * Human instruction source/contract/approval/canonical handoff remain original
 * owners. Only external model transport and optional semantic scores are fixed.
 * No source-admission/approval success or approved rows are fabricated.
 * Parent exclusively runs RED/GREEN; this file never uses live models/Workers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { drainMainRuntimeForTest } from '../../../helpers/drain-main-runtime';

const state = vi.hoisted(() => ({ calls: [] as any[], forbidden: [] as string[] }));
vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }));
vi.mock('../../../../src/main/model/client', () => ({
  async *streamChatWithModel(options: any) {
    state.calls.push(options);
    yield { type: 'final', text: 'Synthetic bounded response. <agent-result status="success" />' };
    yield { type: 'done' };
  },
  async chatWithModel() { return { ok: true, text: '', error: '', aborted: false }; },
  abortActiveSessionsForConversation: () => 0, hasActiveSession: () => false,
}));
vi.mock('../../../../src/main/model/core-agent/runner', () => ({ buildRunner: async () => {
  state.forbidden.push('learning model'); throw new Error('No learning model in personal pointer consumer fixture');
} }));
vi.mock('../../../../src/main/features/recall/capture-model-routing', () => ({ runRecallCaptureModel: async () => {
  state.forbidden.push('capture model'); throw new Error('No capture model in personal pointer source fixture');
} }));
vi.mock('../../../../src/main/features/kb_embed', () => ({
  embedQuery: async () => { throw new Error('No real embedding in pointer fixture'); },
  embedTexts: async () => { throw new Error('No real embedding in pointer fixture'); }, closeEmbedder() {},
}));
vi.mock('../../../../src/main/features/cogseed_runtime/worker-process', async original => {
  const actual = await original<typeof import('../../../../src/main/features/cogseed_runtime/worker-process')>();
  const blocked = { async *run() { state.forbidden.push('worker'); throw new Error('Worker forbidden'); }, async shutdown() {} };
  return { ...actual, createRuntimeWorkerService: () => blocked, defaultRuntimeWorkerService: blocked };
});
const uid = 'personal-pointer-owner', assistantId = 'personal-pointer-source-assistant';
const otherAssistantId = 'personal-pointer-other-assistant';
const recordId = 'personal-approved-budget-rule', moduleId = 'personal-approved-budget-module';
const body = 'PERSONAL_POINTER_PRIVATE_BODY_ONLY_VIA_READ_TOOL';
const lexicalText = '请按预算核对规范整理本月支出';
const semanticText = '请安排一次春季野外摄影活动';
let root: string, previous: string | undefined, cids: string[];
beforeEach(async () => {
  vi.resetModules(); state.calls = []; state.forbidden = []; cids = [];
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-pointer-consumer-'));
  process.env.COGSEED_WORKSPACE_ROOT = root;
  const block = (name: string) => (() => { state.forbidden.push(name); throw new Error('Forbidden ' + name); }) as any;
  vi.spyOn(childProcess, 'spawn').mockImplementation(block('spawn'));
  vi.spyOn(childProcess, 'execFile').mockImplementation(block('execFile'));
  vi.spyOn(http, 'request').mockImplementation(block('http'));
  vi.spyOn(https, 'request').mockImplementation(block('https'));
  vi.spyOn(globalThis, 'fetch').mockImplementation(block('fetch')); syncBuiltinESMExports();
  (await import('../../../../src/main/features/users')).activateUser(uid);
  for (const id of [assistantId, otherAssistantId]) {
    const dir = path.join(root, uid, 'cloud', 'agents', id); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({ agent_id: id,
      name: 'Synthetic display label', workflow: 'Complete the bounded user request.', skill_list: [] }));
  }
});
afterEach(async () => {
  for (const cid of cids) await (await import('../../../../src/main/features/group_chat/bus')).dropConv(uid, cid);
  await (await import('../../../../src/main/features/kstar/nightly-evolution')).stopKstarEvolution(uid);
  await drainMainRuntimeForTest(uid);
  (await import('../../../../src/main/util/boot_init'))._resetForTests();
  vi.restoreAllMocks(); syncBuiltinESMExports();
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});
async function approvedScope() {
  const bridge = await import('../../../../src/main/features/cognition_bridge');
  await bridge.replaceCognitionSources(uid, { mode: 'unified', revision: 1, records: { 'ability-assets': {}, candidates: {} },
    po: { groups: [], trash: [] }, pendingProjection: false, migratedAt: new Date().toISOString() });
  const spaces = await import('../../../../src/main/features/spaces');
  const sourceSpace = (await spaces.createSpace(uid, { name: 'Synthetic approved source scope', extra_agents: [assistantId, otherAssistantId] })).space.space_id;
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
  const service = await import('../../../../src/main/features/cognition/create-service');
  const result = await service.createCognition(uid, { cid, turnId: 'native-human-source-turn', sourceMessageId: mid,
    sourceMessageFromUser: true, taskText: instruction }, { target: 'ontology', reason: 'Explicit original human instruction',
    explanation: { title: '预算核对规范', description: body, value: '保留原批准助手和空间范围', scope: 'general',
      scopePolicy: { agentIds: [assistantId], workspaceIds: [sourceSpace] } },
    ontologyChanges: { reason: 'User requested the complete scoped ontology rule set', actions: [target] } });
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
  expect(candidate.ontologyHandoff!.recordIds).toEqual(expect.arrayContaining([recordId]));
  const pointers = await import('../../../../src/main/features/cognition/ontology/rule-pointers');
  const scope = { agentId: assistantId, workspaceId: sourceSpace, resolvedWorkspaceId: sourceSpace };
  expect((await pointers.selectSourceAdmittedRulePointers(uid, lexicalText, scope)).pointers.map(pointer => pointer.recordId)).toContain(recordId);
  return { sourceSpace, candidate, pointers, recordVersion: doc.records[recordId].version };
}
async function reader(agentId: string, spaceId?: string) {
  const cid = (await (await import('../../../../src/main/features/personal_bot'))
    .openPersonalBotConversation(uid, { agentId })).conversation_id;
  cids.push(cid);
  if (spaceId) await (await import('../../../../src/main/features/chats')).updateConversation(uid, cid,
    { title: 'Synthetic personal pointer reader', title_manually_set: true, space_id: spaceId });
  return cid;
}
async function delivered(cid: string, text: string, requestId: string) {
  const api = await import('../../../../src/main/features/group_chat');
  const bus = await import('../../../../src/main/features/group_chat/bus');
  const sent = await api.send({ userId: uid, cid, text, submit_request_id: requestId });
  expect(sent.ok, sent.error).toBe(true);
  const claim = await api._readSubmitClaimStrict(uid, cid, requestId);
  expect(claim).toMatchObject({ state: 'accepted', message_id: sent.msg!.id, run_id: sent.msg!.run_id });
  const runs = await import('../../../../src/main/features/group_chat/run_store');
  await vi.waitFor(async () => {
    const run = await runs.readRun(uid, cid, sent.msg!.run_id!);
    expect(run).toMatchObject({ status: 'completed', input_snapshot: { personal_bot_root: true },
      summary_publication: { status: 'published' } });
    expect(bus.isQuiescent(uid, cid)).toBe(true);
    const messages = await api.readMessages(uid, cid, 2000);
    expect(messages.some(row => row.id === run!.summary_publication!.message_id)).toBe(true);
  }, { timeout: 5000, interval: 10 });
  const calls = state.calls.filter(call => call.cid === cid && call.rootCognition?.runId === sent.msg!.run_id);
  expect(calls, 'Actual personal root transport must run before prompt assertions').toHaveLength(1);
  return { sent, call: calls[0], run: (await runs.readRun(uid, cid, sent.msg!.run_id!))! };
}
async function assertNoReadReceipt() {
  const store = await import('../../../../src/main/features/recall/store');
  expect(await store.listRecallJsonlRecords(uid, 'ontology-query-receipts', 'events', 0)).toEqual([]);
}

describe('personal bus root source-admitted rule pointer consumer', () => {
  it('puts only the real human-approved scoped pointer in actual personal send systemPrompt', async () => {
    const f = await approvedScope(); const cid = await reader(assistantId, f.sourceSpace);
    const selected = vi.spyOn(f.pointers, 'selectSourceAdmittedRulePointers');
    const run = await delivered(cid, lexicalText, 'personal-pointer-positive');
    expect(run.call.agentId).toBe(assistantId);
    expect(run.run.input_snapshot.personal_bot_owner_id).toBe(assistantId);
    expect(selected).toHaveBeenCalledOnce();
    expect(selected.mock.calls[0][2]).toMatchObject({ agentId: assistantId,
      workspaceId: f.sourceSpace, resolvedWorkspaceId: f.sourceSpace });
    expect(run.call.systemPrompt).toContain(recordId); expect(run.call.systemPrompt).toContain('预算核对规范');
    expect(run.call.systemPrompt).not.toContain(body); expect(run.call.systemPrompt).not.toContain('<task-ontology');
    expect(run.call.systemPrompt).toContain('cognition_ontology_query');
    await assertNoReadReceipt(); expect(state.forbidden).toEqual([]);
  });
  it('withholds scoped identity for both another assistant and an explicitly default-space reader', async () => {
    const f = await approvedScope(); const selected = vi.spyOn(f.pointers, 'selectSourceAdmittedRulePointers');
    for (const mode of ['other-assistant', 'default-space'] as const) {
      const agentId = mode === 'other-assistant' ? otherAssistantId : assistantId;
      const spaceId = mode === 'other-assistant' ? f.sourceSpace : undefined;
      const cid = await reader(agentId, spaceId);
      const run = await delivered(cid, lexicalText, `personal-pointer-denied-${mode}`);
      expect(run.call.agentId).toBe(agentId); expect(run.run.input_snapshot.personal_bot_owner_id).toBe(agentId);
      expect.soft(run.call.systemPrompt).not.toContain(recordId); expect.soft(run.call.systemPrompt).not.toContain(body);
    }
    // Empty prompt alone is not ACL evidence: the async admitted consumer must
    // have actually received the host-owned actor and explicit resolved scope.
    expect(selected).toHaveBeenCalledTimes(2);
    expect(selected.mock.calls[0][2]).toMatchObject({ agentId: otherAssistantId, resolvedWorkspaceId: f.sourceSpace });
    expect(selected.mock.calls[1][2]).toMatchObject({ agentId: assistantId, resolvedWorkspaceId: null });
    expect(selected.mock.calls[1][2]?.workspaceId).toBeUndefined();
    await assertNoReadReceipt(); expect(state.forbidden).toEqual([]);
  });
  it('keeps lexical-zero semantic pointers explicitly unconfirmed in actual personal send systemPrompt', async () => {
    const f = await approvedScope(); const cid = await reader(assistantId, f.sourceSpace);
    const original = f.pointers.selectSourceAdmittedRulePointers;
    const rank = vi.fn(async (_owner: string, _query: string, rows: ReadonlyArray<{ id: string }>) => {
      expect(rows.map(row => row.id)).toEqual([recordId]);
      return { status: 'ok' as const, method: 'embedding' as const, scores: new Map([[recordId, 0.9]]) };
    });
    vi.spyOn(f.pointers, 'selectSourceAdmittedRulePointers').mockImplementation((owner, text, scope, deps) =>
      original(owner, text, scope, { ...deps, rank }));
    const run = await delivered(cid, semanticText, 'personal-pointer-semantic');
    expect(rank).toHaveBeenCalledOnce(); expect(run.call.systemPrompt).toContain(recordId);
    expect(run.call.systemPrompt).toMatch(/unconfirmed|unknown|未确认/i);
    expect(run.call.systemPrompt).not.toContain('### Applicable stored rules');
    expect(run.call.systemPrompt).not.toContain(body);
    await assertNoReadReceipt(); expect(state.forbidden).toEqual([]);
  });
  it('does not emit a late semantic pointer after the original source is paused during ranking', async () => {
    const f = await approvedScope(); const cid = await reader(assistantId, f.sourceSpace);
    const original = f.pointers.selectSourceAdmittedRulePointers;
    const source = f.candidate.sourceRefs.find(ref => ref.kind === 'conversation' && ref.subtype === 'session')!;
    expect(source).toBeDefined();
    const rank = vi.fn(async () => {
      await (await import('../../../../src/main/features/recall/source-control')).pauseCognitionSource(uid, source);
      return { status: 'ok' as const, method: 'embedding' as const, scores: new Map([[recordId, 0.9]]) };
    });
    vi.spyOn(f.pointers, 'selectSourceAdmittedRulePointers').mockImplementation((owner, text, scope, deps) =>
      original(owner, text, scope, { ...deps, rank }));
    const run = await delivered(cid, semanticText, 'personal-pointer-paused-await');
    expect(rank).toHaveBeenCalledOnce();
    expect(run.call.systemPrompt).not.toContain(recordId); expect(run.call.systemPrompt).not.toContain(body);
    expect(await (await import('../../../../src/main/features/recall/source-control')).readCognitionSourceControl(uid, source))
      .toMatchObject({ availability: 'paused' });
    await assertNoReadReceipt(); expect(state.forbidden).toEqual([]);
  });
});
