/**
 * 后台巡检：发现资产重复、过时与冲突，生成待处理建议。
 *
 * **只报不改**：巡检定期扫一遍资产库，发现重复 /
 * 过时 / 冲突，**只产出待办与建议（Change Candidate）**，不修改任何资产：不改
 * 状态、不改正文、不合并、不打标。用户看到的是一条条可以自己去处理的待办。
 *
 * 结果约束：
 *   ① 发现类别为 duplicate / outdated / conflict，呈现走既有 inbox 通道。
 *   ② **跨轮不重复报**：发现带稳定去重键（同一条问题在两轮里是同一个 key），
 *      待办 id 由 key 派生；用户处置过（"不管它"）的 key 持久记在设置里，
 *      以后各轮不再报。
 *
 * 调度经 `util/boot_init.ts` 注册（不用裸启动定时器），开关经设置项承载。
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import { recallJsonRecordPath } from './paths';
import { readRecallJsonRecord, updateRecallJsonRecord, writeRecallJsonRecord } from './store';
import { clearedReportRow, type ReportContentOwnership } from './report-content-lifecycle';
import type { RecallJsonRecord } from './types';
import { listAbilityAssets } from './asset-service';
import { nearDuplicateScore } from './cleanup-report-service';
import type { RecallAbilityAssetRecord } from './candidate-service';
import { maskId } from '../../util/log-redact';

const log = createLogger('recall.asset-inspection');

const SETTINGS_COLLECTION = 'inspection-settings';
const SETTINGS_ID = 'settings';
const RUNS_COLLECTION = 'inspection-runs';

export type InspectionTrigger = 'scheduled' | 'manual' | 'nightly';
/** 巡检发现类别：重复、过时、冲突。 */
export type InspectionFindingCategory = 'duplicate' | 'outdated' | 'conflict';

export interface InspectionFinding extends ReportContentOwnership {
  /** 稳定去重键：同一条问题在两轮巡检里是同一个 key（待办 id 由它派生）。 */
  key: string;
  category: InspectionFindingCategory;
  assetIds: string[];
  title: string;
  detail: string;
}

export interface InspectionRun extends RecallJsonRecord {
  id: string;
  trigger: InspectionTrigger;
  scope: { statuses: string[] };
  findings: InspectionFinding[];
  scanned: number;
  /** Assets actually inspected this run. Missing on legacy runs. */
  evaluatedAssetIds?: string[];
  /** Assets skipped because the nightly discovery already changed them. */
  skippedAssetIds?: string[];
  startedAt: string;
  finishedAt?: string;
  /** 本轮是被中止的（关闭开关 / 应用退出）；自然跑完为空。 */
  stoppedBy?: string;
}

export interface InspectionSettings extends RecallJsonRecord {
  id: typeof SETTINGS_ID;
  enabled: boolean;
  /** 用户已处置（"不管它"）的发现键：跨轮生效，同一问题不再反复打扰。 */
  dismissedFindingKeys: string[];
  /** "回头再看"的发现键：仍然报（没让用户失去线索），只是界面标一下状态。 */
  deferredFindingKeys: string[];
  updatedAt: string;
}

// 默认关闭；用户开启后以保存的 settings 记录为准。
const DEFAULT_SETTINGS = Object.freeze({ enabled: false });

/** 「过时」判据：在用资产多久没被碰过算过时。 */
export const INSPECTION_OUTDATED_DAYS = 180;
/** 疑似重复阈值（与整理报告同一套字面重叠判据）。 */
const DUPLICATE_SCORE_THRESHOLD = 0.8;
/** 单轮两两比对上限：超过就只做逐条检查，不硬算（宁可少报）。 */
const DUPLICATE_SCAN_LIMIT = 200;

function runsDirectory(userId: string): string {
  return path.dirname(recallJsonRecordPath(userId, RUNS_COLLECTION, 'placeholder'));
}

