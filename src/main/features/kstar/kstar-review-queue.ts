/**
 * Read model for reviews that still wait on the user's result-card confirmation
 * before they can steer ontology evolution.
 *
 * Reviews without a reusable lesson and without an evolution target stay out of
 * this queue: the nightly evaluator already treats them as no-change, so asking
 * the user to answer them would only manufacture busywork. Confirming one goes
 * through `kstar.review.confirm` (task-closure), which owns the durable
 * transition and the `kstar-reviews` refresh notice. Only display-safe fields
 * leave this module: source bindings, audits and skill pins stay stored.
 */
import { createLogger } from '../../logger';
import { listKstarJsonRecords } from './episode-store';
import { listKstarRequirements } from './requirement-store';
import { reviewEvolutionTarget } from './review-target';
import { readKstarReview } from './review-service';
import { confirmKstarReview } from './task-closure';
import type { KstarAttribution, KstarOutcome, KstarReviewInferenceMethod, KstarReviewRecord } from './types';

const log = createLogger('kstar.review-queue');

export interface PendingKstarReviewSummary {
  reviewId: string;
  episodeId: string;
  requirementId?: string;
  conversationId?: string;
  title: string;
  goal: string;
  outcome: KstarOutcome;
  attribution: KstarAttribution;
  confidence: number;
  inferenceMethod?: KstarReviewInferenceMethod;
  needsConfirmation: boolean;
  expectedResult?: string;
  actualResult?: string;
  reason: string;
  lesson?: string;
  createdAt: string;
  updatedAt: string;
}

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isSettledReview(review: {
  reviewStatus?: string;
  reviewState?: string;
}): boolean {
  return review.reviewStatus === 'confirmed' || review.reviewStatus === 'rejected'
    || review.reviewStatus === 'skipped' || review.reviewState === 'confirmed'
    || review.reviewState === 'unknown';
}

export async function listPendingKstarReviews(
  userId: string,
  options: { limit?: number; offset?: number } = {},
): Promise<{ reviews: PendingKstarReviewSummary[]; total: number }> {
  const limit = Number.isInteger(options.limit) && options.limit! > 0 ? options.limit! : 200;
  const offset = Number.isInteger(options.offset) && options.offset! > 0 ? options.offset! : 0;
  const [records, requirements] = await Promise.all([
    listKstarJsonRecords(userId, 'reviews'),
    listKstarRequirements(userId).catch((error) => {
      log.warn('kstar review queue requirement join failed', { userId, error: (error as Error).message });
      return [];
    }),
  ]);
  const requirementByEpisode = new Map<string, (typeof requirements)[number]>();
  for (const requirement of requirements) {
    for (const episodeId of requirement.episodeIds) requirementByEpisode.set(episodeId, requirement);
  }
  const pending: PendingKstarReviewSummary[] = [];
  for (const record of records) {
    const episodeId = record.id.startsWith('ksr-') ? record.id.slice('ksr-'.length) : '';
    if (!episodeId) continue;
    let review: KstarReviewRecord | null;
    try {
      review = await readKstarReview(userId, episodeId);
    } catch (error) {
      log.warn('skipping degraded kstar review', { userId, episodeId, error: (error as Error).message });
      continue;
    }
    if (!review || isSettledReview(review)) continue;
    if (reviewEvolutionTarget(review) !== 'ontology') continue;
    const joined = requirementByEpisode.get(review.episodeId);
    pending.push({
      reviewId: review.id,
      episodeId: review.episodeId,
      ...(joined?.id ? { requirementId: joined.id } : {}),
      ...(joined?.conversationId ? { conversationId: joined.conversationId } : {}),
      title: clip(joined?.title || joined?.goalText, 160),
      goal: clip(joined?.goalText, 280),
      outcome: review.outcome,
      attribution: review.attribution,
      confidence: review.confidence,
      ...(review.inferenceMethod ? { inferenceMethod: review.inferenceMethod } : {}),
      needsConfirmation: review.needsConfirmation === true,
      ...(review.expectedResult ? { expectedResult: clip(review.expectedResult, 500) } : {}),
      ...(review.actualResult ? { actualResult: clip(review.actualResult, 500) } : {}),
      reason: clip(review.reason, 500),
      ...(review.lesson ? { lesson: clip(review.lesson, 500) } : {}),
      createdAt: review.createdAt,
      updatedAt: review.updatedAt,
    });
  }
  pending.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.reviewId.localeCompare(b.reviewId));
  return { reviews: pending.slice(offset, offset + limit), total: pending.length };
}

export interface SkipPendingKstarReviewsResult {
  skipped: number;
  failed: Array<{ episodeId: string; error: string }>;
}

/** Batch "do not learn from these": each item still goes through the canonical
 * skip transition (no requirement closure, no evolution), one at a time. */
export async function skipPendingKstarReviews(
  userId: string,
  episodeIds: string[],
): Promise<SkipPendingKstarReviewsResult> {
  const failed: SkipPendingKstarReviewsResult['failed'] = [];
  let skipped = 0;
  for (const episodeId of [...new Set(episodeIds)]) {
    const review = await readKstarReview(userId, episodeId).catch(() => null);
    if (!review || isSettledReview(review) || reviewEvolutionTarget(review) !== 'ontology') {
      failed.push({ episodeId, error: 'not_pending' });
      continue;
    }
    try {
      await confirmKstarReview(userId, episodeId, { verdict: 'skip' });
      skipped += 1;
    } catch (error) {
      failed.push({ episodeId, error: (error as Error).message });
    }
  }
  return { skipped, failed };
}
