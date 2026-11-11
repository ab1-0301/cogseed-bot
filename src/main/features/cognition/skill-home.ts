/**
 * SKILL 家的本体侧记录：只存 reference（技能 id/版本 + 何时用一句），不存正文。
 * 正文随技能包留磁盘目录；本模块由 skills.ts 清单读/变更入口与结晶服务共用。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { safeId } from '../../storage';
import { userSkillsDir } from '../../paths';
import { parseSkillFrontmatter } from '../skills';
import { editCognitionDocument, loadCognitionStoreSync } from '../cognition_kernel/store';
import { emptyOntologyDocument, type OntologyRecord } from './ontology/model';

export const SKILLS_MODULE_ID = 'mod-skills';
export const SKILL_REFERENCE_PREFIX = 'ref-skill-';

export interface SkillReferenceInput {
  skillId: string;
  assetId?: string;
  assetVersion?: number;
  /** 何时用一句；缺省从技能包 SKILL.md frontmatter 读取。 */
  description?: string;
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
    ...(input.description ? { description: input.description } : {}),
  } as OntologyRecord;
}

/** 何时用一句：技能包 frontmatter 的 description（zh 优先），失败不阻断指针写入。 */
function readSkillDescription(userId: string, skillId: string): string | undefined {
  try {
    const text = fs.readFileSync(path.join(userSkillsDir(userId), skillId, 'SKILL.md'), 'utf8');
    const parsed = parseSkillFrontmatter(text);
    const description = String(parsed.description_zh || parsed.description || '').replace(/\s+/g, ' ').trim();
    return description ? description.slice(0, 400) : undefined;
  } catch {
    return undefined;
  }
}

export async function upsertSkillReference(userId: string, input: SkillReferenceInput): Promise<SkillReferenceOutcome> {
  if (!safeId(input.skillId)) throw new Error('invalid skill id');
  const description = input.description ?? readSkillDescription(userId, input.skillId);
  const recordInput: SkillReferenceInput = { ...input, ...(description ? { description } : {}) };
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
      // 启动对账只传技能 id；不能把已迁移的资产指针与钉住版本抹掉。
      const mergedInput: SkillReferenceInput = {
        ...recordInput,
        ...(input.assetId === undefined && existing.source.refs?.[0]?.id ? { assetId: existing.source.refs[0].id } : {}),
        ...(input.assetVersion === undefined && existing.targetVersion ? { assetVersion: existing.targetVersion } : {}),
      };
      const same = existing.targetRecordId === input.skillId
        && existing.targetVersion === mergedInput.assetVersion
        && (existing.source.refs?.[0]?.id ?? undefined) === mergedInput.assetId
        && (existing.description ?? undefined) === (description ?? undefined);
      if (same) { outcome = 'unchanged'; return false; }
      ontology.records[id] = skillReferenceRecord(mergedInput, at, existing.version + 1);
      outcome = 'updated';
    } else {
      ontology.records[id] = skillReferenceRecord(recordInput, at, 1);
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

/** 启动对账：cloud/skills 下每个自建技能包确保有一条本体指针（含何时用一句）。
 *  幂等——描述与指针都没变时不写盘；市场安装包不属于用户知识两家，不建指针。 */
export async function reconcileSkillReferencesForUser(userId: string): Promise<number> {
  if (!safeId(userId)) return 0;
  let skillIds: string[] = [];
  try {
    skillIds = fs.readdirSync(userSkillsDir(userId), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && safeId(entry.name))
      .slice(0, 100)
      .map((entry) => entry.name);
  } catch {
    return 0;
  }
  let changed = 0;
  for (const skillId of skillIds) {
    const outcome = await upsertSkillReference(userId, { skillId }).catch(() => 'conflict' as const);
    if (outcome === 'created' || outcome === 'updated') changed += 1;
  }
  return changed;
}
