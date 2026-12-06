import { DEMO_MESSAGES_BY_BOT } from './demo-data';
import type { PersonalBotThreadItem, ThreadFilter } from './types';
import type { ThreadSearchHit, ThreadSubmission } from './thread-types';

const messages = structuredClone(DEMO_MESSAGES_BY_BOT);

export function previewPage(assistantId: string, filter: ThreadFilter, limit: number, cursor?: string) {
  const timeline = (messages[assistantId] ?? []).filter(item =>
    filter.kind === 'all-readable-spaces' || item.origin.spaceId === filter.spaceId,
  );
  const end = cursor === undefined ? timeline.length : Math.max(0, timeline.findIndex(item => item.key === cursor));
  const start = Math.max(0, end - limit);
  return { items: timeline.slice(start, end).reverse(), nextCursor: start > 0 ? timeline[start]!.key : null };
}

export function previewSearch(assistantId: string, query: string, spaceId?: string | null): ThreadSearchHit[] {
  return (messages[assistantId] ?? []).flatMap((item, index) => {
    const snippet = item.message?.text ?? '';
    if ((spaceId !== undefined && item.origin.spaceId !== spaceId) ||
      !snippet.toLowerCase().includes(query.toLowerCase())) return [];
    return [{ cid: item.origin.conversationId, msg_index: index, conv_title: item.origin.conversationId,
      time: item.timestamp ?? undefined, snippet }];
  });
}

export function appendPreviewMessage(input: Pick<ThreadSubmission, 'botId' | 'content' | 'spaceId'>, id: string, assistant = false, attachments?: string[]) {
  const { botId, content, spaceId } = input;
  const msg: PersonalBotThreadItem = {
    key: id, kind: 'message', timestamp: new Date().toISOString(),
    origin: { conversationId: `conv-${botId}`, assistantId: botId, spaceId,
      spaceScope: spaceId === null ? 'legacy-unscoped' : 'explicit', sourceId: id, messageId: id },
    message: { id, from: assistant ? botId : 'user', text: content,
      attachments },
  };
  messages[botId] = [...messages[botId] ?? [], msg];
}
