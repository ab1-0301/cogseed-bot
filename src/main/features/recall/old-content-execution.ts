/** User-confirmed commit for a host-validated old-content plan.
 * Assets and the candidate receipt share one cognition dependency commit; the
 * legacy related-asset merge path is not used because it is not atomic. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { cognitionCompatibility, withCognitionSourceDependency, withCognitionTransition } from '../cognition_bridge';
import { prepareCognitionAssetEdit } from '../cognition/edit-service';
import { readOntologyDocument } from '../cognition/ontology/service';
import { writeReviewDecision } from '../cognition/review-decision';
import { assertNotForbiddenToPersist } from '../../util/cognition-sensitivity';
import { createLogger } from '../../logger';
import { listAbilityAssets, abilityAssetActiveVersion, readAbilityAsset, readAbilityAssetVersionSnapshot,
  reconcilePersonalProfileProjection } from './asset-service';
import { withPendingAssetVersion, withAssetVersionMetadata } from './asset-version-journal';
import { readRecallCandidate, withRecallCandidatePromotionLock, type RecallAbilityAssetRecord } from './candidate-service';
import { type FormationOldContentPlan, type FormationOldContentPlanItem, type OldContentReceipt,
  oldContentReceiptSchema } from './formation-old-content';
import { validatePromotionByAssetType } from './formal-assets/promotion';
import { readRecallJsonRecord, updateRecallJsonRecord } from './store';
import { notifyCognitionWrite } from './store-events';
import type { RecallJsonRecord } from './types';

const log = createLogger('recall.old-content-execution');
const clean = (row: Record<string, unknown>) => {
  const { pendingVersionSnapshots: _pending, ...rest } = row;
  return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
};
function planDigest(plan: FormationOldContentPlan): string {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}
function nextVersion(version: string): string {
  const value = Number(version);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('invalid old-content target version');
  return String(value + 1);
}
function sameBoundary(left: RecallAbilityAssetRecord, right: RecallAbilityAssetRecord): boolean {
  const boundary = (asset: RecallAbilityAssetRecord) => JSON.stringify({
    type: asset.type,
    scope: asset.scope,
    policy: Object.fromEntries(Object.entries(asset.scopePolicy || {}).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, values]) => [key, [...(Array.isArray(values) ? values : [])].sort()])),
  });
  return boundary(left) === boundary(right);
}

interface PlannedAsset { head: RecallAbilityAssetRecord; rawHead: RecallJsonRecord; content: RecallAbilityAssetRecord }
interface PreparedOldContent {
  plan: FormationOldContentPlan;
  digest: string;
  assets: Map<string, PlannedAsset>;
  changed: Map<string, RecallAbilityAssetRecord>;
  receiptItems: OldContentReceipt['items'];
}
async function readPlannedAsset(userId: string, assetId: string, expectedVersion: string): Promise<PlannedAsset> {
  const head = await prepareCognitionAssetEdit(userId, assetId);
  const active = abilityAssetActiveVersion(head);
  if (active !== expectedVersion) throw new Error('old-content asset version changed');
  if (!['active', 'paused'].includes(head.status)) throw new Error('old-content asset is not editable');
  const snapshot = active === head.version ? head : await readAbilityAssetVersionSnapshot(userId, assetId, active);
  if (!snapshot) throw new Error('old-content active version unavailable');
  const content = { ...head, ...snapshot, version: head.version, activeVersion: active, status: head.status,
    scope: head.scope, scopePolicy: head.scopePolicy } as RecallAbilityAssetRecord;
  return { head, rawHead: (await readRecallJsonRecord(userId, 'ability-assets', assetId))!, content };
}
async function assertUnreferencedForDelete(userId: string, assetId: string): Promise<void> {
  const others = (await listAbilityAssets(userId)).filter(asset => asset.id !== assetId && ['active', 'paused'].includes(asset.status));
  if (others.some(asset => asset.relations?.some(ref => ref.assetId === assetId) || asset.derivedFrom?.includes(assetId)))
    throw new Error('old-content delete target is referenced');
  const doc = readOntologyDocument(userId);
  if (Object.values(doc.records).some(record => record.status === 'active'
    && record.source?.refs?.some(ref => ref.kind === 'asset' && ref.id === assetId)))
    throw new Error('old-content delete target is referenced');
}

async function prepareOldContentCommit(userId: string, candidateId: string): Promise<PreparedOldContent> {
  if (cognitionCompatibility(userId)?.mode !== 'unified')
    throw new Error('old-content commit requires unified cognition storage');
  const candidate = await readRecallCandidate(userId, candidateId);
  if (!['pending_review', 'deferred'].includes(candidate.status)) throw new Error('old-content candidate is not confirmable');
  if (candidate.oldContentReceipt) throw new Error('old-content plan was already committed');
  const plan = candidate.oldContentPlan;
  if (!plan || plan.status !== 'ready' || !plan.items.length) throw new Error('old-content plan is not executable');
  if (plan.unresolved.length) throw new Error('old-content plan still has unresolved decisions');
  const digest = planDigest(plan);
  const assets = new Map<string, PlannedAsset>();
  for (const assetId of plan.assetIds) {
    const expected = plan.baselineVersions[assetId];
    if (!expected) throw new Error('old-content baseline is incomplete');
    assets.set(assetId, await readPlannedAsset(userId, assetId, expected));
  }
  const now = new Date().toISOString();
  const changed = new Map<string, RecallAbilityAssetRecord>();
  const receiptItems: OldContentReceipt['items'] = [];
  const claim = (item: FormationOldContentPlanItem) => {
    if (item.action !== 'merge') return;
    if (!item.targetAssetId || !item.merged) throw new Error('old-content merge is incomplete');
    const target = assets.get(item.targetAssetId);
    if (!target) throw new Error('old-content merge target unavailable');
    for (const assetId of item.assetIds) {
      const asset = assets.get(assetId);
      if (!asset) throw new Error('old-content merge source unavailable');
      if (!sameBoundary(target.content, asset.content)) throw new Error('old-content merge boundaries changed');
    }
    const content = { ...target.head, statement: item.merged.statement,
      ...(item.merged.applicableWhen !== undefined ? { applicableWhen: item.merged.applicableWhen } : {}),
      ...(item.merged.forbiddenWhen !== undefined ? { forbiddenWhen: item.merged.forbiddenWhen } : {}) };
    if (item.merged.applicableWhen?.length === 0) delete content.applicableWhen;
    if (item.merged.forbiddenWhen?.length === 0) delete content.forbiddenWhen;
    const validation = validatePromotionByAssetType({ judgment: content.statement, summary: target.head.title,
      value: target.head.value, suggestedType: target.head.type, suggestedScope: target.head.scope,
      suggestedAction: 'create', applicableWhen: content.applicableWhen, forbiddenWhen: content.forbiddenWhen }, { actor: 'user' });
    if (!validation.ok) throw new Error('old-content merged body is invalid');
    assertNotForbiddenToPersist([content.statement, ...(content.applicableWhen || []), ...(content.forbiddenWhen || [])]);
    const bodyChanged = content.statement !== target.content.statement
      || JSON.stringify(content.applicableWhen ?? null) !== JSON.stringify(target.content.applicableWhen ?? null)
      || JSON.stringify(content.forbiddenWhen ?? null) !== JSON.stringify(target.content.forbiddenWhen ?? null);
    let targetVersion = target.head.version;
    if (bodyChanged) {
      const sourceRows = item.assetIds.filter(id => id !== item.targetAssetId).map(id => assets.get(id)!);
      const evidenceRefs = [...target.content.evidenceRefs,
        ...sourceRows.flatMap(row => row.content.evidenceRefs)];
      const relationRows = [...(target.content.relations || []), ...sourceRows.flatMap(row => row.content.relations || [])];
      const derived = [...new Set([...(target.content.derivedFrom || []), ...item.assetIds.filter(id => id !== item.targetAssetId)])];
      targetVersion = nextVersion(target.head.version);
      const next: RecallAbilityAssetRecord = {
        ...content,
        evidenceRefs: [...new Map(evidenceRefs.map(ref => [`${ref.kind}:${ref.subtype || ''}:${ref.id}`, ref])).values()],
        relations: [...new Map(relationRows.filter(ref => !item.assetIds.includes(ref.assetId))
          .map(ref => [`${ref.kind}:${ref.assetId}`, ref])).values()],
        ...(derived.length ? { derivedFrom: derived } : {}),
        version: targetVersion,
        activeVersion: targetVersion,
        updatedAt: now,
      };
      changed.set(target.head.id, next);
    }
    for (const sourceId of item.assetIds.filter(id => id !== item.targetAssetId)) {
      const source = assets.get(sourceId)!;
      changed.set(sourceId, { ...source.head, status: 'archived', mergedIntoAssetId: target.head.id, updatedAt: now });
    }
    receiptItems.push({ itemId: item.itemId, action: 'merge', status: 'applied', assetIds: [...item.assetIds],
      targetAssetId: target.head.id, targetVersion,
      archivedIds: item.assetIds.filter(id => id !== item.targetAssetId) });
  };
  for (const item of plan.items) {
    if (item.action === 'merge') { claim(item); continue; }
    const assetId = item.assetIds[0], asset = assets.get(assetId);
    if (!asset) throw new Error('old-content asset unavailable');
    if (item.action === 'keep') {
      receiptItems.push({ itemId: item.itemId, action: 'keep', status: 'kept', assetIds: [assetId] });
    } else if (item.action === 'archive') {
      changed.set(assetId, { ...asset.head, status: 'archived', updatedAt: now });
      receiptItems.push({ itemId: item.itemId, action: 'archive', status: 'applied', assetIds: [assetId],
        archivedIds: [assetId] });
    } else {
      await assertUnreferencedForDelete(userId, assetId);
      changed.set(assetId, { ...asset.head, status: 'deleted', deletedAt: now, updatedAt: now });
      receiptItems.push({ itemId: item.itemId, action: 'delete', status: 'applied', assetIds: [assetId],
        deletedIds: [assetId] });
    }
  }
  if (receiptItems.length !== plan.items.length) throw new Error('old-content plan execution is incomplete');
  return { plan, digest, assets, changed, receiptItems };
}

/** Apply every item in a ready plan as one reviewable commit. */
export async function confirmOldContentPlan(userId: string, candidateId: string): Promise<{
  candidate: Awaited<ReturnType<typeof readRecallCandidate>>; receipt: OldContentReceipt; duplicate?: true;
}> {
  return withRecallCandidatePromotionLock(userId, () => withCognitionTransition(userId, async () => {
    const before = await readRecallCandidate(userId, candidateId);
    if (before.oldContentReceipt) {
      return { candidate: before, receipt: before.oldContentReceipt, duplicate: true as const };
    }
    const prepared = await prepareOldContentCommit(userId, candidateId);
    const decision = await writeReviewDecision(userId, {
      targetRef: `recall_candidate:${candidateId}`, decisionType: 'modify', decision: 'apply_old_content_plan',
      actor: 'user', reason: '用户确认旧内容整理方案。',
      idempotencyKey: `old-content-${candidateId}-${prepared.digest.slice(0, 32)}`,
    });
    const now = new Date().toISOString();
    const receipt: OldContentReceipt = oldContentReceiptSchema.parse({
      schemaVersion: 1, planDigest: prepared.digest, decisionId: decision.decision_id, committedAt: now,
      items: prepared.receiptItems,
    });
    const reviewedAssets = new Map([...prepared.changed].map(([assetId, asset]) => {
      const current = prepared.assets.get(assetId)?.head;
      return [assetId, { ...asset, reviewDecisionId: decision.decision_id,
        appliedReviewDecisionIds: [...new Set([...(current?.appliedReviewDecisionIds || []), decision.decision_id])],
        sourceCandidateIds: [...new Set([...(current?.sourceCandidateIds || []), candidateId])] }];
    }));
    const rawCandidate = await readRecallJsonRecord(userId, 'candidates', candidateId);
    const rawAssets = new Map([...prepared.assets].map(([id, row]) => [id, row.rawHead]));
    await withAssetVersionMetadata({ actor: 'user', reason: '旧内容整理方案确认' }, () =>
      withCognitionSourceDependency(userId, 'candidates', (store, record) => {
        if (record.id !== candidateId || !record.oldContentReceipt
          || (record.oldContentReceipt as OldContentReceipt).planDigest !== prepared.digest)
          throw new Error('invalid old-content commit');
        const records = store.compatibility!.records;
        if (!isDeepStrictEqual(clean(records.candidates[candidateId]), clean(rawCandidate!)))
          throw new Error('old-content candidate changed');
        for (const [assetId, raw] of rawAssets) {
          if (!isDeepStrictEqual(clean(records['ability-assets'][assetId] || {}), clean(raw)))
            throw new Error('old-content asset changed at commit');
        }
        for (const asset of reviewedAssets.values()) {
          const current = records['ability-assets'][asset.id] as RecallJsonRecord | undefined;
          records['ability-assets'][asset.id] = withPendingAssetVersion(current, asset as unknown as RecallJsonRecord);
        }
        return { records: { 'ability-assets': [...reviewedAssets.keys()] } };
      }, () => updateRecallJsonRecord(userId, 'candidates', candidateId, current => {
        if (!current || !isDeepStrictEqual(clean(current), clean(rawCandidate!)))
          throw new Error('old-content candidate changed');
        return { ...current, oldContentReceipt: receipt, updatedAt: now };
      })));
    reviewedAssets.forEach((_asset, assetId) => notifyCognitionWrite(userId, 'ability-assets', 'update', assetId));
    // Profile projection is derived state outside the atomic source commit;
    // failure is logged and repaired later rather than hiding a completed commit.
    for (const assetId of reviewedAssets.keys()) {
      try {
        const asset = await readAbilityAsset(userId, assetId);
        if (asset.type === 'personal') await reconcilePersonalProfileProjection(userId, asset);
      } catch (error) {
        log.warn('old-content profile projection degraded', { assetId,
          error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
      }
    }
    return { candidate: await readRecallCandidate(userId, candidateId), receipt };
  }));
}
