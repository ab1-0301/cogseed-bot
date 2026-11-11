/**
 * 夜间学习记录扫描（REC → SCAN 虚线）。
 *
 * 完成时很可能没跑成的两条学习线在这里补：
 *   - 需求级沉淀：任务收尾的后台沉淀随应用退出而丢，这里对「整条需求一条
 *     extraction run 都没有」的补跑一次（部分跑过的不重跑，避免重复候选）；
 *   - 复盘 → SKILL 进化：差于预期且有自建技能被调用时才起草补丁（判断 5/8）。
 *
 * 每个需求扫一次就落 learning-scan 标记；模型调用受两道闸（学习信号 +
 * 自建技能）限制，扫描本身不产生任何结晶。
 */
import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import { listKstarJsonRecords, readKstarJsonRecord, writeKstarJsonRecord } from './episode-store';
import { readKstarRequirement } from './requirement-store';
import type { KstarRequirementRecord } from './requirement-types';

const log = createLogger('kstar.nightly-learning-scan');

const DEFAULT_LIMIT = 20;

export interface NightlyLearningScanResult {
  scanned: number;
  precipitated: number;
  evolutionStaged: number;
  skipped: number;
}

export interface NightlyLearningScanOptions {
  limit?: number;
  signal?: AbortSignal;
  /** 测试 seam。 */
  precipitate?: (userId: string, requirement: KstarRequirementRecord) => Promise<unknown>;
  evolution?: (userId: string, requirement: KstarRequirementRecord) => Promise<{ staged: unknown[] }>;
}

export async function scanNightlyLearningRecords(
  userId: string,
  range: { start: Date; end: Date },
  options: NightlyLearningScanOptions = {},
): Promise<NightlyLearningScanResult> {
  const result: NightlyLearningScanResult = { scanned: 0, precipitated: 0, evolutionStaged: 0, skipped: 0 };
  if (!safeId(userId)) return result;
  const limit = Math.max(1, Math.min(options.limit ?? DEFAULT_LIMIT, 100));
  let records: Array<Record<string, unknown>>;
  try {
    records = await listKstarJsonRecords(userId, 'requirements') as Array<Record<string, unknown>>;
  } catch {
    return result;
  }
  let processed = 0;
  for (const raw of records) {
    if (options.signal?.aborted) break;
    if (processed >= limit) break;
    const id = typeof raw.id === 'string' ? raw.id : '';
    if (!safeId(id)) continue;
    if (String(raw.status || '') !== 'closed') continue;
    const closedAt = typeof raw.closedAt === 'string' ? Date.parse(raw.closedAt) : NaN;
    if (!Number.isFinite(closedAt) || closedAt < range.start.getTime() || closedAt >= range.end.getTime()) continue;
    result.scanned += 1;
    processed += 1;
    if (await readKstarJsonRecord(userId, 'learning-scan', id).catch(() => undefined)) {
      result.skipped += 1;
      continue;
    }
    const requirement = await readKstarRequirement(userId, id).catch(() => null);
    if (!requirement || requirement.status !== 'closed' || requirement.ownerId !== userId) {
      result.skipped += 1;
      continue;
    }
    let precipitated = false;
    try {
      const episodes = requirement.episodeIds.filter((episodeId) => safeId(episodeId));
      const missingRuns: string[] = [];
      for (const episodeId of episodes) {
        const run = await readKstarJsonRecord(userId, 'extraction-runs', `ksx-${episodeId}`).catch(() => undefined);
        if (!run) missingRuns.push(episodeId);
      }
      // 只有整条需求一条 run 都没有（收尾后台没机会跑）才补沉淀；部分跑过
      // 的需求重跑会重复产候选，宁可留痕不补。
      if (episodes.length > 0 && missingRuns.length === episodes.length) {
        const precipitate = options.precipitate
          ?? (await import('./task-level-precipitation')).precipitateRequirementLevel;
        await precipitate(userId, requirement);
        precipitated = true;
        result.precipitated += 1;
      }
    } catch (error) {
      log.warn('nightly learning scan precipitation degraded', {
        userId, requirementId: id, error: (error as Error).message.slice(0, 300),
      });
    }
    try {
      const evolution = options.evolution
        ?? (await import('./skill-evolution-signal')).proposeSkillEvolutionFromRetrospective;
      const signal = await evolution(userId, requirement);
      if (signal.staged.length) result.evolutionStaged += signal.staged.length;
    } catch (error) {
      log.warn('nightly learning scan evolution degraded', {
        userId, requirementId: id, error: (error as Error).message.slice(0, 300),
      });
    }
    await writeKstarJsonRecord(userId, 'learning-scan', {
      schemaVersion: 1,
      ownerId: userId,
      id,
      scannedAt: new Date().toISOString(),
      precipitated,
    }).catch(() => undefined);
  }
  return result;
}