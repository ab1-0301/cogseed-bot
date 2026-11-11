export type KnowledgeHome = 'ontology' | 'skill';

export interface KnowledgeInjectionSource {
  id: string;
  label: string;
  surface: 'system_prompt' | 'recall_projection' | 'kstar_projection' | 'reflection_prompt' | 'role_profile';
  home: KnowledgeHome | 'legacy';
  status: 'allowed' | 'legacy';
  /** Files whose forbidden markers must be covered by this entry. */
  modules: readonly string[];
  /** Source-side markers that prove this legacy path still exists. */
  markers: readonly string[];
  /** Migration phase; 'keep' for allowed sources. */
  migration: string;
}

export const KNOWLEDGE_INJECTION_SOURCES: readonly KnowledgeInjectionSource[] = [
  {
    id: 'skills_block',
    label: '技能包正文清单',
    surface: 'system_prompt',
    home: 'skill',
    status: 'allowed',
    modules: ['src/main/model/core-agent/skill-registry.ts'],
    markers: ['## Available skills', 'renderSkillLines'],
    migration: 'keep',
  },
  {
    id: 'recall_standing_preference',
    label: 'recall 长期偏好',
    surface: 'recall_projection',
    home: 'legacy',
    status: 'legacy',
    modules: [
      'src/main/features/recall/context-projection.ts',
      'src/main/features/recall/prompt-injection.ts',
    ],
    markers: ['hasUserAuthorizedStandingPreference', 'listAbilityAssets'],
    migration: '阶段 1 已完成且真实数据已回填：正文/条件读本体规则；兼容资产仅保留 citation 身份；阶段 5 清理',
  },
  {
    id: 'recall_semantic_selection',
    label: 'recall 语义选择',
    surface: 'recall_projection',
    home: 'legacy',
    status: 'legacy',
    modules: ['src/main/features/recall/context-projection.ts', 'src/main/features/recall/prompt-injection.ts'],
    markers: ['applySemanticSelection', 'listAbilityAssets'],
    migration: '阶段 1-2 代码就绪：语义选中资产正文/条件读本体 rule/assertion；选择目录仍用兼容资产',
  },
  {
    id: 'profile_asset_block',
    label: '画像块资产',
    surface: 'system_prompt',
    home: 'legacy',
    status: 'legacy',
    modules: ['src/main/features/recall/profile-block.ts', 'src/main/model/core-agent/runner.ts'],
    markers: ['loadAssetProfileEntriesWithAvailability', 'assetProfileEntries'],
    migration: '阶段 2 已完成：画像读本体 personal assertion，真实断言已存在；无本体事实时回退旧资产',
  },
  {
    id: 'memory_files',
    label: 'USER/MEMORY 旧记忆',
    surface: 'system_prompt',
    home: 'legacy',
    status: 'legacy',
    modules: ['src/main/features/memory.ts', 'src/main/model/core-agent/runner.ts'],
    markers: ['formatForSystemPrompt', 'userProfileFile', 'userMemoryFile'],
    migration: '阶段 2b 已完成：USER/MEMORY 独立条目分别迁入个人/共享断言，真实数据已写标记并停读；未迁移账号仍兼容读取',
  },
  {
    id: 'kstar_projected_assets',
    label: 'KSTAR 任务投影资产',
    surface: 'kstar_projection',
    home: 'legacy',
    status: 'legacy',
    modules: ['src/main/features/kstar/forecast-commit.ts', 'src/main/features/kstar/task-level-precipitation.ts'],
    markers: ['listAbilityAssets', 'projected_assets'],
    migration: '阶段 3 已完成代码路径：KSTAR 投影按本体 rule/assertion 过滤并读本体正文；无本体记录的资产仍回落兼容正文',
  },
  {
    id: 'personal_ontology_role_profile',
    label: '个人本体角色模板画像',
    surface: 'role_profile',
    home: 'legacy',
    status: 'legacy',
    modules: [
      'src/main/features/personal_ontology_contract.ts',
      'src/main/features/spaces.ts',
      'src/main/model/core-agent/runner.ts',
    ],
    markers: ['getRoleProfileForRuntime', 'formatRoleProfileForSystemPrompt', 'loadPoDocSync'],
    migration: '阶段 4 代码就绪：模板为 schema，空字段值来自本体 personal assertion；模板已有值保留',
  },
  {
    id: 'metacognition_reflection',
    label: '元认知自评与学习策略',
    surface: 'reflection_prompt',
    home: 'legacy',
    status: 'legacy',
    modules: ['src/main/features/reflection-orchestrator.ts', 'src/main/features/metacognition.ts'],
    markers: ['metacognition.readContent', 'COMPETENCE.md', 'LEARNING_STRATEGIES.md'],
    migration: '阶段 4 完成：主聊天无自动注入；PPT/bottom-up/开发者角色重复项已移除，其余自我模型/学习策略保留',
  },
];

export const KNOWLEDGE_INJECTION_HOME_WHITELIST: readonly KnowledgeHome[] = ['ontology', 'skill'];
