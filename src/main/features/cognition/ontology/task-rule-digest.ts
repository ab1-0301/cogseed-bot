/**
 * Task-open rule digest: the KSTAR projection only carries Recall assets, so a
 * migrated ontology rule can be invisible to the task even when it applies.
 * Scan active task-visible rules directly, apply the same source admission as
 * ontology queries, and record a read receipt. Failure is non-blocking.
 */
import { localCalendarDay } from './calendar-day';
import { OntologyError, isCalendarDate, type OntologyRule } from './model';
import { ontologyModuleVisibleToTask, queryOntologyRules } from './query';
import { recordOntologyQueryReadReceipt } from './query-receipt';
import { ontologySearchTokens } from './search-text';
import { readOntologyView } from './service';
import { assessOntologySources, type OntologySourceContext } from './source-admission';
import { ontologyMdVisibleToTask, shouldPreferOntologyMdForStanding } from '../ontology-md/standing';
import { listOntologiesMd, readOntologyMd } from '../ontology-md/store';
import { safeMdReadRefId } from '../ontology-md/query';

export interface TaskRuleDigestRule {
  name: string;
  requirement: string;
  strength: string;
  citation: string;
  module: { id: string; name: string };
}

export interface TaskRuleDigest {
  rules: TaskRuleDigestRule[];
  complete: boolean;
  errorCode?: string;
}

