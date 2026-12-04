/** Current task access to canonical ontology sources. Committed history is
 * evidence, not a perpetual permission grant. Queries and operation preflight
 * share these checks; neither creates approval credentials while reading. */
import { isDeepStrictEqual } from 'node:util';
import { createAssetSourceAvailability } from '../../recall/asset-source-availability';
import type { RecallAbilityAssetRecord, RecallCandidateRecord } from '../../recall/candidate-service';
import { readRecallCandidate, assertOntologyCandidateSourceContracts } from '../../recall/candidate-service';
import { verifyCandidateFormationForCommittedRead } from '../human-instruction-provenance';
import { isCognitionSourceEnabled, cognitionSourceControlSnapshot } from '../../recall/source-control';
import type { CognitionSourceRef } from '../../recall/source-service';
import { isAssetScopeAllowed, normalizeAbilityAssetScopePolicy } from '../../recall/scope-policy';
import { readRecallJsonRecord } from '../../recall/store';
import { normalizeLearningSourceOrigin, type LearningSourceOriginV1 } from '../../recall/learning-source-origin';
import { evaluateAssetRuntimeEligibility, type AssetRuntimeContext } from '../../cognition/runtime-eligibility';
import { readReviewDecision } from '../review-decision';
import { cognitionCompatibility } from '../../cognition_bridge';
import { loadCognitionStoreSync } from '../../cognition_kernel/store';
import { legacyAssetAliasFor, legacyAssetAliasToAssetRecord, objectToAssetRecord } from '../object-compat';
import { readOntologyDocument } from './service';
import { OntologyError, type OntologyDocument, type OntologyRecord } from './model';
import { ontologyModuleVisibleToTask, type OntologyTaskScopeContext } from './query';

export type OntologySourceAdmission = 'allowed' | 'disabled' | 'unavailable';
export type OntologySourceContext = OntologyTaskScopeContext & AssetRuntimeContext & {
  /** Host-resolved current space: undefined=unknown, null=confirmed no space.
   * Never accepted as model/renderer input or inferred from an absent field. */
  resolvedWorkspaceId?: string | null;
};

/** Agent management keeps legacy owner reads unchanged, but cannot bypass the
 * live source scope of a candidate carrying the new assistant restriction. */
export async function assessOntologyAgentReadSources(userId: string, doc: OntologyDocument, context: OntologySourceContext = {}): Promise<Map<string, OntologySourceAdmission>> {
  return assessSources(userId, doc, context, true);
}

export async function assessOntologySources(userId: string, doc: OntologyDocument, context: OntologySourceContext = {}): Promise<Map<string, OntologySourceAdmission>> {
  return assessSources(userId, doc, context, false);
}

interface SourceAssessment {
  status: OntologySourceAdmission;
  /** Unknown/missing source rows must fail closed; absence cannot prove legacy. */
  assistantRestricted: boolean;
  candidate?: RecallCandidateRecord;
  /** Original approved owner-management semantics, after independent proof. */
  preserveManagement?: boolean;
}
/** Read only the original owning proof branch. Metadata normalization does not
 * authorize; the corresponding committed-read verifier still runs below. */
function candidateLearningOrigin(row: RecallCandidateRecord): {
  origin?: LearningSourceOriginV1; restricted: boolean; originalOwner?: 'human_instruction' | 'nightly';
} {
  const task = row.kstarProvenance as (NonNullable<RecallCandidateRecord['kstarProvenance']> & { sourceOrigin?: unknown }) | undefined;
  const capture = row.captureProvenance;
  const taskOrigin = task?.sourceOrigin;
  const turnOrigin = capture?.sourceOrigin;
  const restricted = row.scopePolicy?.agentIds !== undefined || taskOrigin !== undefined || turnOrigin !== undefined
    || capture?.pipeline === 'conversation_turn' || task?.taskOwnedDraft === true;
  if (row.humanInstructionProvenance && (task || capture)) throw new Error('ambiguous human learning source owner');
  if (!restricted) return { restricted: false };
  if (task && capture) throw new Error('ambiguous learning source owner');
  // These are candidate routes, not authorization by marker/absence. Their
  // original independent committed proof and approval are checked before the
  // route is consumed; nightly also requires its atomic approval scope snapshot.
  if (row.humanInstructionProvenance) return { restricted: true, originalOwner: 'human_instruction' };
  if (!task && capture?.pipeline === 'nightly_conversation' && turnOrigin === undefined)
    return { restricted: true, originalOwner: 'nightly' };
  const origin = normalizeLearningSourceOrigin(task ? taskOrigin : turnOrigin);
  if (!origin || (task ? origin.kind !== 'task' : !capture || capture.pipeline !== 'conversation_turn' || origin.kind !== 'conversation_turn'))
    throw new Error('assistant restriction requires its original source origin');
  if (origin.kind === 'task' && (!task || task.requirementId !== origin.requirementId
    || !isDeepStrictEqual(task.episodeIds, origin.episodeIds))) throw new Error('task source origin membership mismatch');
  const policy = row.scopePolicy;
  if (!isDeepStrictEqual(policy?.agentIds, [origin.assistantId])
    || !isDeepStrictEqual(policy?.workspaceIds, origin.workspaceId === null ? undefined : [origin.workspaceId])
    || !isDeepStrictEqual(policy?.projectIds, origin.projectId === undefined ? undefined : [origin.projectId]))
    throw new Error('learning source scope differs from its original origin');
  return { origin, restricted: true };
}

