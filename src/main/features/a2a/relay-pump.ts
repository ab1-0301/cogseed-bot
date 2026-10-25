/**
 * A2A relay 泵（H-04）：主进程侧的**唯一** relay 消费点。
 *
 * relay 是「投递即删」的：一条消息被谁拉走就归谁。所以消费点只能有一个，而且不能
 * 由「用户正开在某个会话里」决定——接待要能在任意页面上发生（AC-04/05）。渲染层
 * 因此不再轮询，只订阅 `a2a:relay` 推送。
 *
 * 收到什么就做什么：
 * - `question` → 走 `handleInboundQuestion` 决策：首问等本人确认（顺带排 5 分钟
 *   提示），已接受的接访直接开跑；
 * - 其它（`answer`/`correction`）→ 只是给对方看的一条消息，推给界面。
 *
 * 运行不在这里等：接待跑一次可能几分钟，泵只负责把它启动，结果靠事件回推。
 */

import { createLogger } from '../../logger';
import { pollRelayMessages, relayConfigured, type RelayMessage } from './relay-client';
import { handleInboundQuestion } from './reception-service';
import { runReception } from './reception-run';
import { scheduleReceptionNudge } from './reception-nudge';
import { getCachedContact } from '../contacts/store';
import { appendIncomingAnswer } from './outbound';

const log = createLogger('a2a-relay-pump');

/** 轮询间隔：与旧渲染层一致，够快且不会给 Hub 压力。 */
export const A2A_RELAY_POLL_MS = 4000;

export type RelayPumpEvent =
  | {
    type: 'question';
    message: RelayMessage;
    conversationId: string;
    /** true＝等本人确认；false＝已交助理开跑。 */
    awaitingConfirmation: boolean;
    defaultWorkspace?: string;
    defaultAgentId?: string;
  }
  | { type: 'message'; message: RelayMessage }
  | { type: 'ignored'; message: RelayMessage; reason: string }
  | { type: 'reception-result'; messageId: string; conversationId: string; status: string };

