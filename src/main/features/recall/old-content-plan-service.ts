/** Persistent old-content plans and their asset-anchored execution. */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { withCognitionSourceDependency, withCognitionTransition } from '../cognition_bridge';
import { prepareCognitionAssetEdit } from '../cognition/edit-service';
import { writeReviewDecision } from '../cognition/review-decision';
import { readOntologyDocument } from '../cognition/ontology/service';
import { assertNotForbiddenToPersist } from '../../util/cognition-sensitivity';
import { listAbilityAssets, readAbilityAsset, readAbilityAssetVersionSnapshot } from './asset-service';
import { withAssetVersionMetadata, withPendingAssetVersion } from './asset-version-journal';
import { type RecallAbilityAssetRecord } from './candidate-service';
import { type FormationOldContentPlan } from './formation-old-content';
import { type OldContentExecution, type OldContentPlanOp, type OldContentPlanRecord,
  applyOldContentPlanOps, oldContentPlanSchema, planFromFormation } from './old-content-plan-contract';
import { planOldContentChanges } from './old-content-plan-planner';
import { createRecallCollectionReader, readRecallJsonRecord, updateRecallJsonRecord, writeRecallJsonRecord } from './store';
import { notifyCognitionWrite } from './store-events';
import { recallJsonRecordPath } from './paths';
import type { RecallJsonRecord } from './types';

