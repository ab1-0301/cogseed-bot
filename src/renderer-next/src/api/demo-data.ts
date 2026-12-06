import type {
  AgentDirectoryItem,
  BackgroundCapability,
  DelegationPeer,
  ModelAuthItem,
  PersonalBotRoutine,
  PersonalBotRule,
  PersonalBotSummary,
  PersonalBotThreadItem,
  PersonalBotThreadTaskItem,
  SkillItem,
  SpaceItem,
} from './types';

export const DEMO_BOTS: PersonalBotSummary[] = [
  {
    agent_id: 'bot-research',
    name: '行业研报助手',
    description: '追踪竞品动态、抓取财报并生成结构化周报',
    color: 'emerald',
    enabled: true,
  },
  {
    agent_id: 'bot-ops',
    name: '本机运维助手',
    description: '日志巡检、自动化备份与定时健康检查',
    color: 'sky',
    enabled: true,
  },
  {
    agent_id: 'bot-writing',
    name: '方案架构助手',
    description: '沉淀技术方案、PRD 审校与会议纪要提炼',
    color: 'violet',
    enabled: true,
  },
];

export const DEMO_SPACES: SpaceItem[] = [
  { space_id: 'space-q4', name: 'Q4 产品规划', description: '季度路线图与竞品调研材料' },
  { space_id: 'space-infra', name: '本机自动化', description: '本地脚本、定时任务与日志巡检' },
];

export const DEMO_MESSAGES_BY_BOT: Record<string, PersonalBotThreadItem[]> = {
  'bot-research': [
    {
      key: 'demo-msg-1',
      kind: 'message',
      timestamp: new Date(Date.now() - 1000 * 60 * 32).toISOString(),
      origin: {
        conversationId: 'conv-demo-1',
        assistantId: 'bot-research',
        spaceId: 'space-q4',
        spaceScope: 'explicit',
        sourceId: 'src-1',
        messageId: 'm-1',
      },
      message: {
        id: 'm-1',
        from: 'user',
        text: '帮我梳理本周 AI Desktop 客户端的 3 个核心交互趋势，重点对比虚拟滚动和内联审批方案。',
      },
    },
    {
      key: 'demo-msg-2',
      kind: 'message',
      timestamp: new Date(Date.now() - 1000 * 60 * 30).toISOString(),
      origin: {
        conversationId: 'conv-demo-1',
        assistantId: 'bot-research',
        spaceId: 'space-q4',
        spaceScope: 'explicit',
        sourceId: 'src-2',
        messageId: 'm-2',
      },
      message: {
        id: 'm-2',
        from: 'bot-research',
        thinking: '已检索 Q4 产品规划空间下的 4 篇参考记录，正在归纳架构对比表格与落地建议…',
        text: `### 本周 AI Desktop 客户端核心交互趋势

1. **单线程融合时间线（Living Thread）**：将普通对话、后台任务卡片与权限审批统一收口在一条虚拟化时间线内，减少跨页跳转。
2. **块级增量流式渲染**：对已闭合的 Markdown 段落与代码块做不可变缓存，仅重渲染末尾活跃块，长输出帧耗时可压到 \`< 6ms\`。
3. **非阻塞内联审批（Inline Approvals）**：把 Bash 命令、外部服务调用、文件删除等敏感操作以内联卡片形式挂载到时间线中，用户按需一键放行。

| 维度 | 传统弹窗/全量重载 | 现代增量架构 |
| --- | --- | --- |
| 长对话滚动 | \`replaceChildren\` 整树重建 | \`@tanstack/react-virtual\` 60fps |
| 流式输出 | 每帧重写整段 \`innerHTML\` | 块级 \`React.memo\` 局部刷新 |
| 焦点与滚动 | 手写 50 行 hack 恢复 | 声明式状态自然保持 |

\`\`\`ts
// 块级增量切分示例
const blocks = parseMarkdownBlocks(streamBuffer);
// 仅最后一个块随 token 变化重渲染
\`\`\`

> 已将完整对比简报同步到 **Q4 产品规划** 空间，可在右侧工作台查看证据与产物。`,
      },
    },
  ],
  'bot-ops': [
    {
      key: 'demo-ops-1',
      kind: 'message',
      timestamp: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
      origin: {
        conversationId: 'conv-demo-ops',
        assistantId: 'bot-ops',
        spaceId: 'space-infra',
        spaceScope: 'explicit',
        sourceId: 'src-ops-1',
      },
      message: {
        id: 'm-ops-1',
        from: 'bot-ops',
        text: '今日 09:00 定时巡检已完成：磁盘可用空间 **412 GB**，本地 SQLite WAL 体积正常，无异常报错日志。',
      },
    },
  ],
};

