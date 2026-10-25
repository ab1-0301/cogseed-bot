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
  admitInboundA2AConversationAtomic,
  updateConversationAtomic,
} from '../chats';
import { getCachedContact } from '../contacts/store';
import { isInboundMarker, parseA2AConversationMarker, transitionA2AConversation, type A2AConversationMarker } from './conversation-marker';
import { planInboundA2A } from './inbound';
import { isA2AConversationId } from './extensions';
import { normalizeA2AQuestionText } from './outbound-intent';
import { journalReception, matchesReception, readReceptionLedger, updateReceptionEntry } from './reception-ledger';

const log = createLogger('a2a-reception-service');

export interface InboundQuestion {
  messageId: string;
  fromAccount: string;
  conversationId: string;
  text: string;
  createdAt?: string;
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

/**
 * Decide what to do with an inbound question, persisting the marker.
 *
 * Marker and pending question binding are read and written in one canonical
 * conversation transaction; renderer data never becomes confirmation authority.
 */
export async function handleInboundQuestion(userId: string, message: InboundQuestion, deps: {
  afterStage?: (stage: 'journaled') => Promise<void>;
  recoveryGeneration?: string;
} = {}): Promise<InboundDecision> {
  const fromAccount = String(message.fromAccount || '').trim();
  const cid = String(message.conversationId || '').trim();
  const messageId = String(message.messageId || '').trim();
  const text = normalizeA2AQuestionText(message.text);
  if (!fromAccount || !messageId || !isA2AConversationId(cid) || !text) {
    return { accepted: false, reason: 'rejected' };
  }

  // 不是联系人 → 不建会话、不叫助理（relay 端点不校验关系，这一关必须在这里）。
  const contact = await getCachedContact(userId, fromAccount);
  if (!contact) {
    log.warn('a2a question dropped: sender is not a contact', { cid });
    return { accepted: false, reason: 'not_contact' };
  }
  const journal = (await readReceptionLedger(userId)).filter((row) => row.messageId === messageId);
  if (journal.length && (journal.length !== 1 || !matchesReception(journal[0], {
    messageId, conversationId: cid, peerUserId: fromAccount, text,
  }))) return { accepted: false, reason: 'rejected' };
  const recoveryGeneration = deps.recoveryGeneration
    || (journal[0]?.admission === 'prepared' ? journal[0].generation : undefined);

  let needsConfirmation = false;
  let admittedIdentity: Parameters<typeof updateReceptionEntry>[1] | undefined;
  let rejection = 'rejected';
  const who = String(message.fromName || '').trim() || contact.name || fromAccount;
  const admission = await admitInboundA2AConversationAtomic(userId, {
    conversationId: cid,
    peerUserId: fromAccount,
    title: `${who} 的来访`,
    ...(recoveryGeneration ? { recoveryGeneration } : {}),
    decide: async (existingMarker, existingPending, generation) => {
      const currentContact = await getCachedContact(userId, fromAccount);
      if (!currentContact) {
        rejection = 'not_contact';
        return null;
      }
      if (deps.recoveryGeneration && journal[0]?.requiresConfirmation && existingMarker
        && !existingPending && existingMarker.state !== 'waiting') return null;
      if (existingPending) {
        const duplicate = existingPending.messageId === messageId
          && existingPending.peerUserId === fromAccount
          && existingPending.text === text;
        if (!duplicate && existingMarker?.state !== 'active') return null;
      }
      const plan = planInboundA2A({
      extension: {
        // 交换 id 由发起方随消息带来：双方各自从本地 uid 推定会得到两个不同的值，
        // 那样 marker 上的 exchange_id 就永远对不上对端。
        conversation_id: cid,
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
      const marker = plan.needsConfirmation
        ? { ...plan.marker, peer_name: String(message.fromName || '').trim() || currentContact.name }
        : (existingMarker ?? transitionA2AConversation(plan.marker, 'active'));
      // Journal first: either side of the following conversation commit can
      // crash without losing an admitted active question or granting consent.
      admittedIdentity = {
        messageId, conversationId: cid, peerUserId: fromAccount, text, generation,
      };
      if (!(await journalReception(userId, {
        ...admittedIdentity,
        requiresConfirmation: needsConfirmation,
        ...(who ? { peerName: who.slice(0, 200) } : {}),
      }))) return null;
      await deps.afterStage?.('journaled');
      return {
        marker,
        ...(plan.needsConfirmation ? {
          pending: {
            messageId,
            conversationId: cid,
            peerUserId: fromAccount,
            ...(who ? { peerName: who } : {}),
            text,
            receivedAt: String(message.createdAt || '').trim() || new Date().toISOString(),
            state: 'pending',
          },
        } : { pending: existingPending?.state === 'claimed' || existingPending?.state === 'running'
          ? existingPending
          : null }),
      };
    },
  });
  if (!admission.accepted) {
    const reason = rejection === 'not_contact' ? rejection : 'conversation_unavailable';
    log.info('a2a question dropped after authority recheck', { cid, reason });
    return { accepted: false, reason };
  }
  if (!(await getCachedContact(userId, fromAccount))) {
    const { endExchangesWithPeer } = await import('./end-exchange');
    await endExchangesWithPeer(userId, fromAccount).catch(() => null);
    return { accepted: false, reason: 'not_contact' };
  }
  if (!admittedIdentity || !(await updateReceptionEntry(userId, admittedIdentity,
    (entry) => ({ ...entry, admission: 'committed' })))) return { accepted: false, reason: 'rejected' };
  return {
    accepted: true,
    outcome: {
      conversationId: admission.conversationId,
      marker: admission.marker,
      awaitingConfirmation: needsConfirmation,
    },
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
  deps: { setCodingProjectDir?: (userId: string, cid: string, workspace: string) => Promise<void> } = {},
): Promise<{
  marker: A2AConversationMarker;
  question: InboundQuestion;
  duplicate?: boolean;
  workspace?: string;
  assistantAgentId?: string;
} | { error: string }> {
  const cid = String(input.conversationId || '').trim();
  if (!cid) return { error: 'conversation id is required' };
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
  let question: InboundQuestion | null = null;
  let duplicate = false;
  await updateConversationAtomic(userId, cid, async (current) => {
    const marker = parseA2AConversationMarker(current.a2a);
    if (!marker) return null;
    transitionError = 'not a reception conversation';
    if (!isInboundMarker(marker)) return null;
    transitionError = 'reception is not waiting';
    if (marker.state !== 'waiting' && marker.state !== 'expired' && marker.state !== 'active') return null;
    const pending = current.a2a_pending_reception;
    transitionError = 'pending reception not found';
    if (!pending || pending.conversationId !== cid || pending.peerUserId !== marker.peer_user_id) return null;
    const alreadyClaimed = (pending.state === 'claimed' || pending.state === 'running')
      && marker.state === 'active';
    transitionError = 'reception is not waiting';
    if (!alreadyClaimed && marker.state !== 'waiting' && marker.state !== 'expired') return null;
    transitionError = 'contact not found';
    if (!(await getCachedContact(userId, marker.peer_user_id))) return null;
    duplicate = alreadyClaimed;
    next = alreadyClaimed ? marker : {
      ...transitionA2AConversation(marker, 'active'),
      ...(workspace ? { workspace } : {}),
      ...(assistantAgentId ? { assistant_agent_id: assistantAgentId } : {}),
    };
    question = {
      messageId: pending.messageId,
      conversationId: pending.conversationId,
      fromAccount: pending.peerUserId,
      ...(pending.peerName ? { fromName: pending.peerName } : {}),
      text: pending.text,
    };
    return {
      a2a: next,
      a2a_pending_reception: { ...pending, state: pending.state === 'running' ? 'running' : 'claimed' },
    };
  });
  if (!next || !question) return { error: transitionError };
  const confirmedMarker = next as A2AConversationMarker;
  const confirmedWorkspace = confirmedMarker.workspace;
  if (confirmedWorkspace) {
    if (deps.setCodingProjectDir) await deps.setCodingProjectDir(userId, cid, confirmedWorkspace);
    else {
      const { setCodingProjectDir } = await import('../group_chat/state');
      await setCodingProjectDir(userId, cid, confirmedWorkspace, { explicit: true });
    }
  }
  return {
    marker: confirmedMarker,
    question,
    ...(duplicate ? { duplicate: true } : {}),
    ...(confirmedWorkspace ? { workspace: confirmedWorkspace } : {}),
    ...(confirmedMarker.assistant_agent_id ? { assistantAgentId: confirmedMarker.assistant_agent_id } : {}),
  };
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
    return { a2a: next, a2a_pending_reception: undefined };
  });
  if (!next) return { error: transitionError };
  return { marker: next };
}

export interface PendingReception {
  conversationId: string;
  messageId: string;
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
  const conversations = await listConversations(userId);
  const pending: PendingReception[] = [];
  for (const conversation of conversations) {
    const marker = parseA2AConversationMarker((conversation as { a2a?: unknown }).a2a);
    if (!marker || !isInboundMarker(marker) || marker.state !== 'waiting') continue;
    const entry = conversation.a2a_pending_reception;
    if (!entry || entry.conversationId !== conversation.conversation_id
      || entry.peerUserId !== marker.peer_user_id) continue;
    pending.push({
      conversationId: entry.conversationId,
      messageId: entry.messageId,
      fromAccount: String(marker.peer_user_id || entry.peerUserId || ''),
      peerName: String(marker.peer_name || ''),
      fromName: String(entry.peerName || marker.peer_name || ''),
      text: entry.text,
      ...(entry.receivedAt ? { receivedAt: entry.receivedAt } : {}),
    });
  }
  return pending;
}
