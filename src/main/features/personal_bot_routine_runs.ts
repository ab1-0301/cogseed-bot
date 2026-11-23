/**
 * 个人 Bot 例程的派发记录（P1-B2）。
 *
 * 唯一的硬约束：**同一个触发点最多派发一次**。做法是先把 `(routineId,
 * plannedAtUtc)` 原子地写进机器本地的派发记录，落盘成功才允许进入派发；
 * 记录写不进去就停在"待处理"，宁可这一次不跑，也不冒险跑两次。
 *
 * 为什么是机器本地：派发记录回答的是"这台机器有没有为这个触发点发过"。
 * 换设备后旧记录不继承（新设备本来就没有发过，重开一条例程是显式动作）。
 * 会话归属、时区与预授权仍在例程配置里，与派发记录分开存放。
 *
 * 记录状态：
 *   reserved                 已占位、正在派发（重启看到它必须去核对）
 *   dispatched               已派发并拿到任务引用
 *   completed / failed       已确认的终态
 *   awaiting_reconciliation  可能已发出但确认不了 —— 只能查，不能重发
 *   skipped / blocked        按策略跳过，或被设备/时区/授权挡住
 */

import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

import { nowIso, safeId } from '../storage';
import { fileEditLock } from '../util/locks';
import { userPersonalBotRoutineRunsFile } from '../paths';
import { createLogger } from '../logger';

const log = createLogger('personal_bot_routine_runs');

export type PersonalBotRoutineRunSource = 'normal_schedule' | 'resume_catchup' | 'manual_trial' | 'manual_replay';

export type PersonalBotRoutineRunStatus =
  | 'reserved'
  | 'dispatched'
  | 'completed'
  | 'failed'
  | 'awaiting_reconciliation'
  | 'skipped'
  | 'blocked';

export interface PersonalBotRoutineRun {
  schemaVersion: 1;
  routineId: string;
  /** UTC 计划时间。与 routineId 一起构成触发点主键。 */
  plannedAtUtc: string;
  source: PersonalBotRoutineRunSource;
  status: PersonalBotRoutineRunStatus;
  recordedAt: string;
  /** 派发时用的稳定会话与请求引用，供重启后核对原任务。 */
  conversationId?: string;
  requestId?: string;
  taskId?: string;
  /** 跳过/阻断/待核对的原因码（不含用户内容）。 */
  reason?: string;
}

export type PersonalBotMissedRunPolicy = 'skip' | 'run_once' | 'ask';

/** 漏跑策略：默认跳过；`run_once` 只补最近一个触发点；`ask` 由用户决定。 */
export function decideMissedRunAction(
  policy: PersonalBotMissedRunPolicy,
  missedCount: number,
): 'skip' | 'run_once' | 'ask' {
  if (missedCount <= 0) return 'skip';
  if (policy === 'run_once') return 'run_once';
  if (policy === 'ask') return 'ask';
  return 'skip';
}

export type PersonalBotTriggerStatus = 'pending' | 'run' | 'skipped';

/**
 * 三次以上连续漏跑时，只有最近一个触发点可补，更早的记错过。
 *
 * 输入按时间正序；`run` 的那个点被选中，其余记 `skipped`（不是"没发生"，
 * 而是"按策略不补"）。同一个触发点不会出现两次 `run`。
 */
export function planMissedTriggerPoints(
  plannedTimes: readonly string[],
  policy: PersonalBotMissedRunPolicy,
): Array<{ plannedAtUtc: string; status: PersonalBotTriggerStatus }> {
  const sorted = [...plannedTimes].sort();
  const action = decideMissedRunAction(policy, sorted.length);
  const latest = sorted.length ? sorted[sorted.length - 1] : '';
  return sorted.map((plannedAtUtc) => {
    if (action === 'run_once' && plannedAtUtc === latest) return { plannedAtUtc, status: 'run' as const };
    if (action === 'ask' && plannedAtUtc === latest) return { plannedAtUtc, status: 'pending' as const };
    return { plannedAtUtc, status: 'skipped' as const };
  });
}