export const DEMO_TASKS_BY_BOT: Record<string, PersonalBotThreadTaskItem[]> = {
  'bot-research': [
    {
      id: 'task-demo-1',
      title: '生成 AI Desktop 前端体验对比简报',
      status: 'completed',
      presentedState: 'completed',
      cid: 'conv-demo-1',
      spaceId: 'space-q4',
      updatedAt: new Date(Date.now() - 1000 * 60 * 29).toISOString(),
      resultDeliveryState: 'delivered',
      steps: [
        { id: 's1', title: '检索 Q4 产品规划空间文档', status: 'completed' },
        { id: 's2', title: '提炼交互与性能关键指标', status: 'completed' },
        { id: 's3', title: '写入 Markdown 简报产物', status: 'completed' },
      ],
      artifacts: ['reports/ai-desktop-ux-benchmark.md'],
    },
  ],
  'bot-ops': [
    {
      id: 'task-demo-ops-1',
      title: '每日 09:00 本机健康与磁盘巡检',
      status: 'completed',
      presentedState: 'completed',
      cid: 'conv-demo-ops',
      spaceId: 'space-infra',
      updatedAt: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
      resultDeliveryState: 'delivered',
      routineRun: { routineId: 'routine-ops-daily', runKey: '2026-12-04T09:00' },
      steps: [
        { id: 's1', title: '检查磁盘与 SQLite WAL 状态', status: 'completed' },
        { id: 's2', title: '扫描最近 24h 错误日志', status: 'completed' },
      ],
    },
  ],
};

export const DEMO_RULES_BY_BOT: Record<string, PersonalBotRule[]> = {
  'bot-research': [
    {
      ruleId: 'pbrule_demo_1',
      assetId: 'asset-benchmark-template',
      assetVersion: 'v2.1',
      purpose: '所有竞品分析报告必须附带量化性能对比表格与原始出处链接',
      sourceTaskId: 'task-demo-1',
      confirmedAt: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(),
    },
  ],
};

export const DEMO_ROUTINES_BY_BOT: Record<string, PersonalBotRoutine[]> = {
  'bot-research': [
    {
      id: 'routine-weekly-brief',
      title: '每周一 09:30 自动汇总行业竞品周报',
      schedule: '每周一 09:30',
      enabled: true,
      lastRunAt: new Date(Date.now() - 1000 * 60 * 60 * 48).toISOString(),
      nextRunAt: new Date(Date.now() + 1000 * 60 * 60 * 96).toISOString(),
      status: 'active',
      agentId: 'bot-research',
    },
  ],
  'bot-ops': [
    {
      id: 'routine-ops-daily',
      title: '每日 09:00 本机健康与磁盘巡检',
      schedule: '每天 09:00',
      enabled: true,
      lastRunAt: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
      nextRunAt: new Date(Date.now() + 1000 * 60 * 60 * 23).toISOString(),
      status: 'active',
      missedTriggerAt: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(),
      agentId: 'bot-ops',
    },
  ],
};

export const DEMO_BACKGROUND: BackgroundCapability = {
  trayAvailable: true,
  closeToTrayEnabled: true,
  scheduling: true,
  code: 'tray_active',
};

export const DEMO_PEERS: DelegationPeer[] = [
  { agentId: 'peer-codex', displayName: 'Codex Worker', locality: 'local', capabilities: ['code', 'review', 'test'] },
];

export const DEMO_AGENTS: AgentDirectoryItem[] = [
  ...DEMO_BOTS.map((b) => ({
    agent_id: b.agent_id,
    name: b.name,
    description_zh: b.description,
    source: 'custom' as const,
    color: b.color,
    enabled: b.enabled,
  })),
  {
    agent_id: 'agent-translator',
    name: '专业文档翻译官',
    description_zh: '保留术语表与 Markdown 结构的中英日技术文档互译',
    source: 'marketplace',
    color: 'amber',
    enabled: true,
  },
];

export const DEMO_SKILLS: SkillItem[] = [
  { id: 'skill-deep-research', name: '深度研报合成', description: '多源信息交叉验证与引用排版', source: 'builtin', enabled: true },
  { id: 'skill-code-audit', name: '前端架构体检', description: '自动分析包体积、渲染瓶颈与依赖耦合', source: 'custom', enabled: true },
  { id: 'skill-meeting-notes', name: '会议纪要提炼', description: '从转写文本提取行动项与责任人', source: 'builtin', enabled: true },
];

export const DEMO_MODELS: ModelAuthItem[] = [
  { providerId: 'openai', label: 'OpenAI / Codex', enabledModels: ['gpt-5.4', 'o3'] },
  { providerId: 'anthropic', label: 'Anthropic Claude', enabledModels: ['claude-sonnet-4.6', 'claude-opus-4.6'] },
  { providerId: 'google', label: 'Google Gemini', enabledModels: ['gemini-2.5-pro'] },
].map(row => ({
  ...row, authorizationId: row.providerId,
  models: row.enabledModels.map(model => ({ entryId: model, model })),
}));
