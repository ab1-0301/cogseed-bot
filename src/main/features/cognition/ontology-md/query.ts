/**
 * Clean Markdown-first Ontology query & inventory reader for `cognition_ontology_query`.
 * Enforces `access` (`task` vs `owner_only`) and `scope` (`personal` / `project` / `workspace`)
 * consistently with L1 standing injection, returning concise human-readable & machine-usable results.
 */
import { localCalendarDay } from '../ontology/calendar-day';
import { isCalendarDate, OntologyError, validateOntologyId } from '../ontology/model';
import type { OntologyQueryReadRef } from '../ontology/query-receipt';
import type {
  OntologyQueryFactRow,
  OntologyQueryRuleRow,
  OntologyTaskQueryLimits,
  OntologyTaskQueryRequest,
  OntologyTaskQueryResult,
} from '../ontology/task-query';
import type {
  OntologyMdConcept,
  OntologyMdDocument,
  OntologyMdEntity,
  OntologyMdIssue,
  OntologyMdMeta,
  OntologyMdRule,
  OntologyMdSource,
} from './model';
import { ontologyMdVisibleToTask } from './standing';
import type { OntologyMdTaskScope } from './task-scope';
import { listOntologiesMd, readOntologyMd } from './store';
import { isOntologyMdRefId, mdCitationMarker, parseMdRecordRef, safeMdReadRefId } from './ref-id';

export interface OntologyMdScopeOptions {
  allowOwnerOnly?: boolean;
  context?: OntologyMdTaskScope;
}

type OntologyIdCandidate =
  | { id: string; kind: 'document' }
  | { id: string; kind: 'rule'; target: string }
  | { id: string; kind: 'entity'; target: string }
  | { id: string; kind: 'concept'; target: string };

function normalizeOntologyIdCandidate(raw: string): OntologyIdCandidate | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  const typed = /^md-(rule|entity|concept):([^:]+):(.+)$/.exec(value);
  if (typed) {
    const kind = typed[1] as 'rule' | 'entity' | 'concept';
    const id = typed[2].trim();
    const target = typed[3].trim();
    if (!id || !target) return null;
    return { id, kind, target };
  }
  if (value.startsWith('md:')) {
    const id = value.slice('md:'.length).trim();
    return id ? { id, kind: 'document' } : null;
  }
  if (value === 'mod-personal') return { id: 'personal', kind: 'document' };
  if (value.startsWith('mod-')) {
    const id = value.slice(4).trim();
    return id ? { id, kind: 'document' } : null;
  }
  return { id: value, kind: 'document' };
}

function visibleForInventory(meta: OntologyMdMeta, scope: OntologyMdScopeOptions): boolean {
  if (!scope.allowOwnerOnly) return ontologyMdVisibleToTask(meta, scope.context);
  if (meta.scope === 'personal') return true;
  if (meta.scope === 'project') {
    return Boolean(meta.scopeId && scope.context?.projectId && meta.scopeId === scope.context.projectId);
  }
  if (meta.scope === 'workspace') {
    return Boolean(meta.scopeId && scope.context?.workspaceId && meta.scopeId === scope.context.workspaceId);
  }
  return Boolean(scope.allowOwnerOnly);
}

/** Checks whether a raw recordId directly matches an existing `ONTOLOGY.md` document or rule. */
export function canResolveOntologyMdRecordId(userId: string, rawRecordId: string): boolean {
  const candidate = normalizeOntologyIdCandidate(rawRecordId);
  if (!candidate?.id) return false;
  try {
    return Boolean(readOntologyMd(userId, candidate.id));
  } catch {
    return false;
  }
}

