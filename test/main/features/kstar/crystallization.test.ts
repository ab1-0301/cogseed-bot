import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  submit: vi.fn(async () => ({ id: 'cand-kstar', status: 'pending_review' })),
  episode: {
    id: 'kse-1', projectionId: 'proj-1', runtimeSessionId: 'mruntime-1', forecastId: 'fc-1',
    evidenceRefs: [{ kind: 'execution', id: 'exec-1' }],
  } as Record<string, unknown> | null,
  snapshots: [{ id: 'fc-1' }] as Array<{ id: string }>,
}));

vi.mock('../../../../src/main/features/cognition/candidate-submission', () => ({
  submitCognitionCandidate: mocks.submit,
}));
vi.mock('../../../../src/main/features/kstar/episode-store', () => ({
  readKstarEpisode: async () => mocks.episode,
}));
vi.mock('../../../../src/main/features/kstar/action-snapshot', () => ({
  listActionSnapshots: async () => mocks.snapshots,
}));

import { crystallizeKstarLesson } from '../../../../src/main/features/kstar/crystallization';

function review(extra: Record<string, unknown> = {}) {
  return {
    id: 'ksr-kse-1', episodeId: 'kse-1', attribution: 'template_gap', expectedResult: '交付周报', actualResult: '只给了提纲',
    deltaR: -1, deltaA: 0, outcome: 'worse_than_expected', confidence: 0.8,
    reviewState: 'confirmed', reviewStatus: 'confirmed',
    evidenceRefs: [{ kind: 'execution', id: 'exec-1' }], ...extra,
  } as never;
}

describe('kstar/crystallization — 唯一受控结晶入口', () => {
  it('带 episode/预测/证据核验上下文进入统一候选管线', async () => {
    mocks.episode = { id: 'kse-1', projectionId: 'proj-1', runtimeSessionId: 'mruntime-1', forecastId: 'fc-1', evidenceRefs: [{ kind: 'execution', id: 'exec-1' }] };
    mocks.snapshots = [{ id: 'fc-1' }];
    const result = await crystallizeKstarLesson('u1', { episodeId: 'kse-1', review: review(), lesson: '周报必须先确认结构再写正文。' });
    expect(result.id).toBe('cand-kstar');
    const [userId, candidate, options] = mocks.submit.mock.calls.at(-1) as unknown as [string, Record<string, unknown>, Record<string, unknown>];
    expect(userId).toBe('u1');
    expect(candidate).toMatchObject({ suggestedType: 'template', proposalTarget: 'skill',
      learningProvenance: { episodeId: 'kse-1', forecastId: 'fc-1' } });
    expect(options).toMatchObject({ kstarAdmission: { episodeExists: true, forecastOrEvidence: true, epochOk: true } });
  });

  it('无投影 / episode 不存在 / 无预测或证据的上下文如实交给准入层', async () => {
    mocks.episode = { id: 'kse-1', runtimeSessionId: 'mruntime-1', evidenceRefs: [] };
    await expect(crystallizeKstarLesson('u1', { episodeId: 'kse-1', review: review(), lesson: 'lesson' })).rejects.toThrow('no projection');

    mocks.episode = null;
    await expect(crystallizeKstarLesson('u1', { episodeId: 'kse-1', review: review(), lesson: 'lesson' })).rejects.toThrow('episode not found');

    mocks.episode = { id: 'kse-1', projectionId: 'proj-1', runtimeSessionId: 'mruntime-1', evidenceRefs: [] };
    mocks.snapshots = [];
    await crystallizeKstarLesson('u1', { episodeId: 'kse-1', review: review({ evidenceRefs: [] }), lesson: 'lesson' });
    const options = mocks.submit.mock.calls.at(-1)?.[2] as Record<string, unknown>;
    expect(options).toMatchObject({ kstarAdmission: { forecastOrEvidence: false } });
  });

  it('旧资产类 lesson 不再生成 cognition 候选', async () => {
    mocks.episode = { id: 'kse-1', projectionId: 'proj-1', runtimeSessionId: 'mruntime-1', forecastId: 'fc-1', evidenceRefs: [{ kind: 'execution', id: 'exec-1' }] };
    await expect(crystallizeKstarLesson('u1', {
      episodeId: 'kse-1', review: review({ attribution: 'rule_gap' }), lesson: 'lesson',
    })).rejects.toMatchObject({ code: 'two_homes_target_retired' });
  });
});
