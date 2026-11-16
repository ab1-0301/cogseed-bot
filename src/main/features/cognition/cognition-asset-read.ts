/** 两家存储的认知资产读口：本体对象与旧资产别名统一由 cognition bridge 投影。 */
import { readUnifiedCognitionCollection } from '../cognition_bridge';
import type { RecallAbilityAssetRecord } from '../recall/candidate-service';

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
