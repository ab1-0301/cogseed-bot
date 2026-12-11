import * as fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  userCognitionDir,
  userOntologyDir,
  userOntologyMdMigrationMarkerFile,
} from '../../../../src/main/paths';
import { createOntologyMd, mutateOntologyMd, readOntologyMd, setOntologyMdStatus } from '../../../../src/main/features/cognition/ontology-md/store';
import { commitOntologyCommand } from '../../../../src/main/features/cognition/ontology/service';
import { shouldPreferOntologyMdForStanding } from '../../../../src/main/features/cognition/ontology-md/standing';
import { queryOntologyMdInventory } from '../../../../src/main/features/cognition/ontology-md/query';
import { createOntologyTools } from '../../../../src/main/model/core-agent/ontology-tools';
import { ensureOntologyMdMigrated, resetOntologyMdMigrationCache } from '../../../../src/main/features/cognition/ontology-md/migrate';

const createdUids: string[] = [];

function makeUid(): string {
  const uid = `u-ontmd-qsync-${randomBytes(4).toString('hex')}`;
  createdUids.push(uid);
  return uid;
}

afterEach(() => {
  while (createdUids.length) {
    const uid = createdUids.pop()!;
    fs.rmSync(userOntologyDir(uid), { recursive: true, force: true });
    fs.rmSync(userCognitionDir(uid), { recursive: true, force: true });
    fs.rmSync(userOntologyMdMigrationMarkerFile(uid), { force: true });
  }
});

