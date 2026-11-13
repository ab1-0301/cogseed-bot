import { describe, expect, it } from 'vitest';
import { loadCognitionAssets } from './helpers/cognition-renderer';
import { nightlyFormation } from './helpers/nightly-candidate';

const candidate = (id: string, summary: string) => ({ ...nightlyFormation(), id, summary, judgment: summary,
  suggestedType: 'cognition', suggestedScope: 'general', status: 'pending_review',
  capabilities: { countsAsPending: true, needsUserAction: true, canPromote: true, canEdit: true, canReject: true } });

const counts = (overrides: Record<string, number> = {}) => ({ scanned: 0, evaluated: 0, awaiting: 0, skipped: 0, blocked: 0, failed: 0, declined: 0, ...overrides });
const nightlyRun = (items: Array<Record<string, unknown>>, runId = 'run-1') => ({
  runId, trigger: 'manual', startedAt: '2026-11-13T02:00:00.000Z', lastRunAt: '2026-11-13T02:00:00.000Z',
  finishedAt: '2026-11-13T02:05:00.000Z', counts: counts({ scanned: items.length }), items,
});
const ontologyItem = (requirementId: string, title: string, candidateId: string) => ({
  requirementId, title, outcome: 'awaiting_confirmation', reasons: [], at: '2026-11-13T02:01:00.000Z',
  targets: [{ kind: 'ontology', candidateId, status: 'awaiting_confirmation' }],
});

describe('本轮处理结果', () => {
  it('本轮只展示演进收据关联的候选，不按创建时间包含其他建议', () => {
    const loaded = loadCognitionAssets({ candidates: [candidate('in-run', '本轮会议要求'), candidate('other', '其他对话要求')],
      nightly: { lastRun: nightlyRun([ontologyItem('r1', '本轮任务', 'in-run')]), recentRuns: [] } },
    { name: 'activity', activityRunId: 'run-1' });
    const html = loaded.render();
    expect(html).toContain('本轮会议要求');
    expect(html).not.toContain('其他对话要求');
    expect(html).toContain('查看全部建议');
  });
  it('本轮同时按会话候选和巡检发现过滤', () => {
    const loaded = loadCognitionAssets({
      candidates: [candidate('in-run', '本轮会议要求'), candidate('conv-cand', '会话形成的建议'), candidate('other', '其他对话要求')],
      inbox: [
        { id: 'inspection:duplicate:a+b', kind: 'inspection_finding', findingCategory: 'duplicate', title: '本轮重复', assetIds: ['a', 'b'], urgency: 'normal' },
        { id: 'inspection:conflict:c+d', kind: 'inspection_finding', findingCategory: 'conflict', title: '其他冲突', assetIds: ['c', 'd'], urgency: 'normal' },
      ],
      nightly: {
        lastRun: nightlyRun([
          ontologyItem('r1', '本轮任务', 'in-run'),
          { stage: 'conversation', conversationId: 'conv-a', title: '会议讨论', outcome: 'awaiting_confirmation', reasons: [], candidateIds: ['conv-cand'], at: '2026-11-13T02:01:30.000Z' },
          { stage: 'inspection', findingKey: 'duplicate:a+b', title: '两份规则重复', outcome: 'awaiting_confirmation', reasons: [], assetIds: ['a', 'b'], at: '2026-11-13T02:02:30.000Z' },
        ]),
        recentRuns: [],
      },
    }, { name: 'activity', activityRunId: 'run-1' });
    const html = loaded.render();
    expect(html).toContain('本轮会议要求');
    expect(html).toContain('会话形成的建议');
    expect(html).toContain('本轮重复');
    expect(html).not.toContain('其他对话要求');
    expect(html).not.toContain('其他冲突');
  });
  it('空收据和旧轮次失配都不回退到全部建议', () => {
    for (const runId of ['run-1', 'older']) {
      const loaded = loadCognitionAssets({ candidates: [candidate('other', '不属于本轮')],
        nightly: { lastRun: nightlyRun([]), recentRuns: [] } },
      { name: 'activity', activityRunId: runId });
      const html = loaded.render();
      expect(html).not.toContain('不属于本轮');
      expect(html).toContain(runId === 'older' ? '本轮记录暂不可用' : '本轮没有此类建议');
    }
  });
  it('实际路由在选择、切换视图、筛选、翻页与搜索后保留本轮范围', async () => {
    const loaded = loadCognitionAssets({ candidates: [candidate('in-run', '本轮会议要求'), candidate('other', '其他对话要求')],
      nightly: { lastRun: nightlyRun([ontologyItem('r1', '本轮任务', 'in-run')]), recentRuns: [] } },
    { name: 'activity', activityRunId: 'run-1' }, { setTimeout, clearTimeout });
    loaded.render();
    const button = (act: string, id: string) => ({ dataset: { act, id }, disabled: false, getAttribute: () => null });
    for (const [act, id] of [['activity-select', 'candidate:in-run'], ['activity-tab', 'done'], ['activity-tab', 'attention'],
      ['activity-filter', 'add'], ['activity-page-select', '1'], ['activity-clear', '']]) {
      await loaded.ns.activityController.handleClick(button(act, id));
      expect(loaded.store.route.activityRunId).toBe('run-1');
    }
    loaded.ns.activityController.handleInput({ target: { id: 'ca-activity-query', value: '会议', selectionStart: 2 }, isComposing: false });
    await new Promise(resolve => setTimeout(resolve, 220));
    expect(loaded.store.route.activityRunId).toBe('run-1');
    expect(loaded.store.route.activityQuery).toBe('会议');
    expect(loaded.render()).not.toContain('其他对话要求');
  });
  it('运行总控台展示六格计数与逐条明细，阻塞项给出原因', () => {
    const loaded = loadCognitionAssets({
      nightly: {
        settings: { enabled: true, nightlyStart: '02:00', nightlyEnd: '06:00', modelCandidates: [] },
        window: { state: 'completed', withinWindow: false, nextRunAt: '2026-11-14T02:00:00.000Z' },
        runtime: { running: false, total: 2, done: 2, stopRequested: false },
        lastRun: { ...nightlyRun([
          ontologyItem('r1', '本轮会议要求', 'in-run'),
          { requirementId: 'r2', title: '阻塞的任务', outcome: 'blocked', reasons: ['retry_exhausted', 'invalid_ontology_proposal'], targets: [], at: '2026-11-13T02:02:00.000Z' },
        ]), counts: counts({ scanned: 2, evaluated: 0, awaiting: 1, blocked: 1 }) },
        recentRuns: [], modelSelection: { configured: [] }, model: { configured: true },
      },
    }, { name: 'settings' });
    const html = loaded.render();
    for (const text of ['夜间整理', '最近运行', '检查对话', '形成建议', '巡检发现', '待确认', '阻塞', '本轮会议要求', '阻塞的任务', '已达重试上限', '去确认']) expect(html).toContain(text);
  });
  it('关联旧内容需要核对时显示版本，不回显未经当前权限核对的旧片段', () => {
    const related = candidate('in-run', '会议要求');
    (related as any).formationComparison = { relation: 'ambiguous', reason: '相关内容需核对', relatedAssets: [
      { assetId: 'a', version: '2', quote: '不得显示的旧正文一' },
      { assetId: 'b', version: '4', quote: '不得显示的旧正文二' },
    ] };
    const loaded = loadCognitionAssets({ assets: [{ id: 'a', title: '会议规则', status: 'active' }], candidates: [related] },
      { name: 'activity', candidateId: 'in-run' });
    const html = loaded.render();
    for (const text of ['这条建议涉及多条已有内容', '合并由你决定', '会议规则', '判断时使用 v2', '判断时使用 v4', '当前无法核对']) expect(html).toContain(text);
    expect(html).not.toContain('不得显示的旧正文');
    loaded.store.assetsError = 'failed';
    const failed = loaded.render();
    expect(failed).not.toContain('会议规则');
    expect(failed).not.toContain('不得显示的旧正文');
  });
});