function normaliseRun(raw: unknown): PersonalBotRoutineRun | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (row.schemaVersion !== 1) return null;
  const routineId = typeof row.routineId === 'string' ? row.routineId : '';
  const plannedAtUtc = typeof row.plannedAtUtc === 'string' ? row.plannedAtUtc : '';
  if (!safeId(routineId) || !plannedAtUtc || Number.isNaN(Date.parse(plannedAtUtc))) return null;
  const status = row.status;
  if (typeof status !== 'string') return null;
  const source = row.source;
  if (source !== 'normal_schedule' && source !== 'resume_catchup'
    && source !== 'manual_trial' && source !== 'manual_replay') return null;
  return {
    schemaVersion: 1,
    routineId,
    plannedAtUtc,
    source,
    status: status as PersonalBotRoutineRunStatus,
    recordedAt: typeof row.recordedAt === 'string' ? row.recordedAt : '',
    ...(typeof row.conversationId === 'string' && row.conversationId ? { conversationId: row.conversationId } : {}),
    ...(typeof row.requestId === 'string' && row.requestId ? { requestId: row.requestId } : {}),
    ...(typeof row.taskId === 'string' && row.taskId ? { taskId: row.taskId } : {}),
    ...(typeof row.reason === 'string' && row.reason ? { reason: row.reason } : {}),
  };
}

export function routineRunKey(routineId: string, plannedAtUtc: string): string {
  return `${routineId}@${plannedAtUtc}`;
}

async function readLedger(userId: string): Promise<PersonalBotRoutineRun[]> {
  let text: string;
  try {
    text = await fsp.readFile(userPersonalBotRoutineRunsFile(userId), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const rows: PersonalBotRoutineRun[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = normaliseRun(JSON.parse(trimmed));
      if (row) rows.push(row);
    } catch { /* a damaged line must not hide the rest of the ledger */ }
  }
  return rows;
}

/** 最近一个触发点之后的派发记录（按触发时间倒序）。 */
export async function listRoutineRuns(
  userId: string,
  routineId: string,
  limit = 50,
): Promise<PersonalBotRoutineRun[]> {
  if (!safeId(routineId)) return [];
  const rows = (await readLedger(userId)).filter((row) => row.routineId === routineId);
  rows.sort((a, b) => (a.plannedAtUtc < b.plannedAtUtc ? 1 : a.plannedAtUtc > b.plannedAtUtc ? -1 : 0));
  return limit > 0 ? rows.slice(0, limit) : rows;
}

export async function readRoutineRun(
  userId: string,
  routineId: string,
  plannedAtUtc: string,
): Promise<PersonalBotRoutineRun | null> {
  const rows = await readLedger(userId);
  return rows.find((row) => row.routineId === routineId && row.plannedAtUtc === plannedAtUtc) ?? null;
}

export interface ReserveRoutineRunInput {
  routineId: string;
  plannedAtUtc: string;
  source: PersonalBotRoutineRunSource;
  conversationId?: string;
  requestId?: string;
}

export type ReserveRoutineRunResult =
  | { ok: true; run: PersonalBotRoutineRun }
  | { ok: false; reason: 'invalid' | 'already_reserved'; run?: PersonalBotRoutineRun };

/**
 * 进入派发前的前置条件：原子占位。
 *
 * 同一个 `(routineId, plannedAtUtc)` 只会成功一次——后到的调用拿到
 * `already_reserved` 和已有记录，调用方据此停止，不再派发。
 */
export async function reserveRoutineRun(
  userId: string,
  input: ReserveRoutineRunInput,
): Promise<ReserveRoutineRunResult> {
  const routineId = typeof input.routineId === 'string' ? input.routineId.trim() : '';
  const plannedAtUtc = typeof input.plannedAtUtc === 'string' ? input.plannedAtUtc.trim() : '';
  if (!safeId(routineId) || !plannedAtUtc || Number.isNaN(Date.parse(plannedAtUtc))) {
    return { ok: false, reason: 'invalid' };
  }
  const file = userPersonalBotRoutineRunsFile(userId);
  return fileEditLock(file).runExclusive(async () => {
    const rows = await readLedger(userId);
    const existing = rows.find((row) => row.routineId === routineId && row.plannedAtUtc === plannedAtUtc);
    if (existing) return { ok: false as const, reason: 'already_reserved' as const, run: existing };
    const run: PersonalBotRoutineRun = {
      schemaVersion: 1,
      routineId,
      plannedAtUtc,
      source: input.source,
      status: 'reserved',
      recordedAt: nowIso(),
      ...(input.conversationId && safeId(input.conversationId) ? { conversationId: input.conversationId } : {}),
      ...(input.requestId && safeId(input.requestId) ? { requestId: input.requestId } : {}),
    };
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.appendFile(file, `${JSON.stringify(run)}\n`, 'utf8');
    log.info(`reserved routine run uid=${userId} routine=${routineId} plannedAt=${plannedAtUtc} source=${input.source}`);
    return { ok: true as const, run };
  });
}

/**
 * 更新已有记录的状态。记录本身不追加新行，保持"一个触发点一行"。
 * 找不到记录时返回 null（调用方不能凭空创建一次派发）。
 */
export async function updateRoutineRun(
  userId: string,
  routineId: string,
  plannedAtUtc: string,
  patch: Partial<Pick<PersonalBotRoutineRun, 'status' | 'taskId' | 'reason' | 'conversationId' | 'requestId'>>,
): Promise<PersonalBotRoutineRun | null> {
  if (!safeId(routineId) || !plannedAtUtc) return null;
  const file = userPersonalBotRoutineRunsFile(userId);
  return fileEditLock(file).runExclusive(async () => {
    const rows = await readLedger(userId);
    const index = rows.findIndex((row) => row.routineId === routineId && row.plannedAtUtc === plannedAtUtc);
    if (index < 0) return null;
    const next: PersonalBotRoutineRun = {
      ...rows[index],
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.taskId ? { taskId: patch.taskId } : {}),
      ...(patch.reason ? { reason: patch.reason } : {}),
      ...(patch.conversationId ? { conversationId: patch.conversationId } : {}),
      ...(patch.requestId ? { requestId: patch.requestId } : {}),
    };
    rows[index] = next;
    const body = rows.map((row) => JSON.stringify(row)).join('\n');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, body ? `${body}\n` : '', 'utf8');
    return next;
  });
}