function asRun(value: RecallJsonRecord): InspectionRun {
  if (
    typeof value.trigger !== 'string' || !Array.isArray(value.findings)
    || typeof value.startedAt !== 'string'
  ) throw new Error('malformed asset inspection run');
  return { ...value, scanned: Number(value.scanned) || 0 } as InspectionRun;
}

export async function readInspectionSettings(userId: string): Promise<InspectionSettings> {
  const raw = await readRecallJsonRecord(userId, SETTINGS_COLLECTION, SETTINGS_ID);
  if (!raw) {
    return {
      schemaVersion: 1,
      ownerId: userId,
      id: SETTINGS_ID,
      enabled: DEFAULT_SETTINGS.enabled,
      dismissedFindingKeys: [],
      deferredFindingKeys: [],
      updatedAt: new Date().toISOString(),
    };
  }
  const keysOf = (value: unknown): string[] => (Array.isArray(value)
    ? (value as string[]).filter((key) => typeof key === 'string')
    : []);
  return {
    ...raw,
    // 缺少 enabled 字段视为关闭，避免缺省配置触发后台巡检。
    enabled: raw.enabled === true,
    dismissedFindingKeys: keysOf(raw.dismissedFindingKeys),
    deferredFindingKeys: keysOf(raw.deferredFindingKeys),
  } as InspectionSettings;
}

/** 开关：关掉之后不再自动运行；手动触发仍可用（那是用户自己要的）。 */
export async function setInspectionEnabled(userId: string, enabled: boolean): Promise<InspectionSettings> {
  // 原子 patch：只改 enabled/updatedAt 两键，其余（含处置数组）从锁内最新 raw
  // 保留。先前「预读快照 + writeRecallJsonRecord 整写」会在开关切换与待办处置
  // 并发时把 dismissed/deferred 整组覆盖掉，下轮巡检重复打扰。
  const fallback = await readInspectionSettings(userId);
  const updated = await updateRecallJsonRecord(userId, SETTINGS_COLLECTION, SETTINGS_ID, (raw) => ({
    ...(raw || fallback),
    enabled: Boolean(enabled),
    updatedAt: new Date().toISOString(),
  }));
  return updated as InspectionSettings;
}

/**
 * 用户处置一条发现：`dismissed`（不管它，跨轮不再报）/ `deferred`（回头再看，
 * 仍然报、只是标个状态）。**两种处置都不改资产**——处置的是"要不要继续提醒"，
 * 不是"这条资产怎么办"（那是用户自己去资产详情做的事）。
 */
export async function decideInspectionFinding(
  userId: string,
  findingKey: string,
  decision: 'dismissed' | 'deferred',
): Promise<InspectionSettings> {
  // 入口 throw 与 readInspectionRun 同款：非法入参宁可炸出来。否则拼错的
  // decision（如 'dismiss'）会让下面双三元双双走反向 filter——已处置的 key
  // 从两数组同时移除、待办静默复活；超长 key 则原样落盘。
  if (decision !== 'dismissed' && decision !== 'deferred') {
    throw new Error(`invalid inspection decision: ${decision}`);
  }
  // 宽松长度门而非形状正则：真实 key 是 `${category}:${assetId}+…`（含 : 与
  // +，safeId 不可用），几十字符；1024 远超真实长度、远低于已实证的 10,000
  // 字符滥用面。
  if (typeof findingKey !== 'string' || !findingKey.length || findingKey.length > 1024) {
    throw new Error('invalid inspection finding key');
  }
  // 读-算-写整段留在 updateRecallJsonRecord 的锁内（fileEditLock 按 recordPath
  // 串行）：处置数组从锁内最新 raw 增量而来。先前锁外预读再整组覆盖会让两个
  // 并发处置互相抹掉——已「不管它」的待办复活回清单。
  const updated = await updateRecallJsonRecord(userId, SETTINGS_COLLECTION, SETTINGS_ID, (raw) => {
    const base: RecallJsonRecord = raw || {
      schemaVersion: 1,
      ownerId: userId,
      id: SETTINGS_ID,
      enabled: DEFAULT_SETTINGS.enabled,
    };
    // 与 readInspectionSettings 同款容错归一：磁盘上的数组可能缺字段/混入非字符串。
    const keysOf = (value: unknown): string[] => (Array.isArray(value)
      ? (value as string[]).filter((key) => typeof key === 'string')
      : []);
    return {
      ...base,
      dismissedFindingKeys: decision === 'dismissed'
        ? [...new Set([...keysOf(base.dismissedFindingKeys), findingKey])].slice(-500)
        : keysOf(base.dismissedFindingKeys).filter((key) => key !== findingKey),
      deferredFindingKeys: decision === 'deferred'
        ? [...new Set([...keysOf(base.deferredFindingKeys), findingKey])].slice(-500)
        : keysOf(base.deferredFindingKeys).filter((key) => key !== findingKey),
      updatedAt: new Date().toISOString(),
    };
  });
  return updated as InspectionSettings;
}

