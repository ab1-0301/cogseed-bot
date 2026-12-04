import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Conversation, CreateConversationOptions, MessageRecord } from '../../../src/main/features/chats';
import { drainMainRuntimeForTest } from '../../helpers/drain-main-runtime';

vi.mock('../../../src/main/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
// A read-only projection has no reason to invoke a model, including via an
// incidental store import. Keep any accidental invocation a hard failure.
vi.mock('../../../src/main/model/client', () => ({
  async *streamChatWithModel() { throw new Error('thread reads must not call a model'); },
  async chatWithModel() { throw new Error('thread reads must not call a model'); },
}));

/** Initial three contracts observed RED by the parent in WINDOW38. Remaining
 * cursor/race/performance coverage follows the first production increment.
 * Target API: readPersonalBotThreadPage(userId, request) -> {items,nextCursor}.
 * Items use original source identity, never the page-relative array index.
 * Native messages retain their id/ts. Legacy identity may use either an
 * absolute parsed-record index or original JSONL byte offset, without repair.
 */
type ThreadRequest = {
  assistantId: string;
  filter: { kind: 'all-readable-spaces' } | { kind: 'current-space'; spaceId: string | null };
  limit?: number;
  cursor?: string;
};
type ThreadItem = {
  key: string;
  kind: 'message' | 'unavailable';
  timestamp: string | null;
  origin: {
    conversationId: string;
    assistantId: string;
    spaceId: string | null;
    projectId?: string;
    sourceId: string;
    messageId?: string;
    sourceIndex?: number;
    byteOffset?: number;
  };
  message?: Partial<MessageRecord>;
};
type ThreadPage = { items: ThreadItem[]; nextCursor: string | null };

const UID = 'thread-user';
const FOREIGN_UID = 'thread-foreign-user';
const TS = '2026-12-03T01:00:00.000Z';
let root: string;
let previousRoot: string | undefined;
let assistantId: string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-personal-thread-'));
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
  (await import('../../../src/main/features/users')).activateUser(UID);
  const assistant = await (await import('../../../src/main/features/agents'))
    .createPersonalAssistantForUser(UID, { name: 'Thread assistant', instructions: 'Synthetic history only.' });
  if (!assistant) throw new Error('assistant fixture creation failed');
  assistantId = assistant.agent_id;
});

