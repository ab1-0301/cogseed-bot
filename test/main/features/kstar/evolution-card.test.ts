import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmp: string;
let previous: string | undefined;
const UID = 'user-evolution-card';

beforeEach(() => {
  vi.resetModules();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-kstar-evolution-card-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function seed() {
  const requirements = await import('../../../../src/main/features/kstar/requirement-store');
  const episodes = await import('../../../../src/main/features/kstar/episode-store');
  const reviews = await import('../../../../src/main/features/kstar/review-service');
  const task = requirements.createKstarTaskRecord(UID, { conversationId: 'gconv-card', title: 'Evolution card task' });
  const requirement = requirements.createKstarRequirementRecord(UID, {
    taskId: task.id, conversationId: 'gconv-card', userMessageIds: ['msg-card'],
    title: 'Evolution card requirement', goalText: 'Fix the login bug and make tests pass.',
  });
  const episodeId = 'kse-card-1';
  await episodes.writeKstarEpisode(UID, {
    schemaVersion: 1, ownerId: UID, id: episodeId, sessionId: 'gconv-card',
    taskRunId: 'run-card', requirementId: requirement.id, projectionId: 'proj-card', forecastId: 'fc-card',
    k: { memoryRefs: [], contextRefs: [], abilityAssetRefs: [] }, s: {},
    t: { userGoal: requirement.goalText, constraints: [] },
    a: { toolCalls: [{ name: 'write_file', status: 'ok' }], agentActions: [] },
    r: { status: 'completed', finalText: 'Fixed.', producedFiles: ['auth.ts'] },
    evidenceRefs: [{ kind: 'execution', id: 'run-card' }],
    createdAt: '2026-11-12T00:00:00.000Z', updatedAt: '2026-11-12T00:01:00.000Z',
  });
  const initial = reviews.createInitialKstarReview(await episodes.readKstarEpisode(UID, episodeId) as never);
  const review = await reviews.saveKstarReviewRecord(UID, {
    ...initial,
    outcome: 'worse_than_expected',
    attribution: 'skill_gap',
    reason: 'The skill lacked a rollback step.',
    confidence: 0.8,
    reviewState: 'confirmed',
    reviewStatus: 'confirmed',
    lesson: 'Add a rollback step before closing the task.',
  });
  await requirements.replaceKstarRequirement(UID, {
    ...requirement,
    status: 'closed',
    episodeIds: [episodeId],
    projectionId: 'proj-card',
    forecastId: 'fc-card',
    closedAt: '2026-11-12T00:02:00.000Z',
  });
  return { requirementId: requirement.id, episodeId, review };
}

describe('KSTAR evolution card', () => {
  it('creates one idempotent card after requirement closure and records review evidence', async () => {
    const { requirementId, episodeId, review } = await seed();
    const cards = await import('../../../../src/main/features/kstar/evolution-card');

    const first = await cards.notifyRequirementSettled(UID, requirementId, 'requirement_closed');
    const second = await cards.notifyRequirementSettled(UID, requirementId, 'requirement_closed');

    expect(first?.id).toBe(`kev-${requirementId}`);
    expect(first?.status).toBe('collecting');
    expect(first?.reviewIds).toEqual([review.id]);
    expect(first?.evidence.episodeIds).toEqual([episodeId]);
    expect(first?.attempts).toEqual([]);
    expect(second?.fingerprint).toBe(first?.fingerprint);
    const listed = await cards.listEvolutionCards(UID);
    expect(listed).toHaveLength(1);
  });

  it('verifies a KSTAR formation candidate against card, episode and review', async () => {
    const { requirementId, episodeId, review } = await seed();
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const provenance = await import('../../../../src/main/features/recall/kstar-formation-provenance');
    const card = await cards.notifyRequirementSettled(UID, requirementId, 'requirement_closed');
    expect(card).not.toBeNull();

    const candidate = {
      proposalTarget: 'ontology' as const,
      suggestedType: 'rule' as const,
      ontologyFormation: {},
      learningProvenance: { episodeId, projectionId: 'proj-card', ruleRefs: [], attribution: 'rule_gap' as const },
      kstarProvenance: {
        schemaVersion: 1 as const,
        cardId: card!.id,
        requirementId,
        episodeIds: [episodeId],
        reviewIds: [review.id],
        attempt: 1,
        target: 'ontology' as const,
        createdAt: '2026-11-12T00:03:00.000Z',
      },
    };

    await expect(provenance.verifyKstarFormationCandidate(UID, candidate as never)).resolves.toMatchObject({
      cardId: card!.id, requirementId, episodeIds: [episodeId], reviewIds: [review.id],
    });
    await expect(provenance.verifyKstarFormationCandidate(UID, {
      ...candidate,
      kstarProvenance: { ...candidate.kstarProvenance, cardId: 'kev-other' },
    } as never)).rejects.toThrow('card identity mismatch');
    await expect(provenance.verifyKstarFormationCandidate(UID, {
      ...candidate,
      kstarProvenance: { ...candidate.kstarProvenance, episodeIds: ['kse-other'] },
    } as never)).rejects.toThrow('episode mismatch');
    await expect(provenance.verifyKstarFormationCandidate(UID, {
      ...candidate,
      kstarProvenance: { ...candidate.kstarProvenance, target: 'skill' },
    } as never)).rejects.toThrow('target mismatch');
  });
});
