import { describe, expect, it, vi } from 'vitest';
import { isKstarCognitionSource } from '../../../src/main/features/cognition/integration-boundary';
vi.mock('../../../src/main/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

describe('KSTAR 进入普通认知的唯一通道', () => {
  it('识别当前与历史来源标记', () => {
    expect(isKstarCognitionSource({ sourceRefs: [{ kind: 'execution', id: 'kse-old' }] })).toBe(true);
    expect(isKstarCognitionSource({ evidenceRefs: [{ id: 'kse-old' }] })).toBe(true);
    expect(isKstarCognitionSource({ learningSignal: { source: 'review' } })).toBe(true);
    expect(isKstarCognitionSource({ sourceRefs: [{ kind: 'conversation', id: 'chat-a' }] })).toBe(false);
  });

  it('没有可回指 episode 时不产候选（沉淀线只搬已成立的复盘）', async () => {
    const { saveKstarCandidateProposals } = await import('../../../src/main/features/kstar/recall-bridge');
    const { precipitateDirectExperienceFromSource, precipitateDirectExperienceAssets } = await import('../../../src/main/features/kstar/direct-experience-assets');
    // 提案缺少 learningProvenance.episodeId → 没有可回指的任务记录，不写候选。
    expect(await saveKstarCandidateProposals('u1', [{ judgment: 'x' }] as never)).toEqual([]);
    const result = await precipitateDirectExperienceFromSource('u1', { id: 'source-a', conversationId: 'cid' }, [{}] as never, {} as never);
    expect(result).toEqual({ createdAssetIds: [], candidateIds: [], mergedIntoIds: [], updateCandidateIds: [], failureIds: [] });
    expect(await precipitateDirectExperienceAssets('u1', { id: 'episode-a' } as never, [{}] as never)).toEqual(result);
  });

  it('直接绕过生产桥写共同候选也被阻止', async () => {
    const { submitCognitionCandidate } = await import('../../../src/main/features/cognition/candidate-submission');
    await expect(submitCognitionCandidate('u1', { proposalTarget: 'skill', sourceRefs: [{ kind: 'execution', id: 'kse-legacy' }] } as never))
      .rejects.toThrow('controlled crystallization admission');
  });
});
