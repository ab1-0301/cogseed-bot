/** L1 常驻个人本体直注：只选取高信噪、有预算上限的常驻规则与个人事实。 */
import type { OntologyAssertion, OntologyDocument, OntologyModule, OntologyRecord, OntologyRule } from './model';
import { ontologyModuleVisibleToTask, type OntologyTaskScopeContext } from './query';
import { readOntologyDocument } from './service';
import { selectStandingOntologyMd, shouldPreferOntologyMdForStanding } from '../ontology-md/standing';

export const MAX_STANDING_RECORDS = 12;
export const MAX_STANDING_ITEM_CHARS = 360;
export const MAX_STANDING_TOTAL_CHARS = 3_200;

export interface StandingOntologyItem {
  recordId: string;
  moduleId: string;
  moduleName: string;
  kind: 'rule' | 'assertion';
  title: string;
  body: string;
  version: number;
  explicit: boolean;
  strength?: OntologyRule['strength'];
  updatedAt: string;
}

export interface StandingOntologySelection {
  items: StandingOntologyItem[];
  promptBlock: string;
  truncated: boolean;
  totalEligible: number;
}

function cleanText(value: unknown, max: number): string {
  const normalized = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(0, max - 1))}…`;
}

/** 判定单条本体记录是否进入每轮常驻直注。零迁移兼容：未显式设置时，仅主个人本体 mod-personal 内无前置条件的 required 规则默认常驻。 */
export function isStandingOntologyRecord(
  record: OntologyRecord,
  module: OntologyModule,
): boolean {
  if (record.status !== 'active' || record.access !== 'task') return false;
  if (module.status !== 'active' || module.access !== 'task') return false;
  if (record.kind !== 'rule' && record.kind !== 'assertion') return false;
  const standing = 'standing' in record ? record.standing : undefined;
  if (standing === false) return false;
  if (standing === true) {
    return record.kind === 'rule' || record.certainty !== 'unknown';
  }
  return record.kind === 'rule'
    && module.id === 'mod-personal'
    && module.scope.kind === 'personal'
    && record.strength === 'required'
    && record.condition === null;
}

function formatAssertionStanding(
  doc: OntologyDocument,
  assertion: OntologyAssertion,
): { title: string; body: string } {
  const subjectRec = doc.records[assertion.subjectId];
  const defRec = doc.records[assertion.definitionId];
  const subjectName = subjectRec && 'name' in subjectRec ? String(subjectRec.name || '') : assertion.subjectId;
  const defName = defRec && 'name' in defRec ? String(defRec.name || '') : assertion.definitionId;
  let objectLabel = '';
  if (assertion.object.kind === 'entity') {
    const targetRec = doc.records[assertion.object.id];
    objectLabel = targetRec && 'name' in targetRec ? String(targetRec.name || '') : assertion.object.id;
  } else if (typeof assertion.object.value === 'boolean') {
    objectLabel = assertion.object.value ? '是' : '否';
  } else {
    objectLabel = String(assertion.object.value ?? '');
  }
  const title = cleanText(`${subjectName} · ${defName}`, 80) || assertion.id;
  const body = cleanText(`${subjectName} · ${defName}: ${objectLabel}`, MAX_STANDING_ITEM_CHARS);
  return { title, body };
}

function formatRuleStanding(rule: OntologyRule): { title: string; body: string } {
  const title = cleanText(rule.name, 80) || rule.id;
  const req = cleanText(rule.requirement, MAX_STANDING_ITEM_CHARS);
  const exc = cleanText(rule.exception, 100);
  const combined = exc ? `${req}（例外：${exc}）` : req;
  return { title, body: cleanText(combined || title, MAX_STANDING_ITEM_CHARS) };
}

export function renderStandingOntologyPromptBlock(items: readonly StandingOntologyItem[]): string {
  if (!items.length) return '';
  const lines = items.map((item) => {
    const tag = item.kind === 'rule' ? '规则' : '事实';
    return `- [${tag}] ${item.title}: ${item.body}`;
  });
  return [
    '### Standing personal ontology (always active)',
    'The user marked these personal rules and facts as always active. Follow them directly unless the current user message explicitly overrides them:',
    ...lines,
  ].join('\n');
}

export function selectStandingOntologyRecords(
  userId: string,
  context: OntologyTaskScopeContext = {},
  options: { maxRecords?: number; maxTotalChars?: number } = {},
): StandingOntologySelection {
  if (shouldPreferOntologyMdForStanding(userId)) {
    return selectStandingOntologyMd(userId, context, options);
  }
  let doc: OntologyDocument;
  try {
    doc = readOntologyDocument(userId);
  } catch {
    return { items: [], promptBlock: '', truncated: false, totalEligible: 0 };
  }
  const maxRecords = Math.max(1, options.maxRecords ?? MAX_STANDING_RECORDS);
  const maxTotalChars = Math.max(200, options.maxTotalChars ?? MAX_STANDING_TOTAL_CHARS);

  const candidates: StandingOntologyItem[] = [];
  for (const record of Object.values(doc.records)) {
    if (record.kind !== 'rule' && record.kind !== 'assertion') continue;
    const module = doc.records[record.moduleId];
    if (!module || module.kind !== 'module') continue;
    if (!ontologyModuleVisibleToTask(module, context)) continue;
    if (!isStandingOntologyRecord(record, module)) continue;

    const formatted = record.kind === 'rule'
      ? formatRuleStanding(record)
      : formatAssertionStanding(doc, record);
    if (!formatted.body) continue;

    candidates.push({
      recordId: record.id,
      moduleId: module.id,
      moduleName: cleanText(module.name, 80) || module.id,
      kind: record.kind,
      title: formatted.title,
      body: formatted.body,
      version: record.version,
      explicit: 'standing' in record && record.standing === true,
      ...(record.kind === 'rule' ? { strength: record.strength } : {}),
      updatedAt: String(record.updatedAt || record.createdAt || ''),
    });
  }

  candidates.sort((a, b) => (
    Number(b.explicit) - Number(a.explicit)
    || (a.kind === b.kind ? 0 : a.kind === 'rule' ? -1 : 1)
    || Number(b.strength === 'required') - Number(a.strength === 'required')
    || b.updatedAt.localeCompare(a.updatedAt)
    || a.recordId.localeCompare(b.recordId)
  ));

  const items: StandingOntologyItem[] = [];
  let usedChars = 0;
  for (const item of candidates) {
    if (items.length >= maxRecords) break;
    const lineCost = item.title.length + item.body.length + 12;
    if (items.length > 0 && usedChars + lineCost > maxTotalChars) break;
    items.push(item);
    usedChars += lineCost;
  }

  return {
    items,
    promptBlock: renderStandingOntologyPromptBlock(items),
    truncated: items.length < candidates.length,
    totalEligible: candidates.length,
  };
}