const COLLECTION = 'old-content-plans';
const clean = (row: Record<string, unknown>) => {
  const { pendingVersionSnapshots: _pending, ...rest } = row;
  return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fingerprint(asset: RecallAbilityAssetRecord) {
  return { version: asset.version, activeVersion: String(asset.activeVersion || asset.version),
    status: asset.status, digest: hash(clean(asset as unknown as Record<string, unknown>)) };
}
async function writePlan(userId: string, plan: OldContentPlanRecord): Promise<OldContentPlanRecord> {
  const parsed = oldContentPlanSchema.parse(plan);
  await withCognitionTransition(userId, () => writeRecallJsonRecord(userId, COLLECTION, parsed.id, parsed as unknown as RecallJsonRecord));
  return parsed;
}
export async function readOldContentPlan(userId: string, planId: string): Promise<OldContentPlanRecord> {
  const raw = await readRecallJsonRecord(userId, COLLECTION, planId);
  if (!raw) throw new Error('old-content plan not found');
  return oldContentPlanSchema.parse(raw);
}
export async function listOldContentPlans(userId: string): Promise<OldContentPlanRecord[]> {
  const reader = createRecallCollectionReader(userId, COLLECTION);
  let ids = reader.ids;
  if (!ids) {
    try {
      ids = (await fs.readdir(path.dirname(recallJsonRecordPath(userId, COLLECTION, 'snapshot'))))
        .filter(name => name.endsWith('.json')).map(name => name.slice(0, -5));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  const rows: OldContentPlanRecord[] = [];
  for (const planId of ids) {
    try {
      const row = await reader.read(planId);
      if (row) rows.push(oldContentPlanSchema.parse(row as unknown as Record<string, unknown>));
    } catch { /* one malformed plan must not hide the rest */ }
  }
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
export async function listOldContentPlansForAssets(userId: string, assetIds: readonly string[]): Promise<OldContentPlanRecord[]> {
  const wanted = new Set(assetIds);
  return (await listOldContentPlans(userId)).filter(plan => plan.assetIds.some(id => wanted.has(id)));
}
/** Bind one candidate to the deterministic plan for its asset group. Existing
 * plans are never overwritten; the candidate only gains a reference. */
export async function bindOldContentPlan(userId: string, candidateId: string,
  formationPlan: FormationOldContentPlan): Promise<OldContentPlanRecord> {
  return withCognitionTransition(userId, async () => {
    const next = planFromFormation(formationPlan, { ownerId: userId, candidateId });
    const existing = await readRecallJsonRecord(userId, COLLECTION, next.id);
    if (existing) {
      const current = oldContentPlanSchema.parse(existing);
      if (current.contentPurgedAt) throw new Error('old-content plan is purged');
      if (!current.candidateIds?.includes(candidateId))
        return writePlan(userId, { ...current, candidateIds: [...(current.candidateIds || []), candidateId],
          updatedAt: new Date().toISOString() });
      return current;
    }
    return writePlan(userId, next);
  });
}
export async function updateOldContentPlan(userId: string, planId: string,
  expectedRevision: number, ops: readonly OldContentPlanOp[]): Promise<OldContentPlanRecord> {
  return withCognitionTransition(userId, async () => {
    const plan = await readOldContentPlan(userId, planId);
    if (plan.revision !== expectedRevision) throw new Error('old-content plan changed; refresh before editing');
    return writePlan(userId, applyOldContentPlanOps(plan, ops));
  });
}
export async function dismissOldContentPlan(userId: string, planId: string, expectedRevision: number): Promise<OldContentPlanRecord> {
  return updateOldContentPlan(userId, planId, expectedRevision, [{ op: 'dismiss' }]);
}

async function readPlanAsset(userId: string, assetId: string, expectedVersion: string) {
  const head = await prepareCognitionAssetEdit(userId, assetId);
  const active = String(head.activeVersion || head.version);
  if (active !== expectedVersion) throw new Error('old-content asset version changed');
  if (!['active', 'paused'].includes(head.status)) throw new Error('old-content asset is not editable');
  const snapshot = active === head.version ? head : await readAbilityAssetVersionSnapshot(userId, assetId, active);
  if (!snapshot) throw new Error('old-content active version unavailable');
  const content = { ...head, ...snapshot, version: head.version, activeVersion: active, status: head.status,
    scope: head.scope, scopePolicy: head.scopePolicy } as RecallAbilityAssetRecord;
  const rawHead = await readRecallJsonRecord(userId, 'ability-assets', assetId);
  if (!rawHead) throw new Error('old-content asset unavailable');
  return { head, content, rawHead };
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
async function commitAssetChanges(userId: string, prepared: ReturnType<typeof planOldContentChanges>,
  rawHeads: Map<string, RecallJsonRecord>): Promise<void> {
  const anchorId = prepared.anchorId;
  if (!anchorId) return;
  const anchorAfter = prepared.changes.get(anchorId);
  if (!anchorAfter) throw new Error('old-content execution has no anchor');
  const anchorRaw = rawHeads.get(anchorId);
  await withAssetVersionMetadata({ actor: 'user', reason: '旧内容整理方案确认' }, () =>
    withCognitionSourceDependency(userId, 'ability-assets', (store) => {
      const records = store.compatibility!.records['ability-assets'];
      for (const [assetId, raw] of rawHeads) {
        if (!isDeepStrictEqual(clean(records[assetId] || {}), clean(raw))) throw new Error('old-content asset changed at commit');
      }
      for (const [assetId, after] of prepared.changes) {
        records[assetId] = withPendingAssetVersion(records[assetId] as RecallJsonRecord | undefined,
          after as unknown as RecallJsonRecord);
      }
      return { records: { 'ability-assets': [...prepared.changes.keys()] } };
    }, () => updateRecallJsonRecord(userId, 'ability-assets', anchorId, current => {
      if (!current || !isDeepStrictEqual(clean(current), clean(anchorRaw!))) throw new Error('old-content asset changed at commit');
      return anchorAfter as unknown as RecallJsonRecord;
    })));
}
export async function reconcileOldContentExecution(userId: string, planId: string): Promise<OldContentPlanRecord> {
  return withCognitionTransition(userId, async () => {
    const plan = await readOldContentPlan(userId, planId);
    if (plan.status !== 'executing' || !plan.prepared) return plan;
    const current: Record<string, ReturnType<typeof fingerprint>> = {};
    try {
      for (const assetId of plan.assetIds) current[assetId] = fingerprint(await readAbilityAsset(userId, assetId));
    } catch {
      return writePlan(userId, { ...plan, status: 'blocked', blockedReason: 'asset_missing_during_recovery' });
    }
    const allAfter = plan.assetIds.every(assetId =>
      isDeepStrictEqual(current[assetId], plan.prepared!.after[assetId]));
    const allBefore = plan.assetIds.every(assetId =>
      isDeepStrictEqual(current[assetId], plan.prepared!.before[assetId]));
    if (allAfter) {
      const execution: OldContentExecution = { executionId: plan.prepared.executionId, digest: plan.prepared.digest,
        decisionId: plan.prepared.decisionId, candidateId: plan.prepared.candidateId, revision: plan.revision,
        committedAt: new Date().toISOString(), items: plan.prepared.receiptItems };
      return writePlan(userId, { ...plan, status: 'applied', prepared: undefined, blockedReason: undefined,
        executions: [...plan.executions, execution], updatedAt: new Date().toISOString() });
    }
    if (allBefore) return writePlan(userId, { ...plan, status: 'ready', prepared: undefined, blockedReason: undefined,
      updatedAt: new Date().toISOString() });
    return writePlan(userId, { ...plan, status: 'blocked', blockedReason: 'mixed_execution_state' });
  });
}
export async function executeOldContentPlan(userId: string, planId: string, input: {
  expectedRevision?: number; candidateId?: string;
} = {}): Promise<{ plan: OldContentPlanRecord; execution: OldContentExecution; duplicate?: true }> {
  return withCognitionTransition(userId, async () => {
    await reconcileOldContentExecution(userId, planId);
    let plan = await readOldContentPlan(userId, planId);
    if (plan.status === 'applied' && plan.executions.length)
      return { plan, execution: plan.executions[plan.executions.length - 1], duplicate: true as const };
    if (plan.status !== 'ready') throw new Error(`old-content plan is not ready: ${plan.status}`);
    if (input.expectedRevision !== undefined && plan.revision !== input.expectedRevision)
      throw new Error('old-content plan changed; refresh before executing');
    const plannedAssets = [];
    for (const assetId of plan.assetIds) {
      const expected = plan.baselineVersions[assetId];
      if (!expected) throw new Error('old-content baseline is incomplete');
      plannedAssets.push(await readPlanAsset(userId, assetId, expected));
    }
    for (const item of plan.items) {
      if (item.state === 'included' && item.action === 'delete') {
        for (const assetId of item.assetIds) await assertUnreferencedForDelete(userId, assetId);
      }
    }
    const prepared = planOldContentChanges(plan, plannedAssets.map(row => row.content));
    if (prepared.blockers.length) throw new Error(`old-content plan blocked: ${prepared.blockers.join(',')}`);
    const decision = await writeReviewDecision(userId, {
      targetRef: `old_content_plan:${plan.id}`, decisionType: 'modify', decision: 'apply_old_content_plan',
      actor: 'user', reason: '用户确认旧内容整理方案。',
      idempotencyKey: `old-content-${plan.id}-${prepared.executionId}`,
    });
    const now = new Date().toISOString();
    const before = Object.fromEntries(plannedAssets.map(row => [row.content.id, fingerprint(row.content)]));
    const after = Object.fromEntries(plan.assetIds.map(assetId => [assetId,
      prepared.changes.get(assetId) ? fingerprint(prepared.changes.get(assetId)!) : before[assetId]]));
    const preparedRecord = { executionId: prepared.executionId, digest: prepared.digest, decisionId: decision.decision_id,
      ...(input.candidateId ? { candidateId: input.candidateId } : {}), before, after,
      receiptItems: prepared.receiptItems, ...(prepared.anchorId ? { anchorId: prepared.anchorId } : {}),
      preparedAt: now };
    plan = await writePlan(userId, { ...plan, status: 'executing', prepared: preparedRecord, updatedAt: now });
    try {
      await commitAssetChanges(userId, prepared, new Map(plannedAssets.map(row => [row.content.id, row.rawHead])));
    } catch (error) {
      await writePlan(userId, { ...plan, status: 'ready', prepared: undefined, updatedAt: new Date().toISOString() });
      throw error;
    }
    const execution: OldContentExecution = {
      executionId: prepared.executionId, digest: prepared.digest, decisionId: decision.decision_id,
      ...(input.candidateId ? { candidateId: input.candidateId } : {}), revision: plan.revision,
      committedAt: new Date().toISOString(), items: prepared.receiptItems,
    };
    plan = await writePlan(userId, { ...plan, status: 'applied', prepared: undefined, blockedReason: undefined,
      executions: [...plan.executions, execution], updatedAt: execution.committedAt });
    for (const assetId of prepared.changes.keys()) notifyCognitionWrite(userId, 'ability-assets', 'update', assetId);
    return { plan, execution };
  });
}
export async function addOldContentPlanCandidate(userId: string, planId: string, candidateId: string): Promise<void> {
  const plan = await readOldContentPlan(userId, planId);
  if (plan.candidateIds?.includes(candidateId)) return;
  await writePlan(userId, { ...plan, candidateIds: [...(plan.candidateIds || []), candidateId], updatedAt: new Date().toISOString() });
}
export function oldContentPlanExecutionDigest(plan: OldContentPlanRecord): string {
  return plan.digest;
}
