// 个人 Bot 本地工作台（P0-A1 入口 + P0-A3 面板）。
//
// 三件事：
//   1. 智能体详情页给出「进入个人工作台」的显式入口；
//   2. 把主进程解析出的会话切过去；
//   3. 在既有右侧边栏宿主里展示这条会话的任务、执行设备与已交付产物。
//
// 入口用共享 `uiButton(...)` 渲染进既有 `.detail-actions` 宿主
// （registry `S4-PV-001` 记录范围）；面板注册进既有 `chat-side-host`
// （registry `COG-PV-029`，Proposed）。资格判定只决定显示，真正的授权与
// 任务归属结论都来自主进程，渲染层不复制规则。
//
// 普通「使用智能体」流程保持原样：本入口不替代它，也不改它。

const _personalBotLog = typeof createLogger === 'function'
  ? createLogger('personal-bot')
  : { warn() {}, info() {}, error() {}, debug() {} };

/** 当前详情页展示的 Agent（完整对象；`_selectedAgent` 只有 id/name/source）。 */
let _personalBotEntryAgent = null;

/**
 * 与主进程准入同一口径：自建 + 原生 Runtime + 可对话。
 * `management_only` 的 Agent 有独立管理界面（如报销工作台），不能当 Bot。
 */
function personalBotEligible(agent) {
  if (!agent || !agent.agent_id) return false;
  if (agent.source !== 'custom') return false;
  if (agent.interaction_mode === 'management_only') return false;
  const kind = agent.runtime && agent.runtime.kind;
  return !kind || kind === 'in_process';
}

function personalBotEntryHtml() {
  return uiButton({
    label: t('personal_bot.enter'),
    role: 'secondary',
    size: 'sm',
    className: 'personal-bot-enter',
    attrs: {
      'data-personal-bot-enter': '',
      title: t('personal_bot.enter_tooltip'),
      'aria-label': t('personal_bot.enter_tooltip'),
    },
  });
}

/**
 * 在详情页动作区维护入口：宿主里只保留一个节点，位置在「使用」之前——
 * 先进入自己的 Bot 工作台，再考虑单次派活。
 *
 * @returns 是否显示了入口（便于页面与测试断言同一结论）。
 */
function renderPersonalBotEntry(agent) {
  _personalBotEntryAgent = agent || null;
  if (typeof document === 'undefined') return false;
  const host = document.getElementById('agents-detail-actions');
  if (!host) return false;
  const existing = host.querySelector('[data-personal-bot-enter]');
  if (existing) existing.remove();
  if (!personalBotEligible(agent)) return false;
  const html = personalBotEntryHtml();
  const useBtn = document.getElementById('agent-use-btn');
  if (useBtn && useBtn.parentNode === host) useBtn.insertAdjacentHTML('beforebegin', html);
  else host.insertAdjacentHTML('afterbegin', html);
  return true;
}

