import { beforeEach, describe, expect, it, vi } from 'vitest';

// Keep the real admission, query, inventory, ref resolver and Agent tool paths.
// Replace only persistent owner/provenance boundaries; no user store or model.
const fixture = vi.hoisted(() => ({ doc: null as any, candidate: null as any, decision: null as any,
  sourceEnabled: true, invalidProof: false, aliases: {} as Record<string, unknown> }));
vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/i18n', () => ({ t: (key: string) => key }));
vi.mock('../../../../src/main/features/cognition/ontology/service', () => ({
  readOntologyDocument: () => fixture.doc, readOntologyView: async () => fixture.doc,
}));
vi.mock('../../../../src/main/features/cognition/ontology/legacy-view', () => ({
  readOntologyManagementView: async () => ({ ontology: fixture.doc, legacyFullText: new Map() }),
}));
vi.mock('../../../../src/main/features/recall/candidate-service', () => ({
  readRecallCandidate: async (_uid: string, id: string) => {
    if (id !== fixture.candidate?.id) throw new Error('candidate unavailable');
    return fixture.candidate;
  },
}));
vi.mock('../../../../src/main/features/cognition/human-instruction-provenance', () => ({
  verifyCandidateFormationForCommittedRead: async () => { if (fixture.invalidProof) throw new Error('proof revoked'); },
}));
vi.mock('../../../../src/main/features/cognition/review-decision', () => ({ readReviewDecision: async () => fixture.decision }));
vi.mock('../../../../src/main/features/recall/source-control', () => ({
  isCognitionSourceEnabled: async () => fixture.sourceEnabled,
  cognitionSourceControlSnapshot: () => String(fixture.sourceEnabled),
}));
vi.mock('../../../../src/main/features/recall/asset-source-availability', () => ({ createAssetSourceAvailability: () => async () => true }));
vi.mock('../../../../src/main/features/cognition_bridge', () => ({ cognitionCompatibility: () => ({ revision: 1 }) }));
vi.mock('../../../../src/main/features/cognition_kernel/store', () => ({ loadCognitionStoreSync: () => ({ objects: {}, compatibility: { assetAliases: fixture.aliases } }) }));
vi.mock('../../../../src/main/features/cognition/object-compat', () => ({
  legacyAssetAliasFor: (_store: unknown, id: string) => fixture.aliases[id],
  legacyAssetAliasToAssetRecord: () => undefined, objectToAssetRecord: () => undefined,
}));
vi.mock('../../../../src/main/features/cognition/knowledge-service', () => ({ readKnowledgeRecord: async () => { throw new Error('unexpected asset'); } }));
vi.mock('../../../../src/main/features/cognition/edit-service', () => ({ assertAssetManagementSources: async () => undefined }));
vi.mock('../../../../src/main/features/cognition/ontology/query-receipt', () => ({
  recordOntologyQueryReadReceipt: async () => undefined, recordOntologyQueryEmptyResult: async () => undefined,
}));
import { createOntologyTools } from '../../../../src/main/model/core-agent/ontology-tools';
import { runOntologyTaskQuery } from '../../../../src/main/features/cognition/ontology/task-query';
import { readTaskRuleDigest } from '../../../../src/main/features/cognition/ontology/task-rule-digest';
import { readOntologyManagementRecord, readOntologyInventory } from '../../../../src/main/features/cognition/ontology/inventory';

