/**
 * A2A compose guards — what must not be sent from the composer (FR-19/FR-20).
 *
 * Two mistakes are cheap to make and expensive to explain to the peer, so they are
 * refused before send rather than filtered in transport:
 *
 * - a contact mention with an attachment: the exchange carries text only (D-14), and
 *   silently dropping the attachment would send a message that answers a question the
 *   peer never saw;
 * - a contact mention together with a local CogSeed agent mention: the same message
 *   would be addressed to two different recipients (D-15), and "who answers this" has
 *   no defensible answer.
 *
 * Pure by design: the caller keeps the draft, shows the message, and only stops the
 * send.
 */
(function () {
  'use strict';

  const REASONS = ['attachments', 'mixed_recipients'];

  const FALLBACK = {
    attachments: 'A2A 对话暂不支持附件',
    mixed_recipients: '发给对方的消息不能同时发给本方 Agent',
  };

  /**
   * @param {{ contactMentions?: number, agentMentions?: number, attachments?: number }} input
   * @returns {{ blocked: boolean, reason?: string, message?: string }}
   */
  function checkCompose(input) {
    const value = input || {};
    const contacts = Number(value.contactMentions || 0);
    const agents = Number(value.agentMentions || 0);
    const attachments = Number(value.attachments || 0);

    if (contacts <= 0) return { blocked: false };
    if (attachments > 0) {
      return { blocked: true, reason: 'attachments', message: FALLBACK.attachments };
    }
    if (agents > 0) {
      return { blocked: true, reason: 'mixed_recipients', message: FALLBACK.mixed_recipients };
    }
    return { blocked: false };
  }

  /**
   * How many of the mentioned ids belong to contacts. Mention ids are agent ids and
   * contact account ids in one list, so the caller passes both sets and gets the
   * intersection size — no name matching, no guessing from text.
   */
  function countContactMentions(mentionIds, contactIds) {
    const mentions = Array.isArray(mentionIds) ? mentionIds : [];
    const contacts = new Set((Array.isArray(contactIds) ? contactIds : []).map((id) => String(id)));
    let count = 0;
    for (const id of mentions) {
      if (contacts.has(String(id))) count += 1;
    }
    return count;
  }

  function questionRoute({ contactUserId, threadConversationId, requestId }) {
    const contact = String(contactUserId || '');
    const cid = String(threadConversationId || '');
    if (cid) return { contactUserId: contact, mode: 'continue', conversationId: cid };
    return { contactUserId: contact, mode: 'new', requestId: String(requestId || '') };
  }

  /**
   * Resolve the block reason plus its localized message, so the caller does not need
   * to know the key mapping.
   */
  function checkComposeLocalized(input, t) {
    const result = checkCompose(input);
    if (!result.blocked) return result;
    let message = result.message;
    try {
      if (typeof t === 'function') {
        const key = `composer.a2a.blocked_${result.reason}`;
        const translated = t(key);
        if (translated && translated !== key) message = String(translated);
      }
    } catch (_) { /* i18n 未加载时用回退文案 */ }
    return { ...result, message };
  }

  const api = { checkCompose, checkComposeLocalized, countContactMentions, questionRoute, REASONS };
  if (typeof window !== 'undefined') {
    window.a2aComposeGuards = api;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
