import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import { logErrorRef } from '../../util/log-redact';
import { classifyAbilityAssetWriteFailure } from '../recall/asset-service';
import { submitCognitionCandidate } from '../cognition/candidate-submission';
import { cognitionAbilityAssetsRetired } from '../cognition_bridge';
import { listActionSnapshots } from './action-snapshot';
import { readKstarEpisode } from './episode-store';
import {
  type KstarAdmissionContext,
  type KstarAdmissionSource,
} from './improvement-admission';
import { recordKstarImprovementOutcome } from './improvement-outcome';
import { readKstarReview } from './review-service';
import type {
  KstarCandidateProposal,
  KstarEpisodeRecord,
} from './types';

/** KSTAR 沉淀线：把已通过沉淀闸门的提案搬进统一候选入口（带受控准入）。
 *  两条线共用提交实现，不各自写一套。 */

const log = createLogger('kstar.direct-experience-assets');

export interface PrecipitateDirectExperienceResult {
  createdAssetIds: string[];
  candidateIds: string[];
  /** Candidates that were merged into an existing candidate/asset (dedup). */
  mergedIntoIds: string[];
  /** Candidates that became update proposals (quality-fusion, need user). */
  updateCandidateIds: string[];
  /** Persistent failure ids for proposals that could not be written. */
  failureIds: string[];
}

/** Lightweight source reference for requirement-level precipitation. */
export interface DirectExperienceSource {
  id: string;
  conversationId?: string;
  requirementId?: string;
  workspaceId?: string;
}

/** 沉淀线的准入上下文（两条线共用，只有这一处定义）。 */
export async function kstarPrecipitationAdmission(
  userId: string,
  input: {
    source: KstarAdmissionSource;
    /** 本线覆盖的 episode（需求级 = 该需求全部 episode；直通线 = 该 episode）。 */
    episodes: readonly KstarEpisodeRecord[];
    /** 锚 episode：结论 id 由它派生（`kio-<episodeId>`），也由它回指复盘。 */
    episodeId: string;
    requirementId?: string;
  },
): Promise<KstarAdmissionContext> {
  if (!safeId(userId) || !safeId(input.episodeId)) {
    throw new Error('invalid kstar precipitation admission reference');
  }
  // 「该线相关 taskRunIds」= episode 自身 run id + 权威归属的逐回合 run id
  // （与 `task-closure.ts::receiptRunIds`、`run-evidence.ts` 同口径）。采用回执
  // 可能挂在其中任一 id 上——少取会误把"用过"判成"没有采用证据"。
  const taskRunIds = new Set<string>();
  for (const episode of input.episodes) {
    if (episode.taskRunId && safeId(episode.taskRunId)) taskRunIds.add(episode.taskRunId);
    for (const runId of episode.reuseTurnIds || []) {
      if (safeId(runId)) taskRunIds.add(runId);
    }
  }
  return {
    source: input.source,
    appliedAdoption: { taskRunIds: [...taskRunIds] },
    reviewId: await kstarReviewIdForEpisode(userId, input.episodeId),
    episodeId: input.episodeId,
    ...(input.requirementId ? { requirementId: input.requirementId } : {}),
  };
}

/** 结论回指的复盘 id：读不到（或读失败）时派生 `ksr-<episodeId>` —— 与
 *  `task-level-precipitation.ts::updateExtractionRuns` 的兜底同口径；读取失败不
 *  阻断沉淀（复盘侧的问题由失败面记录，结论只负责回指）。 */
async function kstarReviewIdForEpisode(userId: string, episodeId: string): Promise<string> {
  try {
    const review = await readKstarReview(userId, episodeId);
    if (review?.id && safeId(review.id)) return review.id;
  } catch (error) {
    log.warn('kstar review lookup degraded', {
      userId,
      episodeId,
      error: (error as Error).message,
    });
  }
  return `ksr-${episodeId}`;
}

/** 结论是反馈，不是主链：写不进去也不能让沉淀/收口失败（best-effort），
 *  但必须留日志——否则"结论没出现"会被误读成"分析没跑"。 */
async function recordOutcomeSafely(
  userId: string,
  label: string,
  write: () => Promise<{ id: string }>,
): Promise<string | null> {
  try {
    return (await write()).id;
  } catch (error) {
    log.warn(label, { userId, error: (error as Error).message });
    return null;
  }
}

