/**
 * A2A 发送侧（AC-04/09）——「我在会话里点名一个联系人」变成一次跨方提问。
 *
 * One contact relation may own multiple conversation instances. A single instance
 * is shared bidirectionally by both clients, while its marker independently tracks
 * inbound and outgoing directions.
 *
 * 与接待侧对称：本方问题和对方回答都以气泡落在对应的 A2A 会话实例里，而不是只出现
 * 在收件箱条上。发送成功后 marker 记录 `outgoing` 方向，不覆盖同一实例已有的 `inbound` 状态。
 *
 * 三条边界：
 * - 只能问联系人（关系权威在 Hub，本地缓存里没有就是没有）；
 * - 新实例 id 由**本方账号 + 对方账号 + request id**派生，本方账号 id 仍以 Hub 为唯一来源；
 * - 送不出去就不在本地留一条"看起来发出去了"的气泡：先 relay，成功后才落库。
 */

import { randomUUID } from 'node:crypto';
import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import {
  createConversation,
  reserveA2AConversationId,
  updateConversationAtomic,
} from '../chats';
import { appendHistory, getCachedContact } from '../contacts/store';
import { hubSelfAccountId } from '../contacts/hub-client';
import { a2aConversationId, a2aConversationInstanceId } from './extensions';
import {
  isOutboundMarker,
  parseA2AConversationMarker,
  transitionA2AConversation,
  type A2AConversationMarker,
} from './conversation-marker';
import { sendRelayMessageDetailed, type RelayMessage } from './relay-client';

const log = createLogger('a2a-outbound');

export interface SendQuestionResult {
  /** Relay delivery truth. An error may coexist with true when the relationship ended after delivery. */
  sent: boolean;
  conversationId?: string;
  error?: string;
}

export type A2AQuestionMode = 'new' | 'continue';

export interface SendQuestionInput {
  contactUserId: string;
  text: string;
  mode?: A2AQuestionMode;
  requestId?: string;
  conversationId?: string;
}

export interface OutboundDeps {
  send?: (input: {
    to: string;
    conversationId: string;
    kind: RelayMessage['kind'];
    text: string;
  }) => Promise<{ messageId: string } | null>;
  /** 带错误码的发送（缺省用真实 relay）；给了它就不再用 `send`。 */
  sendDetailed?: (input: {
    to: string;
    conversationId: string;
    kind: RelayMessage['kind'];
    text: string;
  }) => Promise<{ ok: true; messageId: string } | { ok: false; code: string }>;
  selfAccountId?: () => Promise<string | null>;
  record?: (input: {
    userId: string;
    conversationId: string;
    actorId: string;
    actorName: string;
    text: string;
  }) => Promise<void>;
  newRequestId?: () => string;
}

export async function prepareA2AQuestion(
  userId: string,
  contactUserId: string,
  deps: Pick<OutboundDeps, 'selfAccountId' | 'newRequestId'> = {},
): Promise<{ prepared: true; requestId: string } | { prepared: false; error: string }> {
  const peerUserId = String(contactUserId || '').trim();
  if (!peerUserId || !(await getCachedContact(userId, peerUserId))) {
    return { prepared: false, error: 'not_contact' };
  }
  if (!(await (deps.selfAccountId ?? hubSelfAccountId)())) {
    return { prepared: false, error: 'no_account' };
  }
  const requestId = String((deps.newRequestId ?? randomUUID)()).trim();
  return safeId(requestId)
    ? { prepared: true, requestId }
    : { prepared: false, error: 'invalid_request' };
}

/**
 * Hub 的拒收原因 → 界面文案键的后半段（`composer.a2a.send_failed_<reason>`）。
 *
 * 「对方关了接收提问」「已不是联系人」是服务端明确拒绝，必须原样说清楚；其余都归到
 * 一般失败，别把网络问题说成对方拒绝。
 */
export function relayFailureReason(code: string): string {
  const normalized = String(code || '').trim().toUpperCase();
  if (normalized === 'QUESTIONS_DISABLED') return 'questions_disabled';
  if (normalized === 'NOT_CONTACT') return 'not_contact';
  return 'delivery_failed';
}

