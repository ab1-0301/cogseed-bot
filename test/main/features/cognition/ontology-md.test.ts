import * as fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildOntologyMdGraph,
  createOntologyMd,
  ensureOntologyMdMigrated,
  listOntologiesMd,
  mutateOntologyMd,
  parseOntologyMd,
  readOntologyMd,
  readOntologyMdVersion,
  resetOntologyMdMigrationCache,
  rollbackOntologyMd,
  saveOntologyMd,
  searchOntologiesMd,
  selectStandingOntologyMd,
  setOntologyMdStatus,
  upsertRuleInMarkdown,
} from '../../../../src/main/features/cognition/ontology-md';
import { commitOntologyCommand } from '../../../../src/main/features/cognition/ontology/service';
import { selectStandingOntologyRecords } from '../../../../src/main/features/cognition/ontology/standing-injection';
import { upsertSkillReference } from '../../../../src/main/features/cognition/skill-home';
import { userCognitionDir, userOntologyDir, userOntologyMdMigrationMarkerFile } from '../../../../src/main/paths';

const SAMPLE_MD = `---
id: personal
title: 个人本体
description: 以本人为中心的个人世界模型。
scope: personal
access: task
status: active
version: 1
created_at: 2026-12-10T01:00:00Z
updated_at: 2026-12-10T01:00:00Z
links:
  - target: skill:weekly-report
    relation: 使用技能
---

## 概念与边界

| 概念 | 说明 | 边界提醒 |
|---|---|---|
| 人 | 具体的个人身份 | 角色与职责会变化，但身份不变 |
| 项目 | 具体工程或研究方向 | 负责子模块不等于负责全公司 |

## 实体与关系

### [[示例成员]] \`人\`
负责核心模块开发。
- **负责领域** → [[核心引擎]] · 状态：当前 [S1]
- **关联技能** → [[skill:code-review]] [S2]
- **工作语言** · 中文优先 · 状态：当前 [S1]

## 规则

### 解释问题从底层讲起
向用户解释复杂概念时，从第一性原理逐层推导。 [S1]
> 例外：用户明确只要简短结论

### 评审前先检查依赖
> 适用：修改核心引擎或接口契约时
修改 [[核心引擎]] 时先列出受影响的下游调用方。 [S2]

## 待核对与冲突
- [ ] 确认下季度目标优先级 [S1]

## 来源登记
- **[S1]** 对话确认 · 协作偏好（2026-12-01）
- **[S2]** 审批入账 · 工程规范（2026-12-08）
`;

