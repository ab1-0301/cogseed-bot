/** Compare source visibility with the ontology task boundary. Agent restrictions
 * remain on the canonical candidate; this only checks representability, never
 * approval. Task/Agent reads must still assess the current candidate sources. */
import { isDeepStrictEqual } from 'node:util';
import { normalizeLearningSourceOrigin, type LearningSourceOriginV1 } from '../../recall/learning-source-origin';
import type { OntologyDocument, OntologyRecord } from './model';
import { normalizeAbilityAssetScopePolicy, type RecallAbilityAssetScopePolicy } from '../../recall/scope-policy';
export function ontologyScopeViolations(doc: OntologyDocument, records: OntologyRecord[], input?: RecallAbilityAssetScopePolicy, sourceOrigin?: LearningSourceOriginV1): string[] {
  const policy = normalizeAbilityAssetScopePolicy(input);
  if (!policy) return [];
  let origin: LearningSourceOriginV1 | undefined;
  try { origin = normalizeLearningSourceOrigin(sourceOrigin); } catch { /* malformed supplied origin remains blocked */ }
  return records.filter(record => {
    const module = record.kind === 'module' ? record : doc.records[record.moduleId];
    if (record.status !== 'active' || module?.status !== 'active') return false;
    if (record.access === 'owner_only' || module?.access === 'owner_only') return false;
    if (!module || module.kind !== 'module') return true;
    if (Object.keys(policy).some(key => !['projectIds', 'workspaceIds', 'agentIds'].includes(key))) return true;
    if (policy.agentIds !== undefined) {
      // A field on a model proposal cannot grant access. Only a permanent
      // candidate source can carry the restriction to live admission checks.
      const candidateBound = record.source.kind === 'candidate' && Boolean(record.source.recordId)
        || record.source.refs?.some(ref => ref.kind === 'candidate' && Boolean(ref.id));
      if (!candidateBound || !policy.agentIds.length) return true;
      if (sourceOrigin !== undefined) {
        // This is a representation check, never source/approval authority.
        // Callers supply the original owner-verified origin; every live read
        // still revalidates the permanent candidate and its approved sources.
        if (!origin || !isDeepStrictEqual(policy.agentIds, [origin.assistantId])
          || !isDeepStrictEqual(policy.workspaceIds, origin.workspaceId === null ? undefined : [origin.workspaceId])
          || !isDeepStrictEqual(policy.projectIds, origin.projectId === undefined ? undefined : [origin.projectId])) return true;
        if (module.scope.kind === 'personal') return origin.workspaceId !== null || origin.projectId !== undefined;
        if (module.scope.kind === 'workspace') return origin.workspaceId === null || module.scope.id !== origin.workspaceId;
        if (module.scope.kind === 'project') return origin.projectId === undefined || module.scope.id !== origin.projectId;
        return true;
      }
      if (!policy.workspaceIds?.length) return true;
    }
    if (policy.projectIds !== undefined && (module.scope.kind !== 'project' || !policy.projectIds.includes(module.scope.id!))) return true;
    if (policy.workspaceIds !== undefined && (module.scope.kind !== 'workspace' || !policy.workspaceIds.includes(module.scope.id!))) return true;
    return false;
  }).map(record => `ontology_scope_exceeds_cognition:${record.id}`);
}
