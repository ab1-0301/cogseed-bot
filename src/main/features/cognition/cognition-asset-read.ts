/** 两家存储的认知资产读口：本体对象与旧资产别名统一由 cognition bridge 投影。 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { safeId } from '../../storage';
import { createRecallCollectionReader, listRecallJsonlRecords, readRecallJsonRecord } from '../recall/store';
import { recallJsonRecordPath } from '../recall/paths';
import type { RecallAbilityAssetRecord } from '../recall/candidate-service';

export type CognitionAssetVersionSnapshotRecord = Pick<
  RecallAbilityAssetRecord,
  | 'title' | 'statement' | 'value' | 'type' | 'contentCategory' | 'scope' | 'scopePolicy' | 'evidenceRefs'
  | 'status' | 'maturity' | 'version' | 'learningSignal' | 'learningProvenance'
  | 'ontologyRefs' | 'relations' | 'derivedFrom'
  | 'applicableWhen' | 'forbiddenWhen' | 'sourceSessionIds'
  | 'standingPreferenceAuthority' | 'userEditDecision'
>;

export interface CognitionAssetVersionSnapshot {
  version: string;
  at: string;
  snapshot: CognitionAssetVersionSnapshotRecord;
}

export async function listCognitionAssetRecords(userId: string): Promise<RecallAbilityAssetRecord[]> {
  const reader = createRecallCollectionReader(userId, 'ability-assets');
  let ids = reader.ids;
  if (!ids) {
    try {
      ids = (await fs.readdir(path.dirname(recallJsonRecordPath(userId, 'ability-assets', 'placeholder'))))
        .filter(name => name.endsWith('.json'))
        .map(name => name.slice(0, -'.json'.length));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  const records = await Promise.all(ids.map(id => reader.read(id).catch(() => undefined)));
  return records
    .filter((record): record is NonNullable<typeof record> => Boolean(record))
    .map((record) => record as unknown as RecallAbilityAssetRecord)
    .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
}

export async function readCognitionAssetRecord(userId: string, assetId: string): Promise<RecallAbilityAssetRecord> {
  const record = await readRecallJsonRecord(userId, 'ability-assets', assetId);
  if (!record) throw new Error('cognition asset not found');
  return record as unknown as RecallAbilityAssetRecord;
}

/** 在用版口径唯一：投影冻结版本优先，回落当前内容版本。 */
export function cognitionAssetActiveVersion(
  asset: Pick<RecallAbilityAssetRecord, 'activeVersion' | 'version'>,
): string {
  return String(asset.activeVersion || asset.version || '1');
}

export async function readCognitionAssetVersionSnapshot(
  userId: string,
  assetId: string,
  version: string,
): Promise<CognitionAssetVersionSnapshot['snapshot'] | null> {
  if (!safeId(userId) || !safeId(assetId) || typeof version !== 'string' || !version.trim()) {
    throw new Error('invalid cognition asset version reference');
  }
  const records = await listCognitionAssetVersionSnapshots(userId, assetId);
  return records.find((record) => record.version === version)?.snapshot ?? null;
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
      ? row.snapshot as CognitionAssetVersionSnapshotRecord : undefined;
    if (!version || !snapshot) return [];
    return [{ version, at: String(row.at ?? ''), snapshot }];
  }).sort((left, right) => Number(left.version) - Number(right.version));
}

/** KSTAR 证据等操作型读口不能从重复版本里任选一条；同版本快照冲突时失败。 */
export function assertUnambiguousCognitionAssetVersions(
  rows: CognitionAssetVersionSnapshot[],
): CognitionAssetVersionSnapshot[] {
  for (const version of new Set(rows.map(row => row.version))) {
    const matches = rows.filter(row => row.version === version);
    if (matches.some(row => !isDeepStrictEqual(row.snapshot, matches[0].snapshot))) {
      throw new Error('ambiguous asset version snapshot conflict');
    }
  }
  return rows;
}

