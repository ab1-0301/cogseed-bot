/**
 * KSTAR review → SKILL 演进：复用已有 patch 起草与三道门，晋升走版本化事务。
 *
 * 差于预期的复盘优先做回归回滚：如果同一 skill 上一次 KSTAR 晋升仍在观察期，
 * 先恢复到晋升前版本；否则再起草新的有界补丁。
 */
import { createLogger } from '../../logger';
import { isSelfBuiltSkillForUser, readSkillCognitionMetaForUser } from '../skills';
import {
  listSkillEvolutionProposals,
  readSkillEvolutionProposal,
  promoteSkillEvolutionForKstar,
  rollbackSkillEvolutionForKstar,
} from '../skill_evolution/service';
import { proposeSkillEvolutionFromRetrospective } from './skill-evolution-signal';
import type { SkillEvalRunModel } from '../skill_evolution/eval-runner';
import { readKstarRequirement } from './requirement-store';
import type { KstarEvolutionCardRecord, KstarEvolutionSkillTarget } from './evolution-card';
import type { KstarEpisodeRecord, KstarReviewRecord } from './types';

const log = createLogger('kstar.evolution-skill');

export interface SkillEvolutionResult {
  status: 'applied' | 'rejected' | 'skipped' | 'failed';
  targets: KstarEvolutionSkillTarget[];
  reasons: string[];
}

export interface SkillEvolutionInput {
  card: KstarEvolutionCardRecord;
  review: KstarReviewRecord;
  episode: KstarEpisodeRecord;
}

export interface SkillEvolutionOptions {
  runModel?: (input: { systemPrompt: string; message: string }) => Promise<string>;
  evalModel?: SkillEvalRunModel;
  invokedSkillIds?: string[];
  scan?: (dir: string) => Promise<{ blocked: boolean; detail?: string }>;
}

/** 复盘里记下的实际使用技能就是本次演进的范围；预测 pin 不算使用。 */
function reviewUsedSkillIds(
  userId: string,
  usage: KstarReviewRecord['skillUsage'],
  target: KstarReviewRecord['skillTarget'],
): string[] {
  const targetId = target?.mode === 'existing' ? target.skillId : undefined;
  const ids = targetId
    ? [targetId]
    : Object.values(usage || {})
      .filter((entry) => entry.source === 'signal')
      .map((entry) => entry.skillId);
  return [...new Set(ids)]
    .filter((skillId) => skillId && isSelfBuiltSkillForUser(userId, skillId))
    .filter((skillId) => readSkillCognitionMetaForUser(userId, skillId).cognitionOwned === true);
}

async function rollbackUsedVersion(
  userId: string,
  skillIds: string[],
  review: KstarReviewRecord,
): Promise<{ targets: KstarEvolutionSkillTarget[]; blocked: boolean }> {
  if (review.outcome !== 'worse_than_expected' || review.attribution !== 'skill_gap' || review.confidence < 0.7) {
    return { targets: [], blocked: false };
  }
  const targets: KstarEvolutionSkillTarget[] = [];
  let blocked = false;
  for (const skillId of skillIds) {
    const usedVersion = review.skillUsage?.[skillId]?.version;
    if (!usedVersion || usedVersion.includes(',')) continue;
    const matches = listSkillEvolutionProposals(userId, { skillId, limit: 50 })
      .filter((row) => row.status === 'promoted' && row.promotedVersion === usedVersion);
    if (matches.length > 1) {
      blocked = true;
      continue;
    }
    const proposal = matches[0];
    if (!proposal) continue;
    const result = await rollbackSkillEvolutionForKstar(userId, skillId, proposal.id,
      `KSTAR review ${review.id} regressed skill ${skillId} at version ${usedVersion}`);
    targets.push({
      kind: 'skill',
      skillId,
      proposalId: proposal.id,
      ...(proposal.baseRevisionId ? { baseRevisionId: proposal.baseRevisionId } : {}),
      ...(proposal.baseManifestHash ? { baseManifestHash: proposal.baseManifestHash } : {}),
      ...(proposal.promotedVersion ? { promotedVersion: proposal.promotedVersion } : {}),
      ...(proposal.promotedRevisionId ? { promotedRevisionId: proposal.promotedRevisionId } : {}),
      status: result.rolledBack ? 'rolled_back' : 'failed',
      ...(result.rolledBack ? {} : { failureCode: result.reason || 'rollback_failed' }),
    });
    log.info('kstar skill regression evaluated', {
      userId, skillId, proposalId: proposal.id, usedVersion, rolledBack: result.rolledBack,
    });
  }
  return { targets, blocked };
}

export async function evolveSkillsFromReview(
  userId: string,
  input: SkillEvolutionInput,
  options: SkillEvolutionOptions = {},
): Promise<SkillEvolutionResult> {
  const requirement = await readKstarRequirement(userId, input.card.requirementId);
  if (!requirement) return { status: 'skipped', targets: [], reasons: ['requirement_unavailable'] };
  const pinned = reviewUsedSkillIds(userId, input.review.skillUsage, input.review.skillTarget);
  if (!options.invokedSkillIds && pinned.length > 1) {
    return { status: 'skipped', targets: [], reasons: ['ambiguous_skill'] };
  }
  const skillIds = options.invokedSkillIds ?? pinned;
  if (!skillIds.length) return { status: 'skipped', targets: [], reasons: ['no_skill_usage'] };

  const rollback = await rollbackUsedVersion(userId, skillIds, input.review);
  if (rollback.targets.some((target) => target.status === 'rolled_back')) {
    return { status: 'applied', targets: rollback.targets, reasons: ['skill_regression_rolled_back'] };
  }
  if (rollback.blocked) {
    return { status: 'skipped', targets: rollback.targets, reasons: ['ambiguous_promotion'] };
  }

  const signal = await proposeSkillEvolutionFromRetrospective(userId, requirement, {
    ...(options.runModel ? { runModel: options.runModel } : {}),
    invokedSkillIds: skillIds,
  });
  if (!signal.staged.length) {
    const reasons = [...signal.rejected.flatMap((row) => row.reasons), ...signal.skipped];
    return { status: reasons.length ? 'rejected' : 'skipped', targets: rollback.targets, reasons };
  }
  const targets: KstarEvolutionSkillTarget[] = [...rollback.targets];
  for (const staged of signal.staged) {
    const promotion = await promoteSkillEvolutionForKstar(userId, staged.skillId, staged.proposalId, {
      cardId: input.card.id,
      reviewIds: [input.review.id],
    }, {
      ...(options.scan ? { scan: options.scan } : {}),
      ...(options.evalModel ? { evalModel: options.evalModel } : {}),
    });
    const proposal = readSkillEvolutionProposal(userId, staged.skillId, staged.proposalId);
    targets.push({
      kind: 'skill',
      skillId: staged.skillId,
      proposalId: staged.proposalId,
      ...(proposal?.baseRevisionId ? { baseRevisionId: proposal.baseRevisionId } : {}),
      ...(proposal?.baseManifestHash ? { baseManifestHash: proposal.baseManifestHash } : {}),
      ...(proposal?.promotedVersion ? { promotedVersion: proposal.promotedVersion } : {}),
      ...(proposal?.promotedRevisionId ? { promotedRevisionId: proposal.promotedRevisionId } : {}),
      status: promotion.promoted ? 'applied' : 'failed',
      ...(promotion.promoted ? {} : { failureCode: promotion.reason || 'promotion_failed' }),
    });
  }
  return {
    status: targets.some((target) => target.status === 'applied') ? 'applied' : 'failed',
    targets,
    reasons: [],
  };
}
