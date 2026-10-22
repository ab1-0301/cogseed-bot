/**
 * A2A relay inbox (H-04) — the receiving end, on screen.
 *
 * The hub hands us cross-side messages; this module polls them and paints them above
 * the composer with the marks the product requires:「对方可见」on every cross-side
 * message and「X 的助理」for a reply from the peer's assistant.
 *
 * Kept as its own strip rather than mixed into the transcript: the transcript is
 * owned by the group-chat renderer, and injecting into it from a poller would fight
 * with its ordering rules. The strip can move into the transcript once the reception
 * flow owns those messages.
 */
(function () {
  'use strict';

  const root = typeof window !== 'undefined' ? window : globalThis;
  const POLL_MS = 4000;
  let timer = null;
  let lastSeen = '';
  let messages = [];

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

  /** 问题行带「回复 / 不回答」；回答行只展示（AC-04 闭环）。 */
  function questionActions(message) {
    if (message.kind !== 'question') return '';
    const replyLabel = tr('a2a.relay.reply', '回复');
    const skipLabel = tr('a2a.relay.skip', '不回答');
    const button = (label, attr) => (typeof root.uiButton === 'function'
      ? root.uiButton({ label, role: 'secondary', size: 'sm', attrs: { [attr]: message.messageId } })
      : `<button ${attr}="${esc(message.messageId)}">${esc(label)}</button>`);
    return `<div class="a2a-relay-actions">${button(replyLabel, 'data-relay-reply')}${button(skipLabel, 'data-relay-skip')}</div>`;
  }

  function rowHtml(message) {
    const marks = root.a2aMessageMarks;
    const source = message.kind === 'answer'
      ? (marks ? marks.sourceLabel('remote', message.fromName || '') : '')
      : (marks ? marks.sourceLabel('peer', message.fromName || '') : '');
    // 去掉 sourceLabel 自带的「对方可见」，这里统一由气泡尾部给一次，避免重复。
    const badge = marks ? marks.visBadge() : '';
    return `<div class="a2a-relay-row" data-relay-message="${esc(message.messageId)}">
        ${source.replace(/<span class="a2a-vis">[\s\S]*?<\/span>/g, '')}
        <div class="a2a-relay-body">${esc(message.text)}</div>
        ${badge}
        ${questionActions(message)}
      </div>`;
  }

  function render() {
    const el = host();
    if (!el) return;
    if (!messages.length) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    el.innerHTML = `<div class="a2a-relay-strip" role="log" aria-live="polite">
      <div class="a2a-relay-head">${esc(tr('a2a.relay.title', '来自对方的消息'))}</div>
      ${messages.map(rowHtml).join('')}
    </div>`;
    bind(el);
  }

  function bind(el) {
    el.querySelectorAll('[data-relay-reply]').forEach((node) => {
      node.addEventListener('click', () => { void reply(node.getAttribute('data-relay-reply')); });
    });
    el.querySelectorAll('[data-relay-skip]').forEach((node) => {
      node.addEventListener('click', () => {
        const id = node.getAttribute('data-relay-skip');
        messages = messages.filter((row) => row.messageId !== id);
        render();
      });
    });
  }

  /** 回复：把答案经 Hub relay 发回发起方（AC-04 的第二段）。 */
  async function reply(messageId) {
    const bridge = api();
    const message = messages.find((row) => row.messageId === messageId);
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
    if (sent && sent.sent) {
      messages = messages.filter((row) => row.messageId !== messageId);
      render();
    }
  }

  async function poll() {
    const bridge = api();
    if (!bridge) return;
    try {
      const res = await bridge.invoke('a2a.relay.poll', lastSeen ? { since: lastSeen } : {});
      const incoming = (res && res.messages) || [];
      if (incoming.length) {
        messages = [...messages, ...incoming].slice(-20);
        lastSeen = incoming[incoming.length - 1].createdAt || lastSeen;
        render();
      }
    } catch (_) { /* 轮询失败下次再来 */ }
  }

  function start() {
    if (timer) return;
    void poll();
    timer = root.setInterval(() => { void poll(); }, POLL_MS);
  }

  function stop() {
    if (timer) { root.clearInterval(timer); timer = null; }
  }

  root.a2aRelayInbox = { start, stop, poll, clear: () => { messages = []; render(); } };
})();
