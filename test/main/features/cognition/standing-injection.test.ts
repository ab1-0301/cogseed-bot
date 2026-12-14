import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/features/recall/store-events', () => ({ notifyCognitionWrite: vi.fn() }));
vi.mock('../../../../src/main/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const UID = 'standing-injection-user';
let root: string;
let previousRoot: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-standing-injection-'));
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Markdown ontology standing guidance', () => {
  it('injects general task rules, catalogs conditional rules, and excludes other scopes', async () => {
    const { createOntologyMd, mutateOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    const { selectStandingOntologyRecords } = await import('../../../../src/main/features/cognition/ontology/standing-injection');
    await createOntologyMd(UID, { id: 'personal', title: '个人本体', scope: 'personal', access: 'task' });
    await createOntologyMd(UID, {
      id: 'project-b', title: '项目 B', scope: 'project', scopeId: 'proj-b', access: 'task',
    });
    await createOntologyMd(UID, { id: 'private', title: '个人备忘', scope: 'personal', access: 'owner_only' });
    await mutateOntologyMd(UID, 'personal', { kind: 'upsertRule', title: '中文回复', body: '默认使用简体中文回复。' });
    await mutateOntologyMd(UID, 'personal', {
      kind: 'upsertRule', title: '架构规范', condition: '撰写架构文档时', body: '完整规范仅在写架构文档时读取。',
    });
    await mutateOntologyMd(UID, 'project-b', { kind: 'upsertRule', title: '项目 B 规范', body: '仅项目 B 生效。' });
    await mutateOntologyMd(UID, 'private', { kind: 'upsertRule', title: '隐私约束', body: '私人专属指导。' });

    const selection = selectStandingOntologyRecords(UID, { projectId: 'proj-a' });
    expect(selection.items.map((item) => item.recordId)).toEqual(['md-rule:personal:中文回复']);
    expect(selection.promptBlock).toContain('默认使用简体中文回复');
    expect(selection.promptBlock).toContain('md-rule:personal:架构规范');
    expect(selection.promptBlock).not.toContain('完整规范仅在写架构文档时读取');
    expect(selection.promptBlock).not.toContain('私人专属指导');
    expect(selection.promptBlock).not.toContain('项目 B 规范');

    const projectSelection = selectStandingOntologyRecords(UID, { projectId: 'proj-b' });
    expect(projectSelection.items.map((item) => item.recordId)).toContain('md-rule:project-b:项目 B 规范');
  });

  it('applies the record budget and clips long standing guidance', async () => {
    const { createOntologyMd, mutateOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    const { selectStandingOntologyRecords } = await import('../../../../src/main/features/cognition/ontology/standing-injection');
    await createOntologyMd(UID, { id: 'rule-set', title: '规则集', scope: 'personal', access: 'task' });
    for (let i = 0; i < 6; i += 1) {
      await mutateOntologyMd(UID, 'rule-set', {
        kind: 'upsertRule', title: `规则${i}`, body: '要求'.repeat(220),
      });
    }

    const cappedCount = selectStandingOntologyRecords(UID, {}, { maxRecords: 2 });
    expect(cappedCount.items).toHaveLength(2);
    expect(cappedCount.truncated).toBe(true);
    expect(cappedCount.totalEligible).toBe(6);

    const cappedChars = selectStandingOntologyRecords(UID, {}, { maxRecords: 12, maxTotalChars: 500 });
    expect(cappedChars.items).toHaveLength(1);
    expect(cappedChars.items[0].body.length).toBeLessThan(440);
    expect(cappedChars.truncated).toBe(true);
  });

  it('expands the directly related entity and orders it after the subject match', async () => {
    const { createOntologyMd, mutateOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    const { localCalendarDay } = await import('../../../../src/main/features/cognition/ontology/calendar-day');
    const { runOntologyTaskQuery } = await import('../../../../src/main/features/cognition/ontology/task-query');
    await createOntologyMd(UID, { id: 'team', title: '团队协作', scope: 'personal', access: 'task' });
    await mutateOntologyMd(UID, 'team', {
      kind: 'upsertEntity', name: '星云计划',
      relations: [{ predicate: '负责人', target: '林工', targetKind: 'entity', sources: [] }],
    });
    await mutateOntologyMd(UID, 'team', {
      kind: 'upsertEntity', name: '林工',
      relations: [{ predicate: '关联项目', target: '归档终点', targetKind: 'entity', sources: [] }],
      facts: [{ key: '邮箱', value: 'lin@example.test', sources: [] }],
    });
    await mutateOntologyMd(UID, 'team', {
      kind: 'upsertEntity', name: '归档终点',
      facts: [{ key: '截止日期', value: '待定', sources: [] }],
    });

    const result = await runOntologyTaskQuery({ userId: UID, query: '星云计划', at: localCalendarDay() });
    const statements = result.facts.map((fact) => fact.statement);
    expect(statements[0]).toBe('星云计划 · 负责人 · 林工');
    expect(statements).toContain('林工 · 邮箱 · lin@example.test');
    expect(statements).not.toContain('归档终点 · 截止日期 · 待定');
  });
});