export function readOntologyMdRecord(
  userId: string,
  rawRecordId: string,
  scope: OntologyMdScopeOptions = {},
): Record<string, unknown> | null {
  const candidate = normalizeOntologyIdCandidate(rawRecordId);
  if (!candidate?.id) return null;
  let doc: OntologyMdDocument | null = null;
  try {
    doc = readOntologyMd(userId, candidate.id);
  } catch {
    return null;
  }
  if (!doc || doc.parsed.meta.status !== 'active') return null;
  if (!visibleForInventory(doc.parsed.meta, scope)) {
    return {
      mode: 'manage',
      source: 'ontology-md',
      id: doc.id,
      accessible: false,
      reason: doc.parsed.meta.access === 'owner_only' ? 'owner_only' : 'other_scope',
    };
  }
  if (candidate.kind === 'rule') {
    const hit = doc.parsed.rules.find((r) => r.title.trim() === candidate.target);
    if (hit) {
      return {
        mode: 'manage',
        source: 'ontology-md',
        ontologyId: doc.id,
        ontologyTitle: doc.parsed.meta.title,
        version: doc.parsed.meta.version,
        kind: 'rule',
        recordId: safeMdReadRefId('rule', doc.id, hit.title),
        citation: mdCitationMarker(doc.id, safeMdReadRefId('rule', doc.id, hit.title), doc.parsed.meta.version),
        unconditional: hit.unconditional,
        ...(hit.condition ? { condition: hit.condition } : {}),
        title: hit.title,
        body: hit.body,
        ...(hit.exception ? { exception: hit.exception } : {}),
        sources: hit.sources.map((tag) => doc!.parsed.sources.find((s) => s.tag === tag) || { tag, label: '' }),
      };
    }
  }
  if (candidate.kind === 'entity') {
    const cleanTarget = candidate.target.replace(/^\[\[|\]\]$/g, '').trim();
    const hit = doc.parsed.entities.find((e) => e.name.trim() === cleanTarget);
    if (hit) {
      const tags = new Set<string>([
        ...hit.relations.flatMap((r) => r.sources),
        ...hit.facts.flatMap((f) => f.sources),
      ]);
      return {
        mode: 'manage',
        source: 'ontology-md',
        ontologyId: doc.id,
        ontologyTitle: doc.parsed.meta.title,
        version: doc.parsed.meta.version,
        kind: 'entity',
        recordId: safeMdReadRefId('entity', doc.id, hit.name),
        citation: mdCitationMarker(doc.id, safeMdReadRefId('entity', doc.id, hit.name), doc.parsed.meta.version),
        name: hit.name,
        ...(hit.entityType ? { entityType: hit.entityType } : {}),
        ...(hit.summary ? { summary: hit.summary } : {}),
        relations: hit.relations,
        facts: hit.facts,
        sources: [...tags].map((tag) => doc!.parsed.sources.find((s) => s.tag === tag) || { tag, label: '' }),
      };
    }
  }
  if (candidate.kind === 'concept') {
    const hit = doc.parsed.concepts.find((c) => c.name.trim() === candidate.target);
    if (hit) {
      return {
        mode: 'manage',
        source: 'ontology-md',
        ontologyId: doc.id,
        ontologyTitle: doc.parsed.meta.title,
        version: doc.parsed.meta.version,
        kind: 'concept',
        recordId: safeMdReadRefId('concept', doc.id, hit.name),
        citation: mdCitationMarker(doc.id, safeMdReadRefId('concept', doc.id, hit.name), doc.parsed.meta.version),
        name: hit.name,
        description: hit.description,
        ...(hit.boundary ? { boundary: hit.boundary } : {}),
      };
    }
  }
  if (candidate.kind !== 'document') return null;
  return {
    mode: 'manage',
    source: 'ontology-md',
    id: doc.id,
    title: doc.parsed.meta.title,
    description: doc.parsed.meta.description,
    scope: doc.parsed.meta.scope,
    access: doc.parsed.meta.access,
    status: doc.parsed.meta.status,
    version: doc.parsed.meta.version,
    updatedAt: doc.parsed.meta.updatedAt,
    recordId: `md:${doc.id}`,
    citation: mdCitationMarker(doc.id, `md:${doc.id}`, doc.parsed.meta.version),
    markdown: doc.raw,
    counts: {
      concepts: doc.parsed.concepts.length,
      entities: doc.parsed.entities.length,
      rules: doc.parsed.rules.length,
      openIssues: doc.parsed.openIssues.filter((i) => !i.resolved).length,
      sources: doc.parsed.sources.length,
    },
  };
}

