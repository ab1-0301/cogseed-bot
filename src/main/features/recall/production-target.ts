/** 两家迁移后的候选生产目标。cognition/joint 只用于读取历史记录，
 *  新写入只允许 ontology/skill；这条契约不依赖 candidate-service 的测试替身。 */
import { cognitionAbilityAssetsRetired } from '../cognition_bridge';
import { recallCandidateError } from './candidate-capabilities';

export type RecallCandidateProductionTarget = 'ontology' | 'skill';
export const TWO_HOMES_TARGET_RETIRED_CODE = 'two_homes_target_retired';

export function isProductionCandidateTarget(value: unknown): value is RecallCandidateProductionTarget {
  return value === 'ontology' || value === 'skill';
}

export function assertProductionCandidateTarget(userId: string, target: unknown): void {
  if (!cognitionAbilityAssetsRetired(userId)) return;
  if (isProductionCandidateTarget(target)) return;
  throw recallCandidateError(
    TWO_HOMES_TARGET_RETIRED_CODE,
    '资产库已退役：新知识只能写入本体（ontology）或 SKILL（skill），不能再生成 cognition/joint 候选。',
  );
}
