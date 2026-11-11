/** 长期偏好的知识正文与条件：本体规则优先，旧兼容资产只在未归位时兜底。
 *  兼容资产继续承担 citation 身份、版本与本人授权；正文不再由它定义。 */
import { loadCognitionStoreSync } from '../cognition_kernel/store';
import type { CognitionStoreDocument } from '../cognition_kernel/object-model';
import type { OntologyRule, OntologyStatus } from '../cognition/ontology/model';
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

function cleanList(values: unknown): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const rows = values.filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .map((value) => value.trim());
  return rows.length ? rows : undefined;
}

function ruleRefId(asset: GuidanceAsset): string | undefined {
  const refs = Array.isArray(asset.ontologyRefs) ? asset.ontologyRefs : [];
  return (refs.find((ref) => ref.sharedBody === true && ref.recordId) ?? refs.find((ref) => ref.recordId))?.recordId;
}

/** citation 只需要稳定的本体记录 ID，不依赖正文是否已归位。 */
export function ontologyRecordIdForAsset(asset: GuidanceAsset): string | undefined {
  return ruleRefId(asset);
}

function compatibilityGuidance(asset: GuidanceAsset): StandingPreferenceGuidance {
  const applicable = cleanList(asset.applicableWhen);
  const forbidden = cleanList(asset.forbiddenWhen);
  return {
    ...(ruleRefId(asset) ? { recordId: ruleRefId(asset) } : {}),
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
  const records = doc?.ontology?.records;
  if (!records) return compatibilityGuidance(asset);
  const refs = Array.isArray(asset.ontologyRefs) ? asset.ontologyRefs : [];
  const candidates = refs.flatMap((ref) => {
    const record = ref.recordId ? records[ref.recordId] : undefined;
    return record?.kind === 'rule' ? [{ rule: record as OntologyRule, sharedBody: ref.sharedBody === true }] : [];
  });
  const chosen = candidates.find(({ rule, sharedBody }) => sharedBody && rule.status === 'active')
    ?? candidates.find(({ rule }) => rule.status === 'active')
    ?? candidates.find(({ sharedBody }) => sharedBody)
    ?? candidates[0];
  if (!chosen) return compatibilityGuidance(asset);
  const applicable = cleanList(chosen.rule.applicableWhen) ?? cleanList(asset.applicableWhen);
  const forbidden = cleanList(chosen.rule.forbiddenWhen) ?? cleanList(asset.forbiddenWhen);
  return {
    recordId: chosen.rule.id,
    status: chosen.rule.status,
    source: 'ontology',
    body: chosen.rule.conversationGuidance?.trim() || chosen.rule.requirement,
    ...(applicable ? { applicableWhen: applicable } : {}),
    ...(forbidden ? { forbiddenWhen: forbidden } : {}),
  };
}

export function readStandingPreferenceGuidance(userId: string, asset: GuidanceAsset): StandingPreferenceGuidance {
  try {
    return resolveStandingPreferenceGuidance(loadCognitionStoreSync(userId), asset);
  } catch {
    return compatibilityGuidance(asset);
  }
}

/** 任意资产共用同一套本体 guidance 解析；长期偏好只是其中一个调用面。 */
export type OntologyAssetGuidance = StandingPreferenceGuidance;
export const readOntologyAssetGuidance = readStandingPreferenceGuidance;
export const resolveOntologyAssetGuidance = resolveStandingPreferenceGuidance;
