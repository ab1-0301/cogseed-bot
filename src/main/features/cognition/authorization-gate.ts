/**
 * 结晶授权门：低风险本体描述可自动，SKILL 正文与高危/不确定写入必须人工确认。
 *
 * 这是决策层，不是交互层：调用方拿到 level 后复用既有确认交互
 * （confirmCognitionManagement）或夜间授权链，不另造弹窗/并行审批。
 */
import type { CapabilityDomain } from './capability-router';

export type CrystallizationGateLevel = 'auto' | 'confirm' | 'blocked';

export interface CrystallizationGateInput {
  domain: CapabilityDomain;
  risk?: 'low' | 'medium' | 'high';
  origin?: string;
  hasEvidence?: boolean;
  userInstruction?: boolean;
}

export interface CrystallizationGateDecision {
  level: CrystallizationGateLevel;
  reason: string;
}

export function decideCrystallizationGate(input: CrystallizationGateInput): CrystallizationGateDecision {
  const risk = input.risk ?? 'medium';
  if (input.domain === 'unknown') {
    return { level: 'confirm', reason: '能力域未定，留候选等确认' };
  }
  if (input.domain === 'skill') {
    // SKILL 两条门：正文结晶一律人工确认，低风险自动不适用。
    return { level: 'confirm', reason: 'SKILL 正文结晶需人工确认' };
  }
  if (risk === 'high' && !input.hasEvidence) {
    return { level: 'blocked', reason: '高风险且无可核验证据' };
  }
  if (risk === 'low' && input.hasEvidence) {
    return { level: 'auto', reason: '低风险本体描述且有证据' };
  }
  if (input.userInstruction === true) {
    return { level: 'auto', reason: '用户明确指令的任务动作写' };
  }
  return { level: 'confirm', reason: '中/高风险或证据不足，需确认' };
}
