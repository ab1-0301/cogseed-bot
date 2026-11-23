/**
 * 个人 Bot 的 P3394 单次委派（P1-C1）。
 *
 * 用户显式授权后，把**一个**有边界的子任务交给具名对端，根任务仍归本机。
 * 这一层只做三件本机负责的事：
 *
 *   1. 绑定：父任务 → 对端 → 协议任务号 → 幂等键，先落盘再发出。
 *   2. 去重：同一对端、同一协议任务号的终态事件只应用一次。
 *   3. 对账：超时/断线不重发；确认不了就停在待核对。
 *
 * 不做什么：不改既有 `sendAndWait` 语义（它是"等回复"接口，超时不等于对端
 * 没执行），也不替对端承诺能力——查询与取消只在已声明的能力范围内调用。
 */

import { nowIso, readJson, safeId, writeJson } from '../storage';
import { fileEditLock } from '../util/locks';
import * as fsp from 'node:fs/promises';
import { userPersonalBotDelegationFile, userPersonalBotDelegationsDir } from '../paths';
import { createLogger } from '../logger';

const log = createLogger('personal_bot_delegation');

export type PersonalBotDelegationState =
  | 'pending'        // 已绑定，等对端回执
  | 'delivered'      // 收到终态并已应用一次
  | 'failed'         // 对端明确失败
  | 'cancelled'      // 对端确认取消
  | 'awaiting_reconciliation'; // 超时/断线/回执缺失——只能查，不能重发

export interface PersonalBotDelegation {
  schemaVersion: 1;
  /** 本机父任务。委派结果只回到这条任务。 */
  parentTaskId: string;
  /** 对端稳定 ID（协议对端身份，不是显示名）。 */
  peerId: string;
  /** 协议任务号；重连核对时沿用，绝不新开一个。 */
  protocolTaskId: string;
  /** 幂等键：同一父任务的一次委派只有一个。 */
  idempotencyKey: string;
  state: PersonalBotDelegationState;
  createdAt: string;
  updatedAt: string;
  /** 已应用的终态事件 ID；重复回传只记一次。 */
  appliedEventIds: string[];
  errorCode?: string;
}

/** 表示一次委派的稳定幂等键（同一父任务 + 同一对端 + 同一目的）。 */
export function delegationIdempotencyKey(parentTaskId: string, peerId: string, purpose: string): string {
  const normalized = String(purpose || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
  return `pbdeleg_${parentTaskId}_${peerId}_${normalized || 'default'}`.slice(0, 200);
}

export interface DelegationPayloadGuard {
  ok: boolean;
  /** 被拒的字段路径（不含值本身，避免二次泄漏）。 */
  rejected: string[];
  /** 清洗后的载荷（ok=false 时调用方不得发送）。 */
  payload: Record<string, unknown>;
}

const LOCAL_PATH_RE = /^(?:[A-Za-z]:[\\/]|\/|~[\\/]|\\\\|file:\/\/)/;
const PRIVATE_REF_KEYS = new Set(['assetId', 'asset_id', 'abilityAssetIds', 'ability_assets', 'knowledgeBaseId', 'kbId', 'contextId']);

/**
 * 委派载荷只允许"公开资料线索 + 必要文本"。
 *
 * 拒绝本机绝对路径、私有资产引用与文件协议地址——这些一旦发出去就再也收
 * 不回来。返回被拒的**字段路径**而不是值，避免把私密内容写进日志或错误。
 */
export function guardDelegationPayload(input: Record<string, unknown>): DelegationPayloadGuard {
  const rejected: string[] = [];
  const walk = (value: unknown, path: string): unknown => {
    if (typeof value === 'string') {
      if (LOCAL_PATH_RE.test(value.trim())) {
        rejected.push(path);
        return undefined;
      }
      return value;
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      value.forEach((item, index) => {
        const next = walk(item, `${path}[${index}]`);
        if (next !== undefined) out.push(next);
      });
      return out;
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        const keyPath = path ? `${path}.${key}` : key;
        if (PRIVATE_REF_KEYS.has(key)) {
          rejected.push(keyPath);
          continue;
        }
        const next = walk(inner, keyPath);
        if (next !== undefined) out[key] = next;
      }
      return out;
    }
    return value;
  };
  const payload = walk(input, '') as Record<string, unknown>;
  return { ok: rejected.length === 0, rejected, payload: payload || {} };
}

async function readDelegation(userId: string, parentTaskId: string): Promise<PersonalBotDelegation | null> {
  if (!safeId(parentTaskId)) return null;
  const raw = await readJson(userPersonalBotDelegationFile(userId, parentTaskId)).catch(() => null) as PersonalBotRecordRow | null;
  return normaliseDelegation(raw);
}

