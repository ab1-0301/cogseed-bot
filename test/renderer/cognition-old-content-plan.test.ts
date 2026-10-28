/**
 * 旧内容整理方案独立入口：方案是独立记录，候选被拒后仍应在活动列表出现；
 * 同一方案被多条候选引用时只列一行，并显示关联建议数。
 */
import { describe, expect, it } from 'vitest';
import { renderCognition } from './helpers/cognition-renderer';

const PLAN = {
  id: 'ocp-1',
  status: 'ready',
  revision: 1,
  assetIds: ['aa-a', 'aa-b'],
  assets: [
    { id: 'aa-a', title: '报告核对要求', version: '2' },
    { id: 'aa-b', title: '报告结论要求', version: '1' },
  ],
  candidateIds: ['cand-a', 'cand-b'],
  itemCount: 1,
  unresolvedCount: 0,
  pendingCount: 1,
  executedCount: 0,
  updatedAt: '2026-10-28T12:00:00.000Z',
};

describe('旧内容整理方案独立入口', () => {
  it('在活动列表生成一行方案，并保留关联建议数', () => {
    const html = renderCognition({ name: 'activity' }, { oldContentPlans: [PLAN] });
    expect(html).toContain('报告核对要求 / 报告结论要求');
    expect(html).toContain('旧内容整理 · 待处理');
  });

  it('方案详情显示资产、方案项与关联建议', () => {
    const html = renderCognition({ name: 'activity', planId: 'ocp-1' }, { oldContentPlans: [PLAN] });
    expect(html).toContain('旧内容整理方案');
    expect(html).toContain('报告核对要求');
    expect(html).toContain('报告结论要求');
    expect(html).toContain('方案项 1 · 未决 0 · 已处理 0');
    expect(html).toContain('关联建议 2 条');
  });

  it('方案缺失时给出刷新入口，不伪造空方案', () => {
    const html = renderCognition({ name: 'activity', planId: 'ocp-missing' }, { oldContentPlans: [] });
    expect(html).toContain('这条整理方案已处理或不可用。');
  });
});