async function openPersonalBotWorkbench(agentId, mode = 'latest') {
  const result = await window.cogseed.invoke('personal_bot.open', { agentId, mode });
  if (!result || result.ok === false) {
    throw new Error((result && result.error) || t('personal_bot.open_failed'));
  }
  const cid = result.conversation_id;
  if (!cid) throw new Error(t('personal_bot.open_failed'));
  // 主进程可能刚建了这条会话：先让侧栏读到它，否则按 cid 切过去会落在空列表上。
  if (result.created && typeof loadConversations === 'function') {
    await loadConversations().catch((error) => {
      _personalBotLog.warn('reload after opening personal bot failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  if (typeof setView === 'function') setView('conversation', cid);
  // boot.js 的 setView 已经会 sync 一次；这里在 new 模式下再多走一步，保证
  // 首次打开工作台就直接落到右侧任务面板。
  await openPersonalBotWorkbenchPane(cid).catch(() => false);
  return result;
}

function handlePersonalBotEntryClick(target) {
  if (!target || target.disabled) return false;
  const agentId = _personalBotEntryAgent && _personalBotEntryAgent.agent_id;
  if (!agentId) return false;
  target.disabled = true;
  openPersonalBotWorkbench(agentId, 'latest')
    .catch((error) => {
      _personalBotLog.warn('open personal bot failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      if (typeof uiToast === 'function') {
        uiToast(t('personal_bot.open_failed'), { variant: 'warning' });
      }
    })
    .finally(() => { target.disabled = false; });
  return true;
}

// ── Workbench pane ──────────────────────────────────────────────────────

const _personalBotPane = {
  cid: '',
  binding: null,     // { agentId, bot } | null
  tasks: [],
  rules: [],
  rulesError: '',
  routines: [],
  routinesError: '',
  peers: [],
  peersError: '',
  background: null,   // { scheduling, code } from personal_bot.background
  loading: false,
  error: '',
  // taskId → { loading, error, data }: evidence is read lazily per task because
  // it comes from the runtime session, not from the task record.
  evidence: {},
};

function _pbPaneEl(id) {
  return typeof document !== 'undefined' ? document.getElementById(id) : null;
}

function _pbEsc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 任务状态 → 共享 `uiStatusPill` 的语气。未知状态按中性处理。 */
function personalBotStatusTone(status) {
  // Tones come from the shared uiStatusPill set (success/attention/critical/
  // neutral/idle): a task that needs the user is "attention", a failure is
  // "critical", ordinary queued/running work is neutral.
  switch (status) {
    case 'completed': return 'success';
    case 'waiting_user': case 'recoverable': return 'attention';
    case 'failed': case 'cancelled': return 'critical';
    default: return 'neutral';
  }
}

function personalBotStatusLabel(status) {
  const key = `personal_bot.status.${status}`;
  const label = t(key);
  return label === key ? String(status || '') : label;
}

/** 执行设备：只有记录过设备才说得出是谁执行的。 */
function personalBotDeviceLabel(task) {
  if (!task || !task.deviceId) return t('personal_bot.device_unknown');
  return task.deviceIsCurrent ? t('personal_bot.device_this_machine') : t('personal_bot.device_other');
}

/** 证据区（纯函数）：页面、快照、逐文件发布结果，以及这次真的带入过的资产。 */
function personalBotEvidenceHtml(evidence, ctx) {
  const state = evidence || {};
  if (state.loading && !state.data) return _pbEsc(t('personal_bot.evidence_loading'));
  if (state.error) return _pbEsc(t('personal_bot.evidence_failed'));
  const data = state.data;
  if (!data) return '';
  if (data.unavailable) return _pbEsc(t('personal_bot.evidence_unavailable'));
  const pages = Array.isArray(data.pages) ? data.pages : [];
  const snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
  const publishes = Array.isArray(data.publishes) ? data.publishes : [];
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const delegation = data.delegation;
  if (!pages.length && !snapshots.length && !publishes.length && !assets.length && !delegation) {
    return _pbEsc(t('personal_bot.evidence_none'));
  }
  const rows = [];
  if (pages.length) {
    rows.push('<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.evidence_pages')) + '</div>');
    for (const page of pages) {
      rows.push('<div class="chat-side-workbench-meta"><span>' + _pbEsc(page.url) + '</span></div>');
    }
  }
  if (snapshots.length) {
    rows.push('<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.evidence_snapshots')) + '</div>');
    for (const shot of snapshots) {
      const label = shot.kind === 'screenshot'
        ? (shot.path ? String(shot.path).split(/[\\/]/).pop() : t('personal_bot.evidence_snapshot_unlabeled'))
        : t('personal_bot.evidence_snapshot_text');
      if (shot.kind === 'screenshot' && shot.path && shot.exists) {
        rows.push('<div>' + uiButton({
          label,
          role: 'ghost',
          size: 'sm',
          icon: 'file',
          attrs: { 'data-personal-bot-snapshot': shot.path, title: shot.path },
        }) + '</div>');
      } else {
        rows.push('<div class="chat-side-workbench-meta"><span>' + _pbEsc(label)
          + (shot.kind === 'screenshot' ? ' · ' + _pbEsc(t('personal_bot.evidence_file_missing')) : '')
          + '</span></div>');
      }
    }
  }
  if (publishes.length) {
    rows.push('<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.evidence_publishes')) + '</div>');
    for (const entry of publishes) {
      rows.push('<div class="chat-side-workbench-meta"><span>' + _pbEsc(entry.path) + '</span>'
        + uiStatusPill({ label: String(entry.status || ''), tone: entry.status === 'added' ? 'success' : entry.status === 'skipped' ? 'neutral' : 'critical' })
        + '</div>');
    }
  }
  if (delegation && delegation.peerId) {
    const stateKey = `personal_bot.delegation.${delegation.state}`;
    const stateLabel = t(stateKey);
    rows.push('<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.delegation_label')) + '</div>');
    rows.push('<div class="chat-side-workbench-meta"><span>' + _pbEsc(delegation.peerId) + '</span>'
      + uiStatusPill({
        label: stateLabel === stateKey ? String(delegation.state || '') : stateLabel,
        tone: delegation.state === 'delivered' ? 'success'
          : delegation.state === 'failed' ? 'critical'
            : delegation.state === 'cancelled' ? 'neutral' : 'attention',
      })
      + '</div>');
  }
  if (assets.length) {
    const context = ctx || {};
    const confirmed = context.confirmed || new Set();
    rows.push('<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.evidence_assets')) + '</div>');
    for (const asset of assets) {
      const key = `${asset.assetId}@${asset.assetVersion}`;
      const already = confirmed.has(key);
      rows.push('<div class="chat-side-workbench-meta"><span>' + _pbEsc(asset.assetId) + ' · ' + _pbEsc(asset.assetVersion) + '</span>'
        + (already
          ? uiStatusPill({ label: t('personal_bot.rule_active'), tone: 'success' })
          : uiButton({
            label: t('personal_bot.confirm_for_bot'),
            role: 'ghost',
            size: 'sm',
            attrs: {
              'data-personal-bot-confirm-rule': key,
              'data-personal-bot-rule-task': context.taskId || '',
              title: t('personal_bot.confirm_for_bot_hint'),
            },
          }))
        + '</div>');
    }
  }
  return rows.join('');
}

