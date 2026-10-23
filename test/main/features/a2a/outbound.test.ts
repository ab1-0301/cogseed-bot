import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * 发送侧（AC-04/09）：点名联系人 → 一条跨方问题 + 发起方自己的 A2A 会话。
 *
 * 被钉住的是四条边界：只能问联系人、没有账号身份就不发、交换 id 由双方账号派生且
 * 追问复用同一个会话、送不出去时不在本地留一条"看起来发出去了"的消息。
 */
const ME = 'cs_self';
const PEER = 'cs_alice';
const USER = 'u1';
let tmp: string;
let previous: string | undefined;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-outbound-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
  vi.resetModules();
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function seedContact() {
  const { writeJson } = await import('../../../../src/main/storage');
  const { userContactsFile } = await import('../../../../src/main/paths');
  await writeJson(userContactsFile(USER), {
    version: 1,
    contacts: [{ userId: PEER, name: 'Alice', addedAt: new Date().toISOString() }],
  });
}

const deps = (overrides: Record<string, unknown> = {}) => ({
  selfAccountId: async () => ME,
  record: vi.fn(async () => {}),
  ...overrides,
});

describe('a2a outbound › who may be asked', () => {
  it('refuses to ask someone who is not a contact', async () => {
    const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
    const send = vi.fn(async () => ({ messageId: 'out-1' }));

    const result = await sendA2AQuestion(USER, { contactUserId: PEER, text: '在吗' }, { ...deps(), send });

    expect(result).toMatchObject({ sent: false, error: 'not_contact' });
    expect(send).not.toHaveBeenCalled();
  });

  it('does not send without the local account id (the exchange id would be underivable)', async () => {
    await seedContact();
    const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
    const send = vi.fn(async () => ({ messageId: 'out-1' }));

    const result = await sendA2AQuestion(USER, { contactUserId: PEER, text: '在吗' }, {
      ...deps({ selfAccountId: async () => null }),
      send,
    });

    expect(result).toMatchObject({ sent: false, error: 'no_account' });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('a2a outbound › the initiator conversation', () => {
  it('relays the question and opens a conversation marked as the initiator side', async () => {
    await seedContact();
    const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
    const { a2aConversationId } = await import('../../../../src/main/features/a2a/extensions');
    const chats = await import('../../../../src/main/features/chats');
    const send = vi.fn(async () => ({ messageId: 'out-1' }));
    const record = vi.fn(async () => {});

    const result = await sendA2AQuestion(USER, { contactUserId: PEER, text: '报价能给八折吗？' }, { ...deps(), send, record });

    // 一个联系人一条会话：两个方向共用无序 id。
    const expectedCid = a2aConversationId(ME, PEER);
    expect(result).toEqual({ sent: true, conversationId: expectedCid });
    expect(send).toHaveBeenCalledWith({
      to: PEER,
      conversationId: expectedCid,
      kind: 'question',
      text: '报价能给八折吗？',
    });
    const stored = await chats.getConversation(USER, expectedCid);
    expect(stored?.a2a).toMatchObject({
      outgoing: true,
      peer_user_id: PEER,
      peer_name: 'Alice',
      state: 'active',
      exchange_id: expectedCid,
    });
    // 本人的问题作为一条已发生的消息落进这条会话（不启动本地运行）。
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      userId: USER,
      conversationId: expectedCid,
      actorId: 'user',
      text: '报价能给八折吗？',
    }));
  });

  it('reuses the same conversation for a follow-up question', async () => {
    await seedContact();
    const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
    const chats = await import('../../../../src/main/features/chats');
    const send = vi.fn(async () => ({ messageId: 'out-2' }));

    const first = await sendA2AQuestion(USER, { contactUserId: PEER, text: '第一问' }, { ...deps(), send });
    const before = await chats.getConversation(USER, first.conversationId!);
    const second = await sendA2AQuestion(USER, { contactUserId: PEER, text: '追问' }, { ...deps(), send });

    expect(second.conversationId).toBe(first.conversationId);
    const after = await chats.getConversation(USER, second.conversationId!);
    expect(after?.a2a).toEqual(before?.a2a);
  });

  it('keeps nothing local when delivery fails', async () => {
    await seedContact();
    const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
    const chats = await import('../../../../src/main/features/chats');
    const record = vi.fn(async () => {});
    const send = vi.fn(async () => null);

    const result = await sendA2AQuestion(USER, { contactUserId: PEER, text: '发不出去' }, { ...deps(), send, record });

    expect(result).toMatchObject({ sent: false, error: 'delivery_failed' });
    expect(record).not.toHaveBeenCalled();
    expect(await chats.getConversation(USER, result.conversationId!)).toBeNull();
  });
});

describe('a2a outbound › the peer assistant reply', () => {
  const answer = {
    messageId: 'amsg-answer',
    fromAccount: PEER,
    toAccount: ME,
    conversationId: 'a2a-0123456789abcdef0123',
    kind: 'answer' as const,
    text: '最多九折',
    fromName: 'Alice',
    createdAt: '2026-10-22T10:10:00.000Z',
  };

  async function seedInitiatorConversation(state: 'active' = 'active') {
    const chats = await import('../../../../src/main/features/chats');
    await chats.createConversation(USER, { conversationId: answer.conversationId, title: '与 Alice 的对话' });
    await chats.updateConversation(USER, answer.conversationId, {
      a2a: {
        outgoing: true,
        peer_user_id: PEER,
        peer_name: 'Alice',
        state,
        exchange_id: answer.conversationId,
      },
    });
  }

  it('lands the reply in the initiator conversation under the peer assistant actor', async () => {
    await seedInitiatorConversation();
    const { appendIncomingAnswer, a2aPeerAssistantActorId } = await import('../../../../src/main/features/a2a/outbound');
    const record = vi.fn(async () => {});

    const appended = await appendIncomingAnswer(USER, answer, { record });

    expect(appended).toBe(true);
    expect(record).toHaveBeenCalledWith({
      userId: USER,
      conversationId: answer.conversationId,
      actorId: a2aPeerAssistantActorId(PEER),
      actorName: 'Alice 的助理',
      text: '最多九折',
    });
    expect(a2aPeerAssistantActorId(PEER)).not.toBe(a2aPeerAssistantActorId(ME));
  });

  it('never pastes an answer into a conversation this side did not start', async () => {
    const chats = await import('../../../../src/main/features/chats');
    await chats.createConversation(USER, { conversationId: answer.conversationId, title: '来访' });
    await chats.updateConversation(USER, answer.conversationId, {
      a2a: { role: 'receiver', peer_user_id: PEER, state: 'active', exchange_id: answer.conversationId },
    });
    const { appendIncomingAnswer } = await import('../../../../src/main/features/a2a/outbound');
    const record = vi.fn(async () => {});

    expect(await appendIncomingAnswer(USER, answer, { record })).toBe(false);
    expect(record).not.toHaveBeenCalled();
  });
});

describe('a2a outbound › hub refusal codes', () => {
  it('separates "questions disabled" and "not a contact" from a generic failure', async () => {
    const { relayFailureReason } = await import('../../../../src/main/features/a2a/outbound');
    expect(relayFailureReason('QUESTIONS_DISABLED')).toBe('questions_disabled');
    expect(relayFailureReason('NOT_CONTACT')).toBe('not_contact');
    expect(relayFailureReason('HUB_503')).toBe('delivery_failed');
    expect(relayFailureReason('')).toBe('delivery_failed');
  });

  it('reports the refusal code when the receiver disabled questions', async () => {
    await seedContact();
    const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
    const record = vi.fn(async () => {});

    const result = await sendA2AQuestion(USER, { contactUserId: PEER, text: '在吗' }, {
      ...deps(),
      record,
      sendDetailed: async () => ({ ok: false, code: 'QUESTIONS_DISABLED' }),
    });

    expect(result).toMatchObject({ sent: false, error: 'questions_disabled' });
    expect(record).not.toHaveBeenCalled();
  });
});
