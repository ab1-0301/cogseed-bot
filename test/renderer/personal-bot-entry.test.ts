import { describe, expect, it, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';

const MODULE_SRC = path.resolve(__dirname, '../../src/renderer/modules/personal-bot.js');

/**
 * The entry point is a shared `uiButton` rendered into the existing detail
 * action row. These tests pin the two things that can silently break: who gets
 * the entry (business rule mirrored from the main process) and what clicking it
 * does (one IPC call, then the conversation the main process resolved).
 */

type FakeNode = {
  html: string;
  removed: boolean;
  disabled: boolean;
};

function makeDom() {
  const sideEffects: Array<{ kind: string; html: string }> = [];
  const host = {
    nodes: [] as FakeNode[],
    insertAdjacentHTML(position: string, html: string) {
      sideEffects.push({ kind: `${position}@host`, html });
      this.nodes.push({ html, removed: false, disabled: false });
    },
    querySelector(selector: string) {
      if (selector !== '[data-personal-bot-enter]') return null;
      const live = this.nodes.find((node) => !node.removed && node.html.includes('data-personal-bot-enter'));
      if (!live) return null;
      return { remove: () => { live.removed = true; } };
    },
  };
  const useBtn = {
    disabled: false,
    parentNode: host,
    insertAdjacentHTML(position: string, html: string) {
      sideEffects.push({ kind: `${position}@use`, html });
      host.nodes.push({ html, removed: false, disabled: false });
    },
  };
  const docHandlers: Record<string, Array<(event: any) => void>> = {};
  return {
    host,
    useBtn,
    sideEffects,
    docHandlers,
    document: {
      getElementById: (id: string) => (id === 'agents-detail-actions' ? host : id === 'agent-use-btn' ? useBtn : null),
      addEventListener: (type: string, fn: (event: any) => void) => { (docHandlers[type] ||= []).push(fn); },
    },
  };
}

function _pbInterpolate(template: string, vars?: Record<string, string | number>) {
  let out = String(template);
  for (const [k, v] of Object.entries(vars || {})) out = out.split(`{${k}}`).join(String(v));
  return out;
}

function loadModule(overrides: { created?: boolean; conversationId?: string; openError?: string } = {}) {
  const dom = makeDom();
  const open = vi.fn(async () => (overrides.openError
    ? { ok: false, error: overrides.openError }
    : { ok: true, created: overrides.created === true, conversation_id: overrides.conversationId || 'conv-1' }));
  const setView = vi.fn();
  const toast = vi.fn();
  const loadConversations = vi.fn(async () => undefined);
  const sandbox: any = {
    document: dom.document,
    console,
    loadConversations,
    uiButton: (opts: any) => {
      const attrs = Object.entries(opts.attrs || {}).map(([k, v]) => `${k}="${v}"`).join(' ');
      return `<button class="${opts.className || ''}" ${attrs}>${opts.label}</button>`;
    },
    uiCard: (opts: any) => `<article class="ui-card">${opts.bodyHtml || ''}</article>`,
    uiStatusPill: (opts: any) => `<span class="ui-status-pill ui-status-pill--${opts.tone}">${opts.label}</span>`,
    uiEmptyState: (opts: any) => `<div class="ui-empty">${opts.title}</div>`,
    uiTextarea: (opts: any) => `<textarea id="${opts.id}" data-personal-bot-delegation-message>${opts.value || ''}</textarea>`,
    registerSidePane: vi.fn(() => true),
    setSideTabAvailable: vi.fn(),
    activateSidePane: vi.fn(),
    t: (key: string, vars?: Record<string, string | number>) => _pbInterpolate({
      'personal_bot.enter': '进入个人工作台',
      'personal_bot.enter_tooltip': '打开这个 Bot 的最近会话',
      'personal_bot.open_failed': '打开个人工作台失败',
      'personal_bot.workbench_tab': 'Bot 工作台',
      'personal_bot.refresh': '刷新',
      'personal_bot.loading': '正在读取任务…',
      'personal_bot.load_failed': '任务读取失败，可稍后重试。',
      'personal_bot.pane_unbound': '当前会话不属于任何个人 Bot',
      'personal_bot.tasks_empty': '这个 Bot 还没有任务',
      'personal_bot.outputs_empty': '暂无已交付产物',
      'personal_bot.device_this_machine': '本机执行',
      'personal_bot.device_other': '其他设备执行',
      'personal_bot.device_unknown': '执行设备未记录',
      'personal_bot.output_unavailable': '这个产物已不可访问',
      'personal_bot.status.completed': '已完成',
      'personal_bot.status.running': '运行中',
      'personal_bot.status.waiting_user': '待确认',
      'personal_bot.status.failed': '失败',
      'personal_bot.evidence': '执行证据',
      'personal_bot.evidence_loading': '正在读取执行证据…',
      'personal_bot.evidence_failed': '执行证据读取失败',
      'personal_bot.evidence_unavailable': '这个任务的执行记录已不可读',
      'personal_bot.evidence_none': '这个任务没有可展示的执行证据',
      'personal_bot.evidence_pages': '公开页面',
      'personal_bot.evidence_snapshots': '页面快照',
      'personal_bot.evidence_snapshot_text': '页面文本快照',
      'personal_bot.evidence_snapshot_unlabeled': '截图',
      'personal_bot.evidence_file_missing': '文件已不存在',
      'personal_bot.evidence_publishes': '产物发布结果',
      'personal_bot.rules_title': '已确认的规则',
      'personal_bot.rules_empty': '还没有确认过的规则',
      'personal_bot.rules_failed': '规则读取失败',
      'personal_bot.rule_active': '生效中',
      'personal_bot.rule_revoked': '已撤销',
      'personal_bot.rule_version': '版本 {version}',
      'personal_bot.rule_source': '来源 {task}',
      'personal_bot.rule_revoke': '撤销',
      'personal_bot.rule_revoke_confirm': '撤销规则「{purpose}」？之后的新会话不再引用它。',
      'personal_bot.rule_revoke_failed': '撤销规则失败',
      'personal_bot.evidence_assets': '这次带入的规则资产',
      'personal_bot.confirm_for_bot': '用于此 Bot 的同类任务',
      'personal_bot.confirm_for_bot_hint': '按这次实际运行的版本记为本 Bot 的规则',
      'personal_bot.rule_default_purpose': '同类任务',
      'personal_bot.rule_confirm_failed': '确认规则失败',
      'personal_bot.rule_confirmed': '已记为该 Bot 的规则',
      'personal_bot.background.scheduling_enabled': '关窗口后仍会继续调度',
      'personal_bot.background.tray_off': '关窗口会退出，不再调度',
      'personal_bot.background.tray_unavailable': '托盘不可用，关窗口会退出',
      'personal_bot.background.unsupported_platform': '当前平台不支持后台驻留',
      'personal_bot.routines_title': '这个 Bot 的例程',
      'personal_bot.routines_empty': '还没有为这个 Bot 建过例程',
      'personal_bot.routines_failed': '例程读取失败',
      'personal_bot.routine_enabled': '已启用',
      'personal_bot.routine_disabled': '已暂停',
      'personal_bot.routine_never_run': '还没运行过',
      'personal_bot.routine_last_run': '上次 {at}',
      'personal_bot.routine_background_ok': '已确认可后台触发',
      'personal_bot.missed_skip': '漏跑：跳过',
      'personal_bot.missed_run_once': '漏跑：补一次',
      'personal_bot.missed_ask': '漏跑：先问我',
      'personal_bot.delegation_label': 'P3394 委派',
      'personal_bot.delegation.pending': '等待对端回执',
      'personal_bot.delegation.delivered': '对端已交付',
      'personal_bot.delegation.failed': '对端失败',
      'personal_bot.delegation.cancelled': '对端已取消',
      'personal_bot.delegation.awaiting_reconciliation': '结果待核对',
      'personal_bot.action_stop': '停止',
      'personal_bot.action_retry': '重试',
      'personal_bot.action_resume': '恢复',
      'personal_bot.action_stop_confirm': '停止这个任务？正在进行的步骤会以执行端的确认结果为准。',
      'personal_bot.action_failed': '操作失败',
      'personal_bot.delegation_title': '委派一个子任务',
      'personal_bot.delegation_no_peer': '还没有已接入的对端，暂不能委派',
      'personal_bot.delegation_peers_failed': '对端列表读取失败',
      'personal_bot.delegation_no_task': '这条会话还没有可以委派的任务',
      'personal_bot.delegation_target': '委派任务：{task}',
      'personal_bot.delegation_message_hint': '只写要发给对端的公开输入',
      'personal_bot.delegation_pick_peer': '选择对端',
      'personal_bot.delegation_send_to': '发给 {peer}',
    }[key] || key, vars),
    setView,
    uiToast: toast,
    window: { cogseed: { invoke: open }, addEventListener: vi.fn() },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(MODULE_SRC, 'utf8'), sandbox);
  return { ...dom, api: sandbox, open, setView, toast, loadConversations };
}

function fireClick(ctx: ReturnType<typeof loadModule>, target: any) {
  for (const fn of ctx.docHandlers.click || []) {
    fn({ target: { closest: () => target }, preventDefault() {} });
  }
}

const baseAgent = {
  agent_id: 'dev-progress',
  name: '研发进度 Bot',
  source: 'custom',
  runtime: { kind: 'in_process' },
  enabled: true,
};

describe('personal bot entry — eligibility', () => {
  it('accepts only self-built native Bots', () => {
    const ctx = loadModule();
    expect(ctx.api.personalBotEligible(baseAgent)).toBe(true);
    expect(ctx.api.personalBotEligible({ ...baseAgent, runtime: undefined })).toBe(true);
    expect(ctx.api.personalBotEligible({ ...baseAgent, source: 'marketplace' })).toBe(false);
    expect(ctx.api.personalBotEligible({ ...baseAgent, runtime: { kind: 'p3394-gateway' } })).toBe(false);
    expect(ctx.api.personalBotEligible({ ...baseAgent, runtime: { kind: 'cli' } })).toBe(false);
    // Management-only agents own a separate management surface, not a chat Bot.
    expect(ctx.api.personalBotEligible({ ...baseAgent, interaction_mode: 'management_only' })).toBe(false);
    expect(ctx.api.personalBotEligible(null)).toBe(false);
    expect(ctx.api.personalBotEligible({ name: 'no id', source: 'custom' })).toBe(false);
  });

  it('renders a shared uiButton before the existing use action, without duplicates', () => {
    const ctx = loadModule();
    expect(ctx.api.renderPersonalBotEntry(baseAgent)).toBe(true);
    expect(ctx.sideEffects).toHaveLength(1);
    expect(ctx.sideEffects[0].kind).toBe('beforebegin@use');
    expect(ctx.sideEffects[0].html).toContain('data-personal-bot-enter');
    expect(ctx.sideEffects[0].html).toContain('进入个人工作台');

    // i18n-change re-renders: one live entry, never two.
    expect(ctx.api.renderPersonalBotEntry(baseAgent)).toBe(true);
    expect(ctx.host.nodes.filter((node) => !node.removed)).toHaveLength(1);
  });

  it('removes the entry when the Agent is not eligible', () => {
    const ctx = loadModule();
    ctx.api.renderPersonalBotEntry(baseAgent);
    expect(ctx.api.renderPersonalBotEntry({ ...baseAgent, source: 'marketplace' })).toBe(false);
    expect(ctx.host.nodes.every((node) => node.removed)).toBe(true);
  });
});

describe('personal bot entry — click', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('opens the latest conversation and switches to it', async () => {
    const ctx = loadModule();
    ctx.api.renderPersonalBotEntry(baseAgent);
    fireClick(ctx, { disabled: false });
    expect(ctx.open).toHaveBeenCalledWith('personal_bot.open', { agentId: 'dev-progress', mode: 'latest' });
    await vi.waitFor(() => expect(ctx.setView).toHaveBeenCalledWith('conversation', 'conv-1'));
  });

  it('refreshes the sidebar only when the open created a conversation', async () => {
    const created = loadModule({ created: true, conversationId: 'conv-new' });
    created.api.renderPersonalBotEntry(baseAgent);
    fireClick(created, { disabled: false });
    await vi.waitFor(() => expect(created.setView).toHaveBeenCalledWith('conversation', 'conv-new'));
    expect(created.loadConversations).toHaveBeenCalledTimes(1);

    const existing = loadModule({ created: false });
    existing.api.renderPersonalBotEntry(baseAgent);
    fireClick(existing, { disabled: false });
    await vi.waitFor(() => expect(existing.setView).toHaveBeenCalled());
    expect(existing.loadConversations).not.toHaveBeenCalled();
  });

  it('reports a failed open without switching views', async () => {
    const ctx = loadModule({ openError: 'agent_disabled' });
    ctx.api.renderPersonalBotEntry(baseAgent);
    fireClick(ctx, { disabled: false });
    await vi.waitFor(() => expect(ctx.toast).toHaveBeenCalled());
    expect(ctx.setView).not.toHaveBeenCalled();
  });
});

