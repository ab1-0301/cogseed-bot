import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ doc: null as any, fail: false }));

vi.mock('../../../../src/main/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../../src/main/features/cognition/ontology/service', () => ({
  readOntologyDocument: () => {
    if (store.fail) throw new Error('store unavailable');
    return store.doc;
  },
}));

import {
  renderRulePointerLines,
  selectApplicableRulePointers,
} from '../../../../src/main/features/cognition/ontology/rule-pointers';

const base = {
  version: 1,
  status: 'active',
  access: 'task',
  certainty: 'confirmed',
  createdAt: null,
  updatedAt: '2026-11-18T00:00:00.000Z',
  source: { kind: 'user', label: '用户确认' },
};

const moduleRecord = (id = 'workload-metrics-module', overrides: Record<string, any> = {}) => ({
  ...base, id, kind: 'module', name: '工作量统计', description: '', scope: { kind: 'personal' }, ...overrides,
});

const ruleRecord = (id: string, overrides: Record<string, any> = {}) => ({
  ...base,
  id,
  kind: 'rule',
  moduleId: 'workload-metrics-module',
  name: `规则${id}`,
  requirement: 'RULE_BODY_MARKER',
  strength: 'default',
  condition: null,
  effect: { kind: 'note' },
  exception: '',
  ...overrides,
});

const docOf = (...records: Array<Record<string, any>>) => ({
  ownerId: 'u1',
  revision: 1,
  history: [],
  records: Object.fromEntries(records.map((record) => [record.id, record])),
}) as any;

const WORKLOAD_TEXT = '做工作量统计时工时怎么算';
const WORKLOAD_RULE = {
  name: '工作量统计口径',
  applicableWhen: ['一切工作量与工时统计'],
};

beforeEach(() => {
  store.fail = false;
  store.doc = docOf(moduleRecord(), ruleRecord('workload-rule', WORKLOAD_RULE));
});

