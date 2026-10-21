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
  /** 搜索与在线筛选（FR-04）。 */
  let keyword = '';
  let onlineOnly = false;
  /** 是否处于「详情独立页」（PRD 形态 B：整宽列表 → 点进入详情，可返回）。 */
  let detailOpen = false;

  function contactsApi() {
    return root.contacts && typeof root.contacts.list === 'function' ? root.contacts : null;
  }

  function visibleContacts(list) {
    const q = String(keyword || '').trim().toLowerCase();
    return (Array.isArray(list) ? list : [])
      .filter((row) => (onlineOnly ? row.online !== false : true))
      .filter((row) => (!q ? true : `${row.name || ''} ${row.phone_masked || ''}`.toLowerCase().includes(q)));
  }

  /** 列表行：共享卡片壳 + 业务内容（紧凑一行：姓名 / 状态 / 操作）。 */
  function contactRow(contact) {
    const online = contact.online !== false;
    const meta = [
      online ? tr('contacts.online', '在线') : tr('contacts.offline', '离线'),
      contact.phone_masked || '',
    ].filter(Boolean).join(' · ');
    const action = typeof root.uiButton === 'function'
      ? root.uiButton({
        label: tr('contacts.start_chat', '发起对话'),
        role: 'secondary',
        size: 'sm',
        attrs: { 'data-contact-start': contact.user_id, ...(online ? {} : { disabled: 'disabled' }) },
      })
      : '';
    const inner = `<div class="contacts-row-inner">
        <span class="contacts-row-status ${online ? 'is-online' : 'is-offline'}" aria-hidden="true"></span>
        <span class="contacts-row-main">
          <span class="contacts-row-name">${esc(contact.name || contact.user_id)}</span>
          <span class="contacts-row-meta">${esc(meta)}</span>
        </span>
        ${action}
      </div>`;
    if (typeof root.uiCard === 'function') {
      return root.uiCard({
        bodyHtml: inner,
        className: 'contacts-row-card',
        attrs: {
          'data-contact-card': contact.user_id,
          'data-contact-current': contact.user_id === selectedUserId ? '1' : '0',
        },
      });
    }
    return `<div class="contacts-row" data-contact-card="${esc(contact.user_id)}">${inner}</div>`;
  }

  function requestRow(request) {
    const incoming = request.direction === 'in';
    const dirLabel = incoming ? tr('contacts.history_in', '来访') : tr('contacts.history_out', '发起');
    const meta = [
      dirLabel,
      request.phone_masked || '',
      request.note ? `“${request.note}”` : '',
      requestStateText(request),
    ].filter(Boolean).join(' · ');
    const actions = incoming && request.state === 'pending' && typeof root.uiButton === 'function'
      ? [
        root.uiButton({ label: tr('contacts.accept', '通过'), role: 'primary', size: 'sm', attrs: { 'data-request-accept': request.id } }),
        root.uiButton({ label: tr('contacts.reject', '拒绝'), role: 'secondary', size: 'sm', attrs: { 'data-request-reject': request.id } }),
      ].join('')
      : '';
    const inner = `<div class="contacts-row-inner">
        <span class="contacts-row-main">
          <span class="contacts-row-name">${esc(request.peer_name || request.phone_masked || tr('contacts.unknown_peer', '未知联系人'))}</span>
          <span class="contacts-row-meta">${esc(meta)}</span>
        </span>
        ${actions ? `<span class="contacts-row-actions">${actions}</span>` : ''}
      </div>`;
    if (typeof root.uiCard === 'function') {
      return root.uiCard({
        bodyHtml: inner,
        className: 'contacts-row-card',
        attrs: { 'data-request-row': request.id },
      });
    }
    return `<div class="contacts-request-row" data-request-row="${esc(request.id)}">${inner}</div>`;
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

  /** 过期提示文案（AC-17）：只算「我发出的」过期请求。 */
  function expiredNotice(rows) {
    const expired = (Array.isArray(rows) ? rows : [])
      .filter((row) => row && row.state === 'expired' && row.direction === 'out');
    if (!expired.length) return '';
    return tr('contacts.expired_notice', '有 {count} 条请求对方未响应，可以重新发起', { count: expired.length });
  }

  /** 往来记录列表（纯函数，便于直接测试）。 */
  function historyListHtml(history) {
    const rows = (Array.isArray(history) ? history : []);
    const items = rows.length
      ? rows.map((row) => `<li class="contacts-history-row">
          <span class="contacts-history-time">${esc(String(row.at || '').slice(0, 16).replace('T', ' '))}</span>
          <span class="contacts-history-dir">${esc(row.direction === 'out' ? tr('contacts.history_out', '发起') : tr('contacts.history_in', '来访'))}</span>
          <span class="contacts-history-summary">${esc(row.summary || '')}</span>
        </li>`).join('')
      : `<li class="contacts-history-empty">${esc(tr('contacts.history_empty', '还没有往来记录'))}</li>`;
    return `<ul class="contacts-history">${items}</ul>`;
  }

  /** 详情内容（纯函数，测试入口）。 */
  function detailHtml(contact, history) {
    const meta = [
      contact && contact.phone_masked ? String(contact.phone_masked) : '',
      contact && contact.online === false ? tr('contacts.offline', '离线') : tr('contacts.online', '在线'),
    ].filter(Boolean).join(' · ');
    return `<div class="contacts-detail">
        <p class="contacts-detail-meta">${esc(meta)}</p>
        <p class="contacts-detail-label">${esc(tr('contacts.history', '往来记录'))}</p>
        ${historyListHtml(history)}
      </div>`;
  }

  /** 详情独立页（形态 B）：页头带返回，正文整宽。 */
  function detailPageHtml(contact) {
    const online = contact.online !== false;
    const header = typeof root.uiPageHeader === 'function'
      ? root.uiPageHeader({
        title: String(contact.name || contact.user_id),
        actions: [{ label: tr('contacts.back', '返回'), attrs: { 'data-contacts-back': '1' } }],
      })
      : `<h1 class="contacts-title">${esc(contact.name || contact.user_id)}</h1>`;
    const actions = [
      root.uiButton
        ? root.uiButton({
          label: tr('contacts.start_chat', '发起对话'),
          role: 'primary',
          size: 'sm',
          attrs: { 'data-contact-start': contact.user_id, ...(online ? {} : { disabled: 'disabled' }) },
        })
        : '',
      root.uiButton
        ? root.uiButton({ label: tr('contacts.delete', '删除联系人'), role: 'secondary', size: 'sm', attrs: { 'data-contact-delete': contact.user_id } })
        : '',
    ].filter(Boolean).join('');
    const body = `<div class="contacts-detail">
        <div class="contacts-detail-head">
          <span class="contacts-row-status ${online ? 'is-online' : 'is-offline'}" aria-hidden="true"></span>
          <span class="contacts-detail-state">${esc(online ? tr('contacts.online', '在线') : tr('contacts.offline', '离线'))}</span>
          ${contact.phone_masked ? `<span class="contacts-detail-meta">${esc(contact.phone_masked)}</span>` : ''}
        </div>
        <p class="contacts-detail-label">${esc(tr('contacts.history', '往来记录'))}</p>
        ${historyListHtml(selectedHistory)}
        <div class="contacts-detail-actions">${actions}</div>
      </div>`;
    const card = typeof root.uiCard === 'function'
      ? root.uiCard({ bodyHtml: body, className: 'contacts-detail-card', attrs: { 'data-contact-detail': contact.user_id } })
      : `<section class="contacts-detail" data-contact-detail="${esc(contact.user_id)}">${body}</section>`;
    return `<div class="contacts-page contacts-detail-page">${header}${card}</div>`;
  }

  function emptyState(titleKey, fallback, action) {
    if (typeof root.uiEmptyState !== 'function') return `<div class="contacts-empty">${esc(tr(titleKey, fallback))}</div>`;
    return root.uiEmptyState({ kind: 'actionable', title: tr(titleKey, fallback), action: action || undefined });
  }

  function renderContactsTab(api) {
    const all = api ? api.list() : [];
    const list = visibleContacts(all);
    const toolbar = `
      <div class="contacts-toolbar">
        ${typeof root.uiInput === 'function'
          ? root.uiInput({
            id: 'contacts-search',
            type: 'search',
            value: keyword,
            placeholder: tr('contacts.search_placeholder', '搜索联系人'),
            attrs: { 'data-contacts-search': '1' },
          })
          : ''}
        ${typeof root.uiSegmentedControl === 'function'
          ? root.uiSegmentedControl({
            ariaLabel: tr('contacts.filter', '筛选联系人'),
            items: [
              { id: 'all', label: tr('contacts.filter_all', '全部'), active: !onlineOnly },
              { id: 'online', label: tr('contacts.filter_online', '在线'), active: onlineOnly },
            ],
          })
          : ''}
      </div>`;
    const body = list.length
      ? `<div class="contacts-rows">${list.map(contactRow).join('')}</div>`
      : (all.length
        ? emptyState('contacts.no_match', '没有匹配的联系人')
        : emptyState(
          'contacts.empty',
          '还没有联系人。添加同事的手机号后，就可以在任务里 @ 对方。',
          { label: tr('contacts.add', '添加联系人'), attrs: { 'data-contacts-add': '1' } },
        ));
    return `${toolbar}<div class="contacts-list-body">${body}</div>`;
  }

  function renderRequestsTab(api) {
    const rows = api && typeof api.requests === 'function'
      ? api.requests().filter((row) => row.state === 'pending')
      : (api && typeof api.pendingRequests === 'function' ? api.pendingRequests() : []);
    if (!rows.length) return emptyState('contacts.requests_empty', '没有新的联系人申请。');
    return `<div class="contacts-rows">${rows.map(requestRow).join('')}</div>`;
  }

  function render() {
    const host = typeof document !== 'undefined' ? document.getElementById('contacts-view') : null;
    if (!host) return;
    const api = contactsApi();
    const allRequests = api && typeof api.requests === 'function' ? api.requests() : [];
    const pendingCount = allRequests.filter((row) => row.state === 'pending').length;
    const contact = api ? api.list().find((row) => row.user_id === selectedUserId) : null;

    // 形态 B：详情是独立一页，带返回；找不到联系人时退回列表。
    if (detailOpen && contact) {
      host.innerHTML = detailPageHtml(contact);
      bind(host);
      return;
    }
    if (detailOpen && !contact) detailOpen = false;

    const notice = expiredNotice(allRequests);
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
          { id: 'requests', label: pendingCount ? `${tr('contacts.tab.requests', '新的联系人')} (${pendingCount})` : tr('contacts.tab.requests', '新的联系人'), active: activeTab === 'requests' },
        ],
      })
      : '';
    const noticeHtml = notice ? `<div class="contacts-expired-notice" role="status">${esc(notice)}</div>` : '';
    const body = activeTab === 'contacts' ? renderContactsTab(api) : `<div class="contacts-requests">${renderRequestsTab(api)}</div>`;
    host.innerHTML = `<div class="contacts-page">${header}${noticeHtml}${tabs}${body}</div>`;
    bind(host);
  }

  function bind(host) {
    host.querySelectorAll('.ui-segmented-item, [data-contacts-tab]').forEach((node) => {
      node.addEventListener('click', (event) => {
        const id = node.dataset.contactsTab || node.dataset.value || node.getAttribute('data-id');
        if (!id) return;
        if (id === 'all' || id === 'online') {
          event.preventDefault();
          onlineOnly = id === 'online';
          render();
          return;
        }
        if (id === activeTab) return;
        event.preventDefault();
        activeTab = id;
        render();
      });
    });
    const search = host.querySelector('[data-contacts-search]');
    if (search) {
      search.value = keyword;
      search.addEventListener('input', () => {
        keyword = String(search.value || '');
        // 重渲染会丢焦点：只更新列表区域，输入框保持原样。
        const listPane = host.querySelector('.contacts-list-body');
        const api = contactsApi();
        if (listPane && api) listPane.innerHTML = renderContactsTab(api);
        bind(host.querySelector('.contacts-list-body') || host);
      });
    }
    host.querySelectorAll('[data-contacts-add]').forEach((node) => {
      node.addEventListener('click', () => { void addContact(); });
    });
    host.querySelectorAll('[data-request-accept]').forEach((node) => {
      node.addEventListener('click', () => { void accept(node.dataset.requestAccept); });
    });
    host.querySelectorAll('[data-request-reject]').forEach((node) => {
      node.addEventListener('click', () => { void reject(node.dataset.requestReject); });
    });
    host.querySelectorAll('[data-contact-delete]').forEach((node) => {
      node.addEventListener('click', (event) => {
        event.preventDefault();
        void deleteContact(node.dataset.contactDelete);
      });
    });
    host.querySelectorAll('[data-contacts-back]').forEach((node) => {
      node.addEventListener('click', (event) => {
        event.preventDefault();
        detailOpen = false;
        render();
      });
    });
    host.querySelectorAll('[data-contact-card]').forEach((node) => {
      node.addEventListener('click', (event) => {
        if (event.target && event.target.closest && event.target.closest('button')) return;
        void selectContact(node.dataset.contactCard);
      });
    });
    host.querySelectorAll('[data-contact-start]').forEach((node) => {
      node.addEventListener('click', (event) => {
        event.preventDefault();
        startChat(node.dataset.contactStart);
      });
    });
  }

  async function selectContact(userId) {
    if (!userId) return;
    selectedUserId = String(userId);
    selectedHistory = [];
    detailOpen = true;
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
      detailOpen = false;
    }
    render();
  }

  function startChat(userId) {
    if (!userId) return;
    try {
      if (typeof root.setView === 'function') root.setView('new-chat');
      if (typeof root.insertMention === 'function') root.insertMention(userId);
    } catch (_) { /* 入口未就绪时忽略 */ }
  }

  root.renderContactsPage = render;
  root.contactsPage = {
    render,
    showList: () => { detailOpen = false; render(); },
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
