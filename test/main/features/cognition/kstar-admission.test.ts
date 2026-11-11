import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/main/features/recall/candidate-service', () => ({
  saveRecallCandidate: vi.fn(async (_userId: string, input: Record<string, unknown>) => ({
    id: 'cand-admitted', status: 'pending_review', suggestedType: input.suggestedType,
  })),
}));

import { submitCognitionCandidate } from '../../../../src/main/features/cognition/candidate-submission';
import { saveRecallCandidate } from '../../../../src/main/features/recall/candidate-service';

function kstarInput(): Record<string, unknown> {
  return {
    judgment: 'KSTAR 复盘得到的可复用教训。',
    summary: '复盘教训',
    suggestedType: 'rule',
    proposalTarget: 'skill',
    suggestedScope: 'general',
    suggestedAction: 'create',
    risk: 'low',
    sourceRefs: [{ kind: 'execution', id: 'kse-episode-1' }],
    evidenceRefs: [{ kind: 'execution', id: 'kse-episode-1' }],
    learningProvenance: { episodeId: 'kse-episode-1', forecastId: 'fc-1' },
  };
}

describe('cognition/candidate-submission — KSTAR 单入口受控准入', () => {
  it('核验通过后注入准入令牌，走统一候选池', async () => {
    const result = await submitCognitionCandidate('u1', kstarInput() as never, {
      kstarAdmission: { episodeExists: true, forecastOrEvidence: true, epochOk: true },
    });
    expect(result.id).toBe('cand-admitted');
    const saved = vi.mocked(saveRecallCandidate).mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(saved.admittedKstarCrystallization).toMatchObject({ episodeId: 'kse-episode-1', forecastId: 'fc-1' });
  });

  it('无准入上下文 / episode 不存在 / 无预测或证据 一律拒绝', async () => {
    await expect(submitCognitionCandidate('u1', kstarInput() as never)).rejects.toThrow('controlled crystallization admission');
    await expect(submitCognitionCandidate('u1', kstarInput() as never, {
      kstarAdmission: { episodeExists: false, forecastOrEvidence: true, epochOk: true },
    })).rejects.toThrow('episode not found');
    await expect(submitCognitionCandidate('u1', kstarInput() as never, {
      kstarAdmission: { episodeExists: true, forecastOrEvidence: false, epochOk: true },
    })).rejects.toThrow('forecast or evidence');
  });
});
