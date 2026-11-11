/** 长期偏好的知识正文与条件：本体规则优先，旧兼容资产只在未归位时兜底。
 *  兼容资产继续承担 citation 身份、版本与本人授权；正文不再由它定义。 */
import { loadCognitionStoreSync } from '../cognition_kernel/store';
import type { CognitionStoreDocument } from '../cognition_kernel/object-model';
import type { OntologyStatus } from '../cognition/ontology/model';
import {
  cleanConditionList,
  ontologyRecordIdFromRefs,
  resolveOntologyRecordGuidance,
} from '../cognition/ontology/record-guidance';
import type { RecallAbilityAssetRecord } from './candidate-service';

export interface StandingPreferenceGuidance {
  recordId?: string;
  status: OntologyStatus | 'missing';
  source: 'ontology' | 'compatibility';
  body: string;
  applicableWhen?: string[];
  forbiddenWhen?: string[];
}

type GuidanceAsset = Pick<RecallAbilityAssetRecord, 'statement' | 'applicableWhen' | 'forbiddenWhen' | 'ontologyRefs'>;

/** citation 只需要稳定的本体记录 ID，不依赖正文是否已归位。 */
export function ontologyRecordIdForAsset(asset: GuidanceAsset): string | undefined {
  return ontologyRecordIdFromRefs(asset.ontologyRefs);
}

function compatibilityGuidance(asset: GuidanceAsset): StandingPreferenceGuidance {
  const applicable = cleanConditionList(asset.applicableWhen);
  const forbidden = cleanConditionList(asset.forbiddenWhen);
  const recordId = ontologyRecordIdForAsset(asset);
  return {
    ...(recordId ? { recordId } : {}),
    status: 'missing',
    source: 'compatibility',
    body: asset.statement,
    ...(applicable ? { applicableWhen: applicable } : {}),
    ...(forbidden ? { forbiddenWhen: forbidden } : {}),
  };
}

export function resolveStandingPreferenceGuidance(
  doc: Pick<CognitionStoreDocument, 'ontology'> | undefined,
  asset: GuidanceAsset,
): StandingPreferenceGuidance {
  const guidance = resolveOntologyRecordGuidance(doc?.ontology?.records, asset.ontologyRefs, asset);
  if (guidance) return { ...guidance, source: 'ontology' };
  return compatibilityGuidance(asset);
}

export function readStandingPreferenceGuidance(userId: string, asset: GuidanceAsset): StandingPreferenceGuidance {
  try {
    return resolveStandingPreferenceGuidance(loadCognitionStoreSync(userId), asset);
  } catch {
    return compatibilityGuidance(asset);
  }
}

/** 旧资产壳已退役的账号只认本体记录；没有本体记录的资产不再回落正文。 */
export function hasLegacyAssetShellRetirement(userId: string): boolean {
  try {
    return Boolean(loadCognitionStoreSync(userId).compatibility?.assetShellRetirement);
  } catch {
    return false;
  }
}

/** 任意资产共用同一套本体 guidance 解析；长期偏好只是其中一个调用面。 */
export type OntologyAssetGuidance = StandingPreferenceGuidance;
export const readOntologyAssetGuidance = readStandingPreferenceGuidance;
export const resolveOntologyAssetGuidance = resolveStandingPreferenceGuidance;
