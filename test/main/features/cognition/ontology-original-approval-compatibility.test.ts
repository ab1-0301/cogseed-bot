/** Compatibility contracts over the original owners in a temporary store.
 * Synthetic original chat/capture evidence is seeded; creation, approval,
 * provenance verification, canonical commit and read APIs are NOT success mocks.
 * This is not live/model validation. A setup failure is not semantic RED.
 * Legacy positive exposes the preservation requirement; its judgment-only
 * decision is NOT sufficient evidence for a permissive runtime legacy fallback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNightlyCandidateFixture } from '../../../helpers/nightly-formation-fixture';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/util/boot_init', () => ({ registerDeferred: () => undefined }));
vi.mock('../../../../src/main/features/recall/store-events', () => ({ notifyCognitionWrite: vi.fn() }));
vi.mock('../../../../src/main/features/kb_indexer', () => ({ enqueue: () => undefined,
  kbEvents: { on: () => undefined, off: () => undefined, emit: () => undefined } }));
vi.mock('../../../../src/main/features/search', () => ({ upsertContext: () => undefined, dropContext: () => undefined,
  invalidateChatDisplayCatalog: () => undefined }));
// Any unexpected model/embedding path is a setup failure, never an authorization
// permit or a fabricated source-meaning verdict.
vi.mock('../../../../src/main/features/recall/capture-model-routing', () => ({
  runRecallCaptureModel: async () => { throw new Error('Unexpected model in original-approval compatibility fixture'); },
}));
vi.mock('../../../../src/main/features/kb_embed', () => ({
  embedQuery: async () => { throw new Error('Unexpected embedding in compatibility fixture'); },
  embedTexts: async () => { throw new Error('Unexpected embedding in compatibility fixture'); },
  closeEmbedder: () => undefined,
}));
const uid = 'approval-compatibility-owner';
const assistantId = 'original-assistant';
const body = 'SYNTHETIC_ORIGINAL_APPROVED_MANAGEMENT_BODY';
let root: string, previousRoot: string | undefined;
beforeEach(async () => {
  vi.resetModules();
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ontology-original-approval-'));
  process.env.COGSEED_WORKSPACE_ROOT = root;
  (await import('../../../../src/main/features/users')).activateUser(uid);
  const bridge = await import('../../../../src/main/features/cognition_bridge');
  await bridge.replaceCognitionSources(uid, { mode: 'unified', revision: 1,
    records: { 'ability-assets': {}, candidates: {} }, po: { groups: [], trash: [] },
    pendingProjection: false, migratedAt: new Date().toISOString() });
});
afterEach(() => {
  vi.restoreAllMocks();
  if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});
const create = (recordId: string, record: Record<string, unknown>) => ({
  intent: 'create' as const, recordId, record, sourceLabel: 'Synthetic original user instruction',
});
const record = { kind: 'rule', moduleId: 'original-personal', name: '原批准管理记录', requirement: body,
  access: 'owner_only', strength: 'suggestion', condition: null, effect: { kind: 'note' }, exception: '' };
async function seedModule() {
  const ontology = await import('../../../../src/main/features/cognition/ontology/service');
  await ontology.commitOntologyCommand(uid, { commandId: 'original-personal-module', expectedRevision: 0,
    actions: [create('original-personal', { kind: 'module', name: '原个人管理模块', description: '',
      scope: { kind: 'personal' }, access: 'owner_only' })] });
  return ontology;
}
async function manualOriginal() {
  const ontology = await seedModule();
  const cid = 'manual-original-chat', mid = 'manual-original-instruction';
  const text = '请记录这条个人本体管理规范，仅按我明确指定的助手范围保存。';
  await (await import('../../../../src/main/features/chats')).createConversation(uid,
    { conversationId: cid, title: 'Synthetic manual original approval', kind: 'normal' });
  const storage = await import('../../../../src/main/storage');
  const layout = await import('../../../../src/main/util/project-layout');
  await storage.appendJsonlAtomic(layout.conversationMessageFile(uid, cid),
    { id: mid, from: 'user', to: ['commander'], text, ts: new Date().toISOString() });
  const service = await import('../../../../src/main/features/cognition/create-service');
  const result = await service.createCognition(uid, { cid, turnId: 'manual-original-turn', sourceMessageId: mid,
    sourceMessageFromUser: true, taskText: text }, { target: 'ontology', reason: 'Explicit synthetic original instruction',
    explanation: { title: '原个人管理规范', description: body, value: '保留原批准范围', scope: 'personal',
      scopePolicy: { agentIds: [assistantId] } },
    ontologyChanges: { reason: 'Explicit user-authored owner-management rule',
      actions: [create('manual-original-rule', record)] } });
  expect(result.status, 'Original create/approval setup must succeed before evaluating read compatibility').toBe('applied');
  const candidates = await import('../../../../src/main/features/recall/candidate-service');
  const candidate = await candidates.readRecallCandidate(uid, result.candidateId!);
  const provenance = await import('../../../../src/main/features/cognition/human-instruction-provenance');
  await expect(provenance.verifyHumanInstructionCandidate(uid, candidate, { committed: true })).resolves.toBeDefined();
  expect(candidate.captureProvenance).toBeUndefined();
  expect(candidate.kstarProvenance).toBeUndefined();
  expect(candidate.scopePolicy).toEqual({ agentIds: [assistantId] });
  const journal = await import('../../../../src/main/features/cognition/review-decision');
  const proof = candidate.humanInstructionProvenance!;
  const decision = await journal.readReviewDecision(uid, `cognition_creation:${proof.requestId}`, proof.decisionId);
  const original = JSON.parse(decision!.modified_content!);
  expect(original.input.scopePolicy).toEqual(candidate.scopePolicy);
  expect(original.provenance.contractHash).toBe(provenance.humanInstructionContractHash(original.input));
  expect(ontology.readOntologyDocument(uid).receipts[candidate.ontologyHandoff!.commandId].changedIds).toContain('manual-original-rule');
  return { candidate, provenance, journal, original, decision: decision! };
}
async function legacyOriginal() {
  const ontology = await seedModule();
  const formation = await import('../../../../src/main/features/recall/ontology-formation');
  const plan = formation.parseOntologyFormationProposal(ontology.readOntologyDocument(uid), 'temporary-legacy', {
    reason: 'Synthetic historical independent owner-management record', evidence: ['m1'],
    actions: [create('legacy-original-rule', record)],
  }, body, undefined, 'ontology')!;
  expect(plan.blockedReasons).toEqual([]);
  const candidate = await createNightlyCandidateFixture(uid, { rawStatement: true, proposalTarget: 'ontology',
    judgment: body, summary: '原nightly批准记录', value: '保留原助手范围', suggestedType: 'cognition',
    suggestedScope: 'personal', suggestedAction: 'create', risk: 'low', sourceRefs: [],
    captureKey: 'original-nightly-compatibility', scopePolicy: { agentIds: [assistantId] }, ontologyFormation: plan });
  const candidates = await import('../../../../src/main/features/recall/candidate-service');
  const approved = await candidates.confirmRecallOntologyCandidate(uid, candidate.id, { actor: 'user' });
  const proof = await import('../../../../src/main/features/cognition/human-instruction-provenance');
  await expect(proof.verifyCandidateFormationForCommittedRead(uid, approved.candidate)).resolves.toBeUndefined();
  expect(approved.candidate.captureProvenance!.pipeline).toBe('nightly_conversation');
  expect(approved.candidate.captureProvenance!.sourceOrigin).toBeUndefined();
  const store = await import('../../../../src/main/features/recall/store');
  const capture = await store.readRecallJsonRecord(uid, 'captures', approved.candidate.captureProvenance!.captureId);
  expect(capture!.executionPolicy).toBe('nightly'); expect(capture!.sourceOrigin).toBeUndefined();
  return { candidate: approved.candidate, capture: capture!, store, proof };
}
async function agentRead(recordId: string) {
  const factory = await import('../../../../src/main/model/core-agent/ontology-tools');
  return factory.createOntologyTools({ userId: uid, context: { agentId: assistantId } })[0].execute({ recordId });
}

describe('original manual and historical agentIds compatibility', () => {
  it('preserves manual personal management after the original human source and complete approved contract verify', async () => {
    await manualOriginal();
    const owner = await (await import('../../../../src/main/features/cognition/ontology/inventory'))
      .readOntologyManagementRecord(uid, 'manual-original-rule');
    expect(JSON.stringify(owner.content)).toContain(body);
    const result = await agentRead('manual-original-rule');
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain(body);
  });
  it('does not accept a forged manual route after the original approved scope contract is changed', async () => {
    const f = await manualOriginal();
    const changed = structuredClone(f.original);
    changed.input.scopePolicy = { agentIds: ['different-assistant'] };
    await f.journal.writeReviewDecision(uid, { targetRef: f.decision.target_ref, decisionId: f.decision.decision_id,
      decisionType: 'accept', decision: f.decision.decision, actor: 'user', antecedentRef: f.decision.antecedent_ref,
      sourceSignalRef: f.decision.source_signal_ref, scope: f.decision.scope, modifiedContent: JSON.stringify(changed) });
    await expect(f.provenance.verifyHumanInstructionCandidate(uid, f.candidate, { committed: true })).rejects.toThrow();
    const result = await agentRead('manual-original-rule');
    expect(result.isError).toBe(true); expect(result.content).not.toContain(body);
  });
  it('exposes the legacy preservation gap after the original nightly source and actual approval committed an agent-restricted record', async () => {
    await legacyOriginal();
    // This executed approval establishes the regression's precondition. Its
    // judgment-only decision does not magically supply runtime evidence of the
    // original scope; retain this as an explicit compatibility gap until the
    // original owner can distinguish legacy from stripped new provenance.
    const result = await agentRead('legacy-original-rule');
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain(body);
  });
  it('does not infer legacy from candidate absence when the original capture owner now contradicts its pipeline', async () => {
    const f = await legacyOriginal();
    await f.store.updateRecallJsonRecord(uid, 'captures', f.capture.id, raw => ({ ...raw!, executionPolicy: 'turn',
      sourceOrigin: { version: 1, kind: 'conversation_turn', assistantId, workspaceId: null,
        conversationId: f.capture.conversationId, runId: 'synthetic-new-run', turnId: 'synthetic-new-turn', terminalMessageId: 'synthetic-terminal' } }));
    // Negative source-tamper fixture only: no forged turn was ever admitted.
    await expect(f.proof.verifyCandidateFormationForCommittedRead(uid, f.candidate)).rejects.toThrow();
    const result = await agentRead('legacy-original-rule');
    expect(result.isError).toBe(true); expect(result.content).not.toContain(body);
  });
});


describe('compatibility approval cannot authorize a different canonical record', () => {
  it.each(['manual', 'nightly'] as const)('keeps original handoff membership before the %s management compatibility return', async branch => {
    const f = branch === 'manual' ? await manualOriginal() : await legacyOriginal();
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    const doc = ontology.readOntologyDocument(uid);
    const originalIds = [...f.candidate.ontologyHandoff!.recordIds];
    const borrowedId = 'borrowed-canonical-record';
    // Real canonical create with an adversarial source reference. This new
    // record is not a member of the original approval's changed-ID unit.
    await ontology.commitOntologyCommand(uid, { commandId: 'borrow-old-approval', expectedRevision: doc.revision,
      actions: [{ ...create(borrowedId, { ...record, name: 'Copied source reference', requirement: 'BORROWED_BODY_MUST_NOT_ESCAPE' }),
        sourceRefs: [{ kind: 'candidate', id: f.candidate.id }] }] });
    const current = ontology.readOntologyDocument(uid);
    expect(current.records[borrowedId].source.refs).toContainEqual({ kind: 'candidate', id: f.candidate.id });
    expect(originalIds).not.toContain(borrowedId);
    expect(current.receipts[f.candidate.ontologyHandoff!.commandId].changedIds).toEqual(originalIds);
    const result = await agentRead(borrowedId);
    expect(result.isError).toBe(true);
    expect(result.content).not.toContain('BORROWED_BODY_MUST_NOT_ESCAPE');
    const inventory = await (await import('../../../../src/main/model/core-agent/ontology-tools'))
      .createOntologyTools({ userId: uid, context: { agentId: assistantId } })[0].execute({ kind: 'rule' });
    expect(inventory.content).not.toContain(borrowedId);
    expect(inventory.content).not.toContain('BORROWED_BODY_MUST_NOT_ESCAPE');
  });
});


describe('restricted original approval survives candidate metadata double loss', () => {
  it.each(['by-id', 'inventory'] as const)('does not infer unrestricted legacy for another assistant via %s after proof and policy disappear', async readPath => {
    // Reuse the real original nightly approval fixture. Its restricted scope
    // alias, capture owner, decision and handoff remain byte-for-byte intact.
    // This covers the shared early-exemption bug; it is not a claim that the
    // new ordinary-turn producer/approval pipeline was exercised here.
    const f = await legacyOriginal();
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    const kernel = await import('../../../../src/main/features/cognition_kernel/store');
    const candidates = await import('../../../../src/main/features/recall/candidate-service');
    const journal = await import('../../../../src/main/features/cognition/review-decision');
    const aliasesBefore = structuredClone(kernel.loadCognitionStoreSync(uid).compatibility!.assetAliases!);
    const originalAlias = Object.values(aliasesBefore).find(alias => alias.candidateId === f.candidate.id);
    expect(originalAlias).toMatchObject({ candidateId: f.candidate.id, reviewDecisionId: f.candidate.reviewDecisionId,
      scopePolicy: { agentIds: [assistantId] } });
    const handoffBefore = structuredClone(f.candidate.ontologyHandoff!);
    const receiptBefore = structuredClone(ontology.readOntologyDocument(uid).receipts[handoffBefore.commandId]);
    const decisionBefore = await journal.readReviewDecision(uid, `recall_candidate:${f.candidate.id}`, f.candidate.reviewDecisionId!);
    await f.store.updateRecallJsonRecord(uid, 'candidates', f.candidate.id, raw => {
      const { captureProvenance: _proof, scopePolicy: _policy, ...remaining } = raw!;
      return remaining;
    });
    // Establish that the current decoder accepts the loss, while the original
    // committed verifier itself already has the correct fail-closed behavior.
    const decoded = await candidates.readRecallCandidate(uid, f.candidate.id);
    expect(decoded.captureProvenance).toBeUndefined(); expect(decoded.scopePolicy).toBeUndefined();
    await expect(f.proof.verifyCandidateFormationForCommittedRead(uid, decoded)).rejects.toThrow();
    expect(decoded.ontologyHandoff).toEqual(handoffBefore);
    expect(ontology.readOntologyDocument(uid).receipts[handoffBefore.commandId]).toEqual(receiptBefore);
    expect(await journal.readReviewDecision(uid, `recall_candidate:${f.candidate.id}`, f.candidate.reviewDecisionId!)).toEqual(decisionBefore);
    expect(kernel.loadCognitionStoreSync(uid).compatibility!.assetAliases).toEqual(aliasesBefore);
    expect(await f.store.readRecallJsonRecord(uid, 'captures', f.capture.id)).toEqual(f.capture);
    const factory = await import('../../../../src/main/model/core-agent/ontology-tools');
    const tool = factory.createOntologyTools({ userId: uid, context: { agentId: 'another-assistant' } })[0];
    const result = await tool.execute(readPath === 'by-id' ? { recordId: 'legacy-original-rule' } : { kind: 'rule' });
    if (readPath === 'by-id') expect(result.isError).toBe(true);
    expect(result.content).not.toContain(body);
    if (readPath === 'inventory') expect(result.content).not.toContain('legacy-original-rule');
  });
});
