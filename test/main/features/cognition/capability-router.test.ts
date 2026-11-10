import { describe, expect, it } from 'vitest';

import { resolveCapabilityDomain } from '../../../../src/main/features/cognition/capability-router';
import { decideCrystallizationGate } from '../../../../src/main/features/cognition/authorization-gate';

describe('cognition/capability-router — 能力域归属', () => {
  it('程序性类型/分类 → skill；陈述性 → ontology；无信号 → unknown', () => {
    expect(resolveCapabilityDomain({ suggestedType: 'template' })).toBe('skill');
    expect(resolveCapabilityDomain({ suggestedType: 'skill_method' })).toBe('skill');
    expect(resolveCapabilityDomain({ contentCategory: 'method' })).toBe('skill');
    expect(resolveCapabilityDomain({ suggestedType: 'cognition' })).toBe('ontology');
    expect(resolveCapabilityDomain({ suggestedType: 'rule' })).toBe('ontology');
    expect(resolveCapabilityDomain({ suggestedType: 'personal' })).toBe('ontology');
    expect(resolveCapabilityDomain({ suggestedType: 'fact' })).toBe('ontology');
    expect(resolveCapabilityDomain({ contentCategory: 'preference' })).toBe('ontology');
    expect(resolveCapabilityDomain({ judgment: '整理材料五步法：第一步分类，第二步合并' })).toBe('skill');
    expect(resolveCapabilityDomain({ judgment: '随便一句' })).toBe('unknown');
  });
});

describe('cognition/authorization-gate — 分级授权', () => {
  it('SKILL 正文恒确认；未知域确认；高风险无证据拒绝；低风险有证据自动', () => {
    expect(decideCrystallizationGate({ domain: 'skill', risk: 'low', hasEvidence: true }).level).toBe('confirm');
    expect(decideCrystallizationGate({ domain: 'unknown', risk: 'low', hasEvidence: true }).level).toBe('confirm');
    expect(decideCrystallizationGate({ domain: 'ontology', risk: 'high', hasEvidence: false }).level).toBe('blocked');
    expect(decideCrystallizationGate({ domain: 'ontology', risk: 'low', hasEvidence: true }).level).toBe('auto');
    expect(decideCrystallizationGate({ domain: 'ontology', risk: 'medium', hasEvidence: true }).level).toBe('confirm');
    expect(decideCrystallizationGate({ domain: 'ontology', risk: 'medium', hasEvidence: false, userInstruction: true }).level).toBe('auto');
  });
});
