/**
 * KSTAR evolution orchestrator：读 card → 选复盘 → 产出本体/SKILL target。
 *
 * 评估是收口后的后台加工，不阻塞回复；没有配置模型时直接跳过，避免测试或
 * 未配置账号产生隐式写入。所有 card 读取/写入都在同一 requirement 锁内。
 */
import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import { fileEditLock } from '../../util/locks';
import { hasConfiguredModel } from '../auth';
import { readRecallCandidate } from '../recall/candidate-service';
import { kstarRecordPath } from './paths';
import { readKstarEpisode } from './episode-store';
import { readKstarReview } from './review-service';
import {
  evolutionCardId,
  isEvolutionRetryExhausted,
  notifyRequirementSettled,
  readEvolutionCard,
  replaceEvolutionCard,
  type KstarEvolutionAttempt,
  type KstarEvolutionCardRecord,
  type KstarEvolutionOntologyTarget,
  type KstarEvolutionTarget,
  type KstarEvolutionTrigger,
} from './evolution-card';
import { evolveOntologyFromReview, type OntologyEvolutionResult } from './evolution-ontology';
import { evolveSkillsFromReview } from './evolution-skill';
import { readSkillEvolutionProposal } from '../skill_evolution/service';
import type { KstarEpisodeRecord, KstarReviewRecord } from './types';

const log = createLogger('kstar.evolution-evaluate');

export interface RunKstarEvolutionOptions {
  trigger?: KstarEvolutionTrigger;
  runModel?: (input: { systemPrompt: string; message: string }) => Promise<string>;
  evalModel?: (input: { systemPrompt: string; message: string }) => Promise<string>;
  invokedSkillIds?: string[];
  scan?: (dir: string) => Promise<{ blocked: boolean; detail?: string }>;
  /** 夜间控制台的模型顺序；空/缺省跟随系统默认组。 */
  modelCandidates?: readonly { provider: string; model: string }[];
}

function reviewTarget(review: KstarReviewRecord): 'ontology' | 'skill' | 'skip' {
  if (review.skillTarget?.mode === 'new') return 'skill';
  if (review.attribution === 'rule_gap' || review.attribution === 'knowledge_gap') return 'ontology';
  if (review.attribution === 'template_gap' || review.attribution === 'skill_gap') return 'skill';
  return review.lesson ? 'ontology' : 'skip';
}

function targetFromResult(result: OntologyEvolutionResult): KstarEvolutionOntologyTarget {
  const status: KstarEvolutionOntologyTarget['status'] = result.status === 'applied' ? 'applied'
    : result.status === 'awaiting_confirmation' ? 'awaiting_confirmation'
      : result.status === 'blocked' ? 'rejected'
        : 'failed';
  return {
    kind: 'ontology',
    candidateId: result.candidateId || '',
    commandId: result.commandId || '',
    baselineRevision: result.baselineRevision || 0,
    ...(result.appliedRevision !== undefined ? { appliedRevision: result.appliedRevision } : {}),
    recordIds: result.recordIds || [],
    box: result.requiresTReview ? 'structural' : 'content',
    autoApply: result.status === 'applied',
    status,
    ...(result.reason ? { failureCode: result.reason } : {}),
    ...(result.blockedDetails?.length ? { failureDetails: result.blockedDetails } : {}),
  };
}

function cardStatus(result: OntologyEvolutionResult): KstarEvolutionCardRecord['status'] {
  if (result.status === 'applied') return 'applied';
  if (result.status === 'awaiting_confirmation') return 'awaiting_confirmation';
  if (result.status === 'blocked') return 'blocked';
  if (result.status === 'failed') return 'failed';
  return 'no_change';
}

function attemptOutcome(result: OntologyEvolutionResult): KstarEvolutionAttempt['outcome'] {
  if (result.status === 'applied') return 'applied';
  if (result.status === 'awaiting_confirmation') return 'awaiting_confirmation';
  if (result.status === 'blocked') return 'blocked';
  if (result.status === 'failed') return 'failed';
  return 'no_change';
}

async function pickReview(
  userId: string,
  card: KstarEvolutionCardRecord,
): Promise<{
  pair: { review: KstarReviewRecord; episode: KstarEpisodeRecord } | null;
  awaitingConfirmation: boolean;
}> {
  const pairs: Array<{ review: KstarReviewRecord; episode: KstarEpisodeRecord }> = [];
  let awaitingConfirmation = false;
  for (const episodeId of card.evidence.episodeIds) {
    const episode = await readKstarEpisode(userId, episodeId).catch(() => null);
    if (!episode) continue;
    const review = await readKstarReview(userId, episodeId).catch(() => null);
    if (!review || !card.reviewIds.includes(review.id)) continue;
    if (review.reviewStatus === 'rejected' || review.reviewState === 'unknown') continue;
    // 等用户确认的复盘先不参与演进：结果卡还没回答，不能拿系统的猜测去改技能。
    if (review.needsConfirmation === true && review.reviewState !== 'confirmed') {
      awaitingConfirmation = true;
      continue;
    }
    pairs.push({ review, episode });
  }
  pairs.sort((a, b) => b.review.confidence - a.review.confidence);
  return { pair: pairs[0] || null, awaitingConfirmation };
}