export type ReconcileLookup =
  | { state: 'found'; taskId?: string }
  | { state: 'not_sent' }
  | { state: 'unknown' };

export interface ReconcileOptions {
  routineId?: string;
  resolveRequest: (request: { requestId?: string; conversationId?: string; plannedAtUtc: string }) => Promise<ReconcileLookup>;
}

/**
 * 重启/唤醒后的核对。
 *
 * 只处理 `reserved`（派发前占位、未落回执）与 `dispatched`（已派发但没等到
 * 终态）：查到原任务就补上 taskId；确认没发出就结束这次触发点；**确认不了
 * 就停在待核对**——绝不重发。
 */
export async function reconcileRoutineRuns(
  userId: string,
  options: ReconcileOptions,
): Promise<{ checked: number; awaiting: number; completed: number }> {
  const rows = (await readLedger(userId))
    .filter((row) => !options.routineId || row.routineId === options.routineId)
    .filter((row) => row.status === 'reserved' || row.status === 'dispatched');
  let awaiting = 0;
  let completed = 0;
  for (const row of rows) {
    let lookup: ReconcileLookup;
    try {
      lookup = await options.resolveRequest({
        ...(row.requestId ? { requestId: row.requestId } : {}),
        ...(row.conversationId ? { conversationId: row.conversationId } : {}),
        plannedAtUtc: row.plannedAtUtc,
      });
    } catch (error) {
      log.warn('routine run reconciliation lookup failed', {
        routine: row.routineId,
        error: error instanceof Error ? error.message : String(error),
      });
      lookup = { state: 'unknown' };
    }
    if (lookup.state === 'found') {
      await updateRoutineRun(userId, row.routineId, row.plannedAtUtc, {
        status: 'dispatched',
        ...(lookup.taskId ? { taskId: lookup.taskId } : {}),
      });
      completed += 1;
      continue;
    }
    if (lookup.state === 'not_sent') {
      await updateRoutineRun(userId, row.routineId, row.plannedAtUtc, { status: 'skipped', reason: 'not_sent' });
      completed += 1;
      continue;
    }
    await updateRoutineRun(userId, row.routineId, row.plannedAtUtc, {
      status: 'awaiting_reconciliation',
      reason: 'result_unknown',
    });
    awaiting += 1;
  }
  return { checked: rows.length, awaiting, completed };
}