/**
 * 「无需更新」结论（T012 · quickstart S3.2）：**只**表示"分析过、确实没有达到
 * 沉淀门槛的内容"（闸门判定后无提案）。证据读取失败 / 写失败分别有
 * `analysis_failed` / `submit_failed` —— `no_update` **绝不**由失败退化而来
 * （data-model §2 不变量）。id 由 `kio-<episodeId>` 派生：同一 episode 反复分析
 * 仍只有一条（覆盖同一条，幂等）。
 */
export async function recordKstarNoUpdateOutcome(
  userId: string,
  admission: KstarAdmissionContext,
): Promise<string | null> {
  return recordOutcomeSafely(userId, 'kstar no-update outcome degraded', () => (
    recordKstarImprovementOutcome(userId, {
      episodeId: admission.episodeId,
      reviewId: admission.reviewId,
      conclusion: 'no_update',
      reason: '这次分析没有达到沉淀门槛的内容（度量差未达阈值，也没有高置信度的可复用增量），没有需要更新的内容。',
      evidenceRefs: [{ kind: 'execution', id: admission.episodeId }],
      ...(admission.requirementId ? { requirementId: admission.requirementId } : {}),
    })
  ));
}

/**
 * 「候选提交失败」结论（T013）：写候选/写资产失败时的用户可见反馈。
 * 与失败面（`recordKstarFailure(stage='precipitation')`）**并存、不替代**：
 * 结论给人话 + 归因，失败面给详情（`kstar.failures.list`）。
 * 归因复用资产写路径的分类器（specs/008 T032），认不出的落 `unknown`；
 * 错误消息原文**不进**结论（详情在失败记录里），避免受限正文落到记录。
 */
export async function recordKstarSubmitFailedOutcome(
  userId: string,
  admission: KstarAdmissionContext,
  options: { error: unknown; failureId?: string },
): Promise<string | null> {
  const failureCategory = classifyAbilityAssetWriteFailure(options.error);
  return recordOutcomeSafely(userId, 'kstar submit-failed outcome degraded', () => (
    recordKstarImprovementOutcome(userId, {
      episodeId: admission.episodeId,
      reviewId: admission.reviewId,
      conclusion: 'submit_failed',
      reason: `改进提议提交失败（归因：${failureCategory}），没有生成候选。`
        + (options.failureId ? `详情见失败记录「${options.failureId}」。` : '详情见失败记录。'),
      evidenceRefs: [{ kind: 'execution', id: admission.episodeId }],
      failureCategory,
      ...(admission.requirementId ? { requirementId: admission.requirementId } : {}),
    })
  ));
}

/**
 * 两条沉淀线共用的提交实现：逐条提案走统一候选入口，带 KSTAR 受控准入。
 *
 * 这里只搬运已通过沉淀闸门的提案，不新增正文、不调模型。单条失败不拖垮
 * 整轮：失败进失败记录，其余提案照常入池。准入三项按 episode 与复盘的
 * 真实状态核验——没有 projection、没有预测/证据、复盘未成立的一律不入池。
 */