function originVisibleToContext(origin: LearningSourceOriginV1, context: OntologySourceContext): boolean {
  if (context.agentId !== origin.assistantId || context.resolvedWorkspaceId === undefined
    || context.resolvedWorkspaceId !== origin.workspaceId) return false;
  if (origin.workspaceId === null ? context.workspaceId !== undefined : context.workspaceId !== origin.workspaceId) return false;
  return origin.projectId === undefined || context.projectId === origin.projectId;
}

const linkedCandidate = (record: OntologyRecord, candidateId: string) =>
  record.source.kind === 'candidate' && record.source.recordId === candidateId
  || Boolean(record.source.refs?.some(ref => ref.kind === 'candidate' && ref.id === candidateId));

/** A literal source ID cannot borrow a different record's original approval.
 * Successor facts must follow canonical change/correct history to that unit. */
function candidateOwnsRecord(doc: OntologyDocument, record: OntologyRecord, candidate: RecallCandidateRecord): boolean {
  const handoff = candidate.ontologyHandoff;
  if (!handoff) return false;
  const seen = new Set<string>();
  let current: OntologyRecord | undefined = record;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (handoff.recordIds.includes(current.id) && doc.history.some(row => row.commandId === handoff.commandId
      && row.revision === handoff.ontologyRevision && row.after.id === current!.id && linkedCandidate(row.after, candidate.id))) return true;
    if (current.kind !== 'assertion' || !current.supersedesId || !doc.history.some(row => row.after.id === current!.id
      && ['change', 'correct'].includes(row.intent) && linkedCandidate(row.after, candidate.id))) return false;
    current = doc.records[current.supersedesId];
  }
  return false;
}

