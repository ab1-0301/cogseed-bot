/** Pure planning for an independent old-content plan. It never reads storage or
 * writes assets; the service supplies current records and commits the result. */
import { createHash } from 'node:crypto';
import { validatePromotionByAssetType } from './formal-assets/promotion';
import { assertNotForbiddenToPersist } from '../../util/cognition-sensitivity';
import type { RecallAbilityAssetRecord } from './candidate-service';
import { type OldContentExecutionItem, type OldContentPlanItem, type OldContentPlanRecord,
  effectiveOldContentAction, oldContentPlanDigest } from './old-content-plan-contract';

export interface PlannedOldContent {
  executionId: string;
  digest: string;
  changes: Map<string, RecallAbilityAssetRecord>;
  receiptItems: OldContentExecutionItem[];
  blockers: string[];
  anchorId?: string;
}
const clean = (value: Record<string, unknown>) => {
  const { pendingVersionSnapshots: _pending, ...rest } = value;
  return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
};
const nextVersion = (version: string): string => {
  const value = Number(version);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('invalid old-content target version');
  return String(value + 1);
};
const activeVersion = (asset: Pick<RecallAbilityAssetRecord, 'activeVersion' | 'version'>): string =>
  String(asset.activeVersion || asset.version);
const sameBoundary = (left: RecallAbilityAssetRecord, right: RecallAbilityAssetRecord): boolean => {
  const boundary = (asset: RecallAbilityAssetRecord) => JSON.stringify({
    type: asset.type, scope: asset.scope,
    policy: Object.fromEntries(Object.entries(asset.scopePolicy || {}).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, values]) => [key, [...(Array.isArray(values) ? values : [])].sort()])),
  });
  return boundary(left) === boundary(right);
};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function mergeTarget(target: RecallAbilityAssetRecord, sources: RecallAbilityAssetRecord[],
  item: OldContentPlanItem, now: string): { record: RecallAbilityAssetRecord; version: string } {
  if (!item.targetAssetId || !item.merged) throw new Error('old-content merge is incomplete');
  const statement = item.merged.statement;
  const applicableWhen = item.merged.applicableWhen;
  const forbiddenWhen = item.merged.forbiddenWhen;
  const content = {
    ...target,
    statement,
    ...(applicableWhen !== undefined ? { applicableWhen } : {}),
    ...(forbiddenWhen !== undefined ? { forbiddenWhen } : {}),
  };
  if (applicableWhen?.length === 0) delete content.applicableWhen;
  if (forbiddenWhen?.length === 0) delete content.forbiddenWhen;
  const validation = validatePromotionByAssetType({
    judgment: content.statement, summary: target.title, value: target.value,
    suggestedType: target.type, suggestedScope: target.scope, suggestedAction: 'create',
    applicableWhen: content.applicableWhen, forbiddenWhen: content.forbiddenWhen,
  }, { actor: 'user' });
  if (!validation.ok) throw new Error('old-content merged body is invalid');
  assertNotForbiddenToPersist([content.statement, ...(content.applicableWhen || []), ...(content.forbiddenWhen || [])]);
  const bodyChanged = content.statement !== target.statement
    || JSON.stringify(content.applicableWhen ?? null) !== JSON.stringify(target.applicableWhen ?? null)
    || JSON.stringify(content.forbiddenWhen ?? null) !== JSON.stringify(target.forbiddenWhen ?? null);
  if (!bodyChanged) return { record: target, version: target.version };
  const evidenceRefs = [...target.evidenceRefs, ...sources.flatMap(source => source.evidenceRefs)];
  const relations = [...(target.relations || []), ...sources.flatMap(source => source.relations || [])];
  const derivedFrom = [...new Set([...(target.derivedFrom || []),
    ...sources.map(source => source.id)])];
  const next: RecallAbilityAssetRecord = {
    ...content,
    evidenceRefs: [...new Map(evidenceRefs.map(ref => [`${ref.kind}:${ref.subtype || ''}:${ref.id}`, ref])).values()],
    relations: [...new Map(relations.filter(ref => !sources.some(source => source.id === ref.assetId))
      .map(ref => [`${ref.kind}:${ref.assetId}`, ref])).values()],
    ...(derivedFrom.length ? { derivedFrom } : {}),
    version: nextVersion(target.version),
    activeVersion: nextVersion(target.version),
    updatedAt: now,
  };
  return { record: next, version: next.version };
}