const userId = 'synthetic-private-reader';
const trusted = { agentId: 'assistant-a', workspaceId: 'space-a', resolvedWorkspaceId: 'space-a' };
const secret = 'PRIVATE_BODY_ONLY_ASSISTANT_A';
const base = { version: 1, status: 'active', access: 'task', createdAt: null, updatedAt: '2026-12-03T00:00:00.000Z', source: { kind: 'user', label: 'legacy approval' } };
function makeRule(id: string, moduleId: string, requirement: string, source = base.source as any) {
  return { ...base, id, kind: 'rule', moduleId, name: '排版规范', requirement, strength: 'required',
    condition: null, effect: { kind: 'note' }, exception: '', source };
}
function tool(context?: Record<string, string>) { return createOntologyTools({ userId, context })[0]; }
async function read(input: Record<string, unknown>, context?: Record<string, string>) {
  const result = await tool(context).execute(input);
  return { ...result, payload: JSON.parse(result.content) };
}
beforeEach(() => {
  fixture.sourceEnabled = true; fixture.invalidProof = false;
  const privateRule = makeRule('private-rule', 'space-module', secret,
    { kind: 'candidate', recordId: 'candidate-a', label: 'original candidate' });
  const records = [
    { ...base, id: 'space-module', kind: 'module', name: '来源空间', description: '', scope: { kind: 'workspace', id: 'space-a' } },
    { ...base, id: 'legacy-module', kind: 'module', name: '历史个人', description: '', scope: { kind: 'personal' } },
    privateRule, makeRule('legacy-rule', 'legacy-module', 'LEGACY_APPROVED_BODY'),
  ];
  fixture.doc = { schemaVersion: 1, ownerId: userId, revision: 1, records: Object.fromEntries(records.map(r => [r.id, r])),
    receipts: { 'original-command': { commandId: 'original-command', requestHash: 'synthetic', revision: 1,
      changedIds: ['private-rule'], recordedAt: '2026-12-03T00:00:00.000Z' } },
    history: [{ commandId: 'original-command', revision: 1, recordedAt: '2026-12-03T00:00:00.000Z', intent: 'create', after: structuredClone(privateRule) }] };
  fixture.candidate = { id: 'candidate-a', ownerId: userId, status: 'integrated', proposalTarget: 'ontology',
    scopePolicy: { agentIds: ['assistant-a'], workspaceIds: ['space-a'] },
    captureProvenance: { pipeline: 'conversation_turn', sourceOrigin: { version: 1, kind: 'conversation_turn',
      assistantId: 'assistant-a', workspaceId: 'space-a', conversationId: 'origin-conversation',
      runId: 'origin-run', turnId: 'origin-turn', terminalMessageId: 'origin-terminal' } },
    sourceRefs: [{ kind: 'conversation', subtype: 'message', taxonomyVersion: 2, id: 'synthetic-message' }], evidenceRefs: [],
    reviewDecisionId: 'original-decision', ontologyHandoff: { status: 'integrated', commandId: 'original-command',
      ontologyRevision: 1, recordIds: ['private-rule'], moduleIds: ['space-module'] } };
  fixture.decision = { decision_id: 'original-decision', target_ref: 'recall_candidate:candidate-a',
    antecedent_ref: 'candidate-a', decision_type: 'modify', decision: 'integrate_to_ontology', actor: 'user' };
  fixture.aliases = { 'retired-private-alias': { recordId: 'private-rule' } };
});

