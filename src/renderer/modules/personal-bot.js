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

/** 与主进程 `source === 'custom'` + 原生 Runtime 判定一致；主进程仍会再校验。 */
function personalBotEligible(agent) {
  if (!agent || !agent.agent_id) return false;
  if (agent.source !== 'custom') return false;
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
  loading: false,
  error: '',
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

/** 单个任务卡（纯函数，便于直接断言）。 */
function personalBotTaskHtml(task) {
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
      ].join(''),
    }),
    '</div>',
  ].join('');
}

/** 面板正文（纯函数）。 */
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
  if (!tasks.length) {
    return uiEmptyState({ title: t('personal_bot.tasks_empty') });
  }
  return tasks.map(personalBotTaskHtml).join('');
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
  _setPersonalBotPaneAvailable(!!binding);
  if (!binding) { _pbRenderPane(); return; }
  await refreshPersonalBotWorkbench();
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
    personalBotWorkbenchBodyHtml,
  };
}
