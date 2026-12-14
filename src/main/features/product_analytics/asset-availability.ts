/**
 * 开始时刻的资产可用性快照：`available` / `none` / `unknown`。
 *
 * 口径：可用 = 至少一条 status=active 且未失效的本体或能力资产（可手动选用即算，
 * 不要求达到默认自动带入档）。读失败一律 `unknown`——**不把未知填成无**，
 * 否则"读不到"会被读成"用户还没有资产"，北极星的护栏就失效了。
 */
import { createLogger } from '../../logger';
import { listKnowledgeRecords } from '../cognition/knowledge-service';
import type { AvailabilityState } from './types';

const log = createLogger('product_analytics/asset-availability');

export interface AssetAvailability {
  state: AvailabilityState;
  count?: number;
}

export async function readAssetAvailability(userId: string): Promise<AssetAvailability> {
  try {
    // The knowledge service already projects both ontology records and capability Skills.
    const assets = await listKnowledgeRecords(userId, { statuses: ['active'] });
    const count = new Set(assets.map((asset) => asset.id)).size;
    return count > 0 ? { state: 'available', count } : { state: 'none', count: 0 };
  } catch (error) {
    log.warn('asset availability read failed; reporting unknown', { error: (error as Error)?.message });
    return { state: 'unknown' };
  }
}