async function submitKstarProposals(
  userId: string,
  episode: KstarEpisodeRecord,
  proposals: readonly KstarCandidateProposal[],
  admission: KstarAdmissionContext,
  result: PrecipitateDirectExperienceResult,
): Promise<void> {
  if (!episode.projectionId || !safeId(episode.projectionId)) return;
  const retired = cognitionAbilityAssetsRetired(userId);
  const review = await readKstarReview(userId, episode.id);
  if (!review) return;
  const snapshots = episode.runtimeSessionId ? await listActionSnapshots(userId, episode.runtimeSessionId) : [];
  const forecastOrEvidence = snapshots.length > 0 || episode.evidenceRefs.length > 0;
  const epochOk = review.reviewStatus !== 'rejected' && review.reviewState !== 'unknown';
  for (const proposal of proposals) {
    const judgment = String(proposal.judgment ?? '').trim().slice(0, 4_000);
    if (!judgment) continue;
    const skill = proposal.suggestedType === 'template' || proposal.suggestedType === 'skill_method';
    if (retired && !skill) {
      log.info('kstar cognition proposal skipped after two-homes retirement', { episodeId: episode.id,
        suggestedType: proposal.suggestedType });
      continue;
    }
    const action = proposal.suggestedAction ?? 'create';
    try {
      const candidate = await submitCognitionCandidate(userId, {
        rawStatement: true,
        judgment,
        value: judgment,
        summary: String(proposal.summary ?? judgment).slice(0, 200),
        suggestedType: proposal.suggestedType,
        suggestedScope: proposal.suggestedScope,
        suggestedAction: action,
        risk: 'low',
        ...(retired && skill ? { proposalTarget: 'skill' as const } : {}),
        ...(proposal.uncertainty ? { uncertainty: proposal.uncertainty } : {}),
        ...(proposal.applicableWhen?.length ? { applicableWhen: proposal.applicableWhen } : {}),
        ...(proposal.forbiddenWhen?.length ? { forbiddenWhen: proposal.forbiddenWhen } : {}),
        ...(proposal.targetAssetId ? { targetAssetId: proposal.targetAssetId } : {}),
        ...(proposal.targetVersionUsed ? { targetVersionUsed: proposal.targetVersionUsed } : {}),
        sourceRefs: proposal.sourceRefs.length ? proposal.sourceRefs
          : [{ kind: 'execution', id: `ksa-${episode.id}`, subtype: 'kstar', scope: 'task', title: 'KSTAR episode' }],
        evidenceRefs: proposal.sourceRefs.length ? proposal.sourceRefs : episode.evidenceRefs,
        ...(proposal.learningSignal ? { learningSignal: proposal.learningSignal } : {}),
        learningProvenance: {
          projectionId: episode.projectionId,
          ...(episode.forecastId ? { forecastId: episode.forecastId } : {}),
          episodeId: episode.id,
          ruleRefs: [],
          attribution: review.attribution,
        },
      }, { kstarAdmission: { episodeExists: true, forecastOrEvidence, epochOk } });
      result.candidateIds.push(candidate.id);
      if (action !== 'create' && action !== 'reject') result.updateCandidateIds.push(candidate.id);
    } catch (error) {
      log.warn('kstar precipitation submit failed', { episodeId: episode.id, error: logErrorRef(error) });
      const failureId = await recordKstarSubmitFailedOutcome(userId, admission, { error });
      if (failureId) result.failureIds.push(failureId);
    }
  }
}

/** 直通线：单个 episode 的提案直接入候选池。 */
export async function precipitateDirectExperienceAssets(
  userId: string,
  episode: KstarEpisodeRecord,
  proposals: KstarCandidateProposal[],
): Promise<PrecipitateDirectExperienceResult> {
  if (!safeId(userId) || !safeId(episode.id)) throw new Error('invalid direct experience reference');
  const result = emptyPrecipitationResult();
  const admission = await kstarPrecipitationAdmission(userId, {
    source: 'direct_experience',
    episodes: [episode],
    episodeId: episode.id,
  });
  await submitKstarProposals(userId, episode, proposals, admission, result);
  return result;
}

/** 需求级聚合线：锚 episode 的复盘口径决定归因，提案逐条入池。 */
export async function precipitateDirectExperienceFromSource(
  userId: string,
  source: DirectExperienceSource,
  proposals: KstarCandidateProposal[],
  admission: KstarAdmissionContext,
): Promise<PrecipitateDirectExperienceResult> {
  if (!safeId(userId) || !safeId(source.id)) throw new Error('invalid direct experience reference');
  const result = emptyPrecipitationResult();
  // 没有可回指的锚 episode 就没有复盘与预测，无候选可搬——如实返回空，
  // 不因为缺参数抛错把收尾路径拖垮。
  if (!safeId(String(admission.episodeId ?? ''))) return result;
  const episode = await readKstarEpisode(userId, admission.episodeId);
  if (!episode) return result;
  await submitKstarProposals(userId, episode, proposals, admission, result);
  return result;
}

function emptyPrecipitationResult(): PrecipitateDirectExperienceResult {
  return { createdAssetIds: [], candidateIds: [], mergedIntoIds: [], updateCandidateIds: [], failureIds: [] };
}
