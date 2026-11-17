import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let root: string;
let previousRoot: string | undefined;
const UID = 'user-review-queue';

beforeEach(() => {
  vi.resetModules();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-review-queue-'));
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
});

afterEach(() => {
  if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

async function seedReview(key: string, overrides: Record<string, unknown>, withRequirement = false) {
  const requirements = await import('../../../../src/main/features/kstar/requirement-store');
  const episodes = await import('../../../../src/main/features/kstar/episode-store');
  const reviews = await import('../../../../src/main/features/kstar/review-service');
  const episodeId = `kse-queue-${key}`;
  const task = requirements.createKstarTaskRecord(UID, { conversationId: `gconv-queue-${key}`, title: `Queue task ${key}` });
  const requirement = requirements.createKstarRequirementRecord(UID, {
    taskId: task.id, conversationId: `gconv-queue-${key}`, userMessageIds: [`msg-queue-${key}`],
    title: `Queue requirement ${key}`, goalText: `Deliver the ${key} queue artifact.`,
  });
  const episode = await episodes.writeKstarEpisode(UID, {
    schemaVersion: 1, ownerId: UID, id: episodeId, sessionId: `gconv-queue-${key}`,
    taskId: task.id, requirementId: requirement.id,
    k: { memoryRefs: [], contextRefs: [], abilityAssetRefs: [] }, s: {},
    t: { userGoal: requirement.goalText, constraints: [] },
    a: { toolCalls: [], agentActions: [] },
    r: { status: 'completed', finalText: 'Delivered.', producedFiles: [] },
    evidenceRefs: [{ kind: 'execution', id: `run-queue-${key}` }],
    createdAt: `2026-11-1${key.length % 8}T00:00:00.000Z`, updatedAt: `2026-11-1${key.length % 8}T00:01:00.000Z`,
  });
  const review = await reviews.saveKstarReviewRecord(UID, {
    ...reviews.createInitialKstarReview(episode),
    outcome: 'worse_than_expected', attribution: 'rule_gap', reason: `Reason ${key}.`, confidence: 0.8,
    lesson: `Lesson ${key}.`,
    ...overrides,
  } as Parameters<typeof reviews.saveKstarReviewRecord>[1], episode.evidenceRefs);
  if (withRequirement) await requirements.replaceKstarRequirement(UID, { ...requirement, episodeIds: [episodeId] });
  return { episode, review, requirement };
}

describe('pending kstar review queue', () => {
  it('lists only unsettled reviews, joins requirement titles, sorts newest first and pages', async () => {
    await seedReview('pending', { reviewState: 'inferred', reviewStatus: 'pending' }, true);
    await seedReview('pending-newer', { reviewState: 'needs_confirmation', reviewStatus: 'pending', updatedAt: '2026-11-20T00:00:00.000Z' });
    await seedReview('confirmed', { reviewState: 'confirmed', reviewStatus: 'confirmed' });
    await seedReview('rejected', { reviewState: 'inferred', reviewStatus: 'rejected' });
    await seedReview('unknown', { reviewState: 'unknown', reviewStatus: 'skipped' });
    await seedReview('no-lesson', { reviewState: 'inferred', reviewStatus: 'pending', attribution: 'unclear', lesson: '' });
    await seedReview('skill-target', { reviewState: 'inferred', reviewStatus: 'pending', attribution: 'skill_gap' });

    const { listPendingKstarReviews } = await import('../../../../src/main/features/kstar/kstar-review-queue');
    const page = await listPendingKstarReviews(UID, { limit: 1, offset: 0 });
    expect(page.total).toBe(2);
    expect(page.reviews).toHaveLength(1);
    expect(page.reviews[0].reviewId).toContain('pending-newer');
    expect(page.reviews[0]).not.toHaveProperty('evidenceRefs');

    const second = await listPendingKstarReviews(UID, { limit: 1, offset: 1 });
    expect(second.reviews[0].reviewId).toContain('kse-queue-pending');
    expect(second.reviews[0].title).toBe('Queue requirement pending');
    expect(second.reviews[0].goal).toContain('queue artifact');
  });

  it('skips degraded review files instead of failing the whole list', async () => {
    await seedReview('good', { reviewState: 'inferred', reviewStatus: 'pending' });
    const { kstarRoot } = await import('../../../../src/main/features/kstar/paths');
    const dir = path.join(kstarRoot(UID), 'reviews');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ksr-broken.json'), '{ not json');

    const { listPendingKstarReviews } = await import('../../../../src/main/features/kstar/kstar-review-queue');
    const page = await listPendingKstarReviews(UID);
    expect(page.total).toBe(1);
    expect(page.reviews[0].reviewId).toContain('kse-queue-good');
  });

  it('batch skip retires pending reviews and reports invalid ids', async () => {
    const first = await seedReview('skip-a', { reviewState: 'inferred', reviewStatus: 'pending' });
    const second = await seedReview('skip-b', { reviewState: 'inferred', reviewStatus: 'pending' });
    const reviews = await import('../../../../src/main/features/kstar/review-service');
    const { listPendingKstarReviews, skipPendingKstarReviews } = await import('../../../../src/main/features/kstar/kstar-review-queue');
    const result = await skipPendingKstarReviews(UID, [first.review.episodeId, second.review.episodeId, 'kse-missing']);
    expect(result.skipped).toBe(2);
    expect(result.failed).toEqual([{ episodeId: 'kse-missing', error: 'not_pending' }]);
    expect((await listPendingKstarReviews(UID)).total).toBe(0);
    expect(await reviews.readKstarReview(UID, first.review.episodeId))
      .toMatchObject({ reviewStatus: 'skipped', reviewState: 'unknown' });
  });
});
