import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const buttonSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/ui-button.js'), 'utf8');
const formSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/ui-form.js'), 'utf8');
const cardSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/ui-card.js'), 'utf8');
const statusSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/ui-status.js'), 'utf8');
const iconSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/icons.js'), 'utf8');
const structureSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/ui-structure.js'), 'utf8');
const segmentedSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/ui-segmented-control.js'), 'utf8');
const emptySource = readFileSync(resolve(__dirname, '../../src/renderer/modules/ui-empty.js'), 'utf8');
const source = readFileSync(resolve(__dirname, '../../src/renderer/modules/cognition-assets/settings.js'), 'utf8');

const baseSettings = () => ({ enabled: true, nightlyStart: '02:00', nightlyEnd: '06:00', modelCandidates: [] as Array<{ provider: string; model: string }> });
const nightlyStore = (settings = baseSettings(), overrides: Record<string, unknown> = {}) => ({
  settings,
  window: { state: 'scheduled', withinWindow: false, nextRunAt: '2026-11-14T02:00:00.000Z' },
  runtime: { running: false, total: 0, done: 0, stopRequested: false },
  lastRun: null, recentRuns: [], modelSelection: null, model: { configured: true },
  ...overrides,
});

function setup(settings = baseSettings()) {
  const confirmUser = vi.fn().mockResolvedValue(true);
  const updateNightlySettings = vi.fn().mockResolvedValue(undefined);
  const NS: any = {
    T: (_key: string, fallback: string, args: Record<string, string> = {}) => fallback.replace(/\{([^}]+)\}/g, (_match, key) => args[key] ?? `{${key}}`),
    store: { nightly: nightlyStore(settings), nightlyError: '' },
    confirmUser, alertUser: vi.fn(), notify: vi.fn(), toast: vi.fn(),
    actions: { updateNightlySettings, loadNightlyRun: vi.fn() },
    esc: (value: unknown) => String(value ?? ''),
  };
  const window = { CogAssets: NS };
  runInNewContext(iconSource, { window });
  runInNewContext(buttonSource, { window });
  runInNewContext(cardSource, { window });
  runInNewContext(statusSource, { window });
  runInNewContext(formSource, { window });
  runInNewContext(structureSource, { window });
  runInNewContext(segmentedSource, { window });
  runInNewContext(emptySource, { window });
  runInNewContext(source, { window });
  return { NS, policy: NS.assetSettings, confirmUser, updateNightlySettings };
}

const viewsSource = readFileSync(resolve(__dirname, '../../src/renderer/modules/cognition-assets/views.js'), 'utf8');
let lastSettingsNS: any = null;
function settingsHtml(patch: Record<string, unknown> = {}) {
  const { NS } = setup();
  Object.assign(NS.store, patch);
  NS.esc = (value: unknown) => String(value ?? '');
  NS.fmtDate = NS.esc;
  const window = {
    CogAssets: NS,
    uiSelect: (options: any) => `<select id="${options.id}"${options.disabled ? ' disabled' : ''}>${(options.options || []).map((item: any) => `<option value='${item.value}'>${item.label}</option>`).join('')}</select>`,
    uiButton: (options: any) => `<button data-act="${options.attrs?.['data-act'] || ''}"${options.className ? ` class="${options.className}"` : ''}${options.disabled ? ' disabled' : ''}>${options.label}</button>`,
    uiSwitch: (options: any) => `<button role="switch" aria-checked="${options.checked}" data-act="${options.attrs?.['data-act']}"${options.disabled ? ' disabled' : ''}></button>`,
    uiAccordion: (options: any) => options.items.map((item: any) => `<details${item.open ? ' open' : ''}>${item.title}${item.statusHtml || ''}${item.bodyHtml}</details>`).join(''),
    uiSegmentedControl: (options: any) => `<div role="group">${options.items.map((item: any) => `<button data-act="${item.attrs?.['data-act']}" data-filter="${item.value}">${item.label}</button>`).join('')}</div>`,
    uiCard: (options: any) => `<section class="${options.className || ''}"${options.attrs?.id ? ` id="${options.attrs.id}"` : ''}>${options.bodyHtml || ''}</section>`,
    uiStatusPill: (options: any) => `<span role="status">${options.label}</span>`,
    uiProgressBar: (options: any) => `<div role="progressbar" aria-label="${options.ariaLabel}" aria-valuenow="${options.value}" aria-valuemax="${options.max}"></div>`,
    uiEmptyState: (options: any) => `<section class="ui-empty-state"><h3>${options.title}</h3><p>${options.hint || ''}</p></section>`,
  };
  runInNewContext(iconSource, { window });
  runInNewContext(buttonSource, { window });
  runInNewContext(cardSource, { window });
  runInNewContext(statusSource, { window });
  runInNewContext(formSource, { window });
  runInNewContext(source, { window });
  runInNewContext(viewsSource.replace('NS.render = render;', 'NS.__settingsView = viewOrganizeSettingsPage; NS.render = render;'), { window });
  lastSettingsNS = NS;
  return NS.__settingsView();
}

