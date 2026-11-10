/**
 * SKILL 家的本体侧记录：只存 reference（技能 id/版本 + 指针），不存正文。
 * 正文随技能包留磁盘目录；本模块由 skills.ts 清单读/变更入口与结晶服务共用。
 */
import { safeId } from '../../storage';
import { editCognitionDocument, loadCognitionStoreSync } from '../cognition_kernel/store';
import { emptyOntologyDocument, type OntologyRecord } from './ontology/model';

export const SKILLS_MODULE_ID = 'mod-skills';
export const SKILL_REFERENCE_PREFIX = 'ref-skill-';

export interface SkillReferenceInput {
  skillId: string;
  assetId?: string;
  assetVersion?: number;
}

export type SkillReferenceOutcome = 'created' | 'updated' | 'unchanged' | 'conflict';

export function skillReferenceId(skillId: string): string {
  return `${SKILL_REFERENCE_PREFIX}${skillId}`;
}

function skillsModuleRecord(at: string): OntologyRecord {
  return {
    id: SKILLS_MODULE_ID,
    kind: 'module',
    version: 1,
    status: 'active',
    access: 'task',
    createdAt: at,
    updatedAt: at,
    source: { kind: 'legacy', label: 'skill-home' },
    name: '技能',
    description: 'SKILL 正文的描述与指针；正文随技能包留磁盘目录。',
    scope: { kind: 'personal' },
    scopeNote: '系统结构模块，不承载用户知识正文。',
  } as OntologyRecord;
}

function skillReferenceRecord(input: SkillReferenceInput, at: string, version: number): OntologyRecord {
  const pinned = Number.isSafeInteger(input.assetVersion) && (input.assetVersion as number) > 0;
  return {
    id: skillReferenceId(input.skillId),
    kind: 'reference',
    version,
    status: 'active',
    access: 'task',
    createdAt: at,
    updatedAt: at,
    source: {
      kind: 'legacy',
      label: 'skill-home',
      ...(input.assetId ? { refs: [{ kind: 'asset' as const, id: input.assetId }] } : {}),
    },
    moduleId: SKILLS_MODULE_ID,
    targetModuleId: SKILLS_MODULE_ID,
    targetRecordId: input.skillId,
    versionPolicy: pinned ? 'pinned' : 'current',
    ...(pinned ? { targetVersion: input.assetVersion } : {}),
  } as OntologyRecord;
}

export async function upsertSkillReference(userId: string, input: SkillReferenceInput): Promise<SkillReferenceOutcome> {
  if (!safeId(input.skillId)) throw new Error('invalid skill id');
  const at = new Date().toISOString();
  let outcome: SkillReferenceOutcome = 'unchanged';
  await editCognitionDocument(userId, (doc) => {
    const ontology = doc.ontology ?? emptyOntologyDocument(userId);
    if (!ontology.records[SKILLS_MODULE_ID]) ontology.records[SKILLS_MODULE_ID] = skillsModuleRecord(at);
    const id = skillReferenceId(input.skillId);
    const existing = ontology.records[id];
    if (existing) {
      if (existing.kind !== 'reference' || existing.source.kind !== 'legacy') {
        outcome = 'conflict';
        return false;
      }
      const same = existing.targetRecordId === input.skillId
        && existing.targetVersion === input.assetVersion
        && (existing.source.refs?.[0]?.id ?? undefined) === input.assetId;
      if (same) { outcome = 'unchanged'; return false; }
      ontology.records[id] = skillReferenceRecord(input, at, existing.version + 1);
      outcome = 'updated';
    } else {
      ontology.records[id] = skillReferenceRecord(input, at, 1);
      outcome = 'created';
    }
    doc.ontology = ontology;
    doc.updatedAt = at;
    return;
  });
  return outcome;
}

export function readSkillReferences(userId: string): Array<{ skillId: string; record: OntologyRecord }> {
  const doc = loadCognitionStoreSync(userId);
  return Object.values(doc.ontology?.records ?? {})
    .filter((record): record is Extract<OntologyRecord, { kind: 'reference' }> => record.kind === 'reference'
      && record.moduleId === SKILLS_MODULE_ID && Boolean(record.targetRecordId))
    .map((record) => ({ skillId: record.targetRecordId as string, record }));
}