describe('Markdown-first Ontology AI query, writeback sync, and scan patches', () => {
  it('routes cognition_ontology_query directly to ONTOLOGY.md with scope & privacy enforcement', async () => {
    const uid = makeUid();
    await createOntologyMd(uid, {
      id: 'personal',
      title: '个人本体',
      description: '个人协作原则与核心实体',
      scope: 'personal',
      access: 'task',
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '回复采用白话中文',
      body: '解释技术细节时优先用白话中文。',
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: '周报附带风险项',
      condition: '整理周报时',
      body: '整理周报时单列未解决风险与阻塞。',
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertEntity',
      name: '核心研发',
      entityType: '人物',
      relations: [{ predicate: '负责', target: '本体架构', targetKind: 'entity', status: '当前', sources: [] }],
      facts: [{ key: '语言偏好', value: '中文', status: '当前', sources: [] }],
    });
    // Re-upserting an existing typed entity must update in place without duplicating the heading.
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertEntity',
      name: '核心研发',
      entityType: '人物',
      summary: '负责本体与运行环改造',
      relations: [{ predicate: '负责', target: '本体架构', targetKind: 'entity', status: '当前', sources: [] }],
      facts: [{ key: '语言偏好', value: '白话中文', status: '当前', sources: [] }],
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertConcept',
      name: '人物',
      description: '参与协作的真实个体',
      boundary: '仅记录已确认身份',
    });
    expect(readOntologyMd(uid, 'personal')!.parsed.entities.filter((e) => e.name === '核心研发')).toHaveLength(1);
    expect(readOntologyMd(uid, 'personal')!.parsed.entities[0].summary).toContain('负责本体与运行环改造');
    await createOntologyMd(uid, {
      id: 'private-notes',
      title: '私有备忘本体',
      scope: 'personal',
      access: 'owner_only',
    });
    await mutateOntologyMd(uid, 'private-notes', {
      kind: 'upsertRule',
      title: '机密备忘',
      condition: '私人备忘时',
      body: '仅本人可见的私人备忘。',
    });

    const [taskTool] = createOntologyTools({ userId: uid });

    // 1. Inventory respects owner_only boundary.
    const invTask = JSON.parse((await taskTool.execute({})).content as string);
    expect(invTask.source).toBe('ontology-md');
    expect(invTask.ontologies.map((o: { id: string }) => o.id)).toEqual(['md:personal']);
    expect(invTask.scopeExcluded.ownerOnly).toBe(1);

    const invOwner = queryOntologyMdInventory(uid, { scope: { allowOwnerOnly: true } });
    expect((invOwner.ontologies as { id: string }[]).map(o => o.id).sort()).toEqual(['md:personal', 'md:private-notes']);

    // 2. Topic query hits on-demand rule & entity while excluding owner_only.
    const topicHit = JSON.parse((await taskTool.execute({ query: '周报' })).content as string);
    expect(topicHit.source).toBe('ontology-md');
    expect(topicHit.emptyResult).toBe(false);
    expect(topicHit.rules.some((r: { title: string }) => r.title === '周报附带风险项')).toBe(true);
    expect(topicHit.scopeExcluded.ownerOnly).toBe(1);

    const secretMiss = JSON.parse((await taskTool.execute({ query: '机密备忘', moduleId: 'md:private-notes' })).content as string);
    expect(secretMiss.emptyResult).toBe(true);
    expect(secretMiss.scopeExcluded.ownerOnly).toBe(1);

    // 3. Record read returns full ONTOLOGY.md or specific rule / entity / concept.
    const fullRead = JSON.parse((await taskTool.execute({ recordId: 'md:personal' })).content as string);
    expect(fullRead.source).toBe('ontology-md');
    expect(fullRead.markdown).toContain('## 规则');
    expect(fullRead.markdown).toContain('> 适用：整理周报时');
    expect(fullRead.markdown).toContain('回复采用白话中文');

    const entityRead = JSON.parse((await taskTool.execute({ recordId: 'md-entity:personal:核心研发' })).content as string);
    expect(entityRead.source).toBe('ontology-md');
    expect(entityRead.kind).toBe('entity');
    expect(entityRead.name).toBe('核心研发');
    expect(entityRead.entityType).toBe('人物');
    expect(entityRead.summary).toContain('负责本体与运行环改造');

    const conceptRead = JSON.parse((await taskTool.execute({ recordId: 'md-concept:personal:人物' })).content as string);
    expect(conceptRead.source).toBe('ontology-md');
    expect(conceptRead.kind).toBe('concept');
    expect(conceptRead.name).toBe('人物');
    expect(conceptRead.boundary).toBe('仅记录已确认身份');
    await setOntologyMdStatus(uid, 'personal', 'archived');
    const archived = JSON.parse((await taskTool.execute({ recordId: 'md:personal' })).content as string);
    expect(archived).toMatchObject({ status: 'blocked', code: 'not_found' });
    expect(archived).not.toHaveProperty('markdown');
  });

  it.each([true, false])('syncs commands only into the migrated projection (%s)', async (migrate) => {
    const uid = makeUid();
    await commitOntologyCommand(uid, {
      commandId: 'cmd-p3-sync-1',
      expectedRevision: 0,
      actions: [{
        intent: 'create',
        recordId: 'mod-personal',
        record: {
          kind: 'module',
          name: '个人本体',
          description: '个人核心本体',
          scope: { kind: 'personal' },
          access: 'task',
        },
        sourceLabel: '测试初始化',
      }],
    });
    if (migrate) {
      await ensureOntologyMdMigrated(uid);
      resetOntologyMdMigrationCache(uid);
    } else {
      await createOntologyMd(uid, { id: 'personal', title: '独立创建的个人本体', access: 'task' });
    }
    const baseline = readOntologyMd(uid, 'personal')!;
    await commitOntologyCommand(uid, {
      commandId: 'cmd-p3-sync-2',
      expectedRevision: 1,
      actions: [{
        intent: 'create',
        recordId: 'rule-approval-sync',
        record: {
          kind: 'rule',
          moduleId: 'mod-personal',
          name: '审批写入测试规则',
          requirement: '确认审批后应同步写入 ONTOLOGY.md。',
          strength: 'required',
          condition: null,
          effect: { kind: 'note' },
          exception: '',
        },
        sourceLabel: '审批确认',
      }],
    });

    const doc = readOntologyMd(uid, 'personal')!;
    if (migrate) {
      expect(doc.parsed.rules.map(rule => rule.title)).toContain('审批写入测试规则');
      expect(doc.parsed.meta).toMatchObject({ version: baseline.parsed.meta.version + 1, access: 'owner_only' });
      expect(shouldPreferOntologyMdForStanding(uid)).toBe(false);
    } else {
      expect(doc.raw).toBe(baseline.raw);
      expect(shouldPreferOntologyMdForStanding(uid)).toBe(true);
    }
  });
});
