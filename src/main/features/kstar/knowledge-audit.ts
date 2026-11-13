/**
 * KSTAR 知识声明核对：预测自称读了/查了/不需要知识，都要有可核对证据。
 * 本体看读取回执与空结果尝试回执；技能看 skill_invoked 信号；判无知识时
 * 对照宿主已选中的候选资产。旧预测没有声明时返回 undefined，不补造审计。
 */
import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import {
  normalizeStoredKstarKnowledge,
  type KstarForecastKnowledge,
  type LegacyKstarForecastKnowledge,
} from '../cogseed_runtime/kernel/kstar-forecast';
import {
  listOntologyQueryEmptyResults,
  listOntologyQueryReadReceipts,
} from '../cognition/ontology/query-receipt';
import { querySignals } from '../expert_signals';
import { resolveOntologyRecordRefForUser, stripOntologyModulePrefix } from '../cognition/ontology/record-ref';

const log = createLogger('kstar.knowledge-audit');

export interface KstarKnowledgeAuditContext {
  /** 用于查 skill_invoked 信号；runtime 会话无值。 */
  conversationId?: string;
  /** ISO 起点：技能信号可能早于 episode 建档，调用方应留出覆盖窗口。 */
  since?: string;
  /** ISO 终点（不含）；通常取 episode.updatedAt 后一秒。 */
  until?: string;
  /** 宿主已选中的候选资产，用于对照“判为不需要知识”。 */
  candidateAssetIds?: readonly string[];
}

export interface KstarKnowledgeAudit {
  schemaVersion: 1;
  status: 'none' | 'complete' | 'partial';
  basis: KstarForecastKnowledge['basis'];
  declared: KstarForecastKnowledge;
  /** 本轮真正读到过的本体记录 id（去重排序）。 */
  ontologyRead: string[];
  /** 声明了、但本轮没有对应回执（或版本不符）的本体引用。 */
  ontologyMissing: Array<{ id: string; version?: string }>;
  /** 声明了、且 skill_invoked 信号能证明读过的技能。 */
  skillRead: string[];
  /** 声明了、但本轮没有 skill_invoked 信号的技能。 */
  skillsMissing: string[];
  /** 没有信号查询条件时，只能标未校验。 */
  skillsUnverified: string[];
  /** checked_empty：是否找到对应的空结果尝试回执。 */
  checkedEmptyVerified?: boolean;
  /** not_applicable 但宿主已选中候选资产：只提示，不阻断。 */
  noneDeclaredWithCandidates: string[];
}

function normalizeQuery(value: string | undefined): string {
  return String(value || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}

export function isKstarKnowledgeAudit(value: unknown): value is KstarKnowledgeAudit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const audit = value as Record<string, unknown>;
  if (audit.schemaVersion !== 1 || !['none', 'complete', 'partial'].includes(String(audit.status))) return false;
  if (!['read', 'checked_empty', 'not_applicable'].includes(String(audit.basis))) return false;
  if (!audit.declared || typeof audit.declared !== 'object' || Array.isArray(audit.declared)) return false;
  if (!Array.isArray(audit.ontologyRead) || !audit.ontologyRead.every((id) => typeof id === 'string')) return false;
  if (!Array.isArray(audit.ontologyMissing)) return false;
  if (!audit.ontologyMissing.every((row) => Boolean(row) && typeof row === 'object'
    && !Array.isArray(row) && typeof (row as Record<string, unknown>).id === 'string'
    && ((row as Record<string, unknown>).version === undefined || typeof (row as Record<string, unknown>).version === 'string'))) return false;
  for (const key of ['skillRead', 'skillsMissing', 'skillsUnverified', 'noneDeclaredWithCandidates'] as const) {
    if (!Array.isArray(audit[key]) || !(audit[key] as unknown[]).every((id) => typeof id === 'string')) return false;
  }
  if (audit.checkedEmptyVerified !== undefined && typeof audit.checkedEmptyVerified !== 'boolean') return false;
  return true;
}