export function queryOntologyMdInventory(
  userId: string,
  options: {
    moduleId?: string;
    limit?: number;
    scope?: OntologyMdScopeOptions;
  } = {},
): Record<string, unknown> {
  const scope = options.scope || {};
  const summaries = listOntologiesMd(userId, { includeArchived: scope.allowOwnerOnly === true });
  const wantedId = options.moduleId ? normalizeOntologyIdCandidate(options.moduleId)?.id : undefined;
  const limit = Math.max(1, Math.min(50, Number(options.limit) || 25));

  const visible: Array<Record<string, unknown>> = [];
  let ownerOnlyExcluded = 0;
  let otherScopeExcluded = 0;

  for (const summary of summaries) {
    if (wantedId && summary.id !== wantedId) continue;
    const doc = readOntologyMd(userId, summary.id);
    if (!doc) continue;
    if (!visibleForInventory(doc.parsed.meta, scope)) {
      if (doc.parsed.meta.access === 'owner_only') ownerOnlyExcluded += 1;
      else otherScopeExcluded += 1;
      continue;
    }
    visible.push({
      id: `md:${doc.id}`,
      ontologyId: doc.id,
      title: doc.parsed.meta.title,
      description: doc.parsed.meta.description,
      scope: doc.parsed.meta.scope,
      access: doc.parsed.meta.access,
      status: doc.parsed.meta.status,
      version: doc.parsed.meta.version,
      updatedAt: doc.parsed.meta.updatedAt,
      counts: summary.counts,
      concepts: doc.parsed.concepts.map((c) => c.name),
      entities: doc.parsed.entities.map((e) => (e.entityType ? `${e.name} (${e.entityType})` : e.name)),
      rules: doc.parsed.rules.map((r) => (r.condition ? `${r.title}（适用：${r.condition}）` : r.title)),
    });
  }

  return {
    mode: 'inventory',
    source: 'ontology-md',
    total: visible.length,
    ontologies: visible.slice(0, limit),
    truncated: Math.max(0, visible.length - limit),
    scopeExcluded: {
      ownerOnly: ownerOnlyExcluded,
      otherScope: otherScopeExcluded,
    },
  };
}

function tokenizeQuery(query: string): string[] {
  const clean = query.toLowerCase().trim();
  if (!clean) return [];
  const tokens = new Set<string>([clean]);
  for (const part of clean.split(/[\s,，、；;。:：/\\|()（）\-_]+/)) {
    if (part.length >= 2) tokens.add(part);
    // Add CJK 2-char bigrams for natural Chinese topic matching (e.g. "周报规范" -> "周报", "报规", "规范").
    if (/[\u4e00-\u9fff]{3,}/.test(part)) {
      for (let i = 0; i < part.length - 1; i += 1) {
        tokens.add(part.slice(i, i + 2));
      }
    }
  }
  return [...tokens];
}

function scoreText(haystack: string, queryLower: string, tokens: readonly string[]): number {
  const lower = haystack.toLowerCase();
  if (!lower) return 0;
  let score = 0;
  if (lower.includes(queryLower)) score += 10;
  for (const tok of tokens) {
    if (tok !== queryLower && lower.includes(tok)) score += tok.length >= 3 ? 3 : 2;
  }
  return score;
}

export interface OntologyMdTopicQueryResult {
  mode: 'task';
  source: 'ontology-md';
  query: string;
  modules: Array<{ id: string; title: string; description: string; scope: string; version: number }>;
  concepts: Array<OntologyMdConcept & { ontologyId: string; ontologyTitle: string; version: number; recordId: string; citation: string }>;
  entities: Array<OntologyMdEntity & { ontologyId: string; ontologyTitle: string; version: number; recordId: string; citation: string }>;
  rules: Array<OntologyMdRule & { ontologyId: string; ontologyTitle: string; version: number; recordId: string; citation: string }>;
  /** How to cite: copy a returned `citation` marker verbatim into the answer when that item materially informs it. */
  citationPolicy: string;
  issues: Array<OntologyMdIssue & { ontologyId: string; ontologyTitle: string }>;
  sources: Array<OntologyMdSource & { ontologyId: string }>;
  availableModules: Array<{ id: string; title: string; description: string }>;
  scopeExcluded: { ownerOnly: number; otherScope: number };
  emptyResult: boolean;
  emptyResultHint?: string;
}