export type RoutineScheduleLike =
  | { type: 'one_time'; at: string }
  | { type: 'daily'; hour: number; minute: number }
  | { type: 'weekly'; weekday: number; hour: number; minute: number }
  | { type: 'monthly'; day: number; hour: number; minute: number };

/**
 * 最近一个"已经过去、但还没跑过"的计划时间点。
 *
 * 只算本地墙上时间（调度基线本来就是本地时间），只在有限窗口内回看：
 * 每日/每周 14 天、每月 3 个月、单次 30 天。超出窗口的老触发点不再补——
 * 补一个两个月前的点对用户没有意义，只会在错误的时间跑一次。
 *
 * `lastRunAt` 之后的点才算错过；已经跑过的边界不重复提供。
 */
export function latestMissedBoundary(
  schedule: RoutineScheduleLike | null | undefined,
  now: Date,
  opts: { lastRunAt?: string; lookbackDays?: number } = {},
): string | null {
  if (!schedule || !(now instanceof Date) || Number.isNaN(now.getTime())) return null;
  const lastRunMs = opts.lastRunAt ? Date.parse(opts.lastRunAt) : 0;
  const lookbackDays = Math.max(1, Math.min(90, opts.lookbackDays ?? 14));
  const candidate = (d: Date, windowDays = lookbackDays): string | null => {
    const ms = d.getTime();
    if (!Number.isFinite(ms) || ms >= now.getTime()) return null;
    if (lastRunMs && ms <= lastRunMs) return null;
    if (now.getTime() - ms > windowDays * 86_400_000) return null;
    return d.toISOString();
  };
  if (schedule.type === 'one_time') {
    const at = Date.parse(schedule.at);
    return Number.isFinite(at) ? candidate(new Date(at)) : null;
  }
  const hour = Number(schedule.hour);
  const minute = Number(schedule.minute);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (schedule.type === 'daily') {
    for (let back = 0; back <= lookbackDays; back += 1) {
      const d = new Date(now);
      d.setDate(d.getDate() - back);
      d.setHours(hour, minute, 0, 0);
      const found = candidate(d);
      if (found) return found;
    }
    return null;
  }
  if (schedule.type === 'weekly') {
    const weekday = Number(schedule.weekday);
    if (!Number.isInteger(weekday)) return null;
    for (let back = 0; back <= lookbackDays; back += 1) {
      const d = new Date(now);
      d.setDate(d.getDate() - back);
      if (d.getDay() !== weekday) continue;
      d.setHours(hour, minute, 0, 0);
      const found = candidate(d);
      if (found) return found;
    }
    return null;
  }
  const day = Number(schedule.day);
  if (!Number.isInteger(day)) return null;
  for (let back = 0; back <= 3; back += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - back, 1, hour, minute, 0, 0);
    const lastDom = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, lastDom));
    // 月例程的两个触发点本来就相隔约一个月，窗口必须覆盖它，否则永远补不到。
    const found = candidate(d, Math.max(lookbackDays, 31));
    if (found) return found;
  }
  return null;
}

/** 最近一个"错过的、且从未派发过"的触发点（供补跑用）。 */
export async function latestReplayableMissedRun(
  userId: string,
  routineId: string,
  missedTimes: readonly string[],
): Promise<string | null> {
  if (!safeId(routineId) || !missedTimes.length) return null;
  const rows = await readLedger(userId);
  const taken = new Set(rows.filter((row) => row.routineId === routineId).map((row) => row.plannedAtUtc));
  const free = [...missedTimes].sort().filter((time) => !taken.has(time));
  return free.length ? free[free.length - 1] : null;
}