type PersonalBotRecordRow = Record<string, unknown>;

function normaliseDelegation(raw: unknown): PersonalBotDelegation | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (row.schemaVersion !== 1) return null;
  const parentTaskId = typeof row.parentTaskId === 'string' ? row.parentTaskId : '';
  const peerId = typeof row.peerId === 'string' ? row.peerId : '';
  const protocolTaskId = typeof row.protocolTaskId === 'string' ? row.protocolTaskId : '';
  if (!safeId(parentTaskId) || !safeId(peerId) || !protocolTaskId) return null;
  const state = row.state;
  if (state !== 'pending' && state !== 'delivered' && state !== 'failed'
    && state !== 'cancelled' && state !== 'awaiting_reconciliation') return null;
  return {
    schemaVersion: 1,
    parentTaskId,
    peerId,
    protocolTaskId,
    idempotencyKey: typeof row.idempotencyKey === 'string' ? row.idempotencyKey : '',
    state,
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : '',
    appliedEventIds: Array.isArray(row.appliedEventIds)
      ? row.appliedEventIds.filter((item): item is string => typeof item === 'string').slice(0, 200)
      : [],
    ...(typeof row.errorCode === 'string' && row.errorCode ? { errorCode: row.errorCode } : {}),
  };
}

export interface BindDelegationInput {
  parentTaskId: string;
  peerId: string;
  protocolTaskId: string;
  purpose?: string;
}

/**
 * 先绑定再发送。同一父任务重复绑定同一对端不会产生第二条记录（幂等键相同），
 * 换了协议任务号则拒绝——那意味着有人想重发。
 */
export async function bindDelegation(
  userId: string,
  input: BindDelegationInput,
): Promise<{ ok: true; delegation: PersonalBotDelegation } | { ok: false; reason: 'invalid' | 'already_bound' | 'conflict'; delegation?: PersonalBotDelegation }> {
  const parentTaskId = typeof input.parentTaskId === 'string' ? input.parentTaskId.trim() : '';
  const peerId = typeof input.peerId === 'string' ? input.peerId.trim() : '';
  const protocolTaskId = typeof input.protocolTaskId === 'string' ? input.protocolTaskId.trim() : '';
  if (!safeId(parentTaskId) || !safeId(peerId) || !protocolTaskId) return { ok: false, reason: 'invalid' };
  const file = userPersonalBotDelegationFile(userId, parentTaskId);
  return fileEditLock(file).runExclusive(async () => {
    const existing = await readDelegation(userId, parentTaskId);
    if (existing) {
      if (existing.protocolTaskId === protocolTaskId) {
        return { ok: false as const, reason: 'already_bound' as const, delegation: existing };
      }
      log.warn(`delegation rebind refused parent=${parentTaskId} peer=${peerId}`);
      return { ok: false as const, reason: 'conflict' as const, delegation: existing };
    }
    const now = nowIso();
    const delegation: PersonalBotDelegation = {
      schemaVersion: 1,
      parentTaskId,
      peerId,
      protocolTaskId,
      idempotencyKey: delegationIdempotencyKey(parentTaskId, peerId, input.purpose || ''),
      state: 'pending',
      createdAt: now,
      updatedAt: now,
      appliedEventIds: [],
    };
    await writeJson(file, delegation);
    return { ok: true as const, delegation };
  });
}

/** 读一条委派（供工作台展示；没有绑定返回 null）。 */
export async function readDelegationByParent(
  userId: string,
  parentTaskId: string,
): Promise<PersonalBotDelegation | null> {
  return readDelegation(userId, parentTaskId);
}

const MAX_DELEGATION_MESSAGE_CHARS = 4_000;
/** 自由文本里出现本机路径同样不该发出（结构化字段由 guardDelegationPayload 管）。 */
const EMBEDDED_LOCAL_PATH_RE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\|file:\/\/|~\/)/;

export interface SendDelegationInput {
  parentTaskId: string;
  peerId: string;
  message: string;
  purpose?: string;
  workingDir?: string;
}

/**
 * 用户显式授权后发出**一个**有边界的子任务。
 *
 * 顺序是硬约束：载荷校验 → 父任务归属 → 构建信封 → **先绑定再发送**。
 * 绑定失败就不发；发送失败分两类：对端未注册这类"确定没发出去"记 failed，
 * 其余（超时/断线）记 awaiting_reconciliation——没证据说对端没执行，就不能
 * 当作没发。
 */