/** 单个任务卡（纯函数，便于直接断言）。 */
function personalBotTaskHtml(task, evidence, ctx) {
  if (!task || !task.taskId) return '';
  const outputs = Array.isArray(task.outputs) ? task.outputs : [];
  const outputItems = outputs.map((output) => (
    '<li>' + uiButton({
      label: String(output.name || ''),
      role: 'ghost',
      size: 'sm',
      icon: 'file',
      attrs: {
        'data-personal-bot-output': output.receiptRef || '',
        'data-personal-bot-task': task.taskId,
        title: output.name || '',
      },
    }) + '</li>'
  )).join('');
  return [
    '<div class="chat-side-workbench-task">',
    uiCard({
      bodyHtml: [
        '<div class="chat-side-workbench-task-head">',
        '<span class="chat-side-workbench-task-title">' + _pbEsc(task.title || task.taskId) + '</span>',
        uiStatusPill({ label: personalBotStatusLabel(task.status), tone: personalBotStatusTone(task.status) }),
        '</div>',
        '<div class="chat-side-workbench-meta">',
        '<span>' + _pbEsc(personalBotDeviceLabel(task)) + '</span>',
        task.updatedAt ? '<span>' + _pbEsc(String(task.updatedAt).replace('T', ' ').slice(0, 16)) + '</span>' : '',
        '</div>',
        outputItems
          ? '<ul class="chat-side-workbench-outputs">' + outputItems + '</ul>'
          : '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.outputs_empty')) + '</div>',
        (() => {
          const actions = task.actions || {};
          const buttons = [];
          if (actions.abort) {
            buttons.push(uiButton({
              label: t('personal_bot.action_stop'),
              role: 'danger',
              size: 'sm',
              attrs: { 'data-personal-bot-task-action': 'abort', 'data-personal-bot-task': task.taskId },
            }));
          }
          if (actions.retry) {
            buttons.push(uiButton({
              label: t('personal_bot.action_retry'),
              role: 'secondary',
              size: 'sm',
              attrs: { 'data-personal-bot-task-action': 'retry', 'data-personal-bot-task': task.taskId },
            }));
          }
          if (actions.resume) {
            buttons.push(uiButton({
              label: t('personal_bot.action_resume'),
              role: 'secondary',
              size: 'sm',
              attrs: { 'data-personal-bot-task-action': 'resume', 'data-personal-bot-task': task.taskId },
            }));
          }
          buttons.push(uiButton({
            label: t('personal_bot.evidence'),
            role: 'ghost',
            size: 'sm',
            attrs: { 'data-personal-bot-evidence': task.taskId, 'aria-expanded': evidence && evidence.data ? 'true' : 'false' },
          }));
          return buttons.join('');
        })(),
        '<div class="chat-side-workbench-evidence" data-personal-bot-evidence-body="' + _pbEsc(task.taskId) + '">'
          + personalBotEvidenceHtml(evidence, { ...(ctx || {}), taskId: task.taskId, title: task.title || '' }) + '</div>',
      ].join(''),
    }),
    '</div>',
  ].join('');
}

/** 例程区（纯函数）：这个 Bot 的例程、时区、漏跑策略与上次运行。 */
function personalBotRoutinesHtml(routines, state) {
  const list = Array.isArray(routines) ? routines : [];
  const snapshot = state || {};
  if (snapshot.routinesError) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.routines_failed')) + '</div>';
  }
  if (!list.length) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.routines_empty')) + '</div>';
  }
  return list.map((routine) => {
    const policyKey = `personal_bot.missed_${routine.missedRunPolicy}`;
    const policyLabel = t(policyKey);
    return [
      '<div class="chat-side-workbench-rule">',
      '<div class="chat-side-workbench-task-head">',
      '<span class="chat-side-workbench-task-title">' + _pbEsc(routine.title || routine.routineId) + '</span>',
      uiStatusPill({
        label: routine.pausedReason
          ? t(`personal_bot.routine_paused_${routine.pausedReason}`)
          : (routine.enabled ? t('personal_bot.routine_enabled') : t('personal_bot.routine_disabled')),
        tone: routine.pausedReason ? 'attention' : (routine.enabled ? 'success' : 'neutral'),
      }),
      '</div>',
      '<div class="chat-side-workbench-meta">',
      '<span>' + _pbEsc(routine.timezone || '') + '</span>',
      '<span>' + _pbEsc(policyLabel === policyKey ? String(routine.missedRunPolicy || '') : policyLabel) + '</span>',
      routine.lastRunAt
        ? '<span>' + _pbEsc(t('personal_bot.routine_last_run', { at: String(routine.lastRunAt).replace('T', ' ').slice(0, 16) })) + '</span>'
        : '<span>' + _pbEsc(t('personal_bot.routine_never_run')) + '</span>',
      routine.backgroundConfirmed ? '<span>' + _pbEsc(t('personal_bot.routine_background_ok')) + '</span>' : '',
      '</div>',
      (routine.enabled && routine.missedRunPolicy && routine.missedRunPolicy !== 'skip')
        ? uiButton({
          label: t('personal_bot.routine_replay'),
          role: 'ghost',
          size: 'sm',
          attrs: { 'data-personal-bot-replay-routine': routine.routineId },
        })
        : '',
      '</div>',
    ].join('');
  }).join('');
}