describe('personal bot workbench pane — pure rendering', () => {
  const ctx = loadModule();

  it('labels the executing device only when the record names one', () => {
    expect(ctx.api.personalBotDeviceLabel({ deviceId: 'dev-1', deviceIsCurrent: true })).toBe('本机执行');
    expect(ctx.api.personalBotDeviceLabel({ deviceId: 'dev-2', deviceIsCurrent: false })).toBe('其他设备执行');
    expect(ctx.api.personalBotDeviceLabel({})).toBe('执行设备未记录');
  });

  it('maps task status onto the shared pill tones', () => {
    expect(ctx.api.personalBotStatusTone('completed')).toBe('success');
    expect(ctx.api.personalBotStatusTone('waiting_user')).toBe('attention');
    expect(ctx.api.personalBotStatusTone('failed')).toBe('critical');
    expect(ctx.api.personalBotStatusTone('running')).toBe('neutral');
  });

  it('renders a task with status, device and only its delivered outputs', () => {
    const html = ctx.api.personalBotTaskHtml({
      taskId: 'cogseed-task-1',
      title: '发版审计',
      status: 'completed',
      deviceId: 'dev-1',
      deviceIsCurrent: true,
      updatedAt: '2026-11-23T10:00:00.000Z',
      outputs: [{ name: 'release-audit.md', version: 'v2', receiptRef: 'ev-md', realPath: '/work/release-audit.md' }],
    });
    expect(html).toContain('发版审计');
    expect(html).toContain('已完成');
    expect(html).toContain('本机执行');
    expect(html).toContain('data-personal-bot-output="ev-md"');
    expect(html).toContain('release-audit.md');
    expect(html).not.toContain('暂无已交付产物');
  });

  it('shows the empty state for a task without deliverables', () => {
    const html = ctx.api.personalBotTaskHtml({
      taskId: 'cogseed-task-2', title: '还没产物', status: 'running', outputs: [],
    });
    expect(html).toContain('暂无已交付产物');
  });

  it('picks the body state: unbound, empty, loading, and error', () => {
    expect(ctx.api.personalBotWorkbenchBodyHtml({ binding: null })).toContain('不属于任何个人 Bot');
    expect(ctx.api.personalBotWorkbenchBodyHtml({ binding: { agentId: 'a' }, tasks: [] })).toContain('还没有任务');
    expect(ctx.api.personalBotWorkbenchBodyHtml({ binding: { agentId: 'a' }, tasks: [], loading: true })).toContain('正在读取任务');
    expect(ctx.api.personalBotWorkbenchBodyHtml({ binding: { agentId: 'a' }, tasks: [{ taskId: 't', title: 'x' }], error: 'boom' })).toContain('任务读取失败');
  });
});

