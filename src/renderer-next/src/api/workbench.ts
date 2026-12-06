import { hasElectronBridge, ipcInvoke } from './bridge';
import { DEMO_BACKGROUND, DEMO_PEERS, DEMO_ROUTINES_BY_BOT, DEMO_RULES_BY_BOT, DEMO_TASKS_BY_BOT } from './demo-data';
import type {
  BackgroundCapability,
  DelegationPeer,
  KnowledgeCandidate,
  KnowledgeItem,
  LibraryFile,
  PersonalBotRoutine,
  PersonalBotRule,
  PersonalBotThreadTaskItem,
  ThreadFilter,
} from './types';
import type { ConfirmRuleInput, DelegationInput, TaskEvidence } from './workbench-types';

const demoRulesMemory = structuredClone(DEMO_RULES_BY_BOT);
const demoTasks = structuredClone(DEMO_TASKS_BY_BOT);
let demoRoutinesMemory: PersonalBotRoutine[] = Object.values(structuredClone(DEMO_ROUTINES_BY_BOT)).flat();

let demoKnowledgeMemory: KnowledgeItem[] = [
  {
    id: 'kn-1',
    kind: 'rule',
    title: '竞品周报结构标准',
    body: `每份竞品调研输出必须包含以下 3 个核心模块，确保团队在 2 分钟内抓住重点：

### 1. 核心变化摘要
- 提炼本周最值得关注的 **3 项产品/体验更新**，拒绝流水账堆砌。
- 标注影响面与对应竞品版本号或发布日期。

### 2. 量化指标对比
| 维度 | 关注指标 | 验收基准 |
| --- | --- | --- |
| 启动与响应 | 冷启动 / 首字延迟 | \`< 800ms\` |
| 滚动帧率 | 长对话时间线 | 稳定 \`60fps\` |

### 3. 可执行下一步
> 每条结论必须落到具体负责人或可执行动作，避免泛泛而谈。`,
    spaceId: 'space-q4',
  },
  {
    id: 'kn-2',
    kind: 'fact',
    title: '本机 SQLite 存储策略',
    body: '本地会话与任务状态采用 WAL 模式与只读快照，定期巡检控制在 50MB 以内。',
    spaceId: 'space-infra',
  },
  {
    id: 'kn-3',
    kind: 'profile',
    title: '输出语言与语气偏好',
    body: '结论先行、少废话、拒绝防御性套话；中文为主，技术术语保留英文原文。',
    spaceId: null,
  },
];

let demoCandidatesMemory: KnowledgeCandidate[] = [
  {
    id: 'cand-1',
    kind: 'rule',
    proposal: '前端代码修改后自动运行 typecheck、vitest 与 vite build 三项校验并汇报真实结果。',
    status: 'pending',
  },
];

let demoLibraryMemory: LibraryFile[] = [
  {
    id: 'lib-1',
    path: 'contexts/q4-desktop-ux-notes.md',
    name: 'q4-desktop-ux-notes.md',
    size: 18420,
    excerpt: '桌面端信息密度与三栏呼吸感规范：主内容列宽 720–760px，默认隐藏右侧上下文工作台…',
  },
  {
    id: 'lib-2',
    path: 'contexts/ipc-contract-spec.md',
    name: 'ipc-contract-spec.md',
    size: 11290,
    excerpt: '所有桌面端调用统一经由 Zod strictObject 契约校验，支持流式事件合并与取消令牌…',
  },
];