export async function readInspectionRun(userId: string, runId: string): Promise<InspectionRun | undefined> {
  if (!safeId(runId)) throw new Error('invalid asset inspection run id');
  const raw = await readRecallJsonRecord(userId, RUNS_COLLECTION, runId);
  return raw ? asRun(raw) : undefined;
}

export async function listInspectionRuns(userId: string, limit = 20): Promise<InspectionRun[]> {
  let names: string[];
  try {
    names = await fs.readdir(runsDirectory(userId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const records = await Promise.all(names
    .filter((name) => name.endsWith('.json') && safeId(name.slice(0, -5)))
    .map((name) => readRecallJsonRecord(userId, RUNS_COLLECTION, name.slice(0, -5))));
  return records
    .filter((raw): raw is RecallJsonRecord => Boolean(raw))
    .flatMap((raw) => {
      try { return [asRun(raw)]; } catch { return []; }
    })
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
    .slice(0, Math.max(1, Math.min(100, limit)));
}

function findingKey(category: InspectionFindingCategory, assetIds: readonly string[]): string {
  return `${category}:${[...assetIds].sort().join('+')}`;
}

/** 一轮巡检的发现。**纯读**：只看、不算账、不改任何东西。 */
export function collectInspectionFindings(
  assets: readonly RecallAbilityAssetRecord[],
  now: Date = new Date(),
): InspectionFinding[] {
  const findings: InspectionFinding[] = [];
  const active = assets.filter((asset) => asset.status === 'active');

  // 过时：在用但很久没被碰过（内容没变过、也没被用过）。
  const staleBefore = now.getTime() - INSPECTION_OUTDATED_DAYS * 86_400_000;
  for (const asset of active) {
    const touched = Date.parse(String(asset.updatedAt || ''));
    if (Number.isNaN(touched) || touched >= staleBefore) continue;
    findings.push({
      key: findingKey('outdated', [asset.id]),
      category: 'outdated',
      assetIds: [asset.id],
      // 巡检记录是持久台账，只落 id 引用，不落资产标题。
      title: asset.id,
      detail: `超过 ${INSPECTION_OUTDATED_DAYS} 天没有更新过（最后更新 ${String(asset.updatedAt).slice(0, 10)}），可能已经过时。`,
    });
  }

  // 冲突：同一句话被归到了两个不同的资产类型——同一条主张不该有两个身份。
  const byStatement = new Map<string, RecallAbilityAssetRecord[]>();
  for (const asset of active) {
    const key = String(asset.statement || '').replace(/\s+/g, ' ').trim();
    if (!key) continue;
    const group = byStatement.get(key) || [];
    group.push(asset);
    byStatement.set(key, group);
  }
  for (const group of byStatement.values()) {
    const types = new Set(group.map((asset) => String(asset.type)));
    if (types.size < 2) continue;
    findings.push({
      key: findingKey('conflict', group.map((asset) => asset.id)),
      category: 'conflict',
      assetIds: group.map((asset) => asset.id),
      // 同上，只落 id 引用。
      title: group.map((asset) => asset.id).join('+'),
      detail: `同一句正文被归成了 ${[...types].sort().join(' / ')} 两种类型，需要你裁定它到底是哪一种。`,
    });
  }

  // 疑似重复：同类型、正文不同但字面高度重叠。**只报不并**。
  const candidates = active.slice(0, DUPLICATE_SCAN_LIMIT);
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const left = candidates[i];
      const right = candidates[j];
      if (left.type !== right.type) continue;
      const score = nearDuplicateScore(left.statement, right.statement);
      if (score < DUPLICATE_SCORE_THRESHOLD) continue;
      findings.push({
        key: findingKey('duplicate', [left.id, right.id]),
        category: 'duplicate',
        assetIds: [left.id, right.id],
        // 同上，只落 id 引用。
        title: `${left.id}+${right.id}`,
        detail: `这两条看字面很像（${Math.round(score * 100)}%）：要不要合并？系统不替你判断。`,
      });
    }
  }

  return findings;
}

export interface RunInspectionOptions {
  trigger?: InspectionTrigger;
  now?: Date;
  signal?: AbortSignal;
  /** Targets already changed by this nightly run. They are not re-inspected,
   * so a related duplicate/conflict is left to the next run. */
  excludeAssetIds?: ReadonlySet<string>;
}

/**
 * 跑一轮巡检并留下运行记录。**不修改任何资产**——发现只进记录，呈现走 inbox。
 * 已被用户处置（不管它）的发现不再进记录，所以连续两轮不会产生重复待办。
 */
export async function runAssetInspection(
  userId: string,
  options: RunInspectionOptions = {},
): Promise<InspectionRun> {
  const startedAt = new Date().toISOString();
  const settings = await readInspectionSettings(userId);
  const dismissed = new Set(settings.dismissedFindingKeys);
  const allAssets = await listAbilityAssets(userId);
  const excluded = options.excludeAssetIds ? new Set(options.excludeAssetIds) : new Set<string>();
  const assets = allAssets.filter(asset => !excluded.has(asset.id));
  const findings = collectInspectionFindings(assets, options.now)
    .filter((finding) => !dismissed.has(finding.key));
  const runId = `ir-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const run: InspectionRun = {
    schemaVersion: 1,
    ownerId: userId,
    id: runId,
    trigger: options.trigger || 'manual',
    scope: { statuses: ['active'] },
    findings,
    scanned: assets.length,
    evaluatedAssetIds: assets.map(asset => asset.id),
    ...(excluded.size ? { skippedAssetIds: [...excluded] } : {}),
    startedAt,
    finishedAt: new Date().toISOString(),
    ...(options.signal?.aborted ? { stoppedBy: 'abort' } : {}),
  };
  await writeRecallJsonRecord(userId, RUNS_COLLECTION, runId, run);
  if (findings.length) {
    log.info('asset inspection found issues', {
      userId: maskId(userId),
      runId,
      duplicate: findings.filter((f) => f.category === 'duplicate').length,
      outdated: findings.filter((f) => f.category === 'outdated').length,
      conflict: findings.filter((f) => f.category === 'conflict').length,
    });
  }
  return run;
}

/** Findings the user explicitly dismissed. Kept for the "processed" history
 * without re-opening them in the attention list. */
export function dismissedInspectionFindings(
  runs: readonly InspectionRun[],
  dismissedKeys: readonly string[],
): Array<{ key: string; category: InspectionFindingCategory; assetIds: string[]; title: string; detail: string; at: string }> {
  const dismissed = new Set(dismissedKeys);
  const seen = new Set<string>();
  const items: Array<{ key: string; category: InspectionFindingCategory; assetIds: string[]; title: string; detail: string; at: string }> = [];
  for (const run of runs) {
    for (const finding of run.findings) {
      if (!dismissed.has(finding.key) || seen.has(finding.key)) continue;
      seen.add(finding.key);
      items.push({
        key: finding.key,
        category: finding.category,
        assetIds: [...finding.assetIds],
        title: finding.title,
        detail: finding.detail,
        at: run.finishedAt || run.startedAt,
      });
    }
  }
  return items;
}

/** purge 级联清理段：存量巡检运行记录里引用被清除资产的发现，
 *  标题清成不可识别形式（新发现只落 id，本函数收存量尾巴）。无命中不写盘
 *  （幂等，可随级联重入重试）。 */
export async function sweepPurgedAssetFromInspectionRuns(userId: string, assetId: string): Promise<number> {
  const needsSweep = (findings: InspectionFinding[]): boolean => findings
    .some((finding) => finding.assetIds.includes(assetId) && !finding.contentPurgedAt);
  let names: string[];
  try {
    names = await fs.readdir(runsDirectory(userId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
  let swept = 0;
  for (const name of names) {
    if (!name.endsWith('.json') || !safeId(name.slice(0, -5))) continue;
    const runId = name.slice(0, -5);
    // 预读只为「无命中不写盘」；改写以锁内最新 raw 为准。
    const raw = await readRecallJsonRecord(userId, RUNS_COLLECTION, runId);
    if (!raw || !needsSweep(asRun(raw).findings)) continue;
    await updateRecallJsonRecord(userId, RUNS_COLLECTION, runId, (locked) => {
      if (!locked) throw new Error('asset inspection run not found');
      const run = asRun(locked);
      if (!needsSweep(run.findings)) return locked;
      const findings = run.findings.map((finding) => finding.assetIds.includes(assetId)
        ? clearedReportRow('findings', finding, finding.contentPurgedAt || new Date().toISOString()) as InspectionFinding
        : finding);
      return { ...run, findings } as unknown as RecallJsonRecord;
    });
    swept += 1;
  }
  return swept;
}

/** 最新一轮的发现（未处置的）→ 待确认清单条目（`id` 前缀 `inspection:`）。 */
export function pendingInspectionFindings(
  runs: readonly InspectionRun[],
  dismissedKeys: readonly string[] = [],
  deferredKeys: readonly string[] = [],
): Array<{ runId: string; key: string; category: InspectionFindingCategory; assetIds: string[]; title: string; detail: string; deferred?: boolean }> {
  const latest = runs[0];
  if (!latest) return [];
  const dismissed = new Set(dismissedKeys);
  const deferred = new Set(deferredKeys);
  const seen = new Set<string>();
  const items: Array<{ runId: string; key: string; category: InspectionFindingCategory; assetIds: string[]; title: string; detail: string; deferred?: boolean }> = [];
  const push = (run: InspectionRun, finding: InspectionFinding): void => {
    if (dismissed.has(finding.key) || seen.has(finding.key)) return;
    seen.add(finding.key);
    items.push({
      runId: run.id,
      key: finding.key,
      category: finding.category,
      assetIds: [...finding.assetIds],
      title: finding.title,
      detail: finding.detail,
      ...(deferred.has(finding.key) ? { deferred: true } : {}),
    });
  };
  for (const finding of latest.findings) push(latest, finding);
  // Keep an older finding until its assets are actually re-inspected. A nightly
  // run that skipped a claimed asset has not proved the duplicate/conflict gone.
  const evaluated = Array.isArray(latest.evaluatedAssetIds) ? new Set(latest.evaluatedAssetIds) : undefined;
  if (!evaluated) return items;
  for (const run of runs.slice(1)) {
    for (const finding of run.findings) {
      if (finding.assetIds.every(id => evaluated.has(id))) continue;
      push(run, finding);
    }
  }
  return items;
}
