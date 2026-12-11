import { validOntologyRecordRefId, type OntologyQueryReadRef } from '../ontology/query-receipt';
import { ontologyUsageCitation } from '../ontology/usage-receipt';
import type { OntologySourceContext } from '../ontology/source-admission';
import { queryOntologyMdByTopic, type OntologyMdTopicQueryResult } from './query';

/** Only the host's current conversation can establish an explicit workspace. */
export function ontologyMdTaskContext(context: OntologySourceContext = {}) {
  const workspaceId = typeof context.resolvedWorkspaceId === 'string'
    && context.workspaceId === context.resolvedWorkspaceId ? context.resolvedWorkspaceId : undefined;
  const confirmedSpace = (context.workspaceId ?? null) === context.resolvedWorkspaceId ? context.resolvedWorkspaceId : undefined;
  return {
    ...(context.agentId ? { agentId: context.agentId } : {}),
    ...(confirmedSpace !== undefined ? { resolvedWorkspaceId: confirmedSpace } : {}),
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  };
}

export function readOntologyMdTaskTopic(userId: string, query: string, moduleId: string | undefined,
  context: OntologySourceContext, ruleTitle?: string) {
  const result = queryOntologyMdByTopic(userId, { query, moduleId, context: ontologyMdTaskContext(context), ruleTitle });
  return {
    ...result,
    modules: result.modules.map(row => ({ ...row, recordId: `md:${row.id}` })),
    availableModules: result.availableModules.map(row => ({ ...row, recordId: `md:${row.id}` })),
    rules: result.rules.map(row => {
      const recordId = `md-rule:${row.ontologyId}:${row.title}`;
      return {
        ...row, recordId,
        ...(validOntologyRecordRefId(recordId) ? { citation: ontologyUsageCitation(row.ontologyId, recordId, row.version) } : {}),
      };
    }),
    entities: result.entities.map(row => ({ ...row, recordId: `md-entity:${row.ontologyId}:${row.name}` })),
    concepts: result.concepts.map(row => ({ ...row, recordId: `md-concept:${row.ontologyId}:${row.name}` })),
  };
}

export function boundOntologyMdTaskTopic(result: ReturnType<typeof readOntologyMdTaskTopic>, maxChars: number) {
  const bounded = { ...result };
  const sections = ['sources', 'availableModules', 'issues', 'concepts', 'entities', 'rules', 'modules'] as const;
  const truncated: Partial<Record<(typeof sections)[number], number>> = {};
  for (const key of sections) {
    while (bounded[key].length && JSON.stringify(bounded).length > maxChars) {
      const keep = Math.floor(bounded[key].length / 2);
      truncated[key] = (truncated[key] ?? 0) + bounded[key].length - keep;
      Object.assign(bounded, { [key]: bounded[key].slice(0, keep) });
    }
  }
  return { ...bounded, truncated };
}

export function ontologyMdReadRef(moduleId: string, recordId: string, version: number,
  kind: OntologyQueryReadRef['kind']): OntologyQueryReadRef | undefined {
  if (!/^md(?:-(?:rule|entity|concept))?:[A-Za-z0-9_-]{1,120}(?::[^\u0000-\u001f\u007f/\\]{1,160})?$/.test(recordId)) return undefined;
  return { moduleId, recordId, recordVersion: version, kind, sourceKind: 'user' };
}

/** Receipt references are derived from the exact rows prepared for delivery. */
export function ontologyMdTopicRefs(result: OntologyMdTopicQueryResult): OntologyQueryReadRef[] {
  const versions = new Map(result.modules.map(row => [row.id, row.version]));
  const refs = [
    ...result.rules.map(row => ontologyMdReadRef(row.ontologyId, `md-rule:${row.ontologyId}:${row.title}`, row.version, 'rule')),
    ...result.entities.map(row => {
      const version = versions.get(row.ontologyId);
      return version === undefined ? undefined : ontologyMdReadRef(row.ontologyId, `md-entity:${row.ontologyId}:${row.name}`, version, 'entity');
    }),
    ...result.concepts.map(row => {
      const version = versions.get(row.ontologyId);
      return version === undefined ? undefined : ontologyMdReadRef(row.ontologyId, `md-concept:${row.ontologyId}:${row.name}`, version, 'definition');
    }),
  ];
  return refs.filter((row): row is OntologyQueryReadRef => Boolean(row));
}