it('只把确认缺失的来源显示为缺失，不展示旧摘录或操作入口', () => {
  const ref = { kind: 'conversation', id: 'source-a', title: '讨论', locator: { conversationId: 'chat-a', messageId: 'msg-a' } };
  const key = 'asset:asset-a';
  const loaded = loadCognitionAssets({ reviewEvidence: { [key]: { loaded: true, items: [{ ref, state: 'missing', excerpt: '不应显示旧内容' }] } } }, { name: 'overview' });
  const missing = loaded.ui.cognitionSources([ref], key, { fold: true });
  expect(missing).toContain('来源缺失，等待补充资料');
  expect(missing).not.toContain('不应显示旧内容');
  expect(missing).not.toContain('data-act="open-review-source"');
  const asset = { id: 'asset-a', type: 'cognition', status: 'active', scope: 'general', version: '1',
    activeVersion: '1', title: '检查要求', statement: '保留记录。', evidenceRefs: [ref] };
  loaded.store.assets = [asset];
  expect(loaded.ns.renderLibraryAssetDetail(asset)).toContain('来源缺失，等待补充资料');
  expect(loaded.ns.renderLibraryDialog('sources', asset.id)).toContain('来源缺失，等待补充资料');
  for (const state of ['unavailable', 'read_failed', 'changed']) {
    loaded.store.reviewEvidence[key].items[0].state = state;
    expect(loaded.ui.cognitionSources([ref], key, { fold: true })).not.toContain('来源缺失');
  }
});

it('历史详情的部分完成保留已保存资产，并给出继续处理入口', () => {
  const record = { id: 'capture-partial', conversationId: 'chat-a', conversationTitle: '会议', status: 'review_ready',
    displayStatus: 'partial', displayReason: 'partial_support', candidateIds: ['in-run'],
    candidateOutcomes: [{ ...candidate('in-run', '已保留的建议'), status: 'confirmed' }],
    confirmedAssetReceipts: [{ assetId: 'asset-a', assetType: 'rule', version: '1' }],
    reviewSummary: { total: 1, promoted: 1, pending: 0, rejected: 0 }, createdAt: '2026-10-27T08:00:00Z' };
  const loaded = loadCognitionAssets({ captures: [record], assets: [{ id: 'asset-a', title: '已保存的规则', statement: '需要检查。' }] },
    { name: 'activity', captureId: 'capture-partial' });
  const html = loaded.render();
  for (const text of ['部分完成', '部分建议已保留', '已保存的规则', 'data-act="open-asset"', '前往资产设置继续']) expect(html).toContain(text);
  expect(html).not.toContain('没有发现值得留存的内容');
  expect(html).not.toContain('已完成 · 已保存');
});