describe('actual ontology Agent read paths preserve assistant ACL', () => {
  it('returns an admitted rule through actual topic query and digest only to the source assistant and space', async () => {
    const result = await runOntologyTaskQuery({ userId, context: trusted, query: '排版', at: '2026-12-03' });
    expect(result.rules.map(r => r.source.recordId)).toContain('private-rule');
    const digest = await readTaskRuleDigest(userId, { goal: '排版规范', at: '2026-12-03', context: trusted });
    expect(JSON.stringify(digest)).toContain(secret);
    for (const context of [{ workspaceId: 'space-a' }, { agentId: 'assistant-b', workspaceId: 'space-a' }, { agentId: 'assistant-a', workspaceId: 'space-b' }]) {
      expect(JSON.stringify((await read({ query: '排版' }, context)).payload)).not.toContain(secret);
      expect(JSON.stringify(await readTaskRuleDigest(userId, { goal: '排版规范', at: '2026-12-03', context }))).not.toContain(secret);
    }
  });
  it.each(['private-rule', 'space-module/private-rule', 'retired-private-alias'])('blocks exact, scoped and retired alias reads without the source assistant: %s', async recordId => {
    const result = await read({ recordId }, { agentId: 'assistant-b', workspaceId: 'space-a' });
    expect(result.isError).toBe(true);
    expect(result.content).not.toContain(secret);
    const allowed = await read({ recordId }, trusted);
    expect(allowed.isError).not.toBe(true);
    expect(allowed.content).toContain(secret);
  });
  it('denies record reads with missing agent context or the wrong source space while preserving legacy reads', async () => {
    for (const context of [undefined, { workspaceId: 'space-a' }, { agentId: 'assistant-a', workspaceId: 'space-b' }]) {
      const result = await read({ recordId: 'private-rule' }, context);
      expect(result.isError).toBe(true);
      expect(result.content).not.toContain(secret);
      expect((await read({ recordId: 'legacy-rule' }, context)).content).toContain('LEGACY_APPROVED_BODY');
    }
  });
  it('filters Agent inventory before counting and paginating while owner management keeps both records', async () => {
    const other = await read({ limit: 1, kind: 'rule' }, { agentId: 'assistant-b', workspaceId: 'space-a' });
    expect(other.content).not.toContain('private-rule');
    expect(other.payload.counts.total).toBe(1);
    expect(other.payload.page.nextCursor).toBeNull();
    const missing = await read({ kind: 'rule' });
    expect(missing.content).not.toContain(secret);
    expect(JSON.stringify(await readOntologyInventory(userId, { kind: 'rule' }))).toContain(secret);
    expect((await readOntologyManagementRecord(userId, 'private-rule')).content).toMatchObject({ record: { id: 'private-rule' } });
  });
  it('rechecks assistant identity on every content chunk, including a cursor issued to the source assistant', async () => {
    fixture.doc.records['private-rule'].requirement = secret + '格式正文'.repeat(1500);
    const first = await read({ recordId: 'private-rule', contentCursor: 0 }, trusted);
    expect(first.isError).not.toBe(true);
    expect(first.payload.nextContentCursor).toEqual(expect.any(String));
    const other = await read({ recordId: 'private-rule', contentCursor: first.payload.nextContentCursor }, { agentId: 'assistant-b', workspaceId: 'space-a' });
    expect(other.isError).toBe(true);
    expect(other.payload).not.toHaveProperty('contentRange');
    fixture.sourceEnabled = false;
    expect((await read({ recordId: 'private-rule', contentCursor: first.payload.nextContentCursor }, trusted)).isError).toBe(true);
  });
  it.each(['owner', 'decision', 'status', 'handoff', 'provenance', 'source'])('rejects a private record when its original %s authority is unavailable', async boundary => {
    if (boundary === 'owner') fixture.candidate.ownerId = 'foreign-owner';
    if (boundary === 'decision') fixture.decision = undefined;
    if (boundary === 'status') fixture.candidate.status = 'rejected';
    if (boundary === 'handoff') fixture.candidate.ontologyHandoff = undefined;
    if (boundary === 'provenance') fixture.invalidProof = true;
    if (boundary === 'source') fixture.sourceEnabled = false;
    const result = await read({ recordId: 'private-rule' }, trusted);
    expect(result.isError).toBe(true);
    expect(result.content).not.toContain(secret);
  });
  it('inherits a private module source restriction in the actual digest path', async () => {
    const module = fixture.doc.records['space-module'];
    module.source = { kind: 'candidate', recordId: 'candidate-a', label: 'original candidate' };
    fixture.candidate.ontologyHandoff.recordIds.push(module.id);
    fixture.doc.receipts['original-command'].changedIds.push(module.id);
    fixture.doc.history.push({ commandId: 'original-command', revision: 1, recordedAt: '2026-12-03T00:00:00.000Z',
      intent: 'create', after: structuredClone(module) });
    fixture.doc.records['private-rule'].source = { kind: 'user', label: 'child within private module' };
    const result = await readTaskRuleDigest(userId, { goal: '排版规范', at: '2026-12-03',
      context: { agentId: 'assistant-b', workspaceId: 'space-a' } });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it('rejects a forged record borrowing a valid candidate link outside the original handoff', async () => {
    fixture.doc.records['forged-rule'] = makeRule('forged-rule', 'space-module', 'FORGED_PRIVATE_BODY',
      { kind: 'candidate', recordId: 'candidate-a', label: 'forged link' });
    const topic = await read({ query: '排版' }, trusted);
    expect(topic.content).not.toContain('FORGED_PRIVATE_BODY');
    expect((await read({ recordId: 'forged-rule' }, trusted)).isError).toBe(true);
  });
});

// Next batch only: synthetic source/approval fixtures exercise the real read
// APIs; original capture/approval integration is a separate temp-store case.
describe('sourceOrigin default-space and strict-legacy', () => {
  const turnOrigin = () => ({ version: 1, kind: 'conversation_turn', assistantId: 'assistant-a', workspaceId: 'space-a',
    conversationId: 'origin-conversation', runId: 'origin-run', turnId: 'origin-turn', terminalMessageId: 'origin-terminal' });
  beforeEach(() => {
    fixture.candidate.captureProvenance = { pipeline: 'conversation_turn', sourceOrigin: turnOrigin() };
  });
  async function expectPrivateDenied(context: Record<string, unknown>) {
    const exact = await read({ recordId: 'private-rule' }, context as any);
    expect(exact.isError).toBe(true);
    expect(exact.content).not.toContain(secret);
    expect((await read({ query: '排版' }, context as any)).content).not.toContain(secret);
    expect((await read({ kind: 'rule' }, context as any)).content).not.toContain(secret);
    expect(JSON.stringify(await readTaskRuleDigest(userId, { goal: '排版规范', at: '2026-12-03', context: context as any }))).not.toContain(secret);
    const { selectSourceAdmittedRulePointers } = await import('../../../../src/main/features/cognition/ontology/rule-pointers');
    const pointers = await selectSourceAdmittedRulePointers(userId, '排版规范', context as any);
    expect([...pointers.pointers, ...pointers.semanticPointers].map(pointer => pointer.recordId)).not.toContain('private-rule');
  }
  it('does not treat missing origin on an assistant-restricted approved record as unrestricted legacy', async () => {
    delete fixture.candidate.captureProvenance.sourceOrigin;
    await expectPrivateDenied({ ...trusted, resolvedWorkspaceId: 'space-a' });
  });
  it.each(['malformed', 'wrong-branch', 'assistant-policy', 'space-policy', 'dropped-policy'] as const)
    ('does not downgrade a new private origin after %s damage', async damage => {
      if (damage === 'malformed') delete fixture.candidate.captureProvenance.sourceOrigin.workspaceId;
      if (damage === 'wrong-branch') fixture.candidate.captureProvenance.sourceOrigin = {
        version: 1, kind: 'task', assistantId: 'assistant-a', workspaceId: 'space-a', conversationId: 'origin-conversation',
        taskId: 'origin-task', requirementId: 'origin-requirement', episodeIds: ['origin-episode'],
      };
      if (damage === 'assistant-policy') fixture.candidate.captureProvenance.sourceOrigin.assistantId = 'assistant-b';
      if (damage === 'space-policy') fixture.candidate.captureProvenance.sourceOrigin.workspaceId = 'space-b';
      if (damage === 'dropped-policy') delete fixture.candidate.scopePolicy;
      await expectPrivateDenied({ ...trusted, resolvedWorkspaceId: 'space-a' });
    });
  function defaultSpaceOrigin() {
    fixture.candidate.captureProvenance.sourceOrigin.workspaceId = null;
    fixture.candidate.scopePolicy = { agentIds: ['assistant-a'] };
    fixture.doc.records['space-module'].scope = { kind: 'personal' };
  }
  it.each([
    { agentId: 'assistant-a' },
    { agentId: 'assistant-a', workspaceId: undefined },
    { agentId: 'assistant-a', workspaceId: 'space-b', resolvedWorkspaceId: 'space-b' },
    { agentId: 'assistant-a', workspaceId: 'space-b', resolvedWorkspaceId: null },
  ])('denies no-space private knowledge unless the host confirmed default space: %j', async context => {
    defaultSpaceOrigin();
    await expectPrivateDenied(context);
  });
  it('admits no-space private knowledge only to its assistant in a host-confirmed default space', async () => {
    defaultSpaceOrigin();
    const context = { agentId: 'assistant-a', resolvedWorkspaceId: null };
    const result = await read({ recordId: 'private-rule' }, context as any);
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain(secret);
    await expectPrivateDenied({ agentId: 'assistant-b', resolvedWorkspaceId: null });
  });
  it('rejects a space-scoped origin when resolved host scope contradicts the legacy workspace field', async () => {
    await expectPrivateDenied({ ...trusted, resolvedWorkspaceId: null });
  });
  it('preserves only truly legacy approved records with absent origin and no prior assistant restriction', async () => {
    delete fixture.candidate.captureProvenance.sourceOrigin;
    fixture.candidate.captureProvenance.pipeline = 'nightly_conversation';
    fixture.candidate.scopePolicy = { workspaceIds: ['space-a'] };
    const result = await read({ recordId: 'private-rule' }, { agentId: 'assistant-b', workspaceId: 'space-a' });
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain(secret);
  });
  it('applies the same no-space contract to the task source branch without treating task metadata as authority', async () => {
    defaultSpaceOrigin();
    delete fixture.candidate.captureProvenance;
    fixture.candidate.kstarProvenance = { taskOwnedDraft: true, requirementId: 'origin-requirement', episodeIds: ['origin-episode'],
      sourceOrigin: { version: 1, kind: 'task', assistantId: 'assistant-a', workspaceId: null, conversationId: 'origin-conversation',
        taskId: 'origin-task', requirementId: 'origin-requirement', episodeIds: ['origin-episode'] } };
    await expectPrivateDenied({ agentId: 'assistant-a' });
    expect((await read({ recordId: 'private-rule' }, { agentId: 'assistant-a', resolvedWorkspaceId: null } as any)).content).toContain(secret);
    fixture.invalidProof = true;
    await expectPrivateDenied({ agentId: 'assistant-a', resolvedWorkspaceId: null });
  });
});


describe('inventory unavailable admission coverage', () => {
  it('reports partial unknown coverage after candidate owner read failure without exposing filtered identity or body', async () => {
    // Real assessOntologyAgentReadSources invokes the candidate boundary, whose
    // read fails because that owner record is unavailable. No admission result
    // is mocked and no failed lookup is converted into an empty source list.
    fixture.candidate = undefined;
    const result = await read({ kind: 'rule' }, trusted);
    expect(result.isError).not.toBe(true);
    expect(result.payload.status).toBe('partial');
    expect(result.payload.coverage.totalKnown).toBe(false);
    expect(result.payload.counts.total).toBeNull();
    expect(result.payload.coverage.unavailableSourceCount).toBeGreaterThan(0);
    expect(result.content).not.toContain('private-rule');
    expect(result.content).not.toContain('candidate-a');
    expect(result.content).not.toContain(secret);
    expect(result.content).toContain('LEGACY_APPROVED_BODY');
  });
});