export interface RelayPumpDeps {
  poll?: (since?: string) => Promise<RelayMessage[] | null>;
  /** 当前活跃用户；没有用户时本轮跳过（不消费消息）。 */
  activeUserId?: () => Promise<string | null> | string | null;
  /** 收下一条消息；测试用替身，缺省是真实决策 + 运行。 */
  receive?: (userId: string, message: RelayMessage) => Promise<void>;
  onEvent?: (event: RelayPumpEvent) => void;
  intervalMs?: number;
  setIntervalFn?: (handler: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
}

/** 每用户游标：只活在内存里。重启后从头拉一次，问题类由台账去重。 */
const cursors = new Map<string, string>();
let running = false;
let tickHandle: unknown = null;
let inFlight = false;
let lastFailureLogAt = 0;

function emit(deps: RelayPumpDeps, event: RelayPumpEvent): void {
  try {
    deps.onEvent?.(event);
  } catch (error) {
    log.warn('relay pump event dispatch failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 收下一条入站消息（泵与测试共用）。
 *
 * 决策在 `handleInboundQuestion` 里（会话/联系人/状态机），这里只负责「跑」与
 * 「告诉界面」；没有可用的本人（用户还没登录/初始化）时不做任何事。
 */
export async function receiveRelayMessage(
  userId: string,
  message: RelayMessage,
  deps: RelayPumpDeps = {},
): Promise<void> {
  const kind = message.kind;
  if (kind !== 'question') {
    // 对方助理的回答：落进发起方那条 A2A 会话，再推给界面。
    const accepted = await appendIncomingAnswer(userId, message).catch((error) => {
      log.warn('relay answer append failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    });
    if (accepted) emit(deps, { type: 'message', message });
    return;
  }
  let decision: Awaited<ReturnType<typeof handleInboundQuestion>>;
  try {
    decision = await handleInboundQuestion(userId, {
      messageId: message.messageId,
      fromAccount: message.fromAccount,
      conversationId: message.conversationId,
      text: message.text,
      ...(message.fromName ? { fromName: message.fromName } : {}),
    });
  } catch (error) {
    log.warn('relay pump inbound decision failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    emit(deps, { type: 'ignored', message, reason: 'decision_failed' });
    return;
  }
  if (decision.accepted === false) {
    emit(deps, { type: 'ignored', message, reason: decision.reason });
    return;
  }
  const { outcome } = decision;
  if (outcome.awaitingConfirmation) {
    // 5 分钟后代说一句「稍后回复」（D-23）；确认/拒绝时由 IPC 取消。
    scheduleReceptionNudge(userId, outcome.conversationId, message.fromAccount);
    const contact = await getCachedContact(userId, message.fromAccount).catch(() => null);
    emit(deps, {
      type: 'question',
      message,
      conversationId: outcome.conversationId,
      awaitingConfirmation: true,
      // 联系人详情里设过的默认接待范围：预填进确认弹窗，仍要本人点确认（FR-06）。
      ...(contact?.defaultWorkspace ? { defaultWorkspace: contact.defaultWorkspace } : {}),
      ...(contact?.defaultAgentId ? { defaultAgentId: contact.defaultAgentId } : {}),
    });
    return;
  }

  emit(deps, {
    type: 'question',
    message,
    conversationId: outcome.conversationId,
    awaitingConfirmation: false,
  });
  // 后台跑：泵不在这里等一次接待运行。
  void runReception(userId, {
    messageId: message.messageId,
    fromAccount: message.fromAccount,
    conversationId: outcome.conversationId,
    text: message.text,
    ...(message.fromName ? { fromName: message.fromName } : {}),
  }).then((result) => {
    emit(deps, {
      type: 'reception-result',
      messageId: message.messageId,
      conversationId: outcome.conversationId,
      status: result.status,
    });
  }).catch((error) => {
    log.warn('relay pump reception run failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    emit(deps, {
      type: 'reception-result',
      messageId: message.messageId,
      conversationId: outcome.conversationId,
      status: 'failed',
    });
  });
}

/** 一轮拉取：拉到的消息逐条交给 `receiveRelayMessage`，游标推进到最新一条。 */
export async function pumpOnce(deps: RelayPumpDeps = {}): Promise<number> {
  if (inFlight) return 0;
  inFlight = true;
  try {
    const uid = String((await deps.activeUserId?.()) || '').trim();
    if (!uid) return 0;
    const poll = deps.poll ?? pollRelayMessages;
    const since = cursors.get(uid);
    const messages = await poll(since || undefined);
    if (!messages) {
      // 失败每 4 秒一次，只按分钟留一条，避免刷日志。
      if (Date.now() - lastFailureLogAt > 60_000) {
        lastFailureLogAt = Date.now();
        log.warn('relay poll unavailable', { since: since || null });
      }
      return 0;
    }
    if (!messages.length) return 0;
    log.info('relay poll delivered', { count: messages.length });
    const receive = deps.receive ?? ((userId: string, message: RelayMessage) => receiveRelayMessage(userId, message, deps));
    for (const message of messages) {
      if (!message || !message.messageId) continue;
      try {
        await receive(uid, message);
      } catch (error) {
        log.warn('relay pump message handling failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (message.createdAt) cursors.set(uid, message.createdAt);
    }
    return messages.length;
  } catch (error) {
    log.warn('relay pump poll failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  } finally {
    inFlight = false;
  }
}

/** 启动泵；重复调用是空操作。返回停止函数。 */
export function startRelayPump(deps: RelayPumpDeps = {}): () => void {
  if (running) return stopRelayPump;
  // 没配置 Hub 时不必空转：这个功能整体关闭。
  if (!deps.poll && !relayConfigured()) {
    log.info('relay pump skipped: a2a hub not configured');
    return () => {};
  }
  running = true;
  log.info('relay pump started', { interval_ms: deps.intervalMs ?? A2A_RELAY_POLL_MS });
  const setI = deps.setIntervalFn ?? ((handler: () => void, ms: number) => setInterval(handler, ms));
  const handle = setI(() => { void pumpOnce(deps); }, deps.intervalMs ?? A2A_RELAY_POLL_MS);
  if (typeof (handle as { unref?: () => void }).unref === 'function') (handle as { unref: () => void }).unref();
  tickHandle = handle;
  void pumpOnce(deps);
  return stopRelayPump;
}

export function stopRelayPump(): void {
  if (!running) return;
  running = false;
  const clear = clearInterval;
  if (tickHandle !== null) clear(tickHandle as never);
  tickHandle = null;
}

/** 测试用：重置内存状态（游标、运行标记）。 */
export function resetRelayPumpForTest(): void {
  cursors.clear();
  inFlight = false;
}
