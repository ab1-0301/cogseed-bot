import { hasElectronBridge, ipcInvoke } from './bridge';
import { DEMO_AGENTS, DEMO_BOTS, DEMO_MODELS, DEMO_SKILLS, DEMO_SPACES } from './demo-data';
import { getPreviewUserName } from './settings';
import type {
  AgentDirectoryItem,
  BotUpdateInput,
  ModelAuthItem,
  PersonalBotSummary,
  ProviderConfig,
  SkillDoc,
  SkillItem,
  SkillVersion,
  SpaceItem,
  UserProfile,
} from './types';

let demoBotsMemory = structuredClone(DEMO_BOTS);
let demoAgentsMemory = structuredClone(DEMO_AGENTS);
let demoSpacesMemory = structuredClone(DEMO_SPACES);
let demoSkillsMemory: SkillDoc[] = DEMO_SKILLS.map(sk => ({
  ...sk,
  content: `# ${sk.name}\n\n${sk.description ?? ''}\n\n## 工作步骤\n1. 收集当前空间上下文\n2. 生成结构化结论与下一步行动`,
}));
let demoProvidersMemory: ProviderConfig[] = [
  { providerId: 'openai', label: 'OpenAI / Codex', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5.4', 'o3'] },
  { providerId: 'anthropic', label: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com', models: ['claude-sonnet-4.6', 'claude-opus-4.6'] },
  { providerId: 'google', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', models: ['gemini-2.5-pro'] },
];
const hidden = new Set<string>();

function syncDemoAuthorizations(): ModelAuthItem[] {
  return demoProvidersMemory.map(p => ({
    authorizationId: p.providerId,
    providerId: p.providerId,
    label: p.label,
    enabledModels: p.models,
    models: p.models.map(model => ({ entryId: model, model })),
  }));
}

export const catalogApi = {
  async initUser(): Promise<UserProfile> {
    if (!hasElectronBridge()) {
      const name = getPreviewUserName();
      return { user_id: 'demo-user', ...(name ? { name } : {}) };
    }
    return ipcInvoke<UserProfile>('user.init');
  },

  async listBots(): Promise<{ bots: PersonalBotSummary[]; hiddenIds: string[] }> {
    if (!hasElectronBridge()) {
      return { bots: demoBotsMemory.filter(bot => !hidden.has(bot.agent_id)), hiddenIds: [...hidden] };
    }
    const res = await ipcInvoke<{ bots: PersonalBotSummary[]; hidden_agent_ids: string[] }>('personal_bot.list_bots');
    return { bots: res.bots, hiddenIds: res.hidden_agent_ids };
  },

  async addBotToShelf(agentId: string): Promise<PersonalBotSummary | null> {
    if (!hasElectronBridge()) {
      hidden.delete(agentId);
      const existing = demoBotsMemory.find(bot => bot.agent_id === agentId);
      if (existing) return existing;
      const found = demoAgentsMemory.find((a) => a.agent_id === agentId);
      if (found) {
        const next: PersonalBotSummary = {
          agent_id: found.agent_id,
          name: found.name,
          description: found.description_zh || found.description || '',
          color: found.color,
          icon: found.icon,
          enabled: found.enabled !== false,
        };
        demoBotsMemory = [next, ...demoBotsMemory];
        return next;
      }
      return null;
    }
    const res = await ipcInvoke<{ bot: PersonalBotSummary }>('personal_bot.add_to_shelf', { agentId });
    return res.bot;
  },

  async setBotShelfVisibility(agentId: string, hide: boolean): Promise<void> {
    if (!hasElectronBridge()) {
      if (hide) hidden.add(agentId);
      else hidden.delete(agentId);
      return;
    }
    await ipcInvoke('personal_bot.set_shelf_visibility', { agentId, hidden: hide });
  },

  async createBot(input: { name: string; description: string; systemPrompt?: string; color?: string; icon?: string; runtime?: { kind: 'native' | 'claude' | 'codex' | 'opencode' | 'hermes' | 'peer' } }): Promise<PersonalBotSummary> {
    if (!hasElectronBridge()) {
      const id = `bot-${Date.now().toString(36)}`;
      const created: PersonalBotSummary = {
        agent_id: id,
        name: input.name,
        description: input.description,
        color: input.color ?? 'jade',
        icon: input.icon,
        enabled: true,
      };
      demoBotsMemory = [created, ...demoBotsMemory];
      demoAgentsMemory = [{ ...created, description_zh: input.description, source: 'custom', runtime: input.runtime }, ...demoAgentsMemory];
      return created;
    }
    const created = await ipcInvoke<{ agent?: AgentDirectoryItem; agent_id?: string }>('agents.create', {
      name: input.name,
      description_zh: input.description,
      description_en: input.description,
      system_prompt: input.systemPrompt || input.description,
      ...(input.color && { color: input.color }),
      ...(input.icon && { icon: input.icon }),
      ...(input.runtime && { runtime: input.runtime }),
    });
    const agentId = created?.agent?.agent_id || created?.agent_id;
    if (!agentId) throw new Error('Agent creation returned no agent_id');
    const shelfBot = await catalogApi.addBotToShelf(agentId);
    return shelfBot || { agent_id: agentId, name: input.name, description: input.description, enabled: true };
  },

  async updateBot(agentId: string, updates: BotUpdateInput): Promise<void> {
    if (!hasElectronBridge()) {
      demoBotsMemory = demoBotsMemory.map(b =>
        b.agent_id === agentId
          ? {
              ...b,
              ...(updates.name !== undefined && { name: updates.name }),
              ...(updates.description !== undefined && { description: updates.description }),
              ...(updates.color !== undefined && { color: updates.color }),
              ...(updates.icon !== undefined && { icon: updates.icon }),
              ...(updates.enabled !== undefined && { enabled: updates.enabled }),
            }
          : b,
      );
      demoAgentsMemory = demoAgentsMemory.map(a =>
        a.agent_id === agentId ? { ...a, ...updates } : a,
      );
      return;
    }
    await ipcInvoke('agents.update', { agent_id: agentId, updates });
  },

  async deleteBot(agentId: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoBotsMemory = demoBotsMemory.filter(b => b.agent_id !== agentId);
      demoAgentsMemory = demoAgentsMemory.filter(a => a.agent_id !== agentId);
      hidden.delete(agentId);
      return;
    }
    await ipcInvoke('agents.delete', { agent_id: agentId });
  },

  async listSpaces(): Promise<SpaceItem[]> {
    if (!hasElectronBridge()) return demoSpacesMemory;
    const res = await ipcInvoke<{ spaces: SpaceItem[] }>('spaces.list');
    return res.spaces;
  },

  async createSpace(input: { name: string; description?: string; path?: string }): Promise<SpaceItem> {
    if (!hasElectronBridge()) {
      const next: SpaceItem = { space_id: `space-${Date.now().toString(36)}`, ...input };
      demoSpacesMemory = [...demoSpacesMemory, next];
      return next;
    }
    const res = await ipcInvoke<{ space: SpaceItem }>('spaces.create', input);
    return res.space;
  },

  async updateSpace(spaceId: string, updates: { name?: string; description?: string; path?: string }): Promise<SpaceItem> {
    if (!hasElectronBridge()) {
      let updated: SpaceItem = { space_id: spaceId, name: updates.name ?? spaceId };
      demoSpacesMemory = demoSpacesMemory.map(s => {
        if (s.space_id !== spaceId) return s;
        updated = { ...s, ...updates };
        return updated;
      });
      return updated;
    }
    const res = await ipcInvoke<{ space: SpaceItem }>('spaces.update', { spaceId, ...updates });
    return res.space;
  },

  async deleteSpace(spaceId: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoSpacesMemory = demoSpacesMemory.filter(s => s.space_id !== spaceId);
      return;
    }
    await ipcInvoke('spaces.delete', { spaceId });
  },

  async listAgents(): Promise<AgentDirectoryItem[]> {
    if (!hasElectronBridge()) return demoAgentsMemory;
    const res = await ipcInvoke<{ agents: AgentDirectoryItem[] }>('agents.list', { summary: true });
    return res.agents;
  },

  async listSkills(): Promise<SkillItem[]> {
    if (!hasElectronBridge()) return demoSkillsMemory;
    const res = await ipcInvoke<{ skills: SkillItem[] }>('skills.list');
    return res.skills;
  },

  async getSkill(id: string): Promise<SkillDoc> {
    if (!hasElectronBridge()) {
      const found = demoSkillsMemory.find(s => s.id === id);
      if (!found) throw new Error('Skill not found');
      return found;
    }
    const res = await ipcInvoke<{ skill: SkillDoc }>('skills.get', { id });
    return res.skill;
  },

  async saveSkill(doc: SkillDoc): Promise<SkillItem> {
    if (!hasElectronBridge()) {
      const exists = demoSkillsMemory.some(s => s.id === doc.id);
      demoSkillsMemory = exists
        ? demoSkillsMemory.map(s => (s.id === doc.id ? doc : s))
        : [doc, ...demoSkillsMemory];
      return doc;
    }
    const res = await ipcInvoke<{ skill: SkillItem }>('skills.save', { ...doc });
    return res.skill;
  },

  async setSkillEnabled(id: string, enabled: boolean): Promise<void> {
    if (!hasElectronBridge()) {
      demoSkillsMemory = demoSkillsMemory.map(s => (s.id === id ? { ...s, enabled } : s));
      return;
    }
    await ipcInvoke('skills.set_enabled', { id, enabled });
  },

  async deleteSkill(id: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoSkillsMemory = demoSkillsMemory.filter(s => s.id !== id);
      return;
    }
    await ipcInvoke('skills.delete', { id });
  },

  async listSkillVersions(id: string): Promise<SkillVersion[]> {
    if (!hasElectronBridge()) return [{ digest: 'v1-preview', createdAt: new Date().toISOString() }];
    const res = await ipcInvoke<{ versions: SkillVersion[] }>('skills.versions', { id });
    return res.versions;
  },

  async rollbackSkill(id: string, version: string): Promise<void> {
    if (!hasElectronBridge()) return;
    await ipcInvoke('skills.rollback', { id, version });
  },

  async listModelAuthorizations(): Promise<ModelAuthItem[]> {
    if (!hasElectronBridge()) return demoProvidersMemory.length ? syncDemoAuthorizations() : DEMO_MODELS;
    const res = await ipcInvoke<{ authorizations: ModelAuthItem[] }>('modelAuthorizations.list');
    return res.authorizations;
  },

  async listProviders(): Promise<ProviderConfig[]> {
    if (!hasElectronBridge()) return demoProvidersMemory;
    const res = await ipcInvoke<{ providers: ProviderConfig[] }>('models.providers.list');
    return res.providers;
  },

  async saveProvider(input: ProviderConfig & { apiKey?: string }): Promise<void> {
    if (!hasElectronBridge()) {
      const { apiKey: _k, ...row } = input;
      const exists = demoProvidersMemory.some(p => p.providerId === row.providerId);
      demoProvidersMemory = exists
        ? demoProvidersMemory.map(p => (p.providerId === row.providerId ? row : p))
        : [...demoProvidersMemory, row];
      return;
    }
    await ipcInvoke('models.providers.save', {
      providerId: input.providerId,
      label: input.label,
      baseUrl: input.baseUrl,
      models: input.models,
      ...(input.apiKey ? { apiKey: input.apiKey } : {}),
    });
  },

  async deleteProvider(providerId: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoProvidersMemory = demoProvidersMemory.filter(p => p.providerId !== providerId);
      return;
    }
    await ipcInvoke('models.providers.delete', { providerId });
  },

  async testModel(providerId: string, model: string): Promise<{ latencyMs: number }> {
    if (!hasElectronBridge()) {
      await new Promise(r => setTimeout(r, 220));
      return { latencyMs: 138 };
    }
    return ipcInvoke<{ latencyMs: number }>('models.test', { providerId, model });
  },

  async respondBashPermission(requestId: string, decision: 'allow_once' | 'allow_always' | 'deny'): Promise<void> {
    if (!hasElectronBridge()) return;
    await ipcInvoke('bash.permission_response', {
      request_id: requestId,
      allow: decision !== 'deny',
      always: decision === 'allow_always',
      decision,
    });
  },

  async respondBridgePermission(requestId: string, decision: 'allow_once' | 'allow_always' | 'deny'): Promise<void> {
    if (!hasElectronBridge()) return;
    await ipcInvoke('bridge.permission_response', {
      request_id: requestId,
      allow: decision !== 'deny',
      always: decision === 'allow_always',
    });
  },

  async respondActionApproval(requestId: string, approved: boolean, decision?: 'allow_once' | 'allow_always' | 'deny', content?: Record<string, unknown>): Promise<void> {
    if (!hasElectronBridge()) return;
    await ipcInvoke('actionApproval.respond', { request_id: requestId, approved, ...(decision && { decision }), ...(content && { content }) });
  },

  async respondDeleteFile(confirmId: string, granted: boolean): Promise<void> {
    if (!hasElectronBridge()) return;
    await ipcInvoke('delete_file.respond', { confirm_id: confirmId, granted });
  },
};
