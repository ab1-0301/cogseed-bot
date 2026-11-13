/**
 * KSTAR review → 本体演进：一次有界模型起草 + 现有 ontology formation 管线。
 *
 * 内容计划走 KSTAR 系统确认自动写入；结构计划只落待确认候选，复用现有
 * 候选审批完成唯一一次人工确认。模型不可用/计划 blocked 时零写入。
 */
import { createHash } from 'node:crypto';

import { createLogger } from '../../logger';
import { buildRunner } from '../../model/core-agent/runner';
import { hasConfiguredModel } from '../auth';
import { submitCognitionCandidate } from '../cognition/candidate-submission';
import { readOntologyDocument } from '../cognition/ontology/service';
import { confirmRecallOntologyCandidate } from '../recall/candidate-service';
import {
  bindOntologyFormationPlan,
  buildOntologyFormationContext,
  ontologyFormationPromptContract,
  parseOntologyFormationProposal,
  validateOntologyFormationScope,
} from '../recall/ontology-formation';
import type { KstarEvolutionCardRecord } from './evolution-card';
import type { KstarEpisodeRecord, KstarReviewRecord } from './types';

const log = createLogger('kstar.evolution-ontology');

export interface OntologyEvolutionResult {
  status: 'applied' | 'awaiting_confirmation' | 'blocked' | 'failed' | 'skipped';
  candidateId?: string;
  commandId?: string;
  baselineRevision?: number;
  recordIds?: string[];
  appliedRevision?: number;
  reason?: string;
  /** 提案校验失败的具体字段/原因，供卡片与日志定位；不含用户正文。 */
  blockedDetails?: Array<{ code: string; message?: string }>;
  requiresTReview?: boolean;
}

export interface OntologyEvolutionInput {
  card: KstarEvolutionCardRecord;
  attempt: number;
  review: KstarReviewRecord;
  episode: KstarEpisodeRecord;
}

export interface OntologyEvolutionOptions {
  runModel?: (input: { systemPrompt: string; message: string }) => Promise<string>;
  modelCandidates?: readonly { provider: string; model: string }[];
}

function stableCandidateId(cardId: string, reviewId: string, attempt: number): string {
  return `ksk-${createHash('sha256').update(`${cardId}:${reviewId}:${attempt}`).digest('hex').slice(0, 16)}`;
}

function reviewLesson(review: KstarReviewRecord): string {
  return String(review.lesson || (review.outcome === 'worse_than_expected' ? review.reason : '')).trim().slice(0, 4_000);
}

function evidenceLabels(review: KstarReviewRecord, episode: KstarEpisodeRecord): string[] {
  return [...new Set([
    `kstar-review:${review.id}`,
    `kstar-episode:${episode.id}`,
    ...review.evidenceRefs.map((ref) => `${ref.kind}:${ref.id}`),
    ...episode.evidenceRefs.map((ref) => `${ref.kind}:${ref.id}`),
  ])];
}

function systemPrompt(): string {
  return [
    'You draft one bounded ontology formation proposal from a KSTAR retrospective.',
    'Return ONLY strict JSON: {"reason":"...","evidence":["..."],"actions":[...],"refs":[...],"identityEvidence":[]}.',
    'Use only supplied evidence labels. Do not invent IDs, sources, facts or people. If the lesson does not justify an ontology change, return {"skip":true}.',
    'This is an ontology-only proposal: never use sharedBody or requirementSource:"cognition_body".',
    ontologyFormationPromptContract,
  ].join('\n\n');
}

async function defaultRunModel(
  userId: string,
  cardId: string,
  attempt: number,
  modelCandidates?: readonly { provider: string; model: string }[],
): Promise<(input: { systemPrompt: string; message: string }) => Promise<string>> {
  return async (input) => {
    if (!hasConfiguredModel().configured) throw new Error('evolution model is not configured');
    const { runner } = await buildRunner({
      sessionId: `kstar-ontology-${cardId}-${attempt}`,
      userId,
      systemPrompt: input.systemPrompt,
      disableTools: true,
      ephemeralSession: true,
      skillList: [],
      ...(modelCandidates?.length ? { modelCandidates } : {}),
    });
    const result = await runner.run({ message: input.message, thinkingLevel: 'off', cacheRetention: 'none' });
    if (result.meta.aborted || result.meta.error) throw new Error('evolution model unavailable');
    return result.text;
  };
}

function parseJson(raw: string): unknown {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  return JSON.parse(text) as unknown;
}

