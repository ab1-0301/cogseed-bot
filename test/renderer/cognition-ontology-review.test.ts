import { describe, expect, it, vi } from 'vitest';
import { loadCognitionAssets } from './helpers/cognition-renderer';

const before = { id: 'definition-synthetic', kind: 'definition', name: '检查周期', version: 1, description: '',
  definitionKind: 'attribute', subjectTypes: ['type-synthetic'], objectTypes: [], valueType: 'text', cardinality: 'one',
  cardinalityAnchor: 'subject', status: 'active', access: 'task', source: { label: '合成检查规范' } };
const after = { ...before, version: 2, description: '记录设备检查的周期，按维护计划填写。' };
const plan = { schemaVersion: 1, reason: '为 definition-synthetic 补充说明。', evidence: ['stored-version'], refs: [], blockedReasons: [],
  previewChanges: [{ before, after, intent: 'update', box: 'T' }], actions: [] };
const candidate = { id: 'ontology-review-synthetic', origin: 'stock_organization', proposalTarget: 'ontology', status: 'pending_review',
  summary: before.name, judgment: '补充检查周期的说明，不改变取值和权限。', suggestedType: 'cognition', suggestedAction: 'create', suggestedScope: 'general',
  stockOrganizationProvenance: { jobId: 'synthetic-job', checkedAt: '2026-01-01T00:00:00Z' }, ontologyFormation: plan,
  sourceRefs: [], evidenceRefs: [], capabilities: { countsAsPending: true, canPromote: true, canEdit: true, canReject: true } };
function setup(patch = {}) {
  return loadCognitionAssets({ candidates: [{ ...candidate, ...patch }], ontologySnapshot: { records: { [before.id]: before, 'type-synthetic': { name: '设备' } } } }, { name: 'activity' });
}
const action = (act: string) => ({ dataset: { act, id: candidate.id }, getAttribute: () => null });

describe('独立本体建议的阅读与编辑', () => {
  it('以拟保存内容开头，不用说明文字或认知空表单代替结果', () => {
    const html = setup().render();
    const body = html.slice(html.indexOf('class="ca-activity-detail-body ca-detail-body"'));
    expect(body.indexOf(after.description)).toBeLessThan(body.indexOf('整理依据'));
    expect(body).toContain('修改前'); expect(body).toContain('未记录');
    expect(body).toContain('原 v1 → 新 v2'); expect(body).toContain('设备');
    expect(body).toContain('为 检查周期 补充说明。'); expect(body).toContain('保存的本体版本');
    for (const absent of ['data-f=', '用途', '适用条件', '完整变更说明', 'stored-version', before.id, '普通候选', '建议新增']) expect(body).not.toContain(absent);
    expect(html).toContain('本体记录 · 建议更新');
    const footer = body.slice(body.indexOf('<footer'));
    for (const label of ['确认保存', '修改要求', '稍后处理', '拒绝']) expect(footer).toContain(label);
    expect(footer).not.toContain('保存修改并校验'); expect(footer).not.toContain('下一项');
  });
  it('缺预览不能确认，不伪造正文，保留稍后和拒绝', () => {
    const html = setup({ ontologyFormation: { ...plan, previewChanges: [] } }).render();
    expect(html).toContain('未读到拟保存内容');
    expect(html).toMatch(/disabled[^>]*data-act="cand-adopt-with-form"/);
    expect(html).toContain('data-act="activity-defer"'); expect(html).toContain('data-act="cand-decide"');
  });
  it('修改是显式状态，取消遵循草稿保护且不调用保存', async () => {
    const loaded = setup(); loaded.render();
    loaded.ns.api.call = vi.fn();
    await loaded.ns.activityController.handleClick(action('activity-edit'));
    let html = loaded.render(); expect(html).toContain('data-f="judgment"');
    expect(html).toContain('不会作为本体正文保存'); expect(html).not.toContain('data-act="cand-adopt-with-form"');
    const card = { dataset: { candId: candidate.id, candType: 'cognition' } };
    loaded.ns.activityController.handleInput({ target: { dataset: { f: 'judgment' }, value: '保留周期，不补充示例。', closest: () => card } });
    loaded.ns.confirmUser = vi.fn(async () => false);
    await loaded.ns.activityController.handleClick(action('activity-edit-cancel'));
    expect(loaded.render()).toContain('保留周期，不补充示例。');
    loaded.ns.confirmUser = vi.fn(async () => true);
    await loaded.ns.activityController.handleClick(action('activity-edit-cancel'));
    expect(loaded.render()).not.toContain('data-f="judgment"'); expect(loaded.ns.api.call).not.toHaveBeenCalled();
  });
  it('重命名显示新旧标题，编辑期间收到终态更新时移除编辑出口', async () => {
    const loaded = setup({ ontologyFormation: { ...plan, previewChanges: [{ before, after: { ...after, name: '维护检查周期' }, intent: 'update' }] } });
    expect(loaded.render()).toContain('维护检查周期');
    await loaded.ns.activityController.handleClick(action('activity-edit'));
    loaded.store.candidates[0].status = 'integrated'; loaded.store.route.activityView = 'done';
    const html = loaded.render(); expect(html).not.toContain('data-f=');
    expect(html).not.toContain('data-act="activity-save-draft"'); expect(html).toContain('维护检查周期');
  });
  it('拒绝记录显示原提议内容，不把终态当作保存成功', () => {
    const loaded = setup({ status: 'rejected', capabilities: { isTerminal: true } }); loaded.store.route.activityView = 'done';
    const html = loaded.render(); expect(html).toContain('拟保存内容'); expect(html).toContain(after.description);
    expect(html).not.toContain('本次保存内容'); expect(html).not.toContain('确认后保存所列本体变化');
  });
  it('改要求后的旧方案保持阻断，重核入口说明费用，终态只读', () => {
    const blocked = setup({ ontologyFormation: { ...plan, blockedReasons: ['candidate_edited_requires_ontology_review'] } }).render();
    expect(blocked).toContain('修改要求尚未应用'); expect(blocked).toContain('会调用模型');
    expect(blocked).toContain('按要求生成建议'); expect(blocked).toMatch(/disabled[^>]*data-act="cand-adopt-with-form"/);
    const done = setup({ status: 'integrated', capabilities: { isTerminal: true } }); done.store.route.activityView = 'done';
    const html = done.render(); expect(html).toContain(after.description); expect(html).toContain('本次保存内容');
    expect(html).not.toContain('data-act="activity-edit"'); expect(html).not.toContain('data-act="formation-recheck"');
  });
});