export function queryOntologyMdByTopic(
  userId: string,
  options: {
    query: string;
    moduleId?: string;
    context?: OntologyMdTaskScope;
    ruleTitle?: string;
  },
): OntologyMdTopicQueryResult {
  const query = options.query.trim();
  const queryLower = query.toLowerCase();
  const tokens = tokenizeQuery(query);
  const wantedId = options.moduleId ? normalizeOntologyIdCandidate(options.moduleId)?.id : undefined;

  const summaries = listOntologiesMd(userId, { includeArchived: false });
  const scopeExcluded = { ownerOnly: 0, otherScope: 0 };
  const availableModules: Array<{ id: string; title: string; description: string }> = [];
  const matchedModules: Array<{ id: string; title: string; description: string; scope: string; version: number }> = [];

  type Cited = { ontologyId: string; ontologyTitle: string; version: number; recordId: string; citation: string };
  const conceptHits: Array<{ score: number; item: OntologyMdConcept & Cited }> = [];
  const entityHits: Array<{ score: number; item: OntologyMdEntity & Cited }> = [];
  const ruleHits: Array<{ score: number; item: OntologyMdRule & Cited }> = [];
  const cite = (doc: OntologyMdDocument, kind: 'rule' | 'entity' | 'concept', label: string): Cited => {
    const version = Math.max(1, doc.parsed.meta.version || 1);
    const recordId = safeMdReadRefId(kind, doc.id, label);
    return { ontologyId: doc.id, ontologyTitle: doc.parsed.meta.title, version, recordId, citation: mdCitationMarker(doc.id, recordId, version) };
  };
  const issueHits: Array<{ score: number; item: OntologyMdIssue & { ontologyId: string; ontologyTitle: string } }> = [];
  const referencedSources = new Map<string, OntologyMdSource & { ontologyId: string }>();

  const collectSources = (doc: OntologyMdDocument, tags: readonly string[]) => {
    for (const tag of tags) {
      const src = doc.parsed.sources.find((s) => s.tag === tag);
      if (src) referencedSources.set(`${doc.id}:${tag}`, { ...src, ontologyId: doc.id });
    }
  };

  for (const summary of summaries) {
    const doc = readOntologyMd(userId, summary.id);
    if (!doc) continue;
    const { meta } = doc.parsed;
    if (!ontologyMdVisibleToTask(meta, options.context)) {
      if (meta.access === 'owner_only') scopeExcluded.ownerOnly += 1;
      else scopeExcluded.otherScope += 1;
      continue;
    }
    if (!options.ruleTitle) availableModules.push({ id: doc.id, title: meta.title, description: meta.description });
    if (wantedId && doc.id !== wantedId) continue;

    if (options.ruleTitle) {
      const rule = doc.parsed.rules.find(row => row.title === options.ruleTitle);
      if (rule) {
        ruleHits.push({ score: 1, item: { ...rule, ...cite(doc, 'rule', rule.title) } });
        collectSources(doc, rule.sources);
        matchedModules.push({ id: doc.id, title: meta.title, description: meta.description, scope: meta.scope, version: meta.version });
      }
      continue;
    }

    const moduleScore = scoreText(`${doc.id} ${meta.title} ${meta.description}`, queryLower, tokens);
    let docHasSectionHit = false;

    for (const concept of doc.parsed.concepts) {
      const s = scoreText(`${concept.name} ${concept.description} ${concept.boundary}`, queryLower, tokens);
      if (s > 0 || (wantedId && doc.id === wantedId)) {
        conceptHits.push({ score: s + (moduleScore > 0 ? 1 : 0), item: { ...concept, ...cite(doc, 'concept', concept.name) } });
        docHasSectionHit = true;
      }
    }

    for (const entity of doc.parsed.entities) {
      const relText = entity.relations.map((r) => `${r.predicate} ${r.target} ${r.status || ''}`).join(' ');
      const factText = entity.facts.map((f) => `${f.key} ${f.value} ${f.status || ''}`).join(' ');
      const s = scoreText(`${entity.name} ${entity.entityType || ''} ${entity.summary || ''} ${relText} ${factText}`, queryLower, tokens);
      if (s > 0 || (wantedId && doc.id === wantedId)) {
        entityHits.push({ score: s + (moduleScore > 0 ? 1 : 0), item: { ...entity, ...cite(doc, 'entity', entity.name) } });
        for (const r of entity.relations) collectSources(doc, r.sources);
        for (const f of entity.facts) collectSources(doc, f.sources);
        docHasSectionHit = true;
      }
    }

    for (const rule of doc.parsed.rules) {
      const s = scoreText(`${rule.title} ${rule.condition} ${rule.body} ${rule.exception || ''}`, queryLower, tokens);
      if (s > 0 || (wantedId && doc.id === wantedId)) {
        ruleHits.push({
          score: s + (rule.unconditional ? 1 : 0) + (moduleScore > 0 ? 1 : 0),
          item: { ...rule, ...cite(doc, 'rule', rule.title) },
        });
        collectSources(doc, rule.sources);
        docHasSectionHit = true;
      }
    }

    for (const issue of doc.parsed.openIssues) {
      if (issue.resolved) continue;
      const s = scoreText(issue.text, queryLower, tokens);
      if (s > 0) {
        issueHits.push({ score: s, item: { ...issue, ontologyId: doc.id, ontologyTitle: meta.title } });
        collectSources(doc, issue.sources);
        docHasSectionHit = true;
      }
    }

    if (moduleScore > 0 || docHasSectionHit) {
      matchedModules.push({
        id: doc.id,
        title: meta.title,
        description: meta.description,
        scope: meta.scope,
        version: meta.version,
      });
    }
  }

  const byScore = <T>(rows: Array<{ score: number; item: T }>, cap: number): T[] =>
    rows.sort((a, b) => b.score - a.score).slice(0, cap).map((r) => r.item);

  const concepts = byScore(conceptHits, 20);
  const entities = byScore(entityHits, 20);
  const rules = byScore(ruleHits, 25);
  const issues = byScore(issueHits, 10);

  const emptyResult = !matchedModules.length && !concepts.length && !entities.length && !rules.length && !issues.length;
  const excludedTotal = scopeExcluded.ownerOnly + scopeExcluded.otherScope;
  let emptyResultHint: string | undefined;
  if (emptyResult) {
    emptyResultHint = excludedTotal > 0
      ? 'No matching ontology items were returned, and some ontologies were excluded by scope or privacy. Inspect availableModules or ask the user; do not claim no knowledge exists.'
      : availableModules.length
        ? 'No matching ontology items for this query. Inspect availableModules and retry with a shorter keyword or explicit moduleId if relevant; otherwise declare checked_empty with returned=0.'
        : 'No matching ontology items for this query. If the task depends on specific personal rules or facts, ask the user or declare checked_empty with returned=0.';
  }

  return {
    mode: 'task',
    source: 'ontology-md',
    query,
    modules: matchedModules,
    concepts,
    entities,
    rules,
    issues,
    sources: [...referencedSources.values()],
    availableModules,
    scopeExcluded,
    emptyResult,
    ...(emptyResultHint ? { emptyResultHint } : {}),
    citationPolicy: 'If a returned rule, entity, or concept materially informs your answer, copy its `citation` marker exactly into the answer. The host counts use only when the same-turn result returned that exact marker.',
  };
}

