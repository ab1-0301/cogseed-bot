/**
 * 两家知识读 + 候选写的对外联调接口。
 *
 * 两个永久家：ontology（陈述性知识：结构化本体记录 + 扁平 assertion/rule）
 * 与 skill（程序性知识：SKILL 正文留磁盘目录，本体只存 reference 描述+指针）。
 * 认知资产是盖在两家的管理+呈现层，不拥有第三套存储。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { userSkillsDir } from '../../paths';
import { safeId } from '../../storage';
import { loadCognitionStoreSync } from '../cognition_kernel/store';
import { resolveHome } from '../cognition_kernel/home-aliases';
import type { OntologyRecord } from './ontology/model';
import type { CandidatePool } from '../cognition_kernel/types';
import type { RecallCandidateStatus, SaveRecallCandidateInput } from '../recall/candidate-service';
import { resolveCapabilityDomain } from './capability-router';
import { submitCognitionCandidate } from './candidate-submission';

export type KnowledgeHomeId = 'ontology' | 'skill';

export interface TwoHomesReadQuery {
  home?: KnowledgeHomeId;
  /** 本体记录 kind（assertion/rule/definition/entity）或 skill。 */
  kinds?: string[];
  query?: string;
  limit?: number;
  context?: { taskText?: string; workspaceId?: string; projectId?: string };
}

export interface TwoHomesReadItem {
  id: string;
  home: KnowledgeHomeId;
  kind: string;
  title: string;
  description: string;
  version: string;
  status: string;
  pointer?: { kind: 'ontology_record' | 'skill'; id: string; version?: string };
  updatedAt: string;
}

export interface TwoHomesReadResult {
  items: TwoHomesReadItem[];
  counts: { ontology: number; skill: number };
  issues?: string[];
}

export interface TwoHomesCandidateInput {
  home: KnowledgeHomeId;
  /** 调用方声明的能力域（技能 id / 本体模块 id）。只用于核对声明与实际
   *  内容判定是否一致，不覆盖内容判定——归属按能力域由代码闸定。 */
  capabilityDomain?: string;
  candidate: SaveRecallCandidateInput;
  pool?: CandidatePool;
}

export interface TwoHomesCandidateResult {
  candidateId: string;
  home: KnowledgeHomeId;
  pool: CandidatePool;
  status: RecallCandidateStatus;
}

function splitSkillMd(text: string): { name?: string; description?: string; body: string } {
  if (!text.startsWith('---')) return { body: text };
  const end = text.indexOf('---', 3);
  if (end === -1) return { body: text };
  const meta = text.slice(3, end);
  const name = /^name:\s*"?([^"\n]+)"?\s*$/m.exec(meta)?.[1]?.trim();
  const description = /^description:\s*"?([^"\n]*)"?\s*$/m.exec(meta)?.[1]?.trim();
  return { ...(name ? { name } : {}), ...(description ? { description } : {}), body: text.slice(end + 3).replace(/^\n+/, '') };
}

/** 展示标题优先取正文 H1（中文标题），回退 frontmatter name（ASCII id）。 */
function skillDisplayTitle(name: string, body: string): string {
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  return heading || name;
}

function ontologyRecordTitle(record: OntologyRecord): string {
  if (record.kind === 'definition' || record.kind === 'entity' || record.kind === 'module') return record.name;
  return record.id;
}

function ontologyRecordDescription(record: OntologyRecord): string {
  switch (record.kind) {
    case 'definition':
    case 'entity':
    case 'module':
      return record.description;
    case 'assertion':
      return record.object.kind === 'literal' ? String(record.object.value) : record.object.id;
    case 'rule':
      return record.requirement;
    case 'reference':
      return `→ ${record.targetModuleId}/${record.targetRecordId ?? ''}`.trim();
  }
}

function skillEntries(uid: string): Array<{ id: string; name: string; description: string; body: string }> {
  const root = userSkillsDir(uid);
  let names: string[] = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  const out: Array<{ id: string; name: string; description: string; body: string }> = [];
  for (const id of names) {
    if (!safeId(id)) continue;
    const file = path.join(root, id, 'SKILL.md');
    try {
      const parsed = splitSkillMd(fs.readFileSync(file, 'utf8'));
      out.push({ id, name: skillDisplayTitle(parsed.name || id, parsed.body), description: parsed.description || '', body: parsed.body });
    } catch { /* 没有 SKILL.md 的目录不是技能 */ }
  }
  return out;
}

