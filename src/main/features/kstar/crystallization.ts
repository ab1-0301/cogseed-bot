/**
 * KSTAR → 候选的唯一受控结晶入口。
 *
 * 只接受已落盘的 episode + 复盘；来源/证据/epoch 核验后带准入上下文交给
 * cognition/candidate-submission，走统一形成管线（不旁路、不直写资产）。
 */
import type { KstarAttribution, KstarReviewRecord } from './types';
import { safeId } from '../../storage';
import { readKstarEpisode } from './episode-store';
import { listActionSnapshots } from './action-snapshot';
import { cognitionAbilityAssetsRetired } from '../cognition_bridge';
import { submitCognitionCandidate } from '../cognition/candidate-submission';
import type { RecallCandidateRecord, SaveRecallCandidateInput } from '../recall/candidate-service';
import type { AbilityAssetType } from '../recall/candidate-service';

export interface CrystallizeKstarLessonInput {
  episodeId: string;
  review: KstarReviewRecord;
  lesson: string;
  summary?: string;
}

function suggestedTypeFor(attribution: KstarAttribution): AbilityAssetType {
  if (attribution === 'rule_gap') return 'rule';
  if (attribution === 'template_gap') return 'template';
  if (attribution === 'skill_gap') return 'skill_method';
  return 'cognition';
}

export async function crystallizeKstarLesson(
  userId: string,
  input: CrystallizeKstarLessonInput,
): Promise<RecallCandidateRecord> {
  const retired = cognitionAbilityAssetsRetired(userId);
  const episode = await readKstarEpisode(userId, input.episodeId);
  if (!episode) throw new Error('kstar episode not found');
  if (input.review.episodeId !== episode.id) throw new Error('kstar review episode mismatch');
  const snapshots = episode.runtimeSessionId
    ? await listActionSnapshots(userId, episode.runtimeSessionId)
    : [];
  const forecastOrEvidence = snapshots.length > 0 || episode.evidenceRefs.length > 0 || input.review.evidenceRefs.length > 0;
  const epochOk = input.review.reviewStatus !== 'rejected' && input.review.reviewState !== 'unknown';
  if (!episode.projectionId || !safeId(episode.projectionId)) throw new Error('kstar episode has no projection');
  const judgment = input.lesson.trim().slice(0, 4_000);
  if (!judgment) throw new Error('empty kstar lesson');
  const suggestedType = suggestedTypeFor(input.review.attribution);
  const skill = suggestedType === 'template' || suggestedType === 'skill_method';
  if (retired && !skill) {
    throw Object.assign(new Error('asset storage is retired; this KSTAR lesson needs an ontology proposal'), {
      code: 'two_homes_target_retired',
    });
  }
  const candidate: SaveRecallCandidateInput = {
    rawStatement: true,
    judgment,
    value: judgment,
    summary: (input.summary || judgment).slice(0, 200),
    suggestedType,
    ...(retired && skill ? { proposalTarget: 'skill' as const } : {}),
    suggestedScope: 'general',
    suggestedAction: 'create',
    risk: 'low',
    sourceRefs: [
      { kind: 'execution', id: `kse-${episode.id}`, subtype: 'kstar', scope: 'task', title: 'KSTAR episode' },
      ...input.review.evidenceRefs,
    ],
    evidenceRefs: input.review.evidenceRefs.length ? input.review.evidenceRefs : episode.evidenceRefs,
    learningSignal: {
      expectedResult: input.review.expectedResult,
      actualResult: input.review.actualResult,
      deltaR: input.review.deltaR,
      deltaA: input.review.deltaA,
      outcome: input.review.outcome,
      confidence: input.review.confidence,
      source: 'review',
    },
    learningProvenance: {
      projectionId: episode.projectionId,
      ...(episode.forecastId ? { forecastId: episode.forecastId } : {}),
      episodeId: episode.id,
      ruleRefs: [],
      attribution: input.review.attribution,
      ...(input.review.actionDelta ? { actionDelta: input.review.actionDelta } : {}),
      ...(input.review.resultDelta ? { resultDelta: input.review.resultDelta } : {}),
    },
  };
  return submitCognitionCandidate(userId, candidate, {
    kstarAdmission: { episodeExists: true, forecastOrEvidence, epochOk },
  });
}