describe('personal bot workbench pane — evidence', () => {
  const ctx = loadModule();

  it('shows the pages the task actually opened and flags a missing screenshot', () => {
    const html = ctx.api.personalBotEvidenceHtml({
      data: {
        taskId: 't1',
        pages: [{ url: 'https://example.com/releases', at: '2026-11-23T00:00:00.000Z' }],
        snapshots: [
          { kind: 'snapshot', at: '2026-11-23T00:00:01.000Z' },
          { kind: 'screenshot', at: '2026-11-23T00:00:02.000Z', path: '/tmp/gone.png', exists: false },
        ],
        publishes: [{ path: '/work/out/release-audit.json', status: 'failed', reason: 'outside_roots' }],
      },
    });
    expect(html).toContain('公开页面');
    expect(html).toContain('https://example.com/releases');
    expect(html).toContain('页面文本快照');
    expect(html).toContain('gone.png');
    expect(html).toContain('文件已不存在');
    expect(html).toContain('产物发布结果');
    // A failed publish must not look like a delivered file.
    expect(html).toContain('ui-status-pill--critical');
  });

  it('distinguishes loading, failure, unreadable and genuinely empty', () => {
    expect(ctx.api.personalBotEvidenceHtml({ loading: true })).toContain('正在读取执行证据');
    expect(ctx.api.personalBotEvidenceHtml({ error: 'boom' })).toContain('执行证据读取失败');
    expect(ctx.api.personalBotEvidenceHtml({ data: { unavailable: 'ENOENT' } })).toContain('执行记录已不可读');
    expect(ctx.api.personalBotEvidenceHtml({ data: { pages: [], snapshots: [], publishes: [] } })).toContain('没有可展示的执行证据');
    expect(ctx.api.personalBotEvidenceHtml(undefined)).toBe('');
  });

  it('offers an evidence toggle on every task card', () => {
    const html = ctx.api.personalBotTaskHtml({ taskId: 'cogseed-task-9', title: 'x', status: 'running', outputs: [] });
    expect(html).toContain('data-personal-bot-evidence="cogseed-task-9"');
    expect(html).toContain('data-personal-bot-evidence-body="cogseed-task-9"');
  });
});