export const workbenchApi = {
  async getThreadTasks(params: {
    assistantId: string;
    filter: ThreadFilter;
    limit?: number;
  }): Promise<PersonalBotThreadTaskItem[]> {
    if (!hasElectronBridge()) {
      const all = demoTasks[params.assistantId] ?? [];
      const filter = params.filter;
      return filter.kind === 'all-readable-spaces'
        ? all
        : all.filter((item) => item.spaceId === filter.spaceId);
    }
    const res = await ipcInvoke<{ items: PersonalBotThreadTaskItem[] }>('personal_bot.thread_tasks', {
      assistantId: params.assistantId,
      filter: params.filter,
      limit: params.limit ?? 50,
    });
    return res.items;
  },

  async listRules(agentId: string): Promise<PersonalBotRule[]> {
    if (!hasElectronBridge()) return demoRulesMemory[agentId] ?? [];
    const res = await ipcInvoke<{ rules: PersonalBotRule[] }>('personal_bot.list_rules', { agentId });
    return res.rules;
  },

  async revokeRule(agentId: string, ruleId: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoRulesMemory[agentId] = (demoRulesMemory[agentId] ?? []).map((r) =>
        r.ruleId === ruleId ? { ...r, revokedAt: new Date().toISOString() } : r,
      );
      return;
    }
    await ipcInvoke('personal_bot.revoke_rule', { agentId, ruleId });
  },

  async listBotRoutines(agentId: string): Promise<PersonalBotRoutine[]> {
    if (!hasElectronBridge()) return demoRoutinesMemory.filter(r => r.agentId === agentId);
    const { routines } = await ipcInvoke<{ routines: Array<{
      routineId: string; enabled: boolean; title: string; scheduleType: string; lastRunAt?: string;
      pausedReason?: string; decision?: { plannedAtUtc: string };
    }> }>('personal_bot.routines', { agentId });
    return routines.map(({ routineId, scheduleType, decision, ...routine }) => ({
      ...routine, id: routineId, agentId, schedule: scheduleType, missedTriggerAt: decision?.plannedAtUtc,
    }));
  },

  async listAllRoutines(): Promise<PersonalBotRoutine[]> {
    if (!hasElectronBridge()) return demoRoutinesMemory;
    const { tasks } = await ipcInvoke<{ tasks: Array<{
      id: string; title?: string; content: string; enabled: boolean; schedule: { type: string };
      last_run_at?: string; next_run_at?: string; personal_bot?: { agentId: string };
    }> }>('autoTasks.list');
    return tasks.map(task => ({
      id: task.id, title: task.title || task.content, schedule: task.schedule.type, enabled: task.enabled,
      lastRunAt: task.last_run_at, nextRunAt: task.next_run_at, agentId: task.personal_bot?.agentId,
    }));
  },

  async createAutoTask(input: {
    title: string;
    content: string;
    scheduleType: string;
    agentId?: string;
    missedPolicy?: 'pause' | 'skip' | 'catch_up';
  }): Promise<void> {
    if (!hasElectronBridge()) {
      demoRoutinesMemory = [
        {
          id: `routine-${Date.now().toString(36)}`,
          title: input.title,
          schedule: input.scheduleType,
          enabled: true,
          status: 'active',
          agentId: input.agentId,
        },
        ...demoRoutinesMemory,
      ];
      return;
    }
    await ipcInvoke('autoTasks.create', {
      title: input.title,
      content: input.content,
      schedule: { type: input.scheduleType },
      enabled: true,
      ...(input.agentId && { personal_bot: { agentId: input.agentId } }),
      ...(input.missedPolicy && { missed_policy: input.missedPolicy }),
    });
  },

  async updateAutoTask(taskId: string, updates: { enabled?: boolean; title?: string }): Promise<void> {
    if (!hasElectronBridge()) {
      demoRoutinesMemory = demoRoutinesMemory.map(r => (r.id === taskId ? { ...r, ...updates } : r));
      return;
    }
    await ipcInvoke('autoTasks.update', { taskId, updates });
  },

  async triggerAutoTask(taskId: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoRoutinesMemory = demoRoutinesMemory.map(r =>
        r.id === taskId ? { ...r, lastRunAt: new Date().toISOString() } : r,
      );
      return;
    }
    await ipcInvoke('autoTasks.triggerNow', { taskId });
  },

  async deleteAutoTask(taskId: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoRoutinesMemory = demoRoutinesMemory.filter(r => r.id !== taskId);
      return;
    }
    await ipcInvoke('autoTasks.delete', { taskId });
  },

  async replayRoutine(routineId: string, plannedAtUtc?: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoRoutinesMemory = demoRoutinesMemory.map(r =>
        r.id === routineId ? { ...r, missedTriggerAt: null, lastRunAt: new Date().toISOString() } : r,
      );
      return;
    }
    await ipcInvoke('personal_bot.replay_routine', {
      routineId,
      ...(plannedAtUtc ? { plannedAtUtc } : {}),
    });
  },

  async getBackgroundCapability(): Promise<BackgroundCapability> {
    if (!hasElectronBridge()) return DEMO_BACKGROUND;
    return ipcInvoke<BackgroundCapability>('personal_bot.background');
  },

  async listDelegationPeers(): Promise<DelegationPeer[]> {
    if (!hasElectronBridge()) return DEMO_PEERS;
    const res = await ipcInvoke<{ peers: DelegationPeer[] }>('personal_bot.delegation_peers');
    return res.peers;
  },

  async getTaskEvidence(taskId: string): Promise<TaskEvidence> {
    if (hasElectronBridge()) return ipcInvoke('cogseed.task.evidence', { taskId });
    return {
      pages: [], snapshots: [],
      publishes: taskId === 'task-demo-1' ? [{ path: 'reports/ai-desktop-ux-benchmark.md', status: 'added' }] : [],
      assets: taskId === 'task-demo-1' ? [{ assetId: 'research-brief', assetVersion: 'v1' }] : [],
    };
  },

  async openEvidenceFile(cid: string, path: string) {
    return ipcInvoke('workspace.openFile', { cid, path });
  },

  async confirmRule(input: ConfirmRuleInput) {
    if (hasElectronBridge()) return ipcInvoke('personal_bot.confirm_rule', { ...input });
    const rules = demoRulesMemory[input.agentId] ?? [];
    demoRulesMemory[input.agentId] = [...rules, { ...input, ruleId: crypto.randomUUID(), confirmedAt: new Date().toISOString() }];
  },

  async delegate(input: DelegationInput) {
    if (hasElectronBridge()) return ipcInvoke('personal_bot.delegate', { ...input });
    for (const [botId, tasks] of Object.entries(demoTasks)) {
      demoTasks[botId] = tasks.map(task => task.id === input.parentTaskId
        ? { ...task, delegation: { peerId: input.peerId, state: 'sent', protocolTaskId: crypto.randomUUID() } }
        : task);
    }
  },

  async listKnowledge(query?: string, spaceId?: string | null): Promise<KnowledgeItem[]> {
    if (!hasElectronBridge()) {
      const q = query?.trim().toLowerCase();
      return demoKnowledgeMemory.filter(item =>
        (!spaceId || item.spaceId === spaceId) &&
        (!q || item.title.toLowerCase().includes(q) || item.body.toLowerCase().includes(q)),
      );
    }
    const res = query?.trim()
      ? await ipcInvoke<{ items: KnowledgeItem[] }>('knowledge.search', { query: query.trim(), ...(spaceId !== undefined && { spaceId }) })
      : await ipcInvoke<{ items: KnowledgeItem[] }>('knowledge.list', { ...(spaceId !== undefined && { spaceId }) });
    return res.items;
  },

  async upsertKnowledge(item: KnowledgeItem): Promise<KnowledgeItem> {
    if (!hasElectronBridge()) {
      const exists = demoKnowledgeMemory.some(x => x.id === item.id);
      demoKnowledgeMemory = exists
        ? demoKnowledgeMemory.map(x => (x.id === item.id ? item : x))
        : [item, ...demoKnowledgeMemory];
      return item;
    }
    const res = await ipcInvoke<{ item: KnowledgeItem }>('knowledge.upsert', { ...item });
    return res.item;
  },

  async deleteKnowledge(id: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoKnowledgeMemory = demoKnowledgeMemory.filter(x => x.id !== id);
      return;
    }
    await ipcInvoke('knowledge.delete', { id });
  },

  async listKnowledgeCandidates(): Promise<KnowledgeCandidate[]> {
    if (!hasElectronBridge()) return demoCandidatesMemory;
    const res = await ipcInvoke<{ candidates: KnowledgeCandidate[] }>('knowledge.candidates.list');
    return res.candidates;
  },

  async resolveKnowledgeCandidate(id: string, decision: 'accept' | 'reject'): Promise<void> {
    if (!hasElectronBridge()) {
      const found = demoCandidatesMemory.find(c => c.id === id);
      demoCandidatesMemory = demoCandidatesMemory.filter(c => c.id !== id);
      if (decision === 'accept' && found) {
        demoKnowledgeMemory = [
          { id: `kn-${Date.now().toString(36)}`, kind: 'rule', title: found.proposal.slice(0, 24), body: found.proposal, spaceId: null },
          ...demoKnowledgeMemory,
        ];
      }
      return;
    }
    await ipcInvoke('knowledge.candidates.resolve', { id, decision });
  },

  async listLibrary(query?: string): Promise<LibraryFile[]> {
    if (!hasElectronBridge()) {
      const q = query?.trim().toLowerCase();
      return q
        ? demoLibraryMemory.filter(f => f.name.toLowerCase().includes(q) || (f.excerpt ?? '').toLowerCase().includes(q))
        : demoLibraryMemory;
    }
    const res = query?.trim()
      ? await ipcInvoke<{ items: LibraryFile[] }>('library.search', { query: query.trim() })
      : await ipcInvoke<{ items: LibraryFile[] }>('library.list');
    return res.items;
  },

  async importLibraryFiles(files: File[]): Promise<LibraryFile[]> {
    if (!hasElectronBridge()) {
      const added: LibraryFile[] = files.map(file => ({
        id: `lib-${crypto.randomUUID().slice(0, 8)}`,
        path: `contexts/${file.name}`,
        name: file.name,
        size: file.size,
      }));
      demoLibraryMemory = [...added, ...demoLibraryMemory];
      return added;
    }
    const res = await (window.cogseed as unknown as {
      importLocalFiles?: (scope: 'contexts' | 'project', files: File[]) => Promise<{ items: LibraryFile[] }>;
    }).importLocalFiles?.('contexts', files);
    return res?.items ?? [];
  },

  async deleteLibraryFile(id: string): Promise<void> {
    if (!hasElectronBridge()) {
      demoLibraryMemory = demoLibraryMemory.filter(f => f.id !== id);
      return;
    }
    await ipcInvoke('library.delete', { id });
  },
};
