import { describe, expect, it } from 'vitest';

import { parseKstarForecastEnvelope } from '../../../../../src/main/features/cogseed_runtime/kernel/kstar-forecast';

describe('kernel/kstar-forecast — 可验证预测封套', () => {
  const action = { action: '写周报', expectedTools: ['write_file'], expectedResult: '周报文件落盘', acceptanceSignals: ['文件存在'] };

  it('接受合法封套并补齐默认序列/工具/信号', () => {
    const parsed = parseKstarForecastEnvelope({
      actions: [action],
      knowledge: { refs: [{ kind: 'ontology', id: 'rule-weekly-report', version: '3' }], none: false },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.envelope.actions[0]).toMatchObject({
        sequence: 0, action: '写周报', expectedTools: ['write_file'],
        expectedActors: [], expectedResult: '周报文件落盘', acceptanceSignals: ['文件存在'],
      });
      expect(parsed.envelope.knowledge).toEqual({
        refs: [{ kind: 'ontology', id: 'rule-weekly-report', version: '3' }], none: false,
      });
    }
  });

  it('允许显式声明本轮不需要持久知识', () => {
    const parsed = parseKstarForecastEnvelope({ actions: [action], knowledge: { refs: [], none: true } });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.envelope.knowledge).toEqual({ refs: [], none: true });
  });

  it('拒绝空 actions、越界字段和未知键', () => {
    expect(parseKstarForecastEnvelope({ actions: [], knowledge: { refs: [], none: true } }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: [{ ...action, extra: 1 }], knowledge: { refs: [], none: true } }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: [{ ...action, action: '' }], knowledge: { refs: [], none: true } }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: Array.from({ length: 9 }, () => action), knowledge: { refs: [], none: true } }).ok).toBe(false);
  });

  it('knowledge 必须显式且自洽：要么列出读过的引用，要么 none', () => {
    expect(parseKstarForecastEnvelope({ actions: [action] }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: [action], knowledge: { refs: [], none: false } }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: [action], knowledge: { refs: [{ kind: 'ontology', id: 'r1' }], none: true } }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: [action], knowledge: { refs: [{ kind: 'asset', id: 'a1' }], none: false } }).ok).toBe(false);
  });
});