describe('personal bot workbench pane — rules', () => {
  const ctx = loadModule();

  it('lists an active rule with its scope, version, source and a revoke action', () => {
    const html = ctx.api.personalBotRulesHtml([{
      ruleId: 'pbrule_task-1_aa-release-rule',
      assetId: 'aa-release-rule',
      assetVersion: 'v3',
      purpose: '发版审计口径',
      sourceTaskId: 'cogseed-task-1',
      confirmedAt: '2026-11-23T00:00:00.000Z',
    }]);
    expect(html).toContain('发版审计口径');
    expect(html).toContain('生效中');
    expect(html).toContain('版本 v3');
    expect(html).toContain('来源 cogseed-task-1');
    expect(html).toContain('data-personal-bot-revoke-rule="pbrule_task-1_aa-release-rule"');
  });

  it('keeps a revoked rule visible without offering revoke again', () => {
    const html = ctx.api.personalBotRulesHtml([{
      ruleId: 'r1', assetId: 'a1', assetVersion: 'v1', purpose: '旧规则',
      confirmedAt: '2026-11-23T00:00:00.000Z', revokedAt: '2026-11-23T01:00:00.000Z',
    }]);
    expect(html).toContain('已撤销');
    expect(html).not.toContain('data-personal-bot-revoke-rule');
  });

  it('distinguishes an empty list from a read failure', () => {
    expect(ctx.api.personalBotRulesHtml([], {})).toContain('还没有确认过的规则');
    expect(ctx.api.personalBotRulesHtml([], { rulesError: 'boom' })).toContain('规则读取失败');
  });

  it('includes the rules section in the pane body after the tasks', () => {
    const html = ctx.api.personalBotWorkbenchBodyHtml({
      binding: { agentId: 'dev-progress', bot: { name: 'Bot' } },
      tasks: [{ taskId: 't1', title: '任务', status: 'completed', outputs: [] }],
      rules: [],
    });
    expect(html).toContain('已确认的规则');
    expect(html.indexOf('任务')).toBeLessThan(html.indexOf('已确认的规则'));
  });
});

