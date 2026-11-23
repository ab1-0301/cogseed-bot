import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { drainMainRuntimeForTest } from '../../helpers/drain-main-runtime';

vi.mock('../../../src/main/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../src/main/model/client', () => ({
  async *streamChatWithModel() {
    yield { type: 'final', text: '' };
    yield { type: 'done' };
  },
  async chatWithModel() { return { ok: true, text: '', error: '', aborted: false }; },
}));

// The Agent registry is the only external fact this module trusts. These
// stubs reproduce its admission answers (enabled / self-built / native
// runtime) without loading agent disk state or the runtime.
type StubAgent = {
  agent_id: string;
  name: string;
  description_zh: string;
  description_en: string;
  source: 'custom' | 'marketplace';
  enabled: boolean;
  interaction_mode?: 'management_only';
  runtime?: { kind: 'in_process' | 'cli' | 'p3394-gateway' };
};
let stubAgents: StubAgent[] = [];
let stubDispatchable = true;

vi.mock('../../../src/main/features/agents', () => ({
  async getAgentForChatDispatch(_userId: string, agentId: string) {
    const agent = stubAgents.find((item) => item.agent_id === agentId);
    if (!agent || !stubDispatchable || agent.enabled === false) return null;
    return agent;
  },
  async listAgentsForUser() { return stubAgents; },
  isCliAgent: (agent: StubAgent | null | undefined) => agent?.runtime?.kind === 'p3394-gateway',
  isP3394GatewayAgent: (agent: StubAgent | null | undefined) => agent?.runtime?.kind === 'p3394-gateway',
}));

let tmpDir: string;
let prevWs: string | undefined;
const TEST_UID = 'u1';

function bot(over: Partial<StubAgent> = {}): StubAgent {
  return {
    agent_id: 'dev-progress',
    name: '研发进度 Bot',
    description_zh: '整理合入与验收结果',
    description_en: 'Release progress bot',
    source: 'custom',
    enabled: true,
    ...over,
  };
}

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-personal-bot-'));
  prevWs = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
  stubAgents = [bot()];
  stubDispatchable = true;
  vi.resetModules();
  const users = await import('../../../src/main/features/users');
  users.activateUser(TEST_UID);
});

afterEach(async () => {
  await drainMainRuntimeForTest();
  process.env.COGSEED_WORKSPACE_ROOT = prevWs;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function loadPersonalBot() {
  return import('../../../src/main/features/personal_bot');
}

async function loadChats() {
  return import('../../../src/main/features/chats');
}

describe('personal bot: opening a conversation', () => {
  it('creates exactly one default conversation when two opens race', async () => {
    const personalBot = await loadPersonalBot();
    const [first, second] = await Promise.all([
      personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress', mode: 'latest' }),
      personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress', mode: 'latest' }),
    ]);
    expect(first.conversation_id).toBe(second.conversation_id);
    expect([first.created, second.created].filter(Boolean)).toHaveLength(1);

    const sessions = await personalBot.listPersonalBotSessions(TEST_UID, 'dev-progress');
    expect(sessions).toHaveLength(1);
  });

  it('reuses the most recently active conversation on reopen', async () => {
    const personalBot = await loadPersonalBot();
    const chats = await loadChats();
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    const other = await chats.createConversation(TEST_UID, {
      agentId: 'dev-progress',
      personalBotAgentId: 'dev-progress',
    });
    // `updateConversationAtomic` stamps `updated_at` via `new Date()`, so move
    // the Date clock (not Date.now) to guarantee a strictly later stamp.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(Date.now() + 60_000));
      await chats.updateConversation(TEST_UID, other.conversation_id, { title: '第二批材料' });
    } finally {
      vi.useRealTimers();
    }

    const reopened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    expect(reopened.conversation_id).toBe(other.conversation_id);
    expect(reopened.conversation_id).not.toBe(opened.conversation_id);
    expect(reopened.created).toBe(false);
  });

  it('breaks an updated_at tie by conversation id so the pick stays stable', async () => {
    const personalBot = await loadPersonalBot();
    const chats = await loadChats();
    const a = await chats.createConversation(TEST_UID, { agentId: 'dev-progress', personalBotAgentId: 'dev-progress' });
    const b = await chats.createConversation(TEST_UID, { agentId: 'dev-progress', personalBotAgentId: 'dev-progress' });
    // Both records were stamped in the same instant; the smaller id must win
    // every time, so repeated opens cannot flip between two conversations.
    const stamp = '2026-11-23T00:00:00.000Z';
    vi.spyOn(Date, 'now').mockReturnValue(new Date(stamp).getTime());
    try {
      const sessions = await personalBot.listPersonalBotSessions(TEST_UID, 'dev-progress');
      expect(sessions).toHaveLength(2);
      const expected = [a.conversation_id, b.conversation_id].sort()[0];
      const first = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
      const second = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
      expect(first.conversation_id).toBe(expected);
      expect(second.conversation_id).toBe(expected);
    } finally {
      vi.mocked(Date.now).mockRestore?.();
    }
  });

  it('always mints a new conversation for an explicit new session', async () => {
    const personalBot = await loadPersonalBot();
    const latest = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress', mode: 'latest' });
    const fresh = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress', mode: 'new' });
    expect(fresh.conversation_id).not.toBe(latest.conversation_id);
    expect(fresh.created).toBe(true);

    const sessions = await personalBot.listPersonalBotSessions(TEST_UID, 'dev-progress');
    expect(sessions.map((s) => s.conversation_id)).toEqual(
      expect.arrayContaining([latest.conversation_id, fresh.conversation_id]),
    );
  });

  it('opening writes no message and makes no model request', async () => {
    const personalBot = await loadPersonalBot();
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    const chats = await loadChats();
    const messages = await chats.getMessages(TEST_UID, opened.conversation_id);
    expect(messages).toHaveLength(0);
  });

  it('keeps the binding across a Bot rename and restart', async () => {
    const personalBot = await loadPersonalBot();
    const first = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });

    stubAgents = [bot({ name: '发版审计 Bot' })];
    vi.resetModules();
    const users = await import('../../../src/main/features/users');
    users.activateUser(TEST_UID);
    const reloaded = await loadPersonalBot();

    const again = await reloaded.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    expect(again.conversation_id).toBe(first.conversation_id);
    expect(again.bot.name).toBe('发版审计 Bot');
  });

  it('still opens history for a Bot that was disabled again', async () => {
    const personalBot = await loadPersonalBot();
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    stubAgents = [bot({ enabled: false })];
    stubDispatchable = false;
    const reopened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    expect(reopened.conversation_id).toBe(opened.conversation_id);
    expect(reopened.bot.enabled).toBe(false);
  });
});

