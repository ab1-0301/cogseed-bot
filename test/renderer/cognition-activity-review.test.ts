import { describe, expect, it, vi } from 'vitest';
import { loadCognitionAssets } from './helpers/cognition-renderer';

const pendingReview = (extra: Record<string, unknown> = {}) => ({
  reviewId: 'ksr-kse-a',
  episodeId: 'kse-a',
  requirementId: 'ksreq-a',
  conversationId: 'gconv-a',
  title: '核对夜间运行链路',
  goal: '核对夜间运行链路并给出结论',
  outcome: 'worse_than_expected',
  attribution: 'rule_gap',
  confidence: 0.8,
  inferenceMethod: 'model',
  needsConfirmation: false,
  expectedResult: '给出完整链路',
  actualResult: '漏了复盘确认',
  reason: '遗漏了复盘确认这一步。',
  lesson: '先确认复盘状态再看演进。',
  createdAt: '2026-11-17T00:00:00.000Z',
  updatedAt: '2026-11-17T01:00:00.000Z',
  ...extra,
});

const button = (act: string, id = '') => ({
  dataset: { act, id },
  disabled: false,
  getAttribute: () => null,
  setAttribute: vi.fn(),
  removeAttribute: vi.fn(),
});

describe('审批页未确认复盘', () => {
  it('lists pending reviews in the attention view with a review filter', () => {
    const loaded = loadCognitionAssets({ reviews: [pendingReview()] }, { name: 'activity' });
    const html = loaded.render();
    expect(html).toContain('核对夜间运行链路');
    expect(html).toContain('先确认复盘状态再看演进。');
    expect(html).toContain('复盘待确认');
    expect(html).toContain('复盘 1');
    expect(html).toContain('需要关注 1');
  });

  it('shows the inferred note and confirms through the review channel', async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    const loaded = loadCognitionAssets({ reviews: [pendingReview()] }, { name: 'activity', reviewId: 'ksr-kse-a' }, {
      cogseed: { invoke },
    });
    const html = loaded.render();
    expect(html).toContain('这是 AI 推断的复盘，尚未经你确认。');
    expect(html).toContain('data-act="activity-review-confirm"');
    expect(html).toContain('data-act="activity-review-correct"');

    await loaded.ns.activityController.handleClick(button('activity-review-confirm', 'kse-a'));
    expect(invoke).toHaveBeenCalledWith('kstar.review.confirm', { episodeId: 'kse-a', verdict: 'met' });
    expect(loaded.store.reviews).toHaveLength(0);
  });

  it('asks for a reason when the user marks the review as not met', async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    const loaded = loadCognitionAssets({ reviews: [pendingReview()] }, { name: 'activity', reviewId: 'ksr-kse-a' }, {
      cogseed: { invoke },
    });
    loaded.render();
    loaded.ns.promptUser = vi.fn(async () => '复盘结论不准确');
    await loaded.ns.activityController.handleClick(button('activity-review-correct', 'kse-a'));
    expect(invoke).toHaveBeenCalledWith('kstar.review.confirm', {
      episodeId: 'kse-a', verdict: 'not_met', reason: '复盘结论不准确',
    });
    expect(loaded.store.reviews).toHaveLength(0);
  });

  it('keeps the row and reports failure when confirmation is not saved', async () => {
    const invoke = vi.fn(async () => ({ ok: false, error: 'save failed' }));
    const loaded = loadCognitionAssets({ reviews: [pendingReview()] }, { name: 'activity', reviewId: 'ksr-kse-a' }, {
      cogseed: { invoke },
    });
    loaded.render();
    const alertUser = vi.fn(async () => undefined);
    loaded.ns.alertUser = alertUser;
    await loaded.ns.activityController.handleClick(button('activity-review-confirm', 'kse-a'));
    expect(alertUser).toHaveBeenCalled();
    expect(loaded.store.reviews).toHaveLength(1);
  });

  it('surfaces a failed review read instead of pretending the queue is empty', () => {
    const loaded = loadCognitionAssets({ reviews: [], reviewsError: 'load_failed' }, { name: 'activity' });
    const html = loaded.render();
    expect(html).toContain('清单没能读取');
    expect(html).toContain('待核对');
  });

  it('batch rejects every pending review after confirmation', async () => {
    const invoke = vi.fn(async () => ({ ok: true, skipped: 2, failed: [] }));
    const loaded = loadCognitionAssets({
      reviews: [pendingReview(), pendingReview({ reviewId: 'ksr-kse-b', episodeId: 'kse-b' })],
    }, { name: 'activity' }, { cogseed: { invoke } });
    expect(loaded.render()).toContain('data-act="activity-review-skip-all"');
    loaded.ns.confirmUser = vi.fn(async () => true);
    await loaded.ns.activityController.handleClick(button('activity-review-skip-all'));
    expect(invoke).toHaveBeenCalledWith('kstar.review.pending.skip', { episodeIds: ['kse-a', 'kse-b'] });
    expect(loaded.store.reviews).toHaveLength(0);
  });

  it('keeps failed rows after a partial batch reject', async () => {
    const invoke = vi.fn(async () => ({
      ok: true, skipped: 1, failed: [{ episodeId: 'kse-b', error: 'not_pending' }],
    }));
    const loaded = loadCognitionAssets({
      reviews: [pendingReview(), pendingReview({ reviewId: 'ksr-kse-b', episodeId: 'kse-b' })],
    }, { name: 'activity' }, { cogseed: { invoke } });
    loaded.render();
    loaded.ns.confirmUser = vi.fn(async () => true);
    await loaded.ns.activityController.handleClick(button('activity-review-skip-all'));
    expect(loaded.store.reviews.map((row: { episodeId: string }) => row.episodeId)).toEqual(['kse-b']);
  });

  it('does not batch reject when the user cancels', async () => {
    const invoke = vi.fn(async () => ({ ok: true, skipped: 1, failed: [] }));
    const loaded = loadCognitionAssets({ reviews: [pendingReview()] }, { name: 'activity' }, { cogseed: { invoke } });
    loaded.render();
    loaded.ns.confirmUser = vi.fn(async () => false);
    await loaded.ns.activityController.handleClick(button('activity-review-skip-all'));
    expect(invoke).not.toHaveBeenCalled();
    expect(loaded.store.reviews).toHaveLength(1);
  });
});