describe('personal bot workbench pane — confirming a rule from evidence', () => {
  const ctx = loadModule();

  it('offers the confirm action only for an asset version that is not yet a rule', () => {
    const evidence = {
      data: {
        pages: [], snapshots: [], publishes: [],
        assets: [
          { assetId: 'aa-release-rule', assetVersion: 'v3' },
          { assetId: 'aa-other-rule', assetVersion: 'v7' },
        ],
      },
    };
    const html = ctx.api.personalBotEvidenceHtml(evidence, {
      confirmed: new Set(['aa-release-rule@v3']),
      taskId: 'cogseed-task-1',
    });
    expect(html).toContain('这次带入的规则资产');
    expect(html).toContain('aa-other-rule · v7');
    expect(html).toContain('data-personal-bot-confirm-rule="aa-other-rule@v7"');
    expect(html).toContain('data-personal-bot-rule-task="cogseed-task-1"');
    // The already-confirmed version shows a state, not another button.
    expect(html).not.toContain('data-personal-bot-confirm-rule="aa-release-rule@v3"');
    expect(html).toContain('生效中');
  });

  it('does not offer confirmation when no asset was actually loaded', () => {
    const html = ctx.api.personalBotEvidenceHtml({ data: { pages: [], snapshots: [], publishes: [], assets: [] } });
    expect(html).toContain('没有可展示的执行证据');
  });
});