/**
 * 委派区（纯函数）：对端用按钮选，不引入需要 hydrate 的选择器。
 *
 * 载荷先由主进程预检（本机路径 / 私有资产会被拒），预检不过就不发；没有对端
 * 或没有任务时明确说明，而不是给一个点了没用的按钮。
 */
function personalBotDelegationHtml(state) {
  const snapshot = state || {};
  const peers = Array.isArray(snapshot.peers) ? snapshot.peers : [];
  const task = Array.isArray(snapshot.tasks) ? snapshot.tasks[0] : null;
  if (snapshot.peersError) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.delegation_peers_failed')) + '</div>';
  }
  if (!peers.length) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.delegation_no_peer')) + '</div>';
  }
  if (!task) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.delegation_no_task')) + '</div>';
  }
  const choices = peers.map((peer) => uiButton({
    label: t('personal_bot.delegation_send_to', { peer: peer.displayName || peer.agentId }),
    role: 'ghost',
    size: 'sm',
    attrs: { 'data-personal-bot-delegate': task.taskId, 'data-personal-bot-delegate-peer': peer.agentId },
  })).join('');
  return [
    '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.delegation_target', { task: task.title || task.taskId })) + '</div>',
    uiTextarea({
      id: 'personal-bot-delegation-message',
      rows: 3,
      value: '',
      placeholder: t('personal_bot.delegation_message_hint'),
      attrs: { 'data-personal-bot-delegation-message': '' },
    }),
    '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.delegation_pick_peer')) + '</div>',
    choices,
  ].join('');
}

/** 后台驻留能力一行（纯函数）：关窗口后到底还会不会继续调度。 */
function personalBotBackgroundHtml(capability) {
  const state = capability || null;
  if (!state || !state.code) return '';
  const key = `personal_bot.background.${state.code}`;
  const label = t(key);
  return '<div class="chat-side-workbench-meta">'
    + uiStatusPill({ label: label === key ? String(state.code) : label, tone: state.scheduling ? 'success' : 'neutral' })
    + '</div>';
}

/** 规则引用区（纯函数）：适用范围、确认版本、来源任务，可撤销。 *//** 规则引用区（纯函数）：适用范围、确认版本、来源任务，可撤销。 */
function personalBotRulesHtml(rules, state) {
  const list = Array.isArray(rules) ? rules : [];
  const snapshot = state || {};
  if (snapshot.rulesError) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.rules_failed')) + '</div>';
  }
  if (!list.length) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.rules_empty')) + '</div>';
  }
  return list.map((rule) => {
    const active = !rule.revokedAt;
    return [
      '<div class="chat-side-workbench-rule">',
      '<div class="chat-side-workbench-task-head">',
      '<span class="chat-side-workbench-task-title">' + _pbEsc(rule.purpose || rule.assetId) + '</span>',
      uiStatusPill({
        label: active ? t('personal_bot.rule_active') : t('personal_bot.rule_revoked'),
        tone: active ? 'success' : 'neutral',
      }),
      '</div>',
      '<div class="chat-side-workbench-meta">',
      '<span>' + _pbEsc(t('personal_bot.rule_version', { version: rule.assetVersion })) + '</span>',
      rule.sourceTaskId ? '<span>' + _pbEsc(t('personal_bot.rule_source', { task: rule.sourceTaskId })) + '</span>' : '',
      '</div>',
      active
        ? uiButton({
          label: t('personal_bot.rule_revoke'),
          role: 'ghost',
          size: 'sm',
          attrs: { 'data-personal-bot-revoke-rule': rule.ruleId, 'data-personal-bot-rule-agent': rule.agentId || '' },
        })
        : '',
      '</div>',
    ].join('');
  }).join('');
}

/** 面板正文（纯函数）。 *//** 面板正文（纯函数）。 */
function personalBotWorkbenchBodyHtml(state) {
  const snapshot = state || {};
  if (snapshot.loading && !(snapshot.tasks || []).length) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.loading')) + '</div>';
  }
  if (snapshot.error) {
    return '<div class="chat-side-workbench-meta">' + _pbEsc(t('personal_bot.load_failed')) + '</div>';
  }
  if (!snapshot.binding) {
    return uiEmptyState({ title: t('personal_bot.pane_unbound') });
  }
  const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
  const evidence = snapshot.evidence || {};
  const confirmedRules = new Set((Array.isArray(snapshot.rules) ? snapshot.rules : [])
    .filter((rule) => !rule.revokedAt)
    .map((rule) => `${rule.assetId}@${rule.assetVersion}`));
  // 没有任务不代表没有别的可看：规则、例程和后台能力仍要显示。
  const tasksHtml = tasks.length
    ? tasks.map((task) => personalBotTaskHtml(task, evidence[task.taskId], { confirmed: confirmedRules })).join('')
    : uiEmptyState({ title: t('personal_bot.tasks_empty') });
  const rulesSection = [
    '<div class="chat-side-workbench-section">',
    '<div class="chat-side-workbench-section-title">' + _pbEsc(t('personal_bot.rules_title')) + '</div>',
    personalBotRulesHtml(snapshot.rules, snapshot),
    '</div>',
  ].join('');
  const routinesSection = [
    '<div class="chat-side-workbench-section">',
    '<div class="chat-side-workbench-section-title">' + _pbEsc(t('personal_bot.routines_title')) + '</div>',
    personalBotRoutinesHtml(snapshot.routines, snapshot),
    '</div>',
  ].join('');
  const delegationSection = [
    '<div class="chat-side-workbench-section">',
    '<div class="chat-side-workbench-section-title">' + _pbEsc(t('personal_bot.delegation_title')) + '</div>',
    personalBotDelegationHtml(snapshot),
    '</div>',
  ].join('');
  const backgroundSection = personalBotBackgroundHtml(snapshot.background);
  return tasksHtml + rulesSection + routinesSection + delegationSection + backgroundSection;
}