async function assessSources(userId: string, doc: OntologyDocument, context: OntologySourceContext, agentManagement: boolean): Promise<Map<string, OntologySourceAdmission>> {
  if (doc.ownerId !== userId) throw new OntologyError('not_authorized', 'ontology owner mismatch');
  const compatibilityRevision = cognitionCompatibility(userId)?.revision;
  const controls = new Map<string, { ref: CognitionSourceRef; snapshot: string }>();
  const enabled = async (ref: CognitionSourceRef) => {
    const key = `${ref.kind}:${ref.id}`;
    if (!controls.has(key)) controls.set(key, { ref, snapshot: cognitionSourceControlSnapshot(userId, ref) });
    return isCognitionSourceEnabled(userId, ref);
  };
  const sourcesAvailable = createAssetSourceAvailability(userId);
  const store = loadCognitionStoreSync(userId);
  const cache = new Map<string, Promise<SourceAssessment>>();
  const requiredSourceGuards: Array<() => void> = [];
  const unavailable = (): SourceAssessment => ({ status: 'unavailable', assistantRestricted: true });
  const asset = (id: string): Promise<SourceAssessment> => {
    const key = `asset:${id}`;
    if (!cache.has(key)) cache.set(key, (async (): Promise<SourceAssessment> => {
      try {
        const object = store.objects?.[id];
        const alias = object ? undefined : legacyAssetAliasFor(store, id);
        const row = object ? objectToAssetRecord(userId, object)
          : alias ? legacyAssetAliasToAssetRecord(userId, alias, store) : undefined;
        if (!row) return unavailable();
        const assistantRestricted = row.scopePolicy?.agentIds !== undefined;
        if (row.ownerId !== userId) return { status: 'disabled', assistantRestricted: true };
        if (agentManagement && !assistantRestricted) return { status: 'allowed', assistantRestricted };
        const result = (status: OntologySourceAdmission) => ({ status, assistantRestricted });
        const raw = store.compatibility?.records?.['ability-assets']?.[id] as { evidenceRefs?: RecallAbilityAssetRecord['evidenceRefs'] } | undefined;
        const evidenceRefs = raw?.evidenceRefs ?? row.evidenceRefs;
        for (const ref of evidenceRefs) if (ref.taxonomyVersion === 2 && !await enabled(ref)) return result('disabled');
        return result(evaluateAssetRuntimeEligibility(row, { ...context, sourceAvailable: context.sourceAvailable !== false && await sourcesAvailable(row), operation: 'inspect' }).accessAllowed ? 'allowed' : 'disabled');
      } catch { return unavailable(); }
    })());
    return cache.get(key)!;
  };
  const candidate = (id: string): Promise<SourceAssessment> => {
    const key = `candidate:${id}`;
    if (!cache.has(key)) cache.set(key, (async (): Promise<SourceAssessment> => {
      try {
        const row = await readRecallCandidate(userId, id);
        if (row.ownerId !== userId || row.id !== id) return { status: 'disabled', assistantRestricted: true };
        if (!['confirmed', 'integrated'].includes(row.status)) return { status: 'disabled', assistantRestricted: true };
        // Verify the original branch BEFORE deciding whether it predates the
        // new origin contract. A forged marker/pipeline cannot select legacy.
        await verifyCandidateFormationForCommittedRead(userId, row);
        // Original atomic alias + paired receipt are corroborating snapshots,
        // never a query-time backfill or a grant inferred from agentIds/absence.
        const requiredSourceGuard = await assertOntologyCandidateSourceContracts(userId, row);
        if (requiredSourceGuard) requiredSourceGuards.push(requiredSourceGuard);
        // Loss of current candidate fields cannot erase the original atomic
        // approval's retained scope. This snapshot is corroborating evidence,
        // never a grant or a proof of sourceOrigin/null/global presence.
        const approvedScopes = Object.values(store.compatibility?.assetAliases ?? {}).filter(alias =>
          alias.ownerId === userId && alias.candidateId === row.id && alias.reviewDecisionId === row.reviewDecisionId
          && alias.legacyAlias === true);
        if (approvedScopes.some(alias => !isDeepStrictEqual(normalizeAbilityAssetScopePolicy(alias.scopePolicy), row.scopePolicy)
          || alias.spaceId !== row.spaceId || alias.scope !== row.suggestedScope)) return unavailable();
        const { origin, restricted: assistantRestricted, originalOwner } = candidateLearningOrigin(row);
        const result = (status: OntologySourceAdmission, preserveManagement = false): SourceAssessment =>
          ({ status, assistantRestricted, candidate: row, ...(preserveManagement ? { preserveManagement } : {}) });
        if (origin && !originVisibleToContext(origin, context)) return result('disabled');
        if (row.status === 'confirmed' && row.promotedAssetId) {
          if (!isAssetScopeAllowed(row.scopePolicy, { ...context, purpose: context.purpose || context.taskText })) return result('disabled');
          const promoted = await asset(row.promotedAssetId);
          return { ...promoted, assistantRestricted: assistantRestricted || promoted.assistantRestricted };
        }
        if (agentManagement && !assistantRestricted) return result('allowed');
        if (row.status !== 'integrated' || row.proposalTarget !== 'ontology' || !row.ontologyHandoff) return result('disabled');
        if (!isAssetScopeAllowed(row.scopePolicy, { ...context, purpose: context.purpose || context.taskText })) return result('disabled');
        for (const ref of [...row.sourceRefs, ...row.evidenceRefs]) if (ref.taxonomyVersion === 2 && !await enabled(ref)) return result('disabled');
        const decision = await readReviewDecision(userId, `recall_candidate:${row.id}`, row.reviewDecisionId!);
        const receipt = doc.receipts[row.ontologyHandoff.commandId];
        if (!decision || decision.decision !== 'integrate_to_ontology'
          || !receipt || receipt.revision !== row.ontologyHandoff.ontologyRevision
          || !isDeepStrictEqual(receipt.changedIds, row.ontologyHandoff.recordIds)) return result('unavailable');
        if (assistantRestricted && (decision.decision_id !== row.reviewDecisionId
          || decision.target_ref !== `recall_candidate:${row.id}` || decision.antecedent_ref !== row.id
          || decision.decision_type !== 'modify')) return result('unavailable');
        if (originalOwner) {
          if (decision.actor !== 'user' || decision.scope !== row.suggestedScope
            || decision.modified_content !== row.judgment
            || decision.idempotency_key !== `ontology-${row.ontologyHandoff.commandId}`) return result('unavailable');
          if (originalOwner === 'nightly') {
            const proof = row.captureProvenance!;
            const originalCapture = await readRecallJsonRecord(userId, 'captures', proof.captureId);
            if (!originalCapture || originalCapture.ownerId !== userId || originalCapture.id !== proof.captureId
              || originalCapture.executionPolicy !== 'nightly' || originalCapture.sourceOrigin !== undefined
              || !['review_ready', 'writing', 'completed'].includes(String(originalCapture.status))
              || !Array.isArray(originalCapture.candidateIds) || !originalCapture.candidateIds.includes(row.id)
              || originalCapture.extractionCompletedAt !== proof.extractionCompletedAt
              || !isDeepStrictEqual(originalCapture.messageIds, proof.messageIds)
              || !isDeepStrictEqual(originalCapture.valueJudgment, proof.valueJudgment)) return result('unavailable');
            // Original canonical approval wrote this scope copy atomically.
            // It is evidence to compare, never a separate permission grant.
            const snapshots = Object.values(store.compatibility?.assetAliases ?? {}).filter(alias =>
              alias.ownerId === userId && alias.candidateId === row.id && alias.reviewDecisionId === row.reviewDecisionId
              && alias.legacyAlias === true && alias.lifecycleStatus === 'user_confirmed_unverified');
            if (snapshots.length !== 1) return result('unavailable');
            const snapshot = snapshots[0];
            const refs = Array.isArray(snapshot.ontologyRefs) ? snapshot.ontologyRefs as Array<{ recordId?: unknown }> : [];
            if (!isDeepStrictEqual(normalizeAbilityAssetScopePolicy(snapshot.scopePolicy), row.scopePolicy)
              || snapshot.spaceId !== row.spaceId || snapshot.scope !== row.suggestedScope
              || !refs.length || refs.some(ref => typeof ref.recordId !== 'string' || !receipt.changedIds.includes(ref.recordId))) return result('unavailable');
          }
          return result('allowed', true);
        }
        return result('allowed');
      } catch { return unavailable(); }
    })());
    return cache.get(key)!;
  };
  const statuses = new Map<string, OntologySourceAdmission>();
  for (const record of Object.values(doc.records)) {
    const results: SourceAssessment[] = [];
    for (const ref of record.source.refs || []) {
      if (ref.kind === 'asset') results.push(await asset(ref.id));
      else if (ref.kind === 'candidate') results.push(await candidate(ref.id));
    }
    if (record.source.kind === 'candidate') results.push(record.source.recordId ? await candidate(record.source.recordId) : unavailable());
    const restricted = results.some(result => result.assistantRestricted);
    // Owner UI omits this mode. Agent reads preserve the old management
    // boundary only for rows that have no new assistant restriction.
    if (results.some(result => result.assistantRestricted && result.candidate && result.candidate.status === 'integrated'
      && !candidateOwnsRecord(doc, record, result.candidate))) {
      statuses.set(record.id, 'unavailable'); continue;
    }
    const sourceStatus: OntologySourceAdmission = results.some(result => result.status === 'disabled') ? 'disabled'
      : results.some(result => result.status === 'unavailable') ? 'unavailable' : 'allowed';
    if (agentManagement && (!restricted || results.every(result => !result.assistantRestricted || result.preserveManagement))) {
      statuses.set(record.id, sourceStatus); continue;
    }
    const module = record.kind === 'module' ? record : doc.records[record.moduleId];
    if (!module || module.kind !== 'module' || module.status !== 'active' || record.status !== 'active'
      || !ontologyModuleVisibleToTask(module, context) || record.access !== 'task' || context.sourceAvailable === false) {
      statuses.set(record.id, 'disabled'); continue;
    }
    statuses.set(record.id, sourceStatus);
  }
  const current = readOntologyDocument(userId);
  // Legacy view adds compatibility records without changing canonical revision;
  // compare only canonical IDs when a query supplied that owner-visible view.
  if (current.revision !== doc.revision || cognitionCompatibility(userId)?.revision !== compatibilityRevision
    || [...controls.values()].some(({ ref, snapshot }) => cognitionSourceControlSnapshot(userId, ref) !== snapshot)
    || Object.entries(current.records).some(([id, record]) => !isDeepStrictEqual(record, doc.records[id])))
    throw new OntologyError('baseline_changed', 'ontology changed during source admission');
  // Cached assessments and every early branch join here after all async reads.
  // Recheck original paired-input/account guards outside per-source catches:
  // stale evidence rejects the read, never an allowed or complete empty view.
  for (const assertCurrent of requiredSourceGuards) assertCurrent();
  return statuses;
}

export function ontologyWithAdmittedSources(doc: OntologyDocument, statuses: ReadonlyMap<string, OntologySourceAdmission>): OntologyDocument {
  const admitted = (record: OntologyRecord) => statuses.get(record.id) === 'allowed'
    && (record.kind === 'module' || statuses.get(record.moduleId) === 'allowed');
  return { ...doc, records: Object.fromEntries(Object.entries(doc.records).filter(([, record]) => admitted(record))),
    history: doc.history.filter(row => Boolean(doc.records[row.after.id]) && admitted(doc.records[row.after.id])
      && row.after.access === 'task' && isDeepStrictEqual(row.after.source, doc.records[row.after.id].source))
      .map(row => row.before && (row.before.access !== 'task' || !isDeepStrictEqual(row.before.source, row.after.source))
        ? { ...row, before: undefined } : row) };
}
