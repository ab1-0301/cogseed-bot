// 个人 Bot 本地工作台入口（P0-A1）。
//
// 只做两件事：在智能体详情页给出「进入个人工作台」的显式入口，以及把
// 主进程解析出的会话切过去。入口用共享 `uiButton(...)` 渲染进既有
// `.detail-actions` 宿主（registry `S4-PV-001` 记录范围），不新增原始控件；
// 资格判定只决定显示，真正的授权结论来自主进程，渲染层不复制规则。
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

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', (event) => {
    const trigger = event && event.target && typeof event.target.closest === 'function'
      ? event.target.closest('[data-personal-bot-enter]')
      : null;
    if (!trigger) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    handlePersonalBotEntryClick(trigger);
  });
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('i18n-change', () => {
    if (_personalBotEntryAgent) renderPersonalBotEntry(_personalBotEntryAgent);
  });
  window.renderPersonalBotEntry = renderPersonalBotEntry;
  window.openPersonalBotWorkbench = openPersonalBotWorkbench;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    personalBotEligible,
    personalBotEntryHtml,
    renderPersonalBotEntry,
    handlePersonalBotEntryClick,
  };
}