describe('personal bot workbench pane — background capability', () => {
  const ctx = loadModule();

  it('states exactly what closing the window does', () => {
    expect(ctx.api.personalBotBackgroundHtml({ scheduling: true, code: 'scheduling_enabled' }))
      .toContain('关窗口后仍会继续调度');
    expect(ctx.api.personalBotBackgroundHtml({ scheduling: false, code: 'tray_off' }))
      .toContain('关窗口会退出');
    expect(ctx.api.personalBotBackgroundHtml({ scheduling: false, code: 'tray_unavailable' }))
      .toContain('托盘不可用');
    expect(ctx.api.personalBotBackgroundHtml({ scheduling: false, code: 'unsupported_platform' }))
      .toContain('当前平台不支持');
    expect(ctx.api.personalBotBackgroundHtml(null)).toBe('');
  });

  it('marks a scheduling-capable machine differently from a non-one', () => {
    const capable = ctx.api.personalBotBackgroundHtml({ scheduling: true, code: 'scheduling_enabled' });
    const blocked = ctx.api.personalBotBackgroundHtml({ scheduling: false, code: 'tray_off' });
    expect(capable).toContain('ui-status-pill--success');
    expect(blocked).toContain('ui-status-pill--neutral');
  });
});

describe('personal bot workbench pane — routines', () => {
  const ctx = loadModule();

  it('shows timezone, missed-run policy and whether it ever ran', () => {
    const html = ctx.api.personalBotRoutinesHtml([
      {
        routineId: 'at_ab000001',
        title: '周报',
        enabled: true,
        timezone: 'Asia/Shanghai',
        missedRunPolicy: 'run_once',
        backgroundConfirmed: true,
        scheduleType: 'weekly',
        lastRunAt: '2026-11-23T01:00:00.000Z',
      },
      {
        routineId: 'at_ab000002',
        title: '日更',
        enabled: false,
        timezone: 'UTC',
        missedRunPolicy: 'skip',
        backgroundConfirmed: false,
        scheduleType: 'daily',
      },
    ]);
    expect(html).toContain('周报');
    expect(html).toContain('已启用');
    expect(html).toContain('Asia/Shanghai');
    expect(html).toContain('漏跑：补一次');
    expect(html).toContain('上次 2026-11-23 01:00');
    expect(html).toContain('已确认可后台触发');
    expect(html).toContain('日更');
    expect(html).toContain('已暂停');
    expect(html).toContain('还没运行过');
    expect(html).toContain('漏跑：跳过');
  });

  it('distinguishes an empty list from a read failure', () => {
    expect(ctx.api.personalBotRoutinesHtml([], {})).toContain('还没有为这个 Bot 建过例程');
    expect(ctx.api.personalBotRoutinesHtml([], { routinesError: 'boom' })).toContain('例程读取失败');
  });

  it('puts the routines section between the rules and the background line', () => {
    const html = ctx.api.personalBotWorkbenchBodyHtml({
      binding: { agentId: 'dev-progress', bot: { name: 'Bot' } },
      tasks: [],
      rules: [],
      routines: [],
      background: { scheduling: false, code: 'tray_off' },
    });
    expect(html.indexOf('已确认的规则')).toBeLessThan(html.indexOf('这个 Bot 的例程'));
    expect(html.indexOf('这个 Bot 的例程')).toBeLessThan(html.indexOf('关窗口会退出'));
  });
});

