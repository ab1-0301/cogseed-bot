/**
 * A2A 接待（AC-04/05/16）：「收到一个问题」→「会话该处于什么状态」。
 *
 * 这一步只做**决策与会话落库**，不跑助理：首问进入 waiting（等人确认，D-04），
 * 已接受的会话进入 active 并可交给 `reception-run.ts` 运行。把决策与执行分开，
 * 是为了让「要不要问本人」这条规则可以被单独验证，而不是埋在运行链路里。
 *
 * 来访必须来自联系人：Hub 的 relay 端点只校验收件人账号，不校验关系，所以
 * 「是不是联系人」这一关只能在客户端把住（否则任何知道账号的人都能叫起助理）。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { safeId } from '../../storage';
import { createLogger } from '../../logger';
import {
  createConversation,
  getConversation,
  reserveA2AConversationId,
  updateConversationAtomic,
} from '../chats';
import { getCachedContact } from '../contacts/store';
import { isInboundMarker, parseA2AConversationMarker, transitionA2AConversation, type A2AConversationMarker } from './conversation-marker';
import { planInboundA2A } from './inbound';

const log = createLogger('a2a-reception-service');

export interface InboundQuestion {
  messageId: string;
  fromAccount: string;
  conversationId: string;
  text: string;
  /** 对端显示名（Hub 联表带回）；没有就退回账号。 */
  fromName?: string;
}

export interface ReceptionOutcome {
  conversationId: string;
  marker: A2AConversationMarker;
  /** true 表示还需要接收方本人确认（首问，D-04）。 */
  awaitingConfirmation: boolean;
  /** 首问等待本人确认：这次运行还没开始，也不应该开始。 */
  rejected?: string;
}

export type InboundDecision =
  | { accepted: true; outcome: ReceptionOutcome }
  | { accepted: false; reason: 'not_contact' | 'rejected' | 'conversation_unavailable' };

/** 找到承载这次交换的本地会话；没有就建一个，并写明它是接访侧。 */
async function ensureReceptionConversation(userId: string, message: InboundQuestion): Promise<string> {
  const cid = message.conversationId;
  const reservation = await reserveA2AConversationId(userId, cid);
  if (reservation.state === 'live') return cid;
  if (reservation.state === 'deleted' && reservation.marker?.state === 'ended') {
    throw new Error('terminal a2a conversation tombstone');
  }
  const who = String(message.fromName || '').trim() || message.fromAccount;
  // 会话删除是软删除（回收站）：关系还在、交换没结束，对端再来问就把同一条会话
  // 接上，而不是让这次交换永久不可达。真正「结束」只有删除联系人（AC-10）。
  await createConversation(userId, {
    conversationId: cid,
    title: `${who} 的来访`,
    reviveDeletedA2AForPeer: message.fromAccount,
  });
  return cid;
}

/**
 * Decide what to do with an inbound question, persisting the marker.
 *
 * `existingMarker` is re-read from the conversation rather than trusted from the
 * caller: the marker is the authorization for future runs, so it must come from
 * storage every time.
 */
