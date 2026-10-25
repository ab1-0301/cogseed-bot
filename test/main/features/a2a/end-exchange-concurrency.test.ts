import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const USER = 'u-receiver';
const PEER = 'cs_sender';
const CID = 'a2a-concurrent-confirm';
let tmp: string;
let previous: string | undefined;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-end-race-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
  vi.resetModules();
});

afterEach(() => {
  vi.doUnmock('../../../../src/main/features/chats');
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function seedWaitingConversation() {
  const chats = await import('../../../../src/main/features/chats');
  await chats.createConversation(USER, { conversationId: CID, title: 'incoming' });
  await chats.updateConversation(USER, CID, {
    a2a: { role: 'receiver', peer_user_id: PEER, state: 'waiting', exchange_id: CID },
  });
  return chats;
}

async function seedContact() {
  const { writeJson } = await import('../../../../src/main/storage');
  const { userContactsFile } = await import('../../../../src/main/paths');
  await writeJson(userContactsFile(USER), {
    version: 1,
    contacts: [{ userId: PEER, name: 'Sender', addedAt: new Date().toISOString() }],
  });
}

describe('a2a exchange lifecycle concurrency', () => {
  it('serializes confirm and contact deletion so ended can never be overwritten', async () => {
    const chats = await seedWaitingConversation();
    let markActiveReady!: () => void;
    const activeReady = new Promise<void>((resolve) => { markActiveReady = resolve; });
    let releaseActive!: () => void;
    const activeRelease = new Promise<void>((resolve) => { releaseActive = resolve; });
    let markEndedWritten!: () => void;
    const endedWritten = new Promise<void>((resolve) => { markEndedWritten = resolve; });

    vi.doMock('../../../../src/main/features/chats', () => ({
      ...chats,
      updateConversation: async (...args: Parameters<typeof chats.updateConversation>) => {
        const updates = args[2];
        if (updates.a2a?.state === 'active') {
          markActiveReady();
          await activeRelease;
        }
        const result = await chats.updateConversation(...args);
        if (updates.a2a?.state === 'ended') markEndedWritten();
        return result;
      },
      updateConversationAtomic: async (...args: any[]) => {
        const actual = (chats as any).updateConversationAtomic;
        if (typeof actual !== 'function') throw new Error('atomic conversation update unavailable');
        const mutate = args[2];
        return actual(args[0], args[1], async (current: any) => {
          const updates = await mutate(current);
          if (updates?.a2a?.state === 'active') {
            markActiveReady();
            await activeRelease;
          }
          if (updates?.a2a?.state === 'ended') markEndedWritten();
          return updates;
        }, args[3]);
      },
    }));
    vi.resetModules();

    const { confirmReception } = await import('../../../../src/main/features/a2a/reception-service');
    const { endExchangesWithPeer } = await import('../../../../src/main/features/a2a/end-exchange');
    const confirm = confirmReception(USER, { conversationId: CID, workspace: tmp });
    await activeReady;
    const end = endExchangesWithPeer(USER, PEER);

    const deleteReachedWrite = await Promise.race([
      endedWritten.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 25)),
    ]);
    releaseActive();
    await Promise.all([confirm, end]);

    expect(deleteReachedWrite).toBe(false);
    expect((await chats.getConversation(USER, CID))?.a2a).toMatchObject({ state: 'ended' });

    await chats.updateConversation(USER, CID, {
      a2a: { role: 'receiver', peer_user_id: PEER, state: 'waiting', exchange_id: CID },
    });
    await endExchangesWithPeer(USER, PEER);
    await expect(confirmReception(USER, { conversationId: CID, workspace: tmp }))
      .resolves.toEqual({ error: 'reception is not waiting' });
    expect((await chats.getConversation(USER, CID))?.a2a).toMatchObject({ state: 'ended' });
  });

  it('does not let outbound completion overwrite an ended existing exchange', async () => {
    await seedContact();
    const chats = await import('../../../../src/main/features/chats');
    await chats.createConversation(USER, { conversationId: CID, title: 'outgoing' });
    await chats.updateConversation(USER, CID, {
      a2a: { outgoing: true, peer_user_id: PEER, state: 'active', exchange_id: CID },
    });
    let markActiveReady!: () => void;
    const activeReady = new Promise<void>((resolve) => { markActiveReady = resolve; });
    let releaseActive!: () => void;
    const activeRelease = new Promise<void>((resolve) => { releaseActive = resolve; });
    let markEndedWritten!: () => void;
    const endedWritten = new Promise<void>((resolve) => { markEndedWritten = resolve; });

    vi.doMock('../../../../src/main/features/chats', () => ({
      ...chats,
      updateConversation: async (...args: Parameters<typeof chats.updateConversation>) => {
        const updates = args[2];
        if (updates.a2a?.outgoing && updates.a2a.state === 'active') {
          markActiveReady();
          await activeRelease;
        }
        const result = await chats.updateConversation(...args);
        if (updates.a2a?.state === 'ended') markEndedWritten();
        return result;
      },
      updateConversationAtomic: async (...args: any[]) => {
        const actual = (chats as any).updateConversationAtomic;
        const mutate = args[2];
        return actual(args[0], args[1], async (current: any) => {
          const updates = await mutate(current);
          if (updates?.a2a?.outgoing && updates.a2a.state === 'active') {
            markActiveReady();
            await activeRelease;
          }
          if (updates?.a2a?.state === 'ended') markEndedWritten();
          return updates;
        }, args[3]);
      },
    }));
    vi.resetModules();

    const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
    const { endExchangesWithPeer } = await import('../../../../src/main/features/a2a/end-exchange');
    const outbound = sendA2AQuestion(USER, {
      contactUserId: PEER,
      text: 'in flight',
      mode: 'continue',
      conversationId: CID,
    }, {
      selfAccountId: async () => 'cs_self',
      send: async () => ({ messageId: 'delivered' }),
      record: async () => {},
    });
    await activeReady;
    const end = endExchangesWithPeer(USER, PEER);
    const deleteReachedWrite = await Promise.race([
      endedWritten.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 25)),
    ]);
    releaseActive();
    await Promise.all([outbound, end]);

    expect(deleteReachedWrite).toBe(false);
    expect((await chats.getConversation(USER, CID))?.a2a).toMatchObject({ state: 'ended' });
  });
});