describe('personal bot: attribution and isolation', () => {
  it('ignores ordinary conversations that merely share the Agent', async () => {
    const personalBot = await loadPersonalBot();
    const chats = await loadChats();
    await chats.createConversation(TEST_UID, { agentId: 'dev-progress', title: '普通会话' });

    const sessions = await personalBot.listPersonalBotSessions(TEST_UID, 'dev-progress');
    expect(sessions).toHaveLength(0);

    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    expect(opened.created).toBe(true);
    expect((await personalBot.listPersonalBotSessions(TEST_UID, 'dev-progress'))).toHaveLength(1);
  });

  it('keeps two Bots on separate histories', async () => {
    stubAgents = [bot(), bot({ agent_id: 'qa-bot', name: '质量 Bot' })];
    const personalBot = await loadPersonalBot();
    const a = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    const b = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'qa-bot' });
    expect(a.conversation_id).not.toBe(b.conversation_id);

    expect((await personalBot.listPersonalBotSessions(TEST_UID, 'dev-progress')).map((s) => s.conversation_id))
      .toEqual([a.conversation_id]);
    expect((await personalBot.listPersonalBotSessions(TEST_UID, 'qa-bot')).map((s) => s.conversation_id))
      .toEqual([b.conversation_id]);
  });

  it('drops deleted conversations from the latest pick', async () => {
    const personalBot = await loadPersonalBot();
    const chats = await loadChats();
    const old = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    await chats.deleteConversation(TEST_UID, old.conversation_id);

    const reopened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    expect(reopened.conversation_id).not.toBe(old.conversation_id);
    expect(reopened.created).toBe(true);
  });
});

