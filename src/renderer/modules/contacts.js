/**
 * A2A contacts — renderer bridge.
 *
 * Two jobs, both deliberately small:
 *
 * 1. Publish the contact list to the composer's `@` picker through the seam the
 *    picker already reads (`window.getComposerContactCandidates`), so a contact
 *    appears as a picker row exactly like an agent does.
 * 2. Be the single place the contacts page reads from, so the page stays a view
 *    over IPC rather than a second copy of the data.
 *
 * The relationship authority is the Hub (decision D-1); the MVP talks to the local
 * store through the same `contacts.*` channels the Hub client will implement, so
 * nothing here changes when the backend does.
 */
(function () {
  'use strict';

  const log = (typeof console !== 'undefined' && console) || { warn() {} };

  /** Contacts as last loaded from the main process. */
  let contacts = [];
  /** Pending requests (incoming), for the "新的联系人" badge. */
  let requests = [];
  let loadingPromise = null;

  function invoke(channel, payload) {
    const bridge = typeof window !== 'undefined' ? window.cogseed : null;
    if (!bridge || typeof bridge.invoke !== 'function') return Promise.reject(new Error('no ipc bridge'));
    return bridge.invoke(channel, payload || {});
  }

  function normalizeContact(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const userId = String(raw.userId || '').trim();
    if (!userId) return null;
    return {
      user_id: userId,
      name: String(raw.name || userId),
      online: raw.online !== false,
      assistant_name: raw.assistantName ? String(raw.assistantName) : '',
      phone_masked: raw.phoneMasked ? String(raw.phoneMasked) : '',
      default_agent_id: raw.defaultAgentId ? String(raw.defaultAgentId) : '',
      default_workspace: raw.defaultWorkspace ? String(raw.defaultWorkspace) : '',
    };
  }

  /**
   * The composer seam. Returns [] until the first load lands — an empty list means
   * the picker shows no「联系人」group at all, which is the pre-A2A behaviour.
   */
  function getComposerContactCandidates() {
    return contacts
      .filter((row) => row && row.user_id)
      .map((row) => ({
        user_id: row.user_id,
        name: row.name,
        online: row.online !== false,
        assistant_name: row.assistant_name,
      }));
  }

  /** IPC 结果按 preload 约定是 `{ ok, ...fields }`，数组都放在字段里。 */
  function field(result, name) {
    if (!result || typeof result !== 'object') return null;
    const value = result[name];
    return value === undefined ? null : value;
  }

  async function load() {
    const [listResult, requestsResult] = await Promise.all([
      invoke('contacts.list'),
      invoke('contacts.requests').catch(() => null),
    ]);
    const list = field(listResult, 'contacts');
    contacts = (Array.isArray(list) ? list : []).map(normalizeContact).filter(Boolean);
    const pending = field(requestsResult, 'requests');
    requests = Array.isArray(pending) ? pending : [];
    notifyChanged();
    return contacts;
  }

  /** Coalesce concurrent refreshes onto one IPC round trip. */
  function refresh() {
    if (!loadingPromise) {
      loadingPromise = load().finally(() => { loadingPromise = null; });
    }
    return loadingPromise;
  }

  function notifyChanged() {
    try {
      window.dispatchEvent(new CustomEvent('contacts-changed', {
        detail: { contacts: contacts.length, pending: pendingRequests().length },
      }));
    } catch (_) { /* 无 DOM 环境（单测）忽略 */ }
  }

  function list() {
    return contacts.slice();
  }

  function pendingRequests() {
    return requests.filter((row) => row && row.state === 'pending');
  }

  async function lookupByPhone(phone) {
    const result = field(await invoke('contacts.lookupByPhone', { phone: String(phone || '') }), 'lookup');
    return result && typeof result === 'object'
      ? {
        registered: !!result.registered,
        discoverable: !!result.discoverable,
        is_contact: !!result.is_contact,
      }
      : { registered: false, discoverable: false, is_contact: false };
  }

  async function requestAdd(phone, note) {
    const created = field(await invoke('contacts.requestAdd', {
      phone: String(phone || ''),
      ...(note ? { note: String(note) } : {}),
    }), 'request');
    await refresh();
    return created;
  }

  async function acceptRequest(id) {
    const result = field(await invoke('contacts.acceptRequest', { id: String(id || '') }), 'request');
    await refresh();
    return result;
  }

  async function rejectRequest(id) {
    const result = field(await invoke('contacts.rejectRequest', { id: String(id || '') }), 'request');
    await refresh();
    return result;
  }

  async function remove(userId) {
    const removed = field(await invoke('contacts.remove', { userId: String(userId || '') }), 'removed');
    await refresh();
    return removed;
  }

  async function setDefaultScope(userId, scope) {
    const updated = field(await invoke('contacts.setDefaultScope', {
      userId: String(userId || ''),
      ...(scope && scope.agentId ? { agentId: String(scope.agentId) } : {}),
      ...(scope && scope.workspace ? { workspace: String(scope.workspace) } : {}),
    }), 'contact');
    await refresh();
    return updated;
  }

  async function history(userId) {
    const rows = field(await invoke('contacts.history', userId ? { userId: String(userId) } : {}), 'history');
    return Array.isArray(rows) ? rows : [];
  }

  const api = {
    refresh,
    list,
    pendingRequests,
    lookupByPhone,
    requestAdd,
    acceptRequest,
    rejectRequest,
    remove,
    setDefaultScope,
    history,
  };

  window.contacts = api;
  window.getComposerContactCandidates = getComposerContactCandidates;

  // 首次进页面时预热一次；失败不阻断（例如无 IPC 的静态预览）。
  refresh().catch((error) => log.warn('contacts preload failed', error));
})();
