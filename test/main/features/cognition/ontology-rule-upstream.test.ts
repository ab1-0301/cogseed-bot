import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ doc: null as any }));
vi.mock('../../../../src/main/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../../src/main/features/cognition/ontology/service', () => ({
  readOntologyDocument: () => store.doc,
}));
import { selectApplicableRulePointers } from '../../../../src/main/features/cognition/ontology/rule-pointers';
import { matchesOntologySearch } from '../../../../src/main/features/cognition/ontology/search-text';

const base = { version: 1, status: 'active', access: 'task', certainty: 'confirmed',
  createdAt: null, updatedAt: '2026-12-03T00:00:00.000Z', source: { kind: 'user', label: 'synthetic approved' } };
const moduleRecord = { ...base, id: 'personal-rules', kind: 'module', name: '个人规范', description: '', scope: { kind: 'personal' } };
function rule(id: string, fields: Record<string, unknown>) {
  return { ...base, id, kind: 'rule', moduleId: moduleRecord.id, name: id, requirement: 'synthetic body',
    strength: 'required', condition: null, effect: { kind: 'note' }, exception: '', ...fields };
}
function seed(...rules: Array<Record<string, unknown>>) {
  const records = [moduleRecord, ...rules];
  store.doc = { ownerId: 'synthetic-user', revision: 1, history: [], receipts: {},
    records: Object.fromEntries(records.map(record => [record.id, record])) };
}
beforeEach(() => seed());

const workload = ['workload-rule', '工时统计必须如实标注、不补齐、不折算',
  '做工作量统计时，工时没有登记的就写未登记，不得按默认标准工时补齐。'];

describe('upstream bounded rule recall regression', () => {
  it('recalls a substantive headline in a long conversational Chinese request', () => {
    expect(matchesOntologySearch(workload, '算团队工时的时候，有些人那天没填时间，这种怎么处理？')).toBe(true);
    expect(matchesOntologySearch(workload, '今天天气怎么样')).toBe(false);
    expect(matchesOntologySearch(['unrelated', '代码合并前至少一人评审通过', '所有代码需要评审'],
      '算团队工时的时候，有些人那天没填时间，这种怎么处理？')).toBe(false);
  });

  it('recalls multi-clause Chinese without treating descriptive trailing clauses as the topic', () => {
    expect(matchesOntologySearch(workload, '团队工时统计 未填时间 缺失处理')).toBe(true);
    expect(matchesOntologySearch(['reference-skill', '', '为个人汇总任务与工时，并生成每日汇报。'.repeat(8)],
      '团队工时统计 未填时间 缺失处理')).toBe(false);
  });

  it('recalls a long conditionless rule from its headline and filename', () => {
    seed(rule('reimbursement-format', { name: '报销汇总按四条固定排版输出',
      requirement: '做报销汇总时统一按以下四条输出：1）按人分开列，一人一组，不使用合并单元格；2）金额列右对齐并带千分位；3）无票据的项单独列在表格最下方，不计入合计；4）表格最后一行加合计，只统计有票据的金额。' }));
    expect(selectApplicableRulePointers('synthetic-user',
      '这是十二月的报销单，帮我汇总一下： /Users/synthetic/Desktop/工作量统计/场景/数据/报销单_十二月.md')
      .pointers.map(pointer => pointer.recordId)).toEqual(['reimbursement-format']);
  });

  it.each([
    '/Users/synthetic/Desktop/工作量统计/场景/数据/报销单_十二月.md',
    'C:\\Users\\synthetic\\Desktop\\工作量统计\\报销单_十二月.xlsx',
  ])('ignores parent directory terms when selecting a rule: %s', filepath => {
    seed(rule('workload-rule', { name: '工作量统计口径', applicableWhen: ['工作量统计'] }));
    expect(selectApplicableRulePointers('synthetic-user', '请汇总报销单： ' + filepath).pointers).toEqual([]);
  });
});