const DEFAULT_TASK_USE_BOUNDARY = 'The read receipt means this tool produced a result containing the cited record versions; it does not prove adoption or execution. A rule match does not mean rule execution. If any truncated count is nonzero, searchTruncated is true, or sourceCoverage.complete is false, this result is incomplete and cannot certify that all requirements were checked.';

export { safeMdReadRefId, mdCitationMarker } from './ref-id';

function normalizedTaskLimits(input: Partial<OntologyTaskQueryLimits> = {}): OntologyTaskQueryLimits {
  const limit = (value: unknown, fallback: number) => (Number.isSafeInteger(value) && Number(value) > 0
    ? Math.min(Number(value), 500)
    : fallback);
  return {
    maxModules: limit(input.maxModules, 50),
    maxRecords: limit(input.maxRecords, 100),
    maxFacts: limit(input.maxFacts, 60),
    maxUncertainFacts: limit(input.maxUncertainFacts, 60),
    maxRules: limit(input.maxRules, 30),
    maxConflicts: limit(input.maxConflicts, Number.MAX_SAFE_INTEGER),
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Serves `runOntologyTaskQuery` directly from Markdown-first `ONTOLOGY.md` documents
 * while preserving the exact `OntologyTaskQueryResult` contract (scope isolation,
 * `availableModules`, bounded slices, and valid `md-*` read receipts).
 */
export function runOntologyMdTaskQuery(
  request: OntologyTaskQueryRequest,
  options: { useBoundary?: string } = {},
): OntologyTaskQueryResult {
  const limits = normalizedTaskLimits(request.limits);
  const queries = [...new Set([request.query, ...(request.queries || [])].map((v) => String(v || '').trim()).filter(Boolean))];
  if (!queries.length) throw new Error('ontology task query requires a query');
  const rawModuleId = request.moduleId?.trim();
  const wantedId = rawModuleId ? normalizeOntologyIdCandidate(rawModuleId) : undefined;
  if (rawModuleId) {
    if (!wantedId || wantedId.kind !== 'document') throw new OntologyError('invalid_input', 'invalid ontology module id');
    validateOntologyId(wantedId.id);
  }
  const entityRef = request.entityId && isOntologyMdRefId(request.entityId) ? parseMdRecordRef(request.entityId) : null;
  if (request.entityId && !entityRef) validateOntologyId(request.entityId);
  if (entityRef && entityRef.kind !== 'entity') throw new OntologyError('invalid_input', 'invalid ontology entity id');
  const at = request.at;
  if (!isCalendarDate(at)) throw new OntologyError('invalid_time', 'query date must be a calendar day');

  const querySpecs = queries.map((q) => ({ lower: q.toLowerCase(), tokens: tokenizeQuery(q) }));
  const conditionSignals = [request.purpose, request.taskKind, ...queries]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .map((q) => ({ lower: q.toLowerCase(), tokens: tokenizeQuery(q) }));

  const scoreAcrossQueries = (text: string): number => {
    let best = 0;
    for (const spec of querySpecs) {
      best = Math.max(best, scoreText(text, spec.lower, spec.tokens));
    }
    return best;
  };

  const summaries = listOntologiesMd(request.userId, { includeArchived: false });
  const scopeExcluded = {
    ownerOnly: { modules: 0, records: 0 },
    otherScope: { modules: 0, records: 0 },
  };
  const visibleDocs: OntologyMdDocument[] = [];

  for (const summary of summaries) {
    const doc = readOntologyMd(request.userId, summary.id);
    if (!doc) continue;
    const { meta, rules, entities, concepts } = doc.parsed;
    if (!ontologyMdVisibleToTask(meta, request.context)) {
      const recordCount = rules.length + entities.length + concepts.length;
      if (meta.access === 'owner_only') {
        scopeExcluded.ownerOnly.modules += 1;
        scopeExcluded.ownerOnly.records += recordCount;
      } else {
        scopeExcluded.otherScope.modules += 1;
        scopeExcluded.otherScope.records += recordCount;
      }
      continue;
    }
    visibleDocs.push(doc);
  }

  visibleDocs.sort((a, b) => compareText(a.id, b.id));
  const revision = visibleDocs.reduce((max, doc) => Math.max(max, Math.max(1, doc.parsed.meta.version)), 0);

  let targetDocs = visibleDocs;
  if (rawModuleId) {
    const selected = visibleDocs.find((doc) => doc.id === wantedId?.id || doc.id === rawModuleId);
    if (!selected) throw new OntologyError('not_authorized', '所选本体不存在或不属于当前任务范围');
    targetDocs = [selected];
  }

  const matchedModules: Array<{ id: string; name: string; scope: { kind: 'personal' | 'project' | 'workspace'; id?: string } }> = [];
  const scoredFacts: Array<{ score: number; row: OntologyQueryFactRow }> = [];
  const scoredUncertain: Array<{ score: number; row: OntologyQueryFactRow }> = [];
  const scoredRules: Array<{ score: number; row: OntologyQueryRuleRow }> = [];
  let historicalCoverageLimited = false;

  for (const doc of targetDocs) {
    const { meta, rules, entities, concepts } = doc.parsed;
    if (entityRef && doc.id !== entityRef.docId) continue;
    const updatedAt = new Date(meta.updatedAt || meta.createdAt);
    const historical = Number.isFinite(updatedAt.getTime()) && at < localCalendarDay(updatedAt);
    historicalCoverageLimited ||= historical;
    const docVersion = Math.max(1, Math.trunc(meta.version || 1));
    const baseValidity = { from: null, until: null, precision: 'day' as const, timezone: 'UTC' };
    const moduleScore = scoreAcrossQueries(`${doc.id} ${meta.title} ${meta.description}`);
    let docHit = !request.entityId && (Boolean(rawModuleId) || moduleScore > 0);

    // Entities, relations, and facts (+ bounded 1-hop neighbor expansion within the document)
    const directEntityNames = new Set<string>();
    const hop1TargetNames = new Set<string>();
    const emittedEntityKeys = new Set<string>();

    const pushFact = (
      kind: 'entity' | 'concept',
      labelName: string,
      statement: string,
      score: number,
      uncertain: boolean,
      sources: readonly string[],
    ) => {
      const dedupeKey = `${doc.id}\0${kind}\0${statement}`;
      if (emittedEntityKeys.has(dedupeKey)) return;
      emittedEntityKeys.add(dedupeKey);
      const recordId = safeMdReadRefId(kind, doc.id, labelName);
      const unknown = uncertain || historical;
      const row: OntologyQueryFactRow = {
        match: unknown ? 'unknown' : 'matched',
        statement,
        validity: baseValidity,
        module: { id: doc.id, name: meta.title },
        citation: `[[ontology:${doc.id}/${recordId}@${docVersion}]]`,
        source: {
          recordId,
          version: docVersion,
          label: sources.join(', ') || doc.id,
          kind: 'user',
        },
      };
      if (unknown) scoredUncertain.push({ score, row });
      else scoredFacts.push({ score, row });
    };

    for (const ent of entities) {
      const requestedEntity = entityRef?.label || request.entityId;
      if (requestedEntity && ent.name.trim() !== requestedEntity) continue;
      if (requestedEntity) docHit = true;
      const entityNameScore = scoreAcrossQueries(`${ent.name} ${ent.entityType || ''} ${ent.summary || ''}`);
      const entLower = ent.name.trim().toLowerCase();
      let entDirectHit = entityNameScore > 0;

      for (const rel of ent.relations) {
        const statement = `${ent.name} · ${rel.predicate} · ${rel.target}`;
        const relScore = Math.max(entityNameScore, scoreAcrossQueries(`${ent.name} ${rel.predicate} ${rel.target}`));
        if (requestedEntity || rawModuleId || moduleScore > 0 || relScore > 0) {
          const uncertain = rel.status === '待核对' || rel.status === '推断';
          pushFact('entity', ent.name, statement, relScore, uncertain, rel.sources);
          docHit = true;
          if (relScore > 0 || requestedEntity) entDirectHit = true;
          if (rel.targetKind === 'entity' && rel.target.trim() && hop1TargetNames.size < 20) {
            hop1TargetNames.add(rel.target.trim().toLowerCase());
          }
        }
      }

      for (const fact of ent.facts) {
        const statement = `${ent.name} · ${fact.key} · ${fact.value}`;
        const factScore = Math.max(entityNameScore, scoreAcrossQueries(`${ent.name} ${fact.key} ${fact.value}`));
        if (requestedEntity || rawModuleId || moduleScore > 0 || factScore > 0) {
          const uncertain = fact.status === '待核对' || fact.status === '推断';
          pushFact('entity', ent.name, statement, factScore, uncertain, fact.sources);
          docHit = true;
          if (factScore > 0) entDirectHit = true;
        }
      }

      if (ent.summary && (requestedEntity || rawModuleId || moduleScore > 0 || entityNameScore > 0)) {
        pushFact('entity', ent.name, `${ent.name} · 简介 · ${ent.summary}`, entityNameScore, false, ent.sources);
        docHit = true;
      }

      if (entDirectHit) directEntityNames.add(entLower);
    }

    // 1-hop expansion for entities linked from directly matched entities
    if (!request.entityId && !rawModuleId && hop1TargetNames.size > 0) {
      for (const ent of entities) {
        const entLower = ent.name.trim().toLowerCase();
        const isLinked = hop1TargetNames.has(entLower)
          || ent.relations.some((r) => r.targetKind === 'entity' && directEntityNames.has(r.target.trim().toLowerCase()));
        if (!isLinked) continue;
        for (const rel of ent.relations) {
          const uncertain = rel.status === '待核对' || rel.status === '推断';
          pushFact('entity', ent.name, `${ent.name} · ${rel.predicate} · ${rel.target}`, -1, uncertain, rel.sources);
        }
        for (const fact of ent.facts) {
          const uncertain = fact.status === '待核对' || fact.status === '推断';
          pushFact('entity', ent.name, `${ent.name} · ${fact.key} · ${fact.value}`, -1, uncertain, fact.sources);
        }
        if (ent.summary) {
          pushFact('entity', ent.name, `${ent.name} · 简介 · ${ent.summary}`, -1, false, ent.sources);
        }
      }
    }

    // Concepts
    for (const concept of concepts) {
      const cScore = scoreAcrossQueries(`${concept.name} ${concept.description} ${concept.boundary}`);
      if (!request.entityId && (rawModuleId || moduleScore > 0 || cScore > 0)) {
        const statement = concept.boundary
          ? `${concept.name} · 概念 · ${concept.description}（边界：${concept.boundary}）`
          : `${concept.name} · 概念 · ${concept.description}`;
        pushFact('concept', concept.name, statement, cScore, false, []);
        docHit = true;
      }
    }

    // Rules
    for (const rule of rules) {
      const rScore = scoreAcrossQueries(`${rule.title} ${rule.condition} ${rule.body} ${rule.exception || ''}`);
      if ((!request.entityId && (rawModuleId || moduleScore > 0)) || rScore > 0) {
        docHit = true;
        const condMatch = rule.unconditional
          ? true
          : Boolean(rule.condition) && conditionSignals.some((sig) => scoreText(rule.condition, sig.lower, sig.tokens) > 0);
        const match: OntologyQueryRuleRow['match'] = !historical && (rule.unconditional || condMatch) ? 'matched' : 'unknown';
        const recordId = safeMdReadRefId('rule', doc.id, rule.title);
        scoredRules.push({
          score: rScore + (rule.unconditional ? 1 : 0) + (moduleScore > 0 ? 1 : 0),
          row: {
            name: rule.title,
            requirement: rule.body,
            strength: rule.unconditional ? 'required' : 'default',
            match,
            exception: rule.exception || '',
            ...(rule.condition ? { applicableWhen: [rule.condition] } : {}),
            effect: { kind: 'note' },
            module: { id: doc.id, name: meta.title },
            citation: `[[ontology:${doc.id}/${recordId}@${docVersion}]]`,
            source: {
              recordId,
              version: docVersion,
              label: rule.sources.join(', ') || doc.id,
              kind: 'user',
            },
          },
        });
      }
    }

    if (docHit) {
      matchedModules.push({
        id: doc.id,
        name: meta.title,
        scope: { kind: meta.scope, ...(meta.scopeId ? { id: meta.scopeId } : {}) },
      });
    }
  }

  const byFactOrder = (a: { score: number; row: OntologyQueryFactRow }, b: { score: number; row: OntologyQueryFactRow }) => (
    b.score - a.score || compareText(a.row.citation, b.row.citation)
  );
  const byRuleOrder = (a: { score: number; row: OntologyQueryRuleRow }, b: { score: number; row: OntologyQueryRuleRow }) => {
    const reqRank = (s: OntologyQueryRuleRow['strength']) => (s === 'required' ? 0 : 1);
    const matchRank = (m: OntologyQueryRuleRow['match']) => (m === 'matched' ? 0 : m === 'unknown' ? 1 : 2);
    return b.score - a.score
      || reqRank(a.row.strength) - reqRank(b.row.strength)
      || matchRank(a.row.match) - matchRank(b.row.match)
      || compareText(a.row.citation, b.row.citation);
  };

  scoredFacts.sort(byFactOrder);
  scoredUncertain.sort(byFactOrder);
  scoredRules.sort(byRuleOrder);

  const visibleModulesList = matchedModules.slice(0, limits.maxModules);
  const visibleFacts = scoredFacts.slice(0, limits.maxFacts).map((item) => item.row);
  const visibleUncertainFacts = scoredUncertain.slice(0, limits.maxUncertainFacts).map((item) => item.row);
  const visibleRules = scoredRules.slice(0, limits.maxRules).map((item) => item.row);

  const refMap = new Map<string, OntologyQueryReadRef>();
  for (const fact of [...visibleFacts, ...visibleUncertainFacts]) {
    const key = `${fact.module.id}:${fact.source.recordId}:${fact.source.version}`;
    if (!refMap.has(key)) {
      refMap.set(key, {
        moduleId: fact.module.id,
        recordId: fact.source.recordId,
        recordVersion: fact.source.version,
        kind: fact.source.recordId.startsWith('md-concept:') ? 'definition' : 'entity',
        sourceKind: fact.source.kind,
      });
    }
  }
  for (const rule of visibleRules) {
    const key = `${rule.module.id}:${rule.source.recordId}:${rule.source.version}`;
    if (!refMap.has(key)) {
      refMap.set(key, {
        moduleId: rule.module.id,
        recordId: rule.source.recordId,
        recordVersion: rule.source.version,
        kind: 'rule',
        sourceKind: rule.source.kind,
      });
    }
  }

  const availableModules = !rawModuleId && visibleModulesList.length === 0 && visibleDocs.length > 0
    ? visibleDocs.slice(0, 20).map((doc) => ({
        id: doc.id,
        name: doc.parsed.meta.title,
        scope: { kind: doc.parsed.meta.scope, ...(doc.parsed.meta.scopeId ? { id: doc.parsed.meta.scopeId } : {}) },
      }))
    : undefined;

  return {
    query: request.query,
    at,
    modules: visibleModulesList,
    ...(availableModules ? { availableModules } : {}),
    revision,
    records: [],
    facts: visibleFacts,
    uncertainFacts: visibleUncertainFacts,
    rules: visibleRules,
    conflicts: [],
    conflictsComplete: true,
    searchTruncated: false,
    truncated: {
      facts: Math.max(0, scoredFacts.length - limits.maxFacts),
      uncertainFacts: Math.max(0, scoredUncertain.length - limits.maxUncertainFacts),
      rules: Math.max(0, scoredRules.length - limits.maxRules),
      modules: Math.max(0, matchedModules.length - limits.maxModules),
      records: 0,
    },
    scopeExcluded,
    queryScope: 'task_topic_search_not_owner_inventory',
    sourceCoverage: { complete: !historicalCoverageLimited },
    useBoundary: (options.useBoundary || DEFAULT_TASK_USE_BOUNDARY) + (historicalCoverageLimited
      ? ' ONTOLOGY.md provides the current document version; facts and rules that predate it are unverified.'
      : ''),
    readRefs: [...refMap.values()].slice(0, 150),
  };
}