const counts = (o: Record<string, number> = {}) => ({
  scanned: 0, evaluated: 0, awaiting: 0, skipped: 0, blocked: 0, failed: 0, declined: 0,
  conversations: 0, candidates: 0, inspected: 0, findings: 0, pendingBefore: 0, superseded: 0, ...o,
});
const runWith = (items: Array<Record<string, unknown>>, c = counts()) => ({
  runId: 'run-1', trigger: 'manual', startedAt: '2026-11-13T02:00:00.000Z', lastRunAt: '2026-11-13T02:00:00.000Z',
  finishedAt: '2026-11-13T02:05:00.000Z', counts: c, items,
});

describe('运行总控台只承接 KSTAR 夜间子链', () => {
  it('三张卡顺序为夜间演进、最近运行、运行设置，窗口与模型常驻可见', () => {
    const html = settingsHtml();
    const organize = html.indexOf('id="ca-settings-organize"');
    const recent = html.indexOf('id="ca-settings-recent-run"');
    const run = html.indexOf('id="ca-settings-run"');
    expect(organize).toBeGreaterThan(-1);
    expect(recent).toBeGreaterThan(organize);
    expect(run).toBeGreaterThan(recent);
    const discovery = html.slice(organize, recent);
    expect(discovery).toContain('data-act="nightly-toggle"');
    expect(discovery).toContain('data-act="nightly-run-now"');
    expect(discovery).toContain('下次自动运行');
    expect(discovery).toContain('夜间整理');
    expect(discovery).toContain('查看近期会话');
    expect(html).not.toContain('data-act="auto-approval-toggle"');
    expect(html).not.toContain('data-act="nightly-scan-now"');
    const runPanel = html.slice(run);
    expect(runPanel).toContain('data-window-field="start"');
    expect(runPanel).toContain('data-window-field="end"');
    expect(runPanel).toContain('模型顺序');
    expect(runPanel).toContain('data-act="nightly-model-add"');
  });
  it('运行中显示进度与停止，立即运行禁用；关闭自动运行仍可手动', () => {
    const running = settingsHtml({ nightly: nightlyStore(baseSettings(), { runtime: { running: true, total: 3, done: 1, stopRequested: false, startedAt: '2026-11-13T02:00:00.000Z', currentTitle: '当前任务' } }) });
    expect(running).toContain('role="progressbar"');
    expect(running).toContain('data-act="nightly-run-stop"');
    expect(running).toMatch(/<button[^>]*disabled[^>]*data-act="nightly-run-now"/);
    expect(running).toContain('当前任务');
    const paused = settingsHtml({ nightly: nightlyStore({ ...baseSettings(), enabled: false }) });
    expect(paused).toContain('已暂停');
    expect(paused).not.toMatch(/<button[^>]*disabled[^>]*data-act="nightly-run-now"/);
  });
  it('读取失败如实显示状态未知，禁用开关与运行', () => {
    const html = settingsHtml({ nightly: null, nightlyError: 'timeout' });
    expect(html).toContain('状态未知');
    expect(html).toMatch(/<button[^>]*disabled[^>]*data-act="nightly-toggle"/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*data-act="nightly-run-now"/);
  });
  it('最近运行展示六格计数与逐条明细，阻塞项默认展开并给出原因', () => {
    const html = settingsHtml({ nightly: nightlyStore(baseSettings(), {
      lastRun: runWith([
        { stage: 'conversation', conversationId: 'conv-a', title: '会议讨论', outcome: 'awaiting_confirmation', reasons: [], candidateIds: ['c1'], targets: [], at: '2026-11-13T02:00:30.000Z' },
        { stage: 'inspection', findingKey: 'duplicate:a+b', title: '两份规则重复', outcome: 'awaiting_confirmation', reasons: [], targets: [], at: '2026-11-13T02:00:40.000Z' },
        { requirementId: 'r1', title: '待确认的任务', outcome: 'awaiting_confirmation', reasons: [], targets: [{ kind: 'ontology', candidateId: 'c2', status: 'awaiting_confirmation' }], at: '2026-11-13T02:01:00.000Z' },
        { requirementId: 'r2', title: '阻塞的任务', outcome: 'blocked', reasons: ['retry_exhausted', 'invalid_ontology_proposal'], targets: [], at: '2026-11-13T02:02:00.000Z' },
      ], counts({ scanned: 4, awaiting: 3, blocked: 1, conversations: 2, candidates: 2, inspected: 5, findings: 1, pendingBefore: 3 })),
      recentRuns: [runWith([], counts({ scanned: 4, awaiting: 3, blocked: 1 }))],
    }) });
    expect(html).toContain('class="ca-run-metrics"');
    for (const text of ['检查对话', '形成建议', '巡检发现', '待确认', '跳过', '失败']) expect(html).toContain(text);
    expect(html).toContain('会议讨论');
    expect(html).toContain('两份规则重复');
    expect(html).toContain('待确认的任务');
    expect(html).toContain('阻塞的任务');
    expect(html).toContain('已达重试上限');
    expect(html).toContain('data-act="go-run-review"');
    expect(html).toContain('此前已有 3 条待确认建议');
    expect(html).toContain('检查对话');
    expect(html).toContain('巡检已有');
    expect(html).toContain('演进补跑');
    expect(html).toContain('查看 1 条建议');
    expect(html).toContain('查看发现');
    expect(html).toMatch(/<details open>阻塞的任务/);
  });
  it('旧版本运行只有汇总计数时给出说明，跳过数不重复加模型放弃', () => {
    const html = settingsHtml({ nightly: nightlyStore(baseSettings(), {
      lastRun: {
        runId: '', trigger: 'manual', startedAt: '2026-11-13T01:39:14.183Z', lastRunAt: '2026-11-13T01:39:14.183Z',
        counts: counts({ scanned: 15, skipped: 15, blocked: 6, declined: 0 }), items: [],
      },
    }) });
    expect(html).toContain('这轮运行来自旧版本');
    expect(html).toContain('<b>15</b>');
    expect(html).not.toContain('<b>16</b>');
    expect(html).not.toContain('<b>6</b>');
  });
  it('停止轮按明细计检查对话、按建议计待确认，并说明未列出的建议', () => {
    const stopped = [1, 2, 3, 4, 5, 6].map(index => ({
      stage: 'conversation', conversationId: `conv-${index}`, title: `会话 ${index}`,
      outcome: index <= 3 ? 'skipped' : 'failed', reasons: [], at: '2026-11-13T05:20:00.000Z',
    }));
    const html = settingsHtml({ nightly: nightlyStore(baseSettings(), {
      lastRun: runWith(stopped, counts({ scanned: 6, skipped: 3, failed: 3, candidates: 21, conversations: 1 })),
    }) });
    expect(html).toContain('<b>6</b><span>检查对话</span>');
    expect(html).toContain('<b>21</b><span>待确认</span>');
    expect(html).toContain('本轮还有 21 条建议未列在明细中');
    expect(html).not.toContain('查看本轮结果');
    expect(html).not.toContain('<b>1</b><span>检查对话</span>');
  });
  it('中断轮从整理明细计形成建议与待确认，并给出可点的建议入口', () => {
    const items = [
      { stage: 'conversation', conversationId: 'c1', title: '会话一', outcome: 'skipped', reasons: ['candidate_unparsable'], at: '2026-11-13T05:43:00.000Z' },
      { stage: 'conversation', conversationId: 'c2', title: '会话二', outcome: 'skipped', reasons: ['candidate_unparsable'], at: '2026-11-13T05:43:00.000Z' },
      { stage: 'conversation', conversationId: 'c3', title: '会话三', outcome: 'failed', reasons: ['summary_budget_exhausted', 'summary compression budget exhausted'], at: '2026-11-13T05:43:00.000Z' },
      { stage: 'inspection', title: '整理已有内容（18 条建议）', outcome: 'awaiting_confirmation', reasons: [], at: '2026-11-13T05:43:00.000Z',
        candidateIds: Array.from({ length: 18 }, (_, index) => `cand-${index}`) },
    ];
    const html = settingsHtml({ nightly: nightlyStore(baseSettings(), {
      lastRun: runWith(items, counts({ scanned: 4, awaiting: 1, skipped: 2, failed: 1, conversations: 1, candidates: 0, pending: 0 })),
    }) });
    expect(html).toContain('<b>3</b><span>检查对话</span>');
    expect(html).toContain('<b>18</b><span>形成建议</span>');
    expect(html).toContain('<b>18</b><span>待确认</span>');
    expect(html).toContain('整理已有内容（18 条建议）');
    expect(html).toContain('查看 18 条建议');
    expect(html).toContain('查看本轮结果');
    expect(html).not.toContain('未列在明细中');
    expect(html).toContain('对话摘要过长');
    expect(html).not.toContain('summary compression budget exhausted');
  });
  it('从未运行只显示空态，不冒充完成结果', () => {
    const empty = settingsHtml();
    expect(empty).toContain('还没有运行记录');
    expect(empty).not.toContain('class="ca-run-metrics"');
  });
});

