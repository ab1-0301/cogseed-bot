import { describe, expect, it } from 'vitest';

import { parseKstarForecastEnvelope } from '../../../../../src/main/features/cogseed_runtime/kernel/kstar-forecast';

describe('kernel/kstar-forecast — 可验证预测封套', () => {
  it('接受合法封套并补齐默认序列/工具/信号', () => {
    const parsed = parseKstarForecastEnvelope({
      actions: [{ action: '写周报', expectedTools: ['write_file'], expectedResult: '周报文件落盘', acceptanceSignals: ['文件存在'] }],
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.envelope.actions[0]).toMatchObject({
        sequence: 0, action: '写周报', expectedTools: ['write_file'],
        expectedActors: [], expectedResult: '周报文件落盘', acceptanceSignals: ['文件存在'],
      });
    }
  });

  it('拒绝空 actions、越界字段和未知键', () => {
    expect(parseKstarForecastEnvelope({ actions: [] }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: [{ action: 'x', expectedResult: 'y', extra: 1 }] }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: [{ action: '', expectedResult: 'y' }] }).ok).toBe(false);
    expect(parseKstarForecastEnvelope({ actions: Array.from({ length: 9 }, () => ({ action: 'x', expectedResult: 'y' })) }).ok).toBe(false);
  });
});
