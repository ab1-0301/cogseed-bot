/**
 * A2A 发送侧（AC-04/09）——「我在会话里点名一个联系人」变成一次跨方提问。
 *
 * 与接待侧对称：发起方也有自己的 A2A 会话（marker `role=initiator`），问题和对方的
 * 回答都以气泡落在这个会话里，而不是只出现在收件箱条上。会话 id 就是交换 id
 * （双方账号派生的 `a2a-<hash>`），所以同一个人只会有一个 A2A 会话，追问沿用同一个。
 *
 * 三条边界：
 * - 只能问联系人（关系权威在 Hub，本地缓存里没有就是没有）；
 * - 交换 id 由**本方账号 + 对方账号**派生，发起侧必须知道自己的账号 id（Hub 唯一来源）；
 * - 送不出去就不在本地留一条"看起来发出去了"的气泡：先 relay，成功后才落库。
 */

import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import { createConversation, getConversation, updateConversation } from '../chats';
import { appendHistory, getCachedContact } from '../contacts/store';
import { hubSelfAccountId } from '../contacts/hub-client';
import { a2aConversationId } from './extensions';
import { isOutboundMarker, parseA2AConversationMarker, type A2AConversationMarker } from './conversation-marker';
import { sendRelayMessageDetailed, type RelayMessage } from './relay-client';

const log = createLogger('a2a-outbound');

export interface SendQuestionResult {
  sent: boolean;
  conversationId?: string;
  error?: string;
}

export interface OutboundDeps {
  send?: (input: { to: string; conversationId: string; kind: RelayMessage['kind']; text: string }) => Promise<{ messageId: string } | null>;
  /** 带错误码的发送（缺省用真实 relay）；给了它就不再用 `send`。 */
  sendDetailed?: (input: { to: string; conversationId: string; kind: RelayMessage['kind']; text: string }) => Promise<{ ok: true; messageId: string } | { ok: false; code: string }>;
  selfAccountId?: () => Promise<string | null>;
  record?: (input: { userId: string; conversationId: string; actorId: string; actorName: string; text: string }) => Promise<void>;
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
  } as never);
}

/** 发起方会话：没有就建，并把 marker 写成 initiator（同一交换复用同一个会话）。 */
async function ensureInitiatorConversation(
  userId: string,
  input: { conversationId: string; peerUserId: string; peerName: string },
): Promise<A2AConversationMarker> {
  const existing = await getConversation(userId, input.conversationId).catch(() => null);
  const marker = parseA2AConversationMarker(existing?.a2a);
  if (marker) {
    // 同一条线程可能同时承载「对方来访」（inbound/state/workspace）和「我提问」
    // （outgoing）。只补方向位与名字，绝不覆盖来访状态——覆盖会让等待中的
    // 确认流程消失。
    const merged: A2AConversationMarker = {
      ...marker,
      outgoing: true,
      peer_name: input.peerName || marker.peer_name,
    };
    await updateConversation(userId, input.conversationId, { a2a: merged });
    return merged;
  }

  if (!existing) {
    await createConversation(userId, {
      conversationId: input.conversationId,
      title: `与 ${input.peerName} 的对话`,
      // 同一条交换被用户删过（软删除）时接上原会话，而不是让这个联系人再也问不了。
      reviveDeleted: true,
    });
  }
  const next: A2AConversationMarker = {
    outgoing: true,
    peer_user_id: input.peerUserId,
    peer_name: input.peerName,
    state: 'active',
    exchange_id: input.conversationId,
  };
  await updateConversation(userId, input.conversationId, { a2a: next });
  return next;
}

/**
 * 问一个联系人一个问题。
 *
 * 返回 `error` 而不是抛错：界面要把原因（不是联系人 / 送不出去）显示成提示，而不是
 * 让一个 rejection 冒到未处理的地方。
 */
export async function sendA2AQuestion(
  userId: string,
  input: { contactUserId: string; text: string },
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
  // 一个联系人一条会话（无序 id）：两个方向都落在同一条线程里，不再各开一条。
  const conversationId = a2aConversationId(selfAccountId, peerUserId);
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
  return { sent: true, conversationId };
}

/**
 * 对方的回答落到发起方会话里（由 relay 泵调用）。
 *
 * 只在「这条交换确实是我发起的」时落库：一个答案落在没有 marker 的会话上，说明本机
 * 并不知道这次交换，宁可不显示也不要把陌生内容塞进用户的对话。
 */
export async function appendIncomingAnswer(
  userId: string,
  message: RelayMessage,
  deps: OutboundDeps = {},
): Promise<boolean> {
  const conversationId = String(message.conversationId || '').trim();
  if (!conversationId || !safeId(conversationId)) return false;
  const conversation = await getConversation(userId, conversationId).catch(() => null);
  const marker = parseA2AConversationMarker(conversation?.a2a);
  // 只有「我发起的交换」才有资格把回答落进会话；接访侧收到 answer 说明对方在乱发。
  // 只有「我在这个会话里问过对方」才收对方的回答；别人来访的会话里没有我的提问，
  // 收到 answer 属于乱发。
  if (!marker || !isOutboundMarker(marker) || marker.peer_user_id !== message.fromAccount) return false;

  const peerName = String(message.fromName || marker.peer_name || message.fromAccount).trim();
  try {
    await (deps.record ?? recordConversationMessage)({
      userId,
      conversationId,
      actorId: a2aPeerAssistantActorId(message.fromAccount),
      actorName: `${peerName} 的助理`,
      text: String(message.text || '').trim().slice(0, 16_000),
    });
    await appendHistory(userId, {
      contactUserId: message.fromAccount,
      direction: 'in',
      summary: String(message.text || '').trim().slice(0, 200),
      at: message.createdAt || new Date().toISOString(),
    });
    return true;
  } catch (error) {
    log.warn('incoming answer recorded locally failed', {
      conversationId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