describe('每日运行窗口校验', () => {
  const rootFor = (start: string, end: string) => ({
    querySelector: (selector: string) => selector.includes('start') ? { value: start }
      : selector.includes('end') ? { value: end } : null,
  });
  it('起止相同、格式错误不保存；合法时间保存并恢复默认', async () => {
    const { NS, policy, updateNightlySettings } = setup();
    await policy.windowAction('nightly-window-save', null, rootFor('02:00', '02:00'));
    expect(updateNightlySettings).not.toHaveBeenCalled();
    expect(policy.windowControls()).toContain('aria-invalid="true"');
    await policy.windowAction('nightly-window-save', null, rootFor('2:00', '06:00'));
    expect(updateNightlySettings).not.toHaveBeenCalled();
    await policy.windowAction('nightly-window-save', null, rootFor('22:00', '06:00'));
    expect(updateNightlySettings).toHaveBeenCalledWith({ nightlyStart: '22:00', nightlyEnd: '06:00' }, { silent: true });
    expect(NS.toast).toHaveBeenCalledWith('已保存，下一轮生效。', 'success');
    updateNightlySettings.mockClear();
    await policy.windowAction('nightly-window-reset', null, rootFor('22:00', '06:00'));
    expect(updateNightlySettings).toHaveBeenCalledWith({ nightlyStart: '02:00', nightlyEnd: '06:00' }, { silent: true });
  });
  it('跨午夜输入原样呈现，保存失败保留可读错误', async () => {
    const html = settingsHtml({ nightly: nightlyStore({ ...baseSettings(), nightlyStart: '22:00', nightlyEnd: '06:00' }) });
    expect(html).toContain('value="22:00"');
    expect(html).toContain('value="06:00"');
    const { NS, policy, updateNightlySettings } = setup({ ...baseSettings(), nightlyStart: '22:00', nightlyEnd: '06:00' });
    updateNightlySettings.mockRejectedValueOnce(new Error('synthetic write failure'));
    await policy.windowAction('nightly-window-save', null, rootFor('23:00', '05:00'));
    expect(NS.toast).not.toHaveBeenCalled();
    expect(policy.windowControls()).toContain('未能保存时间，请重试。');
  });
  it('设置读取失败时不显示假定的时间，也不允许保存或恢复', async () => {
    const { NS, policy, updateNightlySettings } = setup();
    NS.store.nightly = null;
    NS.store.nightlyError = 'timeout';
    const html = policy.windowControls();
    expect(html).toContain('状态未知');
    expect(html).not.toContain('value="02:00"');
    expect(html).toMatch(/<input[^>]*disabled[^>]*data-window-field="start"/);
    await policy.windowAction('nightly-window-reset', null, rootFor('02:00', '06:00'));
    expect(updateNightlySettings).not.toHaveBeenCalled();
  });
});