export async function readTwoHomes(
  userId: string,
  query: TwoHomesReadQuery = {},
): Promise<TwoHomesReadResult> {
  if (!safeId(userId)) return { items: [], counts: { ontology: 0, skill: 0 }, issues: ['invalid user'] };
  const doc = loadCognitionStoreSync(userId);
  const issues: string[] = [];
  const items: TwoHomesReadItem[] = [];

  if (!query.home || query.home === 'ontology') {
    for (const object of Object.values(doc.objects)) {
      if (resolveHome(object.home) !== 'ontology') continue;
      items.push({
        id: object.id,
        home: 'ontology',
        kind: object.kind,
        title: object.title,
        description: object.statement,
        version: String(object.version),
        status: object.status,
        pointer: { kind: 'ontology_record', id: object.id, version: String(object.version) },
        updatedAt: object.updatedAt,
      });
    }
    for (const record of Object.values(doc.ontology?.records ?? {})) {
      if (record.kind === 'module' || record.kind === 'reference') continue;
      items.push({
        id: record.id,
        home: 'ontology',
        kind: record.kind,
        title: ontologyRecordTitle(record),
        description: ontologyRecordDescription(record),
        version: String(record.version),
        status: record.status,
        pointer: { kind: 'ontology_record', id: record.id, version: String(record.version) },
        updatedAt: record.updatedAt ?? record.createdAt ?? '',
      });
    }
  }

  if (!query.home || query.home === 'skill') {
    const references = new Map<string, OntologyRecord>();
    for (const record of Object.values(doc.ontology?.records ?? {})) {
      if (record.kind === 'reference' && record.targetRecordId) references.set(record.targetRecordId, record);
    }
    const seen = new Set<string>();
    for (const entry of skillEntries(userId)) {
      seen.add(entry.id);
      const reference = references.get(entry.id);
      items.push({
        id: entry.id,
        home: 'skill',
        kind: 'skill',
        title: entry.name,
        description: entry.description,
        version: reference?.kind === 'reference' && reference.targetVersion ? String(reference.targetVersion) : '1',
        status: 'active',
        pointer: { kind: 'skill', id: entry.id },
        updatedAt: reference?.updatedAt ?? '',
      });
    }
    for (const [skillId, reference] of references) {
      if (seen.has(skillId)) continue;
      issues.push(`skill reference points to missing package: ${skillId}`);
    }
  }

  const kinds = query.kinds?.length ? new Set(query.kinds) : null;
  const text = query.query?.trim().toLowerCase();
  let filtered = items.filter((item) => {
    if (kinds && !kinds.has(item.kind)) return false;
    if (!text) return true;
    return `${item.title}\n${item.description}\n${item.id}`.toLowerCase().includes(text);
  });
  const counts = {
    ontology: filtered.filter((item) => item.home === 'ontology').length,
    skill: filtered.filter((item) => item.home === 'skill').length,
  };
  filtered = filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (query.limit && query.limit > 0) filtered = filtered.slice(0, Math.min(query.limit, 500));
  return { items: filtered, counts, ...(issues.length ? { issues } : {}) };
}

function skillLike(input: SaveRecallCandidateInput): boolean {
  return input.suggestedType === 'template' || input.suggestedType === 'skill_method';
}

export async function submitTwoHomesCandidate(
  userId: string,
  input: TwoHomesCandidateInput,
): Promise<TwoHomesCandidateResult> {
  if (input.home === 'skill' && !skillLike(input.candidate)) {
    throw new Error('skill 家的候选必须声明 template/skill_method 类型');
  }
  if (input.home === 'ontology' && skillLike(input.candidate)) {
    throw new Error('template/skill_method 候选应进入 skill 家');
  }
  // 声明的家必须与内容判定一致；不一致直接拒绝，不静默改道到另一个家。
  const domain = resolveCapabilityDomain(input.candidate);
  if (domain !== 'unknown' && domain !== input.home) {
    throw new Error(`declared home ${input.home} disagrees with content domain ${domain}`);
  }
  const saved = await submitCognitionCandidate(userId, input.candidate);
  return {
    candidateId: saved.id,
    home: input.home,
    pool: input.pool ?? 'recall',
    status: saved.status,
  };
}