async function reconcileSkillCreations(
  userId: string,
  card: KstarEvolutionCardRecord,
): Promise<KstarEvolutionCardRecord | null> {
  const waiting = card.targets.filter((target) => target.kind === 'skill'
    && target.mode === 'create' && target.status === 'awaiting_confirmation');
  if (!waiting.length) return null;
  let changed = false;
  let allApplied = true;
  const targets = card.targets.map((target) => {
    if (target.kind !== 'skill' || target.mode !== 'create' || target.status !== 'awaiting_confirmation') return target;
    const proposal = readSkillEvolutionProposal(userId, target.skillId, target.proposalId);
    if (!proposal) { allApplied = false; return target; }
    if (proposal.status === 'promoted') {
      changed = true;
      return {
        ...target,
        status: 'applied' as const,
        ...(proposal.promotedVersion ? { promotedVersion: proposal.promotedVersion } : {}),
        ...(proposal.promotedRevisionId ? { promotedRevisionId: proposal.promotedRevisionId } : {}),
      };
    }
    if (proposal.status === 'rejected' || proposal.status === 'rolled_back') {
      changed = true;
      return { ...target, status: 'rejected' as const, failureCode: `proposal_${proposal.status}` };
    }
    allApplied = false;
    return target;
  });
  if (!changed) return null;
  return replaceEvolutionCard(userId, {
    ...card,
    targets,
    status: allApplied ? 'applied' : card.status,
  });
}

async function reconcileAwaitingCard(
  userId: string,
  card: KstarEvolutionCardRecord,
): Promise<KstarEvolutionCardRecord | null> {
  const target = card.targets.find((row) => row.kind === 'ontology' && row.status === 'awaiting_confirmation');
  if (!target || target.kind !== 'ontology' || !target.candidateId) return null;
  const candidate = await readRecallCandidate(userId, target.candidateId).catch(() => null);
  if (!candidate) return null;
  if (candidate.status === 'integrated') {
    const nextTarget: KstarEvolutionOntologyTarget = {
      ...target,
      status: 'applied',
      ...(candidate.ontologyHandoff?.ontologyRevision !== undefined
        ? { appliedRevision: candidate.ontologyHandoff.ontologyRevision } : {}),
      recordIds: candidate.ontologyHandoff?.recordIds || target.recordIds,
    };
    return replaceEvolutionCard(userId, {
      ...card,
      status: 'applied',
      targets: card.targets.map((row) => row === target ? nextTarget : row),
    });
  }
  if (['rejected', 'ignored', 'expired', 'superseded', 'failed'].includes(candidate.status)) {
    const nextTarget: KstarEvolutionOntologyTarget = {
      ...target,
      status: 'rejected',
      failureCode: `candidate_${candidate.status}`,
    };
    return replaceEvolutionCard(userId, {
      ...card,
      status: 'no_change',
      targets: card.targets.map((row) => row === target ? nextTarget : row),
    });
  }
  return null;
}

