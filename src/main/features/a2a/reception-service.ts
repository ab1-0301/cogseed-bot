/**
 * A2A 接待（AC-04/05）：把「收到一个问题」变成「一个接访会话」。
 *
 * 这一步只做**决策与会话落库**，不跑助理：首问进入 waiting（等人确认，D-04），
 * 已接受的会话进入 active 并交给后续运行。把决策与执行分开，是为了让"要不要问本人"
 * 这条规则可以被单独验证，而不是埋在运行链路里。
 */

import { createConversation, getConversation, updateConversation } from '../chats';
import { parseA2AConversationMarker, transitionA2AConversation, type A2AConversationMarker } from './conversation-marker';
import { planInboundA2A } from './inbound';
import { a2aConversationId } from './extensions';

export interface InboundQuestion {
  messageId: string;
  fromAccount: string;
  conversationId: string;
  text: string;
}

export interface ReceptionOutcome {
  conversationId: string;
  marker: A2AConversationMarker;
  /** true 表示还需要接收方本人确认（首问，D-04）。 */
  awaitingConfirmation: boolean;
  rejected?: string;
}

/** 找到承载这次交换的本地会话；没有就建一个，并写明它是接访侧。 */
async function ensureReceptionConversation(userId: string, message: InboundQuestion): Promise<string> {
  const existing = await getConversation(userId, message.conversationId).catch(() => null);
  if (existing) return existing.conversation_id;
  const cid = message.conversationId;
  await createConversation(userId, { conversationId: cid, title: `${message.fromAccount} 的来访` });
  return cid;
}

export async function handleInboundQuestion(userId: string, message: InboundQuestion): Promise<ReceptionOutcome | null> {
  const cid = await ensureReceptionConversation(userId, message);
  const conversation = await getConversation(userId, cid).catch(() => null);
  const existingMarker = parseA2AConversationMarker(conversation?.a2a);

  const plan = planInboundA2A({
    extension: {
      conversation_id: a2aConversationId(userId, message.fromAccount),
      kind: 'question',
      visibility: 'cross',
      recipient_user: userId,
    },
    localUserId: userId,
    peerUserId: message.fromAccount,
    existingMarker,
  });
  if ('rejected' in plan) return null;

  // 首问：marker 停在 waiting，等本人确认；已接受：保持 active 交给运行。
  const marker = plan.needsConfirmation
    ? plan.marker
    : (existingMarker ?? transitionA2AConversation(plan.marker, 'active'));
  await updateConversation(userId, cid, { a2a: marker });
  return { conversationId: cid, marker, awaitingConfirmation: plan.needsConfirmation };
}