describe('selectApplicableRulePointers', () => {
  it('matches a rule by its recorded applicable conditions', () => {
    const selection = selectApplicableRulePointers('u1', WORKLOAD_TEXT);
    expect(selection.complete).toBe(true);
    expect(selection.pointers).toHaveLength(1);
    expect(selection.pointers[0]).toMatchObject({
      recordId: 'workload-rule',
      moduleId: 'workload-metrics-module',
      title: '工作量统计口径',
      match: 'condition',
    });
    expect(selection.pointers[0].score).toBeGreaterThan(0);
    expect(JSON.stringify(selection.pointers)).not.toContain('RULE_BODY_MARKER');
  });

  it('does not match an unrelated question', () => {
    expect(selectApplicableRulePointers('u1', '解释一下空指针异常').pointers).toHaveLength(0);
  });

  it('keeps the condition as the coverage denominator in longer questions', () => {
    const selection = selectApplicableRulePointers(
      'u1',
      '帮我看看做工作量统计时工时怎么算，另外下周的会议安排也确认一下',
    );
    expect(selection.pointers).toHaveLength(1);
  });

  it('lets forbidden conditions win over applicable conditions', () => {
    store.doc = docOf(moduleRecord(), ruleRecord('outline-rule', {
      ...WORKLOAD_RULE,
      applicableWhen: ['工作量统计'],
      forbiddenWhen: ['只要大纲'],
    }));
    expect(selectApplicableRulePointers('u1', '做工作量统计只要大纲').pointers).toHaveLength(0);
  });

  it('falls back to rule name and body when no conditions were recorded', () => {
    store.doc = docOf(moduleRecord(), ruleRecord('name-rule', { name: '工作量统计口径' }));
    const selection = selectApplicableRulePointers('u1', WORKLOAD_TEXT);
    expect(selection.pointers).toHaveLength(1);
    expect(selection.pointers[0].match).toBe('content');
  });

  it('matches a conditionless rule whose body carries the applicability wording', () => {
    store.doc = docOf(moduleRecord(), ruleRecord('body-rule', {
      name: '外部口径',
      requirement: '做工作量统计时，工时按「有效工作小时」计算。该规则适用于此后一切工作量与工时统计。',
    }));
    const selection = selectApplicableRulePointers('u1', WORKLOAD_TEXT);
    expect(selection.pointers).toHaveLength(1);
    expect(selection.pointers[0].match).toBe('content');
  });

  it('does not inject unconditioned rules whose name is unrelated', () => {
    store.doc = docOf(moduleRecord(), ruleRecord('weekly-rule', { name: '周报规则', requirement: '周报发给负责人' }));
    expect(selectApplicableRulePointers('u1', '随便聊聊').pointers).toHaveLength(0);
  });

  it('skips paused and archived rules', () => {
    store.doc = docOf(
      moduleRecord(),
      ruleRecord('paused-rule', { ...WORKLOAD_RULE, status: 'paused' }),
      ruleRecord('archived-rule', { ...WORKLOAD_RULE, status: 'archived' }),
    );
    expect(selectApplicableRulePointers('u1', WORKLOAD_TEXT).pointers).toHaveLength(0);
  });

  it('skips owner-only rules and owner-only modules', () => {
    store.doc = docOf(
      moduleRecord(),
      ruleRecord('private-rule', { ...WORKLOAD_RULE, access: 'owner_only' }),
    );
    expect(selectApplicableRulePointers('u1', WORKLOAD_TEXT).pointers).toHaveLength(0);

    store.doc = docOf(
      moduleRecord('private-module', { access: 'owner_only' }),
      ruleRecord('module-rule', { ...WORKLOAD_RULE, moduleId: 'private-module' }),
    );
    expect(selectApplicableRulePointers('u1', WORKLOAD_TEXT).pointers).toHaveLength(0);
  });

  it('respects project and workspace module visibility', () => {
    store.doc = docOf(
      moduleRecord('project-module', { scope: { kind: 'project', id: 'project-b' } }),
      ruleRecord('project-rule', { ...WORKLOAD_RULE, moduleId: 'project-module' }),
    );
    expect(selectApplicableRulePointers('u1', WORKLOAD_TEXT, { projectId: 'project-a' }).pointers).toHaveLength(0);
    expect(selectApplicableRulePointers('u1', WORKLOAD_TEXT, { projectId: 'project-b' }).pointers).toHaveLength(1);

    store.doc = docOf(
      moduleRecord('workspace-module', { scope: { kind: 'workspace', id: 'ws-2' } }),
      ruleRecord('workspace-rule', { ...WORKLOAD_RULE, moduleId: 'workspace-module' }),
    );
    expect(selectApplicableRulePointers('u1', WORKLOAD_TEXT, { workspaceId: 'ws-1' }).pointers).toHaveLength(0);
    expect(selectApplicableRulePointers('u1', WORKLOAD_TEXT, { workspaceId: 'ws-2' }).pointers).toHaveLength(1);
  });

  it('skips rules with typed task conditions instead of guessing applicability', () => {
    store.doc = docOf(moduleRecord(), ruleRecord('typed-rule', {
      ...WORKLOAD_RULE,
      condition: { kind: 'task', field: 'purpose', equals: 'weekly_report' },
    }));
    expect(selectApplicableRulePointers('u1', WORKLOAD_TEXT).pointers).toHaveLength(0);
  });

  it('caps pointers at three and keeps the rendered block bounded', () => {
    store.doc = docOf(
      moduleRecord(),
      ...Array.from({ length: 6 }, (_, index) => ruleRecord(`rule-${index}`, {
        ...WORKLOAD_RULE,
        name: `工作量统计口径第${index}版${'很长的标题'.repeat(10)}`,
      })),
    );
    const selection = selectApplicableRulePointers('u1', WORKLOAD_TEXT);
    expect(selection.pointers).toHaveLength(3);
    const block = renderRulePointerLines(selection);
    expect(block.length).toBeLessThanOrEqual(900);
    for (const line of block.split('\n')) expect(line.length).toBeLessThanOrEqual(180);
    expect(block).toContain('recordId:');
    expect(block).toContain('applies_when:');
    expect(block).not.toContain('RULE_BODY_MARKER');
  });

  it('marks the selection truncated when the scan cap is reached', () => {
    store.doc = docOf(
      moduleRecord(),
      ...Array.from({ length: 501 }, (_, index) => ruleRecord(`rule-${index}`, WORKLOAD_RULE)),
    );
    const selection = selectApplicableRulePointers('u1', WORKLOAD_TEXT);
    expect(selection.scanned).toBe(500);
    expect(selection.truncated).toBe(true);
    expect(selection.complete).toBe(true);
  });

  it('returns no pointers for empty, greeting, or single-character text', () => {
    for (const text of ['', '你好', '工']) {
      const selection = selectApplicableRulePointers('u1', text);
      expect(selection.pointers).toHaveLength(0);
      expect(selection.complete).toBe(true);
    }
  });

  it('degrades without throwing when the ontology store is unreadable', () => {
    store.fail = true;
    const selection = selectApplicableRulePointers('u1', WORKLOAD_TEXT);
    expect(selection.pointers).toHaveLength(0);
    expect(selection.complete).toBe(false);
  });
});

describe('renderRulePointerLines', () => {
  it('bounds custom budgets without truncating the first line below the cap', () => {
    store.doc = docOf(
      moduleRecord(),
      ...Array.from({ length: 6 }, (_, index) => ruleRecord(`rule-${index}`, WORKLOAD_RULE)),
    );
    const selection = selectApplicableRulePointers('u1', WORKLOAD_TEXT);
    const block = renderRulePointerLines(selection, { maxPointers: 5, maxChars: 120 });
    expect(block.split('\n').length).toBeGreaterThanOrEqual(1);
    expect(block.length).toBeLessThanOrEqual(120);
  });
});