export async function runKstarEvolutionForRequirement(
  userId: string,
  requirementId: string,
  options: RunKstarEvolutionOptions = {},
): Promise<KstarEvolutionCardRecord | null> {
  if (!safeId(userId) || !safeId(requirementId)) throw new Error('invalid kstar evolution reference');
  const cardId = evolutionCardId(requirementId);
  const lock = fileEditLock(`${kstarRecordPath(userId, 'evolution-cards', cardId)}.evaluate`);
  return lock.runExclusive(async () => {
    let card = await readEvolutionCard(userId, cardId);
    if (!card) card = await notifyRequirementSettled(userId, requirementId, options.trigger || 'manual');
    if (!card) return null;
    const reconciledSkill = await reconcileSkillCreations(userId, card);
    if (reconciledSkill) card = reconciledSkill;
    if (card.status === 'awaiting_confirmation') {
      const reconciled = await reconcileAwaitingCard(userId, card);
      if (!reconciled) return card;
      card = reconciled;
    }
    if (['applied', 'no_change'].includes(card.status)) return card;
    if (isEvolutionRetryExhausted(card)) {
      log.warn('kstar evolution retry exhausted', {
        userId, requirementId, cardId, status: card.status,
        attempts: card.attempts.length,
      });
      return card;
    }

    const { pair, awaitingConfirmation } = await pickReview(userId, card);
    if (!pair) {
      // 还有复盘等用户确认：保持卡片可再评估，不能记成 no_change 把后续确认挡掉。
      if (awaitingConfirmation) return card;
      const attempt: KstarEvolutionAttempt = {
        attempt: card.attempts.length + 1,
        trigger: options.trigger || 'manual',
        at: new Date().toISOString(),
        fingerprint: card.fingerprint || '',
        reviewIds: [],
        episodeIds: [],
        outcome: 'no_change',
        reasons: ['no_review'],
        targets: [],
      };
      return replaceEvolutionCard(userId, {
        ...card,
        status: 'no_change',
        attempts: [...card.attempts, attempt].slice(-10),
      });
    }

    const target = reviewTarget(pair.review);
    if (target === 'skip') {
      const attempt: KstarEvolutionAttempt = {
        attempt: card.attempts.length + 1,
        trigger: options.trigger || 'manual',
        at: new Date().toISOString(),
        fingerprint: card.fingerprint || '',
        reviewIds: [pair.review.id],
        episodeIds: [pair.episode.id],
        outcome: 'no_change',
        reasons: ['no_evolution_signal'],
        targets: [],
      };
      return replaceEvolutionCard(userId, {
        ...card,
        status: 'no_change',
        attempts: [...card.attempts, attempt].slice(-10),
      });
    }
    if (target === 'skill') {
      const result = await evolveSkillsFromReview(userId, {
        card, review: pair.review, episode: pair.episode,
      }, {
        ...(options.runModel ? { runModel: options.runModel } : {}),
        ...(options.evalModel ? { evalModel: options.evalModel } : {}),
        ...(options.invokedSkillIds ? { invokedSkillIds: options.invokedSkillIds } : {}),
        ...(options.scan ? { scan: options.scan } : {}),
        ...(options.modelCandidates?.length ? { modelCandidates: options.modelCandidates } : {}),
      });
      const targets: KstarEvolutionTarget[] = [
        ...card.targets.filter((row) => row.kind !== 'skill'),
        ...result.targets,
      ];
      const outcome: KstarEvolutionAttempt['outcome'] = result.status === 'applied' ? 'applied'
        : result.status === 'awaiting_confirmation' ? 'awaiting_confirmation'
          : result.status === 'rejected' ? 'blocked'
            : result.status === 'failed' ? 'failed' : 'no_change';
      const status: KstarEvolutionCardRecord['status'] = outcome === 'applied' ? 'applied'
        : outcome === 'awaiting_confirmation' ? 'awaiting_confirmation'
          : outcome === 'blocked' ? 'blocked'
            : outcome === 'failed' ? 'failed' : 'no_change';
      const attempt: KstarEvolutionAttempt = {
        attempt: card.attempts.length + 1,
        trigger: options.trigger || 'manual',
        at: new Date().toISOString(),
        fingerprint: card.fingerprint || '',
        reviewIds: [pair.review.id],
        episodeIds: [pair.episode.id],
        outcome,
        reasons: result.reasons.length ? result.reasons : [result.status],
        targets: result.targets,
      };
      return replaceEvolutionCard(userId, {
        ...card,
        status,
        riskClass: card.targets.some((row) => row.kind === 'ontology') ? 'mixed' : 'skill',
        targets,
        attempts: [...card.attempts, attempt].slice(-10),
      });
    }

    const result = await evolveOntologyFromReview(userId, {
      card,
      attempt: card.attempts.length + 1,
      review: pair.review,
      episode: pair.episode,
    }, {
      runModel: options.runModel,
      ...(options.modelCandidates?.length ? { modelCandidates: options.modelCandidates } : {}),
    });
    if (result.status === 'blocked') {
      log.warn('kstar ontology proposal blocked', {
        userId,
        requirementId,
        cardId,
        reason: result.reason,
        ...(result.blockedDetails?.length ? { blockedDetails: result.blockedDetails } : {}),
      });
    }
    const ontologyTarget = targetFromResult(result);
    const attempt: KstarEvolutionAttempt = {
      attempt: card.attempts.length + 1,
      trigger: options.trigger || 'manual',
      at: new Date().toISOString(),
      fingerprint: card.fingerprint || '',
      reviewIds: [pair.review.id],
      episodeIds: [pair.episode.id],
      outcome: attemptOutcome(result),
      reasons: [result.reason || result.status],
      targets: [ontologyTarget],
    };
    const targets: KstarEvolutionTarget[] = [
      ...card.targets.filter((row) => row.kind !== 'ontology'),
      ontologyTarget,
    ];
    log.info('kstar evolution evaluated', {
      userId,
      requirementId,
      status: result.status,
      candidateId: result.candidateId,
    });
    return replaceEvolutionCard(userId, {
      ...card,
      status: cardStatus(result),
      riskClass: result.requiresTReview ? 'structural' : 'content',
      targets,
      attempts: [...card.attempts, attempt].slice(-10),
    });
  });
}

/** 收口后的后台入口：没有模型配置时零动作，避免测试/未配置账号触发隐式写入。 */
export function scheduleKstarEvolution(
  userId: string,
  requirementId: string,
  trigger: KstarEvolutionTrigger,
): void {
  if (!hasConfiguredModel().configured) return;
  void runKstarEvolutionForRequirement(userId, requirementId, { trigger }).catch((error) => {
    log.warn('kstar evolution evaluation degraded', {
      userId,
      requirementId,
      error: (error as Error).message,
    });
  });
}
