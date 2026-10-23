import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * 一个联系人一条会话。
 *
 * 两个方向（我问他 / 他问我）必须落在同一个会话 id 上；会话的 marker 用
 * `inbound` / `outgoing` 两个方向位记录，而不是再开第二条会话。
 */
const A = 'u-a';
const B = 'u-b';
const ACC_A = 'cs_a';
const ACC_B = 'cs_b';
let tmp: string;
let previous: string | undefined;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-thread-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
  vi.resetModules();
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('a2a threads › both directions share one conversation', () => {
  it('reuses the same conversation when the peer asks first and I answer, then I ask', async () => {
    const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
    const { handleInboundQuestion } = await import('../../../../src/main/features/a2a/reception-service');
    const chats = await import('../../../../src/main/features/chats');
    const contacts = await import('../../../../src/main/features/contacts/store');
    const { a2aConversationId } = await import('../../../../src/main/features/a2a/extensions');
    const threadId = a2aConversationId(ACC_A, ACC_B);

    // 双方互为联系人（本地缓存即可，不需要 Hub）。
    const reqA = await contacts.requestAdd(A, { phone: '13800001234', peerUserId: ACC_B, peerName: 'Bob' });
    await contacts.acceptRequest(A, reqA.id);
    const reqB = await contacts.requestAdd(B, { phone: '13800005678', peerUserId: ACC_A, peerName: 'Alice' });
    await contacts.acceptRequest(B, reqB.id);

    // ① B 先来问 A：A 侧建立「来访」。
    const inbound = await handleInboundQuestion(A, {
      messageId: 'm-1',
      fromAccount: ACC_B,
      conversationId: threadId,
      text: '你们几点上班？',
      fromName: 'Bob',
    } as never);
    expect(inbound.accepted).toBe(true);

    const first = await chats.getConversation(A, threadId);
    expect(first?.a2a).toMatchObject({ inbound: true, state: 'waiting' });
    expect(String(first?.a2a?.exchange_id)).toBe(threadId);

    // ② A 确认接待 → 同一条会话进入 active。
    const { confirmReception } = await import('../../../../src/main/features/a2a/reception-service');
    const confirmed = await confirmReception(A, { conversationId: threadId, workspace: tmp });
    expect('error' in confirmed).toBe(false);
    expect((await chats.getConversation(A, threadId))?.a2a).toMatchObject({ inbound: true, state: 'active' });

    // ③ A 反过来问 B：必须复用同一条会话（不再新开），方向位并上 outgoing。
    const sent = await sendA2AQuestion(A, { contactUserId: ACC_B, text: '你们呢？' }, {
      selfAccountId: async () => ACC_A,
      send: async () => ({ messageId: 'out-1' }),
      record: async () => {},
    });
    expect(sent).toMatchObject({ sent: true, conversationId: threadId });

    const merged = await chats.getConversation(A, threadId);
    expect(merged?.a2a).toMatchObject({ inbound: true, outgoing: true, state: 'active' });
    const a2aConversations = (await chats.listConversations(A))
      .filter((row) => String(row.conversation_id).startsWith('a2a-'));
    expect(a2aConversations.map((row) => row.conversation_id)).toEqual([threadId]);

    // ④ B 侧收到 A 的提问：同样落在同一条会话上，且 B 之前发起的线程不重复。
    const inboundAtB = await handleInboundQuestion(B, {
      messageId: 'm-2',
      fromAccount: ACC_A,
      conversationId: threadId,
      text: '你们呢？',
      fromName: 'Alice',
    } as never);
    expect(inboundAtB.accepted).toBe(true);
    const atB = await chats.getConversation(B, threadId);
    expect(atB?.a2a).toMatchObject({ inbound: true, state: 'waiting' });
    expect((await chats.listConversations(B)).filter((row) => String(row.conversation_id).startsWith('a2a-'))).toHaveLength(1);
  });
});