function _pbRenderPane() {
  const body = _pbPaneEl('chat-side-workbench-body');
  if (body) body.innerHTML = personalBotWorkbenchBodyHtml(_personalBotPane);
  const name = _pbPaneEl('chat-side-workbench-name');
  if (name) {
    const bot = _personalBotPane.binding && _personalBotPane.binding.bot;
    name.textContent = bot ? bot.name : t('personal_bot.workbench_tab');
  }
  const tools = _pbPaneEl('chat-side-workbench-tools');
  if (tools) {
    tools.innerHTML = uiButton({
      label: t('personal_bot.refresh'),
      role: 'ghost',
      size: 'sm',
      icon: 'refresh',
      attrs: { 'data-personal-bot-refresh': '' },
    });
  }
  const panel = _pbPaneEl('chat-side-workbench');
  if (panel && typeof applyDomI18n === 'function') applyDomI18n(panel);
}

/** 读绑定（一次 IPC），非个人 Bot 会话直接收起标签。 */
async function syncPersonalBotWorkbench(cid) {
  const target = cid || (typeof currentCid === 'string' ? currentCid : '');
  _personalBotPane.cid = target || '';
  if (!target || !window.cogseed || typeof window.cogseed.invoke !== 'function') {
    _setPersonalBotPaneAvailable(false);
    return;
  }
  let binding = null;
  try {
    const res = await window.cogseed.invoke('personal_bot.binding', { cid: target });
    binding = res && res.ok !== false && res.binding ? res.binding : null;
  } catch (error) {
    _personalBotLog.warn('personal bot binding lookup failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (_personalBotPane.cid !== target) return;   // 期间切走了会话
  _personalBotPane.binding = binding;
  _personalBotPane.tasks = [];
  _personalBotPane.error = '';
  _personalBotPane.evidence = {};
  _personalBotPane.rules = [];
  _personalBotPane.rulesError = '';
  _personalBotPane.routines = [];
  _personalBotPane.routinesError = '';
  _personalBotPane.peers = [];
  _personalBotPane.peersError = '';
  _personalBotPane.background = null;
  _setPersonalBotPaneAvailable(!!binding);
  if (!binding) { _pbRenderPane(); return; }
  await refreshPersonalBotWorkbench();
  void refreshPersonalBotRoutines();
  void refreshPersonalBotDelegationPeers();
  void refreshPersonalBotBackground();
}

/** 可委派的对端：读既有注册表，桥未启动时为空。 */
async function refreshPersonalBotDelegationPeers() {
  try {
    const res = await window.cogseed.invoke('personal_bot.delegation_peers', {});
    _personalBotPane.peers = res && res.ok !== false && Array.isArray(res.peers) ? res.peers : [];
    _personalBotPane.peersError = '';
  } catch (error) {
    _personalBotPane.peersError = error instanceof Error ? error.message : String(error);
    _personalBotPane.peers = [];
  }
  _pbRenderPane();
}

/** 把这条会话的最近一个任务委派给选中的对端（先预检载荷，再发送）。 */
async function delegatePersonalBotTask(taskId, peerId) {
  if (!taskId || !peerId) return false;
  const box = document.querySelector('[data-personal-bot-delegation-message]');
  const message = box && typeof box.value === 'string' ? box.value.trim() : '';
  if (!message) {
    if (typeof uiToast === 'function') uiToast(t('personal_bot.delegation_message_required'), { variant: 'warning' });
    return false;
  }
  try {
    const check = await window.cogseed.invoke('personal_bot.delegation_payload', { payload: { message } });
    if (!check || check.ok === false) {
      if (typeof uiToast === 'function') uiToast(t('personal_bot.delegation_payload_rejected'), { variant: 'warning' });
      return false;
    }
    const res = await window.cogseed.invoke('personal_bot.delegate', {
      parentTaskId: taskId, peerId, message, purpose: t('personal_bot.delegation_purpose'),
    });
    if (!res || res.ok === false) {
      const code = (res && res.error) || 'delegate_failed';
      if (typeof uiToast === 'function') {
        uiToast(code === 'peer_unavailable' ? t('personal_bot.delegation_peer_gone') : t('personal_bot.delegation_failed'), { variant: 'warning' });
      }
      return false;
    }
  } catch (error) {
    _personalBotLog.warn('personal bot delegation failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (typeof uiToast === 'function') uiToast(t('personal_bot.delegation_failed'), { variant: 'warning' });
    return false;
  }
  if (typeof uiToast === 'function') uiToast(t('personal_bot.delegation_sent'), { variant: 'success' });
  return true;
}

/** 例程与规则同源（都属于这个 Bot），失败只影响这一段。 */
async function refreshPersonalBotRoutines() {
  const binding = _personalBotPane.binding;
  if (!binding) return;
  const agentId = binding.agentId;
  try {
    const res = await window.cogseed.invoke('personal_bot.routines', { agentId });
    if (_personalBotPane.binding && _personalBotPane.binding.agentId !== agentId) return;
    _personalBotPane.routines = res && res.ok !== false && Array.isArray(res.routines) ? res.routines : [];
    _personalBotPane.routinesError = '';
  } catch (error) {
    _personalBotPane.routinesError = error instanceof Error ? error.message : String(error);
    _personalBotPane.routines = [];
  }
  _pbRenderPane();
}

/** 能力只读一次：它回答的是"整台机器现在能不能后台调度"，与具体任务无关。 */
async function refreshPersonalBotBackground() {
  try {
    const res = await window.cogseed.invoke('personal_bot.background', {});
    if (!res || res.ok === false) return;
    _personalBotPane.background = { scheduling: res.scheduling === true, code: String(res.code || '') };
    _pbRenderPane();
  } catch (error) {
    _personalBotLog.warn('personal bot background capability failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function refreshPersonalBotWorkbench() {
  const cid = _personalBotPane.cid;
  if (!cid || !_personalBotPane.binding) return;
  _personalBotPane.loading = true;
  _pbRenderPane();
  try {
    const res = await window.cogseed.invoke('cogseed.task.conversation', { conversationId: cid, limit: 20 });
    if (_personalBotPane.cid !== cid) return;
    if (!res || res.ok === false) throw new Error((res && res.error) || 'task projection failed');
    _personalBotPane.tasks = Array.isArray(res.tasks) ? res.tasks : [];
    _personalBotPane.error = '';
  } catch (error) {
    _personalBotPane.error = error instanceof Error ? error.message : String(error);
    _personalBotPane.tasks = [];
  } finally {
    if (_personalBotPane.cid === cid) {
      _personalBotPane.loading = false;
      _pbRenderPane();
    }
  }
  await refreshPersonalBotRules();
}

/** 规则引用与任务一样按 Bot 读；失败只影响这一段。 */
async function refreshPersonalBotRules() {
  const binding = _personalBotPane.binding;
  if (!binding) return;
  const agentId = binding.agentId;
  try {
    const res = await window.cogseed.invoke('personal_bot.list_rules', { agentId });
    if (_personalBotPane.binding && _personalBotPane.binding.agentId !== agentId) return;
    _personalBotPane.rules = res && res.ok !== false && Array.isArray(res.rules) ? res.rules : [];
    _personalBotPane.rulesError = '';
  } catch (error) {
    _personalBotPane.rulesError = error instanceof Error ? error.message : String(error);
    _personalBotPane.rules = [];
  }
  _pbRenderPane();
}

/**
 * 把"这次任务实际带入的某个资产版本"确认为这个 Bot 的规则。
 *
 * 证据来自注入回执，所以用户确认的版本就是这次跑的版本；适用范围取来源任务
 * 标题，来源任务 ID 一并存下，之后回查得到。
 */
async function confirmPersonalBotRuleFromEvidence(taskId, key) {
  const binding = _personalBotPane.binding;
  if (!binding || !key) return false;
  const at = key.lastIndexOf('@');
  const assetId = at > 0 ? key.slice(0, at) : '';
  const assetVersion = at > 0 ? key.slice(at + 1) : '';
  if (!assetId || !assetVersion) return false;
  const task = (Array.isArray(_personalBotPane.tasks) ? _personalBotPane.tasks : [])
    .find((item) => item.taskId === taskId);
  try {
    const res = await window.cogseed.invoke('personal_bot.confirm_rule', {
      agentId: binding.agentId,
      assetId,
      assetVersion,
      purpose: (task && task.title) || t('personal_bot.rule_default_purpose'),
      sourceTaskId: taskId,
    });
    if (!res || res.ok === false) throw new Error((res && res.error) || 'confirm failed');
  } catch (error) {
    _personalBotLog.warn('confirm personal bot rule failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (typeof uiToast === 'function') uiToast(t('personal_bot.rule_confirm_failed'), { variant: 'warning' });
    return false;
  }
  await refreshPersonalBotRules();
  if (typeof uiToast === 'function') uiToast(t('personal_bot.rule_confirmed'), { variant: 'success' });
  return true;
}

/**
 * 补跑最近一次漏掉的触发点。
 *
 * 先问主进程有没有可补的点：没有就明说没有，不猜一个时间去跑。真正补跑仍
 * 走带账本约束的 `personal_bot.replay_routine`。
 */
async function replayPersonalBotRoutine(routineId) {
  if (!routineId) return false;
  const binding = _personalBotPane.binding;
  if (!binding) return false;
  if (typeof uiConfirm === 'function') {
    const ok = await uiConfirm(t('personal_bot.routine_replay_confirm')).catch(() => false);
    if (!ok) return false;
  }
  try {
    const candidate = await window.cogseed.invoke('personal_bot.replay_candidate', { routineId });
    if (!candidate || candidate.ok === false) throw new Error((candidate && candidate.error) || 'candidate failed');
    const plannedAtUtc = candidate.plannedAtUtc || '';
    if (!plannedAtUtc) {
      if (typeof uiToast === 'function') uiToast(t('personal_bot.routine_replay_none'), { variant: 'warning' });
      return false;
    }
    const res = await window.cogseed.invoke('personal_bot.replay_routine', { routineId, plannedAtUtc });
    if (!res || res.ok === false) throw new Error((res && res.error) || 'replay failed');
    if (typeof uiToast === 'function') uiToast(t('personal_bot.routine_replay_done'), { variant: 'success' });
  } catch (error) {
    _personalBotLog.warn('replay personal bot routine failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (typeof uiToast === 'function') uiToast(t('personal_bot.routine_replay_failed'), { variant: 'warning' });
    return false;
  }
  await refreshPersonalBotRoutines();
  await refreshPersonalBotWorkbench();
  return true;
}

async function revokePersonalBotRule(ruleId) {
  const binding = _personalBotPane.binding;
  const rule = (_personalBotPane.rules || []).find((item) => item.ruleId === ruleId);
  if (!binding || !rule) return false;
  if (typeof uiConfirm === 'function') {
    const ok = await uiConfirm(t('personal_bot.rule_revoke_confirm', { purpose: rule.purpose || rule.assetId }))
      .catch(() => false);
    if (!ok) return false;
  }
  try {
    const res = await window.cogseed.invoke('personal_bot.revoke_rule', { agentId: binding.agentId, ruleId });
    if (!res || res.ok === false) throw new Error((res && res.error) || 'revoke failed');
  } catch (error) {
    _personalBotLog.warn('revoke personal bot rule failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (typeof uiToast === 'function') uiToast(t('personal_bot.rule_revoke_failed'), { variant: 'warning' });
    return false;
  }
  await refreshPersonalBotRules();
  return true;
}

function openPersonalBotWorkbenchPane(cid) {
  return syncPersonalBotWorkbench(cid).then(() => {
    if (!_personalBotPane.binding) return false;
    if (typeof setSideTabAvailable === 'function') setSideTabAvailable('workbench', true);
    if (typeof activateSidePane === 'function') activateSidePane('workbench');
    return true;
  });
}

function _setPersonalBotPaneAvailable(available) {
  if (typeof setSideTabAvailable === 'function') setSideTabAvailable('workbench', available);
}

/**
 * 任务操作（停止 / 重试 / 恢复）走既有的 `cogseed.task.action`。
 *
 * 停止在拿到执行端确认之前不能自称已取消：请求发出后只刷新列表，状态仍由
 * 任务记录决定。
 */
async function runPersonalBotTaskAction(taskId, action) {
  if (!taskId || !action) return false;
  if (action === 'abort') {
    if (typeof uiConfirm === 'function') {
      const ok = await uiConfirm(t('personal_bot.action_stop_confirm')).catch(() => false);
      if (!ok) return false;
    }
  }
  try {
    const res = await window.cogseed.invoke('cogseed.task.action', { taskId, action });
    if (!res || res.ok === false) throw new Error((res && res.error) || 'task action failed');
  } catch (error) {
    _personalBotLog.warn('personal bot task action failed', {
      action,
      error: error instanceof Error ? error.message : String(error),
    });
    if (typeof uiToast === 'function') uiToast(t('personal_bot.action_failed'), { variant: 'warning' });
    return false;
  }
  await refreshPersonalBotWorkbench();
  return true;
}

/** 懒读一个任务的执行证据（runtime session 里的工具调用，不在任务行上）。 */
async function loadPersonalBotEvidence(taskId) {
  if (!taskId) return;
  const current = _personalBotPane.evidence[taskId] || {};
  if (current.data) {
    // 再点一次收起：数据留着，避免反复读盘。
    delete _personalBotPane.evidence[taskId];
    _pbRenderPane();
    return;
  }
  if (current.loading) return;
  _personalBotPane.evidence[taskId] = { loading: true };
  _pbRenderPane();
  try {
    const res = await window.cogseed.invoke('cogseed.task.evidence', { taskId });
    if (!res || res.ok === false) throw new Error((res && res.error) || 'evidence failed');
    _personalBotPane.evidence[taskId] = { data: res };
  } catch (error) {
    _personalBotPane.evidence[taskId] = { error: error instanceof Error ? error.message : String(error) };
  } finally {
    _pbRenderPane();
  }
}

function _pbFindOutput(taskId, receiptRef) {
  const tasks = Array.isArray(_personalBotPane.tasks) ? _personalBotPane.tasks : [];
  const task = tasks.find((item) => item.taskId === taskId);
  const outputs = task && Array.isArray(task.outputs) ? task.outputs : [];
  return outputs.find((output) => output.receiptRef === receiptRef) || null;
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', (event) => {
    const target = event && event.target && typeof event.target.closest === 'function' ? event.target : null;
    if (!target) return;
    const entry = target.closest('[data-personal-bot-enter]');
    if (entry) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      handlePersonalBotEntryClick(entry);
      return;
    }
    const refresh = target.closest('[data-personal-bot-refresh]');
    if (refresh) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      void refreshPersonalBotWorkbench();
      return;
    }
    const confirmRule = target.closest('[data-personal-bot-confirm-rule]');
    if (confirmRule) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      void confirmPersonalBotRuleFromEvidence(
        confirmRule.getAttribute('data-personal-bot-rule-task') || '',
        confirmRule.getAttribute('data-personal-bot-confirm-rule') || '',
      );
      return;
    }
    const delegate = target.closest('[data-personal-bot-delegate]');
    if (delegate) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      void delegatePersonalBotTask(
        delegate.getAttribute('data-personal-bot-delegate') || '',
        delegate.getAttribute('data-personal-bot-delegate-peer') || '',
      );
      return;
    }
    const replay = target.closest('[data-personal-bot-replay-routine]');
    if (replay) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      void replayPersonalBotRoutine(replay.getAttribute('data-personal-bot-replay-routine') || '');
      return;
    }
    const revoke = target.closest('[data-personal-bot-revoke-rule]');
    if (revoke) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      void revokePersonalBotRule(revoke.getAttribute('data-personal-bot-revoke-rule') || '');
      return;
    }
    const taskAction = target.closest('[data-personal-bot-task-action]');
    if (taskAction) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      void runPersonalBotTaskAction(
        taskAction.getAttribute('data-personal-bot-task') || '',
        taskAction.getAttribute('data-personal-bot-task-action') || '',
      );
      return;
    }
    const evidence = target.closest('[data-personal-bot-evidence]');
    if (evidence) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      void loadPersonalBotEvidence(evidence.getAttribute('data-personal-bot-evidence') || '');
      return;
    }
    const snapshot = target.closest('[data-personal-bot-snapshot]');
    if (snapshot) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      const file = snapshot.getAttribute('data-personal-bot-snapshot') || '';
      if (file && typeof window.openSideBrowser === 'function') window.openSideBrowser(file, '');
      return;
    }
    const output = target.closest('[data-personal-bot-output]');
    if (output) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      const found = _pbFindOutput(
        output.getAttribute('data-personal-bot-task') || '',
        output.getAttribute('data-personal-bot-output') || '',
      );
      if (found && found.realPath && typeof window.openSideBrowser === 'function') {
        window.openSideBrowser(found.realPath, found.name || '');
      } else if (typeof uiToast === 'function') {
        uiToast(t('personal_bot.output_unavailable'), { variant: 'warning' });
      }
    }
  });
}