export async function sendDelegation(
  userId: string,
  input: SendDelegationInput,
): Promise<{ ok: true; delegation: PersonalBotDelegation } | { ok: false; error: string; delegation?: PersonalBotDelegation }> {
  const parentTaskId = typeof input.parentTaskId === 'string' ? input.parentTaskId.trim() : '';
  const peerId = typeof input.peerId === 'string' ? input.peerId.trim() : '';
  const message = typeof input.message === 'string' ? input.message.trim() : '';
  if (!safeId(parentTaskId) || !safeId(peerId)) return { ok: false, error: 'invalid' };
  if (!message) return { ok: false, error: 'empty_message' };
  if (message.length > MAX_DELEGATION_MESSAGE_CHARS) return { ok: false, error: 'message_too_long' };
  if (EMBEDDED_LOCAL_PATH_RE.test(message)) return { ok: false, error: 'payload_contains_local_path' };

  try {
    const { readCogSeedTask } = await import('./cogseed_backend/task-store');
    const parent = await readCogSeedTask(userId, parentTaskId);
    if (!parent) return { ok: false, error: 'parent_task_not_found' };
  } catch {
    return { ok: false, error: 'parent_task_not_found' };
  }

  const wiring = await import('./p3394_bridge/app-wiring');
  const hub = wiring.getP3394OutboundHub();
  if (!hub) return { ok: false, error: 'bridge_unavailable' };
  const { buildP3394OutboundEnvelope } = await import('./cogseed_backend/p3394-host-adapter');
  const envelope = buildP3394OutboundEnvelope(peerId, message, `pbdeleg:${parentTaskId}`, {
    ...(input.purpose ? { goal: input.purpose.slice(0, 200) } : {}),
    ...(input.workingDir ? { workingDir: input.workingDir } : {}),
  });

  const bound = await bindDelegation(userId, {
    parentTaskId,
    peerId,
    protocolTaskId: envelope.task_id,
    purpose: input.purpose || '',
  });
  if (bound.ok === false) {
    // 同一父任务同一协议任务号 = 同一次委派的重试尝试；换号才是冲突。
    if (bound.reason === 'already_bound' && bound.delegation) {
      return { ok: false as const, error: 'already_sent', delegation: bound.delegation };
    }
    return { ok: false as const, error: bound.reason === 'conflict' ? 'delegation_conflict' : 'invalid' };
  }

  try {
    await hub.sendOnce(peerId, envelope);
    return { ok: true, delegation: bound.delegation };
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    log.warn('personal bot delegation send failed', { peer: peerId, reason: messageText.slice(0, 120) });
    if (messageText.includes('p3394_peer_not_registered')) {
      // 对端不在注册表：确定没发出，绑定可安全作废。
      const failed = await updateDelegationState(userId, parentTaskId, 'failed', 'peer_unavailable');
      return { ok: false, error: 'peer_unavailable', ...(failed ? { delegation: failed } : {}) };
    }
    const parked = await markDelegationAwaitingReconciliation(userId, parentTaskId, 'send_unconfirmed');
    return { ok: false, error: 'send_unconfirmed', ...(parked ? { delegation: parked } : {}) };
  }
}

/**
 * 按协议任务号反查委派（入站回执只带对端与协议任务号，不带本机父任务）。
 *
 * 扫描本用户的委派文件即可：单用户同时进行的委派是个位数，目录扫描比维护
 * 第二份索引更不容易失真。对端不匹配时不返回，避免把别人的回执套到这条上。
 */
export async function findDelegationByProtocolTask(
  userId: string,
  peerId: string,
  protocolTaskId: string,
): Promise<PersonalBotDelegation | null> {
  if (!safeId(peerId) || !protocolTaskId) return null;
  const dir = userPersonalBotDelegationsDir(userId);
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const parentTaskId = name.slice(0, -'.json'.length);
    if (!safeId(parentTaskId)) continue;
    const delegation = await readDelegation(userId, parentTaskId).catch(() => null);
    if (!delegation) continue;
    if (delegation.peerId === peerId && delegation.protocolTaskId === protocolTaskId) return delegation;
  }
  return null;
}

/**
 * 入站终态回执的入口：对端只给 (peer, 协议任务号, 事件 ID, 结果)。
 *
 * 先用反查找到本机父任务，再走同一套去重与终态锁定规则；找不到就明确
 * 返回 `not_found`（调用方应记日志而不是丢弃或新建）。
 */
