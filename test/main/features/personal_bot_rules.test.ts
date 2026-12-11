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

/**
 * The rule store never reads asset bodies: it asks the existing Recall dispatch
 * path "is this asset injectable right now, and at which version". These stubs
 * answer exactly that question so the tests pin the personal-bot contract
 * (confirmed version, revoke, version drift) rather than Recall internals.
 */
const liveAssets = new Map<string, { id: string; version: string }>();

vi.mock('../../../src/main/features/recall/prompt-injection', () => ({
  async buildDispatchedAssetsPromptBlock(_userId: string, assetIds: string[]) {
    const granted = assetIds
      .map((id) => liveAssets.get(id))
      .filter((asset): asset is { id: string; version: string } => !!asset);
    return {
      promptBlock: granted.length ? `<asset-context>${granted.map((a) => `${a.id}@${a.version}`).join(',')}</asset-context>` : '',
      assetIds: granted.map((a) => a.id),
      assets: granted,
    };
  },
  async buildConfirmedProjectionPromptContext() {
    return { promptBlock: '', citations: [] };
  },
}));

type StubAgent = {
  agent_id: string;
  name: string;
  description_zh: string;
  description_en: string;
  source: 'custom' | 'marketplace';
  enabled: boolean;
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
  isCliAgent: () => false,
  isP3394GatewayAgent: () => false,
}));

let tmpDir: string;
let prevWs: string | undefined;
const TEST_UID = 'u1';

function bot(): StubAgent {
  return {
    agent_id: 'dev-progress',
    name: '研发进度 Bot',
    description_zh: '',
    description_en: '',
    source: 'custom',
    enabled: true,
  };
}

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-pb-rules-'));
  prevWs = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
  stubAgents = [bot()];
  stubDispatchable = true;
  liveAssets.clear();
  liveAssets.set('aa-release-rule', { id: 'aa-release-rule', version: 'v3' });
  vi.resetModules();
  const users = await import('../../../src/main/features/users');
  users.activateUser(TEST_UID);
});

afterEach(async () => {
  await drainMainRuntimeForTest();
  process.env.COGSEED_WORKSPACE_ROOT = prevWs;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function loadRules() {
  return import('../../../src/main/features/personal_bot_rules');
}

const input = {
  agentId: 'dev-progress',
  assetId: 'aa-release-rule',
  assetVersion: 'v3',
  purpose: 'release audit',
  sourceTaskId: 'cogseed-task-1',
};

describe('personal bot rules — confirmation', () => {
  it('stores the reference the user actually confirmed', async () => {
    const rules = await loadRules();
    const rule = await rules.confirmPersonalBotRule(TEST_UID, input);
    expect(rule).toMatchObject({ assetId: 'aa-release-rule', assetVersion: 'v3', purpose: 'release audit' });
    expect(rule.ruleId).toBe(rules.personalBotRuleId('cogseed-task-1', 'aa-release-rule'));
    expect(await rules.listPersonalBotRules(TEST_UID, 'dev-progress')).toHaveLength(1);
  });

  it('refuses to record a version the user did not see', async () => {
    const rules = await loadRules();
    await expect(rules.confirmPersonalBotRule(TEST_UID, { ...input, assetVersion: 'v2' }))
      .rejects.toMatchObject({ code: 'rule_version_changed' });
    expect(await rules.listPersonalBotRules(TEST_UID, 'dev-progress')).toHaveLength(0);
  });

  it('refuses an asset Recall will not inject', async () => {
    const rules = await loadRules();
    await expect(rules.confirmPersonalBotRule(TEST_UID, { ...input, assetId: 'aa-missing' }))
      .rejects.toMatchObject({ code: 'rule_asset_unavailable' });
  });

  it('keeps one reference per (task, asset) and updates it in place', async () => {
    const rules = await loadRules();
    await rules.confirmPersonalBotRule(TEST_UID, input);
    liveAssets.set('aa-release-rule', { id: 'aa-release-rule', version: 'v4' });
    await rules.confirmPersonalBotRule(TEST_UID, { ...input, assetVersion: 'v4', purpose: 'release audit v2' });

    const stored = await rules.listPersonalBotRules(TEST_UID, 'dev-progress');
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ assetVersion: 'v4', purpose: 'release audit v2' });
  });

  it('stops at the reference cap instead of silently dropping old rules', async () => {
    const rules = await loadRules();
    for (let i = 0; i < rules.MAX_PERSONAL_BOT_RULES; i += 1) {
      const assetId = `aa-rule-${i}`;
      liveAssets.set(assetId, { id: assetId, version: 'v1' });
      await rules.confirmPersonalBotRule(TEST_UID, { ...input, assetId, assetVersion: 'v1', sourceTaskId: `t-${i}` });
    }
    liveAssets.set('aa-one-more', { id: 'aa-one-more', version: 'v1' });
    await expect(rules.confirmPersonalBotRule(TEST_UID, {
      ...input, assetId: 'aa-one-more', assetVersion: 'v1', sourceTaskId: 't-more',
    })).rejects.toMatchObject({ code: 'rule_limit_reached' });
    expect(await rules.listPersonalBotRules(TEST_UID, 'dev-progress')).toHaveLength(rules.MAX_PERSONAL_BOT_RULES);
  });
});