export async function evolveOntologyFromReview(
  userId: string,
  input: OntologyEvolutionInput,
  options: OntologyEvolutionOptions = {},
): Promise<OntologyEvolutionResult> {
  const lesson = reviewLesson(input.review);
  if (!lesson) return { status: 'skipped', reason: 'no_reusable_lesson' };
  const projectionId = input.episode.projectionId || input.card.evidence.projectionId;
  if (!projectionId) return { status: 'blocked', reason: 'missing_projection' };

  const doc = readOntologyDocument(userId);
  const context = buildOntologyFormationContext(userId, doc, {
    queryText: lesson,
    maxChars: 60_000,
  });
  const candidateId = stableCandidateId(input.card.id, input.review.id, input.attempt);
  const labels = evidenceLabels(input.review, input.episode);
  const runModel = options.runModel ?? await defaultRunModel(userId, input.card.id, input.attempt, options.modelCandidates);
  let raw: unknown;
  try {
    raw = parseJson(await runModel({
      systemPrompt: systemPrompt(),
      message: JSON.stringify({
        taskGoal: input.episode.t.userGoal,
        review: {
          outcome: input.review.outcome,
          attribution: input.review.attribution,
          reason: input.review.reason,
          lesson,
          confidence: input.review.confidence,
          deltaR: input.review.deltaR,
          deltaA: input.review.deltaA,
        },
        evidence: labels,
        ontology: context,
      }),
    }));
  } catch (error) {
    log.warn('kstar ontology draft failed', { userId, cardId: input.card.id, error: (error as Error).message });
    return { status: 'failed', reason: 'model_unavailable' };
  }
  if (raw && typeof raw === 'object' && (raw as { skip?: unknown }).skip === true) {
    return { status: 'skipped', reason: 'model_declined' };
  }
  let plan = parseOntologyFormationProposal(doc, candidateId, raw, lesson, new Date().toISOString(), 'ontology');
  if (!plan) return { status: 'skipped', reason: 'no_plan' };
  plan = validateOntologyFormationScope(userId, doc, plan);
  if (plan.blockedReasons.length) {
    return {
      status: 'blocked',
      candidateId,
      commandId: plan.commandId,
      baselineRevision: plan.baselineRevision,
      requiresTReview: plan.requiresTReview,
      reason: plan.blockedReasons.join(','),
      ...(plan.blockedDetails?.length ? { blockedDetails: plan.blockedDetails.slice(0, 8) } : {}),
    };
  }
  if (!plan.actions.length) return { status: 'skipped', reason: 'no_actions' };
  plan = bindOntologyFormationPlan(candidateId, plan);

  const summary = lesson.split('\n')[0].trim().slice(0, 120) || 'KSTAR 复盘经验';
  const sourceRefs = [
    { kind: 'execution' as const, id: input.episode.id, subtype: 'kstar' as const, scope: 'task' as const, title: 'KSTAR episode' },
    ...input.review.evidenceRefs,
  ];
  let candidate;
  try {
    candidate = await submitCognitionCandidate(userId, {
      rawStatement: true,
      proposalTarget: 'ontology',
      judgment: lesson,
      value: lesson,
      summary,
      suggestedType: input.review.attribution === 'rule_gap' ? 'rule' : 'fact',
      suggestedScope: 'general',
      suggestedAction: 'create',
      risk: plan.requiresTReview ? 'medium' : 'low',
      sourceRefs,
      evidenceRefs: input.review.evidenceRefs.length ? input.review.evidenceRefs : input.episode.evidenceRefs,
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
        projectionId,
        ...(input.episode.forecastId || input.card.evidence.forecastId
          ? { forecastId: input.episode.forecastId || input.card.evidence.forecastId } : {}),
        episodeId: input.episode.id,
        ruleRefs: [],
        attribution: input.review.attribution,
      },
      kstarProvenance: {
        schemaVersion: 1,
        cardId: input.card.id,
        requirementId: input.card.requirementId,
        episodeIds: [input.episode.id],
        reviewIds: [input.review.id],
        attempt: input.attempt,
        target: 'ontology',
        createdAt: new Date().toISOString(),
      },
      ontologyFormation: plan,
    }, {
      kstarAdmission: {
        episodeExists: true,
        forecastOrEvidence: true,
        epochOk: input.review.reviewStatus !== 'rejected' && input.review.reviewState !== 'unknown',
      },
    });
  } catch (error) {
    log.warn('kstar ontology candidate rejected', { userId, cardId: input.card.id, error: (error as Error).message });
    return { status: 'failed', candidateId, commandId: plan.commandId, baselineRevision: plan.baselineRevision, reason: 'candidate_rejected' };
  }

  const boundPlan = candidate.ontologyFormation || plan;
  const commandId = boundPlan.commandId;
  const requiresTReview = boundPlan.requiresTReview;
  const baselineRevision = boundPlan.baselineRevision;
  if (requiresTReview || candidate.crystallizationGate?.level !== 'auto') {
    return {
      status: requiresTReview ? 'awaiting_confirmation' : 'blocked',
      candidateId: candidate.id,
      commandId,
      baselineRevision,
      requiresTReview,
      reason: requiresTReview ? 'ontology_structure_requires_confirmation' : candidate.crystallizationGate?.reason,
    };
  }

  try {
    const confirmed = await confirmRecallOntologyCandidate(userId, candidate.id, {
      actor: 'system',
      kstar: {
        cardId: input.card.id,
        requirementId: input.card.requirementId,
        attempt: input.attempt,
        commandId,
      },
    });
    const handoff = confirmed.candidate.ontologyHandoff;
    return {
      status: 'applied',
      candidateId: candidate.id,
      commandId,
      baselineRevision,
      recordIds: handoff?.recordIds || [],
      appliedRevision: handoff?.ontologyRevision,
    };
  } catch (error) {
    log.warn('kstar ontology system confirm failed', { userId, cardId: input.card.id, error: (error as Error).message });
    return { status: 'failed', candidateId: candidate.id, commandId, baselineRevision, reason: 'confirm_failed' };
  }
}
