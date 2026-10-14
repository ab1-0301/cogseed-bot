// ─── Clickable file paths in chat replies ───
//
// Agents cite workspace files as inline code, often shortened by the model
// itself (`.../<conv dir>/<file>.md`). `decorateChatPathCodes(root)` marks
// those `<code>` spans as links (regex only — no IPC per render); activating
// one asks main to resolve the hint inside the file-action sandbox
// (`workspace.resolvePathHint`) and opens the hit the same way produced-file
// chips do: side pane for previewable kinds, fullscreen viewer otherwise.
//
// Block code (`pre code`) and code already inside a link are never touched.

(function () {
  const MAX_HINT_LENGTH = 1024;
  const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
  const FILE_EXT_RE = /\.[A-Za-z0-9]{1,8}$/;
  const SHORTENED_PREFIX_RE = /^(?:\.{3}|…|~|\.)?[\\/]/;

  // Pure: does this inline-code text read as a file path an agent cited?
  // Requires a separator and a file extension; rejects URLs, multi-line text
  // and command lines (`cat a/b.md`: first token has no separator).
  function looksLikeFilePathHint(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (text.length < 3 || text.length > MAX_HINT_LENGTH) return false;
    if (/[\r\n\0]/.test(text) || URL_SCHEME_RE.test(text)) return false;
    if (!/[\\/]/.test(text)) return false;
    const last = text.split(/[\\/]/).pop() || '';
    if (!FILE_EXT_RE.test(last)) return false;
    const firstToken = text.split(/\s+/)[0];
    if (firstToken !== text && !SHORTENED_PREFIX_RE.test(text) && !/[\\/]/.test(firstToken)) return false;
    return true;
  }

  function _t(key, vars) {
    try {
      if (typeof t === 'function') {
        const v = t(key, vars);
        if (v && v !== key) return v;
      }
    } catch (_) { /* fall through */ }
    return '';
  }

  function decorateChatPathCodes(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const title = _t('chat.produced_open');
    for (const code of root.querySelectorAll('code')) {
      if (!code || code.dataset.pathHint !== undefined) continue;
      if (typeof code.closest === 'function' && code.closest('pre, a')) continue;
      const hint = String(code.textContent || '').trim();
      if (!looksLikeFilePathHint(hint)) continue;
      code.dataset.pathHint = hint;
      code.classList.add('chat-path-link');
      code.setAttribute('role', 'link');
      code.setAttribute('tabindex', '0');
      if (title) code.setAttribute('title', title);
    }
  }

  function _cidFor(code) {
    const owner = typeof code.closest === 'function' ? code.closest('[data-cid]') : null;
    const cid = owner && owner.dataset ? owner.dataset.cid : '';
    if (cid) return cid;
    return typeof currentCid !== 'undefined' && currentCid ? currentCid : '';
  }

  function _baseName(p) {
    return String(p || '').split(/[\\/]/).pop() || String(p || '');
  }

  async function activateChatPathLink(code) {
    const hint = code && code.dataset ? code.dataset.pathHint : '';
    if (!hint) return false;
    if (code.dataset.pathBusy === '1') return false;
    const invoke = window.cogseed && typeof window.cogseed.invoke === 'function' ? window.cogseed.invoke : null;
    if (!invoke) return false;
    const cid = _cidFor(code);
    code.dataset.pathBusy = '1';
    let res = null;
    try {
      res = await invoke.call(window.cogseed, 'workspace.resolvePathHint', { hint, ...(cid ? { cid } : {}) });
    } catch (_) {
      res = null;
    } finally {
      delete code.dataset.pathBusy;
    }
    if (!res || res.exists !== true || !res.path) {
      code.dataset.pathMissing = '1';
      if (typeof uiToast === 'function') {
        uiToast('', { variant: 'warning', i18nKey: 'chat.file_missing_toast', i18nVars: { name: _baseName(hint) } });
      }
      return false;
    }
    delete code.dataset.pathMissing;
    const name = _baseName(res.path);
    const opts = cid ? { cid } : {};
    if (typeof openSideBrowser === 'function' && openSideBrowser(res.path, name, opts)) return true;
    if (typeof openChatFileViewer === 'function') {
      openChatFileViewer(res.path, name, cid ? { cid } : undefined);
      return true;
    }
    return false;
  }

  function _pathCodeFromEvent(ev) {
    const target = ev && ev.target;
    if (!target || typeof target.closest !== 'function') return null;
    return target.closest('code.chat-path-link[data-path-hint]');
  }

  function _bindDelegation(doc) {
    if (!doc || typeof doc.addEventListener !== 'function') return;
    doc.addEventListener('click', (ev) => {
      const code = _pathCodeFromEvent(ev);
      if (!code) return;
      // Let a drag-select inside the code span keep its selection.
      try {
        const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
        if (sel && !sel.isCollapsed && String(sel).trim()) return;
      } catch (_) { /* ignore */ }
      ev.preventDefault();
      void activateChatPathLink(code);
    });
    doc.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      const code = _pathCodeFromEvent(ev);
      if (!code) return;
      ev.preventDefault();
      void activateChatPathLink(code);
    });
  }

  if (typeof window !== 'undefined') {
    window.decorateChatPathCodes = decorateChatPathCodes;
    window.activateChatPathLink = activateChatPathLink;
    if (typeof document !== 'undefined') _bindDelegation(document);
  }

})();
