/** 本体候选确认后的管理别名：只存身份、类型、范围、证据与链接，
 *  正文/条件由本体记录实时合成。这样新本体知识仍可进入 recall 选择、
 *  citation 与投影，但不会重新引入第二份知识正文。 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { safeId } from '../../../storage';
import { normalizeAutomaticLearningSourceContract } from '../../recall/learning-source-origin';

import type { CognitionStoreDocument } from '../../cognition_kernel/object-model';
import type { OntologyDocument, OntologyRecord } from './model';
import type { RecallCandidateRecord, RecallCaptureReceiptBinding } from '../../recall/candidate-service';

/** Existing source markers and original approval snapshots identify this lane;
 * agentIds also belong to genuine old/human scope and never classify a row new. */
export function ontologyCandidateRequiresSourceContract(candidate: RecallCandidateRecord,
  aliases: readonly Record<string, unknown>[] = []): boolean {
  return candidate.kstarProvenance?.taskOwnedDraft === true || candidate.kstarProvenance?.sourceOrigin !== undefined
    || candidate.captureProvenance?.sourceOrigin !== undefined || candidate.captureProvenance?.pipeline === 'conversation_turn'
    || Object.values(candidate.captureReceiptBindings ?? {}).some(row => row.sourceContract !== undefined)
    || aliases.some(alias => alias.captureReceiptBindings !== undefined);
}

/** Metadata snapshot only. Approval freezes exactly these keys; the original
 * candidate owner validates every selected independent receipt/source/payload. */
export function ontologyCandidateSourceBindingSnapshot(candidate: RecallCandidateRecord,
  approvedKeys?: readonly string[]): Record<string, RecallCaptureReceiptBinding> {
  const bindings = candidate.captureReceiptBindings;
  const keys = approvedKeys ?? candidate.captureReceiptKeys;
  if (!candidate.captureKey || !safeId(candidate.captureKey) || !bindings || typeof bindings !== 'object'
    || Array.isArray(bindings) || !Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length
    || !keys.includes(candidate.captureKey) || (!approvedKeys && Object.keys(bindings).length !== keys.length)
    || keys.some(key => !safeId(key) || key.length > 160 || !Object.hasOwn(bindings, key)
      || !candidate.captureReceiptKeys?.includes(key)))
    throw new Error('ontology source contract original key set unavailable');
  const snapshot: Record<string, RecallCaptureReceiptBinding> = {};
  for (const key of keys) {
    const binding = bindings[key];
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)
      || !/^[a-f0-9]{64}$/.test(binding.sourceRevision) || !/^[a-f0-9]{64}$/.test(binding.payloadDigest)
      || !normalizeAutomaticLearningSourceContract(binding.sourceContract)
      || Boolean(binding.kstarProvenance) === Boolean(binding.captureProvenance))
      throw new Error('ontology original source contract binding proof unavailable');
    snapshot[key] = structuredClone(binding);
  }
  return snapshot;
}

function aliasIdFor(candidate: RecallCandidateRecord): string {
  return `aa-${createHash('sha256').update(`${candidate.id}\n${candidate.reviewDecisionId || candidate.id}`).digest('hex').slice(0, 24)}`;
}

type KnowledgeRecord = Extract<OntologyRecord, { kind: 'rule' }> | Extract<OntologyRecord, { kind: 'assertion' }>;

function isKnowledgeRecord(record: OntologyRecord): record is KnowledgeRecord {
  return record.kind === 'rule' || record.kind === 'assertion';
}

export function attachOntologyCandidateAlias(
  store: Pick<CognitionStoreDocument, 'compatibility'>,
  candidate: RecallCandidateRecord,
  changedIds: readonly string[],
  document: OntologyDocument,
  actor: 'user' | 'system',
): string | undefined {
  const compatibility = store.compatibility;
  const previous = compatibility?.assetAliases?.[aliasIdFor(candidate)];
  const required = ontologyCandidateRequiresSourceContract(candidate, previous ? [previous] : []);
  if (!compatibility) {
    if (required) throw new Error('ontology source contract approval store unavailable');
    return undefined;
  }
  const approvedKeys = previous?.captureReceiptBindings && typeof previous.captureReceiptBindings === 'object'
    ? Object.keys(previous.captureReceiptBindings) : undefined;
  const sourceBindings = required ? ontologyCandidateSourceBindingSnapshot(candidate, approvedKeys) : undefined;
  if (previous?.captureReceiptBindings !== undefined) {
    if (typeof previous.id !== 'string' || !safeId(previous.id) || previous.id !== aliasIdFor(candidate)
      || !isDeepStrictEqual(previous.captureReceiptBindings, sourceBindings)
      || previous.ownerId !== candidate.ownerId || !isDeepStrictEqual(previous.scopePolicy, candidate.scopePolicy)
      || previous.spaceId !== candidate.spaceId || previous.scope !== candidate.suggestedScope)
      throw new Error('ontology approved source contract snapshot conflict');
    // An incoming source or retry cannot append approval keys/evidence/scope.
    return previous.id;
  }
  const records = changedIds
    .map((id) => document.records[id])
    .filter((record): record is KnowledgeRecord => Boolean(record) && isKnowledgeRecord(record));
  if (!records.length) return undefined;
  const primary = records.find((record) => record.kind === 'rule') ?? records[0];
  const id = aliasIdFor(candidate);
  const now = new Date().toISOString();
  compatibility.assetAliases = compatibility.assetAliases ?? {};
  compatibility.assetAliases[id] = {
    schemaVersion: 2,
    ownerId: candidate.ownerId,
    id,
    candidateId: candidate.id,
    reviewDecisionId: candidate.reviewDecisionId ?? '',
    ...(sourceBindings ? { captureReceiptBindings: sourceBindings } : {}),
    type: candidate.suggestedType,
    title: candidate.summary || primary.id,
    scope: candidate.suggestedScope,
    ...(candidate.scopePolicy ? { scopePolicy: candidate.scopePolicy } : {}),
    ...(candidate.spaceId ? { spaceId: candidate.spaceId } : {}),
    ...(candidate.contentCategory ? { contentCategory: candidate.contentCategory } : {}),
    status: 'active',
    version: '1',
    activeVersion: '1',
    lifecycleStatus: actor === 'system' ? 'automatically_extracted_unverified' : 'user_confirmed_unverified',
    maturity: 'bud',
    evidenceRefs: candidate.evidenceRefs,
    origin: 'import',
    createdAt: candidate.createdAt || now,
    updatedAt: now,
    recordId: primary.id,
    ontologyRefs: records.map((record) => ({
      groupId: record.moduleId,
      moduleId: record.moduleId,
      recordId: record.id,
      versionPolicy: 'current',
    })),
    legacyAlias: true,
  };
  return id;
}