/** Build every mutation and receipt item from a ready plan. Blockers keep the
 * caller from writing anything; they are not silently repaired. */
export function planOldContentChanges(plan: OldContentPlanRecord,
  assets: readonly RecallAbilityAssetRecord[], now = new Date().toISOString()): PlannedOldContent {
  const blockers: string[] = [];
  if (plan.status !== 'ready') blockers.push(`plan_status:${plan.status}`);
  if (plan.unresolved.some(item => !item.resolution)) blockers.push('unresolved_items');
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  for (const assetId of plan.assetIds) {
    const asset = byId.get(assetId);
    if (!asset) { blockers.push(`asset_missing:${assetId}`); continue; }
    if (!['active', 'paused'].includes(asset.status)) blockers.push(`asset_inactive:${assetId}`);
    if (activeVersion(asset) !== plan.baselineVersions[assetId]) blockers.push(`baseline_changed:${assetId}`);
  }
  const changes = new Map<string, RecallAbilityAssetRecord>();
  const receiptItems: OldContentExecutionItem[] = [];
  for (const item of plan.items) {
    const action = effectiveOldContentAction(item);
    const itemAssets = item.assetIds.map(assetId => byId.get(assetId)).filter((asset): asset is RecallAbilityAssetRecord => !!asset);
    if (itemAssets.length !== item.assetIds.length) { blockers.push(`item_asset_missing:${item.itemId}`); continue; }
    if (action === 'keep') {
      receiptItems.push({ itemId: item.itemId, action: 'keep', status: 'kept', assetIds: [...item.assetIds] });
      continue;
    }
    if (item.assetIds.some(assetId => !byId.get(assetId))) continue;
    if (action === 'merge') {
      const target = byId.get(item.targetAssetId || '');
      if (!target || !item.merged) { blockers.push(`merge_target_missing:${item.itemId}`); continue; }
      if (!item.assetIds.includes(target.id) || !sameBoundary(target, itemAssets[0]))
        { blockers.push(`merge_boundary:${item.itemId}`); continue; }
      if (itemAssets.some(asset => !sameBoundary(target, asset))) { blockers.push(`merge_boundary:${item.itemId}`); continue; }
      const sources = itemAssets.filter(asset => asset.id !== target.id);
      const merged = mergeTarget(target, sources, item, now);
      if (merged.record !== target) changes.set(target.id, merged.record);
      for (const source of sources) {
        changes.set(source.id, { ...source, status: 'archived', mergedIntoAssetId: target.id, updatedAt: now });
      }
      receiptItems.push({ itemId: item.itemId, action: 'merge', status: 'applied', assetIds: [...item.assetIds],
        targetAssetId: target.id, targetVersion: merged.version,
        archivedIds: sources.map(source => source.id) });
    } else if (action === 'archive' || action === 'delete') {
      if (itemAssets.length !== 1) { blockers.push(`single_asset_action:${item.itemId}`); continue; }
      const asset = itemAssets[0];
      const next = action === 'archive'
        ? { ...asset, status: 'archived' as const, updatedAt: now }
        : { ...asset, status: 'deleted' as const, deletedAt: now, updatedAt: now };
      changes.set(asset.id, next);
      receiptItems.push({ itemId: item.itemId, action, status: 'applied', assetIds: [asset.id],
        ...(action === 'archive' ? { archivedIds: [asset.id] } : { deletedIds: [asset.id] }) });
    }
  }
  for (const [index, unresolved] of plan.unresolved.entries()) {
    if (unresolved.resolution === 'keep') {
      receiptItems.push({ itemId: `unresolved-${index + 1}`, action: 'keep', status: 'kept',
        assetIds: [...unresolved.assetIds] });
    }
  }
  if (!blockers.length && !receiptItems.length) blockers.push('no_effective_items');
  if (blockers.length) return { executionId: '', digest: plan.digest, changes: new Map(), receiptItems: [], blockers };
  const digest = oldContentPlanDigest(plan);
  const executionId = `oce-${hash([plan.id, plan.revision, digest,
    receiptItems.map(item => ({ itemId: item.itemId, action: item.action, assetIds: item.assetIds }))]).slice(0, 32)}`;
  return {
    executionId, digest, changes, receiptItems,
    blockers: [],
    ...(changes.size ? { anchorId: changes.keys().next().value } : {}),
  };
}

export { clean };