describe('ontology-md: Markdown-first 本体内核', () => {
  let uid = '';
  let seq = 0;

  beforeEach(() => {
    uid = `test-ont-md-${process.pid}-${++seq}`;
    resetOntologyMdMigrationCache(uid);
  });

  afterEach(() => {
    resetOntologyMdMigrationCache(uid);
    fs.rmSync(userOntologyDir(uid), { recursive: true, force: true });
    fs.rmSync(userCognitionDir(uid), { recursive: true, force: true });
    fs.rmSync(userOntologyMdMigrationMarkerFile(uid), { force: true });
  });

  it('确定性解析 6 大本体章节（T/A/R + 冲突 + 来源 + 图谱边）', () => {
    const parsed = parseOntologyMd(SAMPLE_MD, 'personal');
    expect(parsed.meta.title).toBe('个人本体');
    expect(parsed.meta.links).toEqual([{ target: 'skill:weekly-report', relation: '使用技能' }]);
    expect(parsed.concepts).toHaveLength(2);
    expect(parsed.concepts[0]).toEqual({
      name: '人',
      description: '具体的个人身份',
      boundary: '角色与职责会变化，但身份不变',
    });
    expect(parsed.entities).toHaveLength(1);
    expect(parsed.entities[0].name).toBe('示例成员');
    expect(parsed.entities[0].entityType).toBe('人');
    expect(parsed.entities[0].relations).toEqual([
      { predicate: '负责领域', target: '核心引擎', targetKind: 'entity', status: '当前', sources: ['S1'] },
      { predicate: '关联技能', target: 'code-review', targetKind: 'skill', sources: ['S2'] },
    ]);
    expect(parsed.entities[0].facts).toEqual([
      { key: '工作语言', value: '中文优先', status: '当前', sources: ['S1'] },
    ]);
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.rules[0].unconditional).toBe(true);
    expect(parsed.rules[0].exception).toBe('用户明确只要简短结论');
    expect(parsed.rules[1].unconditional).toBe(false);
    expect(parsed.rules[1].condition).toBe('修改核心引擎或接口契约时');
    expect(parsed.rules[1].links).toEqual(['核心引擎']);
    expect(parsed.openIssues).toEqual([{ text: '确认下季度目标优先级', resolved: false, sources: ['S1'] }]);
    expect(parsed.sources).toHaveLength(2);
    expect(parsed.edges.some((e) => e.source === '示例成员' && e.target === '核心引擎' && e.predicate === '负责领域')).toBe(true);
    expect(parsed.edges.some((e) => e.source === '评审前先检查依赖' && e.target === '核心引擎')).toBe(true);
    expect(parsed.edges.some((e) => e.targetKind === 'skill' && e.target === 'weekly-report')).toBe(true);
  });

  it('修改规则适用条件后自动推导通用与场景调度，并兼容解析旧常驻/按需章节', () => {
    const updated = upsertRuleInMarkdown(SAMPLE_MD, {
      title: '解释问题从底层讲起',
      condition: '解释技术架构问题时',
      body: '向用户解释复杂概念时，从第一性原理逐层推导。',
      exception: '用户明确只要简短结论',
      sources: ['S1'],
    }, 'personal');
    const parsed = parseOntologyMd(updated, 'personal');
    expect(parsed.rules.every((r) => r.unconditional === false)).toBe(true);
    expect(parsed.concepts).toHaveLength(2);
    expect(parsed.entities).toHaveLength(1);
    expect(parsed.sources).toHaveLength(2);

    // Legacy files with ## 常驻规则 and ## 按需规则 remain fully readable
    const legacyParsed = parseOntologyMd(`---\nid: personal\ntitle: 旧档\n---\n\n## 常驻规则\n### 通用规则A\n内容A\n\n## 按需规则\n### 场景规则B\n内容B\n`, 'personal');
    expect(legacyParsed.rules).toHaveLength(2);
    expect(legacyParsed.rules[0].unconditional).toBe(true);
    expect(legacyParsed.rules[1].unconditional).toBe(false);
  });

  it('文件存储支持创建、版本快照、版本冲突保护、结构化变更、检索、图谱与无损回退', async () => {
    const created = await createOntologyMd(uid, {
      id: 'personal',
      title: '个人本体',
      description: '个人世界模型',
      markdown: SAMPLE_MD,
    });
    expect(created.parsed.meta.version).toBe(1);
    expect(created.versions).toHaveLength(1);

    // Optimistic lock rejects stale version
    await expect(saveOntologyMd(uid, 'personal', created.raw, { expectedVersion: 99 })).rejects.toMatchObject({ code: 'version_conflict' });

    // Mutate: clear condition to make rule unconditional + add concept
    const v2 = await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '评审前先检查依赖',
      body: '修改 [[核心引擎]] 时先列出受影响的下游调用方。',
      sources: ['S2'],
    });
    expect(v2.parsed.meta.version).toBe(2);
    expect(v2.parsed.rules.filter((r) => r.unconditional)).toHaveLength(2);
    expect(readOntologyMdVersion(uid, 'personal', 1)).toContain('> 适用：修改核心引擎或接口契约时');

    const v3 = await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertConcept',
      name: '技能',
      description: '可复用的多步执行方法',
      boundary: '正文放在 SKILL.md，本体只存引用',
    });
    expect(v3.parsed.concepts.some((c) => c.name === '技能')).toBe(true);

    // Non-destructive rollback creates v4 with v1 content
    const v4 = await rollbackOntologyMd(uid, 'personal', 1);
    expect(v4.parsed.meta.version).toBe(4);
    expect(v4.parsed.rules.filter((r) => r.unconditional)).toHaveLength(1);

    // Search and derived graph
    const hits = searchOntologiesMd(uid, '核心引擎');
    expect(hits.some((h) => h.section === 'entity' && h.title === '示例成员')).toBe(true);
    const graph = buildOntologyMdGraph(uid, 'personal');
    expect(graph.nodes.some((n) => n.kind === 'entity' && n.label === '示例成员')).toBe(true);
    expect(graph.nodes.some((n) => n.kind === 'skill' && n.label === 'code-review')).toBe(true);
    expect(graph.edges.length).toBeGreaterThanOrEqual(3);

    // Harness L1 loads unconditional rules directly and emits a compact catalog for conditional rules
    const l1 = selectStandingOntologyMd(uid);
    expect(l1.items).toHaveLength(1);
    expect(l1.items[0].title).toBe('解释问题从底层讲起');
    expect(l1.catalog?.map((c) => c.title)).toEqual(['评审前先检查依赖']);
    expect(l1.promptBlock).toContain('解释问题从底层讲起');
    expect(l1.promptBlock).toContain('评审前先检查依赖（适用：修改核心引擎或接口契约时）');

    // Archive hides from default listing and standing injection
    await setOntologyMdStatus(uid, 'personal', 'archived');
    expect(listOntologiesMd(uid)).toHaveLength(0);
    expect(listOntologiesMd(uid, { includeArchived: true })).toHaveLength(1);
    expect(selectStandingOntologyMd(uid).items).toHaveLength(0);
  });

  it('从旧版 JSON 本体无损迁移到 ONTOLOGY.md，跳过系统模块且幂等不覆盖用户编辑', async () => {
    await commitOntologyCommand(uid, {
      commandId: 'cmd-seed-legacy',
      expectedRevision: 0,
      actions: [
        {
          intent: 'create',
          recordId: 'mod-personal',
          sourceLabel: '测试初始创建',
          record: {
            kind: 'module',
            name: '个人本体',
            description: '测试用个人本体',
            scope: { kind: 'personal' },
            access: 'task',
          },
        },
        {
          intent: 'create',
          recordId: 'def-person',
          sourceLabel: '测试初始创建',
          record: {
            kind: 'definition',
            moduleId: 'mod-personal',
            name: '人物',
            description: '真实人物身份',
            definitionKind: 'type',
            subjectTypes: [],
            objectTypes: [],
            valueType: 'entity',
            cardinality: 'one',
            cardinalityAnchor: 'subject',
          },
        },
        {
          intent: 'create',
          recordId: 'def-focus',
          sourceLabel: '测试初始创建',
          record: {
            kind: 'definition',
            moduleId: 'mod-personal',
            name: '主攻方向',
            description: '当前研究方向',
            definitionKind: 'attribute',
            subjectTypes: ['def-person'],
            objectTypes: [],
            valueType: 'text',
            cardinality: 'one',
            cardinalityAnchor: 'subject',
          },
        },
        {
          intent: 'create',
          recordId: 'ent-owner',
          sourceLabel: '测试初始创建',
          record: {
            kind: 'entity',
            moduleId: 'mod-personal',
            typeId: 'def-person',
            name: '开发者本人',
            description: '模块负责人',
            aliases: [],
            identityStatus: 'confirmed',
          },
        },
        {
          intent: 'create',
          recordId: 'assert-focus',
          sourceLabel: '测试初始创建',
          record: {
            kind: 'assertion',
            moduleId: 'mod-personal',
            subjectId: 'ent-owner',
            definitionId: 'def-focus',
            object: { kind: 'literal', valueType: 'text', value: '记忆体系' },
            validity: { from: '2026-11-01', until: null, precision: 'day', timezone: 'UTC' },
          },
        },
        {
          intent: 'create',
          recordId: 'rule-standing',
          sourceLabel: '审批确认',
          record: {
            kind: 'rule',
            moduleId: 'mod-personal',
            name: '输出保持白话简洁',
            requirement: '说明结论时优先使用直白中文。',
            strength: 'required',
            condition: null,
            effect: { kind: 'note' },
            exception: '要求逐字输出日志时除外',
          },
        },
        {
          intent: 'create',
          recordId: 'rule-ondemand',
          sourceLabel: '审批确认',
          record: {
            kind: 'rule',
            moduleId: 'mod-personal',
            name: '仅对可复用任务记账',
            requirement: '随口问答不进入任务复盘链路。',
            strength: 'default',
            condition: null,
            effect: { kind: 'note' },
            exception: '',
          },
        },
      ],
    });
    // System skill module should never be migrated into user ontology directory
    await upsertSkillReference(uid, { skillId: 'demo-skill', description: '示例技能' });

    const first = await ensureOntologyMdMigrated(uid);
    expect(first.skipped).toBe(false);
    expect(first.migratedIds).toEqual(['personal']);

    const migrated = readOntologyMd(uid, 'personal');
    expect(migrated).not.toBeNull();
    expect(migrated!.parsed.concepts.map((c) => c.name)).toEqual(['人物', '主攻方向']);
    expect(migrated!.parsed.entities[0].name).toBe('开发者本人');
    expect(migrated!.parsed.entities[0].facts[0].value).toContain('记忆体系');
    expect(migrated!.parsed.rules.filter((r) => r.unconditional).map((r) => r.title)).toEqual(['输出保持白话简洁']);
    expect(migrated!.parsed.rules.find((r) => r.title === '输出保持白话简洁')?.exception).toBe('要求逐字输出日志时除外');
    expect(migrated!.parsed.rules.filter((r) => !r.unconditional).map((r) => r.title)).toEqual(['仅对可复用任务记账']);
    expect(migrated!.parsed.sources.length).toBeGreaterThanOrEqual(2);

    expect(migrated!.parsed.meta.access).toBe('owner_only');
    expect(selectStandingOntologyRecords(uid).items).toEqual([]);

    // Idempotent second call does not overwrite user edits
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '用户手工新加的通用规则',
      body: '永远保留用户真实编辑。',
    });
    resetOntologyMdMigrationCache(uid);
    const second = await ensureOntologyMdMigrated(uid);
    expect(second.skipped).toBe(true);
    expect(readOntologyMd(uid, 'personal')!.parsed.rules.map((r) => r.title)).toContain('用户手工新加的通用规则');

    await mutateOntologyMd(uid, 'personal', { kind: 'updateMeta', access: 'task' });
    const standing = selectStandingOntologyRecords(uid);
    expect(standing.items.map(item => item.title).sort()).toEqual(['用户手工新加的通用规则', '输出保持白话简洁'].sort());
  });
});