export async function auditKstarKnowledge(
  userId: string,
  taskRunIds: readonly string[],
  knowledgeInput: KstarForecastKnowledge | LegacyKstarForecastKnowledge | undefined,
  context: KstarKnowledgeAuditContext = {},
): Promise<KstarKnowledgeAudit | undefined> {
  const knowledge = normalizeStoredKstarKnowledge(knowledgeInput);
  if (!knowledge) return undefined;
  if (!safeId(userId)) throw new Error('invalid knowledge audit owner');
  const candidateAssetIds = [...new Set((context.candidateAssetIds || []).filter((id) => safeId(id)))].sort();
  const base = {
    schemaVersion: 1 as const,
    basis: knowledge.basis,
    declared: knowledge,
    ontologyRead: [] as string[],
    ontologyMissing: [] as KstarKnowledgeAudit['ontologyMissing'],
    skillRead: [] as string[],
    skillsMissing: [] as string[],
    skillsUnverified: [] as string[],
    noneDeclaredWithCandidates: [] as string[],
  };
  if (knowledge.basis === 'not_applicable') {
    return { ...base, status: 'none', noneDeclaredWithCandidates: candidateAssetIds };
  }
  const runIds = [...new Set(taskRunIds)].filter((id) => safeId(id));
  if (knowledge.basis === 'checked_empty') {
    let verified = false;
    for (const taskRunId of runIds) {
      try {
        const attempts = await listOntologyQueryEmptyResults(userId, taskRunId);
        if (attempts.some((attempt) => attempt.scopeExcludedCount === 0
          && normalizeQuery(attempt.query) === normalizeQuery(knowledge.query))) {
          verified = true;
          break;
        }
      } catch (error) {
        log.warn('ontology empty query attempts unavailable for knowledge audit', {
          userId, taskRunId, error: (error as Error).message,
        });
      }
    }
    return { ...base, status: verified ? 'complete' : 'partial', checkedEmptyVerified: verified };
  }

  const versionsByRecord = new Map<string, Set<string>>();
  for (const taskRunId of runIds) {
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
  const declaredSkills = new Set<string>();
  for (const ref of knowledge.refs) {
    if (ref.kind === 'skill') {
      declaredSkills.add(ref.id);
      continue;
    }
    const directId = stripOntologyModulePrefix(ref.id);
    let versions = versionsByRecord.get(directId) || versionsByRecord.get(ref.id);
    if (!versions) {
      try {
        const resolved = await resolveOntologyRecordRefForUser(userId, ref.id);
        versions = versionsByRecord.get(resolved.recordId);
      } catch {
        // A declaration that cannot be resolved is still audited as missing.
      }
    }
    if (!versions || (ref.version && !versions.has(ref.version))) {
      ontologyMissing.push({ id: ref.id, ...(ref.version ? { version: ref.version } : {}) });
    }
  }
  let skillRead: string[] = [];
  let skillsMissing: string[] = [];
  let skillsUnverified: string[] = [];
  if (declaredSkills.size) {
    const cid = String(context.conversationId || '').trim();
    if (cid && context.since) {
      try {
        const signals = await querySignals({
          cid,
          since: context.since,
          ...(context.until ? { until: context.until } : {}),
          types: ['skill_invoked'],
          limit: 2_000,
        });
        const invoked = new Set(signals
          .map((signal) => String((signal.delta as Record<string, unknown> | undefined)?.skill_id || ''))
          .filter(Boolean));
        skillRead = [...declaredSkills].filter((id) => invoked.has(id)).sort();
        skillsMissing = [...declaredSkills].filter((id) => !invoked.has(id)).sort();
      } catch (error) {
        log.warn('skill_invoked signals unavailable for knowledge audit', {
          userId, conversationId: cid, error: (error as Error).message,
        });
        skillsUnverified = [...declaredSkills].sort();
      }
    } else {
      skillsUnverified = [...declaredSkills].sort();
    }
  }
  return {
    ...base,
    status: ontologyMissing.length || skillsMissing.length ? 'partial' : 'complete',
    ontologyRead: [...versionsByRecord.keys()].sort(),
    ontologyMissing,
    skillRead,
    skillsMissing,
    skillsUnverified,
  };
}
