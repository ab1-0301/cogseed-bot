/**
 * KSTAR 候选来源证明：KSTAR evolution card 是唯一授权来源。
 *
 * 不能用 captureKey 前缀冒充：这里读 card、requirement、episode、review，
 * 逐项核对 id 和归属后才放行。验证只读，不写任何状态。
 */
import { safeId } from '../../storage';
import { evolutionCardId, readEvolutionCard } from '../kstar/evolution-card';
import { readKstarEpisode } from '../kstar/episode-store';
import { readKstarReview } from '../kstar/review-service';
import type { RecallCandidateRecord, SaveRecallCandidateInput } from './candidate-service';

export interface KstarFormationProvenance {
  schemaVersion: 1;
  cardId: string;
  requirementId: string;
  episodeIds: string[];
  reviewIds: string[];
  attempt: number;
  target: 'ontology' | 'skill';
  createdAt: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSafeStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0
    && value.every((row) => isNonEmptyString(row) && safeId(row));
}

export function normalizeKstarFormationProvenance(value: unknown): KstarFormationProvenance | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('malformed kstar provenance');
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1
    || !isNonEmptyString(record.cardId) || !safeId(record.cardId)
    || !isNonEmptyString(record.requirementId) || !safeId(record.requirementId)
    || !isSafeStringArray(record.episodeIds)
    || !isSafeStringArray(record.reviewIds)
    || !Number.isInteger(record.attempt) || Number(record.attempt) < 1
    || (record.target !== 'ontology' && record.target !== 'skill')
    || !isNonEmptyString(record.createdAt)) {
    throw new Error('malformed kstar provenance');
  }
  return {
    schemaVersion: 1,
    cardId: String(record.cardId),
    requirementId: String(record.requirementId),
    episodeIds: [...new Set(record.episodeIds as string[])],
    reviewIds: [...new Set(record.reviewIds as string[])],
    attempt: Number(record.attempt),
    target: record.target,
    createdAt: String(record.createdAt),
  };
}

export interface VerifyKstarFormationOptions {
  newWrite?: boolean;
  committed?: boolean;
}

export async function verifyKstarFormationCandidate(
  userId: string,
  input: SaveRecallCandidateInput | RecallCandidateRecord,
  options: VerifyKstarFormationOptions = {},
): Promise<KstarFormationProvenance> {
  const provenance = normalizeKstarFormationProvenance(input.kstarProvenance);
  if (!provenance) throw new Error('KSTAR formation provenance is required');
  if (provenance.cardId !== evolutionCardId(provenance.requirementId)) {
    throw new Error('KSTAR formation card identity mismatch');
  }
  if ('ownerId' in input && input.ownerId !== userId) throw new Error('KSTAR formation owner mismatch');
  if ('id' in input && !safeId(input.id)) throw new Error('invalid KSTAR formation candidate id');
  if (input.proposalTarget !== provenance.target) throw new Error('KSTAR formation target mismatch');
  if (provenance.target === 'ontology' && (!input.ontologyFormation || input.targetAssetId || input.targetVersionUsed)) {
    throw new Error('KSTAR ontology formation requires an independent ontology plan');
  }
  if (provenance.target === 'skill'
    && input.suggestedType !== 'template' && input.suggestedType !== 'skill_method') {
    throw new Error('KSTAR skill formation requires a template or skill_method candidate');
  }
  if (input.learningProvenance?.episodeId
    && !provenance.episodeIds.includes(input.learningProvenance.episodeId)) {
    throw new Error('KSTAR formation episode mismatch');
  }
  const card = await readEvolutionCard(userId, provenance.cardId);
  if (!card) throw new Error('KSTAR evolution card not found');
  if (card.requirementId !== provenance.requirementId) throw new Error('KSTAR evolution card requirement mismatch');
  if (!provenance.reviewIds.every((reviewId) => card.reviewIds.includes(reviewId))) {
    throw new Error('KSTAR evolution card review mismatch');
  }
  if (!provenance.episodeIds.every((episodeId) => card.evidence.episodeIds.includes(episodeId))) {
    throw new Error('KSTAR evolution card episode mismatch');
  }
  for (const episodeId of provenance.episodeIds) {
    const episode = await readKstarEpisode(userId, episodeId);
    if (!episode || (episode.requirementId && episode.requirementId !== provenance.requirementId)) {
      throw new Error('KSTAR formation episode unavailable');
    }
  }
  const storedReviewIds = new Set<string>();
  for (const episodeId of provenance.episodeIds) {
    const review = await readKstarReview(userId, episodeId);
    if (review) storedReviewIds.add(review.id);
  }
  if (!provenance.reviewIds.every((reviewId) => storedReviewIds.has(reviewId))) {
    throw new Error('KSTAR formation review unavailable');
  }
  if (options.committed && 'status' in input
    && !['confirmed', 'integrated'].includes(String(input.status))) {
    throw new Error('KSTAR formation candidate is not committed');
  }
  return provenance;
}
