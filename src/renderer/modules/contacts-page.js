/**
 * A2A contacts page.
 *
 * A view over `window.contacts` (the IPC bridge) built only from shared
 * components: `uiPageHeader`, `uiSegmentedControl`, `uiCard`, `uiEmptyState`,
 * `uiButton`, `uiBadge`, `uiStatusDot`. No page-local modal or raw control — the
 * add-contact flow reuses `uiPrompt`, and destructive removal reuses
 * `uiConfirmDanger`, per the renderer structural policy.
 *
 * The page owns no data: it renders what the bridge last loaded and re-renders on
 * `contacts-changed`, so the `@` picker and this page can never disagree.
 */
(function () {
  'use strict';

  const root = typeof window !== 'undefined' ? window : globalThis;

  function tr(key, fallback, vars) {
    try {
      if (typeof root.t === 'function') {
        const value = root.t(key, vars);
        if (value && value !== key) return String(value);
      }
    } catch (_) { /* i18n 未加载 */ }
    return String(fallback).replace(/\{(\w+)\}/g, (_, name) => (vars && vars[name] != null ? String(vars[name]) : `{${name}}`));
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let activeTab = 'contacts';
  /** 当前展开详情的联系人（AC-11：往来记录 / 删除入口）。 */
  let selectedUserId = '';
  let selectedHistory = [];

  function contactsApi() {
    return root.contacts && typeof root.contacts.list === 'function' ? root.contacts : null;
  }

  function badgeFor(count) {
    if (!count) return '';
    return typeof root.uiBadge === 'function' ? root.uiBadge({ label: String(count), tone: 'info' }) : String(count);
  }

  function onlineDot(online) {
    if (typeof root.uiStatusDot !== 'function') return '';
    return root.uiStatusDot(online
      ? { label: tr('contacts.online', '在线'), tone: 'success' }
      : { label: tr('contacts.offline', '离线'), tone: 'idle' });
  }

  function contactCard(contact) {
    const online = contact.online !== false;
    const meta = [
      online ? tr('contacts.online', '在线') : tr('contacts.offline', '离线'),
      contact.phone_masked || '',
    ].filter(Boolean).join(' · ');
    if (typeof root.uiResourceCard === 'function') {
      return root.uiResourceCard({
        title: String(contact.name || contact.user_id),
        // uiResourceCard 会 escape description，所以这里只能是文本，不能是图标 HTML。
      description: meta,
        actions: [{
          label: tr('contacts.start_chat', '发起对话'),
          attrs: { 'data-contact-start': contact.user_id },
          disabled: !online,
        }],
        attrs: { 'data-contact-card': contact.user_id },
      });
    }
    return `<div class="contacts-card" data-contact-card="${esc(contact.user_id)}">${esc(contact.name || contact.user_id)}</div>`;
  }

  /** 过期文案按方向区分（AC-17）：我发出的显示「对方未响应」，收到的显示「请求已过期」。 */
  function requestStateText(request) {
    if (request.state === 'expired') {
      return request.direction === 'out'
        ? tr('contacts.state.expired_out', '对方未响应')
        : tr('contacts.state.expired_in', '请求已过期');
    }
    return tr(`contacts.state.${request.state}`, request.state);
  }

  function requestRow(request) {
    const incoming = request.direction === 'in';
    const action = incoming && request.state === 'pending' && typeof root.uiButton === 'function'
      ? [
        root.uiButton({ label: tr('contacts.accept', '通过'), role: 'primary', size: 'sm', attrs: { 'data-request-accept': request.id } }),
        root.uiButton({ label: tr('contacts.reject', '拒绝'), role: 'secondary', size: 'sm', attrs: { 'data-request-reject': request.id } }),
      ].join('')
      : '';
    return `<div class="contacts-request-row" data-request-row="${esc(request.id)}">
      <div class="contacts-request-main">
        <span class="contacts-request-name">${esc(request.peer_name || request.phone_masked || request.id)}</span>
        <span class="contacts-request-state">${esc(requestStateText(request))}</span>
      </div>
      ${action ? `<div class="contacts-request-actions">${action}</div>` : ''}
    </div>`;
  }

  function emptyState(titleKey, fallback, action) {
    if (typeof root.uiEmptyState !== 'function') return `<div class="contacts-empty">${esc(tr(titleKey, fallback))}</div>`;
    return root.uiEmptyState({
      kind: 'actionable',
      title: tr(titleKey, fallback),
      action: action || undefined,
    });
  }

  function renderContactsTab(api) {
    const rows = api ? api.list() : [];
    if (!rows.length) {
      return emptyState(
        'contacts.empty',
        '还没有联系人。添加同事的手机号后，就可以在任务里 @ 对方。',
        { label: tr('contacts.add', '添加联系人'), attrs: { 'data-contacts-add': '1' } },
      );
    }
    return `<div class="contacts-list">${rows.map(contactCard).filter(Boolean).join('')}</div>`;
  }

  function renderRequestsTab(api) {
    const rows = api && typeof api.pendingRequests === 'function' ? api.pendingRequests() : [];
    if (!rows.length) return emptyState('contacts.requests_empty', '没有新的联系人申请。');
    return `<div class="contacts-requests">${rows.map(requestRow).join('')}</div>`;
  }

  /** 详情内容（纯函数，便于直接测试）：掩码手机号 + 往来记录 + 删除入口。 */
  function detailHtml(contact, history) {
    const rows = (Array.isArray(history) ? history : []);
    const meta = [
      contact && contact.phone_masked ? String(contact.phone_masked) : '',
      contact && contact.online === false ? tr('contacts.offline', '离线') : tr('contacts.online', '在线'),
    ].filter(Boolean).join(' · ');
    const items = rows.length
      ? rows.map((row) => `<li class="contacts-history-row">
          <span class="contacts-history-time">${esc(String(row.at || '').slice(0, 16).replace('T', ' '))}</span>
          <span class="contacts-history-dir">${esc(row.direction === 'out' ? tr('contacts.history_out', '发起') : tr('contacts.history_in', '来访'))}</span>
          <span class="contacts-history-summary">${esc(row.summary || '')}</span>
        </li>`).join('')
      : `<li class="contacts-history-empty">${esc(tr('contacts.history_empty', '还没有往来记录'))}</li>`;
    const title = esc(tr('contacts.history', '往来记录'));
    return `<div class="contacts-detail">
        <p class="contacts-detail-meta">${esc(meta)}</p>
        <p class="contacts-detail-label">${title}</p>
        <ul class="contacts-history">${items}</ul>
      </div>`;
  }

  function renderDetail() {
    if (!selectedUserId) return '';
    const list = (contactsApi() && contactsApi().list()) || [];
    const contact = list.find((row) => row.user_id === selectedUserId);
    if (!contact) return '';
    const body = detailHtml(contact, selectedHistory);
    const actions = [
      { label: tr('contacts.delete', '删除联系人'), attrs: { 'data-contact-delete': contact.user_id } },
      { label: tr('contacts.close_detail', '收起'), attrs: { 'data-contact-close': '1' } },
    ];
    if (typeof root.uiResourceCard === 'function') {
      return root.uiResourceCard({
        title: String(contact.name || contact.user_id),
        description: tr('contacts.detail', '联系人详情'),
        bodyHtml: body,
        actions,
        attrs: { 'data-contact-detail': contact.user_id },
      });
    }
    return `<section class="contacts-detail" data-contact-detail="${esc(contact.user_id)}">${body}</section>`;
  }

  /** 过期提示文案（AC-17）：只算「我发出的」过期请求，提示一次即可。 */
  function expiredNotice(rows) {
    const expired = (Array.isArray(rows) ? rows : [])
      .filter((row) => row && row.state === 'expired' && row.direction === 'out');
    if (!expired.length) return '';
    return tr('contacts.expired_notice', '有 {count} 条请求对方未响应，可以重新发起', { count: expired.length });
  }

  function render() {
    const host = typeof document !== 'undefined' ? document.getElementById('contacts-view') : null;
    if (!host) return;
    const api = contactsApi();
    const pending = api && typeof api.pendingRequests === 'function' ? api.pendingRequests().length : 0;
    const header = typeof root.uiPageHeader === 'function'
      ? root.uiPageHeader({
        title: tr('contacts.title', '通讯录'),
        actions: [{ label: tr('contacts.add', '添加联系人'), attrs: { 'data-contacts-add': '1' } }],
      })
      : `<h1 class="contacts-title">${esc(tr('contacts.title', '通讯录'))}</h1>`;
    const tabs = typeof root.uiSegmentedControl === 'function'
      ? root.uiSegmentedControl({
        ariaLabel: tr('contacts.title', '通讯录'),
        role: 'tablist',
        items: [
          { id: 'contacts', label: tr('contacts.tab.contacts', '联系人'), active: activeTab === 'contacts' },
          { id: 'requests', label: `${tr('contacts.tab.requests', '新的联系人')}${pending ? ` (${pending})` : ''}`, active: activeTab === 'requests' },
        ],
      })
      : '';
    const allRequests = api && typeof api.requests === 'function' ? api.requests() : [];
    const notice = expiredNotice(allRequests);
    const noticeHtml = notice ? `<div class="contacts-expired-notice" role="status">${esc(notice)}</div>` : '';
    const body = activeTab === 'requests' ? renderRequestsTab(api) : renderContactsTab(api);
    const detail = activeTab === 'contacts' ? renderDetail() : '';
    host.innerHTML = `<div class="contacts-page">${header}${noticeHtml}${tabs}<div class="contacts-body" data-contacts-body="${esc(activeTab)}">${body}${detail}</div></div>`;
    bind(host);
  }

  function bind(host) {
    host.querySelectorAll('[data-contacts-tab], .ui-segmented-item').forEach((node) => {
      node.addEventListener('click', (event) => {
        const id = node.dataset.contactsTab || node.dataset.value || node.getAttribute('data-id');
        if (!id || id === activeTab) return;
        event.preventDefault();
        activeTab = id;
        render();
      });
    });
    host.querySelectorAll('[data-contacts-add]').forEach((node) => {
      node.addEventListener('click', () => { void addContact(); });
    });
    host.querySelectorAll('[data-request-accept]').forEach((node) => {
      node.addEventListener('click', () => { void accept(node.dataset.requestAccept); });
    });
    host.querySelectorAll('[data-request-reject]').forEach((node) => {
      node.addEventListener('click', () => { void reject(node.dataset.requestReject); });
    });
    host.querySelectorAll('[data-contact-card]').forEach((node) => {
      node.addEventListener('click', (event) => {
        if (event.target && event.target.closest && event.target.closest('button')) return;
        void selectContact(node.dataset.contactCard);
      });
    });
    host.querySelectorAll('[data-contact-close]').forEach((node) => {
      node.addEventListener('click', (event) => {
        event.preventDefault();
        selectedUserId = '';
        selectedHistory = [];
        render();
      });
    });
    host.querySelectorAll('[data-contact-delete]').forEach((node) => {
      node.addEventListener('click', (event) => {
        event.preventDefault();
        void deleteContact(node.dataset.contactDelete);
      });
    });
    host.querySelectorAll('[data-contact-start]').forEach((node) => {
      node.addEventListener('click', () => { startChat(node.dataset.contactStart); });
    });
  }

  async function addContact() {
    const api = contactsApi();
    if (!api || typeof api.requestAdd !== 'function') return;
    if (typeof root.uiPrompt !== 'function') return;
    const phone = await root.uiPrompt(tr('contacts.add_prompt', '输入对方手机号'), '');
    if (!phone) return;
    const lookup = typeof api.lookupByPhone === 'function' ? await api.lookupByPhone(phone) : null;
    if (lookup && !lookup.registered) {
      if (typeof root.uiAlert === 'function') root.uiAlert(tr('contacts.not_registered', '该手机号还没有注册 CogSeed。'));
      return;
    }
    if (lookup && lookup.is_contact) {
      if (typeof root.uiAlert === 'function') root.uiAlert(tr('contacts.already_contact', '你们已经是联系人了。'));
      return;
    }
    await api.requestAdd(phone, '');
  }

  async function accept(id) {
    const api = contactsApi();
    if (!api || typeof api.acceptRequest !== 'function' || !id) return;
    await api.acceptRequest(id);
  }

  async function reject(id) {
    const api = contactsApi();
    if (!api || typeof api.rejectRequest !== 'function' || !id) return;
    await api.rejectRequest(id);
  }

  async function selectContact(userId) {
    if (!userId) return;
    selectedUserId = String(userId);
    selectedHistory = [];
    render();
    const api = contactsApi();
    if (api && typeof api.history === 'function') {
      try {
        const rows = await api.history(selectedUserId);
        selectedHistory = Array.isArray(rows) ? rows : [];
      } catch (_) { selectedHistory = []; }
    }
    if (selectedUserId) render();
  }

  async function deleteContact(userId) {
    const api = contactsApi();
    if (!api || typeof api.remove !== 'function' || !userId) return;
    const confirmed = typeof root.uiConfirmDanger === 'function'
      ? await root.uiConfirmDanger({
        title: tr('contacts.delete_title', '删除联系人'),
        message: tr('contacts.delete_message', '删除后双方都不能再向对方发起；本机往来记录会保留。'),
        confirmLabel: tr('contacts.delete', '删除联系人'),
      })
      : true;
    if (!confirmed) return;
    await api.remove(userId);
    if (selectedUserId === userId) {
      selectedUserId = '';
      selectedHistory = [];
    }
    render();
  }

  function startChat(userId) {
    if (!userId) return;
    // 本期只把点名预置到新任务草稿（FR-17）；会话创建走现有入口。
    try {
      if (typeof root.setView === 'function') root.setView('new-chat');
      if (typeof root.insertMention === 'function') root.insertMention(userId);
    } catch (_) { /* 入口未就绪时忽略 */ }
  }

  root.renderContactsPage = render;
  root.contactsPage = {
    render,
    setTab: (tab) => { activeTab = tab; render(); },
    selectContact,
    deleteContact,
    detailHtml,
    expiredNotice,
  };

  if (typeof root.addEventListener === 'function') {
    root.addEventListener('contacts-changed', () => { render(); });
  }

  if (typeof document !== 'undefined' && document.readyState !== 'loading') render();
  else if (typeof root.addEventListener === 'function') root.addEventListener('DOMContentLoaded', render);
})();
