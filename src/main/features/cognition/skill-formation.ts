/**
 * 候选 → SKILL 结晶：正文写技能包（磁盘），本体只写 reference 指针。
 * 只搬运候选已确认内容，不调模型、不新增正文；SKILL 正文人工门由调用方先行把关。
 */
import type { RecallCandidateRecord } from '../recall/candidate-service';
import {
  createCustomSkillForUser,
  getCustomSkillForUser,
  setSkillCognitionMetaForUser,
  skillMdContent,
  writeCustomSkillFileCheckedForUser,
} from '../skills';
import { upsertSkillReference, type SkillReferenceOutcome } from './skill-home';

export interface SkillFormationResult {
  skillId: string;
  created: boolean;
  reference: SkillReferenceOutcome;
}

export function skillIdForCandidate(candidate: Pick<RecallCandidateRecord, 'id' | 'summary'>): string {
  const tail = String(candidate.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  return `skill-${tail || 'candidate'}`;
}

function clip(value: unknown, max: number): string {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

function skillBody(candidate: RecallCandidateRecord): string {
  const title = clip(candidate.summary || candidate.judgment, 120);
  const parts = [
    `# ${title}`,
    clip(candidate.judgment, 8_000),
    ...(candidate.value ? [`价值：${clip(candidate.value, 2_000)}`] : []),
    ...(candidate.applicableWhen?.length ? [`适用：${candidate.applicableWhen.map((item) => clip(item, 300)).join('；')}`] : []),
    ...(candidate.forbiddenWhen?.length ? [`不适用：${candidate.forbiddenWhen.map((item) => clip(item, 300)).join('；')}`] : []),
  ].filter(Boolean);
  return parts.join('\n\n').slice(0, 16_000);
}

export async function writeSkillFromCandidate(
  userId: string,
  candidate: RecallCandidateRecord,
  options: { skillId?: string } = {},
): Promise<SkillFormationResult> {
  const skillId = options.skillId || skillIdForCandidate(candidate);
  const description = clip(candidate.summary || candidate.judgment, 500);
  const existing = await getCustomSkillForUser(userId, skillId);
  if (!existing) {
    const created = await createCustomSkillForUser(userId, skillId, description);
    if (!created) throw new Error('skill package creation failed');
  }
  const written = writeCustomSkillFileCheckedForUser(userId, skillId, 'SKILL.md', skillMdContent(skillId, description, skillBody(candidate)));
  if (!written.ok) throw new Error(`skill body write failed: ${written.reason ?? 'quality_rejected'}`);
  if (!setSkillCognitionMetaForUser(userId, skillId, { cognitionOwned: true, cognitionSource: 'formed' })) {
    throw new Error('skill cognition marker write failed');
  }
  const reference = await upsertSkillReference(userId, { skillId });
  return { skillId, created: !existing, reference };
}
