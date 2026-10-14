/**
 * 转写纠错 · 高危候选的**用户点选确认**状态机（会议工作流用）
 *
 * 为什么需要它：纠错引擎对两字中文词一律派生 `high` 且**不自动应用**——这正确地
 * 拦住了「建立健全的机制 → 建立鉴权的机制」那类事故，但也意味着这类替换必须由人
 * 逐条拍板。面板里这件事是人点出来的；当纠错由 **agent 在会议流程里**执行时，
 * agent 没有界面，只能把"要问什么"交给渲染层渲染成一张可点选的卡片，再把结果取回。
 *
 * 与 `delete-file-confirm` 同构（照搬其 token 模型，含它踩过的坑）：
 *
 *   1. 工具调用 `createGlossaryConfirmation(...)` → 同步拿到 token；
 *      同时 `broadcastToRenderer('transcript_glossary.confirmation_required', ...)`
 *      把候选清单推给渲染层。
 *   2. 工具 `await waitForGlossaryConfirmationVisible(token)` —— 等渲染层确认卡片
 *      **真的挂上了**再告诉模型"让用户去点"。不等就返回，会让模型对着不存在的卡片
 *      说"请点击"，用户看不到任何东西（这是 delete_file 那套明确记录过的问题）。
 *   3. 用户勾选 → 渲染层 `transcript_glossary.confirm` → `resolveGlossaryConfirmation`
 *      把 `accepted` 集合落进 token 条目。
 *   4. 模型（**下一轮**，用户回复之后）再调 `transcript_glossary_apply`
 *      带上 `confirmation_token` → 工具 `consumeGlossaryConfirmation` 取回选中的
 *      `entryRef` 列表，把它们作为 `acceptedIds` 交给 `applyCorrections`。
 *      `acceptedIds` 一旦提供就**完全取代**风险等级过滤，所以未被勾选的高危项
 *      不会因为"顺便放开了 high"而被改掉。
 *
 * 三个刻意的不变量：
 *   - **一次性**：consume 即删，令牌不可重放（用户只授权了那一次）。
 *   - **绑定正文**：条目里存正文 sha256；consume 时比对，正文变了就判 `stale`，
 *     避免"用户对着 A 稿点的勾"被套用到 B 稿上。
 *   - **未勾选 = 不改**：`accepted` 为空也是合法结果（用户全不选），
 *     此时只应用非高危项，且如实告知。
 */

import * as crypto from 'node:crypto';
import { broadcastToRenderer } from '../../ipc';
import { createLogger } from '../../logger';
import { maskId } from '../../util/log-redact';
import type { CorrectionCandidate } from '../../features/transcript_auto_correct';

const log = createLogger('glossary-confirm');

/** 与 delete-file-confirm 同量级：够用户开完会回来点，又不至于堆一堆僵尸令牌。 */
const CONFIRM_TTL_MS = 30 * 60_000;
const _GC_INTERVAL_MS = 5 * 60_000;
/** 等渲染层"卡片已挂载"确认的时限。超时不算失败——卡片可能仍然可点，只是没回执。 */
const CONFIRM_VISIBLE_ACK_TIMEOUT_MS = 1200;

/** 推给渲染层的候选行（已按 entryRef 聚合，一条词一次决定）。 */
export interface GlossaryConfirmItem {
  /** 扫描期 ref：consume 时按它回填 `acceptedIds`。 */
  entryRef: string;
  wrong: string;
  correct: string;
  action: 'replace' | 'delete';
  riskLevel: 'low' | 'medium' | 'high';
  /** 命中次数（同一词在正文出现多次）。 */
  count: number;
  /** 首次命中的上下文预览，供用户判断。 */
  context: string;
  /** 该词条被忽略过的次数（>0 = 降权，默认不勾）。 */
  ignoredCount: number;
}

interface Entry {
  textSha256: string;
  items: GlossaryConfirmItem[];
  accepted: Set<string> | null;
  visible: boolean;
  created_at_ms: number;
}

