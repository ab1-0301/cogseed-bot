/**
 * KSTAR 知识声明核对：预测声称用了哪条知识，就核对本轮真实读取回执。
 * 只核对本体（读取有正式回执）；技能正文读取没有域回执，标为未校验，
 * 不伪造“没读过”。旧预测没有声明时返回 undefined，不补造审计。
 */
import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import type { KstarForecastKnowledge } from '../cogseed_runtime/kernel/kstar-forecast';
import { listOntologyQueryReadReceipts } from '../cognition/ontology/query-receipt';

const log = createLogger('kstar.knowledge-audit');

export interface KstarKnowledgeAudit {
  schemaVersion: 1;
  status: 'none' | 'complete' | 'partial';
  declared: KstarForecastKnowledge;
  /** 本轮真正读到过的本体记录 id（去重排序）。 */
  ontologyRead: string[];
  /** 声明了、但本轮没有对应回执（或版本不符）的本体引用。 */
  ontologyMissing: Array<{ id: string; version?: string }>;
  /** 技能正文读取没有域回执，只能标为未校验。 */
  skillsUnverified: string[];
}

export function isKstarKnowledgeAudit(value: unknown): value is KstarKnowledgeAudit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const audit = value as Record<string, unknown>;
  if (audit.schemaVersion !== 1 || !['none', 'complete', 'partial'].includes(String(audit.status))) return false;
  if (!audit.declared || typeof audit.declared !== 'object' || Array.isArray(audit.declared)) return false;
  const declared = audit.declared as Record<string, unknown>;
  if (typeof declared.none !== 'boolean' || !Array.isArray(declared.refs)) return false;
  if (!Array.isArray(audit.ontologyRead) || !audit.ontologyRead.every((id) => typeof id === 'string')) return false;
  if (!Array.isArray(audit.skillsUnverified) || !audit.skillsUnverified.every((id) => typeof id === 'string')) return false;
  if (!Array.isArray(audit.ontologyMissing)) return false;
  return audit.ontologyMissing.every((row) => Boolean(row) && typeof row === 'object'
    && !Array.isArray(row) && typeof (row as Record<string, unknown>).id === 'string'
    && ((row as Record<string, unknown>).version === undefined || typeof (row as Record<string, unknown>).version === 'string'));
}

export async function auditKstarKnowledge(
  userId: string,
  taskRunIds: readonly string[],
  knowledge?: KstarForecastKnowledge,
): Promise<KstarKnowledgeAudit | undefined> {
  if (!knowledge) return undefined;
  if (knowledge.none) {
    return {
      schemaVersion: 1, status: 'none', declared: knowledge,
      ontologyRead: [], ontologyMissing: [], skillsUnverified: [],
    };
  }
  if (!safeId(userId)) throw new Error('invalid knowledge audit owner');
  const versionsByRecord = new Map<string, Set<string>>();
  for (const taskRunId of [...new Set(taskRunIds)].filter((id) => safeId(id))) {
    try {
      const receipts = await listOntologyQueryReadReceipts(userId, taskRunId);
      for (const receipt of receipts) {
        for (const ref of receipt.recordRefs) {
          const versions = versionsByRecord.get(ref.recordId) || new Set<string>();
          versions.add(String(ref.recordVersion));
          versionsByRecord.set(ref.recordId, versions);
        }
      }
    } catch (error) {
      log.warn('ontology read receipts unavailable for knowledge audit', {
        userId, taskRunId, error: (error as Error).message,
      });
    }
  }
  const ontologyMissing: KstarKnowledgeAudit['ontologyMissing'] = [];
  const skillsUnverified = new Set<string>();
  for (const ref of knowledge.refs) {
    if (ref.kind === 'skill') {
      skillsUnverified.add(ref.id);
      continue;
    }
    const versions = versionsByRecord.get(ref.id);
    if (!versions || (ref.version && !versions.has(ref.version))) {
      ontologyMissing.push({ id: ref.id, ...(ref.version ? { version: ref.version } : {}) });
    }
  }
  return {
    schemaVersion: 1,
    status: ontologyMissing.length ? 'partial' : 'complete',
    declared: knowledge,
    ontologyRead: [...versionsByRecord.keys()].sort(),
    ontologyMissing,
    skillsUnverified: [...skillsUnverified].sort(),
  };
}
