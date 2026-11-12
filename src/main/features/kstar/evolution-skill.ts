/**
 * KSTAR review → SKILL 演进：复用已有 patch 起草与三道门，晋升走版本化事务。
 *
 * 差于预期的复盘优先做回归回滚：如果同一 skill 上一次 KSTAR 晋升仍在观察期，
 * 先恢复到晋升前版本；否则再起草新的有界补丁。
 */
import { createLogger } from '../../logger';
import { isSelfBuiltSkillForUser } from '../skills';
import {
  listSkillEvolutionProposals,
  readSkillEvolutionProposal,
  promoteSkillEvolutionForKstar,
  rollbackSkillEvolutionForKstar,
} from '../skill_evolution/service';
import { proposeSkillEvolutionFromRetrospective } from './skill-evolution-signal';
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
  invokedSkillIds?: string[];
  scan?: (dir: string) => Promise<{ blocked: boolean; detail?: string }>;
}

async function invokedSelfBuiltSkills(userId: string, requirementId: string): Promise<string[]> {
  const requirement = await readKstarRequirement(userId, requirementId);
  if (!requirement?.conversationId) return [];
  const { querySignals } = await import('../expert_signals');
  const signals = await querySignals({
    cid: requirement.conversationId,
    types: ['skill_invoked'],
    since: requirement.createdAt,
    limit: 500,
  }).catch(() => []);
  return [...new Set(signals
    .map((signal) => String((signal.delta as Record<string, unknown> | undefined)?.skill_id || ''))
    .filter((skillId) => skillId && isSelfBuiltSkillForUser(userId, skillId)))];
}

async function rollbackRegression(
  userId: string,
  skillIds: string[],
  review: KstarReviewRecord,
): Promise<KstarEvolutionSkillTarget[]> {
  if (review.outcome !== 'worse_than_expected' || review.attribution !== 'skill_gap' || review.confidence < 0.7) return [];
  const targets: KstarEvolutionSkillTarget[] = [];
  for (const skillId of skillIds) {
    const proposal = listSkillEvolutionProposals(userId, { skillId, limit: 20 })
      .find((row) => row.status === 'promoted' && row.regression === 'watching');
    if (!proposal) continue;
    const result = await rollbackSkillEvolutionForKstar(userId, skillId, proposal.id,
      `KSTAR review ${review.id} regressed skill ${skillId}`);
    targets.push({
      kind: 'skill',
      skillId,
      proposalId: proposal.id,
      ...(proposal.baseRevisionId ? { baseRevisionId: proposal.baseRevisionId } : {}),
      ...(proposal.baseManifestHash ? { baseManifestHash: proposal.baseManifestHash } : {}),
      ...(proposal.promotedVersion ? { promotedVersion: proposal.promotedVersion } : {}),
      ...(proposal.promotedRevisionId ? { promotedRevisionId: proposal.promotedRevisionId } : {}),
      status: result.rolledBack ? 'rolled_back' : 'failed',
      regression: 'rolled_back',
      ...(result.rolledBack ? {} : { failureCode: result.reason || 'rollback_failed' }),
    });
    log.info('kstar skill regression evaluated', {
      userId, skillId, proposalId: proposal.id, rolledBack: result.rolledBack,
    });
  }
  return targets;
}

export async function evolveSkillsFromReview(
  userId: string,
  input: SkillEvolutionInput,
  options: SkillEvolutionOptions = {},
): Promise<SkillEvolutionResult> {
  const requirement = await readKstarRequirement(userId, input.card.requirementId);
  if (!requirement) return { status: 'skipped', targets: [], reasons: ['requirement_unavailable'] };
  const skillIds = options.invokedSkillIds ?? await invokedSelfBuiltSkills(userId, input.card.requirementId);
  if (!skillIds.length) return { status: 'skipped', targets: [], reasons: ['no_self_built_skill_invoked'] };

  const regressions = await rollbackRegression(userId, skillIds, input.review);
  if (regressions.some((target) => target.status === 'rolled_back')) {
    return { status: 'applied', targets: regressions, reasons: ['skill_regression_rolled_back'] };
  }

  const signal = await proposeSkillEvolutionFromRetrospective(userId, requirement, {
    ...(options.runModel ? { runModel: options.runModel } : {}),
    invokedSkillIds: skillIds,
  });
  if (!signal.staged.length) {
    const reasons = [...signal.rejected.flatMap((row) => row.reasons), ...signal.skipped];
    return { status: reasons.length ? 'rejected' : 'skipped', targets: regressions, reasons };
  }
  const targets: KstarEvolutionSkillTarget[] = [...regressions];
  for (const staged of signal.staged) {
    const promotion = await promoteSkillEvolutionForKstar(userId, staged.skillId, staged.proposalId, {
      cardId: input.card.id,
      reviewIds: [input.review.id],
    }, {
      ...(options.scan ? { scan: options.scan } : {}),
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
      regression: 'watching',
      ...(promotion.promoted ? {} : { failureCode: promotion.reason || 'promotion_failed' }),
    });
  }
  return {
    status: targets.some((target) => target.status === 'applied') ? 'applied' : 'failed',
    targets,
    reasons: [],
  };
}