function modelSettingsHarness() {
  const { NS } = setup();
  NS.store.route = { name: 'settings' };
  NS.esc = (value: unknown) => String(value ?? '');
  let models = [
    { provider: 'cp:one', model: 'first', label: 'One · First', available: true, configured: true },
    { provider: 'cp:one', model: 'second', label: 'One · Second', available: true, configured: true },
    { provider: 'expired', model: 'gone', label: 'Expired · Gone', available: false, configured: true },
  ];
  const invoke = vi.fn(async () => ({ ok: true, modelSelection: { configured: models } }));
  let modal: any;
  const focus = vi.fn();
  const root = { querySelector: () => ({ focus }) };
  const events: Record<string, () => void> = {};
  const window = {
    CogAssets: NS, cogseed: { invoke },
    addEventListener: (name: string, handler: () => void) => { events[name] = handler; },
    uiModal: vi.fn((options: any) => {
      let resolveModal: (value: unknown) => void;
      const body = { innerHTML: options.bodyHtml };
      const heading = { textContent: '' };
      const close = { setAttribute: vi.fn() };
      let onClick: (event: any) => Promise<void>;
      const dialog = {
        querySelector: (selector: string) => selector === '.ui-modal__body' ? body : selector === '.ui-modal__title' ? heading : selector === '[data-ui-modal-close]' ? close : null,
        querySelectorAll: () => [],
        addEventListener: (_name: string, handler: any) => { onClick = handler; }, removeEventListener: vi.fn(), focus: vi.fn(),
      };
      modal = Object.assign(new Promise(resolve => { resolveModal = resolve; }), {
        dialog, body, options, close: vi.fn(() => resolveModal(null)),
        choose: (provider: string, model: string, disabled = false) => onClick({ target: { closest: () => ({ dataset: { modelKey: JSON.stringify([provider, model]) }, disabled }) } }),
      });
      return modal;
    }),
  };
  runInNewContext(iconSource, { window });
  runInNewContext(buttonSource, { window });
  runInNewContext(cardSource, { window });
  runInNewContext(statusSource, { window });
  runInNewContext(source, { window });
  NS.actions.updateNightlySettings.mockImplementation(async (patch: any) => { Object.assign(NS.store.nightly.settings, patch); });
  return { NS, policy: NS.assetSettings, invoke, root, focus, events,
    models: () => models, setModels: (next: typeof models) => { models = next; },
    modal: () => modal,
    open: () => NS.assetSettings.modelAction('nightly-model-add', { dataset: {} }, root),
    act: (action: string, index = 0) => NS.assetSettings.modelAction(action, { dataset: { index: String(index) } }, root),
  };
}

