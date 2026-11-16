/** 两家存储的认知资产读口：本体对象与旧资产别名统一由 cognition bridge 投影。 */
import { readUnifiedCognitionCollection } from '../cognition_bridge';
import { listRecallJsonlRecords } from '../recall/store';
import type { RecallAbilityAssetRecord } from '../recall/candidate-service';

export interface CognitionAssetVersionSnapshot {
  version: string;
  at: string;
  snapshot: Record<string, unknown>;
}

export function listCognitionAssetRecords(userId: string): RecallAbilityAssetRecord[] {
  const records = readUnifiedCognitionCollection(userId, 'ability-assets').records;
  return Object.values(records)
    .map((record) => record as unknown as RecallAbilityAssetRecord)
    .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
}

export function readCognitionAssetRecord(userId: string, assetId: string): RecallAbilityAssetRecord {
  const record = readUnifiedCognitionCollection(userId, 'ability-assets').records[assetId];
  if (!record) throw new Error('cognition asset not found');
  return record as unknown as RecallAbilityAssetRecord;
}

/** 历史资产版本台账只读快照；证据链按版本取内容，不再经过旧资产业务服务。 */
export async function listCognitionAssetVersionSnapshots(
  userId: string,
  assetId: string,
): Promise<CognitionAssetVersionSnapshot[]> {
  const rows = await listRecallJsonlRecords(userId, 'ability-asset-versions', assetId, 0, { skipMalformedLines: true });
  return rows.flatMap((row) => {
    const version = String(row.version ?? '');
    const snapshot = row.snapshot && typeof row.snapshot === 'object' && !Array.isArray(row.snapshot)
      ? row.snapshot as Record<string, unknown> : undefined;
    if (!version || !snapshot) return [];
    return [{ version, at: String(row.at ?? ''), snapshot }];
  }).sort((left, right) => Number(left.version) - Number(right.version));
}