describe('personal bot: agent admission', () => {
  it('rejects marketplace agents', async () => {
    stubAgents = [bot({ source: 'marketplace' })];
    const personalBot = await loadPersonalBot();
    await expect(personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' }))
      .rejects.toMatchObject({ code: 'agent_not_self_built' });
  });

  it('rejects external gateway runtimes', async () => {
    stubAgents = [bot({ runtime: { kind: 'p3394-gateway' } })];
    const personalBot = await loadPersonalBot();
    await expect(personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' }))
      .rejects.toMatchObject({ code: 'agent_not_native_runtime' });
  });

  it('rejects a management-only agent (it has its own management surface)', async () => {
    stubAgents = [bot({ interaction_mode: 'management_only' })];
    const personalBot = await loadPersonalBot();
    await expect(personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' }))
      .rejects.toMatchObject({ code: 'agent_management_only' });
  });

  it('rejects an unknown agent and an unsupported mode', async () => {
    const personalBot = await loadPersonalBot();
    await expect(personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'nope' }))
      .rejects.toMatchObject({ code: 'agent_not_found' });
    await expect(personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress', mode: 'sometimes' }))
      .rejects.toMatchObject({ code: 'invalid_mode' });
    await expect(personalBot.openPersonalBotConversation(TEST_UID, { agentId: '../etc' }))
      .rejects.toMatchObject({ code: 'invalid_agent_id' });
  });

  it('lists only self-built native Bots, enabled first', async () => {
    stubAgents = [
      bot({ agent_id: 'b-off', name: 'B', enabled: false }),
      bot({ agent_id: 'a-on', name: 'A' }),
      bot({ agent_id: 'market', name: 'Market', source: 'marketplace' }),
      bot({ agent_id: 'cli', name: 'Cli', runtime: { kind: 'cli' } }),
    ];
    const personalBot = await loadPersonalBot();
    const bots = await personalBot.listPersonalBotBots(TEST_UID);
    expect(bots.map((item) => item.agent_id)).toEqual(['a-on', 'b-off']);
  });
});

describe('personal bot: binding lookup', () => {
  it('resolves the Bot for a bound conversation and nothing for a plain one', async () => {
    const personalBot = await loadPersonalBot();
    const chats = await loadChats();
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    const plain = await chats.createConversation(TEST_UID, { agentId: 'dev-progress' });

    expect(await personalBot.getPersonalBotBinding(TEST_UID, opened.conversation_id))
      .toMatchObject({ agentId: 'dev-progress', bot: { name: '研发进度 Bot' } });
    expect(await personalBot.getPersonalBotBinding(TEST_UID, plain.conversation_id)).toBeNull();
    expect(await personalBot.getPersonalBotBinding(TEST_UID, '../etc')).toBeNull();
  });

  it('keeps the ownership when the Bot itself is gone', async () => {
    const personalBot = await loadPersonalBot();
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    stubAgents = [];
    vi.resetModules();
    const users = await import('../../../src/main/features/users');
    users.activateUser(TEST_UID);
    const reloaded = await loadPersonalBot();

    // The conversation does not silently become an ordinary one.
    expect(await reloaded.getPersonalBotBinding(TEST_UID, opened.conversation_id))
      .toEqual({ agentId: 'dev-progress', bot: null });
  });
});

describe('personal bot: routine projection', () => {
  const routine = (over: Record<string, unknown> = {}) => ({
    id: 'at_ab000001',
    title: '周报',
    content: '整理本周合入',
    enabled: true,
    schedule: { type: 'weekly' },
    personal_bot: { agentId: 'dev-progress', timezone: 'Asia/Shanghai' },
    ...over,
  });

  it('only projects routines that belong to this Bot', async () => {
    const personalBot = await loadPersonalBot();
    const rows = personalBot.projectPersonalBotRoutines([
      routine(),
      routine({ id: 'at_ab000002', personal_bot: { agentId: 'other-bot', timezone: 'UTC' } }),
      routine({ id: 'at_ab000003', personal_bot: undefined }),
    ] as any, 'dev-progress');
    expect(rows.map((row) => row.routineId)).toEqual(['at_ab000001']);
  });

  it('defaults the missed-run policy to skip and falls back to content for a title', async () => {
    const personalBot = await loadPersonalBot();
    const [row] = personalBot.projectPersonalBotRoutines([
      routine({ title: '   ', personal_bot: { agentId: 'dev-progress', timezone: 'Asia/Shanghai', missed_run_policy: 'whatever' } }),
    ] as any, 'dev-progress');
    expect(row).toMatchObject({
      title: '整理本周合入',
      missedRunPolicy: 'skip',
      backgroundConfirmed: false,
      scheduleType: 'weekly',
    });
  });

  it('keeps an explicit policy and background confirmation', async () => {
    const personalBot = await loadPersonalBot();
    const [row] = personalBot.projectPersonalBotRoutines([
      routine({ personal_bot: { agentId: 'dev-progress', timezone: 'Asia/Shanghai', missed_run_policy: 'run_once', background_confirmed: true } }),
    ] as any, 'dev-progress');
    expect(row).toMatchObject({ missedRunPolicy: 'run_once', backgroundConfirmed: true });
  });

  it('marks a routine paused when the device or timezone moved away', async () => {
    const personalBot = await loadPersonalBot();
    const rows = personalBot.projectPersonalBotRoutines([
      routine({ id: 'at_ab000011', device_id: 'device-old' }),
      routine({ id: 'at_ab000012', personal_bot: { agentId: 'dev-progress', timezone: 'UTC' } }),
      routine({ id: 'at_ab000013', device_id: 'device-now', personal_bot: { agentId: 'dev-progress', timezone: 'Asia/Shanghai' } }),
    ] as any, 'dev-progress', { currentDeviceId: 'device-now', currentTimezone: 'Asia/Shanghai' });
    const byId = new Map(rows.map((row) => [row.routineId, row]));
    expect(byId.get('at_ab000011')?.pausedReason).toBe('device_changed');
    expect(byId.get('at_ab000012')?.pausedReason).toBe('timezone_changed');
    expect(byId.get('at_ab000013')?.pausedReason).toBeUndefined();
  });

  it('rejects an invalid Bot id', async () => {
    const personalBot = await loadPersonalBot();
    expect(personalBot.projectPersonalBotRoutines([routine()] as any, '../x')).toEqual([]);
  });
});

describe('personal bot: send routing', () => {
  it('hands the conversation floor to the Bot when opened', async () => {
    const personalBot = await loadPersonalBot();
    const { readState } = await import('../../../src/main/features/group_chat/state');
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    expect((await readState(TEST_UID, opened.conversation_id)).active_recipient).toBe('dev-progress');
  });

  it('resolves the bound Bot and repairs a floor that drifted away', async () => {
    const personalBot = await loadPersonalBot();
    const { readState, setActiveRecipient } = await import('../../../src/main/features/group_chat/state');
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });

    await setActiveRecipient(TEST_UID, opened.conversation_id, 'someone-else');
    const route = await personalBot.resolvePersonalBotSendRoute(TEST_UID, opened.conversation_id);
    expect(route).toEqual({ agentId: 'dev-progress' });
    expect((await readState(TEST_UID, opened.conversation_id)).active_recipient).toBe('dev-progress');
  });

  it('returns no route for ordinary conversations', async () => {
    const chats = await loadChats();
    const personalBot = await loadPersonalBot();
    const plain = await chats.createConversation(TEST_UID, { agentId: 'dev-progress' });
    expect(await personalBot.resolvePersonalBotSendRoute(TEST_UID, plain.conversation_id)).toBeNull();
  });
});