export async function handleInboundQuestion(userId: string, message: InboundQuestion): Promise<InboundDecision> {
  const fromAccount = String(message.fromAccount || '').trim();
  const cid = String(message.conversationId || '').trim();
  if (!fromAccount || !cid) return { accepted: false, reason: 'rejected' };

  // 不是联系人 → 不建会话、不叫助理（relay 端点不校验关系，这一关必须在这里）。
  const contact = await getCachedContact(userId, fromAccount);
  if (!contact) {
    log.warn('a2a question dropped: sender is not a contact', { cid });
    return { accepted: false, reason: 'not_contact' };
  }

  let conversationId: string;
  try {
    conversationId = await ensureReceptionConversation(userId, message);
  } catch (error) {
    // 会话 cid 上有墓碑（本人删过这次交换）：不复活、不回答，也不当作运行失败。
    log.info('a2a question dropped: conversation unavailable', {
      cid,
      error: error instanceof Error ? error.message : String(error),
    });
    return { accepted: false, reason: 'conversation_unavailable' };
  }
  let marker: A2AConversationMarker | null = null;
  let needsConfirmation = false;
  let rejection: 'not_contact' | 'rejected' = 'rejected';
  await updateConversationAtomic(userId, conversationId, async (current) => {
    const existingMarker = parseA2AConversationMarker(current.a2a);
    // ended 是删除关系后的终态；即使联系人后来重新添加，同一交换也不能复活。
    if (existingMarker?.state === 'ended') return null;
    const currentContact = await getCachedContact(userId, fromAccount);
    if (!currentContact) {
      rejection = 'not_contact';
      return null;
    }
    const plan = planInboundA2A({
      extension: {
        // 交换 id 由发起方随消息带来：双方各自从本地 uid 推定会得到两个不同的值，
        // 那样 marker 上的 exchange_id 就永远对不上对端。
        conversation_id: conversationId,
        kind: 'question',
        visibility: 'cross',
        recipient_user: userId,
      },
      localUserId: userId,
      peerUserId: fromAccount,
      existingMarker,
    });
    if ('rejected' in plan) return null;
    needsConfirmation = plan.needsConfirmation;
    marker = plan.needsConfirmation
      ? { ...plan.marker, peer_name: String(message.fromName || '').trim() || currentContact.name }
      : (existingMarker ?? transitionA2AConversation(plan.marker, 'active'));
    return { a2a: marker };
  });
  if (!marker) {
    log.info('a2a question dropped after authority recheck', { cid: conversationId, reason: rejection });
    return { accepted: false, reason: rejection };
  }
  if (isInboundMarker(marker) && needsConfirmation) {
    // 等本人确认期间把原文记进本地台账：渲染层收件箱只是内存，重启后靠它恢复。
    // 不写会话记录——确认后开跑会正常入队一条，写两处会让问题在气泡里出现两遍。
    const { rememberPendingReception } = await import('./reception-run');
    await rememberPendingReception(userId, {
      conversationId,
      peerUserId: fromAccount,
      text: String(message.text || ''),
    }).catch((error) => {
      log.warn('pending reception not recorded', {
        cid: conversationId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return {
    accepted: true,
    outcome: { conversationId, marker, awaitingConfirmation: needsConfirmation },
  };
}

/** 工作区必须是一个真实存在的绝对目录：给助理的读根不能是拼出来的字符串。 */
export function normalizeReceptionWorkspace(raw: unknown): string | null | 'invalid' {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return null;
  if (!path.isAbsolute(value)) return 'invalid';
  try {
    if (!fs.statSync(value).isDirectory()) return 'invalid';
  } catch {
    return 'invalid';
  }
  return path.resolve(value);
}

/**
 * 接收方确认接待（D-04）：waiting → active，并记下这次接待的范围（工作区）。
 *
 * 会话的 `coding_project_dir` 同时被设为该工作区，运行时的读根因此就是本人授权的
 * 那一个目录（L1）——marker 上的 `workspace` 与运行实际使用的根不会各说各话。
 */
export async function confirmReception(
  userId: string,
  input: { conversationId: string; workspace?: unknown; spaceId?: unknown; assistantAgentId?: unknown },
): Promise<{ marker: A2AConversationMarker; workspace?: string; assistantAgentId?: string } | { error: string }> {
  const cid = String(input.conversationId || '').trim();
  if (!cid) return { error: 'conversation id is required' };
  const conversation = await getConversation(userId, cid).catch(() => null);
  const initialMarker = parseA2AConversationMarker(conversation?.a2a);
  if (!initialMarker) return { error: 'not an a2a conversation' };
  if (!isInboundMarker(initialMarker)) return { error: 'not a reception conversation' };
  if (initialMarker.state !== 'waiting' && initialMarker.state !== 'expired') {
    return { error: 'reception is not waiting' };
  }
  // 接待范围按「工作空间（空间）」选，不再让本人手填路径：空间 id → 该空间的
  // workspace 目录；空 = 会话默认工作区。『自定义目录』仍走 workspace 字段。
  const requestedSpace = typeof input.spaceId === 'string' ? input.spaceId.trim() : '';
  let resolved: string | undefined | 'invalid';
  if (requestedSpace) {
    if (!safeId(requestedSpace)) return { error: 'space not found' };
    const { spaceWorkspaceDir } = await import('../../paths');
    const dir = spaceWorkspaceDir(userId, requestedSpace);
    try {
      fs.mkdirSync(dir, { recursive: true });
      resolved = normalizeReceptionWorkspace(dir);
    } catch {
      resolved = 'invalid';
    }
    if (resolved === 'invalid') return { error: 'workspace is not a directory' };
  } else {
    // normalize 对空值返回 null（不是 undefined）。
    resolved = normalizeReceptionWorkspace(input.workspace);
    if (resolved === null) {
      // 「默认工作区」＝用户的默认工作区根目录（弹窗的提示就是这么写的）。
      // 不落到一个具体目录的话，接待运行没有任何可读根，助理只能回「没有权限」。
      const { getWorkspacePath } = await import('../user_workspace');
      const fallback = getWorkspacePath(userId);
      resolved = normalizeReceptionWorkspace(fallback);
    }
  }
  const workspace = resolved === 'invalid' ? undefined : resolved;
  if (workspace === undefined && resolved === 'invalid') return { error: 'workspace is not a directory' };

  // 指定的助理必须是可接访的内进程 Agent；不可用时明确拒绝，而不是默默换成别人。
  const requestedAssistant = typeof input.assistantAgentId === 'string' ? input.assistantAgentId.trim() : '';
  let assistantAgentId = '';
  if (requestedAssistant) {
    const { resolveReceptionAssistant } = await import('./reception-run');
    assistantAgentId = await resolveReceptionAssistant(userId, requestedAssistant);
    if (assistantAgentId !== requestedAssistant) return { error: 'assistant_unavailable' };
  }

  let transitionError = 'not an a2a conversation';
  let next: A2AConversationMarker | null = null;
  await updateConversationAtomic(userId, cid, async (current) => {
    const marker = parseA2AConversationMarker(current.a2a);
    if (!marker) return null;
    transitionError = 'not a reception conversation';
    if (!isInboundMarker(marker)) return null;
    transitionError = 'reception is not waiting';
    if (marker.state !== 'waiting' && marker.state !== 'expired') return null;
    transitionError = 'contact not found';
    if (!(await getCachedContact(userId, marker.peer_user_id))) return null;
    next = {
      ...transitionA2AConversation(marker, 'active'),
      ...(workspace ? { workspace } : {}),
      ...(assistantAgentId ? { assistant_agent_id: assistantAgentId } : {}),
    };
    return { a2a: next };
  });
  if (!next) return { error: transitionError };
  if (workspace) {
    const { setCodingProjectDir } = await import('../group_chat/state');
    await setCodingProjectDir(userId, cid, workspace, { explicit: true });
  }
  return { marker: next, ...(workspace ? { workspace } : {}), ...(assistantAgentId ? { assistantAgentId } : {}) };
}

/**
 * 接收方拒绝这次来访（waiting → refused）。
 *
 * 不发任何消息给对端：拒绝本身就是「不回答」，替对端编一句礼貌话会变成替本人发言。
 * 同一联系人之后再来问题会重新走一次确认（`refused` 不是永久拉黑，删除联系人才是）。
 */
export async function declineReception(
  userId: string,
  conversationId: string,
): Promise<{ marker: A2AConversationMarker } | { error: string }> {
  const cid = String(conversationId || '').trim();
  if (!cid) return { error: 'conversation id is required' };
  let transitionError = 'not an a2a conversation';
  let next: A2AConversationMarker | null = null;
  await updateConversationAtomic(userId, cid, (current) => {
    const marker = parseA2AConversationMarker(current.a2a);
    if (!marker) return null;
    transitionError = 'not a reception conversation';
    if (!isInboundMarker(marker)) return null;
    transitionError = 'reception is not waiting';
    if (marker.state !== 'waiting') return null;
    next = transitionA2AConversation(marker, 'refused');
    return { a2a: next };
  });
  if (!next) return { error: transitionError };
  return { marker: next };
}

export interface PendingReception {
  conversationId: string;
  fromAccount: string;
  peerName: string;
  fromName: string;
  text: string;
  receivedAt?: string;
}

/**
 * 重启后仍在等本人确认的来访（收件箱是渲染层内存，重启就丢了）。
 *
 * 持久状态只有会话 marker（receiver + waiting）和会话记录本身，所以这里从这两处
 * 重建：marker 决定「等谁确认」，记录里最后一条对端消息就是待回答的问题原文。
 */
export async function listPendingReceptions(userId: string): Promise<PendingReception[]> {
  const { listConversations } = await import('../chats');
  const { readPendingReceptions } = await import('./reception-run');
  const conversations = await listConversations(userId);
  const waiting = new Map<string, A2AConversationMarker>();
  for (const conversation of conversations) {
    const marker = parseA2AConversationMarker((conversation as { a2a?: unknown }).a2a);
    if (!marker || !isInboundMarker(marker) || marker.state !== 'waiting') continue;
    const cid = String(conversation.conversation_id || '');
    if (cid) waiting.set(cid, marker);
  }
  const pending: PendingReception[] = [];
  for (const entry of await readPendingReceptions(userId)) {
    const marker = waiting.get(entry.conversationId);
    // 只有「确实还在等本人确认」的会话才恢复；已处理/已结束的台账条目不再冒出来。
    if (!marker) continue;
    pending.push({
      conversationId: entry.conversationId,
      fromAccount: String(marker.peer_user_id || entry.peerUserId || ''),
      peerName: String(marker.peer_name || ''),
      fromName: String(marker.peer_name || ''),
      text: entry.text,
      ...(entry.at ? { receivedAt: entry.at } : {}),
    });
  }
  return pending;
}