describe('夜间模型条目与选择弹窗', () => {
  it('默认只显示首个模型及末尾添加行；弹窗只使用后端配置列表', async () => {
    const h = modelSettingsHarness();
    await h.policy.loadModels();
    const html = h.policy.modelControls();
    expect(h.invoke).toHaveBeenCalledExactlyOnceWith('kstar.nightly.status', {});
    expect(html).toContain('拖动模型行可调整顺序');
    expect(html).toContain('<strong>First</strong>');
    expect(html).not.toContain('<strong>Second</strong>');
    const opened = h.open();
    expect(h.modal().body.innerHTML).toContain('已添加');
    expect(h.modal().body.innerHTML).toContain('One · Second');
    await h.modal().choose('cp:one', 'first');
    await h.modal().choose('expired', 'gone');
    expect(h.NS.actions.updateNightlySettings).not.toHaveBeenCalled();
    await h.modal().choose('cp:one', 'second');
    await opened;
    expect(h.NS.store.nightly.settings.modelCandidates).toEqual([{ provider: 'cp:one', model: 'first' }, { provider: 'cp:one', model: 'second' }]);
    expect(h.policy.modelControls()).toContain('备用 1');
  });
  it('保存失败保留弹窗及原列表，重试成功；并发点击只保存一次', async () => {
    const h = modelSettingsHarness(); await h.policy.loadModels();
    h.NS.actions.updateNightlySettings.mockRejectedValueOnce(new Error('disk unavailable'));
    const opened = h.open();
    await h.modal().choose('cp:one', 'second');
    expect(h.modal().body.innerHTML).toContain('未能保存模型列表');
    expect(h.NS.store.nightly.settings.modelCandidates).toEqual([]);
    let finish: () => void;
    h.NS.actions.updateNightlySettings.mockImplementationOnce(async (patch: any) => {
      await new Promise<void>(resolve => { finish = resolve; });
      Object.assign(h.NS.store.nightly.settings, patch);
    });
    const save = h.modal().choose('cp:one', 'second');
    await h.modal().choose('cp:one', 'second');
    expect(h.NS.actions.updateNightlySettings).toHaveBeenCalledTimes(2);
    finish!(); await save; await opened;
    expect(h.NS.store.nightly.settings.modelCandidates).toHaveLength(2);
  });
  it('自定义顺序可排序、删除及恢复跟随系统', async () => {
    const h = modelSettingsHarness(); await h.policy.loadModels();
    h.NS.store.nightly.settings.modelCandidates = [{ provider: 'cp:one', model: 'first' }, { provider: 'cp:one', model: 'second' }];
    await h.policy.loadModels(true);
    const html = h.policy.modelControls();
    expect(html).toContain('aria-label="拖动或按上下键调整 Second 顺序"');
    const handle = (model: string) => ({ dataset: { modelKey: JSON.stringify(['cp:one', model]) }, disabled: false });
    const key = (model: string, keyName: string) => ({ key: keyName, target: { closest: () => handle(model) }, preventDefault: vi.fn() });
    await h.policy.modelSortKeydown(key('second', 'ArrowUp'), h.root);
    expect(h.NS.store.nightly.settings.modelCandidates[0].model).toBe('second');
    await h.act('nightly-model-remove', 0); await h.act('nightly-model-remove', 0);
    expect(h.NS.store.nightly.settings.modelCandidates).toEqual([]);
  });
  it('旧目录项保留可辨认状态；读取和保存失败都不丢已保存顺序', async () => {
    const h = modelSettingsHarness();
    h.NS.store.nightly.settings.modelCandidates = [{ provider: 'removed', model: 'saved' }];
    await h.policy.loadModels();
    expect(h.policy.modelControls()).toContain('已不在设置列表，保留原配置');
    h.invoke.mockRejectedValueOnce(new Error('offline')); await h.policy.loadModels(true);
    expect(h.policy.modelControls()).toContain('模型列表读取失败');
    expect(h.NS.store.nightly.settings.modelCandidates[0].model).toBe('saved');
    await h.act('nightly-model-retry');
    expect(h.policy.modelControls()).not.toContain('模型列表读取失败');
    await h.act('nightly-model-reset');
    expect(h.NS.store.nightly.settings.modelCandidates).toEqual([]);
  });
  it('无配置时提示需要先配置模型，不冒充本地助手可用', async () => {
    const h = modelSettingsHarness(); h.setModels([]); await h.policy.loadModels();
    expect(h.policy.modelControls()).toContain('夜间整理需要已配置的模型');
  });
});