/** 任务状态是异步变的：订阅既有的会话消息推送，命中当前会话就刷新任务列表。 */
let _pbRefreshTimer = null;
function _pbScheduleRefresh() {
  if (_pbRefreshTimer) return;
  _pbRefreshTimer = setTimeout(() => {
    _pbRefreshTimer = null;
    if (_personalBotPane.binding) void refreshPersonalBotWorkbench();
  }, 400);
}

if (typeof window !== 'undefined' && window.cogseed && typeof window.cogseed.onPushEvent === 'function') {
  try {
    window.cogseed.onPushEvent('conversations:updated', (info) => {
      if (!info || !info.cid || info.cid !== _personalBotPane.cid) return;
      _pbScheduleRefresh();
    });
  } catch (error) {
    _personalBotLog.warn('personal bot live refresh unavailable', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

if (typeof document !== 'undefined') {
  if (typeof registerSidePane === 'function') {
    registerSidePane('workbench', {
      paneElId: 'chat-side-workbench',
      onActivate: () => { void refreshPersonalBotWorkbench(); },
    });
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('i18n-change', () => {
    if (_personalBotEntryAgent) renderPersonalBotEntry(_personalBotEntryAgent);
    _pbRenderPane();
  });
  window.renderPersonalBotEntry = renderPersonalBotEntry;
  window.openPersonalBotWorkbench = openPersonalBotWorkbench;
  window.syncPersonalBotWorkbench = syncPersonalBotWorkbench;
  window.openPersonalBotWorkbenchPane = openPersonalBotWorkbenchPane;
  window.refreshPersonalBotWorkbench = refreshPersonalBotWorkbench;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    personalBotEligible,
    personalBotEntryHtml,
    renderPersonalBotEntry,
    handlePersonalBotEntryClick,
    personalBotStatusTone,
    personalBotStatusLabel,
    personalBotDeviceLabel,
    personalBotTaskHtml,
    personalBotEvidenceHtml,
    personalBotRulesHtml,
    personalBotRoutinesHtml,
    personalBotBackgroundHtml,
    personalBotDelegationHtml,
    replayPersonalBotRoutine,
    delegatePersonalBotTask,
    runPersonalBotTaskAction,
    confirmPersonalBotRuleFromEvidence,
    personalBotWorkbenchBodyHtml,
  };
}