afterEach(async () => {
  await drainMainRuntimeForTest();
  vi.restoreAllMocks();
  if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

async function readPage(userId: string, request: ThreadRequest): Promise<ThreadPage> {
  // Original-store contract: no mock of the aggregate or its source readers.
  const thread = await import('../../../src/main/features/personal_bot_thread');
  return thread.readPersonalBotThreadPage(userId, request);
}

async function collect(request: ThreadRequest): Promise<ThreadItem[]> {
  const items: ThreadItem[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined = request.cursor;
  for (let pageNumber = 0; pageNumber < 30; pageNumber += 1) {
    const page = await readPage(UID, { ...request, cursor });
    expect(page.items.length).toBeLessThanOrEqual(request.limit ?? 50);
    items.push(...page.items);
    if (page.nextCursor === null) return items;
    expect(typeof page.nextCursor).toBe('string');
    expect(page.nextCursor.length).toBeGreaterThan(0);
    expect(cursors.has(page.nextCursor)).toBe(false);
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new Error('thread cursor did not terminate within fixture bounds');
}

function message(id: string, text = id): MessageRecord {
  return { id, ts: TS, from: 'user', to: ['commander'], text };
}

async function seed(
  userId: string, options: CreateConversationOptions, rows: Array<Partial<MessageRecord>>,
): Promise<Conversation> {
  const chats = await import('../../../src/main/features/chats');
  const conversation = await chats.createConversation(userId, options);
  const { conversationMessageFile } = await import('../../../src/main/util/project-layout');
  // Raw historical JSONL fixtures, as in chats.test.ts. Both enumeration and
  // reads still pass through the original conversation/message stores.
  fs.writeFileSync(conversationMessageFile(userId, conversation.conversation_id, conversation.project_id ?? null),
    rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return conversation;
}

function diskBytes(): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(directory, entry.name);
      const relative = path.relative(root, file);
      if (entry.isDirectory()) { result[`${relative}/`] = ''; visit(file); }
      else result[relative] = fs.readFileSync(file).toString('base64');
    }
  };
  visit(root);
  return result;
}

const allSpaces = { kind: 'all-readable-spaces' } as const;

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

describe('T01 personal assistant main thread: original-store read-only contract', () => {
  it('does not recreate a removed original chats root while rechecking continuation sources', async () => {
    await seed(UID, { agentId: assistantId, personalBotAgentId: assistantId }, [
      message('root-first', 'original body one'), message('root-second', 'original body two'),
    ]);
    const request: ThreadRequest = { assistantId, filter: allSpaces, limit: 1 };
    const first = await readPage(UID, request);
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const { userChatsDir } = await import('../../../src/main/paths');
    const originalRoot = userChatsDir(UID);
    fs.rmSync(originalRoot, { recursive: true, force: true });
    const before = diskBytes();

    const continuation = await readPage(UID, { ...request, cursor: first.nextCursor! });

    expect(continuation.items).toEqual([]);
    expect(continuation.nextCursor).toBeNull();
    expect(fs.existsSync(originalRoot)).toBe(false);
    expect(diskBytes()).toEqual(before);
  });

  it('keeps a fixed original frontier across backdated appends/new sources and rejects changed cursor bindings', async () => {
    const original = await seed(UID, { conversationId: 'frontier-z', agentId: assistantId,
      personalBotAgentId: assistantId }, ['m1', 'm2', 'm3', 'm4'].map(id => message(id)));
    await seed(UID, { conversationId: 'frontier-a', agentId: assistantId,
      personalBotAgentId: assistantId }, ['m5', 'm6'].map(id => message(id)));
    const request: ThreadRequest = { assistantId, filter: allSpaces, limit: 2 };
    const first = await readPage(UID, request);
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    const { conversationMessageFile } = await import('../../../src/main/util/project-layout');
    const file = conversationMessageFile(UID, original.conversation_id, null);
    const { appendJsonlAtomic } = await import('../../../src/main/storage');
    await appendJsonlAtomic(file, { ...message('appended-backdated'), ts: '2000-01-01T00:00:00.000Z' });
    await appendJsonlAtomic(file, { ...message('appended-new'), ts: '2026-12-04T01:00:00.000Z' });
    await seed(UID, { conversationId: 'frontier-new', agentId: assistantId,
      personalBotAgentId: assistantId }, [{ ...message('new-cid-backdated'), ts: '1999-01-01T00:00:00.000Z' }]);
    const before = diskBytes();

    const rest = await collect({ ...request, cursor: first.nextCursor! });
    const fixed = first.items.concat(rest);
    expect(fixed.map(item => item.origin.messageId).sort()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
    expect(new Set(fixed.map(item => item.key)).size).toBe(6);
    const refreshed = await readPage(UID, { ...request, limit: 100 });
    expect(refreshed.items.map(item => item.origin.messageId).sort()).toEqual([
      'appended-backdated', 'appended-new', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'new-cid-backdated',
    ]);
    await expect(readPage(UID, { ...request, cursor: `${first.nextCursor}x` })).rejects.toThrow(/cursor/i);
    await expect(readPage(UID, { ...request, cursor: first.nextCursor!,
      filter: { kind: 'current-space', spaceId: null } })).rejects.toThrow(/cursor/i);
    expect(diskBytes()).toEqual(before);
  });

  it('rejects a late real-owner read after account A switches to B and back to A', async () => {
    await seed(UID, { agentId: assistantId, personalBotAgentId: assistantId }, [message('original-account-body')]);
    const chats = await import('../../../src/main/features/chats');
    const users = await import('../../../src/main/features/users');
    const actual = chats.getConversationMessageSourceSnapshot;
    const entered = gate(), resume = gate();
    vi.spyOn(chats, 'getConversationMessageSourceSnapshot').mockImplementationOnce(async (...args) => {
      const snapshot = await actual(...args);
      entered.release();
      await resume.promise;
      return snapshot; // actual original file/frontier/page/proof, never fake rows
    });
    const pending = readPage(UID, { assistantId, filter: allSpaces, limit: 2 });
    const rejected = expect(pending).rejects.toThrow(/account|generation/i);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error('owner read gate was bypassed'); })]);
      users.activateUser(FOREIGN_UID);
      users.activateUser(UID);
    } finally { resume.release(); }
    await rejected;
  });

  it('rejects an earlier source byte-ABA during the last source proof await', async () => {
    await seed(UID, { conversationId: 'aba-a', agentId: assistantId, personalBotAgentId: assistantId },
      [message('a', 'original-body-a')]);
    await seed(UID, { conversationId: 'aba-b', agentId: assistantId, personalBotAgentId: assistantId },
      [message('b', 'original-body-b')]);
    const chats = await import('../../../src/main/features/chats');
    const { conversationMessageFile } = await import('../../../src/main/util/project-layout');
    const actual = chats.getConversationMessageSourceSnapshot;
    const entered = gate(), resume = gate();
    let firstFile: string | undefined;
    let earlierChecked = false;
    let opened = 0;
    vi.spyOn(chats, 'getConversationMessageSourceSnapshot').mockImplementation(async (...args) => {
      const snapshot = await actual(...args);
      const ordinal = opened++;
      if (ordinal === 0) firstFile = conversationMessageFile(args[0], args[1], args[2]);
      return { ...snapshot, async assertCurrent() {
        await snapshot.assertCurrent();
        if (ordinal === 0) earlierChecked = true;
        if (ordinal === 1) {
          if (!earlierChecked) throw new Error('earlier original proof was not checked');
          entered.release();
          await resume.promise;
        }
      } };
    });
    const pending = readPage(UID, { assistantId, filter: allSpaces, limit: 10 });
    const rejected = expect(pending).rejects.toThrow(/source.*changed|read proof/i);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error('final original proof gate was bypassed'); })]);
      expect(opened).toBe(2);
      if (!firstFile) throw new Error('earlier original source file missing');
      const original = fs.readFileSync(firstFile);
      const rewritten = original.toString('utf8').replace('original-body', 'mutated--body');
      expect(rewritten).not.toBe(original.toString('utf8'));
      fs.writeFileSync(firstFile, rewritten);
      fs.writeFileSync(firstFile, original);
      // Deterministic version difference even on coarse filesystem clocks;
      // both retained prefix hashes still match the restored original bytes.
      fs.utimesSync(firstFile, new Date(0), new Date(0));
      expect(fs.readFileSync(firstFile)).toEqual(original);
    } finally { resume.release(); }
    await rejected;
  });

  it('recovers an explicitly bound meta-only original source without rebuilding its missing index row', async () => {
    const conversation = await seed(UID, { conversationId: 'meta-only', agentId: assistantId,
      personalBotAgentId: assistantId }, [message('meta-only-body', 'original surviving body')]);
    const { conversationLayout } = await import('../../../src/main/util/project-layout');
    const layout = conversationLayout(UID, conversation.conversation_id, conversation.project_id ?? null);
    const metaBefore = fs.readFileSync(layout.metaFile);
    const bodyBefore = fs.readFileSync(layout.messageFile);
    expect(JSON.parse(metaBefore.toString('utf8')).personal_bot_agent_id).toBe(assistantId);
    const index: Conversation[] = JSON.parse(fs.readFileSync(layout.indexFile, 'utf8'));
    fs.writeFileSync(layout.indexFile, JSON.stringify(index.filter(row => row.conversation_id !== conversation.conversation_id)));
    (await import('../../../src/main/features/chats')).invalidateConversationCaches(UID);
    const before = diskBytes();

    const items = await collect({ assistantId, filter: allSpaces, limit: 1 });

    expect(fs.readFileSync(layout.metaFile)).toEqual(metaBefore);
    expect(fs.readFileSync(layout.messageFile)).toEqual(bodyBefore);
    expect(diskBytes()).toEqual(before);
    expect(items.map(item => ({ cid: item.origin.conversationId, id: item.origin.messageId, text: item.message?.text })))
      .toEqual([{ cid: conversation.conversation_id, id: 'meta-only-body', text: 'original surviving body' }]);
  });

  it('does not repair stale participant metadata on an excluded ordinary conversation during aggregate reads', async () => {
    await seed(UID, { agentId: assistantId, personalBotAgentId: assistantId }, [
      message('owned', 'owned history'),
    ]);
    const ordinary = await seed(UID, { agentId: assistantId }, [
      { ...message('ordinary-commander', 'excluded commander history'), from: 'commander', to: ['user'] },
    ]);
    const { conversationLayout } = await import('../../../src/main/util/project-layout');
    const layout = conversationLayout(UID, ordinary.conversation_id, ordinary.project_id ?? null);
    // Real legacy owner files: the index summary is stale and the original
    // roster has not recorded the Commander message already present in JSONL.
    const index: Conversation[] = JSON.parse(fs.readFileSync(layout.indexFile, 'utf8'));
    const row = index.find(item => item.conversation_id === ordinary.conversation_id);
    if (!row) throw new Error('ordinary conversation index fixture missing');
    row.participant_summary_updated_at = '2000-01-01T00:00:00.000Z';
    row.commander_in_chat = false;
    fs.writeFileSync(layout.indexFile, JSON.stringify(index));
    fs.mkdirSync(layout.groupDir, { recursive: true });
    fs.writeFileSync(layout.membersFile, JSON.stringify({ version: 1, actors: [], commander_spoken: false }));
    (await import('../../../src/main/features/chats')).invalidateConversationCaches(UID);
    const membersBefore = fs.readFileSync(layout.membersFile);
    const before = diskBytes();

    const items = await collect({ assistantId, filter: allSpaces, limit: 1 });

    expect(items.map(item => item.message?.text)).toEqual(['owned history']);
    expect(fs.readFileSync(layout.membersFile)).toEqual(membersBefore);
    expect(diskBytes()).toEqual(before);
  });

  it('lets a later physical tombstone suppress an older body with the same native id', async () => {
    await seed(UID, { agentId: assistantId, personalBotAgentId: assistantId }, [
      message('retained', 'retained history'),
      message('same-id', 'old body must not reappear'),
      { ...message('same-id', ''), deleted_at: TS },
    ]);
    const before = diskBytes();

    const items = await collect({ assistantId, filter: allSpaces, limit: 1 });

    expect(items.map(item => ({ id: item.origin.messageId, text: item.message?.text })))
      .toEqual([{ id: 'retained', text: 'retained history' }]);
    expect(diskBytes()).toEqual(before);
  });

  it('retains currently authorized explicit-space history when its assistant is disabled', async () => {
    const { createSpace } = await import('../../../src/main/features/spaces');
    const space = await createSpace(UID, { name: 'Disabled history', extra_agents: [assistantId] });
    if (!space.ok) throw new Error('space fixture creation failed');
    const conversation = await seed(UID, { agentId: assistantId, personalBotAgentId: assistantId,
      spaceId: space.space.space_id }, [message('before-disable', 'authorized old body')]);
    await (await import('../../../src/main/features/agents')).setAgentEnabledForUser(UID, assistantId, false);
    const before = diskBytes();

    const items = await collect({ assistantId, filter: { kind: 'current-space', spaceId: space.space.space_id }, limit: 1 });
    expect(items).toHaveLength(1);
    expect(items[0].origin.conversationId).toBe(conversation.conversation_id);
    expect(items[0].message.text).toBe('authorized old body');
    expect(diskBytes()).toEqual(before);
  });

  it('pages beyond 100 conversations and 100 messages without losing equal-timestamp or repeated native ids', async () => {
    const expected: string[] = [];
    for (let index = 0; index < 101; index += 1) {
      const cid = `thread-${String(index).padStart(3, '0')}`;
      const rows = index === 0
        ? Array.from({ length: 103 }, (_, n) => message(`m-${String(n).padStart(3, '0')}`))
        : [message('m-000')];
      await seed(UID, { conversationId: cid, agentId: assistantId, personalBotAgentId: assistantId }, rows);
      expected.push(...rows.map(row => `${cid}/${row.id}`));
    }
    const before = diskBytes();
    const request: ThreadRequest = { assistantId, filter: allSpaces, limit: 17 };
    const first = await collect(request);
    const rebuilt = await collect({ ...request, limit: 31 });

    expect(first).toHaveLength(203);
    expect(first.every(item => item.kind === 'message')).toBe(true);
    expect(first.map(item => `${item.origin.conversationId}/${item.origin.messageId}`).sort())
      .toEqual(expected.sort());
    expect(new Set(first.map(item => item.key)).size).toBe(203);
    expect(first.every(item => item.timestamp === TS && item.origin.sourceId && item.key)).toBe(true);
    expect(rebuilt).toEqual(first);
    expect(diskBytes()).toEqual(before);
  });

  it('requires explicit ownership and keeps the original project and space rather than absorbing ordinary/group/foreign history', async () => {
    const agents = await import('../../../src/main/features/agents');
    const other = await agents.createPersonalAssistantForUser(UID, { name: 'Other assistant' });
    if (!other) throw new Error('other assistant fixture creation failed');
    const { createSpace } = await import('../../../src/main/features/spaces');
    const space = await createSpace(UID, { name: 'Thread space', extra_agents: [assistantId, other.agent_id] });
    if (!space.ok) throw new Error('space fixture creation failed');
    const { projectMetaFile } = await import('../../../src/main/paths');
    const projectFile = projectMetaFile(UID, 'legacy-project');
    fs.mkdirSync(path.dirname(projectFile), { recursive: true });
    fs.writeFileSync(projectFile, JSON.stringify({ project_id: 'legacy-project', name: 'Legacy project',
      owner_uid: UID, created_at: TS, updated_at: TS }));
    const bound = await seed(UID, { conversationId: 'owned-thread', agentId: assistantId,
      personalBotAgentId: assistantId, spaceId: space.space.space_id, projectId: 'legacy-project' }, [
      message('shared-id', 'owned user message'),
      { ...message('collaborator', 'owned collaborator reply'), from: other.agent_id, to: ['user'] },
    ]);
    await seed(UID, { agentId: assistantId }, [message('ordinary', 'ordinary secret')]);
    await seed(UID, { kind: 'group', agentId: assistantId }, [{ ...message('group', 'group secret'),
      member_snapshot: { member_agent_ids: [assistantId, other.agent_id] } }]);
    await seed(UID, { agentId: assistantId, personalBotAgentId: other.agent_id }, [message('other', 'other assistant secret')]);
    const users = await import('../../../src/main/features/users');
    users.activateUser(FOREIGN_UID);
    const foreign = await agents.createPersonalAssistantForUser(FOREIGN_UID, { name: 'Foreign assistant' });
    if (!foreign) throw new Error('foreign assistant fixture creation failed');
    await seed(FOREIGN_UID, { conversationId: bound.conversation_id, agentId: foreign.agent_id,
      personalBotAgentId: foreign.agent_id }, [message('shared-id', 'foreign account secret')]);
    users.activateUser(UID);
    const before = diskBytes();

    const items = await collect({ assistantId, filter: allSpaces, limit: 1 });
    expect(items.map(item => item.message.text).sort())
      .toEqual(['owned collaborator reply', 'owned user message']);
    for (const item of items) {
      expect(item.origin).toMatchObject({ conversationId: bound.conversation_id, assistantId,
        spaceId: space.space.space_id, projectId: 'legacy-project' });
    }
    expect(await collect({ assistantId, filter: { kind: 'current-space', spaceId: null }, limit: 1 })).toEqual([]);
    expect(await collect({ assistantId, filter: { kind: 'current-space', spaceId: space.space.space_id }, limit: 1 }))
      .toEqual(items);
    expect(diskBytes()).toEqual(before);
  });

  it('retains identical legacy rows with stable absolute source positions and never backfills missing id/timestamp', async () => {
    const legacy = { from: 'user', to: ['commander'], text: 'same legacy body' };
    const rows: Array<Partial<MessageRecord>> = [
      message('native'),
      { ...message('deleted'), deleted_at: TS },
      legacy, { ...legacy },
      { id: 'id-without-time', from: 'commander', to: ['user'], text: 'no original timestamp' },
    ];
    await seed(UID, { conversationId: 'legacy-thread', agentId: assistantId, personalBotAgentId: assistantId }, rows);
    const before = diskBytes();
    const items = await collect({ assistantId, filter: allSpaces, limit: 1 });
    expect(items).toHaveLength(4);
    expect(new Set(items.map(item => item.key)).size).toBe(4);
    const old = items.filter(item => item.message.text === legacy.text);
    expect(old).toHaveLength(2);
    for (const item of old) {
      expect(item.message.id).toBeUndefined();
      expect(item.message.ts).toBeUndefined();
      expect(item.origin.messageId).toBeUndefined();
      expect(item.timestamp).toBeNull();
      expect(item.origin.sourceId).toBeTruthy();
    }
    // Tombstones retain their original source slot. Either original absolute
    // locator is valid; visible-row or page-relative indexes are not.
    if (old.every(item => Number.isInteger(item.origin.sourceIndex))) {
      expect(old.map(item => item.origin.sourceIndex).sort((a, b) => a! - b!)).toEqual([2, 3]);
    } else {
      const offsets = [2, 3].map(index => Buffer.byteLength(
        rows.slice(0, index).map(row => JSON.stringify(row)).join('\n') + '\n'));
      expect(old.map(item => item.origin.byteOffset).sort((a, b) => a! - b!)).toEqual(offsets);
    }
    expect(items.find(item => item.origin.messageId === 'id-without-time')?.timestamp).toBeNull();
    (await import('../../../src/main/features/chats')).invalidateConversationCaches(UID);
    expect(await collect({ assistantId, filter: allSpaces, limit: 3 })).toEqual(items);
    expect(diskBytes()).toEqual(before);
  });
});