export async function applyDelegationReceiptByProtocol(
  userId: string,
  input: { peerId: string; protocolTaskId: string; eventId: string; outcome: DelegationReceiptOutcome; errorCode?: string },
): Promise<{ ok: true; applied: boolean; parentTaskId: string; reason?: string } | { ok: false; reason: 'not_found' | 'mismatch' | 'invalid' }> {
  const found = await findDelegationByProtocolTask(userId, input.peerId, input.protocolTaskId);
  if (!found) return { ok: false, reason: 'not_found' };
  const result = await applyDelegationReceipt(userId, {
    parentTaskId: found.parentTaskId,
    peerId: input.peerId,
    protocolTaskId: input.protocolTaskId,
    eventId: input.eventId,
    outcome: input.outcome,
    ...(input.errorCode ? { errorCode: input.errorCode } : {}),
  });
  if (result.ok === false) return { ok: false, reason: result.reason };
  return {
    ok: true,
    applied: result.applied,
    parentTaskId: found.parentTaskId,
    ...(result.reason ? { reason: result.reason } : {}),
  };
}

export type DelegationReceiptOutcome = 'delivered' | 'failed' | 'cancelled';

export interface ApplyDelegationReceiptInput {
  parentTaskId: string;
  peerId: string;
  protocolTaskId: string;
  eventId: string;
  outcome: DelegationReceiptOutcome;
  errorCode?: string;
}

/**
 * 应用一条对端回执。
 *
 * 只接受与绑定完全一致的对端与协议任务号；同一事件 ID 重复回传返回
 * `duplicate` 且不改状态。终态不可撤销：已 delivered/failed/cancelled 的
 * 委派再收到不同结果只记一条日志，不覆盖。
 */
export async function applyDelegationReceipt(
  userId: string,
  input: ApplyDelegationReceiptInput,
): Promise<{ ok: true; applied: boolean; reason?: 'duplicate' | 'terminal_locked'; delegation?: PersonalBotDelegation } | { ok: false; reason: 'not_found' | 'mismatch' | 'invalid' }> {
  const parentTaskId = typeof input.parentTaskId === 'string' ? input.parentTaskId.trim() : '';
  const eventId = typeof input.eventId === 'string' ? input.eventId.trim() : '';
  if (!safeId(parentTaskId) || !eventId) return { ok: false, reason: 'invalid' };
  const file = userPersonalBotDelegationFile(userId, parentTaskId);
  return fileEditLock(file).runExclusive(async () => {
    const delegation = await readDelegation(userId, parentTaskId);
    if (!delegation) return { ok: false as const, reason: 'not_found' as const };
    if (delegation.peerId !== input.peerId || delegation.protocolTaskId !== input.protocolTaskId) {
      log.warn(`delegation receipt mismatch parent=${parentTaskId}`);
      return { ok: false as const, reason: 'mismatch' as const };
    }
    if (delegation.appliedEventIds.includes(eventId)) {
      return { ok: true as const, applied: false, reason: 'duplicate' as const, delegation };
    }
    const terminal = delegation.state === 'delivered' || delegation.state === 'failed' || delegation.state === 'cancelled';
    if (terminal) {
      return { ok: true as const, applied: false, reason: 'terminal_locked' as const, delegation };
    }
    const next: PersonalBotDelegation = {
      ...delegation,
      state: input.outcome === 'delivered' ? 'delivered' : input.outcome === 'cancelled' ? 'cancelled' : 'failed',
      updatedAt: nowIso(),
      appliedEventIds: [...delegation.appliedEventIds, eventId].slice(-200),
      ...(input.outcome === 'failed' && input.errorCode ? { errorCode: input.errorCode } : {}),
    };
    await writeJson(file, next);
    return { ok: true as const, applied: true, delegation: next };
  });
}

async function updateDelegationState(
  userId: string,
  parentTaskId: string,
  state: PersonalBotDelegationState,
  reason: string,
): Promise<PersonalBotDelegation | null> {
  if (!safeId(parentTaskId)) return null;
  const file = userPersonalBotDelegationFile(userId, parentTaskId);
  return fileEditLock(file).runExclusive(async () => {
    const delegation = await readDelegation(userId, parentTaskId);
    if (!delegation) return null;
    const next: PersonalBotDelegation = {
      ...delegation,
      state,
      updatedAt: nowIso(),
      ...(reason ? { errorCode: reason } : {}),
    };
    await writeJson(file, next);
    return next;
  });
}

/** 超时/断线/回执缺失：停在待核对，绝不重发。 */
export async function markDelegationAwaitingReconciliation(
  userId: string,
  parentTaskId: string,
  reason: string,
): Promise<PersonalBotDelegation | null> {
  if (!safeId(parentTaskId)) return null;
  const file = userPersonalBotDelegationFile(userId, parentTaskId);
  return fileEditLock(file).runExclusive(async () => {
    const delegation = await readDelegation(userId, parentTaskId);
    if (!delegation) return null;
    const next: PersonalBotDelegation = {
      ...delegation,
      state: 'awaiting_reconciliation',
      updatedAt: nowIso(),
      ...(reason ? { errorCode: reason } : {}),
    };
    await writeJson(file, next);
    return next;
  });
}