describe('personal bot rules — revocation and assembly', () => {
  it('keeps the tombstone but stops injecting a revoked rule', async () => {
    const rules = await loadRules();
    const rule = await rules.confirmPersonalBotRule(TEST_UID, input);
    expect(await rules.revokePersonalBotRule(TEST_UID, 'dev-progress', rule.ruleId)).toBe(true);
    expect(await rules.revokePersonalBotRule(TEST_UID, 'dev-progress', rule.ruleId)).toBe(false);

    const stored = await rules.listPersonalBotRules(TEST_UID, 'dev-progress');
    expect(stored[0].revokedAt).toBeTruthy();

    const resolution = await rules.resolvePersonalBotRulesForRun(TEST_UID, 'dev-progress', 'release audit');
    expect(resolution.promptBlock).toBe('');
    expect(resolution.assets).toHaveLength(0);
    expect(resolution.dropped).toEqual([{ ruleId: rule.ruleId, assetId: 'aa-release-rule', reason: 'revoked' }]);
  });

  it('assembles a matching rule and reports why others are excluded', async () => {
    const rules = await loadRules();
    liveAssets.set('aa-stale', { id: 'aa-stale', version: 'v1' });
    liveAssets.set('aa-gone', { id: 'aa-gone', version: 'v1' });
    await rules.confirmPersonalBotRule(TEST_UID, input);
    await rules.confirmPersonalBotRule(TEST_UID, {
      ...input, assetId: 'aa-stale', assetVersion: 'v1', sourceTaskId: 'task-2',
    });
    await rules.confirmPersonalBotRule(TEST_UID, {
      ...input, assetId: 'aa-gone', assetVersion: 'v1', sourceTaskId: 'task-3',
    });
    // Drift the two extras: one upgraded, one no longer injectable.
    liveAssets.set('aa-stale', { id: 'aa-stale', version: 'v2' });
    liveAssets.delete('aa-gone');

    const resolution = await rules.resolvePersonalBotRulesForRun(TEST_UID, 'dev-progress', 'release audit');
    expect(resolution.assets).toEqual([{ id: 'aa-release-rule', version: 'v3' }]);
    expect(resolution.promptBlock).toContain('aa-release-rule@v3');
    expect(resolution.promptBlock).not.toContain('aa-stale');
    expect(resolution.dropped.map((item) => item.reason).sort()).toEqual(['unavailable', 'version_changed']);
  });

  it('returns nothing for a Bot with no confirmed rules', async () => {
    const rules = await loadRules();
    const resolution = await rules.resolvePersonalBotRulesForRun(TEST_UID, 'dev-progress');
    expect(resolution).toEqual({ promptBlock: '', assets: [], dropped: [] });
  });
});

describe('personal bot rules — conversation ownership', () => {
  it('resolves the bound Bot for a conversation and nothing for a plain one', async () => {
    const rules = await loadRules();
    const personalBot = await import('../../../src/main/features/personal_bot');
    const chats = await import('../../../src/main/features/chats');
    const opened = await personalBot.openPersonalBotConversation(TEST_UID, { agentId: 'dev-progress' });
    const plain = await chats.createConversation(TEST_UID, { agentId: 'dev-progress' });

    expect(await rules.personalBotAgentIdForConversation(TEST_UID, opened.conversation_id)).toBe('dev-progress');
    expect(await rules.personalBotAgentIdForConversation(TEST_UID, plain.conversation_id)).toBe('');
  });
});
