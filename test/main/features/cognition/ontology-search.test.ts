import { describe, expect, it } from 'vitest';
import {
  matchesOntologySearch,
  normalizeOntologySearchText,
  ontologySearchScore,
} from '../../../../src/main/features/cognition/ontology/search-text';
import { stripOntologyModulePrefix } from '../../../../src/main/features/cognition/ontology/record-ref';

const pptRule = [
  'rule-cognition-ppt-visual-design',
  '公开演示PPT须有高设计感',
  '用户要求：面向展示的 PPT 不能只是白底加几行黑字，必须有插画、背景、配图等视觉设计。',
  '为用户制作 PPT 或其他公开展示用的演示材料时',
];

describe('ontology search text', () => {
  it('normalizes width, case and punctuation', () => {
    expect(normalizeOntologySearchText('  ＰＰＴ，设计感！ ')).toBe('ppt 设计感');
  });

  it('matches a multi-word Chinese/ASCII query against the PPT rule', () => {
    expect(matchesOntologySearch(pptRule, '公开演示PPT 设计感')).toBe(true);
  });

  it('matches a Chinese multi-word query against the explanation rule', () => {
    expect(matchesOntologySearch(
      ['解释问题须从最底层概念讲起', '从最底层的问题开始，再给结论'],
      '从最底层概念讲起 解释问题',
    )).toBe(true);
  });

  it('does not match an unrelated query', () => {
    expect(matchesOntologySearch(pptRule, '报销住宿城市封顶')).toBe(false);
  });

  it('keeps exact containment and ASCII queries working', () => {
    expect(ontologySearchScore(pptRule, '公开演示PPT')).toBe(1);
    expect(matchesOntologySearch(pptRule, 'ppt')).toBe(true);
    expect(matchesOntologySearch(pptRule, 'PPT')).toBe(true);
  });

  it('strips a module-scoped citation prefix', () => {
    expect(stripOntologyModulePrefix('mod-personal/rule-cognition-ppt-visual-design'))
      .toBe('rule-cognition-ppt-visual-design');
    expect(stripOntologyModulePrefix('rule-cognition-ppt-visual-design'))
      .toBe('rule-cognition-ppt-visual-design');
  });
});