describe('personal bot workbench pane — delegation state', () => {
  const ctx = loadModule();

  it('shows the peer and a state that never overstates the outcome', () => {
    const pending = ctx.api.personalBotEvidenceHtml({
      data: { pages: [], snapshots: [], publishes: [], assets: [], delegation: { peerId: 'peer-abc', state: 'pending', protocolTaskId: 't1' } },
    });
    expect(pending).toContain('P3394 委派');
    expect(pending).toContain('peer-abc');
    expect(pending).toContain('等待对端回执');
    expect(pending).toContain('ui-status-pill--attention');

    const unconfirmed = ctx.api.personalBotEvidenceHtml({
      data: { pages: [], snapshots: [], publishes: [], assets: [], delegation: { peerId: 'peer-abc', state: 'awaiting_reconciliation', protocolTaskId: 't1' } },
    });
    expect(unconfirmed).toContain('结果待核对');
    // A timeout is never rendered as a success.
    expect(unconfirmed).not.toContain('ui-status-pill--success');
  });

  it('renders nothing when the task has no delegation', () => {
    const html = ctx.api.personalBotEvidenceHtml({
      data: { pages: [], snapshots: [], publishes: [], assets: [] },
    });
    expect(html).not.toContain('P3394 委派');
  });
});

describe('personal bot workbench pane — task actions', () => {
  const ctx = loadModule();

  it('offers only the actions the task record allows', () => {
    const running = ctx.api.personalBotTaskHtml({
      taskId: 'cogseed-task-1', title: '跑着', status: 'running', outputs: [],
      actions: { abort: true, retry: false, resume: false, skip: false, recoverResult: false, archive: false },
    });
    expect(running).toContain('data-personal-bot-task-action="abort"');
    expect(running).not.toContain('data-personal-bot-task-action="retry"');
    expect(running).not.toContain('data-personal-bot-task-action="resume"');

    const failed = ctx.api.personalBotTaskHtml({
      taskId: 'cogseed-task-2', title: '失败了', status: 'failed', outputs: [],
      actions: { abort: false, retry: true, resume: false, skip: false, recoverResult: true, archive: false },
    });
    expect(failed).toContain('data-personal-bot-task-action="retry"');
    expect(failed).not.toContain('data-personal-bot-task-action="abort"');

    // A task with no action set renders no task buttons at all.
    const quiet = ctx.api.personalBotTaskHtml({ taskId: 'cogseed-task-3', title: 'x', status: 'completed', outputs: [], actions: {} });
    expect(quiet).not.toContain('data-personal-bot-task-action');
  });

  it('sends the action through the existing task channel and never claims a result', async () => {
    const c = loadModule();
    c.api.renderPersonalBotEntry(baseAgent);
    const opened = await c.api.runPersonalBotTaskAction('cogseed-task-1', 'abort');
    expect(opened).toBe(true);
    expect(c.open).toHaveBeenCalledWith('cogseed.task.action', { taskId: 'cogseed-task-1', action: 'abort' });
    // No optimistic state write: the pane only re-reads (a no-op without a bound
    // conversation), so nothing here can claim the task is cancelled already.
    expect(c.setView).not.toHaveBeenCalled();
  });
});

describe('personal bot workbench pane — delegation', () => {
  const ctx = loadModule();

  it('explains that delegation is unavailable without a peer, before asking for anything', () => {
    const html = ctx.api.personalBotDelegationHtml({ peers: [], tasks: [{ taskId: 't1', title: '任务' }] });
    expect(html).toContain('还没有已接入的对端');
    expect(html).not.toContain('data-personal-bot-delegation-message');
  });

  it('asks for a task when the conversation has none', () => {
    const html = ctx.api.personalBotDelegationHtml({ peers: [{ agentId: 'p1', displayName: '对端一' }], tasks: [] });
    expect(html).toContain('还没有可以委派的任务');
  });

  it('names the task, the peer and the message box when it can delegate', () => {
    const html = ctx.api.personalBotDelegationHtml({
      peers: [{ agentId: 'p1', displayName: '对端一' }],
      tasks: [{ taskId: 'cogseed-task-1', title: '发版审计' }],
    });
    expect(html).toContain('委派任务：发版审计');
    expect(html).toContain('data-personal-bot-delegation-message');
    expect(html).toContain('data-personal-bot-delegate="cogseed-task-1"');
    expect(html).toContain('data-personal-bot-delegate-peer="p1"');
    expect(html).toContain('发给 对端一');
  });

  it('distinguishes a peer read failure', () => {
    expect(ctx.api.personalBotDelegationHtml({ peersError: 'boom', tasks: [{ taskId: 't1' }] }))
      .toContain('对端列表读取失败');
  });
});
