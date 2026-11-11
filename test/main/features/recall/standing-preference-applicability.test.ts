import { describe, expect, it } from 'vitest';
import { evaluateStandingPreferenceApplicability } from '../../../../src/main/features/recall/standing-preference-applicability';

const asset = (applicableWhen?: string[], forbiddenWhen?: string[]) => ({ applicableWhen, forbiddenWhen });

describe('standing preference applicability', () => {
  it('无条件是始终注入', () => {
    expect(evaluateStandingPreferenceApplicability(asset(), '任意任务')).toBe('always');
  });

  it('命中适用触发词才注入', () => {
    expect(evaluateStandingPreferenceApplicability(asset(['PPT', '演示文稿']), '帮我做一份对外演示的PPT')).toBe('applies');
    expect(evaluateStandingPreferenceApplicability(asset(['PPT', '演示文稿']), '检查空指针')).toBe('not_applicable');
  });

  it('禁用触发词优先', () => {
    expect(evaluateStandingPreferenceApplicability(asset(['PPT'], ['只要大纲']), '给我一份PPT只要大纲')).toBe('forbidden');
  });

  it('只有禁用条件时默认适用', () => {
    expect(evaluateStandingPreferenceApplicability(asset(undefined, ['只要大纲']), '做PPT')).toBe('always');
  });

  it('任务为空且有条件时未知', () => {
    expect(evaluateStandingPreferenceApplicability(asset(['PPT']), '  ')).toBe('unknown');
  });

  it('支持顿号分隔的场景句和显式触发词', () => {
    const a = asset(['用户提问、要求解释概念、教学或讲解类内容', '讲一下', '讲解']);
    expect(evaluateStandingPreferenceApplicability(a, '你跟我讲一下')).toBe('applies');
  });
});
