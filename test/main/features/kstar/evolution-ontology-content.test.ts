import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmp: string;
let previous: string | undefined;
const UID = 'user-evolution-ontology';
const MODULE_ID = 'mod-evolution';

beforeEach(() => {
  vi.resetModules();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-kstar-evolution-ontology-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function seedModule() {
  const bridge = await import('../../../../src/main/features/cognition_bridge');
  const ontology = await import('../../../../src/main/features/cognition/ontology/service');
  await bridge.replaceCognitionSources(UID, {
    mode: 'unified', revision: 1,
    records: { 'ability-assets': {}, candidates: {} },
    po: { groups: [], trash: [] },
    pendingProjection: false,
    migratedAt: new Date().toISOString(),
  });
  await ontology.commitOntologyCommand(UID, {
    commandId: 'seed-evolution-module',
    expectedRevision: 0,
    actions: [{
      intent: 'create',
      recordId: MODULE_ID,
      sourceLabel: 'evolution fixture',
      record: { kind: 'module', name: 'Evolution', description: 'KSTAR evolution test module', scope: { kind: 'personal' }, access: 'task' },
    }],
  });
  return ontology.readOntologyDocument(UID);
}

async function seedReview() {
  const requirements = await import('../../../../src/main/features/kstar/requirement-store');
  const episodes = await import('../../../../src/main/features/kstar/episode-store');
  const reviews = await import('../../../../src/main/features/kstar/review-service');
  const task = requirements.createKstarTaskRecord(UID, { conversationId: 'gconv-evolution', title: 'Evolution task' });
  const requirement = requirements.createKstarRequirementRecord(UID, {
    taskId: task.id, conversationId: 'gconv-evolution', userMessageIds: ['msg-evolution'],
    title: 'Evolution requirement', goalText: 'Deliver a verified report.',
  });
  const episodeId = 'kse-evolution-1';
  const episode = await episodes.writeKstarEpisode(UID, {
    schemaVersion: 1, ownerId: UID, id: episodeId, sessionId: 'gconv-evolution',
    taskId: task.id, requirementId: requirement.id, projectionId: 'proj-evolution', forecastId: 'fc-evolution',
    k: { memoryRefs: [], contextRefs: [], abilityAssetRefs: [] }, s: {},
    t: { userGoal: requirement.goalText, constraints: [] },
    a: { toolCalls: [{ name: 'write_file', status: 'ok' }], agentActions: [] },
    r: { status: 'completed', finalText: 'Report delivered.', producedFiles: ['report.md'] },
    evidenceRefs: [{ kind: 'execution', id: 'run-evolution' }],
    createdAt: '2026-11-12T00:00:00.000Z', updatedAt: '2026-11-12T00:01:00.000Z',
  });
  const initial = reviews.createInitialKstarReview(episode);
  const review = await reviews.saveKstarReviewRecord(UID, {
    ...initial,
    outcome: 'worse_than_expected', attribution: 'rule_gap',
    reason: 'The report missed the verification section.', confidence: 0.9,
    reviewState: 'confirmed', reviewStatus: 'confirmed',
    lesson: 'Always include the verification section before delivery.',
  });
  await requirements.replaceKstarRequirement(UID, {
    ...requirement, status: 'closed', episodeIds: [episodeId],
    projectionId: 'proj-evolution', forecastId: 'fc-evolution',
    closedAt: '2026-11-12T00:02:00.000Z',
  });
  return { requirement, episode, review };
}

function ruleProposal(reviewId: string, episodeId: string) {
  return {
    reason: 'The KSTAR review found a missing verification step.',
    evidence: [`kstar-review:${reviewId}`, `kstar-episode:${episodeId}`],
    actions: [{
      intent: 'create', recordId: 'rule-kstar-verify', sourceLabel: 'KSTAR review lesson',
      record: {
        kind: 'rule', moduleId: MODULE_ID, name: 'Include verification',
        requirement: 'Always include the verification section before delivery.',
        strength: 'default', condition: null, effect: { kind: 'note' }, exception: '',
      },
    }],
    refs: [{ moduleId: MODULE_ID, recordId: 'rule-kstar-verify', versionPolicy: 'current' }],
    identityEvidence: [],
  };
}

describe('KSTAR ontology evolution', () => {
  it('auto-applies a content rule and records the receipt on the card', async () => {
    await seedModule();
    const { requirement, episode, review } = await seedReview();
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    await cards.notifyRequirementSettled(UID, requirement.id, 'requirement_closed');

    const card = await evaluate.runKstarEvolutionForRequirement(UID, requirement.id, {
      trigger: 'manual',
      runModel: async () => JSON.stringify(ruleProposal(review.id, episode.id)),
    });

    expect(card?.status).toBe('applied');
    expect(card?.targets[0]).toMatchObject({ kind: 'ontology', box: 'content', status: 'applied', autoApply: true });
    const doc = ontology.readOntologyDocument(UID);
    expect(doc.records['rule-kstar-verify']).toMatchObject({ kind: 'rule', status: 'active' });
    expect(doc.revision).toBeGreaterThan(1);
    const commandId = card?.targets[0]?.kind === 'ontology' ? card.targets[0].commandId : '';
    expect(doc.receipts[commandId]).toBeTruthy();
  });

  it('keeps a structural plan pending for exactly one human confirmation', async () => {
    await seedModule();
    const { requirement, episode, review } = await seedReview();
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const candidates = await import('../../../../src/main/features/recall/candidate-service');
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    await cards.notifyRequirementSettled(UID, requirement.id, 'requirement_closed');

    const proposal = {
      ...ruleProposal(review.id, episode.id),
      actions: [{
        intent: 'create', recordId: 'mod-kstar-new', sourceLabel: 'KSTAR review structural need',
        record: { kind: 'module', name: 'KSTAR module', description: 'Requires review', scope: { kind: 'personal' }, access: 'task' },
      }],
      refs: [{ moduleId: 'mod-kstar-new', recordId: 'mod-kstar-new', versionPolicy: 'current' }],
    };
    const card = await evaluate.runKstarEvolutionForRequirement(UID, requirement.id, {
      trigger: 'manual',
      runModel: async () => JSON.stringify(proposal),
    });

    expect(card?.status).toBe('awaiting_confirmation');
    expect(card?.targets[0]).toMatchObject({ kind: 'ontology', box: 'structural', status: 'awaiting_confirmation', autoApply: false });
    const candidateId = card?.targets[0] && 'candidateId' in card.targets[0] ? card.targets[0].candidateId : '';
    const candidate = await candidates.readRecallCandidate(UID, candidateId);
    expect(candidate.status).toBe('pending_review');
    expect(ontology.readOntologyDocument(UID).records['mod-kstar-new']).toBeUndefined();

    await candidates.confirmRecallOntologyCandidate(UID, candidateId);
    const reconciled = await evaluate.runKstarEvolutionForRequirement(UID, requirement.id, { trigger: 'manual' });
    expect(reconciled?.status).toBe('applied');
    expect(reconciled?.targets[0]).toMatchObject({ status: 'applied' });
    expect(ontology.readOntologyDocument(UID).records['mod-kstar-new']).toMatchObject({ kind: 'module', status: 'active' });

    await candidates.confirmRecallOntologyCandidate(UID, candidateId);
    const again = await evaluate.runKstarEvolutionForRequirement(UID, requirement.id, { trigger: 'manual' });
    expect(again?.status).toBe('applied');
    expect(again?.targets).toHaveLength(1);
  });

  it('writes nothing when the model declines', async () => {
    await seedModule();
    const { requirement } = await seedReview();
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    const before = ontology.readOntologyDocument(UID);
    await cards.notifyRequirementSettled(UID, requirement.id, 'requirement_closed');

    const card = await evaluate.runKstarEvolutionForRequirement(UID, requirement.id, {
      trigger: 'manual',
      runModel: async () => JSON.stringify({ skip: true }),
    });

    expect(card?.status).toBe('no_change');
    expect(ontology.readOntologyDocument(UID).revision).toBe(before.revision);
  });
});
