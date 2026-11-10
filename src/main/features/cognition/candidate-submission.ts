/** 统一候选提交入口：来源核验 → 能力域路由 → 授权门 → 单候选池。 */
import type { RecallCandidateRecord, SaveRecallCandidateInput } from '../recall/candidate-service';
import { saveRecallCandidate } from '../recall/candidate-service';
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
}

export function evaluateCandidateAdmission(input: SaveRecallCandidateInput): CandidateAdmission {
  const domain = resolveCapabilityDomain(input);
  const gate = decideCrystallizationGate({
    domain,
    risk: input.risk,
    hasEvidence: (input.evidenceRefs?.length ?? 0) > 0 || (input.sourceRefs?.length ?? 0) > 0,
    userInstruction: input.humanInstructionProvenance !== undefined,
  });
  return { domain, gate };
}

/**
 * 单一候选写入口。KSTAR 来源只允许经 crystallization 单入口、带 episode/
 * 预测或证据/epoch 核验后放行；其余来源按能力域与授权门检查。
 */
export async function submitCognitionCandidate(
  userId: string,
  input: SaveRecallCandidateInput,
  options: SubmitCognitionCandidateOptions = {},
): Promise<RecallCandidateRecord> {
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
  return saveRecallCandidate(userId, candidateInput);
}