describe('personal bot: conversation record persistence', () => {
  it('keeps the binding across a cold read of the persisted index', async () => {
    const personalBot = await loadPersonalBot();
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });

    // Simulate a fresh process: nothing cached, everything re-read from disk.
    vi.resetModules();
    const users = await import('../../../src/main/features/users');
    users.activateUser(TEST_UID);
    const chats = await loadChats();
    const conversation = await chats.getConversation(TEST_UID, opened.conversation_id);
    expect(conversation?.personal_bot_agent_id).toBe('dev-progress');
  });

  it('survives a whole-root index rewrite caused by unrelated activity', async () => {
    const personalBot = await loadPersonalBot();
    const chats = await loadChats();
    const bound = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    const sibling = await chats.createConversation(TEST_UID, {
      agentId: 'dev-progress',
      personalBotAgentId: 'dev-progress',
    });

    // Every root commit rewrites all rows from the normalised read path, so a
    // single message-activity bump used to be enough to erase the attribution.
    await chats.bumpConversationActivity(TEST_UID, sibling.conversation_id, new Date().toISOString());
    await chats.renameConversation(TEST_UID, bound.conversation_id, '第二批材料');

    const index = JSON.parse(fs.readFileSync(
      path.join(tmpDir, TEST_UID, 'cloud', 'chats', '_index.json'),
      'utf8',
    )) as Array<Record<string, unknown>>;
    expect(index.find((row) => row.conversation_id === bound.conversation_id)?.personal_bot_agent_id)
      .toBe('dev-progress');
    expect(index.find((row) => row.conversation_id === sibling.conversation_id)?.personal_bot_agent_id)
      .toBe('dev-progress');
  });

  it('does not bind ordinary conversations', async () => {
    const chats = await loadChats();
    const plain = await chats.createConversation(TEST_UID, { agentId: 'dev-progress' });
    expect(plain.personal_bot_agent_id).toBeUndefined();
  });
});