export async function readTaskRuleDigest(userId: string, input: {
  goal: string;
  at?: string;
  context?: OntologySourceContext;
  receiptRunId?: string;
  limit?: number;
}): Promise<TaskRuleDigest> {
  const goal = String(input.goal || '').trim();
  if (!goal) return { rules: [], complete: true };
  const at = input.at || localCalendarDay();
  if (!isCalendarDate(at)) return { rules: [], complete: false, errorCode: 'invalid_time' };
  try {
    const tokens = ontologySearchTokens(goal).filter((token) => token.length >= 2);
    const asciiTokens = tokens.filter((token) => /^[a-z0-9]+$/.test(token) && token.length >= 3);
    const cjkTokens = tokens.filter((token) => !/^[a-z0-9]+$/.test(token));
    const maxRules = Math.max(1, Math.min(input.limit ?? 5, 10));

    if (shouldPreferOntologyMdForStanding(userId)) {
      const summaries = listOntologiesMd(userId, { includeArchived: false });
      const scored: Array<{ score: number; row: TaskRuleDigestRule; ref: { moduleId: string; recordId: string; recordVersion: number; kind: 'rule'; sourceKind: 'user' } }> = [];
      for (const summary of summaries) {
        const doc = readOntologyMd(userId, summary.id);
        if (!doc || !ontologyMdVisibleToTask(doc.parsed.meta, input.context)) continue;
        const docVersion = Math.max(1, Math.trunc(doc.parsed.meta.version || 1));
        for (const rule of doc.parsed.rules) {
          const values = [rule.title, rule.condition, rule.body, rule.exception || '']
            .map((value) => String(value).normalize('NFKC').toLowerCase());
          const joined = values.join('\u0000');
          const nameText = String(rule.title).normalize('NFKC').toLowerCase();
          const asciiMatched = asciiTokens.some((token) => joined.includes(token));
          const nameMatched = tokens.some((token) => nameText.includes(token));
          const cjkMatched = cjkTokens.filter((token) => joined.includes(token)).length;
          if (!asciiMatched && !nameMatched && cjkMatched < 2 && !(cjkTokens.length === 1 && joined.includes(cjkTokens[0]))) continue;
          const recordId = safeMdReadRefId('rule', doc.id, rule.title);
          const score = (nameMatched ? 5 : 0) + (asciiMatched ? 3 : 0) + cjkMatched + (rule.unconditional ? 1 : 0);
          scored.push({
            score,
            row: {
              name: rule.title,
              requirement: rule.body,
              strength: rule.unconditional ? 'required' : 'default',
              citation: `[[ontology:${doc.id}/${recordId}@${docVersion}]]`,
              module: { id: doc.id, name: doc.parsed.meta.title },
            },
            ref: {
              moduleId: doc.id,
              recordId,
              recordVersion: docVersion,
              kind: 'rule',
              sourceKind: 'user',
            },
          });
        }
      }
      scored.sort((a, b) => b.score - a.score || a.row.citation.localeCompare(b.row.citation));
      const picked = scored.slice(0, maxRules);
      if (picked.length) {
        await recordOntologyQueryReadReceipt(userId, input.receiptRunId, picked.map((p) => p.ref)).catch(() => undefined);
      }
      return { rules: picked.map((p) => p.row), complete: true };
    }

    const doc = await readOntologyView(userId);
    const statuses = await assessOntologySources(userId, doc, input.context || {});
    const candidates = Object.values(doc.records).flatMap((record): OntologyRule[] => {
      if (record.kind !== 'rule' || record.status !== 'active' || record.access !== 'task') return [];
      const rule = record;
      const module = doc.records[rule.moduleId];
      if (!module || module.kind !== 'module' || module.status !== 'active' || !ontologyModuleVisibleToTask(module, input.context)) return [];
      if (statuses.get(rule.id) !== 'allowed' || statuses.get(module.id) !== 'allowed') return [];
      const values = [rule.name, rule.requirement, ...(rule.applicableWhen || [])]
        .map((value) => String(value).normalize('NFKC').toLowerCase());
      const joined = values.join('\u0000');
      const nameText = String(rule.name).normalize('NFKC').toLowerCase();
      const matched = tokens.filter((token) => joined.includes(token));
      const asciiMatched = asciiTokens.some((token) => joined.includes(token));
      const nameMatched = tokens.some((token) => nameText.includes(token));
      const cjkMatched = cjkTokens.filter((token) => joined.includes(token)).length;
      return asciiMatched || nameMatched || cjkMatched >= 2 ? [rule] : [];
    }).slice(0, 20);
    if (!candidates.length) return { rules: [], complete: true };

    const byModule = new Map<string, typeof candidates>();
    for (const rule of candidates) byModule.set(rule.moduleId, [...(byModule.get(rule.moduleId) || []), rule]);
    const rows: Array<{ name: string; requirement: string; strength: string; citation: string; module: { id: string; name: string } }> = [];
    const refs: Array<{ moduleId: string; recordId: string; recordVersion: number; kind: 'rule'; sourceKind: 'user' | 'candidate' | 'legacy' }> = [];
    for (const [moduleId, rules] of byModule) {
      const queried = queryOntologyRules(doc, {
        moduleId,
        task: { at, purpose: 'review', taskKind: goal },
      });
      for (const rule of rules) {
        const row = queried.find((item) => item.rule.id === rule.id);
        if (!row || row.match === 'not_matched') continue;
        const module = doc.records[moduleId];
        rows.push({
          name: row.rule.name,
          requirement: row.rule.requirement,
          strength: row.rule.strength,
          citation: `[[ontology:${moduleId}/${rule.id}@${rule.version}]]`,
          module: { id: moduleId, name: module && module.kind === 'module' ? module.name : moduleId },
        });
        refs.push({ moduleId, recordId: rule.id, recordVersion: rule.version, kind: 'rule', sourceKind: rule.source.kind });
        if (rows.length >= maxRules) break;
      }
      if (rows.length >= maxRules) break;
    }
    if (refs.length) {
      await recordOntologyQueryReadReceipt(userId, input.receiptRunId, refs).catch(() => undefined);
    }
    return { rules: rows, complete: true };
  } catch (error) {
    return {
      rules: [],
      complete: false,
      errorCode: error instanceof OntologyError ? error.code : error instanceof Error ? error.message.slice(0, 200) : 'rule_digest_failed',
    };
  }
}
