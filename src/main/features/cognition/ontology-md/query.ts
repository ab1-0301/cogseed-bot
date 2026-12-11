/**
 * Clean Markdown-first Ontology query & inventory reader for `cognition_ontology_query`.
 * Enforces `access` (`task` vs `owner_only`) and `scope` (`personal` / `project` / `workspace`)
 * consistently with L1 standing injection, returning concise human-readable & machine-usable results.
 */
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
  concepts: Array<OntologyMdConcept & { ontologyId: string; ontologyTitle: string }>;
  entities: Array<OntologyMdEntity & { ontologyId: string; ontologyTitle: string }>;
  rules: Array<OntologyMdRule & { ontologyId: string; ontologyTitle: string; version: number }>;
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

  const conceptHits: Array<{ score: number; item: OntologyMdConcept & { ontologyId: string; ontologyTitle: string } }> = [];
  const entityHits: Array<{ score: number; item: OntologyMdEntity & { ontologyId: string; ontologyTitle: string } }> = [];
  const ruleHits: Array<{ score: number; item: OntologyMdRule & { ontologyId: string; ontologyTitle: string; version: number } }> = [];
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
        ruleHits.push({ score: 1, item: { ...rule, ontologyId: doc.id, ontologyTitle: meta.title, version: meta.version } });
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
        conceptHits.push({ score: s + (moduleScore > 0 ? 1 : 0), item: { ...concept, ontologyId: doc.id, ontologyTitle: meta.title } });
        docHasSectionHit = true;
      }
    }

    for (const entity of doc.parsed.entities) {
      const relText = entity.relations.map((r) => `${r.predicate} ${r.target} ${r.status || ''}`).join(' ');
      const factText = entity.facts.map((f) => `${f.key} ${f.value} ${f.status || ''}`).join(' ');
      const s = scoreText(`${entity.name} ${entity.entityType || ''} ${entity.summary || ''} ${relText} ${factText}`, queryLower, tokens);
      if (s > 0 || (wantedId && doc.id === wantedId)) {
        entityHits.push({ score: s + (moduleScore > 0 ? 1 : 0), item: { ...entity, ontologyId: doc.id, ontologyTitle: meta.title } });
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
          item: { ...rule, ontologyId: doc.id, ontologyTitle: meta.title, version: meta.version },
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
  };
}
