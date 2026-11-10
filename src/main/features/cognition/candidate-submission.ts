/** 统一候选提交入口：来源核验 → 能力域路由 → 授权门 → 单候选池。 */
import type { RecallCandidateRecord, SaveRecallCandidateInput } from '../recall/candidate-service';
import { saveRecallCandidate } from '../recall/candidate-service';
import { isKstarCognitionSource } from './integration-boundary';
import { resolveCapabilityDomain, type CapabilityDomain } from './capability-router';
import { decideCrystallizationGate, type CrystallizationGateDecision } from './authorization-gate';

export interface CandidateAdmission {
  domain: CapabilityDomain;
  gate: CrystallizationGateDecision;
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
 * 单一候选写入口。KSTAR 来源在 P3a 受控准入前仍明确拒绝；
 * 其余来源按能力域与授权门检查，blocked 直接拒绝，pending 留在候选池等确认。
 */
export async function submitCognitionCandidate(userId: string, input: SaveRecallCandidateInput): Promise<RecallCandidateRecord> {
  if (isKstarCognitionSource(input)) {
    throw new Error('kstar sources require the controlled crystallization admission');
  }
  const admission = evaluateCandidateAdmission(input);
  if (admission.gate.level === 'blocked') {
    throw new Error(`cognition write blocked: ${admission.gate.reason}`);
  }
  return saveRecallCandidate(userId, input);
}