/** 对方助理在本方会话里的 actor id：和「对方本人」区分开，气泡上才写得出「X 的助理」。 */
export function a2aPeerAssistantActorId(accountId: string): string {
  const sanitized = String(accountId || '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 44);
  return `a2a_${sanitized || 'peer'}_assistant`;
}

/**
 * 把一条消息作为「已发生的对话」写进会话（不启动任何运行）。
 *
 * 用 bus 的 `internalControl` + 只发给本人：这是宿主替双方记录的事实，不是用户新提交，
 * 所以既不该触发助理，也不该被当成用户的下一次输入。
 */
async function recordConversationMessage(input: {
  userId: string;
  conversationId: string;
  actorId: string;
  actorName: string;
  text: string;
  withinConversationWrite?: boolean;
}): Promise<void> {
  const bus = await import('../group_chat/bus');
  const state = await import('../group_chat/state');
  if (input.actorId !== 'user') {
    await state.addMember(input.userId, input.conversationId, {
      kind: 'agent',
      id: input.actorId,
      name: input.actorName,
    }).catch(() => false);
  }
  await bus.enqueue({
    uid: input.userId,
    cid: input.conversationId,
    fromActorId: input.actorId,
    text: input.text,
    forceTo: ['user'],
    internalControl: true,
    skipKstarRouting: true,
    skipConversationActivityBump: input.withinConversationWrite === true,
  } as never);
}

/** Ensure this instance exists and mark its outgoing direction without replacing inbound state. */
async function ensureInitiatorConversation(
  userId: string,
  input: { conversationId: string; peerUserId: string; peerName: string },
): Promise<A2AConversationMarker> {
  const reservation = await reserveA2AConversationId(userId, input.conversationId);
  if (reservation.state !== 'live') {
    await createConversation(userId, {
      conversationId: input.conversationId,
      title: `与 ${input.peerName} 的对话`,
      // 非终态交换被用户删过时可以接上；ended 墓碑在同一写事务内拒绝复活。
      reviveDeletedA2AForPeer: input.peerUserId,
    });
  }
  let resolved: A2AConversationMarker | null = null;
  await updateConversationAtomic(userId, input.conversationId, async (current) => {
    const marker = parseA2AConversationMarker(current.a2a);
    if (marker && marker.peer_user_id !== input.peerUserId) {
      throw new Error('invalid a2a initiator conversation');
    }
    if (!marker && reservation.state !== 'missing') throw new Error('invalid a2a initiator conversation');
    // ended 是关系删除后的终态。即使 relay 已经离开本机，迟到的本地收尾也不能复活它。
    if (marker?.state === 'ended') {
      resolved = marker;
      return null;
    }
    // 同一个会话实例可能同时承载「对方来访」（inbound/state/workspace）和「我提问」
    // （outgoing）。只补方向位与名字，绝不覆盖来访状态。
    let next: A2AConversationMarker = marker
      ? { ...marker, outgoing: true, peer_name: input.peerName || marker.peer_name }
      : {
        outgoing: true,
        peer_user_id: input.peerUserId,
        peer_name: input.peerName,
        state: 'active',
        exchange_id: input.conversationId,
      };
    // 联系人删除可能已完成，而删除扫描发生在这个新会话创建之前。关系检查放在
    // 同一会话写队列里，确保此时只能写 active 或直接写终态 ended。
    if (!(await getCachedContact(userId, input.peerUserId))) {
      next = transitionA2AConversation(next, 'ended');
    }
    resolved = next;
    return { a2a: next };
  });
  if (!resolved) throw new Error('a2a initiator conversation unavailable');
  return resolved;
}

async function resolveConversationId(
  userId: string,
  selfAccountId: string,
  peerUserId: string,
  input: SendQuestionInput,
): Promise<string | null> {
  if (input.mode === 'new') {
    const requestId = String(input.requestId || '').trim();
    if (!safeId(requestId)) return null;
    const cid = a2aConversationInstanceId(selfAccountId, peerUserId, requestId);
    const reservation = await reserveA2AConversationId(userId, cid);
    if (reservation.state === 'missing') return cid;
    const marker = reservation.marker;
    return marker && isOutboundMarker(marker)
      && marker.peer_user_id === peerUserId && marker.state !== 'ended'
      ? cid
      : null;
  }
  if (input.mode === 'continue') {
    const cid = String(input.conversationId || '').trim();
    if (!safeId(cid)) return null;
    const reservation = await reserveA2AConversationId(userId, cid);
    const marker = reservation.state === 'live' ? reservation.marker : null;
    return marker && marker.peer_user_id === peerUserId && marker.state !== 'ended' ? cid : null;
  }
  if (input.mode !== undefined) return null;
  // Legacy callers that omit an explicit mode retain the deterministic account-pair
  // conversation ID. New UI calls always provide new or continue explicitly.
  const cid = a2aConversationId(selfAccountId, peerUserId);
  const reservation = await reserveA2AConversationId(userId, cid);
  if (reservation.state === 'missing') return cid;
  const marker = reservation.marker;
  return marker && marker.peer_user_id === peerUserId && marker.state !== 'ended' ? cid : null;
}

/**
 * 问一个联系人一个问题。
 *
 * 返回 `error` 而不是抛错：界面要把原因（不是联系人 / 送不出去）显示成提示，而不是
 * 让一个 rejection 冒到未处理的地方。
 */
export async function sendA2AQuestion(
  userId: string,
  input: SendQuestionInput,
  deps: OutboundDeps = {},
): Promise<SendQuestionResult> {
  const peerUserId = String(input.contactUserId || '').trim();
  const text = String(input.text || '').trim();
  if (!peerUserId || !text) return { sent: false, error: 'invalid_question' };

  const contact = await getCachedContact(userId, peerUserId);
  if (!contact) return { sent: false, error: 'not_contact' };

  const selfAccountId = await (deps.selfAccountId ?? hubSelfAccountId)();
  if (!selfAccountId) {
    // 没有账号身份就派生不出交换 id，对方也就回不到这条会话上。
    return { sent: false, error: 'no_account' };
  }
  const conversationId = await resolveConversationId(userId, selfAccountId, peerUserId, input);
  if (!conversationId) {
    return {
      sent: false,
      error: input.mode !== undefined ? 'invalid_conversation' : 'invalid_exchange',
    };
  }
  if (!safeId(conversationId)) return { sent: false, error: 'invalid_exchange' };

  const peerName = String(contact.name || '').trim() || peerUserId;
  let failure: string | null = null;
  if (deps.send) {
    const sent = await deps.send({ to: peerUserId, conversationId, kind: 'question', text }).catch(() => null);
    if (!sent) failure = 'delivery_failed';
  } else {
    const sendDetailed = deps.sendDetailed ?? sendRelayMessageDetailed;
    const sent = await sendDetailed({ to: peerUserId, conversationId, kind: 'question', text }).catch(
      () => ({ ok: false as const, code: 'HUB_UNREACHABLE' }),
    );
    if (sent.ok === false) failure = relayFailureReason(sent.code);
  }
  if (failure) return { sent: false, conversationId, error: failure };

  try {
    await ensureInitiatorConversation(userId, { conversationId, peerUserId, peerName });
    await (deps.record ?? recordConversationMessage)({
      userId,
      conversationId,
      actorId: 'user',
      actorName: 'user',
      text,
    });
    await appendHistory(userId, {
      contactUserId: peerUserId,
      direction: 'out',
      summary: text.slice(0, 200),
      at: new Date().toISOString(),
    });
  } catch (error) {
    // 对方已经收到了：本地记录失败只影响显示，不能因此回滚或重发。
    log.warn('outbound question recorded locally failed', {
      conversationId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  // Relay 已成功，不能把结果说成“未发送”。但若关系在发送期间消失，本地 marker
  // 必须收尾，且返回 not_contact 让调用方知道这条交换不能继续。
  if (!(await getCachedContact(userId, peerUserId))) {
    const { endExchangesWithPeer } = await import('./end-exchange');
    await endExchangesWithPeer(userId, peerUserId);
    return { sent: true, conversationId, error: 'not_contact' };
  }
  return { sent: true, conversationId };
}

/**
 * 对方的回答落到带 `outgoing` 方向的本方会话实例里（由 relay 泵调用）。
 *
 * 只在 marker 证明本方曾在该实例提问时落库；没有 marker 或只有 `inbound` 的实例
 * 收到答案都不应把陌生内容塞进用户的对话。
 */
export async function appendIncomingAnswer(
  userId: string,
  message: RelayMessage,
  deps: OutboundDeps = {},
): Promise<boolean> {
  const conversationId = String(message.conversationId || '').trim();
  if (!conversationId || !safeId(conversationId)) return false;
  let accepted = false;
  try {
    await updateConversationAtomic(userId, conversationId, async (current) => {
      const marker = parseA2AConversationMarker(current.a2a);
      // `outgoing` proves this side initiated the exchange. Recheck it and
      // contact authority at the serialized persistence point.
      if (!marker || !isOutboundMarker(marker) || marker.state === 'ended'
        || marker.peer_user_id !== message.fromAccount
        || !(await getCachedContact(userId, message.fromAccount))) return null;
      const peerName = String(message.fromName || marker.peer_name || message.fromAccount).trim();
      const actorId = a2aPeerAssistantActorId(message.fromAccount);
      const recordInput = {
        userId,
        conversationId,
        actorId,
        actorName: `${peerName} 的助理`,
        text: String(message.text || '').trim().slice(0, 16_000),
      };
      if (deps.record) await deps.record(recordInput);
      else await recordConversationMessage({ ...recordInput, withinConversationWrite: true });
      await appendHistory(userId, {
        contactUserId: message.fromAccount,
        direction: 'in',
        summary: String(message.text || '').trim().slice(0, 200),
        at: message.createdAt || new Date().toISOString(),
      });
      accepted = true;
      return { agent_ids: Array.from(new Set([...(current.agent_ids || []), actorId])) };
    });
    return accepted;
  } catch (error) {
    log.warn('incoming answer recorded locally failed', {
      conversationId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
