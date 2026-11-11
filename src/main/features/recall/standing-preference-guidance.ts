/** 长期偏好的知识正文与条件：本体规则优先，旧兼容资产只在未归位时兜底。
 *  兼容资产继续承担 citation 身份、版本与本人授权；正文不再由它定义。 */
import { loadCognitionStoreSync } from '../cognition_kernel/store';
import type { CognitionStoreDocument } from '../cognition_kernel/object-model';
import type { OntologyAssertion, OntologyRule, OntologyStatus } from '../cognition/ontology/model';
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

function assertionStatus(
  records: NonNullable<CognitionStoreDocument['ontology']>['records'],
  assertion: OntologyAssertion,
): OntologyStatus {
  const module = records[assertion.moduleId];
  if (!module || module.kind !== 'module') return 'archived';
  if (module.status !== 'active') return module.status;
  const definition = records[assertion.definitionId];
  if (!definition || definition.kind !== 'definition') return 'archived';
  if (definition.status !== 'active') return definition.status;
  return assertion.status;
}

function renderAssertion(
  records: NonNullable<CognitionStoreDocument['ontology']>['records'],
  assertion: OntologyAssertion,
): string {
  const definition = records[assertion.definitionId];
  if (!definition || definition.kind !== 'definition') return '';
  const value = assertion.object.kind === 'literal'
    ? String(assertion.object.value).trim()
    : (() => {
        const entity = records[assertion.object.id];
        return entity?.kind === 'entity' ? entity.name.trim() : '';
      })();
  if (!value) return '';
  const label = definition.name.trim();
  return label ? `${label}：${value}` : value;
}

function ruleGuidance(
  rule: OntologyRule,
  asset: GuidanceAsset,
): StandingPreferenceGuidance {
  const applicable = cleanList(rule.applicableWhen) ?? cleanList(asset.applicableWhen);
  const forbidden = cleanList(rule.forbiddenWhen) ?? cleanList(asset.forbiddenWhen);
  return {
    recordId: rule.id,
    status: rule.status,
    source: 'ontology',
    body: rule.conversationGuidance?.trim() || rule.requirement,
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
  const rules: Array<{ rule: OntologyRule; sharedBody: boolean }> = [];
  const assertions: OntologyAssertion[] = [];
  for (const ref of refs) {
    const record = ref.recordId ? records[ref.recordId] : undefined;
    if (record?.kind === 'rule') rules.push({ rule: record, sharedBody: ref.sharedBody === true });
    else if (record?.kind === 'assertion') assertions.push(record);
  }
  // 规则正文优先；没有规则时读本体断言（definition.name + 值），只有都没有
  // 才回退兼容资产正文。断言不携带自然语言适用条件，投影选择仍由上层负责。
  const activeRule = rules.find(({ rule, sharedBody }) => sharedBody && rule.status === 'active')
    ?? rules.find(({ rule }) => rule.status === 'active');
  if (activeRule) return ruleGuidance(activeRule.rule, asset);
  const activeAssertion = assertions.find((assertion) => assertionStatus(records, assertion) === 'active');
  if (activeAssertion) {
    const body = renderAssertion(records, activeAssertion);
    if (body) {
      return {
        recordId: activeAssertion.id,
        status: 'active',
        source: 'ontology',
        body,
        applicableWhen: [],
        forbiddenWhen: [],
      };
    }
  }
  const anyRule = rules.find(({ sharedBody }) => sharedBody) ?? rules[0];
  if (anyRule) return ruleGuidance(anyRule.rule, asset);
  const anyAssertion = assertions[0];
  if (anyAssertion) {
    const body = renderAssertion(records, anyAssertion);
    if (body) {
      return {
        recordId: anyAssertion.id,
        status: assertionStatus(records, anyAssertion),
        source: 'ontology',
        body,
        applicableWhen: [],
        forbiddenWhen: [],
      };
    }
  }
  return compatibilityGuidance(asset);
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
