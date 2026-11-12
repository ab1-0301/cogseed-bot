/** 统一候选提交入口：来源核验 → 能力域路由 → 授权门 → 单候选池。 */
import type { RecallCandidateRecord, SaveRecallCandidateInput } from '../recall/candidate-service';
import { saveRecallCandidate } from '../recall/candidate-service';
import { assertProductionCandidateTarget } from '../recall/production-target';
import { admitKstarCandidate, isKstarCognitionSource, type KstarAdmissionContext } from './integration-boundary';
import { resolveCapabilityDomain, type CapabilityDomain } from './capability-router';
import { decideCrystallizationGate, type CrystallizationGateDecision } from './authorization-gate';

export interface CandidateAdmission {
  domain: CapabilityDomain;
  gate: CrystallizationGateDecision;
}

export interface SubmitCognitionCandidateOptions {
  /** KSTAR 结晶单入口的核验结果（由 KSTAR 侧在确认 episode/预测/epoch 后传入）。 */
  kstarAdmission?: Omit<KstarAdmissionContext, 'entry'>;
  /** 调用方已在交互中拿到用户确认（例如创建卡片的单次授权）。
   *  只解除 `confirm` 档的候选标记，不改变 `blocked`。 */
  humanConfirmed?: boolean;
}

export function evaluateCandidateAdmission(input: SaveRecallCandidateInput): CandidateAdmission {
  const domain = resolveCapabilityDomain(input);
  const structural = input.ontologyFormation?.requiresTReview === true;
  const gate = decideCrystallizationGate({
    domain,
    risk: input.risk,
    hasEvidence: (input.evidenceRefs?.length ?? 0) > 0 || (input.sourceRefs?.length ?? 0) > 0,
    userInstruction: input.humanInstructionProvenance !== undefined,
    kstarAttested: input.kstarProvenance !== undefined,
    structural,
  });
  return { domain, gate };
}

/**
 * 单一候选写入口。KSTAR 来源只允许经 crystallization 单入口、带 episode/
 * 预测或证据/epoch 核验后放行；其余来源按能力域与授权门检查。
 *
 * 门的消费方式：`blocked` 当场拒绝；`confirm` 允许落候选（草稿先行），
 * 但把等级戳在候选上，后续晋升与夜间自动审批据此强制人工确认。
 * 这样「SKILL 正文恒人工确认」「能力域未定留池」才真正生效。
 */
export async function submitCognitionCandidate(
  userId: string,
  input: SaveRecallCandidateInput,
  options: SubmitCognitionCandidateOptions = {},
): Promise<RecallCandidateRecord> {
  assertProductionCandidateTarget(userId, input.proposalTarget);
  let candidateInput = input;
  if (isKstarCognitionSource(input)) {
    if (!options.kstarAdmission) {
      throw new Error('kstar sources require the controlled crystallization admission');
    }
    const decision = admitKstarCandidate(input, { entry: 'kstar-crystallization', ...options.kstarAdmission });
    if (decision.allowed !== true) throw new Error(`kstar admission rejected: ${decision.reason}`);
    candidateInput = {
      ...input,
      admittedKstarCrystallization: {
        episodeId: String(input.learningProvenance?.episodeId ?? ''),
        ...(input.learningProvenance?.forecastId ? { forecastId: input.learningProvenance.forecastId } : {}),
        admittedAt: new Date().toISOString(),
      },
    };
  }
  const admission = evaluateCandidateAdmission(candidateInput);
  if (admission.gate.level === 'blocked') {
    throw new Error(`cognition write blocked: ${admission.gate.reason}`);
  }
  // 「已取得用户确认」不接受调用方自报：必须真的带人工指令来源
  // （humanInstructionProvenance，其来源消息与决定记录在保存时会被核验）。
  // 否则任何调用方传一个 true 就能绕过同步写路径的授权核验。
  const humanConfirmed = options.humanConfirmed === true
    && candidateInput.humanInstructionProvenance !== undefined;
  const gate = humanConfirmed && admission.gate.level === 'confirm'
    ? { ...admission.gate, level: 'auto' as const, reason: `${admission.gate.reason}（本次已取得用户确认）` }
    : admission.gate;
  return saveRecallCandidate(userId, {
    ...candidateInput,
    crystallizationGate: { level: gate.level, reason: gate.reason, domain: admission.domain, decidedAt: new Date().toISOString() },
  });
}