const _entries = new Map<string, Entry>();
const _visibleWaiters = new Map<string, Array<{ resolve: (ok: boolean) => void; timer: NodeJS.Timeout }>>();

export interface CreateGlossaryConfirmationInput {
  text: string;
  docId: string;
  items: GlossaryConfirmItem[];
  /** 触发这次确认的会话 id，渲染层据此把卡片挂到正确的对话容器。 */
  cid?: string;
  /** 当前可见的 actor turn，渲染层据此把同一轮的多张卡片合并。 */
  turnId?: string;
}

export interface CreateGlossaryConfirmationResult {
  token: string;
  /** 渲染层是否在时限内确认卡片已挂载。false 时仍可让用户点，但要在文案上兜底。 */
  visible: boolean;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function resolveVisibleWaiters(token: string, ok: boolean): void {
  const waiters = _visibleWaiters.get(token);
  if (!waiters) return;
  _visibleWaiters.delete(token);
  for (const waiter of waiters) {
    clearTimeout(waiter.timer);
    waiter.resolve(ok);
  }
}

function deleteEntry(token: string): boolean {
  const existed = _entries.delete(token);
  resolveVisibleWaiters(token, false);
  return existed;
}

// 单次周期 GC：过期的（无论是否已被确认）一律清掉，避免 granted 令牌长期滞留。
setInterval(() => {
  const now = Date.now();
  for (const [token, e] of _entries) {
    if (now - e.created_at_ms > CONFIRM_TTL_MS) deleteEntry(token);
  }
}, _GC_INTERVAL_MS).unref?.();

/**
 * 造一张待点选的卡片：发广播 + 返回 token，并**等到渲染层确认已挂载**才返回。
 *
 * 返回 `visible: false` 不代表失败：可能是渲染层没有对应容器（例如后台会话），
 * 卡片仍可点。调用方据此决定是否在文案里加一句"如果没看到卡片，请告诉我"。
 */
export async function createGlossaryConfirmation(
  input: CreateGlossaryConfirmationInput,
): Promise<CreateGlossaryConfirmationResult> {
  const token = crypto.randomBytes(12).toString('hex');
  _entries.set(token, {
    textSha256: sha256(input.text),
    items: input.items,
    accepted: null,
    visible: false,
    created_at_ms: Date.now(),
  });

  try {
    broadcastToRenderer('transcript_glossary.confirmation_required', {
      confirm_id: token,
      doc_id: input.docId,
      items: input.items,
      cid: input.cid ?? '',
      turn_id: input.turnId ?? '',
    });
  } catch (err) {
    log.warn('emit confirmation_required failed', {
      confirmation_id: maskId(token),
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const visible = await waitForGlossaryConfirmationVisible(token);
  return { token, visible };
}

/** 渲染层回执：内联卡片**确实已挂载**到可见容器后才允许调用。 */
export function markGlossaryConfirmationVisible(token: string): boolean {
  const entry = _entries.get(token);
  if (!entry) {
    log.warn('markVisible unknown token', { confirmation_id: maskId(token), pending: _entries.size });
    return false;
  }
  entry.visible = true;
  resolveVisibleWaiters(token, true);
  return true;
}

export function waitForGlossaryConfirmationVisible(
  token: string,
  timeoutMs = CONFIRM_VISIBLE_ACK_TIMEOUT_MS,
): Promise<boolean> {
  const entry = _entries.get(token);
  if (!entry) return Promise.resolve(false);
  if (entry.visible) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const waiters = _visibleWaiters.get(token) || [];
      const next = waiters.filter((w) => w.resolve !== resolve);
      if (next.length) _visibleWaiters.set(token, next);
      else _visibleWaiters.delete(token);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    const waiters = _visibleWaiters.get(token) || [];
    waiters.push({ resolve, timer });
    _visibleWaiters.set(token, waiters);
  });
}

/**
 * IPC 入口：`transcript_glossary.confirm`。
 *
 * `accepted` 里放的是**用户勾选的 entryRef**；`acceptAll: true` 表示"全选"
 * （渲染层也可能直接把全部 ref 放进 accepted，两种都支持）。
 * 只接受 token 里真实存在的 ref——不信任渲染层传来的任意集合。
 */
export function resolveGlossaryConfirmation(
  token: string,
  accepted: readonly string[],
  acceptAll = false,
): boolean {
  const entry = _entries.get(token);
  if (!entry) {
    log.warn('resolve unknown token', { confirmation_id: maskId(token), pending: _entries.size });
    return false;
  }
  if (entry.accepted) {
    log.warn('resolve duplicate', { confirmation_id: maskId(token) });
    return false;
  }
  const known = new Set(entry.items.map((i) => i.entryRef));
  const picked = new Set<string>();
  if (acceptAll) {
    for (const ref of known) picked.add(ref);
  } else {
    for (const ref of accepted) {
      const value = String(ref || '');
      if (known.has(value)) picked.add(value);
    }
  }
  entry.accepted = picked;
  log.info('resolve completed', { confirmation_id: maskId(token), picked: picked.size, offered: known.size });
  return true;
}

export type ConsumeGlossaryOutcome =
  | { outcome: 'accepted'; acceptedIds: string[] }
  | { outcome: 'pending' }
  | { outcome: 'stale' }
  | { outcome: 'invalid' };

/**
 * 工具侧：取回用户的选择并**一次性消费**令牌。
 *
 *  - `accepted`：返回用户勾选的 `entryRef`（可能为空集 = 用户全不选，合法）。
 *  - `pending`：卡片还没被点，让模型等用户回复。
 *  - `stale`：正文与发卡时不一致 → 令牌作废，必须重新扫描重新确认。
 *  - `invalid`：未知 / 过期 / 重复使用。
 */
export function consumeGlossaryConfirmation(token: string, text: string): ConsumeGlossaryOutcome {
  const entry = _entries.get(token);
  if (!entry) {
    log.warn('consume unknown token', { confirmation_id: maskId(token), pending: _entries.size });
    return { outcome: 'invalid' };
  }
  if (entry.textSha256 !== sha256(text)) {
    log.warn('consume text mismatch (stale token)', { confirmation_id: maskId(token) });
    deleteEntry(token);
    return { outcome: 'stale' };
  }
  if (!entry.accepted) return { outcome: 'pending' };
  const acceptedIds = [...entry.accepted];
  deleteEntry(token); // 一次性：消费即删，不可重放
  return { outcome: 'accepted', acceptedIds };
}

/**
 * 由扫描候选构造卡片条目：按 `entryRef` 聚合（同一词出现多次只问一次）。
 *
 * 与面板的 `groupCandidates` 同语义（面板在渲染层做同一件事），
 * 这里在主进程做，是为了把"问什么"在发卡时**冻结**下来——渲染层只负责勾选，
 * 不再自己推导候选，避免两边规则漂移。
 */
export function buildConfirmItems(
  candidates: readonly CorrectionCandidate[],
  limit = 40,
): GlossaryConfirmItem[] {
  const byRef = new Map<string, GlossaryConfirmItem>();
  for (const c of candidates) {
    const ref = String(c.entryRef || '');
    if (!ref) continue;
    const existing = byRef.get(ref);
    if (existing) {
      existing.count += 1;
      continue;
    }
    byRef.set(ref, {
      entryRef: ref,
      wrong: String(c.wrong || ''),
      correct: String(c.correct || ''),
      action: c.action === 'delete' ? 'delete' : 'replace',
      riskLevel: c.riskLevel,
      count: 1,
      context: String(c.context || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      ignoredCount: Number(c.ignoredCount || 0),
    });
  }
  return [...byRef.values()].slice(0, limit);
}
