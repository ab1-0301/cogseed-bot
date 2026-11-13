/**
 * 复盘信号 → SKILL 进化提案（KSTAR 演进链路的一环，判断 5/8）。
 *
 * 只有「差于预期」的复盘才产补丁提案；目标限本任务真实调用过的自建技能
 * （E1 按血统判定）；提案先过 skill_evolution 三道门，KSTAR 再以版本化事务
 * 晋升 live（保留 pre-image，观察期退化可回滚）。模型起草属异步后台加工，
 * 失败只记日志，绝不改变已返回的任务收尾结论。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import { userSkillsDir } from '../../paths';
import { hasConfiguredModel } from '../auth';
import { buildRunner } from '../../model/core-agent/runner';
import { isSelfBuiltSkillForUser } from '../skills';
import { proposeSkillEvolution, type SkillEvolutionPatch } from '../skill_evolution/service';
import { readKstarEpisode } from './episode-store';
import { readKstarReview } from './review-service';
import type { KstarRequirementRecord } from './requirement-types';

const log = createLogger('kstar.skill-evolution-signal');

const MAX_SKILLS_PER_REQUIREMENT = 2;
const MAX_SKILL_BODY_CHARS = 16_000;
const MAX_PATCH_TEXT_CHARS = 8_000;

export interface SkillEvolutionSignalResult {
  staged: Array<{ skillId: string; proposalId: string }>;
  rejected: Array<{ skillId: string; reasons: string[] }>;
  skipped: string[];
}

export interface SkillEvolutionSignalOptions {
  runModel?: (input: { systemPrompt: string; message: string }) => Promise<string>;
  propose?: typeof proposeSkillEvolution;
  /** 测试 seam；默认查本会话的 skill_invoked 专家信号。 */
  invokedSkillIds?: string[];
  modelCandidates?: readonly { provider: string; model: string }[];
}

function patchDraftSystemPrompt(): string {
  return [
    'You draft a bounded maintenance patch for a self-built skill package, based on task retrospective lessons.',
    'Return ONLY strict JSON: {"file":"SKILL.md or references/<name>.md","find":"<exact existing text>","replace":"<replacement text>","rationale":"<one line>"}',
    'Rules: "find" must be copied verbatim from the provided skill body; change at most one contiguous passage; keep the patch small (well under 200 changed lines); never invent credentials, paths or commands.',
    'If the lesson does not imply a concrete text change, return {"skip":true}.',
  ].join('\n');
}

function parsePatchDraft(raw: string): { patch: SkillEvolutionPatch; rationale?: string } | 'skip' | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, ''));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.skip === true) return 'skip';
  const file = typeof record.file === 'string' ? record.file : '';
  if (file !== 'SKILL.md' && !/^references\/[A-Za-z0-9_-]+\.md$/.test(file)) return null;
  const find = typeof record.find === 'string' ? record.find : '';
  const replace = typeof record.replace === 'string' ? record.replace : '';
  if (!find.trim() || find.length > MAX_PATCH_TEXT_CHARS || replace.length > MAX_PATCH_TEXT_CHARS) return null;
  return {
    patch: { file, find, replace },
    ...(typeof record.rationale === 'string' && record.rationale.trim()
      ? { rationale: record.rationale.trim().slice(0, 500) }
      : {}),
  };
}

async function defaultRunModel(
  userId: string,
  requirementId: string,
  modelCandidates?: readonly { provider: string; model: string }[],
): Promise<(input: { systemPrompt: string; message: string }) => Promise<string>> {
  return async (input) => {
    if (!hasConfiguredModel().configured) throw new Error('evolution model is not configured');
    const { runner } = await buildRunner({
      sessionId: `kstar-skill-evolution-${requirementId}`,
      userId,
      systemPrompt: input.systemPrompt,
      disableTools: true,
      ephemeralSession: true,
      skillList: [],
      ...(modelCandidates?.length ? { modelCandidates } : {}),
    });
    const result = await runner.run({
      message: input.message,
      thinkingLevel: 'off',
      cacheRetention: 'none',
    });
    if (result.meta.aborted || result.meta.error) throw new Error('evolution model unavailable');
    return result.text;
  };
}

