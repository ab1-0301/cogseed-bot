import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ME = 'cs_self';
const PEER = 'cs_alice';
const USER = 'u1';
let tmp: string;
let previous: string | undefined;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-conversation-list-'));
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
    contacts: [{ userId: PEER, name: 'Alice', addedAt: '2026-10-25T00:00:00.000Z' }],
  });
}

async function seedA2A(cid: string, peer: string, state: 'active' | 'waiting' | 'ended', title: string) {
  const chats = await import('../../../../src/main/features/chats');
  await chats.createConversation(USER, { conversationId: cid, title });
  await chats.updateConversation(USER, cid, {
    a2a: { outgoing: true, peer_user_id: peer, state, exchange_id: cid, workspace: `/private/${cid}` },
  });
  return chats;
}

async function appendMessage(cid: string, text: string, createdAt: string) {
  const { conversationLayout } = await import('../../../../src/main/util/project-layout');
  const { appendJsonlAtomic } = await import('../../../../src/main/storage');
  const chats = await import('../../../../src/main/features/chats');
  const file = conversationLayout(USER, cid).messageFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await appendJsonlAtomic(file, {
    id: `m-${cid}`, from: 'user', to: ['user'], text, created_at: createdAt,
  });
  await chats.bumpConversationActivity(USER, cid, createdAt);
}

it('returns only live conversations for this contact in deterministic activity order', async () => {
  await seedContact();
  const { a2aConversationId } = await import('../../../../src/main/features/a2a/extensions');
  const legacyCid = a2aConversationId(ME, PEER);
  await seedA2A(legacyCid, PEER, 'active', '旧会话');
  await seedA2A('a2a-newer', PEER, 'waiting', '报价讨论');
  await seedA2A('a2a-ended', PEER, 'ended', '已结束');
  await seedA2A('a2a-other', 'cs_other', 'active', '其他联系人');
  await appendMessage(legacyCid, '较早一条', '2099-01-01T00:00:00.000Z');
  await appendMessage('a2a-newer', '最新一条', '2099-01-02T00:00:00.000Z');

  const { listA2AConversationsForContact } = await import(
    '../../../../src/main/features/a2a/conversation-list'
  );
  const rows = await listA2AConversationsForContact(USER, PEER);
  expect(rows.map((row) => row.conversationId)).toEqual(['a2a-newer', legacyCid]);
  expect(rows[0]).toEqual(expect.objectContaining({
    title: '报价讨论', state: 'waiting', preview: '最新一条',
  }));
  expect(rows[0]).not.toHaveProperty('workspace');
  expect(rows[0]).not.toHaveProperty('messages');
});
