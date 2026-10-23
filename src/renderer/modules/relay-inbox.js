/**
 * A2A relay inbox (H-04) — the receiving end, on screen.
 *
 * The hub hands us cross-side messages; main consumes them (the relay deletes on
 * delivery, so it can only have one reader) and pushes them here on `a2a:relay`.
 * This module paints them above the composer with the marks the product requires:
 * 「对方可见」on every cross-side message and「X 的助理」for a reply from the peer's
 * assistant.
 *
 * The strip is also where the reception decision becomes visible (AC-04/05): a
 * first question from a contact waits for「确认接待」, and once the receiver has
 * accepted, the assistant answers on its own — the strip says so and offers no
 * reply button, because the answer is already being produced in the conversation.
 * Deciding and running both live in main (`a2a.relay-pump` / `a2a.reception.*`);
 * this module only asks and paints, so nothing here can widen what the assistant
 * may do.
 *
 * Kept as its own strip rather than mixed into the transcript: the transcript is
 * owned by the group-chat renderer, and injecting into it from a push handler would
 * fight with its ordering rules. The reception conversation itself carries the
 * exchange (peer question + assistant answer as real bubbles).
 */
(function () {
  'use strict';

  const root = typeof window !== 'undefined' ? window : globalThis;
  const MAX_ROWS = 20;
  /** 每条消息的接待状态：waiting/answering/answered/failed/ignored/answered_by_me。 */
  const RELAY_STATES = ['waiting', 'answering', 'answered', 'failed', 'ignored', 'answered_by_me'];
  let messages = [];
  let unsubscribe = null;

  function tr(key, fallback) {
    try {
      if (typeof root.t === 'function') {
        const value = root.t(key);
        if (value && value !== key) return String(value);
      }
    } catch (_) { /* i18n 未加载 */ }
    return fallback;
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function host() {
    return typeof document !== 'undefined' ? document.getElementById('a2a-relay-strip') : null;
  }

  function api() {
    const bridge = root.cogseed;
    return bridge && typeof bridge.invoke === 'function' ? bridge : null;
  }

  function icon(name) {
    return typeof root.uiIconHtml === 'function' ? root.uiIconHtml(name) : '';
  }

  /** 只有共享按钮存在时才渲染动作：没有共享原语就不手写控件（Renderer 结构策略）。 */
  function button(label, attrs, role) {
    if (typeof root.uiButton !== 'function') return '';
    return root.uiButton({ label, role: role || 'secondary', size: 'sm', attrs });
  }

  /** 状态行：接待进行到哪一步（AC-04/05），统一用共享的状态胶囊。 */
  function stateLine(message) {
    const state = message.relayState;
    if (!state || state === 'ignored') return '';
    const map = {
      waiting: ['a2a.reception.awaiting', '等你确认是否接待', 'warning'],
      answering: ['a2a.reception.answering', '助理正在回答', 'info'],
      answered: ['a2a.reception.answered', '助理已回复', 'success'],
      failed: ['a2a.reception.failed', '没能回答', 'danger'],
      answered_by_me: ['a2a.reception.answered_by_me', '已回复', 'success'],
    };
    const entry = map[state];
    if (!entry) return '';
    const label = tr(entry[0], entry[1]);
    if (typeof root.uiStatusPill === 'function') {
      return root.uiStatusPill({
        label,
        tone: entry[2],
        attrs: { 'data-a2a-reception-state': state },
      });
    }
    // 共享胶囊不可用时只写文字，不另造一种视觉变体。
    return `<span class="a2a-relay-state" role="status">${esc(label)}</span>`;
  }

  /** 问题行带接待动作；已经交给助理的就不再给人工回话入口（避免双重回答）。 */
  function questionActions(message) {
    if (message.kind !== 'question') return '';
    const state = message.relayState;
    if (state === 'answering' || state === 'answered' || state === 'answered_by_me' || state === 'ignored') return '';
    const buttons = [];
    if (state === 'waiting') {
      buttons.push(button(tr('a2a.reception.confirm', '确认接待'), {
        'data-relay-confirm': message.messageId, 'data-a2a-reception-action': 'confirm',
      }, 'primary'));
    }
    buttons.push(button(tr('a2a.reception.direct_reply', '直接回复'), {
      'data-relay-reply': message.messageId, 'data-a2a-reception-action': 'reply',
    }));
    if (state === 'waiting') {
      buttons.push(button(tr('a2a.reception.decline', '暂不接待'), {
        'data-relay-skip': message.messageId, 'data-a2a-reception-action': 'decline',
      }));
    }
    return `<div class="a2a-relay-actions">${buttons.join('')}</div>`;
  }

  function rowHtml(message, opts = {}) {
    const inline = opts.inline === true;
    const marks = root.a2aMessageMarks;
    const source = message.kind === 'answer'
      ? (marks ? marks.sourceLabel('remote', message.fromName || '') : '')
      : (marks ? marks.sourceLabel('peer', message.fromName || '') : '');
    // sourceLabel 自带「对方可见」；下面再补一次会重复两枚，剥掉后统一在行尾给一次。
    const badge = marks ? marks.visBadge() : '';
    const sourceOnly = String(source).replace(/<span class="a2a-vis"[\s\S]*?<\/span>/g, '');
    // 已处理的条目压成两行；等本人确认的问题保留全文——判定要看完整问题。
    // 已在当前会话里（transcript 已经把问题显示出来）时不再重复正文。
    const compact = !!message.relayState && message.relayState !== 'waiting';
    return `<div class="a2a-relay-row${compact ? ' is-compact' : ''}" data-relay-message="${esc(message.messageId)}" data-relay-state="${esc(message.relayState || '')}"${message.conversationId ? ` data-relay-cid="${esc(message.conversationId)}"` : ''} title="${esc(tr('a2a.relay.open_hint', '打开这条会话'))}">
        ${sourceOnly}
        ${badge}
        ${stateLine(message)}
        ${questionActions(message)}
        ${message.conversationId && !inline
          ? button(tr('a2a.relay.open', '打开会话'), {
            'data-relay-open': message.messageId, 'data-relay-open-cid': message.conversationId,
          })
          : ''}
        ${inline ? '' : `<div class="a2a-relay-body">${esc(message.text)}</div>`}
      </div>`;
  }

  let viewCid = null;
  function currentConversationId() {
    if (viewCid !== null) return viewCid;
    try {
      return typeof root.getCurrentConversationId === 'function' ? String(root.getCurrentConversationId() || '') : '';
    } catch (_) {
      return '';
    }
  }

  function render() {
    const el = host();
    if (!el) return;
    const openCid = currentConversationId();
    // 当前会话里已经能看到问答气泡的，收件箱不再重复一遍（只留别的会话的）。
    // 例外：等本人确认的那条必须一直显示——「确认接待」只在这里，藏掉就等于
    // 打开会话后无处可确认。
    const visible = messages.filter((row) => row.relayState !== 'ignored'
      && (row.relayState === 'waiting' || !(openCid && row.conversationId === openCid)));
    if (!visible.length) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    el.innerHTML = `<div class="a2a-relay-strip" role="log" aria-live="polite">
      <div class="a2a-relay-head"><span class="a2a-relay-title">${esc(tr('a2a.relay.title', '来自对方的消息'))}</span></div>
      ${visible.map((row) => rowHtml(row, { inline: !!openCid && row.conversationId === openCid })).join('')}
    </div>`;
    bind(el);
  }

  function bind(el) {
    // 整行可点：跳到这条消息所属的 A2A 会话（会话里才是完整问答），并把这一行收起。
    el.querySelectorAll('[data-relay-open]').forEach((node) => node.addEventListener('click', (event) => {
      event.stopPropagation();
      const cid = node.getAttribute('data-relay-open-cid');
      if (!cid) return;
      try {
        if (typeof root.setView === 'function') root.setView('conversation', cid);
      } catch (_) { /* 视图切换失败不影响收起 */ }
      drop(node.getAttribute('data-relay-open'));
    }));
    el.querySelectorAll('[data-relay-cid]').forEach((node) => {
      node.addEventListener('click', () => {
        const cid = node.getAttribute('data-relay-cid');
        const messageId = node.getAttribute('data-relay-message');
        if (!cid) return;
        try {
          if (typeof root.setView === 'function') root.setView('conversation', cid);
        } catch (_) { /* 视图切换失败不影响收起 */ }
        if (messageId) drop(messageId);
      });
    });
    const stop = (fn) => (node) => node.addEventListener('click', (event) => {
      event.stopPropagation();
      fn(node);
    });
    el.querySelectorAll('[data-relay-reply]').forEach(stop((node) => { void reply(node.getAttribute('data-relay-reply')); }));
    el.querySelectorAll('[data-relay-confirm]').forEach(stop((node) => { void confirmReception(node.getAttribute('data-relay-confirm')); }));
    el.querySelectorAll('[data-relay-skip]').forEach(stop((node) => { void declineReception(node.getAttribute('data-relay-skip')); }));
  }

  function setState(messageId, state, extra) {
    if (!RELAY_STATES.includes(state)) return;
    messages = messages.map((row) => (
      row.messageId === messageId ? { ...row, ...(extra || {}), relayState: state } : row
    ));
    render();
  }

  /** 终态条目放久了自己离场，收件箱不留一堆已经处理过的历史。 */
  const SETTLED_TTL_MS = 30 * 60 * 1000;
  function pruneSettled(now = Date.now()) {
    const before = messages.length;
    messages = messages.filter((row) => {
      if (!row.relayState || row.relayState === 'waiting' || row.relayState === 'answering') return true;
      const at = Date.parse(String(row.createdAt || ''));
      return !Number.isFinite(at) || now - at < SETTLED_TTL_MS;
    });
    return before !== messages.length;
  }

  function drop(messageId) {
    messages = messages.filter((row) => row.messageId !== messageId);
    render();
  }

  function find(messageId) {
    return messages.find((row) => row.messageId === messageId) || null;
  }

  /**
   * 主进程说「这条问题来了」：等本人确认就显示动作，已经交给助理就显示进行中。
   * 决策在主进程（`relay-pump`），这里只照着画。
   */
  function upsert(message, state, extra) {
    const existing = find(message.messageId);
    if (existing) {
      setState(message.messageId, state, extra);
      return;
    }
    messages = [...messages, { ...message, ...(extra || {}), relayState: state }].slice(-MAX_ROWS);
    render();
  }

  /** 直接回复：本人自己给答案（AC-04 的人工路径，仍然只经 Hub relay）。 */
  async function reply(messageId) {
    const bridge = api();
    const message = find(messageId);
    if (!bridge || !message) return;
    if (typeof root.uiPrompt !== 'function') return;
    const text = await root.uiPrompt(tr('a2a.relay.reply_prompt', '回复对方'), '');
    if (!text) return;
    const sent = await bridge.invoke('a2a.relay.send', {
      to: message.fromAccount,
      conversationId: message.conversationId,
      kind: 'answer',
      text: String(text),
    });
    if (sent && sent.sent) setState(messageId, 'answered_by_me');
  }

  /**
   * 可接访的助理候选：空值＝CogSeed 自己的助理（默认），其余是用户自己的 Agent。
   * 只列 `agents.list` 返回的已启用 Agent——外接 CLI 由主进程再挡一次（不进 L2 不接访）。
   */
  async function receptionAgentOptions(selected) {
    const bridge = api();
    let rows = [];
    if (bridge) {
      try {
        const res = await bridge.invoke('agents.list', { summary: true });
        rows = (res && res.agents) || [];
      } catch (_) { /* 取不到就只留默认项 */ }
    }
    const options = [{
      value: '',
      label: tr('a2a.reception.assistant_default', 'CogSeed 助理（默认）'),
    }];
    // 只有内进程 Agent 能接访（外部 CLI/网关会被主进程拒绝）：先在候选里滤掉，
    // 免得用户从四十多项里挑一个提交后才被告知不能用。
    const kindOf = (row) => String(row && row.runtime && row.runtime.kind ? row.runtime.kind : '');
    const eligible = (row) => !!row
      && row.enabled !== false
      && kindOf(row) !== 'cli'
      && kindOf(row) !== 'p3394-gateway';
    const sorted = rows.filter(eligible).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    for (const row of sorted) {
      const value = String((row && row.agent_id) || '');
      if (!value) continue;
      options.push({ value, label: String(row.name || value) });
    }
    const chosen = String(selected || '');
    if (chosen && !options.some((option) => option.value === chosen)) {
      options.push({ value: chosen, label: chosen });
    }
    return options;
  }

  /** 助理字段：选择谁来接待这次来访。 */
  function assistantField(options) {
    if (typeof root.uiField !== 'function' || typeof root.uiSelect !== 'function') return '';
    return root.uiField({
      id: 'a2a-reception-assistant',
      label: tr('a2a.reception.assistant', '由谁接待'),
      hint: tr('a2a.reception.assistant_hint', '只有本机 Agent 可以接待；外部 CLI Agent 不会接访。'),
      showRequirement: false,
      control: {
        kind: 'select',
        native: true,
        value: options.value || '',
        options: options.options || [],
        attrs: { 'data-a2a-reception-input': 'assistant' },
      },
    });
  }

  /**
   * 接待范围：只有工作区是必须当场定的（助理的读根）。
   * 表单只用共享控件（`uiField` + `uiInput`）；没有共享原语就不渲染这个字段，
   * 而不是手写一个输入框。
   */
  function workspaceField(options) {
    if (typeof root.uiField !== 'function') return '';
    const pick = button(tr('a2a.reception.pick', '选择文件夹'), { 'data-a2a-reception-pick': '1' });
    return `${root.uiField({
      id: 'a2a-reception-workspace',
      label: tr('a2a.reception.workspace', '接待范围（工作区）'),
      hint: tr('a2a.reception.workspace_hint', '助理只能读这个目录里的内容；留空就按会话默认工作区。'),
      showRequirement: false,
      control: {
        kind: 'input',
        value: options.value || '',
        placeholder: options.placeholder || '',
        attrs: { 'data-a2a-reception-input': 'workspace' },
      },
    })}<div class="a2a-reception-pick">${pick}</div>`;
  }

  /**
   * 确认接待（D-04）：选范围 → 主进程把会话切到 active 并开跑。
   * 弹窗走共享的 `uiFormModal`，提交失败把原因写回弹窗而不是静默关闭。
   */
  async function confirmReception(messageId) {
    const bridge = api();
    const message = find(messageId);
    if (!bridge || !message) return;
    if (typeof root.uiFormModal !== 'function') return;
    const agentOptions = await receptionAgentOptions(message.defaultAgentId || '');
    const modal = root.uiFormModal({
      title: tr('a2a.reception.modal_title', '确认接待'),
      closeLabel: tr('a2a.reception.cancel', '取消'),
      submitLabel: tr('a2a.reception.submit', '开始接待'),
      busyLabel: tr('a2a.reception.busy', '正在开始…'),
      cancelLabel: tr('a2a.reception.cancel', '取消'),
      bodyHtml: typeof root.uiForm === 'function'
        ? root.uiForm({
          ariaLabel: tr('a2a.reception.modal_title', '确认接待'),
          fields: [
            { html: assistantField({ value: message.defaultAgentId || '', options: agentOptions }) },
            { html: workspaceField({ value: message.defaultWorkspace || '' }) },
          ],
        })
        : workspaceField({ value: message.defaultWorkspace || '' }),
      onSubmit: async () => {
        modal.setBusy(true);
        try {
          const input = modal.dialog.querySelector('[data-a2a-reception-input="workspace"]');
          const agentInput = modal.dialog.querySelector('[data-a2a-reception-input="assistant"]');
          const result = await bridge.invoke('a2a.reception.confirm', {
            conversationId: message.conversationId,
            workspace: input ? input.value : '',
            assistantAgentId: agentInput ? agentInput.value : '',
            messageId: message.messageId,
            fromAccount: message.fromAccount,
            fromName: message.fromName || '',
            text: message.text,
          });
          if (!result || result.confirmed === false) {
            const code = result && result.error;
            const reason = code === 'assistant_unavailable'
              ? tr('a2a.reception.assistant_unavailable', '这个 Agent 不能接访，请换一个')
              : code;
            modal.setFeedback(reason || tr('a2a.reception.confirm_failed', '没能开始接待，请重试。'));
            modal.setBusy(false);
            return;
          }
          setState(messageId, result.started === false ? 'waiting' : 'answering');
          modal.close(result);
          // 确认后直接落到这条会话：回答会出现在那里的气泡里，不用再去侧栏找。
          try {
            if (typeof root.setView === 'function') root.setView('conversation', message.conversationId);
          } catch (_) { /* 视图切换失败不影响接待 */ }
        } catch (_) {
          modal.setFeedback(tr('a2a.reception.confirm_failed', '没能开始接待，请重试。'));
          modal.setBusy(false);
        }
      },
    });
    modal.dialog.querySelectorAll('[data-a2a-reception-pick]').forEach((node) => {
      node.addEventListener('click', async () => {
        const input = modal.dialog.querySelector('[data-a2a-reception-input="workspace"]');
        const picked = await bridge.invoke('common.pickDirectory', {});
        if (picked && !picked.cancelled && picked.path && input) input.value = picked.path;
      });
    });
  }

  /** 拒绝这次来访：会话记为 refused，不给对端发任何话（拒绝本身就是不回答）。 */
  async function declineReception(messageId) {
    const bridge = api();
    const message = find(messageId);
    if (!bridge || !message) return;
    try {
      await bridge.invoke('a2a.reception.decline', { conversationId: message.conversationId });
    } catch (_) { /* 取消失败仍然把这一行收起 */ }
    drop(messageId);
  }

  /** 主进程推送：问题、跨方消息、接待结果都从这里进来。 */
  function onRelayEvent(event) {
    if (!event) return;
    // 接待结果只带 messageId（结果产生时那条消息可能已经不在条上了）。
    if (event.type === 'reception-result') {
      if (event.messageId) setState(event.messageId, event.status === 'answered' ? 'answered' : 'failed');
      return;
    }
    if (!event.message) return;
    const message = event.message;
    if (event.type === 'question') {
      const extra = {
        ...(event.defaultWorkspace ? { defaultWorkspace: event.defaultWorkspace } : {}),
        ...(event.defaultAgentId ? { defaultAgentId: event.defaultAgentId } : {}),
      };
      upsert(message, event.awaitingConfirmation ? 'waiting' : 'answering', extra);
      return;
    }
    if (event.type === 'message') {
      upsert(message, undefined);
      return;
    }
    if (event.type === 'ignored') {
      // 不是联系人 / 已结束：不给入口，也不留在条上。
      upsert(message, 'ignored');
    }
  }

  function start() {
    if (unsubscribe) return;
    const bridge = api();
    if (!bridge || typeof bridge.onPushEvent !== 'function') return;
    try {
      unsubscribe = bridge.onPushEvent('a2a:relay', (event) => {
        try { onRelayEvent(event); } catch (_) { /* 单条事件失败不影响收件箱 */ }
      });
    } catch (_) { /* 通道未放行 */ }
    try {
      root.addEventListener('cogseed:view-changed', (event) => {
        const detail = (event && event.detail) || {};
        // 广播早于 boot 里 currentCid 的赋值，所以这里记下来，render 用它判断
        // 「这条消息是不是已经在当前会话里显示过了」。
        viewCid = detail.view === 'conversation' && detail.cid ? String(detail.cid) : '';
        if (messages.length) render();
      });
    } catch (_) { /* 无 DOM 事件能力 */ }
    void hydratePending(bridge);
  }

  /** 收件箱只活在内存里，重启就空；主进程按会话 marker + 记录重建待确认来访，
   *  否则重启后「等待你确认」的来访没有任何可点的确认入口。 */
  async function hydratePending(bridge) {
    if (!bridge || typeof bridge.invoke !== 'function') return;
    let result = null;
    try { result = await bridge.invoke('a2a.reception.pending', {}); } catch (_) { return; }
    const rows = Array.isArray(result && result.pending) ? result.pending : [];
    let changed = false;
    for (const row of rows) {
      const cid = String(row.conversationId || '');
      if (!cid) continue;
      if (messages.some((item) => item.conversationId === cid)) continue;
      messages = messages.concat([{
        messageId: `pending:${cid}`,
        conversationId: cid,
        fromAccount: String(row.fromAccount || ''),
        kind: 'question',
        text: String(row.text || ''),
        fromName: String(row.fromName || row.peerName || ''),
        relayState: 'waiting',
        createdAt: String(row.receivedAt || new Date().toISOString()),
      }]);
      changed = true;
    }
    if (changed) render();
  }

  function stop() {
    if (typeof unsubscribe === 'function') unsubscribe();
    unsubscribe = null;
  }

  root.a2aRelayInbox = {
    start,
    stop,
    clear: () => { messages = []; render(); },
    // 测试缝：推送一条主进程事件（真实环境只来自 `a2a:relay`）。
    _push: (event) => onRelayEvent(event),
    // 测试缝：只读地看当前状态，不暴露可变引用。
    _state: () => messages.map((row) => ({ messageId: row.messageId, relayState: row.relayState })),
  };
})();