export async function proposeSkillEvolutionFromRetrospective(
  userId: string,
  requirement: KstarRequirementRecord,
  options: SkillEvolutionSignalOptions = {},
): Promise<SkillEvolutionSignalResult> {
  const result: SkillEvolutionSignalResult = { staged: [], rejected: [], skipped: [] };
  if (!safeId(userId) || !safeId(requirement.id) || requirement.ownerId !== userId) {
    result.skipped.push('invalid_reference');
    return result;
  }
  const episodes = (
    await Promise.all(requirement.episodeIds.map((episodeId) => readKstarEpisode(userId, episodeId)))
  ).filter((episode): episode is NonNullable<typeof episode> => Boolean(episode));
  const reviews = (
    await Promise.all(episodes.map((episode) => readKstarReview(userId, episode.id)))
  ).filter((review): review is NonNullable<typeof review> => Boolean(review));
  const lessons = reviews.filter((review) => review.outcome === 'worse_than_expected' && String(review.reason || '').trim());
  if (!lessons.length) {
    result.skipped.push('no_learning_signal');
    return result;
  }

  let skillIds: string[];
  if (options.invokedSkillIds) {
    skillIds = options.invokedSkillIds;
  } else {
    const { querySignals } = await import('../expert_signals');
    const signals = await querySignals({
      cid: requirement.conversationId,
      types: ['skill_invoked'],
      since: requirement.createdAt,
      limit: 500,
    }).catch(() => []);
    skillIds = signals
      .map((signal) => String((signal.delta as Record<string, unknown> | undefined)?.skill_id || ''))
      .filter(Boolean);
  }
  const selfBuilt: string[] = [];
  for (const skillId of [...new Set(skillIds)]) {
    if (selfBuilt.length >= MAX_SKILLS_PER_REQUIREMENT) break;
    if (safeId(skillId) && isSelfBuiltSkillForUser(userId, skillId)) {
      selfBuilt.push(skillId);
    }
  }
  if (!selfBuilt.length) {
    result.skipped.push('no_self_built_skill_invoked');
    return result;
  }

  const runModel = options.runModel ?? await defaultRunModel(userId, requirement.id, options.modelCandidates);
  const propose = options.propose ?? proposeSkillEvolution;
  const lessonText = lessons
    .map((review) => `- ${String(review.reason).trim().slice(0, 600)}`)
    .join('\n')
    .slice(0, 2_000);

  for (const skillId of selfBuilt) {
    try {
      const body = fs.readFileSync(path.join(userSkillsDir(userId), skillId, 'SKILL.md'), 'utf8');
      if (body.length > MAX_SKILL_BODY_CHARS) {
        result.skipped.push(`skill_body_too_large:${skillId}`);
        continue;
      }
      const draft = await runModel({
        systemPrompt: patchDraftSystemPrompt(),
        message: JSON.stringify({
          taskGoal: requirement.goalText,
          lessons: lessonText,
          skillId,
          skillBody: body,
        }),
      });
      const parsed = parsePatchDraft(draft);
      if (parsed === 'skip') {
        result.skipped.push(`model_declined:${skillId}`);
        continue;
      }
      if (!parsed) {
        result.skipped.push(`patch_draft_invalid:${skillId}`);
        continue;
      }
      const outcome = await propose(userId, {
        skillId,
        rationale: `${parsed.rationale ? `${parsed.rationale}；` : ''}任务复盘教训：${lessonText}`.slice(0, 2_000),
        evidenceRefs: episodes.map((episode) => `execution:${episode.id}`).slice(0, 32),
        patch: parsed.patch,
      });
      if (outcome.status === 'staged') {
        result.staged.push({ skillId, proposalId: outcome.proposalId });
      } else {
        result.rejected.push({ skillId, reasons: outcome.reasons });
      }
    } catch (error) {
      log.warn('skill evolution signal degraded', {
        userId,
        requirementId: requirement.id,
        skillId,
        error: (error as Error).message,
      });
      result.skipped.push(`signal_failed:${skillId}`);
    }
  }
  return result;
}